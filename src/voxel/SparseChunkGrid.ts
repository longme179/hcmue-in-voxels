import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { BUILD_MATERIALS, type BuildBrushSize, type BuildMaterialId } from '../types';
import type { SharedChunkEntry } from './BuildShare';
import { ChunkStorage, decodeChunkRle, encodeChunkRle, type StoredChunkRecord } from './ChunkStorage';
import type { VoxelDebrisPool } from './VoxelDebrisPool';
import { buildGreedyVoxelGeometry } from './VoxelGreedyMesher';
import type { DetachedVoxelIsland } from './VoxelTypes';

export const SPARSE_CHUNK_SIZE = 32;
export const SPARSE_CHUNK_SHIFT = 5;
export const SPARSE_CHUNK_MASK = 31;
export const SPARSE_CHUNK_VOLUME = SPARSE_CHUNK_SIZE * SPARSE_CHUNK_SIZE * SPARSE_CHUNK_SIZE;
export const BUILD_VOXEL_SIZE = 0.38;
export const BUILD_CHUNK_WORLD_SIZE = SPARSE_CHUNK_SIZE * BUILD_VOXEL_SIZE;

const MAX_EDIT_RADIUS_M = 460;
const MIN_EDIT_Y_M = -140;
const MAX_EDIT_Y_M = 280;
const SAVE_DEBOUNCE_MS = 220;
const PACK_OFFSET = 2048;
const PACK_STRIDE_Y = 4096;
const PACK_STRIDE_X = 4096 * 4096;

export const BUILD_PALETTE: [r: number, g: number, b: number, kind: number][] = [
  [0, 0, 0, 0],
  ...BUILD_MATERIALS.map((m): [number, number, number, number] => [m.rgb[0], m.rgb[1], m.rgb[2], 0]),
];

export interface DetachedSparseResult {
  islands: DetachedVoxelIsland[];
  looseVoxels: { x: number; y: number; z: number; rgb: [number, number, number] }[];
  removedCount: number;
}

export interface SparseVoxelChunk {
  key: string;
  colKey: string;
  cx: number;
  cy: number;
  cz: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  data: Uint8Array;
  solidCount: number;
  mesh: THREE.Mesh | null;
  colliders: RAPIER.Collider[];
  meshDirty: boolean;
  colliderDirty: boolean;
}

export interface SparseRaycastHit {
  t: number;
  nx: number;
  ny: number;
  nz: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface DirtyBoundsXZ {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function chunkKey(cx: number, cy: number, cz: number): string {
  return `${cx},${cy},${cz}`;
}

function columnKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

function rayAABBSlab(
  ox: number, oy: number, oz: number,
  invDx: number, invDy: number, invDz: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  maxDist: number
): [number, number, number, number, number] | null {
  const tx1 = (minX - ox) * invDx;
  const tx2 = (maxX - ox) * invDx;
  let tmin = tx1 < tx2 ? tx1 : tx2;
  let tmax = tx1 < tx2 ? tx2 : tx1;
  let nx = tx1 < tx2 ? -1 : 1;
  let ny = 0;
  let nz = 0;

  const ty1 = (minY - oy) * invDy;
  const ty2 = (maxY - oy) * invDy;
  const tyMin = ty1 < ty2 ? ty1 : ty2;
  const tyMax = ty1 < ty2 ? ty2 : ty1;
  if (tyMin > tmin) {
    tmin = tyMin;
    nx = 0;
    ny = ty1 < ty2 ? -1 : 1;
    nz = 0;
  }
  if (tyMax < tmax) tmax = tyMax;

  const tz1 = (minZ - oz) * invDz;
  const tz2 = (maxZ - oz) * invDz;
  const tzMin = tz1 < tz2 ? tz1 : tz2;
  const tzMax = tz1 < tz2 ? tz2 : tz1;
  if (tzMin > tmin) {
    tmin = tzMin;
    nx = 0;
    ny = 0;
    nz = tz1 < tz2 ? -1 : 1;
  }
  if (tzMax < tmax) tmax = tzMax;

  if (tmax < 0 || tmin > tmax || tmin > maxDist) return null;
  return [tmin < 0 ? 0 : tmin, tmax < maxDist ? tmax : maxDist, nx, ny, nz];
}

export class SparseChunkGrid {
  public readonly root = new THREE.Group();
  private readonly material: THREE.MeshStandardMaterial;
  private readonly storage = new ChunkStorage();

  private chunks = new Map<string, SparseVoxelChunk>();
  private columns = new Map<string, SparseVoxelChunk[]>();
  private dirtyMeshes = new Set<SparseVoxelChunk>();
  private dirtyPersistKeys = new Set<string>();
  private saveTimer: number | null = null;
  private totalSolidCount = 0;
  private persistedChunkCount = 0;

  public needsConnectivity = false;
  public connectivityCooldown = 0;
  public lastTriggerPos = new THREE.Vector3();
  public lastTriggerSpeed = 16;

  private onCountChange?: (count: number, hasSaved: boolean) => void;
  private onRegionChanged?: (bounds: DirtyBoundsXZ) => void;

  constructor(
    material: THREE.MeshStandardMaterial,
    callbacks: {
      onCountChange?: (count: number, hasSaved: boolean) => void;
      onRegionChanged?: (bounds: DirtyBoundsXZ) => void;
    } = {}
  ) {
    this.root.name = 'UserSparseChunks';
    this.material = material;
    this.onCountChange = callbacks.onCountChange;
    this.onRegionChanged = callbacks.onRegionChanged;
  }

  public setCallbacks(callbacks: {
    onCountChange?: (count: number, hasSaved: boolean) => void;
    onRegionChanged?: (bounds: DirtyBoundsXZ) => void;
  }): void {
    this.onCountChange = callbacks.onCountChange;
    this.onRegionChanged = callbacks.onRegionChanged;
  }

  public getTotalSolidCount(): number {
    return this.totalSolidCount;
  }

  public hasSavedBuilds(): boolean {
    return this.persistedChunkCount > 0;
  }

  public getActiveChunkCount(): number {
    return this.chunks.size;
  }

  public forEachChunkInAABB(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    fn: (chunk: SparseVoxelChunk) => void
  ): void {
    if (this.chunks.size === 0) return;
    const cx0 = Math.floor(minX / BUILD_CHUNK_WORLD_SIZE);
    const cx1 = Math.floor(maxX / BUILD_CHUNK_WORLD_SIZE);
    const cz0 = Math.floor(minZ / BUILD_CHUNK_WORLD_SIZE);
    const cz1 = Math.floor(maxZ / BUILD_CHUNK_WORLD_SIZE);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const col = this.columns.get(columnKey(cx, cz));
        if (!col) continue;
        for (let i = col.length - 1; i >= 0; i--) {
          const ch = col[i];
          if (ch.solidCount > 0 && ch.maxY >= minY && ch.minY <= maxY) {
            fn(ch);
          }
        }
      }
    }
  }

