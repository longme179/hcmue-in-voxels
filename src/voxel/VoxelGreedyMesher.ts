import * as THREE from 'three';
import {
  buildGreedyVoxelRaw,
  packPaletteLinearRGB,
  type GreedyMeshRawData,
} from './VoxelGreedyRaw';

export { buildGreedyVoxelRaw, packPaletteLinearRGB, type GreedyMeshRawData };

export function rawToBufferGeometry(raw: GreedyMeshRawData): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(raw.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(raw.normals, 3, true));
  geo.setAttribute('color', new THREE.BufferAttribute(raw.colors, 3, true));
  geo.setIndex(new THREE.BufferAttribute(raw.indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

export function buildGreedyVoxelGeometry(
  data: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  palette: [r: number, g: number, b: number, kind: number][],
  voxelSize: number,
  subMinX = 0,
  subMinY = 0,
  subMinZ = 0,
  subMaxX = sx,
  subMaxY = sy,
  subMaxZ = sz,
  offsetX = 0,
  offsetY = 0,
  offsetZ = 0
): THREE.BufferGeometry | null {
  const raw = buildGreedyVoxelRaw(
    data,
    sx,
    sy,
    sz,
    packPaletteLinearRGB(palette),
    voxelSize,
    subMinX,
    subMinY,
    subMinZ,
    subMaxX,
    subMaxY,
    subMaxZ,
    offsetX,
    offsetY,
    offsetZ
  );
  return raw ? rawToBufferGeometry(raw) : null;
}
