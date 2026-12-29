#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ ! -d "$ROOT_DIR/vendor/HCMUE-in-3D/models" ]; then
  echo "Missing vendor/HCMUE-in-3D. Run: git clone --depth=1 https://github.com/longme179/HCMUE-in-3D $ROOT_DIR/vendor/HCMUE-in-3D"
  exit 1
fi

echo "Running Blender 2x Teardown PBR-to-Voxel & Voxel Island Terrain pipeline..."
blender --background --python "$ROOT_DIR/pipeline/voxelize_hcmue.py"
ls -lh "$ROOT_DIR/public/assets/hcmue_voxels.bin" "$ROOT_DIR/public/assets/voxel_manifest.json"
