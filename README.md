# HCMUE Voxel Sandbox

Browser 3D voxel destruction sandbox built with Three.js, TypeScript, and Rapier3D WASM. The scene converts the HCMUE campus (280 An Duong Vuong, District 5, Ho Chi Minh City) and surrounding District 5 blocks (SGU, HCMUS, Le Hong Phong, Everrich, Lam Son, and nearby shophouses) from [HCMUE-in-3D](https://github.com/longme179/HCMUE-in-3D) into a destructible floating voxel island.

## Features

- **2x Voxel World**: 0.38 m voxels for HCMUE buildings with procedural multi-story interior floor slabs and partition walls, 0.54 m voxels for surrounding District 5 buildings, 0.66 m unified urban ground, and 2.0 m rolling grassy island terrain with voxel trees and voxel clouds below the island.
- **Voxel-to-Voxel Physics**: Greedy-meshed static sub-chunks update Rapier3D compound colliders on carve. Real-time 6-neighbor BFS flood-fill detaches unsupported upper sections into dynamic rigid bodies. Resting single-voxel debris clumps 5-to-1 to keep frame rates stable.
- **Tools**:
  - `H` Hand: orbit and pan camera without interacting with voxels (default).
  - `1` Throw: Breacher charge, Rock, Wrecking Ball, Container Crate, and Bowling Ball with swept voxel piercing.
  - `2` Meteor: targeted meteor strikes and 12-meteor shower.
  - `3` Tornado: wandering vortex pulling voxel chunks and debris.
  - `4` Purple: voxelized Hollow Purple (Blue and Red convergence into an imaginary-mass erasure orb, 100% and 200% modes).
  - `5` Laser: piercing cutting beam and remote C4 charges.
  - `6` Incursion: overhead orange-black portal opens ~420 m above the campus, spawning a full-scale 1:1 upside-down voxel clone of the main island that descends linearly with subtle reverse gravity and shatters both islands completely into a permanent zero-G floating debris field until Reset.
- **Pixel-Art UI**: 9-slice frames and icons exported from Pixelorama (`pipeline/draw_pixel_ui.mjs`), with Sunset lighting and Medium graphics quality enabled by default.

## Commands

```bash
npm install
npm run dev      # Start Vite dev server at http://localhost:5173
npm run build    # Type-check and build into dist/
npm run assets   # Re-bake voxel island from vendor/HCMUE-in-3D in Blender
```
