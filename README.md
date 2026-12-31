<div align="center">

# HCMUE in Voxels

**An unofficial, non-commercial 7.84M-voxel floating island physics sandbox inspired by Ho Chi Minh City University of Education (HCMUE) — built for the browser with Three.js, TypeScript, Preact, and Rapier3D WASM.**

> [!NOTE]
> **Unofficial Personal Project / Tuyên bố miễn trừ trách nhiệm:** This is an independent, non-commercial personal fan project built strictly for 3D WebGL/WebGPU graphics & physics exploration. It is **not affiliated with, endorsed by, or representing** Ho Chi Minh City University of Education (HCMUE / Trường ĐH Sư phạm TP.HCM) or any neighboring institution. All voxel physics interactions are purely fictional. For feedback or removal requests, please open an issue at [github.com/longme179/hcmue-in-voxels/issues](https://github.com/longme179/hcmue-in-voxels/issues).

[![Play Live](https://img.shields.io/badge/PLAY_LIVE-hcmue--in--voxels.vercel.app-f97316?style=for-the-badge&logo=vercel&logoColor=white)](https://hcmue-in-voxels.vercel.app)
[![WebGPU](https://img.shields.io/badge/WebGPU_+_WebGL2-Three.js_r188-6d28d9?style=for-the-badge&logo=threedotjs&logoColor=white)](https://threejs.org/)
[![Rapier3D](https://img.shields.io/badge/Rapier3D-WASM_Physics-e11d48?style=for-the-badge&logo=webassembly&logoColor=white)](https://rapier.rs/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178c6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

<br />

<a href="https://hcmue-in-voxels.vercel.app">
  <img src="docs/demo_hero.png" alt="HCMUE in Voxels — Floating Voxel Island at Golden Hour" width="100%" />
</a>

<sub><i>Full floating voxel island of HCMUE & surrounding District 5 blocks hovering above voxel clouds in golden-hour sunset lighting.</i></sub>

</div>

---

## Showcase

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/demo_campus.png" alt="HCMUE Campus 2x High-Res Voxels" width="100%" />
      <br />
      <b>2× High-Resolution Voxel Campus</b><br />
      <sub>0.38 m voxels for HCMUE (Front Gate, Blocks A–K, Library G, Annex West D, Gym, Courtyard) with procedural multi-story interior floor slabs and partition walls.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/demo_purple.png" alt="Hollow Purple 200% Voxel Erasure" width="100%" />
      <br />
      <b>Hollow Purple (100% / 200%)</b><br />
      <sub>Blue &amp; Red converge into a voxelized imaginary-mass orb that carves clean glowing erasure tunnels straight through entire campus wings.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/demo_destruction.png" alt="Teardown-Style Voxel Physics & Meteor Shower" width="100%" />
      <br />
      <b>Teardown-Style Structural Collapse</b><br />
      <sub>Real-time 6-neighbor BFS flood-fill detaches unsupported upper stories into falling Rapier3D rigid-body chunks and cascading voxel rubble.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/demo_incursion.png" alt="Multiversal Incursion Event" width="100%" />
      <br />
      <b>Multiversal Incursion</b><br />
      <sub>An overhead burnt-orange &amp; void-black portal opens 420 m above campus, dropping a full-scale 1:1 upside-down voxel clone of the island with reverse gravity until both worlds shatter into zero-G ruins.</sub>
    </td>
  </tr>
</table>

---

## Destruction Arsenal & Controls

| Key | Tool | What It Does |
| :---: | :--- | :--- |
| **`H`** | **Hand** *(Default)* | Pure orbit & pan camera without accidentally carving or firing at the campus. |
| **`1`** | **Throw** | Fire physics projectiles with swept voxel piercing: **Breacher**, **Rock**, **Wrecking Ball**, **Container Crate**, and **Bowling Ball**. |
| **`2`** | **Meteor** | Call targeted fiery meteor impacts or unleash **Shower ×12** across the island. |
| **`3`** | **Tornado** | Spawn wandering voxel-tearing vortices that rip chunks and debris skyward. |
| **`4`** | **Purple** | Cast voxelized **Hollow Purple** (`100%` or `200%` mode) to erase everything along its path. |
| **`5`** | **Orbital Laser** | Hold and drag a piercing sci-fi cyan orbital beam to slice cleanly through voxel structures. |
| **`6`** | **Incursion** | Trigger a full-scale multiversal **Incursion** — overhead portal, descending inverted island, subtle anti-gravity, and total zero-G annihilation. |

### Camera, Time & Environment

- **Orbit / Fly (`V`)**: Switch between Orbit camera (drag to orbit, right-drag to pan, scroll to zoom) and Free-Fly drone mode (`WASD` + right-mouse look).
- **Campus Presets**: Jump straight to **Island**, **Block A**, **Library G**, **Hall B**, **Block C**, **Gym**, or **Underside**.
- **Time Scale**: Pause (`P`), `0.2×`, `0.5×`, or `1×` real-time physics for slow-motion collapses.
- **Lighting & Quality**: Toggle **Day / Sunset / Night** skies and **Low / Medium / High** shadow presets inside the Pixelorama-designed settings menu.
- **Instant Rebuild (`R`)**: Reset the entire 7.84M-voxel island cleanly at any time.

---

## Under the Hood

- **WebGPU + TSL Cinema Pipeline (Auto WebGL2 Fallback)**: Powered by Three.js r188 `WebGPURenderer` + `RenderPipeline` with **AgX Tone Mapping**, HDR **TSL Mipmap Bloom**, **GTAO Ambient Occlusion** (High preset), **Volumetric Portal God-Rays**, and pure TSL sky/portal shaders — automatically falling back to WebGL2 on unsupported browsers.
- **32,768-Voxel WebGPU Compute Debris**: On WebGPU browsers, `VoxelDebrisPool.ts` simulates up to **32,768** debris voxels and glowing HDR sparks directly on the GPU via WGSL Compute Shaders (gravity, island deck bounce, blast waves, tornado swirl, reverse gravity, and zero-G drift), seamlessly falling back to CPU instancing with 5-to-1 clumping on WebGL2.
- **7,839,933 Solid Voxels in a 7.87 MB Binary**: Run-length encoded (`public/assets/hcmue_voxels.bin` + `voxel_manifest.json`) across **248 voxel shapes**:
  - `0.38 m` campus buildings (HCMUE Blocks A, B, C, H, I, J, K, Hall D, Annex West D, Library G, Gym, Thực Hành High School, Front Gate, trees & fixtures)
  - `0.54 m` neighboring District 5 blocks (EverRich 25F U-tower, Lam Sơn Sports Complex & striped soccer pitches/pools, SGU & SGU East, Saigon Petro, HCMUS, Lê Hồng Phong, 3-carriageway Nguyễn Văn Cừ boulevard)
  - `0.66 m` unified urban ground & `2.0 m` sculpted grassy floating island crust + voxel clouds below
- **Greedy Meshing & Dirty Sub-Chunks**: Each carved region remeshes only affected sub-chunks via `VoxelGreedyMesher.ts` and updates Rapier3D compound colliders incrementally.
- **Real-Time Structural Connectivity**: `VoxelConnectivity.ts` runs 6-neighbor BFS flood-fill after impacts so severed towers and roof overhangs detach as dynamic rigid bodies with voxel-to-voxel collisions.
- **Hand-Crafted Pixel-Art HUD**: Custom 9-slice panels and icons authored via Pixelorama (`pipeline/draw_pixel_ui.mjs`).

---

## Run Locally

```bash
git clone https://github.com/longme179/hcmue-in-voxels.git
cd hcmue-in-voxels
npm install
npm run dev      # Local dev server at http://localhost:5173
```

### Build & Asset Pipeline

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
