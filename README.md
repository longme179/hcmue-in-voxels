<div align="center">

# HCMUE in Voxels

**An unofficial, non-commercial 7.84M-voxel floating island physics sandbox inspired by Ho Chi Minh City University of Education (HCMUE), built for the browser with Three.js, TypeScript, Preact, and Rapier3D WASM.**

> [!NOTE]
> **Unofficial Personal Project & Legal Notice / Tuyên bố miễn trừ trách nhiệm & Lưu ý pháp lý:**
> - **English:** This is an independent, non-commercial personal fan project built strictly for 3D WebGL/WebGPU graphics and physics exploration. It is **not affiliated with, endorsed by, or representing** Ho Chi Minh City University of Education (HCMUE / Trường ĐH Sư phạm TP.HCM) or any neighboring District 5 institution. All voxel physics interactions are purely fictional. For legal compliance, **national flags and official state emblems are intentionally omitted** from the voxel map and all preview renders. For feedback or removal requests, open an issue at [github.com/longme179/hcmue-in-voxels/issues](https://github.com/longme179/hcmue-in-voxels/issues).
> - **Tiếng Việt:** Đây là dự án cá nhân độc lập, phi chính thức và phi thương mại phục vụ học tập kỹ thuật đồ họa WebGL/WebGPU và mô phỏng vật lý 3D. Dự án **không đại diện, không liên kết, không giả mạo và không được bảo trợ** bởi Trường Đại học Sư phạm TP.HCM (HCMUE) hay bất kỳ trường học, cơ quan, tổ chức nào lân cận. Mọi tương tác vật lý voxel chỉ là mô phỏng hư cấu. Để tuân thủ quy định pháp luật, **hình ảnh Quốc kỳ Việt Nam và các biểu trưng nhà nước đã được chủ động lược bỏ** khỏi toàn bộ bản đồ voxel và ảnh minh họa. Mọi yêu cầu góp ý hoặc gỡ bỏ nội dung, vui lòng mở issue tại [github.com/longme179/hcmue-in-voxels/issues](https://github.com/longme179/hcmue-in-voxels/issues).

[![Play Live](https://img.shields.io/badge/PLAY_LIVE-hcmue--in--voxels.vercel.app-f97316?style=for-the-badge&logo=vercel&logoColor=white)](https://hcmue-in-voxels.vercel.app)
[![WebGPU](https://img.shields.io/badge/WebGPU_+_WebGL2-Three.js_r188-6d28d9?style=for-the-badge&logo=threedotjs&logoColor=white)](https://threejs.org/)
[![Rapier3D](https://img.shields.io/badge/Rapier3D-WASM_Physics-e11d48?style=for-the-badge&logo=webassembly&logoColor=white)](https://rapier.rs/)
[![Preact](https://img.shields.io/badge/Preact_+_Signals-Light_Pixel_UI-0284c7?style=for-the-badge&logo=preact&logoColor=white)](https://preactjs.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178c6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

<br />

<a href="https://hcmue-in-voxels.vercel.app">
  <img src="public/og_preview.png" alt="HCMUE in Voxels pixel-art cover authored in Pixelorama" width="100%" />
</a>

<sub><i>Original 1200x630 pixel-art OpenGraph cover painted live in Pixelorama via Pixelorama-MCP (pipeline/draw_og_preview.mjs).</i></sub>

<br /><br />

<a href="https://hcmue-in-voxels.vercel.app">
  <img src="docs/demo_hero.png" alt="HCMUE in Voxels floating voxel island at golden hour with Light-Mode Pixelorama HUD" width="100%" />
</a>

<sub><i>Full 7.84M-voxel floating island of HCMUE and surrounding District 5 blocks hovering above voxel clouds at golden hour with the bright Light-Mode Pixelorama HUD.</i></sub>

</div>

---

## Showcase

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/demo_campus.png" alt="Daylight HCMUE Courtyard with User-Built Voxel Architecture and NPCs" width="100%" />
      <br />
      <b>Voxel Building, URL Sharing, and Campus NPCs</b><br />
      <sub>Build custom 0.38 m voxel towers and bridges anchored to campus buildings, sculpt existing walls directly, spawn roaming voxel mini-figs on a chunked WalkGrid, and share creations via compressed #build= URLs or .hcmuebuild files with zero backend cost.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/demo_purple.png" alt="Hollow Purple 200% Voxel Erasure Tunnel" width="100%" />
      <br />
      <b>Hollow Purple (100% / 200%)</b><br />
      <sub>Blue and Red orbs converge into a voxelized energy sphere that carves clean erasure tunnels straight through entire campus wings.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/demo_destruction.png" alt="Teardown-Style Voxel Physics and Off-Thread Structural Collapse" width="100%" />
      <br />
      <b>Teardown-Style Structural Collapse</b><br />
      <sub>Persistent browser Web Workers run greedy sub-chunk remeshing and 6-neighbor BFS flood-fill off the main thread so severed roofs, campus towers, and user-built bridges detach into tumbling Rapier3D rigid bodies.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/demo_incursion.png" alt="Realtime Per-Voxel Dual-Island Incursion Collision" width="100%" />
      <br />
      <b>Realtime Dual-Island Incursion Collision</b><br />
      <sub>An overhead portal drops a full-scale 1:1 inverted voxel mirror of the island. Both islands collide voxel-by-voxel across buildings, user-built towers, and terrain crust, crushing masonry and detaching chunks in real time before final zero-G collapse.</sub>
    </td>
  </tr>
</table>

---

## Sandbox Tools and Controls

| Key | Tool | What It Does |
| :---: | :--- | :--- |
| **`H`** | **Hand** *(Default)* | Orbit and pan camera freely without editing or firing at the island. |
| **`1`** | **Throw** | Launch physics projectiles with swept voxel piercing (Breach, Rock, Wrecking Ball, Crate, and Bowl). |
| **`2`** | **Meteor** | Call targeted meteor strikes or trigger **Shower x12** across the island. |
| **`3`** | **Tornado** | Spawn wandering vortices that tear voxel chunks, rubble, and NPCs skyward. |
| **`4`** | **Purple** | Cast voxelized **Hollow Purple** (`100%` or `200%`) to carve erasure tunnels. |
| **`5`** | **Laser** | Hold and drag a piercing orbital beam to slice cleanly through structures. |
| **`6`** | **Incursion** | Open an overhead portal and drop an inverted full-scale voxel clone with realtime per-voxel collision, reverse gravity, and zero-G shatter. |
| **`7` / `B`** | **Build** | Place `1x`, `2x`, or `4x` voxel brushes across 8 materials (stored locally in IndexedDB), erase placed blocks or sculpt campus buildings directly (`Alt+Click`), and share builds via **Share** (`#build=` URL), **Export** (`.hcmuebuild`), or **Import**. |
| **`8` / `N`** | **NPC** | Spawn `1`, `5`, `20`, or **Crowd +50** instanced voxel mini-figs that walk across campus courtyards and rooftops, flee nearby blasts, and react to tornadoes and zero gravity. |

### Camera, Time, and Environment

- **Orbit / Fly (`V`)**: Switch between Orbit camera (drag to orbit, right-drag to pan, scroll to zoom) and Free-Fly drone mode (`WASD` plus right-mouse look).
- **Campus Presets**: Jump directly to **Island**, **Block A**, **Library G**, **Hall B**, **Block C**, **Gym**, or **Underside**.
- **Time Scale**: Pause (`P`), `0.2x`, `0.5x`, or `1x` simulation speed for slow-motion collapses.
- **Lighting and Quality**: Switch **Day / Sunset / Night** skies and **Low / Medium / High** presets in Settings. **Low** is default for instant loads on every device and skips downloading the 4.41 MB HDR sky until switching to Medium or High.
- **Instant Rebuild (`R`)**: Restore the 7.84M-voxel campus and reload saved user builds from IndexedDB.

---

## Under the Hood

- **100% Static Client Architecture ($0 Server Cost)**: Runs completely in the visitor's browser on static hosting with no backend workers, databases, or user tracking.
- **Persistent Browser Runtime Web Worker Pool**: `RuntimeWorkerPool.ts` and `voxel.worker.ts` run greedy 34x34x34 padded sub-chunk remeshing and 6-neighbor BFS structural connectivity across 2 to 3 browser worker threads with `resetEpoch`, `chunkMeshRevs`, and `editVersion` guards against stale async updates.
- **Unified 3D World-Space Chunk Grid**: `UnifiedVoxelGrid.ts` indexes all 248 multi-LOD campus and terrain shapes plus `SparseChunkGrid.ts` user chunks (`32x32x32` at `0.38 m`) into 19,333 world-space `12.16 m` 3D chunk cells for O(1) voxel queries, direct campus sculpting, cross-world structural collapse between user builds and HCMUE buildings, and fast 3D dual-island collision broadphase.
- **Realtime Dual-Island Per-Voxel Collision**: During Incursion, `VoxelWorld.ts` resolves live bilateral voxel contacts between the descending inverted Mirror Island, the Main Island, user-built sparse chunks, dynamic rigid bodies, and NPCs, detaching fractured buildings via off-thread BFS while both worlds grind together.
- **Zero-Cost Build Sharing**: `BuildShare.ts` packs RLE-encoded `SparseChunkGrid` chunks into a compact binary envelope compressed with native Web `CompressionStream('deflate-raw')` for `#build=` URL hash sharing and `.hcmuebuild` file export/import.
- **Chunked WalkGrid and SoA ECS NPCs**: `WalkGrid.ts` lazily builds `16x16` walkable surface chunks and incrementally refreshes only damaged regions while `NpcSystem.ts` updates roaming crowds in typed Structure-of-Arrays buffers rendered through 7 `InstancedMesh` draw calls.
- **WebGPU and TSL Pipeline (Auto WebGL2 Fallback)**: Powered by Three.js r188 `WebGPURenderer` with AgX tone mapping, TSL Mipmap Bloom, GTAO (High), volumetric portal rays, and up to 32,768 GPU-simulated debris voxels via WGSL compute shaders.
- **Content-Hashed Asset Versioning and Lazy HDR**: `vite.config.ts` and `versionCheck.ts` content-hash `.bin`, `.json`, and `.hdr` assets with `/version.json` update checks, while `SceneAtmosphere.ts` defers downloading the 4.41 MB `saigon_sky.hdr` until Medium or High is selected.
- **Light-Mode Pixelorama UI and Preact HUD**: Custom bright Light-Mode 9-slice panels, icons, and OG cover authored in Pixelorama (`pipeline/draw_pixel_ui.mjs`, `pipeline/draw_og_preview.mjs`) and rendered with Preact plus `@preact/signals`.

---

## Run Locally

```bash
git clone https://github.com/longme179/hcmue-in-voxels.git
cd hcmue-in-voxels
npm install
npm run dev
```

### Build and Asset Pipeline

```bash
npm run typecheck  # TypeScript check
npm run build      # Production bundle -> dist/
npm run preview    # Preview production build locally
npm run assets     # Re-bake 2x voxel island from vendor/HCMUE-in-3D in Blender
```

---

## Credits

- 3D campus and District 5 source geometry converted from **[longme179/HCMUE-in-3D](https://github.com/longme179/HCMUE-in-3D)**.
- Surrounding urban footprints inspired by map data from [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL).
- Built with [Three.js](https://threejs.org/), [Rapier3D](https://rapier.rs/), [Preact](https://preactjs.com/), [Vite](https://vite.dev/), and [Pixelorama](https://orama-interactive.itch.io/pixelorama).
