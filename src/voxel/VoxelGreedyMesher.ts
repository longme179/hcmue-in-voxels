import * as THREE from 'three';

const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LIN[i] = (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)) * 255;
}

const AO_LUT = [0.54, 0.72, 0.87, 1.0];

let maskBuf = new Int32Array(2048);

function ensureMaskSize(size: number): Int32Array {
  if (maskBuf.length < size) {
    maskBuf = new Int32Array(size);
  }
  return maskBuf;
}

function vertexAO(side1: number, side2: number, corner: number): number {
  if (side1 && side2) return 0;
  return 3 - (side1 + side2 + corner);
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
  const x0 = Math.max(0, subMinX);
  const y0 = Math.max(0, subMinY);
  const z0 = Math.max(0, subMinZ);
  const x1 = Math.min(sx, subMaxX);
  const y1 = Math.min(sy, subMaxY);
  const z1 = Math.min(sz, subMaxZ);
  if (x0 >= x1 || y0 >= y1 || z0 >= z1) return null;

  const strideY = sz;
  const strideX = sy * sz;

  const getVox = (x: number, y: number, z: number): number => {
    if (x < 0 || x >= sx || y < 0 || y >= sy || z < 0 || z >= sz) return 0;
    return data[x * strideX + y * strideY + z];
  };

  const isSolid = (x: number, y: number, z: number): number => {
    if (x < 0 || x >= sx || y < 0 || y >= sy || z < 0 || z >= sz) return 0;
    return data[x * strideX + y * strideY + z] !== 0 ? 1 : 0;
  };

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const mins = [x0, y0, z0];
  const maxs = [x1, y1, z1];

  const coord = [0, 0, 0];
  const nVec = [0, 0, 0];

  for (let d = 0; d < 3; d++) {
    const u = (d + 1) % 3;
    const v = (d + 2) % 3;

    const uStart = mins[u];
    const uEnd = maxs[u];
    const vStart = mins[v];
    const vEnd = maxs[v];
    const uLen = uEnd - uStart;
    const vLen = vEnd - vStart;
    const mask = ensureMaskSize(uLen * vLen);

    for (let dir = -1; dir <= 1; dir += 2) {
      nVec[0] = 0;
      nVec[1] = 0;
      nVec[2] = 0;
      nVec[d] = dir;

      const faceShade = d === 1 ? (dir > 0 ? 1.0 : 0.72) : d === 0 ? 0.91 : 0.85;

      for (let slice = mins[d]; slice < maxs[d]; slice++) {
        let hasFace = false;
        let mIdx = 0;

        for (let iv = vStart; iv < vEnd; iv++) {
          for (let iu = uStart; iu < uEnd; iu++) {
            coord[d] = slice;
            coord[u] = iu;
            coord[v] = iv;
            const pid = getVox(coord[0], coord[1], coord[2]);
            if (pid === 0) {
              mask[mIdx++] = 0;
              continue;
            }
            const nx = coord[0] + nVec[0];
            const ny = coord[1] + nVec[1];
            const nz = coord[2] + nVec[2];
            if (isSolid(nx, ny, nz)) {
              mask[mIdx++] = 0;
              continue;
            }

            const duX = u === 0 ? 1 : 0, duY = u === 1 ? 1 : 0, duZ = u === 2 ? 1 : 0;
            const dvX = v === 0 ? 1 : 0, dvY = v === 1 ? 1 : 0, dvZ = v === 2 ? 1 : 0;

            const sUM = isSolid(nx - duX, ny - duY, nz - duZ);
            const sUP = isSolid(nx + duX, ny + duY, nz + duZ);
            const sVM = isSolid(nx - dvX, ny - dvY, nz - dvZ);
            const sVP = isSolid(nx + dvX, ny + dvY, nz + dvZ);

            const c00 = isSolid(nx - duX - dvX, ny - duY - dvY, nz - duZ - dvZ);
            const c10 = isSolid(nx + duX - dvX, ny + duY - dvY, nz + duZ - dvZ);
            const c11 = isSolid(nx + duX + dvX, ny + duY + dvY, nz + duZ + dvZ);
            const c01 = isSolid(nx - duX + dvX, ny - duY + dvY, nz - duZ + dvZ);

            const ao0 = vertexAO(sUM, sVM, c00);
            const ao1 = vertexAO(sUP, sVM, c10);
            const ao2 = vertexAO(sUP, sVP, c11);
            const ao3 = vertexAO(sUM, sVP, c01);

            mask[mIdx++] = (pid << 8) | (ao0 << 6) | (ao1 << 4) | (ao2 << 2) | ao3;
            hasFace = true;
          }
        }

        if (!hasFace) continue;

        for (let j = 0; j < vLen; j++) {
          for (let i = 0; i < uLen; ) {
            const key = mask[j * uLen + i];
            if (key === 0) {
              i++;
              continue;
            }

            let w = 1;
            while (i + w < uLen && mask[j * uLen + i + w] === key) {
              w++;
            }

            let h = 1;
            outer: while (j + h < vLen) {
              const rowOff = (j + h) * uLen + i;
              for (let k = 0; k < w; k++) {
                if (mask[rowOff + k] !== key) break outer;
              }
              h++;
            }

            for (let dj = 0; dj < h; dj++) {
              const rowOff = (j + dj) * uLen + i;
              for (let di = 0; di < w; di++) {
                mask[rowOff + di] = 0;
              }
            }

            const pid = key >>> 8;
            const ao0 = AO_LUT[(key >>> 6) & 3] * faceShade;
            const ao1 = AO_LUT[(key >>> 4) & 3] * faceShade;
            const ao2 = AO_LUT[(key >>> 2) & 3] * faceShade;
            const ao3 = AO_LUT[key & 3] * faceShade;

            const pal = palette[pid] ?? [190, 185, 178, 0];
            const pr = SRGB_TO_LIN[pal[0] & 255];
            const pg = SRGB_TO_LIN[pal[1] & 255];
            const pb = SRGB_TO_LIN[pal[2] & 255];

            const dPos = (slice + (dir > 0 ? 1 : 0)) * voxelSize;
            const u0Pos = (uStart + i) * voxelSize;
            const u1Pos = (uStart + i + w) * voxelSize;
            const v0Pos = (vStart + j) * voxelSize;
            const v1Pos = (vStart + j + h) * voxelSize;

            const p0 = [0, 0, 0];
            const p1 = [0, 0, 0];
            const p2 = [0, 0, 0];
            const p3 = [0, 0, 0];

            p0[d] = dPos; p0[u] = u0Pos; p0[v] = v0Pos;
            p1[d] = dPos; p1[u] = u1Pos; p1[v] = v0Pos;
            p2[d] = dPos; p2[u] = u1Pos; p2[v] = v1Pos;
            p3[d] = dPos; p3[u] = u0Pos; p3[v] = v1Pos;

            const baseV = positions.length / 3;
            positions.push(
              p0[0] + offsetX, p0[1] + offsetY, p0[2] + offsetZ,
              p1[0] + offsetX, p1[1] + offsetY, p1[2] + offsetZ,
              p2[0] + offsetX, p2[1] + offsetY, p2[2] + offsetZ,
              p3[0] + offsetX, p3[1] + offsetY, p3[2] + offsetZ
            );

            for (let k = 0; k < 4; k++) {
              normals.push(nVec[0], nVec[1], nVec[2]);
            }

            colors.push(
              Math.min(255, Math.round(pr * ao0)), Math.min(255, Math.round(pg * ao0)), Math.min(255, Math.round(pb * ao0)),
              Math.min(255, Math.round(pr * ao1)), Math.min(255, Math.round(pg * ao1)), Math.min(255, Math.round(pb * ao1)),
              Math.min(255, Math.round(pr * ao2)), Math.min(255, Math.round(pg * ao2)), Math.min(255, Math.round(pb * ao2)),
              Math.min(255, Math.round(pr * ao3)), Math.min(255, Math.round(pg * ao3)), Math.min(255, Math.round(pb * ao3))
            );

            const flipDiag = ao0 + ao2 < ao1 + ao3;
            if (dir > 0) {
              if (flipDiag) {
                indices.push(baseV + 1, baseV + 2, baseV + 3, baseV + 1, baseV + 3, baseV);
              } else {
                indices.push(baseV, baseV + 1, baseV + 2, baseV, baseV + 2, baseV + 3);
              }
            } else {
              if (flipDiag) {
                indices.push(baseV + 1, baseV + 3, baseV + 2, baseV + 1, baseV, baseV + 3);
              } else {
                indices.push(baseV, baseV + 2, baseV + 1, baseV, baseV + 3, baseV + 2);
              }
            }

            i += w;
          }
        }
      }
    }
  }

  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  const colArr = new Uint8Array(colors);
  const colAttr = new THREE.BufferAttribute(colArr, 3, true);
  geo.setAttribute('color', colAttr);
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}