  public notifyCollisionCarve(
    chunk: SparseVoxelChunk,
    carvedCount: number,
    world?: RAPIER.World
  ): void {
    if (carvedCount <= 0) return;
    this.totalSolidCount = Math.max(0, this.totalSolidCount - carvedCount);
    chunk.meshDirty = true;
    chunk.colliderDirty = true;
    this.dirtyMeshes.add(chunk);
    if (chunk.solidCount <= 0) {
      this.removeChunkIfEmpty(chunk, world);
    }
    this.onCountChange?.(this.totalSolidCount, this.persistedChunkCount > 0);
  }

  public hasChunksNearAABB(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number
  ): boolean {
    if (this.chunks.size === 0) return false;
    const cx0 = Math.floor(minX / BUILD_CHUNK_WORLD_SIZE);
    const cx1 = Math.floor(maxX / BUILD_CHUNK_WORLD_SIZE);
    const cz0 = Math.floor(minZ / BUILD_CHUNK_WORLD_SIZE);
    const cz1 = Math.floor(maxZ / BUILD_CHUNK_WORLD_SIZE);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const col = this.columns.get(columnKey(cx, cz));
        if (!col) continue;
        for (let i = 0; i < col.length; i++) {
          const ch = col[i];
          if (ch.solidCount > 0 && ch.maxY >= minY && ch.minY <= maxY) {
            return true;
          }
        }
      }
    }
    return false;
  }

  public extractDetachedIslands(
    isExternalSupportAt: (wx: number, wy: number, wz: number) => boolean,
    world?: RAPIER.World,
    minIslandVoxels = 6
  ): DetachedSparseResult {
    this.needsConnectivity = false;
    const empty: DetachedSparseResult = { islands: [], looseVoxels: [], removedCount: 0 };
    if (this.totalSolidCount === 0) return empty;

    const total = this.totalSolidCount;
    const vxArr = new Int32Array(total);
    const vyArr = new Int32Array(total);
    const vzArr = new Int32Array(total);
    const matArr = new Uint8Array(total);
    const keyToIdx = new Map<number, number>();

    const S = SPARSE_CHUNK_SIZE;
    let count = 0;
    for (const ch of this.chunks.values()) {
      if (ch.solidCount <= 0) continue;
      const baseVx = ch.cx * S;
      const baseVy = ch.cy * S;
      const baseVz = ch.cz * S;
      const data = ch.data;
      for (let lx = 0; lx < S; lx++) {
        const xOff = lx * S * S;
        const gvx = baseVx + lx;
        for (let ly = 0; ly < S; ly++) {
          const xyOff = xOff + ly * S;
          const gvy = baseVy + ly;
          for (let lz = 0; lz < S; lz++) {
            const mat = data[xyOff + lz];
            if (mat === 0) continue;
            const gvz = baseVz + lz;
            const packed =
              (gvx + PACK_OFFSET) * PACK_STRIDE_X +
              (gvy + PACK_OFFSET) * PACK_STRIDE_Y +
              (gvz + PACK_OFFSET);
            vxArr[count] = gvx;
            vyArr[count] = gvy;
            vzArr[count] = gvz;
            matArr[count] = mat;
            keyToIdx.set(packed, count);
            count++;
          }
        }
      }
    }

    if (count === 0) return empty;

    const visited = new Uint8Array(count);
    const queue = new Int32Array(count);
    let qHead = 0;
    let qTail = 0;
    const vs = BUILD_VOXEL_SIZE;

    for (let i = 0; i < count; i++) {
      const wx = (vxArr[i] + 0.5) * vs;
      const wy = (vyArr[i] + 0.5) * vs;
      const wz = (vzArr[i] + 0.5) * vs;
      const anchored =
        wy <= vs * 1.15 ||
        isExternalSupportAt(wx, wy - vs, wz) ||
        isExternalSupportAt(wx - vs, wy, wz) ||
        isExternalSupportAt(wx + vs, wy, wz) ||
        isExternalSupportAt(wx, wy, wz - vs) ||
        isExternalSupportAt(wx, wy, wz + vs) ||
        isExternalSupportAt(wx, wy + vs, wz);
      if (anchored) {
        visited[i] = 1;
        queue[qTail++] = i;
      }
    }

    const neighborOffsets = [
      PACK_STRIDE_X,
      -PACK_STRIDE_X,
      PACK_STRIDE_Y,
      -PACK_STRIDE_Y,
      1,
      -1,
    ];

    while (qHead < qTail) {
      const cur = queue[qHead++];
      const curKey =
        (vxArr[cur] + PACK_OFFSET) * PACK_STRIDE_X +
        (vyArr[cur] + PACK_OFFSET) * PACK_STRIDE_Y +
        (vzArr[cur] + PACK_OFFSET);
      for (let d = 0; d < 6; d++) {
        const nb = keyToIdx.get(curKey + neighborOffsets[d]);
        if (nb !== undefined && visited[nb] === 0) {
          visited[nb] = 1;
          queue[qTail++] = nb;
        }
      }
    }

    if (qTail === count) return empty;

    const islands: DetachedVoxelIsland[] = [];
    const looseVoxels: { x: number; y: number; z: number; rgb: [number, number, number] }[] = [];
    const compIndices = new Int32Array(count);
    let removedCount = 0;
    let dirtyMinX = Infinity, dirtyMaxX = -Infinity, dirtyMinZ = Infinity, dirtyMaxZ = -Infinity;

    for (let seed = 0; seed < count; seed++) {
      if (visited[seed] !== 0) continue;

      let cHead = 0;
      let cTail = 0;
      visited[seed] = 2;
      compIndices[cTail++] = seed;

      let minVx = vxArr[seed], maxVx = vxArr[seed];
      let minVy = vyArr[seed], maxVy = vyArr[seed];
      let minVz = vzArr[seed], maxVz = vzArr[seed];

      while (cHead < cTail) {
        const cur = compIndices[cHead++];
        const vx = vxArr[cur], vy = vyArr[cur], vz = vzArr[cur];
        if (vx < minVx) minVx = vx; if (vx > maxVx) maxVx = vx;
        if (vy < minVy) minVy = vy; if (vy > maxVy) maxVy = vy;
        if (vz < minVz) minVz = vz; if (vz > maxVz) maxVz = vz;

        const curKey =
          (vx + PACK_OFFSET) * PACK_STRIDE_X +
          (vy + PACK_OFFSET) * PACK_STRIDE_Y +
          (vz + PACK_OFFSET);
        for (let d = 0; d < 6; d++) {
          const nb = keyToIdx.get(curKey + neighborOffsets[d]);
          if (nb !== undefined && visited[nb] === 0) {
            visited[nb] = 2;
            compIndices[cTail++] = nb;
          }
        }
      }

      for (let k = 0; k < cTail; k++) {
        const idx = compIndices[k];
        this.setVoxel(vxArr[idx], vyArr[idx], vzArr[idx], 0, false);
      }
      removedCount += cTail;
      if (minVx * vs < dirtyMinX) dirtyMinX = minVx * vs;
      if ((maxVx + 1) * vs > dirtyMaxX) dirtyMaxX = (maxVx + 1) * vs;
      if (minVz * vs < dirtyMinZ) dirtyMinZ = minVz * vs;
      if ((maxVz + 1) * vs > dirtyMaxZ) dirtyMaxZ = (maxVz + 1) * vs;

      if (cTail < minIslandVoxels) {
        for (let k = 0; k < cTail; k++) {
          const idx = compIndices[k];
          const pal = BUILD_PALETTE[matArr[idx]] ?? [216, 214, 208, 0];
          looseVoxels.push({
            x: (vxArr[idx] + 0.5) * vs,
            y: (vyArr[idx] + 0.5) * vs,
            z: (vzArr[idx] + 0.5) * vs,
            rgb: [pal[0], pal[1], pal[2]],
          });
        }
      } else {
        const dx = maxVx - minVx + 1;
        const dy = maxVy - minVy + 1;
        const dz = maxVz - minVz + 1;
        const subData = new Uint8Array(dx * dy * dz);
        for (let k = 0; k < cTail; k++) {
          const idx = compIndices[k];
          const lx = vxArr[idx] - minVx;
          const ly = vyArr[idx] - minVy;
          const lz = vzArr[idx] - minVz;
          subData[(lx * dy + ly) * dz + lz] = matArr[idx];
        }
        islands.push({
          dims: [dx, dy, dz],
          localOrigin: [minVx, minVy, minVz],
          data: subData,
          solidCount: cTail,
        });
      }
    }

    if (removedCount > 0) {
      this.flushDirtyMeshes(world);
      this.onCountChange?.(this.totalSolidCount, this.persistedChunkCount > 0);
      this.onRegionChanged?.({
        minX: dirtyMinX - 1,
        maxX: dirtyMaxX + 1,
        minZ: dirtyMinZ - 1,
        maxZ: dirtyMaxZ + 1,
      });
    }

    return { islands, looseVoxels, removedCount };
  }

  public worldToVoxel(wx: number, wy: number, wz: number): [number, number, number] {
    return [
      Math.floor(wx / BUILD_VOXEL_SIZE),
      Math.floor(wy / BUILD_VOXEL_SIZE),
      Math.floor(wz / BUILD_VOXEL_SIZE),
    ];
  }

  private getOrCreateChunk(cx: number, cy: number, cz: number): SparseVoxelChunk {
    const key = chunkKey(cx, cy, cz);
    const existing = this.chunks.get(key);
    if (existing) return existing;

    const minX = cx * BUILD_CHUNK_WORLD_SIZE;
    const minY = cy * BUILD_CHUNK_WORLD_SIZE;
    const minZ = cz * BUILD_CHUNK_WORLD_SIZE;
    const colKey = columnKey(cx, cz);

    const chunk: SparseVoxelChunk = {
      key,
      colKey,
      cx,
      cy,
      cz,
      minX,
      minY,
      minZ,
      maxX: minX + BUILD_CHUNK_WORLD_SIZE,
      maxY: minY + BUILD_CHUNK_WORLD_SIZE,
      maxZ: minZ + BUILD_CHUNK_WORLD_SIZE,
      data: new Uint8Array(SPARSE_CHUNK_VOLUME),
      solidCount: 0,
      mesh: null,
      colliders: [],
      meshDirty: false,
      colliderDirty: false,
    };

    this.chunks.set(key, chunk);
    let col = this.columns.get(colKey);
    if (!col) {
      col = [];
      this.columns.set(colKey, col);
    }
    col.push(chunk);
    return chunk;
  }

  private removeChunkIfEmpty(chunk: SparseVoxelChunk, world?: RAPIER.World): void {
    if (chunk.solidCount > 0) return;
    if (chunk.mesh) {
      this.root.remove(chunk.mesh);
      chunk.mesh.geometry.dispose();
      chunk.mesh = null;
    }
    if (world && chunk.colliders.length > 0) {
      for (const col of chunk.colliders) {
        world.removeCollider(col, false);
      }
      chunk.colliders.length = 0;
    }
    this.dirtyMeshes.delete(chunk);
    this.chunks.delete(chunk.key);

    const colList = this.columns.get(chunk.colKey);
    if (colList) {
      const idx = colList.indexOf(chunk);
      if (idx >= 0) colList.splice(idx, 1);
      if (colList.length === 0) this.columns.delete(chunk.colKey);
    }
  }

  public getVoxel(vx: number, vy: number, vz: number): number {
    const cx = vx >> SPARSE_CHUNK_SHIFT;
    const cy = vy >> SPARSE_CHUNK_SHIFT;
    const cz = vz >> SPARSE_CHUNK_SHIFT;
    const chunk = this.chunks.get(chunkKey(cx, cy, cz));
    if (!chunk || chunk.solidCount === 0) return 0;
    const lx = vx & SPARSE_CHUNK_MASK;
    const ly = vy & SPARSE_CHUNK_MASK;
    const lz = vz & SPARSE_CHUNK_MASK;
    return chunk.data[(lx * SPARSE_CHUNK_SIZE + ly) * SPARSE_CHUNK_SIZE + lz];
  }

  public setVoxel(vx: number, vy: number, vz: number, matId: number, persist = true): boolean {
    const wx = (vx + 0.5) * BUILD_VOXEL_SIZE;
    const wy = (vy + 0.5) * BUILD_VOXEL_SIZE;
    const wz = (vz + 0.5) * BUILD_VOXEL_SIZE;
    if (Math.hypot(wx, wz) > MAX_EDIT_RADIUS_M || wy < MIN_EDIT_Y_M || wy > MAX_EDIT_Y_M) {
      return false;
    }

    const cx = vx >> SPARSE_CHUNK_SHIFT;
    const cy = vy >> SPARSE_CHUNK_SHIFT;
    const cz = vz >> SPARSE_CHUNK_SHIFT;
    const key = chunkKey(cx, cy, cz);

    let chunk = this.chunks.get(key);
    if (!chunk) {
      if (matId === 0) return false;
      chunk = this.getOrCreateChunk(cx, cy, cz);
    }

    const lx = vx & SPARSE_CHUNK_MASK;
    const ly = vy & SPARSE_CHUNK_MASK;
    const lz = vz & SPARSE_CHUNK_MASK;
    const idx = (lx * SPARSE_CHUNK_SIZE + ly) * SPARSE_CHUNK_SIZE + lz;
    const prev = chunk.data[idx];
    if (prev === matId) return false;

    chunk.data[idx] = matId;
    if (prev === 0 && matId !== 0) {
      chunk.solidCount++;
      this.totalSolidCount++;
    } else if (prev !== 0 && matId === 0) {
      chunk.solidCount--;
      this.totalSolidCount = Math.max(0, this.totalSolidCount - 1);
    }

    chunk.meshDirty = true;
    chunk.colliderDirty = true;
    this.dirtyMeshes.add(chunk);
    if (persist) {
      this.dirtyPersistKeys.add(key);
    }
    return true;
  }

  public placeBrushAt(
    hitPoint: THREE.Vector3,
    hitNormal: THREE.Vector3,
    brushSize: BuildBrushSize,
    matId: BuildMaterialId
  ): number {
    const step = BUILD_VOXEL_SIZE;
    const halfOffset = step * (brushSize * 0.5);
    const centerX = hitPoint.x + hitNormal.x * halfOffset;
    const centerY = hitPoint.y + hitNormal.y * halfOffset;
    const centerZ = hitPoint.z + hitNormal.z * halfOffset;

    const minVx = Math.floor((centerX - halfOffset + step * 0.5) / step);
    const minVy = Math.floor((centerY - halfOffset + step * 0.5) / step);
    const minVz = Math.floor((centerZ - halfOffset + step * 0.5) / step);

    let changed = 0;
    for (let dx = 0; dx < brushSize; dx++) {
      for (let dy = 0; dy < brushSize; dy++) {
        for (let dz = 0; dz < brushSize; dz++) {
          if (this.setVoxel(minVx + dx, minVy + dy, minVz + dz, matId, true)) {
            changed++;
          }
        }
      }
    }

    if (changed > 0) {
      this.persistedChunkCount = Math.max(this.persistedChunkCount, this.chunks.size);
      this.flushDirtyMeshes();
      this.scheduleSave();
      this.onCountChange?.(this.totalSolidCount, this.persistedChunkCount > 0);
      this.onRegionChanged?.({
        minX: minVx * step - 1,
        maxX: (minVx + brushSize) * step + 1,
        minZ: minVz * step - 1,
        maxZ: (minVz + brushSize) * step + 1,
      });
    }
    return changed;
  }

  public eraseBrushAt(
    hitPoint: THREE.Vector3,
    hitNormal: THREE.Vector3,
    brushSize: BuildBrushSize,
    world?: RAPIER.World
  ): number {
    const step = BUILD_VOXEL_SIZE;
    const halfOffset = step * (brushSize * 0.5);
    const centerX = hitPoint.x - hitNormal.x * (step * 0.45);
    const centerY = hitPoint.y - hitNormal.y * (step * 0.45);
    const centerZ = hitPoint.z - hitNormal.z * (step * 0.45);

    const minVx = Math.floor((centerX - halfOffset + step * 0.5) / step);
    const minVy = Math.floor((centerY - halfOffset + step * 0.5) / step);
    const minVz = Math.floor((centerZ - halfOffset + step * 0.5) / step);

    let changed = 0;
    for (let dx = 0; dx < brushSize; dx++) {
      for (let dy = 0; dy < brushSize; dy++) {
        for (let dz = 0; dz < brushSize; dz++) {
          if (this.setVoxel(minVx + dx, minVy + dy, minVz + dz, 0, true)) {
            changed++;
          }
        }
      }
    }

    if (changed > 0) {
      this.flushDirtyMeshes(world);
      this.persistedChunkCount = this.chunks.size;
      this.scheduleSave();
      this.onCountChange?.(this.totalSolidCount, this.persistedChunkCount > 0);
      this.onRegionChanged?.({
        minX: minVx * step - 1,
        maxX: (minVx + brushSize) * step + 1,
        minZ: minVz * step - 1,
        maxZ: (minVz + brushSize) * step + 1,
      });
    }
    return changed;
  }

  public computePreviewBox(
    hitPoint: THREE.Vector3,
    hitNormal: THREE.Vector3,
    brushSize: BuildBrushSize,
    erase: boolean
  ): { center: THREE.Vector3; size: number } {
    const step = BUILD_VOXEL_SIZE;
    const halfOffset = step * (brushSize * 0.5);
    const offsetDist = erase ? -step * 0.45 : halfOffset;
    const cx = hitPoint.x + hitNormal.x * offsetDist;
    const cy = hitPoint.y + hitNormal.y * offsetDist;
    const cz = hitPoint.z + hitNormal.z * offsetDist;

    const minVx = Math.floor((cx - halfOffset + step * 0.5) / step);
    const minVy = Math.floor((cy - halfOffset + step * 0.5) / step);
    const minVz = Math.floor((cz - halfOffset + step * 0.5) / step);

    return {
      center: new THREE.Vector3(
        (minVx + brushSize * 0.5) * step,
        (minVy + brushSize * 0.5) * step,
        (minVz + brushSize * 0.5) * step
      ),
      size: brushSize * step,
    };
  }

  public flushDirtyMeshes(world?: RAPIER.World): boolean {
    if (this.dirtyMeshes.size === 0) return false;
    let rebuilt = false;
    for (const chunk of [...this.dirtyMeshes]) {
      this.dirtyMeshes.delete(chunk);
      chunk.meshDirty = false;
      rebuilt = true;

      if (chunk.solidCount <= 0) {
        this.removeChunkIfEmpty(chunk, world);
        continue;
      }

      if (chunk.mesh) {
        this.root.remove(chunk.mesh);
        chunk.mesh.geometry.dispose();
        chunk.mesh = null;
      }

      const geo = buildGreedyVoxelGeometry(
        chunk.data,
        SPARSE_CHUNK_SIZE,
        SPARSE_CHUNK_SIZE,
        SPARSE_CHUNK_SIZE,
        BUILD_PALETTE,
        BUILD_VOXEL_SIZE
      );
      if (geo) {
        const mesh = new THREE.Mesh(geo, this.material);
        mesh.name = `SparseChunk_${chunk.key}`;
        mesh.position.set(chunk.minX, chunk.minY, chunk.minZ);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.root.add(mesh);
        chunk.mesh = mesh;
      }
    }
    return rebuilt;
  }

  public ensureCollidersInAABB(
    minX: number, minY: number, minZ: number,
    maxX: number, maxY: number, maxZ: number,
    world: RAPIER.World,
    islandBody: RAPIER.RigidBody
  ): void {
    if (this.chunks.size === 0) return;
    const cx0 = Math.floor(minX / BUILD_CHUNK_WORLD_SIZE);
    const cx1 = Math.floor(maxX / BUILD_CHUNK_WORLD_SIZE);
    const cz0 = Math.floor(minZ / BUILD_CHUNK_WORLD_SIZE);
    const cz1 = Math.floor(maxZ / BUILD_CHUNK_WORLD_SIZE);

    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const col = this.columns.get(columnKey(cx, cz));
        if (!col) continue;
        for (let i = 0; i < col.length; i++) {
          const chunk = col[i];
          if (chunk.maxY < minY || chunk.minY > maxY) continue;
          if (!chunk.colliderDirty && chunk.colliders.length > 0) continue;
          this.rebuildChunkColliders(chunk, world, islandBody);
        }
      }
    }
  }

  private rebuildChunkColliders(
    chunk: SparseVoxelChunk,
    world: RAPIER.World,
    islandBody: RAPIER.RigidBody
  ): void {
    for (const c of chunk.colliders) {
      world.removeCollider(c, false);
    }
    chunk.colliders.length = 0;
    chunk.colliderDirty = false;
    if (chunk.solidCount <= 0) return;

    const step = 2;
    const gxN = SPARSE_CHUNK_SIZE / step;
    const occ = new Uint8Array(gxN * gxN * gxN);
    const vis = new Uint8Array(gxN * gxN * gxN);
    const data = chunk.data;

    for (let x = 0; x < SPARSE_CHUNK_SIZE; x++) {
      const xOff = x * SPARSE_CHUNK_SIZE * SPARSE_CHUNK_SIZE;
      const gx = x >> 1;
      for (let y = 0; y < SPARSE_CHUNK_SIZE; y++) {
        const xyOff = xOff + y * SPARSE_CHUNK_SIZE;
        const gy = y >> 1;
        for (let z = 0; z < SPARSE_CHUNK_SIZE; z++) {
          if (data[xyOff + z] !== 0) {
            occ[(gx * gxN + gy) * gxN + (z >> 1)] = 1;
          }
        }
      }
    }

    const cellSize = BUILD_VOXEL_SIZE * step;
    for (let x = 0; x < gxN; x++) {
      for (let y = 0; y < gxN; y++) {
        for (let z = 0; z < gxN; z++) {
          const i0 = (x * gxN + y) * gxN + z;
          if (!occ[i0] || vis[i0]) continue;

          let zEnd = z + 1;
          while (zEnd < gxN) {
            const idx = (x * gxN + y) * gxN + zEnd;
            if (!occ[idx] || vis[idx]) break;
            zEnd++;
          }

          let yEnd = y + 1;
          yLoop: while (yEnd < gxN) {
            for (let zz = z; zz < zEnd; zz++) {
              const idx = (x * gxN + yEnd) * gxN + zz;
              if (!occ[idx] || vis[idx]) break yLoop;
            }
            yEnd++;
          }

          let xEnd = x + 1;
          xLoop: while (xEnd < gxN) {
            for (let yy = y; yy < yEnd; yy++) {
              for (let zz = z; zz < zEnd; zz++) {
                const idx = (xEnd * gxN + yy) * gxN + zz;
                if (!occ[idx] || vis[idx]) break xLoop;
              }
            }
            xEnd++;
          }

          for (let xx = x; xx < xEnd; xx++) {
            for (let yy = y; yy < yEnd; yy++) {
              for (let zz = z; zz < zEnd; zz++) {
                vis[(xx * gxN + yy) * gxN + zz] = 1;
              }
            }
          }

          const hx = (xEnd - x) * cellSize * 0.5;
          const hy = (yEnd - y) * cellSize * 0.5;
          const hz = (zEnd - z) * cellSize * 0.5;
          const cxW = chunk.minX + x * cellSize + hx;
          const cyW = chunk.minY + y * cellSize + hy;
          const czW = chunk.minZ + z * cellSize + hz;

          const col = world.createCollider(
            RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cxW, cyW, czW).setFriction(0.85),
            islandBody
          );
          chunk.colliders.push(col);
        }
      }
    }
  }

  public isSolidAt(wx: number, wy: number, wz: number): boolean {
    if (this.chunks.size === 0) return false;
    const vx = Math.floor(wx / BUILD_VOXEL_SIZE);
    const vy = Math.floor(wy / BUILD_VOXEL_SIZE);
    const vz = Math.floor(wz / BUILD_VOXEL_SIZE);
    return this.getVoxel(vx, vy, vz) !== 0;
  }

  public testPointSolid(wx: number, wy: number, wz: number, probeRadius: number): boolean {
    if (this.chunks.size === 0) return false;
    const inv = 1 / BUILD_VOXEL_SIZE;
    const vx0 = Math.floor((wx - probeRadius) * inv);
    const vx1 = Math.floor((wx + probeRadius) * inv);
    const vy0 = Math.floor((wy - probeRadius) * inv);
    const vy1 = Math.floor((wy + probeRadius) * inv);
    const vz0 = Math.floor((wz - probeRadius) * inv);
    const vz1 = Math.floor((wz + probeRadius) * inv);

    for (let x = vx0; x <= vx1; x++) {
      for (let y = vy0; y <= vy1; y++) {
        for (let z = vz0; z <= vz1; z++) {
          if (this.getVoxel(x, y, z) !== 0) return true;
        }
      }
    }
    return false;
  }

  public raycast(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist: number
  ): SparseRaycastHit | null {
    if (this.chunks.size === 0) return null;
    const invDx = dx !== 0 ? 1 / dx : 1e30;
    const invDy = dy !== 0 ? 1 / dy : 1e30;
    const invDz = dz !== 0 ? 1 / dz : 1e30;

    let best: SparseRaycastHit | null = null;
    let bestT = maxDist;

    for (const chunk of this.chunks.values()) {
      if (chunk.solidCount <= 0) continue;
      const slab = rayAABBSlab(
        ox, oy, oz, invDx, invDy, invDz,
        chunk.minX, chunk.minY, chunk.minZ,
        chunk.maxX, chunk.maxY, chunk.maxZ,
        bestT
      );
      if (!slab) continue;

      const hit = this.raycastChunkDDA(chunk, ox, oy, oz, dx, dy, dz, invDx, invDy, invDz, slab);
      if (hit && hit.t < bestT) {
        bestT = hit.t;
        best = hit;
      }
    }
    return best;
  }

  private raycastChunkDDA(
    chunk: SparseVoxelChunk,
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    invDx: number, invDy: number, invDz: number,
    slab: [number, number, number, number, number]
  ): SparseRaycastHit | null {
    const vs = BUILD_VOXEL_SIZE;
    const invVs = 1 / vs;
    const tStart = slab[0] + 1e-4;
    const tEnd = slab[1];
    const S = SPARSE_CHUNK_SIZE;

    let vx = Math.max(0, Math.min(S - 1, Math.floor((ox + dx * tStart - chunk.minX) * invVs)));
    let vy = Math.max(0, Math.min(S - 1, Math.floor((oy + dy * tStart - chunk.minY) * invVs)));
    let vz = Math.max(0, Math.min(S - 1, Math.floor((oz + dz * tStart - chunk.minZ) * invVs)));

    const stepX = dx >= 0 ? 1 : -1;
    const stepY = dy >= 0 ? 1 : -1;
    const stepZ = dz >= 0 ? 1 : -1;

    const nextBoundX = chunk.minX + (vx + (stepX > 0 ? 1 : 0)) * vs;
    const nextBoundY = chunk.minY + (vy + (stepY > 0 ? 1 : 0)) * vs;
    const nextBoundZ = chunk.minZ + (vz + (stepZ > 0 ? 1 : 0)) * vs;

    let tMaxX = dx !== 0 ? (nextBoundX - ox) * invDx : Infinity;
    let tMaxY = dy !== 0 ? (nextBoundY - oy) * invDy : Infinity;
    let tMaxZ = dz !== 0 ? (nextBoundZ - oz) * invDz : Infinity;

    const tDeltaX = dx !== 0 ? Math.abs(vs * invDx) : Infinity;
    const tDeltaY = dy !== 0 ? Math.abs(vs * invDy) : Infinity;
    const tDeltaZ = dz !== 0 ? Math.abs(vs * invDz) : Infinity;

    let nx = slab[2], ny = slab[3], nz = slab[4];
    let tCur = tStart;
    const data = chunk.data;

    for (let s = 0; s < S * 3 + 4; s++) {
      if (data[(vx * S + vy) * S + vz] !== 0) {
        return {
          t: tCur,
          nx,
          ny,
          nz,
          vx: chunk.cx * S + vx,
          vy: chunk.cy * S + vy,
          vz: chunk.cz * S + vz,
        };
      }
      if (tMaxX < tMaxY) {
        if (tMaxX < tMaxZ) {
          tCur = tMaxX;
          vx += stepX;
          tMaxX += tDeltaX;
          nx = -stepX; ny = 0; nz = 0;
          if (vx < 0 || vx >= S || tCur > tEnd) break;
        } else {
          tCur = tMaxZ;
          vz += stepZ;
          tMaxZ += tDeltaZ;
          nx = 0; ny = 0; nz = -stepZ;
          if (vz < 0 || vz >= S || tCur > tEnd) break;
        }
      } else {
        if (tMaxY < tMaxZ) {
          tCur = tMaxY;
          vy += stepY;
          tMaxY += tDeltaY;
          nx = 0; ny = -stepY; nz = 0;
          if (vy < 0 || vy >= S || tCur > tEnd) break;
        } else {
          tCur = tMaxZ;
          vz += stepZ;
          tMaxZ += tDeltaZ;
          nx = 0; ny = 0; nz = -stepZ;
          if (vz < 0 || vz >= S || tCur > tEnd) break;
        }
      }
    }
    return null;
  }

  public carveSphere(
    worldCenter: THREE.Vector3,
    radius: number,
    blastSpeed: number,
    debris: VoxelDebrisPool,
    maxDebris: number,
    world?: RAPIER.World
  ): number {
    if (this.chunks.size === 0) return 0;
    const rPad = radius * 1.1;
    const r2 = radius * radius;
    const cx0 = Math.floor((worldCenter.x - rPad) / BUILD_CHUNK_WORLD_SIZE);
    const cx1 = Math.floor((worldCenter.x + rPad) / BUILD_CHUNK_WORLD_SIZE);
    const cz0 = Math.floor((worldCenter.z - rPad) / BUILD_CHUNK_WORLD_SIZE);
    const cz1 = Math.floor((worldCenter.z + rPad) / BUILD_CHUNK_WORLD_SIZE);

    let carved = 0;
    let spawned = 0;
    const vs = BUILD_VOXEL_SIZE;
    const invVs = 1 / vs;
    const S = SPARSE_CHUNK_SIZE;

    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const col = this.columns.get(columnKey(cx, cz));
        if (!col) continue;
        for (let i = col.length - 1; i >= 0; i--) {
          const chunk = col[i];
          if (chunk.solidCount <= 0) continue;
          if (chunk.maxY < worldCenter.y - rPad || chunk.minY > worldCenter.y + rPad) continue;

          const ix0 = Math.max(0, Math.floor((worldCenter.x - rPad - chunk.minX) * invVs));
          const ix1 = Math.min(S - 1, Math.ceil((worldCenter.x + rPad - chunk.minX) * invVs));
          const iy0 = Math.max(0, Math.floor((worldCenter.y - rPad - chunk.minY) * invVs));
          const iy1 = Math.min(S - 1, Math.ceil((worldCenter.y + rPad - chunk.minY) * invVs));
          const iz0 = Math.max(0, Math.floor((worldCenter.z - rPad - chunk.minZ) * invVs));
          const iz1 = Math.min(S - 1, Math.ceil((worldCenter.z + rPad - chunk.minZ) * invVs));
          if (ix0 > ix1 || iy0 > iy1 || iz0 > iz1) continue;

          let chunkCarved = 0;
          const data = chunk.data;
          for (let x = ix0; x <= ix1; x++) {
            const wx = chunk.minX + (x + 0.5) * vs;
            const dx = wx - worldCenter.x;
            const dx2 = dx * dx;
            if (dx2 > r2) continue;
            const xOff = x * S * S;
            for (let y = iy0; y <= iy1; y++) {
              const wy = chunk.minY + (y + 0.5) * vs;
              const dy = wy - worldCenter.y;
              const dxy2 = dx2 + dy * dy;
              if (dxy2 > r2) continue;
              const xyOff = xOff + y * S;
              for (let z = iz0; z <= iz1; z++) {
                const idx = xyOff + z;
                const pid = data[idx];
                if (pid === 0) continue;
                const wz = chunk.minZ + (z + 0.5) * vs;
                const dz = wz - worldCenter.z;
                const d2 = dxy2 + dz * dz;
                if (d2 > r2) continue;

                data[idx] = 0;
                chunk.solidCount--;
                this.totalSolidCount = Math.max(0, this.totalSolidCount - 1);
                chunkCarved++;
                carved++;

                if (spawned < maxDebris && (chunkCarved <= 24 || Math.random() < 0.25)) {
                  const pal = BUILD_PALETTE[pid] ?? [216, 214, 208, 0];
                  const invD = d2 > 0.01 ? 1 / Math.sqrt(d2) : 0;
                  const spd = Math.min(18, blastSpeed * (0.28 + Math.random() * 0.34));
                  debris.spawnVoxel(
                    wx, wy, wz,
                    (dx * invD + (Math.random() - 0.5) * 0.4) * spd,
                    Math.min(12, Math.max(1.8, (dy * invD + 0.25) * spd)),
                    (dz * invD + (Math.random() - 0.5) * 0.4) * spd,
                    vs,
                    pal[0], pal[1], pal[2]
                  );
                  spawned++;
                }
              }
            }
          }

          if (chunkCarved > 0) {
            chunk.meshDirty = true;
            chunk.colliderDirty = true;
            this.dirtyMeshes.add(chunk);
          }
        }
      }
    }

    if (carved > 0) {
      this.flushDirtyMeshes(world);
      this.onCountChange?.(this.totalSolidCount, this.persistedChunkCount > 0);
    }
    return carved;
  }

  public collectWalkableTopsAt(wx: number, wz: number, out: number[]): void {
    if (this.chunks.size === 0) return;
    const vx = Math.floor(wx / BUILD_VOXEL_SIZE);
    const vz = Math.floor(wz / BUILD_VOXEL_SIZE);
    const cx = vx >> SPARSE_CHUNK_SHIFT;
    const cz = vz >> SPARSE_CHUNK_SHIFT;
    const col = this.columns.get(columnKey(cx, cz));
    if (!col || col.length === 0) return;

    const lx = vx & SPARSE_CHUNK_MASK;
    const lz = vz & SPARSE_CHUNK_MASK;
    const S = SPARSE_CHUNK_SIZE;
    const baseOff = lx * S * S;

    for (let i = 0; i < col.length; i++) {
      const chunk = col[i];
      if (chunk.solidCount <= 0) continue;
      const data = chunk.data;
      for (let ly = 0; ly < S; ly++) {
        if (data[baseOff + ly * S + lz] === 0) continue;
        const aboveSolid =
          ly + 1 < S
            ? data[baseOff + (ly + 1) * S + lz] !== 0
            : this.getVoxel(vx, chunk.cy * S + ly + 1, vz) !== 0;
        if (!aboveSolid) {
          out.push(chunk.minY + (ly + 1) * BUILD_VOXEL_SIZE);
        }
      }
    }
  }

  private scheduleSave(): void {
    if (typeof window === 'undefined') return;
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
    }
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.flushSaveNow();
    }, SAVE_DEBOUNCE_MS);
  }

  public async flushSaveNow(): Promise<void> {
    if (this.dirtyPersistKeys.size === 0) return;
    const keys = [...this.dirtyPersistKeys];
    this.dirtyPersistKeys.clear();

    const upserts: StoredChunkRecord[] = [];
    const deletes: string[] = [];
    const now = Date.now();

    for (const key of keys) {
      const chunk = this.chunks.get(key);
      if (!chunk || chunk.solidCount <= 0) {
        deletes.push(key);
      } else {
        upserts.push({
          key,
          cx: chunk.cx,
          cy: chunk.cy,
          cz: chunk.cz,
          solidCount: chunk.solidCount,
          rle: encodeChunkRle(chunk.data),
          updatedAt: now,
        });
      }
    }
    await this.storage.saveBatch(upserts, deletes);
    this.persistedChunkCount = this.chunks.size;
    this.onCountChange?.(this.totalSolidCount, this.persistedChunkCount > 0);
  }

  public async loadFromStorage(world?: RAPIER.World): Promise<number> {
    const records = await this.storage.loadAll();
    this.disposeRuntimeChunks(world);

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const rec of records) {
      if (!rec.rle || rec.solidCount <= 0) continue;
      const chunk = this.getOrCreateChunk(rec.cx, rec.cy, rec.cz);
      const decoded = decodeChunkRle(rec.rle, SPARSE_CHUNK_VOLUME);
      chunk.data.set(decoded);
      let solid = 0;
      for (let i = 0; i < decoded.length; i++) {
        if (decoded[i] !== 0) solid++;
      }
      chunk.solidCount = solid;
      this.totalSolidCount += solid;
      if (solid > 0) {
        chunk.meshDirty = true;
        chunk.colliderDirty = true;
        this.dirtyMeshes.add(chunk);
        if (chunk.minX < minX) minX = chunk.minX;
        if (chunk.maxX > maxX) maxX = chunk.maxX;
        if (chunk.minZ < minZ) minZ = chunk.minZ;
        if (chunk.maxZ > maxZ) maxZ = chunk.maxZ;
      } else {
        this.removeChunkIfEmpty(chunk, world);
      }
    }

    this.flushDirtyMeshes(world);
    this.persistedChunkCount = this.chunks.size;
    this.onCountChange?.(this.totalSolidCount, this.persistedChunkCount > 0);
    if (minX <= maxX && minZ <= maxZ) {
      this.onRegionChanged?.({ minX, maxX, minZ, maxZ });
    }
    return this.totalSolidCount;
  }

  private disposeRuntimeChunks(world?: RAPIER.World): void {
    for (const chunk of this.chunks.values()) {
      if (chunk.mesh) {
        this.root.remove(chunk.mesh);
        chunk.mesh.geometry.dispose();
        chunk.mesh = null;
      }
      if (world && chunk.colliders.length > 0) {
        for (const col of chunk.colliders) {
          world.removeCollider(col, false);
        }
        chunk.colliders.length = 0;
      }
    }
    this.chunks.clear();
    this.columns.clear();
    this.dirtyMeshes.clear();
    this.totalSolidCount = 0;
  }

  public exportChunkRecords(): SharedChunkEntry[] {
    const out: SharedChunkEntry[] = [];
    for (const chunk of this.chunks.values()) {
      if (chunk.solidCount <= 0) continue;
      out.push({
        cx: chunk.cx,
        cy: chunk.cy,
        cz: chunk.cz,
        rle: encodeChunkRle(chunk.data),
      });
    }
    return out;
  }

  public async importChunkRecords(
    entries: SharedChunkEntry[],
    world?: RAPIER.World,
    mode: 'merge' | 'replace' = 'merge'
  ): Promise<{ importedVoxels: number; totalVoxels: number }> {
    if (mode === 'replace') {
      await this.clearAllBuilds(world);
    }

    let importedVoxels = 0;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;

    for (let e = 0; e < entries.length; e++) {
      const rec = entries[e];
      if (!rec.rle || rec.rle.byteLength === 0) continue;
      const decoded = decodeChunkRle(rec.rle, SPARSE_CHUNK_VOLUME);
      const chunk = this.getOrCreateChunk(rec.cx, rec.cy, rec.cz);
      let touched = false;

      for (let i = 0; i < SPARSE_CHUNK_VOLUME; i++) {
        const val = decoded[i];
        if (val === 0) continue;
        const clamped = val <= BUILD_MATERIALS.length ? val : 1;
        const prev = chunk.data[i];
        if (prev !== clamped) {
          chunk.data[i] = clamped;
          if (prev === 0) {
            chunk.solidCount++;
            this.totalSolidCount++;
          }
          importedVoxels++;
          touched = true;
        }
      }

      if (touched) {
        chunk.meshDirty = true;
        chunk.colliderDirty = true;
        this.dirtyMeshes.add(chunk);
        this.dirtyPersistKeys.add(chunk.key);
        if (chunk.minX < minX) minX = chunk.minX;
        if (chunk.maxX > maxX) maxX = chunk.maxX;
        if (chunk.minZ < minZ) minZ = chunk.minZ;
        if (chunk.maxZ > maxZ) maxZ = chunk.maxZ;
      } else if (chunk.solidCount <= 0) {
        this.removeChunkIfEmpty(chunk, world);
      }
    }

    if (importedVoxels > 0) {
      this.flushDirtyMeshes(world);
      this.persistedChunkCount = Math.max(this.persistedChunkCount, this.chunks.size);
      await this.flushSaveNow();
      this.onCountChange?.(this.totalSolidCount, this.persistedChunkCount > 0);
      if (minX <= maxX && minZ <= maxZ) {
        this.onRegionChanged?.({ minX: minX - 1, maxX: maxX + 1, minZ: minZ - 1, maxZ: maxZ + 1 });
      }
    }

    return { importedVoxels, totalVoxels: this.totalSolidCount };
  }

  public async clearAllBuilds(world?: RAPIER.World): Promise<void> {
    if (this.saveTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.dirtyPersistKeys.clear();

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const chunk of this.chunks.values()) {
      if (chunk.minX < minX) minX = chunk.minX;
      if (chunk.maxX > maxX) maxX = chunk.maxX;
      if (chunk.minZ < minZ) minZ = chunk.minZ;
      if (chunk.maxZ > maxZ) maxZ = chunk.maxZ;
    }

    this.disposeRuntimeChunks(world);
    this.persistedChunkCount = 0;
    await this.storage.clearAll();
    this.onCountChange?.(0, false);
    if (minX <= maxX && minZ <= maxZ) {
      this.onRegionChanged?.({ minX, maxX, minZ, maxZ });
    }
  }
}
