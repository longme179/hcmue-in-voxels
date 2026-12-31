#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import importlib.util
import json
import math
import struct
from collections import defaultdict
from pathlib import Path
from typing import Any

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

PROJECT_ROOT = Path(__file__).resolve().parents[1]
VENDOR_REPO = PROJECT_ROOT / "vendor" / "HCMUE-in-3D"
VENDOR_SCRIPTS = VENDOR_REPO / "scripts"
OUT_DIR = PROJECT_ROOT / "public" / "assets"


def _load_vendor_city_module() -> Any:
    script_path = VENDOR_SCRIPTS / "build_city_context_500m.py"
    spec = importlib.util.spec_from_file_location("build_city_context_500m", script_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load {script_path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


city_mod = _load_vendor_city_module()

CAMPUS_CX = 48.0
CAMPUS_CY = 125.0

URBAN_X0 = -206.0
URBAN_X1 = 170.0
URBAN_Y0 = -254.0
URBAN_Y1 = 252.0

TERRAIN_COLLAR = 52.0

VOXEL_SIZE_CAMPUS = 0.38
VOXEL_SIZE_NEIGHBOR = 0.54
VOXEL_SIZE_GROUND = 0.66
VOXEL_SIZE_TERRAIN = 2.0

GROUND_LAYER_COUNT = 3
GROUND_TOP_CLEARANCE_M = 0.04
GROUND_ORIGIN_Y = -(GROUND_TOP_CLEARANCE_M + GROUND_LAYER_COUNT * VOXEL_SIZE_GROUND)
TERRAIN_URBAN_BASE_Y = GROUND_ORIGIN_Y - 0.38

OPEN_LOBBY_BUILDINGS = frozenset({"HCMUE_BlockA", "HCMUE_BlockB"})
LOBBY_CLEARANCE_M = 4.4
DEFAULT_INTERIOR_BASE_M = 0.6
ROOF_CLEARANCE_VOXELS = 2

MAT_KIND_ID = {
    "concrete": 0,
    "brick": 1,
    "glass": 2,
    "metal": 3,
    "wood": 4,
    "foliage": 5,
    "emissive": 6,
    "terrain": 7,
}


def in_urban_box(lx: float, ly: float, pad: float = 0.0) -> bool:
    return (URBAN_X0 + pad <= lx <= URBAN_X1 - pad) and (URBAN_Y0 + pad <= ly <= URBAN_Y1 - pad)


def box_in_urban(cx: float, cy: float, hx: float, hy: float) -> bool:
    return (
        (cx - hx >= URBAN_X0)
        and (cx + hx <= URBAN_X1)
        and (cy - hy >= URBAN_Y0)
        and (cy + hy <= URBAN_Y1)
    )


def guess_kind_id(name: str, mat_name: str) -> int:
    low = (name + " " + mat_name).lower()
    if any(k in low for k in ("lamp", "led", "glow", "emissive", "sign_led")):
        return MAT_KIND_ID["emissive"]
    if any(k in low for k in ("glass", "window", "rotunda")):
        return MAT_KIND_ID["glass"]
    if any(k in low for k in ("tree", "palm", "baobab", "hedge", "shrub", "foliage", "grass", "leaf", "bougainvillea", "turf")):
        return MAT_KIND_ID["foliage"]
    if any(k in low for k in ("tile", "brick", "terracotta", "clay", "breeze", "mansard", "colonial")):
        return MAT_KIND_ID["brick"]
    if any(k in low for k in ("wood", "bark", "plank", "slat", "bench", "table")):
        return MAT_KIND_ID["wood"]
    if any(k in low for k in ("metal", "iron", "steel", "corrugated", "moto", "bike", "sedan", "car", "ac_", "aluminum", "louver")):
        return MAT_KIND_ID["metal"]
    return MAT_KIND_ID["concrete"]


class MaterialSampler:
    def __init__(self) -> None:
        self._img_cache: dict[int, np.ndarray | None] = {}
        self._mat_info: dict[int, tuple[np.ndarray | None, tuple[int, int, int], int]] = {}

    def _load_image_rgb(self, img: bpy.types.Image) -> np.ndarray | None:
        ptr = img.as_pointer()
        if ptr in self._img_cache:
            return self._img_cache[ptr]
        try:
            w, h = int(img.size[0]), int(img.size[1])
            if w <= 0 or h <= 0:
                self._img_cache[ptr] = None
                return None
            px = np.empty(w * h * 4, dtype=np.float32)
            img.pixels.foreach_get(px)
            rgba = px.reshape((h, w, 4))
            rgb = rgba[:, :, :3].copy()
            alpha = rgba[:, :, 3]
            opaque_mask = alpha > 0.35
            if np.any(opaque_mask) and not np.all(opaque_mask):
                rgb[~opaque_mask] = rgb[opaque_mask].mean(axis=0)
            arr_u8 = np.clip(np.round(rgb * 255.0), 0, 255).astype(np.uint8)
            self._img_cache[ptr] = arr_u8
            return arr_u8
        except Exception:
            self._img_cache[ptr] = None
            return None

    def get_material_info(self, mat: bpy.types.Material | None, obj_name: str) -> tuple[np.ndarray | None, tuple[int, int, int], int]:
        if mat is None:
            return None, (190, 184, 175), MAT_KIND_ID["concrete"]
        ptr = mat.as_pointer()
        if ptr in self._mat_info:
            return self._mat_info[ptr]

        tex_arr: np.ndarray | None = None
        base_rgb = (190, 184, 175)
        kind_id = guess_kind_id(obj_name, mat.name)

        if mat.node_tree:
            bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf is not None:
                bc = bsdf.inputs.get("Base Color")
                if bc is not None:
                    c = bc.default_value
                    base_rgb = (
                        int(max(0, min(255, round(pow(max(0.0, c[0]), 1.0 / 2.2) * 255)))),
                        int(max(0, min(255, round(pow(max(0.0, c[1]), 1.0 / 2.2) * 255)))),
                        int(max(0, min(255, round(pow(max(0.0, c[2]), 1.0 / 2.2) * 255)))),
                    )
                    direct_src = bc.links[0].from_node if bc.links else None
                    if (
                        direct_src is not None
                        and direct_src.type == "MIX"
                        and getattr(direct_src, "data_type", "") == "RGBA"
                        and getattr(direct_src, "blend_type", "") == "MULTIPLY"
                        and "A" in direct_src.inputs
                        and not direct_src.inputs["A"].is_linked
                    ):
                        ca = direct_src.inputs["A"].default_value
                        base_rgb = (
                            int(max(0, min(255, round(pow(max(0.0, ca[0]), 1.0 / 2.2) * 255)))),
                            int(max(0, min(255, round(pow(max(0.0, ca[1]), 1.0 / 2.2) * 255)))),
                            int(max(0, min(255, round(pow(max(0.0, ca[2]), 1.0 / 2.2) * 255)))),
                        )
                    else:
                        visited = set()
                        stack = [link.from_node for link in bc.links]
                        while stack:
                            node = stack.pop()
                            if node in visited:
                                continue
                            visited.add(node)
                            if node.type == "TEX_IMAGE" and node.image is not None:
                                tex_arr = self._load_image_rgb(node.image)
                                break
                            for inp in node.inputs:
                                for l in inp.links:
                                    stack.append(l.from_node)

        info = (tex_arr, base_rgb, kind_id)
        self._mat_info[ptr] = info
        return info


class VoxelPalette:
    def __init__(self) -> None:
        self.bucket_to_idx: dict[tuple[int, int, int, int], int] = {}
        self.entries: list[list[int]] = [[0, 0, 0, 0]]

    def add_rgb_kind(self, r: int, g: int, b: int, kind: int) -> int:
        if kind == MAT_KIND_ID["foliage"] and (r + g + b) < 110:
            r, g, b = 52, 114, 46
        qr = min(255, ((r + 12) // 24) * 24)
        qg = min(255, ((g + 12) // 24) * 24)
        qb = min(255, ((b + 12) // 24) * 24)
        key = (qr, qg, qb, kind)
        idx = self.bucket_to_idx.get(key)
        if idx is not None:
            return idx
        if len(self.entries) < 255:
            idx = len(self.entries)
            self.entries.append([qr, qg, qb, kind])
            self.bucket_to_idx[key] = idx
            return idx
        best_i = 1
        best_d = 1e9
        for i in range(1, len(self.entries)):
            er, eg, eb, _ek = self.entries[i]
            d = (r - er) * (r - er) + (g - eg) * (g - eg) + (b - eb) * (b - eb)
            if d < best_d:
                best_d = d
                best_i = i
        return best_i


def encode_rle_numpy(arr: np.ndarray) -> bytes:
    flat = np.ascontiguousarray(arr).ravel()
    n = len(flat)
    if n == 0:
        return b""
    diff = np.nonzero(flat[1:] != flat[:-1])[0] + 1
    starts = np.concatenate(([0], diff))
    ends = np.concatenate((diff, [n]))
    counts = ends - starts
    vals = flat[starts]

    out = bytearray()
    for cnt, val in zip(counts.tolist(), vals.tolist()):
        while cnt > 65535:
            out.extend(struct.pack("<HB", 65535, val))
            cnt -= 65535
        out.extend(struct.pack("<HB", cnt, val))
    return bytes(out)


def pack_grid_to_shape(
    shape_id: str,
    grid: np.ndarray,
    origin: np.ndarray,
    voxel_size: float,
    source_tag: str,
    is_terrain: bool = False,
) -> dict[str, Any] | None:
    solid_count = int(np.count_nonzero(grid))
    if solid_count < 4:
        return None
    nz = np.nonzero(grid)
    x0, x1 = int(nz[0].min()), int(nz[0].max()) + 1
    y0, y1 = int(nz[1].min()), int(nz[1].max()) + 1
    z0, z1 = int(nz[2].min()), int(nz[2].max()) + 1
    trimmed = np.ascontiguousarray(grid[x0:x1, y0:y1, z0:z1])
    final_origin = origin + np.array([x0, y0, z0], dtype=np.float64) * voxel_size
    rle = encode_rle_numpy(trimmed)
    return {
        "id": shape_id,
        "source": source_tag,
        "isTerrain": is_terrain,
        "voxelSize": round(voxel_size, 3),
        "origin": [round(float(final_origin[0]), 3), round(float(final_origin[1]), 3), round(float(final_origin[2]), 3)],
        "dims": [int(trimmed.shape[0]), int(trimmed.shape[1]), int(trimmed.shape[2])],
        "solidCount": solid_count,
        "rleBytes": rle,
    }


def fill_procedural_interior_grid(
    grid: np.ndarray,
    origin: np.ndarray,
    voxel_size: float,
    palette: VoxelPalette,
    base_id: str,
) -> int:
    sx, sy, sz = grid.shape
    if sx < 10 or sy < 8 or sz < 10:
        return 0

    solid = grid > 0
    has_above = np.maximum.accumulate(solid[:, ::-1, :], axis=1)[:, ::-1, :]
    has_x0 = np.maximum.accumulate(solid, axis=0)
    has_x1 = np.maximum.accumulate(solid[::-1, :, :], axis=0)[::-1, :, :]
    has_z0 = np.maximum.accumulate(solid, axis=2)
    has_z1 = np.maximum.accumulate(solid[:, :, ::-1], axis=2)[:, :, ::-1]

    interior = (~solid) & has_above & has_x0 & has_x1 & has_z0 & has_z1

    min_world_y = LOBBY_CLEARANCE_M if base_id in OPEN_LOBBY_BUILDINGS else DEFAULT_INTERIOR_BASE_M
    y_start = max(1, int(math.ceil((min_world_y - float(origin[1])) / voxel_size)))
    if y_start >= sy - ROOF_CLEARANCE_VOXELS:
        return 0
    interior[:, :y_start, :] = False
    interior[:, max(y_start, sy - ROOF_CLEARANCE_VOXELS):, :] = False

    if not np.any(interior):
        return 0

    floor_step = max(6, int(round(3.8 / voxel_size)))
    bay_step = max(10, int(round(6.4 / voxel_size)))
    door_h = max(3, int(round(2.4 / voxel_size)))
    door_lo = bay_step // 3
    door_hi = bay_step - door_lo

    slab_pid = palette.add_rgb_kind(176, 174, 168, MAT_KIND_ID["concrete"])
    wall_pid = palette.add_rgb_kind(224, 220, 210, MAT_KIND_ID["concrete"])
    col_pid = palette.add_rgb_kind(152, 150, 146, MAT_KIND_ID["concrete"])

    ix = np.arange(sx, dtype=np.int32)
    iy = np.arange(sy, dtype=np.int32)
    iz = np.arange(sz, dtype=np.int32)

    y_world_idx = np.floor((origin[1] + (iy + 0.5) * voxel_size) / voxel_size).astype(np.int32)
    local_y = np.mod(y_world_idx, floor_step)
    is_floor = (local_y == 0) & (iy >= max(y_start, 3))
    is_door_y = (local_y >= 1) & (local_y <= door_h)

    is_x_wall = (ix % bay_step) == 0
    is_z_wall = (iz % bay_step) == 0
    is_x_door = ((ix % bay_step) >= door_lo) & ((ix % bay_step) <= door_hi)
    is_z_door = ((iz % bay_step) >= door_lo) & ((iz % bay_step) <= door_hi)

    added = 0

    floor_mask = interior & is_floor[None, :, None]
    n_floor = int(np.count_nonzero(floor_mask))
    if n_floor > 0:
        grid[floor_mask] = slab_pid
        added += n_floor

    xwall_mask = interior & is_x_wall[:, None, None] & (~(is_door_y[None, :, None] & is_z_door[None, None, :])) & (~is_floor[None, :, None])
    n_xw = int(np.count_nonzero(xwall_mask))
    if n_xw > 0:
        grid[xwall_mask] = wall_pid
        added += n_xw

    zwall_mask = interior & is_z_wall[None, None, :] & (~(is_door_y[None, :, None] & is_x_door[:, None, None])) & (~is_floor[None, :, None])
    n_zw = int(np.count_nonzero(zwall_mask))
    if n_zw > 0:
        grid[zwall_mask] = wall_pid
        added += n_zw

    col_mask = interior & is_x_wall[:, None, None] & is_z_wall[None, None, :]
    n_col = int(np.count_nonzero(col_mask))
    if n_col > 0:
        grid[col_mask] = col_pid
        added += n_col

    return added


def order_triangle_with_longest_edge_last(
    v0: np.ndarray,
    v1: np.ndarray,
    v2: np.ndarray,
    uv: np.ndarray,
    d01: float,
    d02: float,
    d12: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, float, float, float]:
    if d12 >= d01 and d12 >= d02:
        return v0, v1, v2, uv[0], uv[1], uv[2], d01, d02, d12
    if d02 >= d01 and d02 >= d12:
        return v1, v0, v2, uv[1], uv[0], uv[2], d01, d12, d02
    return v2, v0, v1, uv[2], uv[0], uv[1], d02, d12, d01


def _rasterize_tri_batches_into_grid(
    tri_batches: list[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray | None, tuple[int, int, int], int]],
    origin: np.ndarray,
    grid: np.ndarray,
    voxel_size: float,
    palette: VoxelPalette,
    clip_to_bounds: bool,
) -> None:
    sx, sy, sz = grid.shape
    inv_vs = 1.0 / voxel_size
    sample_step = voxel_size * 0.44

    def _stamp(pts: np.ndarray, uvs_pts: np.ndarray | None, tex_arr: np.ndarray | None, solid_pid: int, kind_id: int) -> None:
        ijk = np.floor((pts - origin) * inv_vs).astype(np.int32)
        if clip_to_bounds:
            ijk[:, 0] = np.clip(ijk[:, 0], 0, sx - 1)
            ijk[:, 1] = np.clip(ijk[:, 1], 0, sy - 1)
            ijk[:, 2] = np.clip(ijk[:, 2], 0, sz - 1)
            uv_in = uvs_pts
        else:
            in_b = (
                (ijk[:, 0] >= 0) & (ijk[:, 0] < sx) &
                (ijk[:, 1] >= 0) & (ijk[:, 1] < sy) &
                (ijk[:, 2] >= 0) & (ijk[:, 2] < sz)
            )
            if not np.any(in_b):
                return
            ijk = ijk[in_b]
            uv_in = uvs_pts[in_b] if uvs_pts is not None else None

        if tex_arr is None or uv_in is None:
            grid[ijk[:, 0], ijk[:, 1], ijk[:, 2]] = solid_pid
        else:
            th, tw = tex_arr.shape[0], tex_arr.shape[1]
            px = np.mod(np.floor(uv_in[:, 0] * tw).astype(np.int32), tw)
            py = np.mod(np.floor(uv_in[:, 1] * th).astype(np.int32), th)
            rgbs = tex_arr[py, px]
            flat_idx = (ijk[:, 0] * sy + ijk[:, 1]) * sz + ijk[:, 2]
            _, uniq_pos = np.unique(flat_idx, return_index=True)
            for up in uniq_pos:
                pid = palette.add_rgb_kind(int(rgbs[up, 0]), int(rgbs[up, 1]), int(rgbs[up, 2]), kind_id)
                grid[ijk[up, 0], ijk[up, 1], ijk[up, 2]] = pid

    for v0, v1, v2, uvs, tex_arr, base_rgb, kind_id in tri_batches:
        l01 = np.linalg.norm(v1 - v0, axis=1)
        l02 = np.linalg.norm(v2 - v0, axis=1)
        l12 = np.linalg.norm(v2 - v1, axis=1)
        max_edge = np.maximum(l01, np.maximum(l02, l12))
        solid_pid = palette.add_rgb_kind(*base_rgb, kind_id) if tex_arr is None else 0

        small_mask = max_edge <= (voxel_size * 1.65)
        if np.any(small_mask):
            sv0, sv1, sv2 = v0[small_mask], v1[small_mask], v2[small_mask]
            pts = np.concatenate([sv0, sv1, sv2, 0.5 * (sv0 + sv1), 0.5 * (sv1 + sv2), 0.5 * (sv2 + sv0), (sv0 + sv1 + sv2) / 3.0], axis=0)
            if tex_arr is None:
                _stamp(pts, None, None, solid_pid, kind_id)
            else:
                suvs = uvs[small_mask]
                all_uv = np.concatenate([
                    suvs[:, 0], suvs[:, 1], suvs[:, 2],
                    0.5 * (suvs[:, 0] + suvs[:, 1]), 0.5 * (suvs[:, 1] + suvs[:, 2]), 0.5 * (suvs[:, 2] + suvs[:, 0]),
                    (suvs[:, 0] + suvs[:, 1] + suvs[:, 2]) / 3.0,
                ], axis=0)
                _stamp(pts, all_uv, tex_arr, solid_pid, kind_id)

        for ti in np.nonzero(~small_mask)[0]:
            a, b, c, ua, ub, uc, lu, lv, lh = order_triangle_with_longest_edge_last(
                v0[ti], v1[ti], v2[ti], uvs[ti], float(l01[ti]), float(l02[ti]), float(l12[ti])
            )
            nu_i = max(1, int(math.ceil(lu / sample_step)))
            nv_i = max(1, int(math.ceil(lv / sample_step)))
            nh_i = max(1, int(math.ceil(lh / sample_step)))
            row_batch = max(1, 140_000 // (nu_i + 1))
            for v_start in range(0, nv_i + 1, row_batch):
                v_end = min(nv_i + 1, v_start + row_batch)
                ivs = np.arange(v_start, v_end, dtype=np.int32)
                max_ius = np.floor(nu_i * (1.0 - ivs / nv_i) + 1e-6).astype(np.int32)
                counts = max_ius + 1
                total_pts = int(counts.sum())
                if total_pts <= 0:
                    continue
                iv_rep = np.repeat(ivs, counts)
                starts = np.cumsum(counts) - counts
                iu_rep = np.arange(total_pts, dtype=np.int32) - np.repeat(starts, counts)
                bu = iu_rep.astype(np.float64) / nu_i
                bv = iv_rep.astype(np.float64) / nv_i
                bw = np.maximum(0.0, 1.0 - bu - bv)
                pts = bw[:, None] * a + bu[:, None] * b + bv[:, None] * c
                if tex_arr is None:
                    _stamp(pts, None, None, solid_pid, kind_id)
                else:
                    suv = bw[:, None] * ua + bu[:, None] * ub + bv[:, None] * uc
                    _stamp(pts, suv, tex_arr, solid_pid, kind_id)

            t_hyp = np.linspace(0.0, 1.0, nh_i + 1, dtype=np.float64)
            pts_h = (1.0 - t_hyp)[:, None] * b + t_hyp[:, None] * c
            if tex_arr is None:
                _stamp(pts_h, None, None, solid_pid, kind_id)
            else:
                suv_h = (1.0 - t_hyp)[:, None] * ub + t_hyp[:, None] * uc
                _stamp(pts_h, suv_h, tex_arr, solid_pid, kind_id)


def _extract_tri_batches(
    objs: list[bpy.types.Object],
    shift_mat: Matrix,
    sampler: MaterialSampler,
    depsgraph: bpy.types.Depsgraph,
    clamp_y_range: tuple[float, float] | None = None,
) -> tuple[list[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray | None, tuple[int, int, int], int]], np.ndarray, np.ndarray]:
    tri_batches: list[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray | None, tuple[int, int, int], int]] = []
    g_min = np.array([1e9, 1e9, 1e9], dtype=np.float64)
    g_max = np.array([-1e9, -1e9, -1e9], dtype=np.float64)

    for obj in objs:
        eval_obj = obj.evaluated_get(depsgraph)
        mesh = eval_obj.to_mesh()
        if mesh is None or len(mesh.polygons) == 0:
            eval_obj.to_mesh_clear()
            continue
        mesh.calc_loop_triangles()
        n_tris = len(mesh.loop_triangles)
        if n_tris == 0:
            eval_obj.to_mesh_clear()
            continue

        world_m = shift_mat @ obj.matrix_world
        m_np = np.array(world_m, dtype=np.float64)
        n_verts = len(mesh.vertices)
        co = np.empty(n_verts * 3, dtype=np.float64)
        mesh.vertices.foreach_get("co", co)
        co = co.reshape((n_verts, 3))
        co_h = np.hstack([co, np.ones((n_verts, 1), dtype=np.float64)])
        w_zup = (co_h @ m_np.T)[:, :3]

        w_yup = np.empty_like(w_zup)
        w_yup[:, 0] = w_zup[:, 0]
        w_yup[:, 1] = w_zup[:, 2]
        w_yup[:, 2] = -w_zup[:, 1]
        if clamp_y_range is not None:
            w_yup[:, 1] = np.clip(w_yup[:, 1], clamp_y_range[0], clamp_y_range[1])

        g_min = np.minimum(g_min, w_yup.min(axis=0))
        g_max = np.maximum(g_max, w_yup.max(axis=0))

        tri_v_idx = np.empty(n_tris * 3, dtype=np.int32)
        mesh.loop_triangles.foreach_get("vertices", tri_v_idx)
        tri_v_idx = tri_v_idx.reshape((n_tris, 3))
        tri_mat_idx = np.empty(n_tris, dtype=np.int32)
        mesh.loop_triangles.foreach_get("material_index", tri_mat_idx)

        uv_layer = mesh.uv_layers.active
        if uv_layer is not None:
            loop_uvs = np.empty(len(mesh.loops) * 2, dtype=np.float32)
            uv_layer.data.foreach_get("uv", loop_uvs)
            loop_uvs = loop_uvs.reshape((-1, 2))
            tri_loops = np.empty(n_tris * 3, dtype=np.int32)
            mesh.loop_triangles.foreach_get("loops", tri_loops)
            tri_loops = tri_loops.reshape((n_tris, 3))
            tri_uvs = loop_uvs[tri_loops]
        else:
            tri_uvs = np.zeros((n_tris, 3, 2), dtype=np.float32)

        mats = list(mesh.materials)
        for slot in np.unique(tri_mat_idx):
            mask = tri_mat_idx == slot
            mat = mats[slot] if 0 <= slot < len(mats) else None
            tex_arr, base_rgb, kind_id = sampler.get_material_info(mat, obj.name)
            idx_m = tri_v_idx[mask]
            tri_batches.append((
                w_yup[idx_m[:, 0]],
                w_yup[idx_m[:, 1]],
                w_yup[idx_m[:, 2]],
                tri_uvs[mask],
                tex_arr,
                base_rgb,
                kind_id,
            ))
        eval_obj.to_mesh_clear()

    return tri_batches, g_min, g_max


def rasterize_objects_into_grid(
    objs: list[bpy.types.Object],
    shift_mat: Matrix,
    origin: np.ndarray,
    grid: np.ndarray,
    voxel_size: float,
    sampler: MaterialSampler,
    palette: VoxelPalette,
    depsgraph: bpy.types.Depsgraph,
) -> None:
    sy = grid.shape[1]
    clamp_y = (float(origin[1]) + 0.05, float(origin[1]) + sy * voxel_size - 0.05)
    tri_batches, _, _ = _extract_tri_batches(objs, shift_mat, sampler, depsgraph, clamp_y_range=clamp_y)
    if tri_batches:
        _rasterize_tri_batches_into_grid(tri_batches, origin, grid, voxel_size, palette, clip_to_bounds=False)


def voxelize_objects_to_shapes(
    base_id: str,
    objs: list[bpy.types.Object],
    shift_mat: Matrix,
    voxel_size: float,
    sampler: MaterialSampler,
    palette: VoxelPalette,
    depsgraph: bpy.types.Depsgraph,
    source_tag: str,
    max_tile_span_m: float = 72.0,
    is_ground: bool = False,
    add_interior_grid: bool = False,
) -> list[dict[str, Any]]:
    tri_batches, g_min, g_max = _extract_tri_batches(objs, shift_mat, sampler, depsgraph)
    if not tri_batches or g_min[0] > g_max[0]:
        return []

    origin = np.floor(g_min / voxel_size) * voxel_size
    if is_ground:
        origin[1] = -voxel_size * 1.5
        g_max[1] = max(g_max[1], 0.25)
    elif -1.0 < origin[1] < 0.0:
        origin[1] = 0.0

    dims = np.ceil((g_max - origin) / voxel_size).astype(np.int32) + 1
    dims = np.maximum(dims, 1)
    sx, sy, sz = int(dims[0]), int(dims[1]), int(dims[2])
    if is_ground:
        sy = max(2, min(4, sy))

    if sx * sy * sz > 28_000_000:
        print(f"  [WARN] {base_id} grid {sx}x{sy}x{sz} too large, skipping")
        return []

    grid = np.zeros((sx, sy, sz), dtype=np.uint8)
    _rasterize_tri_batches_into_grid(tri_batches, origin, grid, voxel_size, palette, clip_to_bounds=True)

    if is_ground and sy >= 2:
        top_mask = grid[:, 1, :] > 0
        grid[:, 0, :][top_mask & (grid[:, 0, :] == 0)] = grid[:, 1, :][top_mask & (grid[:, 0, :] == 0)]

    if add_interior_grid and not is_ground:
        fill_procedural_interior_grid(grid, origin, voxel_size, palette, base_id)

    tile_vox = max(24, int(round(max_tile_span_m / voxel_size)))
    nx_tiles = max(1, math.ceil(sx / tile_vox))
    nz_tiles = max(1, math.ceil(sz / tile_vox))
    if nx_tiles == 1 and nz_tiles == 1:
        sh = pack_grid_to_shape(base_id, grid, origin, voxel_size, source_tag, is_terrain=is_ground)
        return [sh] if sh else []

    out_shapes: list[dict[str, Any]] = []
    step_x = math.ceil(sx / nx_tiles)
    step_z = math.ceil(sz / nz_tiles)
    for tx in range(nx_tiles):
        for tz in range(nz_tiles):
            xa, xb = tx * step_x, min(sx, (tx + 1) * step_x)
            za, zb = tz * step_z, min(sz, (tz + 1) * step_z)
            sub_grid = grid[xa:xb, :, za:zb]
            sub_origin = origin + np.array([xa, 0, za], dtype=np.float64) * voxel_size
            sh = pack_grid_to_shape(
                f"{base_id}_T{tx}_{tz}", sub_grid, sub_origin, voxel_size, source_tag, is_terrain=is_ground
            )
            if sh:
                out_shapes.append(sh)
    return out_shapes


def build_voxel_floating_island_terrain(palette: VoxelPalette) -> list[dict[str, Any]]:
    vs = VOXEL_SIZE_TERRAIN
    ux0, ux1 = URBAN_X0, URBAN_X1
    uz0, uz1 = -URBAN_Y1, -URBAN_Y0

    margin = TERRAIN_COLLAR + 18.0
    ix_min = math.floor((ux0 - margin) / vs) * vs
    ix_max = math.ceil((ux1 + margin) / vs) * vs
    iz_min = math.floor((uz0 - margin) / vs) * vs
    iz_max = math.ceil((uz1 + margin) / vs) * vs
    iy_min = -132.0
    iy_max = 28.0

    sx = int(round((ix_max - ix_min) / vs))
    sy = int(round((iy_max - iy_min) / vs))
    sz = int(round((iz_max - iz_min) / vs))

    print(f"[VoxelTerrain] Generating 100% Voxel Floating Island ({sx}x{sy}x{sz} @ {vs}m)...")

    grass_cols = [
        palette.add_rgb_kind(74, 146, 56, MAT_KIND_ID["foliage"]),
        palette.add_rgb_kind(92, 164, 64, MAT_KIND_ID["foliage"]),
        palette.add_rgb_kind(60, 126, 48, MAT_KIND_ID["foliage"]),
        palette.add_rgb_kind(108, 174, 72, MAT_KIND_ID["foliage"]),
    ]
    urban_apron_col = palette.add_rgb_kind(88, 90, 86, MAT_KIND_ID["terrain"])
    dirt_cols = [
        palette.add_rgb_kind(124, 82, 54, MAT_KIND_ID["terrain"]),
        palette.add_rgb_kind(142, 86, 52, MAT_KIND_ID["terrain"]),
    ]
    laterite_col = palette.add_rgb_kind(146, 78, 48, MAT_KIND_ID["terrain"])
    rock_cols = [
        palette.add_rgb_kind(96, 94, 98, MAT_KIND_ID["terrain"]),
        palette.add_rgb_kind(76, 76, 84, MAT_KIND_ID["terrain"]),
        palette.add_rgb_kind(58, 60, 70, MAT_KIND_ID["terrain"]),
    ]
    trunk_col = palette.add_rgb_kind(98, 68, 44, MAT_KIND_ID["wood"])
    leaf_cols = [
        palette.add_rgb_kind(52, 122, 46, MAT_KIND_ID["foliage"]),
        palette.add_rgb_kind(68, 144, 54, MAT_KIND_ID["foliage"]),
        palette.add_rgb_kind(42, 102, 40, MAT_KIND_ID["foliage"]),
    ]

    xs = ix_min + (np.arange(sx) + 0.5) * vs
    zs = iz_min + (np.arange(sz) + 0.5) * vs
    XX, ZZ = np.meshgrid(xs, zs, indexing="ij")

    dx_out = np.maximum(0.0, np.maximum(ux0 - XX, XX - ux1))
    dz_out = np.maximum(0.0, np.maximum(uz0 - ZZ, ZZ - uz1))
    urban_dist = np.hypot(dx_out, dz_out)

    cx_mid = 0.5 * (ux0 + ux1)
    cz_mid = 0.5 * (uz0 + uz1)
    ang = np.arctan2(ZZ - cz_mid, XX - cx_mid)
    rim_jitter = (
        11.0 * np.sin(5.0 * ang + 0.4)
        + 7.5 * np.cos(9.0 * ang - 1.1)
        + 4.5 * np.sin(15.0 * ang + 0.7)
    )
    max_collar = TERRAIN_COLLAR + rim_jitter
    inside_island = urban_dist <= max_collar

    rim_t = np.clip(urban_dist / np.maximum(1.0, max_collar), 0.0, 1.0)

    t_blend = np.clip((urban_dist - 4.0) / 26.0, 0.0, 1.0)
    blend = t_blend * t_blend * (3.0 - 2.0 * t_blend)
    rim_fade = 1.0 - np.clip((rim_t - 0.72) / 0.28, 0.0, 1.0) ** 2

    hills = (
        5.8 * np.sin(XX * 0.026 + 0.5) * np.cos(ZZ * 0.024 - 0.3)
        + 3.6 * np.sin(XX * 0.055 - ZZ * 0.048 + 1.2)
        + 2.0 * np.cos(XX * 0.095 + ZZ * 0.088)
        + 4.2
    )
    top_y = np.where(urban_dist <= 3.5, TERRAIN_URBAN_BASE_Y, -0.3 + blend * rim_fade * np.maximum(0.0, hills))

    norm_r = np.hypot((XX - cx_mid) / ((ux1 - ux0) * 0.5 + TERRAIN_COLLAR), (ZZ - cz_mid) / ((uz1 - uz0) * 0.5 + TERRAIN_COLLAR))
    taper = np.maximum(0.0, 1.0 - np.clip(norm_r, 0.0, 1.0) ** 1.65)
    crag_noise = (
        18.0 * np.sin(XX * 0.042 + 0.7) * np.cos(ZZ * 0.039 - 0.4)
        + 12.0 * np.cos(XX * 0.085 - ZZ * 0.078)
        + 8.0 * np.sin(XX * 0.14 + ZZ * 0.13)
    )
    bot_y = -6.0 - taper * 102.0 + taper * crag_noise
    bot_y = np.minimum(bot_y, top_y - 3.8)
    bot_y = np.maximum(bot_y, iy_min + 2.0)

    grid = np.zeros((sx, sy, sz), dtype=np.uint8)
    top_iy = np.clip(np.floor((top_y - iy_min) / vs).astype(np.int32), 1, sy - 1)
    bot_iy = np.clip(np.floor((bot_y - iy_min) / vs).astype(np.int32), 0, sy - 2)

    y_coords = iy_min + (np.arange(sy) + 0.5) * vs
    for ix in range(sx):
        ins_row = inside_island[ix]
        if not np.any(ins_row):
            continue
        for iz in range(sz):
            if not ins_row[iz]:
                continue
            y_lo = int(bot_iy[ix, iz])
            y_hi = int(top_iy[ix, iz])
            if y_hi < y_lo:
                continue
            ud = float(urban_dist[ix, iz])
            for iy in range(y_lo, y_hi + 1):
                depth = y_hi - iy
                if depth == 0:
                    if ud <= 3.5:
                        col = urban_apron_col
                    else:
                        h_val = (ix * 73 + iz * 137) % 4
                        col = grass_cols[h_val]
                elif depth <= 2:
                    col = dirt_cols[(ix + iz + iy) % 2]
                elif depth <= 6:
                    col = laterite_col if ((ix + iz + iy) % 3 != 0) else dirt_cols[0]
                elif depth <= 16:
                    col = rock_cols[(ix + iy) % 2]
                else:
                    col = rock_cols[2] if (y_coords[iy] < -65.0) else rock_cols[1]
                grid[ix, iy, iz] = col

    tree_count = 0
    for ix in range(4, sx - 4, 5):
        for iz in range(4, sz - 4, 5):
            if not inside_island[ix, iz]:
                continue
            ud = float(urban_dist[ix, iz])
            rt = float(rim_t[ix, iz])
            if ud < 10.0 or rt > 0.76:
                continue
            h = ((ix * 73856093) ^ (iz * 19349663)) & 0xFFFF
            if (h % 100) < 22:
                y_base = int(top_iy[ix, iz]) + 1
                trunk_h = 2 + (h % 3)
                if y_base + trunk_h + 3 >= sy:
                    continue
                for ty in range(trunk_h):
                    grid[ix, y_base + ty, iz] = trunk_col
                cy = y_base + trunk_h
                crad = 2 if (h % 3 != 0) else 1
                for dx in range(-crad, crad + 1):
                    for dy in range(-1, crad + 1):
                        for dz in range(-crad, crad + 1):
                            if dx * dx + dy * dy * 1.4 + dz * dz <= crad * crad + 0.8:
                                nx, ny, nz = ix + dx, cy + dy, iz + dz
                                if 0 <= nx < sx and 0 <= ny < sy and 0 <= nz < sz and grid[nx, ny, nz] == 0:
                                    grid[nx, ny, nz] = leaf_cols[(nx + ny + nz + h) % 3]
                tree_count += 1
            elif (h % 100) >= 94:
                y_base = int(top_iy[ix, iz]) + 1
                if y_base + 1 < sy:
                    grid[ix, y_base, iz] = rock_cols[0]
                    if ix + 1 < sx:
                        grid[ix + 1, y_base, iz] = rock_cols[1]

    print(f"[VoxelTerrain] Placed {tree_count} perimeter voxel trees on rolling grass hills!")

    origin = np.array([ix_min, iy_min, iz_min], dtype=np.float64)
    tile_x = math.ceil(sx / 5)
    tile_z = math.ceil(sz / 6)
    terrain_shapes: list[dict[str, Any]] = []

    for tx in range(5):
        for tz in range(6):
            xa, xb = tx * tile_x, min(sx, (tx + 1) * tile_x)
            za, zb = tz * tile_z, min(sz, (tz + 1) * tile_z)
            if xa >= xb or za >= zb:
                continue
            sub_grid = grid[xa:xb, :, za:zb]
            sub_origin = origin + np.array([xa, 0, za], dtype=np.float64) * vs
            sh = pack_grid_to_shape(f"IslandTerrain_{tx}_{tz}", sub_grid, sub_origin, vs, "terrain", is_terrain=True)
            if sh:
                terrain_shapes.append(sh)

    return terrain_shapes


class StrictAdjacentBatcher(city_mod.CityBatcher):
    def __init__(self, materials: dict[str, bpy.types.Material]) -> None:
        super().__init__(materials, trees=None)
        self.surface_buckets: dict[str, bmesh.types.BMesh] = {}
        self.group_buckets: dict[str, dict[str, bmesh.types.BMesh]] = defaultdict(dict)
        self.sign_objects: list[tuple[str, bpy.types.Object]] = []
        self._group = "Neighbor"

    def set_group(self, g: str) -> None:
        self._group = g

    def _sbm(self, mat_key: str) -> bmesh.types.BMesh:
        bm = self.surface_buckets.get(mat_key)
        if bm is None:
            bm = bmesh.new()
            self.surface_buckets[mat_key] = bm
        return bm

    def _gbm(self, mat_key: str, cx: float, cy: float) -> bmesh.types.BMesh:
        lx, ly = cx - CAMPUS_CX, cy - CAMPUS_CY
        if self._group == "WestAdj":
            if lx < -60.0 and -140.0 <= ly <= -35.0:
                gkey = "WestAdj_Everrich"
            elif lx < -40.0 and ly > -35.0:
                gkey = "WestAdj_LamSon"
            elif ly < -140.0 and lx >= 20.0:
                gkey = "SGU_East"
            elif lx >= 70.0 and -140.0 <= ly <= 30.0:
                gkey = "NVC_East"
            else:
                gkey = "WestAdj_Other"
        elif self._group == "UrbanInfill":
            if lx < -50.0:
                gkey = "UrbanInfill_W"
            elif ly < 0.0:
                gkey = "UrbanInfill_S"
            else:
                gkey = "UrbanInfill_N"
        else:
            gkey = self._group
        gb = self.group_buckets[gkey]
        bm = gb.get(mat_key)
        if bm is None:
            bm = bmesh.new()
            gb[mat_key] = bm
        return bm

    def add_flat_poly(self, mat_key: str, pts: list[tuple[float, float]], z: float) -> None:
        if mat_key == "city_apron" or len(pts) < 3:
            return
        clipped = [
            (
                max(URBAN_X0 + 1.0, min(URBAN_X1 - 1.0, x - CAMPUS_CX)),
                max(URBAN_Y0 + 1.0, min(URBAN_Y1 - 1.0, y - CAMPUS_CY)),
            )
            for x, y in pts
        ]
        bm = self._sbm(mat_key)
        try:
            bm.faces.new([bm.verts.new((lx, ly, z)) for lx, ly in clipped])
        except ValueError:
            pass

    def add_road_strip(self, mat_key: str, pts: list[tuple[float, float]], width: float, z: float) -> None:
        if len(pts) < 2:
            return
        bm = self._sbm(mat_key)
        hw = width * 0.5
        for i in range(len(pts) - 1):
            x0, y0 = pts[i][0] - CAMPUS_CX, pts[i][1] - CAMPUS_CY
            x1, y1 = pts[i + 1][0] - CAMPUS_CX, pts[i + 1][1] - CAMPUS_CY
            if not (in_urban_box(x0, y0, 3.0) and in_urban_box(x1, y1, 3.0)):
                continue
            dx, dy = x1 - x0, y1 - y0
            seg_l = math.hypot(dx, dy)
            if seg_l < 0.25:
                continue
            nx, ny = -dy / seg_l * hw, dx / seg_l * hw
            try:
                bm.faces.new((
                    bm.verts.new((x0 - nx, y0 - ny, z)),
                    bm.verts.new((x0 + nx, y0 + ny, z)),
                    bm.verts.new((x1 + nx, y1 + ny, z)),
                    bm.verts.new((x1 - nx, y1 - ny, z)),
                ))
            except ValueError:
                pass

    def add_tree(self, x: float, y: float, z0: float = 0.0, scale: float = 1.0, variant: int = 0, kind: str | None = None) -> None:
        lx, ly = x - CAMPUS_CX, y - CAMPUS_CY
        if not in_urban_box(lx, ly, 3.2):
            return
        trunk_mat = "tree_trunk" if "tree_trunk" in self.materials else "wood_brown"
        leaf_mat = "tree_foliage_a" if "tree_foliage_a" in self.materials else "shrub_green"
        bm_tr = self._gbm(trunk_mat, x, y)
        bm_fo = self._gbm(leaf_mat, x, y)
        if kind == "palm":
            h_tr = 5.4 * scale
            bmesh.ops.create_cone(bm_tr, cap_ends=True, segments=6, radius1=0.28 * scale, radius2=0.16 * scale, depth=h_tr, matrix=Matrix.Translation((lx, ly, z0 + h_tr * 0.5)))
            for ai in range(5):
                ang = ai * (2.0 * math.pi / 5.0) + variant * 0.7
                fx, fy = lx + math.cos(ang) * 1.15 * scale, ly + math.sin(ang) * 1.15 * scale
                bmesh.ops.create_icosphere(bm_fo, subdivisions=1, radius=1.15 * scale, matrix=Matrix.Translation((fx, fy, z0 + h_tr + 0.5 * scale)))
            return
        bmesh.ops.create_cone(bm_tr, cap_ends=True, segments=6, radius1=0.34 * scale, radius2=0.20 * scale, depth=3.4 * scale, matrix=Matrix.Translation((lx, ly, z0 + 1.7 * scale)))
        bmesh.ops.create_icosphere(bm_fo, subdivisions=1, radius=2.55 * scale, matrix=Matrix.Translation((lx, ly, z0 + 5.2 * scale)))
        off = 1.05 * scale
        a0 = (variant * 1.7) % (2.0 * math.pi)
        bmesh.ops.create_icosphere(bm_fo, subdivisions=1, radius=1.85 * scale, matrix=Matrix.Translation((lx + math.cos(a0) * off, ly + math.sin(a0) * off, z0 + 4.7 * scale)))

    def add_box(
        self,
        mat_key: str,
        cx: float,
        cy: float,
        z0: float,
        sx: float,
        sy: float,
        sz: float,
        yaw_rad: float = 0.0,
        pitch_rad: float = 0.0,
        roll_rad: float = 0.0,
    ) -> None:
        if sx <= 0.01 or sy <= 0.01 or sz <= 0.01:
            return
        lx, ly = cx - CAMPUS_CX, cy - CAMPUS_CY
        is_ground_mat = mat_key in (
            "grass_lawn",
            "pool_water",
            "sidewalk_paver",
            "campus_yard",
            "asphalt_road",
            "road_line_white",
            "road_line_yellow",
            "lamson_turf_dark",
            "lamson_turf_light",
            "lamson_court_blue",
            "lamson_court_red",
        )
        is_flat_surface = is_ground_mat and sz <= 0.45 and z0 <= 0.25
        if is_flat_surface and abs(yaw_rad) < 1e-4 and abs(pitch_rad) < 1e-4 and abs(roll_rad) < 1e-4:
            bx0 = max(URBAN_X0 + 0.5, lx - sx * 0.5)
            bx1 = min(URBAN_X1 - 0.5, lx + sx * 0.5)
            by0 = max(URBAN_Y0 + 0.5, ly - sy * 0.5)
            by1 = min(URBAN_Y1 - 0.5, ly + sy * 0.5)
            if bx1 <= bx0 + 0.05 or by1 <= by0 + 0.05:
                return
            lx, ly = 0.5 * (bx0 + bx1), 0.5 * (by0 + by1)
            sx, sy = bx1 - bx0, by1 - by0
            bm = self._sbm(mat_key)
        else:
            if not box_in_urban(lx, ly, sx * 0.5, sy * 0.5):
                return
            bm = self._sbm(mat_key) if is_flat_surface else self._gbm(mat_key, cx, cy)
        m = (
            Matrix.Translation((lx, ly, z0 + sz * 0.5))
            @ Matrix.Rotation(yaw_rad, 4, "Z")
            @ Matrix.Rotation(pitch_rad, 4, "Y")
            @ Matrix.Rotation(roll_rad, 4, "X")
            @ Matrix.Diagonal((sx, sy, sz, 1.0))
        )
        bmesh.ops.create_cube(bm, size=1.0, matrix=m)

    def add_cylinder(
        self,
        mat_key: str,
        cx: float,
        cy: float,
        z0: float,
        r1: float,
        r2: float,
        h: float,
        segs: int = 12,
        rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
    ) -> None:
        if h <= 0.01:
            return
        lx, ly = cx - CAMPUS_CX, cy - CAMPUS_CY
        r = max(r1, r2)
        if not box_in_urban(lx, ly, r, r):
            return
        bm = self._gbm(mat_key, cx, cy)
        m = Matrix.Translation((lx, ly, z0 + h * 0.5)) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=h, matrix=m)

    def add_pyramid(
        self,
        mat_key: str,
        cx: float,
        cy: float,
        z0: float,
        sx: float,
        sy: float,
        sz: float,
        top_scale: float = 0.04,
        yaw_rad: float = 0.0,
    ) -> None:
        lx, ly = cx - CAMPUS_CX, cy - CAMPUS_CY
        if not box_in_urban(lx, ly, sx * 0.5, sy * 0.5):
            return
        bm = self._gbm(mat_key, cx, cy)
        rot = Matrix.Rotation(yaw_rad, 4, "Z")
        t = Matrix.Translation((lx, ly, z0))
        hx, hy = sx * 0.5, sy * 0.5
        tx, ty = hx * top_scale, hy * top_scale
        b_pts = [(-hx, -hy, 0.0), (hx, -hy, 0.0), (hx, hy, 0.0), (-hx, hy, 0.0)]
        t_pts = [(-tx, -ty, sz), (tx, -ty, sz), (tx, ty, sz), (-tx, ty, sz)]
        vb = [bm.verts.new(t @ rot @ Vector(p)) for p in b_pts]
        vt = [bm.verts.new(t @ rot @ Vector(p)) for p in t_pts]
        for fv in (
            (vb[0], vb[3], vb[2], vb[1]),
            (vt[0], vt[1], vt[2], vt[3]),
            (vb[0], vb[1], vt[1], vt[0]),
            (vb[1], vb[2], vt[2], vt[1]),
            (vb[2], vb[3], vt[3], vt[2]),
            (vb[3], vb[0], vt[0], vt[3]),
        ):
            try:
                bm.faces.new(fv)
            except ValueError:
                pass

    def add_hipped_roof(
        self,
        mat_key: str,
        cx: float,
        cy: float,
        z0: float,
        sx: float,
        sy: float,
        ridge_h: float,
        overhang: float = 0.65,
        yaw_rad: float = 0.0,
        gable: bool = False,
    ) -> None:
        lx, ly = cx - CAMPUS_CX, cy - CAMPUS_CY
        if not box_in_urban(lx, ly, sx * 0.5 + overhang, sy * 0.5 + overhang):
            return
        bm = self._gbm(mat_key, cx, cy)
        rot = Matrix.Rotation(yaw_rad, 4, "Z")
        t = Matrix.Translation((lx, ly, z0))
        hx, hy = sx * 0.5 + overhang, sy * 0.5 + overhang
        if sx >= sy:
            rx = hx if gable else max(0.25, hx - hy * 0.85)
            ry = 0.08
        else:
            rx = 0.08
            ry = hy if gable else max(0.25, hy - hx * 0.85)
        b_pts = [(-hx, -hy, 0.0), (hx, -hy, 0.0), (hx, hy, 0.0), (-hx, hy, 0.0)]
        t_pts = [(-rx, -ry, ridge_h), (rx, -ry, ridge_h), (rx, ry, ridge_h), (-rx, ry, ridge_h)]
        vb = [bm.verts.new(t @ rot @ Vector(p)) for p in b_pts]
        vt = [bm.verts.new(t @ rot @ Vector(p)) for p in t_pts]
        for fv in (
            (vb[0], vb[3], vb[2], vb[1]),
            (vt[0], vt[1], vt[2], vt[3]),
            (vb[0], vb[1], vt[1], vt[0]),
            (vb[1], vb[2], vt[2], vt[1]),
            (vb[2], vb[3], vt[3], vt[2]),
            (vb[3], vb[0], vt[0], vt[3]),
        ):
            try:
                bm.faces.new(fv)
            except ValueError:
                pass

    def add_prism_poly(self, mat_key: str, pts: list[tuple[float, float]], z0: float, z1: float) -> None:
        if len(pts) < 3 or z1 <= z0 + 0.01:
            return
        local_pts = [(p[0] - CAMPUS_CX, p[1] - CAMPUS_CY) for p in pts]
        if any(not in_urban_box(lx, ly, 1.0) for lx, ly in local_pts):
            return
        cx = sum(p[0] for p in pts) / len(pts)
        cy = sum(p[1] for p in pts) / len(pts)
        bm = self._gbm(mat_key, cx, cy)
        bot = [bm.verts.new((lx, ly, z0)) for lx, ly in local_pts]
        top = [bm.verts.new((lx, ly, z1)) for lx, ly in local_pts]
        n = len(local_pts)
        try:
            bm.faces.new(list(reversed(bot)))
            bm.faces.new(top)
        except ValueError:
            pass
        for i in range(n):
            j = (i + 1) % n
            try:
                bm.faces.new((bot[i], bot[j], top[j], top[i]))
            except ValueError:
                pass

    def add_sign_panel(self, mat_key: str, cx: float, cy: float, cz: float, width: float, height: float, yaw_rad: float, collection: bpy.types.Collection, name: str) -> None:
        lx, ly = cx - CAMPUS_CX, cy - CAMPUS_CY
        if not in_urban_box(lx, ly, 2.0):
            return
        bm = bmesh.new()
        hw, hh = width * 0.5, height * 0.5
        f = bm.faces.new((bm.verts.new((-hw, 0, -hh)), bm.verts.new((hw, 0, -hh)), bm.verts.new((hw, 0, hh)), bm.verts.new((-hw, 0, hh))))
        uv = bm.loops.layers.uv.verify()
        for loop, uvc in zip(f.loops, ((0, 0), (1, 0), (1, 1), (0, 1))):
            loop[uv].uv = uvc
        bmesh.ops.transform(bm, matrix=Matrix.Translation((lx, ly, cz)) @ Matrix.Rotation(yaw_rad, 4, "Z"), verts=bm.verts)
        mesh = bpy.data.meshes.new(name)
        mesh.materials.append(self.materials[mat_key])
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(name, mesh)
        collection.objects.link(obj)
        if self._group == "WestAdj":
            if lx < -60.0 and -140.0 <= ly <= -35.0:
                gkey = "WestAdj_Everrich"
            elif lx < -40.0 and ly > -35.0:
                gkey = "WestAdj_LamSon"
            elif ly < -140.0 and lx >= 20.0:
                gkey = "SGU_East"
            elif lx >= 70.0 and -140.0 <= ly <= 30.0:
                gkey = "NVC_East"
            else:
                gkey = "WestAdj_Other"
        else:
            gkey = self._group
        self.sign_objects.append((gkey, obj))


def classify_campus_shape(obj_name: str, col_name: str) -> str:
    n = obj_name
    if col_name == "00_Terrain_Roads_Context":
        if any(k in n for k in ("BusStop", "UtilityBoxes", "Bollards")):
            return "HCMUE_StreetFixtures"
        return "__GROUND__"
    if n.startswith(("BlockA_", "SanhA_")):
        return "HCMUE_BlockA"
    if n.startswith(("Gate1_", "Gate2_", "Fence280_")):
        return "HCMUE_FrontGateFence"
    if n.startswith("BlockB_"):
        return "HCMUE_BlockB"
    if n.startswith(("BlockC_", "CanteenPatio_", "LinkAC_", "CanopyBC_")):
        return "HCMUE_BlockC"
    if n.startswith(("Gym_", "Gate221_")):
        return "HCMUE_Gym"
    if n.startswith("LibraryG_"):
        return "HCMUE_LibraryG"
    if n.startswith("AnnexWestD_"):
        return "HCMUE_AnnexWestD"
    if n.startswith("HallD_"):
        return "HCMUE_HallD"
    if n.startswith(("HCMUS_Enclave", "HCMUS_Fence", "HCMUS_NuclearLab")):
        return "HCMUE_EnclaveHCMUS"
    if n.startswith("BlockH_"):
        return "HCMUE_BlockH"
    if n.startswith("BlockK_"):
        return "HCMUE_BlockK"
    if n.startswith(("NorthWestWing_", "BlueShed_", "CourtM_")):
        return "HCMUE_CourtM_NWWing"
    if n.startswith("THTH_"):
        return "HCMUE_THTH_Colonial"
    if n.startswith("BlockJ_"):
        return "HCMUE_BlockJ"
    if n.startswith("BlockI_"):
        return "HCMUE_BlockI"
    if n.startswith("HeroBaobab_"):
        return "HCMUE_HeroBaobab"
    if any(k in n for k in ("OilTree_", "ParkTree_", "ShadeTree_", "RoyalPalm_")):
        return "HCMUE_Trees"
    if any(k in n for k in ("Moto_", "Bike_", "Sedan_", "West_BikeCanopy", "NgoGiaoThuong_")):
        return "HCMUE_ParkingVehicles"
    return "HCMUE_PropsFixtures"


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    palette = VoxelPalette()
    all_shapes: list[dict[str, Any]] = []

    bpy.ops.wm.read_factory_settings(use_empty=True)
    osm = json.loads(city_mod.OSM_PATH.read_text(encoding="utf-8"))
    micro = json.loads(city_mod.MICRO_PATH.read_text(encoding="utf-8"))
    hcmue_poly = [(float(p[0]), float(p[1])) for p in micro["campusGeometry"]["boundaryPolygonM"]]
    nodes = {el["id"]: (el["lat"], el["lon"]) for el in osm["elements"] if el["type"] == "node"}
    ways = {el["id"]: el for el in osm["elements"] if el["type"] == "way"}
    relations = [el for el in osm["elements"] if el["type"] == "relation"]

    col_signs = bpy.data.collections.new("Tmp_AdjSigns")
    bpy.context.scene.collection.children.link(col_signs)
    materials = city_mod.build_city_materials()
    batch = StrictAdjacentBatcher(materials)
    handled_ways: set[int] = set(city_mod.HCMUE_EXCLUDED_WAYS)

    batch.set_group("SGU")
    city_mod.build_sgu_campus(batch, ways, nodes, col_signs, handled_ways)
    batch.set_group("HCMUS")
    city_mod.build_hcmus_campus(batch, ways, nodes, col_signs, handled_ways)
    batch.set_group("LHP")
    city_mod.build_le_hong_phong_campus(batch, ways, nodes, col_signs, handled_ways)
    batch.set_group("WestAdj")
    city_mod.build_secondary_landmarks(batch, ways, nodes, col_signs, handled_ways)

    batch.set_group("UrbanInfill")
    infill_count = 0
    for rel in relations:
        if rel["id"] == 16007682:
            continue
        if "building" not in rel.get("tags", {}):
            continue
        for mem in rel.get("members", []):
            if mem.get("type") == "way" and mem.get("role") == "outer" and mem["ref"] in ways:
                wid = mem["ref"]
                if wid in handled_ways or wid in city_mod.HCMUE_EXCLUDED_WAYS:
                    continue
                handled_ways.add(wid)
                pts = city_mod.ensure_ccw([city_mod.latlon_to_xy(*nodes[nid]) for nid in ways[wid]["nodes"] if nid in nodes])
                if len(pts) < 3:
                    continue
                if any(not in_urban_box(p[0] - CAMPUS_CX, p[1] - CAMPUS_CY, 2.0) for p in pts):
                    continue
                cx, cy = city_mod.poly_centroid(pts)
                if city_mod.pt_in_poly(cx, cy, hcmue_poly):
                    continue
                batch.add_prism_poly("urban_cream", pts, 0.0, 14.0)
                batch.add_prism_poly("roof_concrete", pts, 14.0, 14.45)
                infill_count += 1

    for wid, w in ways.items():
        if wid in handled_ways or wid in city_mod.HCMUE_EXCLUDED_WAYS:
            continue
        tags = w.get("tags", {})
        if "building" not in tags:
            continue
        pts = city_mod.ensure_ccw([city_mod.latlon_to_xy(*nodes[nid]) for nid in w.get("nodes", []) if nid in nodes])
        if len(pts) < 3:
            continue
        if any(not in_urban_box(p[0] - CAMPUS_CX, p[1] - CAMPUS_CY, 2.0) for p in pts):
            continue
        cx, cy = city_mod.poly_centroid(pts)
        if city_mod.pt_in_poly(cx, cy, hcmue_poly):
            continue
        x0, x1, y0, y1 = city_mod.poly_bbox(pts)
        bw, bd = x1 - x0, y1 - y0
        area = abs(city_mod.poly_area_signed(pts))
        if area < 8.0:
            continue

        h_val = 0.0
        if "height" in tags:
            try:
                h_val = float(str(tags["height"]).replace("m", "").strip())
            except ValueError:
                h_val = 0.0
        if h_val <= 1.0 and "building:levels" in tags:
            try:
                h_val = float(tags["building:levels"]) * 3.45
            except ValueError:
                h_val = 0.0
        if h_val <= 1.0:
            r_h = city_mod.det_hash(wid)
            name_low = tags.get("name", "").lower()
            if "chung cư" in name_low or "hotel" in name_low or "khách sạn" in name_low:
                h_val = 26.0 + r_h * 18.0
            elif area > 800.0:
                h_val = 14.0 + r_h * 14.0
            elif area > 220.0:
                h_val = 10.5 + r_h * 9.0
            else:
                h_val = 9.5 + r_h * 8.5

        wall_m = city_mod.URBAN_WALL_PALETTE[int(city_mod.det_hash(f"w_{wid}") * len(city_mod.URBAN_WALL_PALETTE)) % len(city_mod.URBAN_WALL_PALETTE)]
        roof_m = city_mod.URBAN_ROOF_PALETTE[int(city_mod.det_hash(f"r_{wid}") * len(city_mod.URBAN_ROOF_PALETTE)) % len(city_mod.URBAN_ROOF_PALETTE)]
        batch.add_prism_poly(wall_m, pts, 0.0, h_val)
        batch.add_prism_poly(roof_m, pts, h_val, h_val + 0.45)
        if bw > 5.0 and bd > 5.0:
            n_fl = min(8, max(2, int(h_val / 3.6)))
            for fl in range(1, n_fl):
                zf = fl * 3.4
                batch.add_box("glass_dark", cx, cy, zf, bw * 0.84, bd + 0.16, 1.35)
                batch.add_box("glass_dark", cx, cy, zf, bw + 0.16, bd * 0.84, 1.35)
        infill_count += 1

    existing_local_bbs: list[tuple[float, float, float, float]] = []
    for w in ways.values():
        if "building" not in w.get("tags", {}):
            continue
        wpts = [city_mod.latlon_to_xy(*nodes[nid]) for nid in w.get("nodes", []) if nid in nodes]
        if len(wpts) >= 3:
            bx0, bx1, by0, by1 = city_mod.poly_bbox(wpts)
            existing_local_bbs.append((bx0 - CAMPUS_CX, bx1 - CAMPUS_CX, by0 - CAMPUS_CY, by1 - CAMPUS_CY))

    empty_parcels = [
        (-188.0, -76.0, 154.0, 240.0, 19.0, 21.0),
    ]
    synth_count = 0
    for fx0, fx1, fy0, fy1, step_x, step_y in empty_parcels:
        lx = fx0
        while lx <= fx1:
            ly = fy0
            while ly <= fy1:
                overlaps = False
                for bx0, bx1, by0, by1 in existing_local_bbs:
                    if (bx0 - 9.0) <= lx <= (bx1 + 9.0) and (by0 - 9.0) <= ly <= (by1 + 9.0):
                        overlaps = True
                        break
                if not overlaps:
                    ox, oy = lx + CAMPUS_CX, ly + CAMPUS_CY
                    if not city_mod.pt_in_poly(ox, oy, hcmue_poly):
                        h1 = city_mod.det_hash(f"d5_fill_{lx:.0f}_{ly:.0f}")
                        h2 = city_mod.det_hash(f"d5_fill2_{lx:.0f}_{ly:.0f}")
                        bw = 11.0 + h1 * 4.5
                        bd = 11.5 + h2 * 4.5
                        bh = 10.5 + ((h1 * 6.7 + h2 * 4.9) % 1.0) * 11.5
                        wm = city_mod.URBAN_WALL_PALETTE[int(h1 * 100) % len(city_mod.URBAN_WALL_PALETTE)]
                        rm = city_mod.URBAN_ROOF_PALETTE[int(h2 * 100) % len(city_mod.URBAN_ROOF_PALETTE)]
                        batch.add_box(wm, ox, oy, 0.0, bw, bd, bh)
                        batch.add_box(rm, ox, oy, bh, bw + 0.3, bd + 0.3, 0.45)
                        n_fl = min(6, max(2, int(bh / 3.6)))
                        for fl in range(1, n_fl):
                            zf = fl * 3.4
                            batch.add_box("glass_dark", ox, oy, zf, bw * 0.82, bd + 0.16, 1.3)
                            batch.add_box("glass_dark", ox, oy, zf, bw + 0.16, bd * 0.82, 1.3)
                        synth_count += 1
                ly += step_y
            lx += step_x

    # Upgraded 3-Carriageway Divided Nguyen Van Cu Boulevard + ADV x NVC Intersection + Planted Medians & Trees
    batch.set_group("NVC_Boulevard")
    z_nvc_top = 0.015
    batch.add_box("asphalt_road", 196.0, 122.5, z_nvc_top - 0.14, 29.0, 575.0, 0.14)
    batch.add_box("asphalt_road", 48.0, -21.2, -0.14, 446.0, 5.8, 0.14)
    batch.add_box("asphalt_road", 232.0, -14.1, z_nvc_top - 0.14, 88.0, 20.0, 0.14)

    for sy0, sy1 in [(-125.0, -24.5), (0.0, 140.5), (254.0, 372.0)]:
        batch.add_box("sidewalk_paver", 179.8, 0.5 * (sy0 + sy1), -0.06, 3.6, sy1 - sy0, 0.15)
        yc, ci = sy0, 0
        while yc < sy1 - 0.4:
            batch.add_box("curb_red" if ci % 2 == 0 else "trim_white", 181.6, yc + 0.75, 0.0, 0.28, 1.46, 0.15)
            yc += 1.5
            ci += 1
    for sy0, sy1 in [(-125.0, -24.5), (-3.5, 372.0)]:
        batch.add_box("sidewalk_paver", 212.5, 0.5 * (sy0 + sy1), -0.06, 4.2, sy1 - sy0, 0.15)
        yc, ci = sy0, 0
        while yc < sy1 - 0.4:
            batch.add_box("curb_red" if ci % 2 == 0 else "trim_white", 210.4, yc + 0.75, 0.0, 0.28, 1.46, 0.15)
            yc += 1.5
            ci += 1

    for my0, my1 in [(-124.0, -28.0), (2.0, 175.0), (197.0, 313.0), (334.0, 370.0)]:
        mlen, mcy = my1 - my0, 0.5 * (my0 + my1)
        for mx in (187.6, 204.4):
            batch.add_box("median_curb", mx, mcy, 0.01, 2.35, mlen, 0.22)
            batch.add_box("shrub_green", mx, mcy, 0.22, 1.65, max(1.0, mlen - 2.4), 0.36)
            batch.add_box("curb_red", mx, my0 + 0.55, 0.02, 2.38, 1.1, 0.24)
            batch.add_box("curb_red", mx, my1 - 0.55, 0.02, 2.38, 1.1, 0.24)
            ty = my0 + 7.5
            while ty <= my1 - 6.5:
                if not (283.0 <= ty <= 298.0):
                    batch.add_tree(mx, ty, 0.22, scale=1.08, variant=int(abs(ty + mx)))
                ty += 19.0
            ly_lamp = my0 + 16.0
            while ly_lamp <= my1 - 10.0:
                if not (283.0 <= ly_lamp <= 298.0):
                    batch.add_streetlamp(mx, ly_lamp, 0.22, arm_yaw_rad=0.0 if mx < 196.0 else math.pi)
                ly_lamp += 34.0

    for tx_sig, ty_sig, yaw_sig in [
        (187.6, -27.2, 0.0), (204.4, 2.8, math.pi),
        (180.5, -2.5, -math.pi * 0.5), (211.5, -25.2, math.pi * 0.5),
    ]:
        batch.add_cylinder("iron_dark", tx_sig, ty_sig, 0.0, 0.14, 0.11, 5.8, segs=8)
        batch.add_box("iron_dark", tx_sig + math.cos(yaw_sig) * 2.2, ty_sig + math.sin(yaw_sig) * 2.2, 5.5, 4.4, 0.18, 0.18, yaw_rad=yaw_sig)

    z_line = z_nvc_top + 0.012
    for dy_dash in range(-122, 370, 8):
        in_xwalk = (-28 <= dy_dash <= 2) or (181 <= dy_dash <= 192) or (318 <= dy_dash <= 330)
        if not in_xwalk:
            batch.add_box("road_line_white", 192.4, float(dy_dash), z_line, 0.18, 3.6, 0.02)
            batch.add_box("road_line_white", 199.6, float(dy_dash), z_line, 0.18, 3.6, 0.02)
            batch.add_box("road_line_white", 184.0, float(dy_dash), z_line, 0.14, 2.8, 0.02)
            batch.add_box("road_line_white", 208.0, float(dy_dash), z_line, 0.14, 2.8, 0.02)
    for y0_seg, y1_seg in [(-122.0, -28.0), (2.0, 180.0), (193.0, 317.0), (330.0, 370.0)]:
        cy_s, slen = 0.5 * (y0_seg + y1_seg), y1_seg - y0_seg
        batch.add_box("road_line_yellow", 195.8, cy_s, z_line, 0.14, slen, 0.02)
        batch.add_box("road_line_yellow", 196.2, cy_s, z_line, 0.14, slen, 0.02)
    for y_cross in (-26.0, -1.5, 186.5, 323.5):
        for k in range(-9, 10):
            batch.add_box("road_line_white", 196.0 + k * 1.35, y_cross, z_line, 0.55, 4.4, 0.02)
    for x_cross in (179.5, 212.5):
        for k in range(-6, 7):
            batch.add_box("road_line_white", x_cross, -14.1 + k * 1.35, z_line, 4.2, 0.55, 0.02)

    for ax in range(-105, 170, 22):
        if 14 <= ax <= 42:
            continue
        batch.add_tree(float(ax), -26.2, 0.0, scale=1.05, variant=abs(ax))
        batch.add_streetlamp(float(ax) + 8.0, -25.2, 0.06, arm_yaw_rad=math.pi * 0.5)
    for ay in range(145, 370, 24):
        if (174 <= ay <= 200) or (308 <= ay <= 338) or (283 <= ay <= 298):
            continue
        batch.add_tree(179.8, float(ay), 0.0, scale=1.08, variant=abs(ay))
        batch.add_streetlamp(180.8, float(ay) + 10.0, 0.06, arm_yaw_rad=0.0)
    for ay in range(-122, 370, 26):
        if (-29 <= ay <= 2) or (283 <= ay <= 298):
            continue
        batch.add_tree(212.5, float(ay), 0.0, scale=1.08, variant=abs(ay) + 1)

    print(f"[UrbanInfill] Added {infill_count} real OSM buildings + {synth_count} Saigon shophouses + full 3-carriageway NVC Boulevard")

    for w in ways.values():
        hw = w.get("tags", {}).get("highway")
        if hw not in city_mod.ROAD_WIDTHS:
            continue
        pts = [city_mod.latlon_to_xy(*nodes[nid]) for nid in w.get("nodes", []) if nid in nodes]
        if len(pts) < 2:
            continue
        clipped: list[tuple[float, float]] = []
        for p in pts:
            in_hcmue_apron = (-22.0 <= p[0] <= 192.0 and -21.0 <= p[1] <= 275.0)
            if in_urban_box(p[0] - CAMPUS_CX, p[1] - CAMPUS_CY, 4.0) and not in_hcmue_apron:
                clipped.append(p)
            else:
                if len(clipped) >= 2:
                    batch.add_road_strip("asphalt_road", clipped, city_mod.ROAD_WIDTHS[hw], -0.18)
                clipped = []
        if len(clipped) >= 2:
            batch.add_road_strip("asphalt_road", clipped, city_mod.ROAD_WIDTHS[hw], -0.18)

    col_adj = bpy.data.collections.new("Tmp_AdjObjs")
    bpy.context.scene.collection.children.link(col_adj)
    signs_by_g: dict[str, list[bpy.types.Object]] = defaultdict(list)
    for gk, so in batch.sign_objects:
        signs_by_g[gk].append(so)

    sampler_city = MaterialSampler()
    id_mat = Matrix.Identity(4)

    for gkey, mat_bms in sorted(batch.group_buckets.items()):
        grp_objs: list[bpy.types.Object] = []
        for mk, bm in mat_bms.items():
            if len(bm.faces) == 0:
                bm.free()
                continue
            m = bpy.data.meshes.new(f"_adj_{gkey}_{mk}")
            m.materials.append(materials[mk])
            bm.to_mesh(m)
            bm.free()
            o = bpy.data.objects.new(f"_adj_{gkey}_{mk}", m)
            col_adj.objects.link(o)
            grp_objs.append(o)
        grp_objs.extend(signs_by_g.get(gkey, []))
        if not grp_objs:
            continue
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        shapes = voxelize_objects_to_shapes(
            f"Adj_{gkey}", grp_objs, id_mat, VOXEL_SIZE_NEIGHBOR, sampler_city, palette, depsgraph, "neighbor",
            max_tile_span_m=64.0, add_interior_grid=True
        )
        for sh in shapes:
            if sh["origin"][1] > 1.8:
                print(f"  [FLOATING WARNING] {sh['id']} starts at y={sh['origin'][1]:.2f}m!")
        all_shapes.extend(shapes)

    g_vs = VOXEL_SIZE_GROUND
    g_origin = np.array([math.floor((URBAN_X0 - 4.0) / g_vs) * g_vs, GROUND_ORIGIN_Y, math.floor((-URBAN_Y1 - 4.0) / g_vs) * g_vs], dtype=np.float64)
    g_sx = int(math.ceil((URBAN_X1 + 4.0 - g_origin[0]) / g_vs))
    g_sy = GROUND_LAYER_COUNT
    g_sz = int(math.ceil((-URBAN_Y0 + 4.0 - g_origin[2]) / g_vs))
    urban_ground_grid = np.zeros((g_sx, g_sy, g_sz), dtype=np.uint8)

    adj_ground_objs: list[bpy.types.Object] = []
    for mk, s_bm in batch.surface_buckets.items():
        if len(s_bm.faces) == 0:
            s_bm.free()
            continue
        sm = bpy.data.meshes.new(f"AdjSurface_{mk}")
        sm.materials.append(materials[mk])
        s_bm.to_mesh(sm)
        s_bm.free()
        so = bpy.data.objects.new(f"AdjSurface_{mk}", sm)
        col_adj.objects.link(so)
        adj_ground_objs.append(so)
    if adj_ground_objs:
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        rasterize_objects_into_grid(adj_ground_objs, id_mat, g_origin, urban_ground_grid, g_vs, sampler_city, palette, depsgraph)

    bpy.ops.wm.open_mainfile(filepath=str(VENDOR_REPO / "models" / "hcmue_campus_3d.blend"))
    shift_mat = Matrix.Translation((-CAMPUS_CX, -CAMPUS_CY, 0.0))
    ground_objs: list[bpy.types.Object] = []
    shape_groups: dict[str, list[bpy.types.Object]] = defaultdict(list)

    for obj in list(bpy.data.objects):
        if obj.type != "MESH" or obj.name == "Context_Apron":
            continue
        col_name = obj.users_collection[0].name if obj.users_collection else ""
        sk = classify_campus_shape(obj.name, col_name)
        if sk == "__GROUND__":
            ground_objs.append(obj)
        else:
            shape_groups[sk].append(obj)

    sampler_campus = MaterialSampler()
    depsgraph = bpy.context.evaluated_depsgraph_get()

    if ground_objs:
        rasterize_objects_into_grid(ground_objs, shift_mat, g_origin, urban_ground_grid, g_vs, sampler_campus, palette, depsgraph)

    top_surf = urban_ground_grid[:, 2, :].copy()
    mid_fill = urban_ground_grid[:, 1, :]
    bot_fill = urban_ground_grid[:, 0, :]
    top_surf = np.where(top_surf > 0, top_surf, np.where(mid_fill > 0, mid_fill, bot_fill))
    has_ground = top_surf > 0
    sub_slab_pid = palette.add_rgb_kind(96, 94, 92, MAT_KIND_ID["terrain"])
    urban_ground_grid[:, 2, :] = top_surf
    urban_ground_grid[:, 1, :] = np.where(has_ground, sub_slab_pid, 0)
    urban_ground_grid[:, 0, :] = np.where(has_ground, sub_slab_pid, 0)

    g_tile_vox = max(24, int(round(75.0 / g_vs)))
    gnx = max(1, math.ceil(g_sx / g_tile_vox))
    gnz = max(1, math.ceil(g_sz / g_tile_vox))
    gstep_x = math.ceil(g_sx / gnx)
    gstep_z = math.ceil(g_sz / gnz)
    for tx in range(gnx):
        for tz in range(gnz):
            xa, xb = tx * gstep_x, min(g_sx, (tx + 1) * gstep_x)
            za, zb = tz * gstep_z, min(g_sz, (tz + 1) * gstep_z)
            sh = pack_grid_to_shape(
                f"Ground_Urban_T{tx}_{tz}",
                urban_ground_grid[xa:xb, :, za:zb],
                g_origin + np.array([xa, 0, za], dtype=np.float64) * g_vs,
                g_vs,
                "terrain",
                is_terrain=True,
            )
            if sh:
                all_shapes.append(sh)

    for sk, objs in sorted(shape_groups.items()):
        if sk in ("HCMUE_Trees", "HCMUE_ParkingVehicles", "HCMUE_PropsFixtures"):
            sub_groups: dict[str, list[bpy.types.Object]] = defaultdict(list)
            for o in objs:
                p = shift_mat @ o.matrix_world.translation
                gx = int(math.floor(p.x / 32.0))
                gy = int(math.floor(p.y / 32.0))
                sub_groups[f"{sk}_{gx}_{gy}"].append(o)
            for sub_id, sub_objs in sorted(sub_groups.items()):
                all_shapes.extend(
                    voxelize_objects_to_shapes(sub_id, sub_objs, shift_mat, VOXEL_SIZE_CAMPUS, sampler_campus, palette, depsgraph, "campus", max_tile_span_m=48.0)
                )
        else:
            use_interior = sk not in (
                "HCMUE_Gym",
                "HCMUE_HeroBaobab",
                "HCMUE_FrontGateFence",
                "HCMUE_StreetFixtures",
            )
            shapes = voxelize_objects_to_shapes(
                sk, objs, shift_mat, VOXEL_SIZE_CAMPUS, sampler_campus, palette, depsgraph, "campus",
                max_tile_span_m=44.0, add_interior_grid=use_interior
            )
            all_shapes.extend(shapes)
            tot_v = sum(s["solidCount"] for s in shapes)
            print(f"  [2x Campus] {sk:24s} tiles={len(shapes):2d} solid={tot_v:,}")

    all_shapes.extend(build_voxel_floating_island_terrain(palette))

    bin_buf = bytearray()
    manifest_shapes: list[dict[str, Any]] = []
    total_voxels = 0

    for sh in all_shapes:
        rle: bytes = sh.pop("rleBytes")
        offset = len(bin_buf)
        bin_buf.extend(rle)
        sh["byteOffset"] = offset
        sh["byteLength"] = len(rle)
        total_voxels += sh["solidCount"]
        manifest_shapes.append(sh)

    bin_path = OUT_DIR / "hcmue_voxels.bin"
    bin_path.write_bytes(bin_buf)
    bin_hash = hashlib.sha256(bin_buf).hexdigest()[:12]

    island_rx = (URBAN_X1 - URBAN_X0) * 0.5 + TERRAIN_COLLAR + 8.0
    island_ry = (URBAN_Y1 - URBAN_Y0) * 0.5 + TERRAIN_COLLAR + 8.0
    manifest = {
        "version": 3,
        "binHash": bin_hash,
        "campusShift": [CAMPUS_CX, CAMPUS_CY],
        "islandRx": round(island_rx, 1),
        "islandRy": round(island_ry, 1),
        "palette": palette.entries,
        "totalSolidVoxels": total_voxels,
        "shapes": manifest_shapes,
    }
    manifest_path = OUT_DIR / "voxel_manifest.json"
    manifest_path.write_text(json.dumps(manifest, separators=(",", ":")), encoding="utf-8")

    old_glb = OUT_DIR / "island_base_compact.glb"
    old_glb.unlink(missing_ok=True)

    print(
        f"[VoxelPipeline 2x] DONE! {len(manifest_shapes)} voxel shapes, {total_voxels:,} solid voxels, "
        f"{len(palette.entries)-1} colors | hcmue_voxels.bin = {len(bin_buf)/(1024*1024):.2f} MB"
    )


if __name__ == "__main__":
    main()
