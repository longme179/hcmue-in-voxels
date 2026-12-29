import * as THREE from 'three';

const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LIN[i] = (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)) * 255;
}

const AO_LUT = [0.54, 0.72, 0.87, 1.0];

let maskBuf = new Int32Array(4096);
let posScratch = new Float32Array(65536 * 3);
let normScratch = new Int8Array(65536 * 3);
let colScratch = new Uint8Array(65536 * 3);
let idxScratch = new Uint32Array(65536 * 6);

function ensureMaskSize(size: number): Int32Array {
  if (maskBuf.length < size) {
    maskBuf = new Int32Array(Math.max(size, maskBuf.length * 2));
  }
  return maskBuf;
}

function ensureVertexCapacity(neededVerts: number): void {
  const curVerts = posScratch.length / 3;
  if (neededVerts <= curVerts) return;
  const nextVerts = Math.max(neededVerts, curVerts * 2);
  const nextPos = new Float32Array(nextVerts * 3);
  nextPos.set(posScratch);
  posScratch = nextPos;
  const nextNorm = new Int8Array(nextVerts * 3);
  nextNorm.set(normScratch);
  normScratch = nextNorm;
  const nextCol = new Uint8Array(nextVerts * 3);
  nextCol.set(colScratch);
  colScratch = nextCol;
}

function ensureIndexCapacity(neededIndices: number): void {
  if (neededIndices <= idxScratch.length) return;
  const nextIdx = new Uint32Array(Math.max(neededIndices, idxScratch.length * 2));
  nextIdx.set(idxScratch);
  idxScratch = nextIdx;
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

  let vCount = 0;
  let iCount = 0;

  const mins = [x0, y0, z0];
  const maxs = [x1, y1, z1];

  const coord = [0, 0, 0];
  const nVec = [0, 0, 0];
  const p0 = [0, 0, 0];
  const p1 = [0, 0, 0];
  const p2 = [0, 0, 0];
  const p3 = [0, 0, 0];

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

            p0[d] = dPos; p0[u] = u0Pos; p0[v] = v0Pos;
            p1[d] = dPos; p1[u] = u1Pos; p1[v] = v0Pos;
            p2[d] = dPos; p2[u] = u1Pos; p2[v] = v1Pos;
            p3[d] = dPos; p3[u] = u0Pos; p3[v] = v1Pos;

            ensureVertexCapacity(vCount + 4);
            ensureIndexCapacity(iCount + 6);

            const baseV = vCount;
            let pOff = baseV * 3;
            posScratch[pOff] = p0[0] + offsetX; posScratch[pOff + 1] = p0[1] + offsetY; posScratch[pOff + 2] = p0[2] + offsetZ;
            posScratch[pOff + 3] = p1[0] + offsetX; posScratch[pOff + 4] = p1[1] + offsetY; posScratch[pOff + 5] = p1[2] + offsetZ;
            posScratch[pOff + 6] = p2[0] + offsetX; posScratch[pOff + 7] = p2[1] + offsetY; posScratch[pOff + 8] = p2[2] + offsetZ;
            posScratch[pOff + 9] = p3[0] + offsetX; posScratch[pOff + 10] = p3[1] + offsetY; posScratch[pOff + 11] = p3[2] + offsetZ;

            const nx8 = nVec[0] * 127;
            const ny8 = nVec[1] * 127;
            const nz8 = nVec[2] * 127;
            for (let k = 0; k < 4; k++) {
              const no = pOff + k * 3;
              normScratch[no] = nx8;
              normScratch[no + 1] = ny8;
              normScratch[no + 2] = nz8;
            }

            colScratch[pOff] = Math.min(255, Math.round(pr * ao0));
            colScratch[pOff + 1] = Math.min(255, Math.round(pg * ao0));
            colScratch[pOff + 2] = Math.min(255, Math.round(pb * ao0));
            colScratch[pOff + 3] = Math.min(255, Math.round(pr * ao1));
            colScratch[pOff + 4] = Math.min(255, Math.round(pg * ao1));
            colScratch[pOff + 5] = Math.min(255, Math.round(pb * ao1));
            colScratch[pOff + 6] = Math.min(255, Math.round(pr * ao2));
            colScratch[pOff + 7] = Math.min(255, Math.round(pg * ao2));
            colScratch[pOff + 8] = Math.min(255, Math.round(pb * ao2));
            colScratch[pOff + 9] = Math.min(255, Math.round(pr * ao3));
            colScratch[pOff + 10] = Math.min(255, Math.round(pg * ao3));
            colScratch[pOff + 11] = Math.min(255, Math.round(pb * ao3));
            vCount += 4;

            const flipDiag = ao0 + ao2 < ao1 + ao3;
            if (dir > 0) {
              if (flipDiag) {
                idxScratch[iCount] = baseV + 1; idxScratch[iCount + 1] = baseV + 2; idxScratch[iCount + 2] = baseV + 3;
                idxScratch[iCount + 3] = baseV + 1; idxScratch[iCount + 4] = baseV + 3; idxScratch[iCount + 5] = baseV;
              } else {
                idxScratch[iCount] = baseV; idxScratch[iCount + 1] = baseV + 1; idxScratch[iCount + 2] = baseV + 2;
                idxScratch[iCount + 3] = baseV; idxScratch[iCount + 4] = baseV + 2; idxScratch[iCount + 5] = baseV + 3;
              }
            } else {
              if (flipDiag) {
                idxScratch[iCount] = baseV + 1; idxScratch[iCount + 1] = baseV + 3; idxScratch[iCount + 2] = baseV + 2;
                idxScratch[iCount + 3] = baseV + 1; idxScratch[iCount + 4] = baseV; idxScratch[iCount + 5] = baseV + 3;
              } else {
                idxScratch[iCount] = baseV; idxScratch[iCount + 1] = baseV + 2; idxScratch[iCount + 2] = baseV + 1;
                idxScratch[iCount + 3] = baseV; idxScratch[iCount + 4] = baseV + 3; idxScratch[iCount + 5] = baseV + 2;
              }
            }
            iCount += 6;

            i += w;
          }
        }
      }
    }
  }

  if (vCount === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(posScratch.slice(0, vCount * 3), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normScratch.slice(0, vCount * 3), 3, true));
  geo.setAttribute('color', new THREE.BufferAttribute(colScratch.slice(0, vCount * 3), 3, true));
  const indexArr = vCount <= 65535 ? new Uint16Array(idxScratch.subarray(0, iCount)) : idxScratch.slice(0, iCount);
  geo.setIndex(new THREE.BufferAttribute(indexArr, 1));
  geo.computeBoundingSphere();
  return geo;
}
