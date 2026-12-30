const SRGB_TO_LIN_255 = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LIN_255[i] = (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)) * 255;
}

const AO_LUT = new Float32Array([0.54, 0.72, 0.87, 1.0]);

const SHADE_BASE_POS_Y = 0;
const SHADE_BASE_NEG_Y = 4;
const SHADE_BASE_X = 8;
const SHADE_BASE_Z = 12;
const FACE_SHADES = [1.0, 0.72, 0.91, 0.85];
const SHADE_MUL_256 = new Uint16Array(16);
for (let f = 0; f < 4; f++) {
  for (let a = 0; a < 4; a++) {
    SHADE_MUL_256[f * 4 + a] = Math.round(FACE_SHADES[f] * AO_LUT[a] * 256);
  }
}

const QUAD_FLIP_OFFSET = 6;
const QUAD_NEG_DIR_OFFSET = 12;
const QUAD_WINDING = new Uint8Array([
  0, 1, 2, 0, 2, 3,
  1, 2, 3, 1, 3, 0,
  0, 2, 1, 0, 3, 2,
  1, 3, 2, 1, 0, 3,
]);

const AO_FLIP_LUT = new Uint8Array(256);
for (let k = 0; k < 256; k++) {
  const a0 = (k >>> 6) & 3;
  const a1 = (k >>> 4) & 3;
  const a2 = (k >>> 2) & 3;
  const a3 = k & 3;
  AO_FLIP_LUT[k] = AO_LUT[a0] + AO_LUT[a2] < AO_LUT[a1] + AO_LUT[a3] ? QUAD_FLIP_OFFSET : 0;
}

export interface GreedyMeshRawData {
  positions: Float32Array;
  normals: Int8Array;
  colors: Uint8Array;
  indices: Uint16Array | Uint32Array;
  vertexCount: number;
  indexCount: number;
}

export interface GreedyBucketSlice {
  vertexStart: number;
  vertexCount: number;
  indexStart: number;
  indexCount: number;
}

export interface GreedyBucketRawData {
  positions: Float32Array;
  normals: Int8Array;
  colors: Uint8Array;
  indices: Uint32Array;
  vertexCount: number;
  indexCount: number;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
}

export interface DecodedVoxelGrid {
  data: Uint8Array;
  chunkSolidCount: Uint32Array;
  totalSolid: number;
}

const paletteCache = new WeakMap<[r: number, g: number, b: number, kind: number][], Float32Array>();
const shadedPaletteCache = new WeakMap<Float32Array, Uint8Array>();

function getShadedPaletteLUT(paletteLinear: Float32Array): Uint8Array {
  let lut = shadedPaletteCache.get(paletteLinear);
  if (lut) return lut;
  lut = new Uint8Array(256 * 16 * 3);
  for (let pid = 0; pid < 256; pid++) {
    const pr = paletteLinear[pid * 3];
    const pg = paletteLinear[pid * 3 + 1];
    const pb = paletteLinear[pid * 3 + 2];
    const pidBase = pid * 48;
    for (let s = 0; s < 16; s++) {
      const m = SHADE_MUL_256[s];
      let r = (pr * m + 128) >> 8; if (r > 255) r = 255;
      let g = (pg * m + 128) >> 8; if (g > 255) g = 255;
      let b = (pb * m + 128) >> 8; if (b > 255) b = 255;
      const o = pidBase + s * 3;
      lut[o] = r;
      lut[o + 1] = g;
      lut[o + 2] = b;
    }
  }
  shadedPaletteCache.set(paletteLinear, lut);
  return lut;
}

export function packPaletteLinearRGB(palette: [r: number, g: number, b: number, kind: number][]): Float32Array {
  const cached = paletteCache.get(palette);
  if (cached) return cached;
  const flat = new Float32Array(256 * 3);
  const defR = SRGB_TO_LIN_255[190];
  const defG = SRGB_TO_LIN_255[185];
  const defB = SRGB_TO_LIN_255[178];
  for (let i = 0; i < 256; i++) {
    const p = palette[i];
    if (p) {
      flat[i * 3] = SRGB_TO_LIN_255[p[0] & 255];
      flat[i * 3 + 1] = SRGB_TO_LIN_255[p[1] & 255];
      flat[i * 3 + 2] = SRGB_TO_LIN_255[p[2] & 255];
    } else {
      flat[i * 3] = defR;
      flat[i * 3 + 1] = defG;
      flat[i * 3 + 2] = defB;
    }
  }
  paletteCache.set(palette, flat);
  return flat;
}

export function decodeRLEWithChunkCounts(
  buf: Uint8Array,
  byteOffset: number,
  byteLength: number,
  sx: number,
  sy: number,
  sz: number,
  chunkSize: number
): DecodedVoxelGrid {
  const outLen = sx * sy * sz;
  const data = new Uint8Array(outLen);
  const cX = Math.ceil(sx / chunkSize);
  const cY = Math.ceil(sy / chunkSize);
  const cZ = Math.ceil(sz / chunkSize);
  const chunkSolidCount = new Uint32Array(cX * cY * cZ);

  if (outLen === 0 || byteLength < 3) {
    return { data, chunkSolidCount, totalSolid: 0 };
  }

  const strideX = sy * sz;
  const byteEnd = byteOffset + byteLength;
  let off = byteOffset;
  let pos = 0;
  let totalSolid = 0;

  while (off + 3 <= byteEnd && pos < outLen) {
    const run = buf[off] | (buf[off + 1] << 8);
    const val = buf[off + 2];
    off += 3;

    if (val !== 0 && run > 0) {
      const end = pos + run < outLen ? pos + run : outLen;
      data.fill(val, pos, end);
      totalSolid += end - pos;

      let p = pos;
      let x = (p / strideX) | 0;
      const rem = p - x * strideX;
      let y = (rem / sz) | 0;
      let z = rem - y * sz;
      let cx = (x / chunkSize) | 0;
      let cy = (y / chunkSize) | 0;
      let cz = (z / chunkSize) | 0;
      let zChunkEnd = (cz + 1) * chunkSize;
      if (zChunkEnd > sz) zChunkEnd = sz;
      let cxCyBase = (cx * cY + cy) * cZ;

      while (p < end) {
        const availRun = end - p;
        const availZ = zChunkEnd - z;
        const step = availRun < availZ ? availRun : availZ;
        chunkSolidCount[cxCyBase + cz] += step;
        p += step;
        z += step;
        if (z === zChunkEnd) {
          cz++;
          if (z === sz) {
            z = 0;
            cz = 0;
            y++;
            if (y === sy) {
              y = 0;
              x++;
              cx = (x / chunkSize) | 0;
            }
            cy = (y / chunkSize) | 0;
            cxCyBase = (cx * cY + cy) * cZ;
          }
          zChunkEnd = (cz + 1) * chunkSize;
          if (zChunkEnd > sz) zChunkEnd = sz;
        }
      }
    }
    pos += run;
  }

  return { data, chunkSolidCount, totalSolid };
}

let maskPosBuf = new Int32Array(8192);
let maskNegBuf = new Int32Array(8192);
const SUB_PAD = new Uint8Array(34 * 34 * 34);
const SUB_OCC = new Int32Array(34 * 34);
const SUB_ROW_POS = new Int32Array(32);
const SUB_ROW_NEG = new Int32Array(32);
const SUB_Z_POS_ROWS = new Int32Array(32 * 32);
const SUB_Z_NEG_ROWS = new Int32Array(32 * 32);
const SUB_Z_POS_RMASK = new Int32Array(32);
const SUB_Z_NEG_RMASK = new Int32Array(32);
let posScratch = new Float32Array(65536 * 3);
let normScratch = new Int8Array(65536 * 3);
let colScratch = new Uint8Array(65536 * 3);
let idxScratch = new Uint32Array(65536 * 6);
let scratchVCount = 0;
let scratchICount = 0;

function ensureMaskCapacity(size: number): void {
  if (maskPosBuf.length < size) {
    const next = Math.max(size, maskPosBuf.length * 2);
    maskPosBuf = new Int32Array(next);
    maskNegBuf = new Int32Array(next);
  }
}

function growVertexCapacity(neededVerts: number): void {
  const curVerts = posScratch.length / 3;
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

function growIndexCapacity(neededIndices: number): void {
  const nextIdx = new Uint32Array(Math.max(neededIndices, idxScratch.length * 2));
  nextIdx.set(idxScratch);
  idxScratch = nextIdx;
}

function computeAOKeyBoundary(
  data: Uint8Array,
  nIdx: number,
  u: number,
  v: number,
  sU1: number,
  sV1: number,
  strideU: number,
  strideV: number,
  pid: number
): number {
  const hasUM = u > 0;
  const hasUP = u < sU1;
  const hasVM = v > 0;
  const hasVP = v < sV1;

  const sUM = hasUM && data[nIdx - strideU] !== 0 ? 1 : 0;
  const sUP = hasUP && data[nIdx + strideU] !== 0 ? 1 : 0;
  const sVM = hasVM && data[nIdx - strideV] !== 0 ? 1 : 0;
  const sVP = hasVP && data[nIdx + strideV] !== 0 ? 1 : 0;

  const c00 = hasUM && hasVM && data[nIdx - strideU - strideV] !== 0 ? 1 : 0;
  const c10 = hasUP && hasVM && data[nIdx + strideU - strideV] !== 0 ? 1 : 0;
  const c11 = hasUP && hasVP && data[nIdx + strideU + strideV] !== 0 ? 1 : 0;
  const c01 = hasUM && hasVP && data[nIdx - strideU + strideV] !== 0 ? 1 : 0;

  const ao0 = sUM & sVM ? 0 : 3 - (sUM + sVM + c00);
  const ao1 = sUP & sVM ? 0 : 3 - (sUP + sVM + c10);
  const ao2 = sUP & sVP ? 0 : 3 - (sUP + sVP + c11);
  const ao3 = sUM & sVP ? 0 : 3 - (sUM + sVP + c01);
  return (pid << 8) | (ao0 << 6) | (ao1 << 4) | (ao2 << 2) | ao3;
}

function computeAOKeyInterior(
  data: Uint8Array,
  nIdx: number,
  strideU: number,
  strideV: number,
  pid: number
): number {
  const mU = nIdx - strideU;
  const pU = nIdx + strideU;
  const vUM = data[mU];
  const vUP = data[pU];
  const vVM = data[nIdx - strideV];
  const vVP = data[nIdx + strideV];
  const v00 = data[mU - strideV];
  const v10 = data[pU - strideV];
  const v11 = data[pU + strideV];
  const v01 = data[mU + strideV];
  if ((vUM | vUP | vVM | vVP | v00 | v10 | v11 | v01) === 0) {
    return (pid << 8) | 0xff;
  }
  const sUM = vUM !== 0 ? 1 : 0;
  const sUP = vUP !== 0 ? 1 : 0;
  const sVM = vVM !== 0 ? 1 : 0;
  const sVP = vVP !== 0 ? 1 : 0;
  const c00 = v00 !== 0 ? 1 : 0;
  const c10 = v10 !== 0 ? 1 : 0;
  const c11 = v11 !== 0 ? 1 : 0;
  const c01 = v01 !== 0 ? 1 : 0;
  const ao0 = sUM & sVM ? 0 : 3 - (sUM + sVM + c00);
  const ao1 = sUP & sVM ? 0 : 3 - (sUP + sVM + c10);
  const ao2 = sUP & sVP ? 0 : 3 - (sUP + sVP + c11);
  const ao3 = sUM & sVP ? 0 : 3 - (sUM + sVP + c01);
  return (pid << 8) | (ao0 << 6) | (ao1 << 4) | (ao2 << 2) | ao3;
}

function emitGreedyMask(
  mask: Int32Array,
  uStart: number,
  uLen: number,
  vStart: number,
  vLen: number,
  d: number,
  dir: number,
  slice: number,
  shadeBase: number,
  voxelSize: number,
  shadedLUT: Uint8Array,
  dOff: number,
  uOff: number,
  vOff: number
): void {
  const cD = d;
  const cU = d === 2 ? 0 : d + 1;
  const cV = d === 0 ? 2 : d - 1;
  const dCoord = (slice + (dir > 0 ? 1 : 0)) * voxelSize + dOff;
  const nx8 = d === 0 ? dir * 127 : 0;
  const ny8 = d === 1 ? dir * 127 : 0;
  const nz8 = d === 2 ? dir * 127 : 0;
  const dirBase = dir < 0 ? QUAD_NEG_DIR_OFFSET : 0;
  const shadeOff = shadeBase * 3;

  let vCount = scratchVCount;
  let iCount = scratchICount;

  for (let j = 0; j < vLen; j++) {
    const rowBase = j * uLen;
    for (let i = 0; i < uLen; ) {
      const key = mask[rowBase + i];
      if (key === 0) {
        i++;
        continue;
      }

      let w = 1;
      while (i + w < uLen && mask[rowBase + i + w] === key) {
        w++;
      }

      let h = 1;
      outer: while (j + h < vLen) {
        const rOff = (j + h) * uLen + i;
        for (let k = 0; k < w; k++) {
          if (mask[rOff + k] !== key) break outer;
        }
        h++;
      }

      for (let dj = 0; dj < h; dj++) {
        const rOff = (j + dj) * uLen + i;
        for (let di = 0; di < w; di++) {
          mask[rOff + di] = 0;
        }
      }

      const u0 = (uStart + i) * voxelSize + uOff;
      const u1 = (uStart + i + w) * voxelSize + uOff;
      const v0 = (vStart + j) * voxelSize + vOff;
      const v1 = (vStart + j + h) * voxelSize + vOff;

      if ((vCount + 4) * 3 > posScratch.length) {
        growVertexCapacity(vCount + 4);
      }
      if (iCount + 6 > idxScratch.length) {
        growIndexCapacity(iCount + 6);
      }

      const baseV = vCount;
      const pOff = baseV * 3;
      const pD = pOff + cD;
      const pU = pOff + cU;
      const pV = pOff + cV;

      posScratch[pD] = dCoord; posScratch[pU] = u0; posScratch[pV] = v0;
      posScratch[pD + 3] = dCoord; posScratch[pU + 3] = u1; posScratch[pV + 3] = v0;
      posScratch[pD + 6] = dCoord; posScratch[pU + 6] = u1; posScratch[pV + 6] = v1;
      posScratch[pD + 9] = dCoord; posScratch[pU + 9] = u0; posScratch[pV + 9] = v1;

      normScratch[pOff] = nx8; normScratch[pOff + 1] = ny8; normScratch[pOff + 2] = nz8;
      normScratch[pOff + 3] = nx8; normScratch[pOff + 4] = ny8; normScratch[pOff + 5] = nz8;
      normScratch[pOff + 6] = nx8; normScratch[pOff + 7] = ny8; normScratch[pOff + 8] = nz8;
      normScratch[pOff + 9] = nx8; normScratch[pOff + 10] = ny8; normScratch[pOff + 11] = nz8;

      const cBase = (key >>> 8) * 48 + shadeOff;
      const aoByte = key & 0xff;
      if (aoByte === 0xff) {
        const o = cBase + 9;
        const r = shadedLUT[o];
        const g = shadedLUT[o + 1];
        const b = shadedLUT[o + 2];
        colScratch[pOff] = r; colScratch[pOff + 1] = g; colScratch[pOff + 2] = b;
        colScratch[pOff + 3] = r; colScratch[pOff + 4] = g; colScratch[pOff + 5] = b;
        colScratch[pOff + 6] = r; colScratch[pOff + 7] = g; colScratch[pOff + 8] = b;
        colScratch[pOff + 9] = r; colScratch[pOff + 10] = g; colScratch[pOff + 11] = b;
      } else {
        const o0 = cBase + ((aoByte >>> 6) & 3) * 3;
        const o1 = cBase + ((aoByte >>> 4) & 3) * 3;
        const o2 = cBase + ((aoByte >>> 2) & 3) * 3;
        const o3 = cBase + (aoByte & 3) * 3;
        colScratch[pOff] = shadedLUT[o0]; colScratch[pOff + 1] = shadedLUT[o0 + 1]; colScratch[pOff + 2] = shadedLUT[o0 + 2];
        colScratch[pOff + 3] = shadedLUT[o1]; colScratch[pOff + 4] = shadedLUT[o1 + 1]; colScratch[pOff + 5] = shadedLUT[o1 + 2];
        colScratch[pOff + 6] = shadedLUT[o2]; colScratch[pOff + 7] = shadedLUT[o2 + 1]; colScratch[pOff + 8] = shadedLUT[o2 + 2];
        colScratch[pOff + 9] = shadedLUT[o3]; colScratch[pOff + 10] = shadedLUT[o3 + 1]; colScratch[pOff + 11] = shadedLUT[o3 + 2];
      }
      vCount += 4;

      const qOff = dirBase + AO_FLIP_LUT[aoByte];
      idxScratch[iCount] = baseV + QUAD_WINDING[qOff];
      idxScratch[iCount + 1] = baseV + QUAD_WINDING[qOff + 1];
      idxScratch[iCount + 2] = baseV + QUAD_WINDING[qOff + 2];
      idxScratch[iCount + 3] = baseV + QUAD_WINDING[qOff + 3];
      idxScratch[iCount + 4] = baseV + QUAD_WINDING[qOff + 4];
      idxScratch[iCount + 5] = baseV + QUAD_WINDING[qOff + 5];
      iCount += 6;
      i += w;
    }
  }

  scratchVCount = vCount;
  scratchICount = iCount;
}

function emitGreedyMaskBitRows(
  mask: Int32Array,
  rowBits: Int32Array,
  rowOffset: number,
  rowMask: number,
  uStart: number,
  uLen: number,
  vStart: number,
  vLen: number,
  d: number,
  dir: number,
  slice: number,
  shadeBase: number,
  voxelSize: number,
  shadedLUT: Uint8Array,
  dOff: number,
  uOff: number,
  vOff: number
): void {
  const cD = d;
  const cU = d === 2 ? 0 : d + 1;
  const cV = d === 0 ? 2 : d - 1;
  const dCoord = (slice + (dir > 0 ? 1 : 0)) * voxelSize + dOff;
  const nx8 = d === 0 ? dir * 127 : 0;
  const ny8 = d === 1 ? dir * 127 : 0;
  const nz8 = d === 2 ? dir * 127 : 0;
  const dirBase = dir < 0 ? QUAD_NEG_DIR_OFFSET : 0;
  const shadeOff = shadeBase * 3;

  let vCount = scratchVCount;
  let iCount = scratchICount;
  let activeRows = rowMask;

  while (activeRows !== 0) {
    const rLow = activeRows & -activeRows;
    const j = 31 - Math.clz32(rLow);
    activeRows ^= rLow;

    let rb = rowBits[rowOffset + j];
    if (rb === 0) continue;
    const rowBase = j * uLen;

    while (rb !== 0) {
      const iLow = rb & -rb;
      const i = 31 - Math.clz32(iLow);
      const key = mask[rowBase + i];

      const invRun = ~(rb >>> i);
      const maxW = invRun === 0 ? uLen - i : Math.min(uLen - i, 31 - Math.clz32(invRun & -invRun));
      let w = 1;
      while (w < maxW && mask[rowBase + i + w] === key) {
        w++;
      }

      const spanMask = w === 32 ? -1 : ((1 << w) - 1) << i;
      let h = 1;
      outer: while (j + h < vLen) {
        if ((rowBits[rowOffset + j + h] & spanMask) !== spanMask) break;
        const rOff = (j + h) * uLen + i;
        for (let k = 0; k < w; k++) {
          if (mask[rOff + k] !== key) break outer;
        }
        h++;
      }

      const clearMask = ~spanMask;
      rb &= clearMask;
      for (let dj = 0; dj < h; dj++) {
        rowBits[rowOffset + j + dj] &= clearMask;
      }

      const u0 = (uStart + i) * voxelSize + uOff;
      const u1 = (uStart + i + w) * voxelSize + uOff;
      const v0 = (vStart + j) * voxelSize + vOff;
      const v1 = (vStart + j + h) * voxelSize + vOff;

      if ((vCount + 4) * 3 > posScratch.length) {
        growVertexCapacity(vCount + 4);
      }
      if (iCount + 6 > idxScratch.length) {
        growIndexCapacity(iCount + 6);
      }

      const baseV = vCount;
      const pOff = baseV * 3;
      const pD = pOff + cD;
      const pU = pOff + cU;
      const pV = pOff + cV;

      posScratch[pD] = dCoord; posScratch[pU] = u0; posScratch[pV] = v0;
      posScratch[pD + 3] = dCoord; posScratch[pU + 3] = u1; posScratch[pV + 3] = v0;
      posScratch[pD + 6] = dCoord; posScratch[pU + 6] = u1; posScratch[pV + 6] = v1;
      posScratch[pD + 9] = dCoord; posScratch[pU + 9] = u0; posScratch[pV + 9] = v1;

      normScratch[pOff] = nx8; normScratch[pOff + 1] = ny8; normScratch[pOff + 2] = nz8;
      normScratch[pOff + 3] = nx8; normScratch[pOff + 4] = ny8; normScratch[pOff + 5] = nz8;
      normScratch[pOff + 6] = nx8; normScratch[pOff + 7] = ny8; normScratch[pOff + 8] = nz8;
      normScratch[pOff + 9] = nx8; normScratch[pOff + 10] = ny8; normScratch[pOff + 11] = nz8;

      const cBase = (key >>> 8) * 48 + shadeOff;
      const aoByte = key & 0xff;
      if (aoByte === 0xff) {
        const o = cBase + 9;
        const r = shadedLUT[o];
        const g = shadedLUT[o + 1];
        const b = shadedLUT[o + 2];
        colScratch[pOff] = r; colScratch[pOff + 1] = g; colScratch[pOff + 2] = b;
        colScratch[pOff + 3] = r; colScratch[pOff + 4] = g; colScratch[pOff + 5] = b;
        colScratch[pOff + 6] = r; colScratch[pOff + 7] = g; colScratch[pOff + 8] = b;
        colScratch[pOff + 9] = r; colScratch[pOff + 10] = g; colScratch[pOff + 11] = b;
      } else {
        const o0 = cBase + ((aoByte >>> 6) & 3) * 3;
        const o1 = cBase + ((aoByte >>> 4) & 3) * 3;
        const o2 = cBase + ((aoByte >>> 2) & 3) * 3;
        const o3 = cBase + (aoByte & 3) * 3;
        colScratch[pOff] = shadedLUT[o0]; colScratch[pOff + 1] = shadedLUT[o0 + 1]; colScratch[pOff + 2] = shadedLUT[o0 + 2];
        colScratch[pOff + 3] = shadedLUT[o1]; colScratch[pOff + 4] = shadedLUT[o1 + 1]; colScratch[pOff + 5] = shadedLUT[o1 + 2];
        colScratch[pOff + 6] = shadedLUT[o2]; colScratch[pOff + 7] = shadedLUT[o2 + 1]; colScratch[pOff + 8] = shadedLUT[o2 + 2];
        colScratch[pOff + 9] = shadedLUT[o3]; colScratch[pOff + 10] = shadedLUT[o3 + 1]; colScratch[pOff + 11] = shadedLUT[o3 + 2];
      }
      vCount += 4;

      const qOff = dirBase + AO_FLIP_LUT[aoByte];
      idxScratch[iCount] = baseV + QUAD_WINDING[qOff];
      idxScratch[iCount + 1] = baseV + QUAD_WINDING[qOff + 1];
      idxScratch[iCount + 2] = baseV + QUAD_WINDING[qOff + 2];
      idxScratch[iCount + 3] = baseV + QUAD_WINDING[qOff + 3];
      idxScratch[iCount + 4] = baseV + QUAD_WINDING[qOff + 4];
      idxScratch[iCount + 5] = baseV + QUAD_WINDING[qOff + 5];
      iCount += 6;
    }
  }

  scratchVCount = vCount;
  scratchICount = iCount;
}

function meshAxis(
  data: Uint8Array,
  d: number,
  d0: number,
  d1: number,
  sD1: number,
  strideD: number,
  u0: number,
  u1: number,
  sU1: number,
  strideU: number,
  v0: number,
  v1: number,
  sV1: number,
  strideV: number,
  shadePos: number,
  shadeNeg: number,
  shadedLUT: Uint8Array,
  voxelSize: number,
  dOff: number,
  uOff: number,
  vOff: number
): void {
  const uLen = u1 - u0;
  const vLen = v1 - v0;
  const maskSize = uLen * vLen;
  ensureMaskCapacity(maskSize);
  const maskPos = maskPosBuf;
  const maskNeg = maskNegBuf;
  maskPos.fill(0, 0, maskSize);
  maskNeg.fill(0, 0, maskSize);

  const uInner = strideU < strideV;

  for (let slice = d0; slice < d1; slice++) {
    let hasPos = false;
    let hasNeg = false;
    const dBase = slice * strideD;
    const hasNextD = slice < sD1;
    const hasPrevD = slice > 0;

    if (uInner) {
      let mIdx = 0;
      for (let v = v0; v < v1; v++) {
        let idx = dBase + v * strideV + u0 * strideU;
        const vInterior = v > 0 && v < sV1;
        for (let u = u0; u < u1; u++, mIdx++, idx += strideU) {
          const pid = data[idx];
          if (pid === 0) continue;

          const interiorUV = vInterior && u > 0 && u < sU1;

          if (!hasNextD) {
            maskPos[mIdx] = (pid << 8) | 0xff;
            hasPos = true;
          } else {
            const nIdx = idx + strideD;
            if (data[nIdx] === 0) {
              maskPos[mIdx] = interiorUV
                ? computeAOKeyInterior(data, nIdx, strideU, strideV, pid)
                : computeAOKeyBoundary(data, nIdx, u, v, sU1, sV1, strideU, strideV, pid);
              hasPos = true;
            }
          }

          if (!hasPrevD) {
            maskNeg[mIdx] = (pid << 8) | 0xff;
            hasNeg = true;
          } else {
            const nIdx = idx - strideD;
            if (data[nIdx] === 0) {
              maskNeg[mIdx] = interiorUV
                ? computeAOKeyInterior(data, nIdx, strideU, strideV, pid)
                : computeAOKeyBoundary(data, nIdx, u, v, sU1, sV1, strideU, strideV, pid);
              hasNeg = true;
            }
          }
        }
      }
    } else {
      for (let u = u0; u < u1; u++) {
        let idx = dBase + u * strideU + v0 * strideV;
        const uInterior = u > 0 && u < sU1;
        let mIdx = u - u0;
        for (let v = v0; v < v1; v++, mIdx += uLen, idx += strideV) {
          const pid = data[idx];
          if (pid === 0) continue;

          const interiorUV = uInterior && v > 0 && v < sV1;

          if (!hasNextD) {
            maskPos[mIdx] = (pid << 8) | 0xff;
            hasPos = true;
          } else {
            const nIdx = idx + strideD;
            if (data[nIdx] === 0) {
              maskPos[mIdx] = interiorUV
                ? computeAOKeyInterior(data, nIdx, strideU, strideV, pid)
                : computeAOKeyBoundary(data, nIdx, u, v, sU1, sV1, strideU, strideV, pid);
              hasPos = true;
            }
          }

          if (!hasPrevD) {
            maskNeg[mIdx] = (pid << 8) | 0xff;
            hasNeg = true;
          } else {
            const nIdx = idx - strideD;
            if (data[nIdx] === 0) {
              maskNeg[mIdx] = interiorUV
                ? computeAOKeyInterior(data, nIdx, strideU, strideV, pid)
                : computeAOKeyBoundary(data, nIdx, u, v, sU1, sV1, strideU, strideV, pid);
              hasNeg = true;
            }
          }
        }
      }
    }

    if (hasPos) emitGreedyMask(maskPos, u0, uLen, v0, vLen, d, 1, slice, shadePos, voxelSize, shadedLUT, dOff, uOff, vOff);
    if (hasNeg) emitGreedyMask(maskNeg, u0, uLen, v0, vLen, d, -1, slice, shadeNeg, voxelSize, shadedLUT, dOff, uOff, vOff);
  }
}

function fillAxisXColumnMask(
  mask: Int32Array,
  rowBits: Int32Array,
  faceBits: number,
  rowBase: number,
  nRowBase: number,
  nOccBase: number,
  py: number,
  dy: number,
  dz: number,
  padStrideY: number,
  zTopBit: number,
  uRel: number,
  uBit: number
): void {
  const occN = SUB_OCC[nOccBase + py];
  const occUM = SUB_OCC[nOccBase + py - 1];
  const occUP = SUB_OCC[nOccBase + py + 1];
  const occVM = (occN << 1) | (SUB_PAD[nRowBase] !== 0 ? 1 : 0);
  const occVP = (occN >>> 1) | (SUB_PAD[nRowBase + dz + 1] !== 0 ? zTopBit : 0);
  const occC00 = (occUM << 1) | (SUB_PAD[nRowBase - padStrideY] !== 0 ? 1 : 0);
  const occC10 = (occUP << 1) | (SUB_PAD[nRowBase + padStrideY] !== 0 ? 1 : 0);
  const occC11 = (occUP >>> 1) | (SUB_PAD[nRowBase + padStrideY + dz + 1] !== 0 ? zTopBit : 0);
  const occC01 = (occUM >>> 1) | (SUB_PAD[nRowBase - padStrideY + dz + 1] !== 0 ? zTopBit : 0);
  const anyAO = occUM | occUP | occVM | occVP | occC00 | occC10 | occC11 | occC01;

  let bright = faceBits & ~anyAO;
  while (bright !== 0) {
    const low = bright & -bright;
    const zRel = 31 - Math.clz32(low);
    bright ^= low;
    rowBits[zRel] |= uBit;
    mask[zRel * dy + uRel] = (SUB_PAD[rowBase + zRel + 1] << 8) | 0xff;
  }

  let shaded = faceBits & anyAO;
  while (shaded !== 0) {
    const low = shaded & -shaded;
    const zRel = 31 - Math.clz32(low);
    shaded ^= low;
    rowBits[zRel] |= uBit;
    const sUM = (occUM >>> zRel) & 1;
    const sUP = (occUP >>> zRel) & 1;
    const sVM = (occVM >>> zRel) & 1;
    const sVP = (occVP >>> zRel) & 1;
    const c00 = (occC00 >>> zRel) & 1;
    const c10 = (occC10 >>> zRel) & 1;
    const c11 = (occC11 >>> zRel) & 1;
    const c01 = (occC01 >>> zRel) & 1;
    const ao0 = sUM & sVM ? 0 : 3 - (sUM + sVM + c00);
    const ao1 = sUP & sVM ? 0 : 3 - (sUP + sVM + c10);
    const ao2 = sUP & sVP ? 0 : 3 - (sUP + sVP + c11);
    const ao3 = sUM & sVP ? 0 : 3 - (sUM + sVP + c01);
    mask[zRel * dy + uRel] =
      (SUB_PAD[rowBase + zRel + 1] << 8) | (ao0 << 6) | (ao1 << 4) | (ao2 << 2) | ao3;
  }
}

function fillAxisYColumnMask(
  mask: Int32Array,
  faceBits: number,
  rowBase: number,
  nRowBase: number,
  nOccIdx: number,
  padY: number,
  dz: number,
  padStrideX: number,
  zTopBit: number,
  mRow: number
): void {
  const occN = SUB_OCC[nOccIdx];
  const occVM = SUB_OCC[nOccIdx - padY];
  const occVP = SUB_OCC[nOccIdx + padY];
  const occUM = (occN << 1) | (SUB_PAD[nRowBase] !== 0 ? 1 : 0);
  const occUP = (occN >>> 1) | (SUB_PAD[nRowBase + dz + 1] !== 0 ? zTopBit : 0);
  const occC00 = (occVM << 1) | (SUB_PAD[nRowBase - padStrideX] !== 0 ? 1 : 0);
  const occC10 = (occVM >>> 1) | (SUB_PAD[nRowBase - padStrideX + dz + 1] !== 0 ? zTopBit : 0);
  const occC11 = (occVP >>> 1) | (SUB_PAD[nRowBase + padStrideX + dz + 1] !== 0 ? zTopBit : 0);
  const occC01 = (occVP << 1) | (SUB_PAD[nRowBase + padStrideX] !== 0 ? 1 : 0);
  const anyAO = occUM | occUP | occVM | occVP | occC00 | occC10 | occC11 | occC01;

  let bright = faceBits & ~anyAO;
  while (bright !== 0) {
    const low = bright & -bright;
    const zRel = 31 - Math.clz32(low);
    bright ^= low;
    mask[mRow + zRel] = (SUB_PAD[rowBase + zRel + 1] << 8) | 0xff;
  }

  let shaded = faceBits & anyAO;
  while (shaded !== 0) {
    const low = shaded & -shaded;
    const zRel = 31 - Math.clz32(low);
    shaded ^= low;
    const sUM = (occUM >>> zRel) & 1;
    const sUP = (occUP >>> zRel) & 1;
    const sVM = (occVM >>> zRel) & 1;
    const sVP = (occVP >>> zRel) & 1;
    const c00 = (occC00 >>> zRel) & 1;
    const c10 = (occC10 >>> zRel) & 1;
    const c11 = (occC11 >>> zRel) & 1;
    const c01 = (occC01 >>> zRel) & 1;
    const ao0 = sUM & sVM ? 0 : 3 - (sUM + sVM + c00);
    const ao1 = sUP & sVM ? 0 : 3 - (sUP + sVM + c10);
    const ao2 = sUP & sVP ? 0 : 3 - (sUP + sVP + c11);
    const ao3 = sUM & sVP ? 0 : 3 - (sUM + sVP + c01);
    mask[mRow + zRel] =
      (SUB_PAD[rowBase + zRel + 1] << 8) | (ao0 << 6) | (ao1 << 4) | (ao2 << 2) | ao3;
  }
}

function meshPaddedAxisX(
  x0: number,
  y0: number,
  z0: number,
  dx: number,
  dy: number,
  dz: number,
  padY: number,
  padStrideY: number,
  padStrideX: number,
  shadedLUT: Uint8Array,
  voxelSize: number,
  offsetX: number,
  offsetY: number,
  offsetZ: number
): void {
  const maskPos = maskPosBuf;
  const maskNeg = maskNegBuf;
  const zTopBit = 1 << (dz - 1);

  for (let sxRel = 0; sxRel < dx; sxRel++) {
    const px = sxRel + 1;
    const occBase = px * padY;
    const occPos = occBase + padY;
    const occNeg = occBase - padY;
    const dBase = px * padStrideX;
    let posRowMask = 0;
    let negRowMask = 0;

    for (let py = 1; py <= dy; py++) {
      const cur = SUB_OCC[occBase + py];
      if (cur === 0) continue;
      const uRel = py - 1;
      const uBit = 1 << uRel;
      const rowBase = dBase + py * padStrideY;

      const posBits = cur & ~SUB_OCC[occPos + py];
      if (posBits !== 0) {
        posRowMask |= posBits;
        fillAxisXColumnMask(
          maskPos, SUB_ROW_POS, posBits, rowBase, rowBase + padStrideX,
          occPos, py, dy, dz, padStrideY, zTopBit, uRel, uBit
        );
      }

      const negBits = cur & ~SUB_OCC[occNeg + py];
      if (negBits !== 0) {
        negRowMask |= negBits;
        fillAxisXColumnMask(
          maskNeg, SUB_ROW_NEG, negBits, rowBase, rowBase - padStrideX,
          occNeg, py, dy, dz, padStrideY, zTopBit, uRel, uBit
        );
      }
    }

    const slice = x0 + sxRel;
    if (posRowMask !== 0) {
      emitGreedyMaskBitRows(maskPos, SUB_ROW_POS, 0, posRowMask, y0, dy, z0, dz, 0, 1, slice, SHADE_BASE_X, voxelSize, shadedLUT, offsetX, offsetY, offsetZ);
    }
    if (negRowMask !== 0) {
      emitGreedyMaskBitRows(maskNeg, SUB_ROW_NEG, 0, negRowMask, y0, dy, z0, dz, 0, -1, slice, SHADE_BASE_X, voxelSize, shadedLUT, offsetX, offsetY, offsetZ);
    }
  }
}

function meshPaddedAxisY(
  x0: number,
  y0: number,
  z0: number,
  dx: number,
  dy: number,
  dz: number,
  padY: number,
  padStrideY: number,
  padStrideX: number,
  shadedLUT: Uint8Array,
  voxelSize: number,
  offsetX: number,
  offsetY: number,
  offsetZ: number
): void {
  const maskPos = maskPosBuf;
  const maskNeg = maskNegBuf;
  const zTopBit = 1 << (dz - 1);

  for (let syRel = 0; syRel < dy; syRel++) {
    const py = syRel + 1;
    const pyOff = py * padStrideY;
    let posRowMask = 0;
    let negRowMask = 0;

    for (let px = 1; px <= dx; px++) {
      const occIdx = px * padY + py;
      const cur = SUB_OCC[occIdx];
      if (cur === 0) continue;
      const vRel = px - 1;
      const mRow = vRel * dz;
      const rowBase = px * padStrideX + pyOff;

      const posBits = cur & ~SUB_OCC[occIdx + 1];
      if (posBits !== 0) {
        posRowMask |= 1 << vRel;
        SUB_ROW_POS[vRel] = posBits;
        fillAxisYColumnMask(
          maskPos, posBits, rowBase, rowBase + padStrideY,
          occIdx + 1, padY, dz, padStrideX, zTopBit, mRow
        );
      }

      const negBits = cur & ~SUB_OCC[occIdx - 1];
      if (negBits !== 0) {
        negRowMask |= 1 << vRel;
        SUB_ROW_NEG[vRel] = negBits;
        fillAxisYColumnMask(
          maskNeg, negBits, rowBase, rowBase - padStrideY,
          occIdx - 1, padY, dz, padStrideX, zTopBit, mRow
        );
      }
    }

    const slice = y0 + syRel;
    if (posRowMask !== 0) {
      emitGreedyMaskBitRows(maskPos, SUB_ROW_POS, 0, posRowMask, z0, dz, x0, dx, 1, 1, slice, SHADE_BASE_POS_Y, voxelSize, shadedLUT, offsetY, offsetZ, offsetX);
    }
    if (negRowMask !== 0) {
      emitGreedyMaskBitRows(maskNeg, SUB_ROW_NEG, 0, negRowMask, z0, dz, x0, dx, 1, -1, slice, SHADE_BASE_NEG_Y, voxelSize, shadedLUT, offsetY, offsetZ, offsetX);
    }
  }
}

function meshPaddedAxisZ(
  x0: number,
  y0: number,
  z0: number,
  dx: number,
  dy: number,
  dz: number,
  padY: number,
  padStrideY: number,
  padStrideX: number,
  shadedLUT: Uint8Array,
  voxelSize: number,
  offsetX: number,
  offsetY: number,
  offsetZ: number
): void {
  const maskPos = maskPosBuf;
  const maskNeg = maskNegBuf;
  const zTopBit = 1 << (dz - 1);
  let zSlicePos = 0;
  let zSliceNeg = 0;

  for (let px = 1; px <= dx; px++) {
    const uBit = 1 << (px - 1);
    const occXBase = px * padY;
    const xBase = px * padStrideX;
    for (let py = 1; py <= dy; py++) {
      const cur = SUB_OCC[occXBase + py];
      if (cur === 0) continue;
      const vRel = py - 1;
      const vBit = 1 << vRel;
      const rowBase = xBase + py * padStrideY;

      const nextZ = (cur >>> 1) | (SUB_PAD[rowBase + dz + 1] !== 0 ? zTopBit : 0);
      let pBits = cur & ~nextZ;
      if (pBits !== 0) {
        zSlicePos |= pBits;
        while (pBits !== 0) {
          const low = pBits & -pBits;
          const s = 31 - Math.clz32(low);
          pBits ^= low;
          SUB_Z_POS_ROWS[(s << 5) | vRel] |= uBit;
          SUB_Z_POS_RMASK[s] |= vBit;
        }
      }

      const prevZ = (cur << 1) | (SUB_PAD[rowBase] !== 0 ? 1 : 0);
      let nBits = cur & ~prevZ;
      if (nBits !== 0) {
        zSliceNeg |= nBits;
        while (nBits !== 0) {
          const low = nBits & -nBits;
          const s = 31 - Math.clz32(low);
          nBits ^= low;
          SUB_Z_NEG_ROWS[(s << 5) | vRel] |= uBit;
          SUB_Z_NEG_RMASK[s] |= vBit;
        }
      }
    }
  }

  let zIter = zSlicePos | zSliceNeg;
  while (zIter !== 0) {
    const sLow = zIter & -zIter;
    const s = 31 - Math.clz32(sLow);
    zIter ^= sLow;
    const pz = s + 1;
    const sOff = s << 5;
    const slice = z0 + s;

    if ((zSlicePos & sLow) !== 0) {
      const rMask = SUB_Z_POS_RMASK[s];
      SUB_Z_POS_RMASK[s] = 0;
      let rIter = rMask;
      while (rIter !== 0) {
        const rLow = rIter & -rIter;
        const vRel = 31 - Math.clz32(rLow);
        rIter ^= rLow;
        let uBits = SUB_Z_POS_ROWS[sOff | vRel];
        const mRow = vRel * dx;
        const pyPz = (vRel + 1) * padStrideY + pz;
        while (uBits !== 0) {
          const uLow = uBits & -uBits;
          const uRel = 31 - Math.clz32(uLow);
          uBits ^= uLow;
          const idx = (uRel + 1) * padStrideX + pyPz;
          maskPos[mRow + uRel] = computeAOKeyInterior(SUB_PAD, idx + 1, padStrideX, padStrideY, SUB_PAD[idx]);
        }
      }
      emitGreedyMaskBitRows(maskPos, SUB_Z_POS_ROWS, sOff, rMask, x0, dx, y0, dy, 2, 1, slice, SHADE_BASE_Z, voxelSize, shadedLUT, offsetZ, offsetX, offsetY);
    }

    if ((zSliceNeg & sLow) !== 0) {
      const rMask = SUB_Z_NEG_RMASK[s];
      SUB_Z_NEG_RMASK[s] = 0;
      let rIter = rMask;
      while (rIter !== 0) {
        const rLow = rIter & -rIter;
        const vRel = 31 - Math.clz32(rLow);
        rIter ^= rLow;
        let uBits = SUB_Z_NEG_ROWS[sOff | vRel];
        const mRow = vRel * dx;
        const pyPz = (vRel + 1) * padStrideY + pz;
        while (uBits !== 0) {
          const uLow = uBits & -uBits;
          const uRel = 31 - Math.clz32(uLow);
          uBits ^= uLow;
          const idx = (uRel + 1) * padStrideX + pyPz;
          maskNeg[mRow + uRel] = computeAOKeyInterior(SUB_PAD, idx - 1, padStrideX, padStrideY, SUB_PAD[idx]);
        }
      }
      emitGreedyMaskBitRows(maskNeg, SUB_Z_NEG_ROWS, sOff, rMask, x0, dx, y0, dy, 2, -1, slice, SHADE_BASE_Z, voxelSize, shadedLUT, offsetZ, offsetX, offsetY);
    }
  }
}

function meshSubVolumePadded(
  data: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  shadedLUT: Uint8Array,
  voxelSize: number,
  offsetX: number,
  offsetY: number,
  offsetZ: number
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dz = z1 - z0;
  const padX = dx + 2;
  const padY = dy + 2;
  const padZ = dz + 2;
  const padStrideY = padZ;
  const padStrideX = padY * padZ;
  const padLen = padX * padStrideX;

  const srcX0 = x0 > 0 ? x0 - 1 : 0;
  const srcX1 = x1 < sx ? x1 + 1 : sx;
  const srcY0 = y0 > 0 ? y0 - 1 : 0;
  const srcY1 = y1 < sy ? y1 + 1 : sy;
  const hasZLo = z0 > 0;
  const hasZHi = z1 < sz;

  if (x0 === 0 || x1 === sx || y0 === 0 || y1 === sy || !hasZLo || !hasZHi) {
    SUB_PAD.fill(0, 0, padLen);
    SUB_OCC.fill(0, 0, padX * padY);
  }

  const strideY = sz;
  const strideX = sy * sz;
  const dstXOff = 1 - x0;
  const dstYOff = 1 - y0;
  let anyInteriorSolid = false;

  for (let gx = srcX0; gx < srcX1; gx++) {
    const srcXBase = gx * strideX;
    const px = gx + dstXOff;
    const dstXBase = px * padStrideX;
    const occXBase = px * padY;
    const interiorX = px >= 1 && px <= dx;
    for (let gy = srcY0; gy < srcY1; gy++) {
      const py = gy + dstYOff;
      const srcRow = srcXBase + gy * strideY + z0;
      const dstRow = dstXBase + py * padStrideY;
      if (hasZLo) SUB_PAD[dstRow] = data[srcRow - 1];
      let bits = 0;
      for (let k = 0; k < dz; k++) {
        const val = data[srcRow + k];
        SUB_PAD[dstRow + 1 + k] = val;
        if (val !== 0) bits |= 1 << k;
      }
      if (hasZHi) SUB_PAD[dstRow + 1 + dz] = data[srcRow + dz];
      SUB_OCC[occXBase + py] = bits;
      if (bits !== 0 && interiorX && py >= 1 && py <= dy) {
        anyInteriorSolid = true;
      }
    }
  }

  if (!anyInteriorSolid) return;

  ensureMaskCapacity(Math.max(dy * dz, dz * dx, dx * dy));

  meshPaddedAxisX(x0, y0, z0, dx, dy, dz, padY, padStrideY, padStrideX, shadedLUT, voxelSize, offsetX, offsetY, offsetZ);
  meshPaddedAxisY(x0, y0, z0, dx, dy, dz, padY, padStrideY, padStrideX, shadedLUT, voxelSize, offsetX, offsetY, offsetZ);
  meshPaddedAxisZ(x0, y0, z0, dx, dy, dz, padY, padStrideY, padStrideX, shadedLUT, voxelSize, offsetX, offsetY, offsetZ);
}

function meshSubVolume(
  data: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  paletteLinear: Float32Array,
  voxelSize: number,
  offsetX: number,
  offsetY: number,
  offsetZ: number
): void {
  const shadedLUT = getShadedPaletteLUT(paletteLinear);
  if (x1 - x0 <= 32 && y1 - y0 <= 32 && z1 - z0 <= 32 && sx * sy * sz > 40960) {
    meshSubVolumePadded(
      data,
      sx,
      sy,
      sz,
      x0,
      y0,
      z0,
      x1,
      y1,
      z1,
      shadedLUT,
      voxelSize,
      offsetX,
      offsetY,
      offsetZ
    );
    return;
  }

  const strideY = sz;
  const strideX = sy * sz;

  meshAxis(data, 0, x0, x1, sx - 1, strideX, y0, y1, sy - 1, strideY, z0, z1, sz - 1, 1, SHADE_BASE_X, SHADE_BASE_X, shadedLUT, voxelSize, offsetX, offsetY, offsetZ);
  meshAxis(data, 1, y0, y1, sy - 1, strideY, z0, z1, sz - 1, 1, x0, x1, sx - 1, strideX, SHADE_BASE_POS_Y, SHADE_BASE_NEG_Y, shadedLUT, voxelSize, offsetY, offsetZ, offsetX);
  meshAxis(data, 2, z0, z1, sz - 1, 1, x0, x1, sx - 1, strideX, y0, y1, sy - 1, strideY, SHADE_BASE_Z, SHADE_BASE_Z, shadedLUT, voxelSize, offsetZ, offsetX, offsetY);
}

export function resetGreedyScratch(reserveVerts = 0): void {
  scratchVCount = 0;
  scratchICount = 0;
  if (reserveVerts > 0) {
    if (reserveVerts * 3 > posScratch.length) {
      posScratch = new Float32Array(reserveVerts * 3);
      normScratch = new Int8Array(reserveVerts * 3);
      colScratch = new Uint8Array(reserveVerts * 3);
    }
    const reserveIdx = (reserveVerts >> 2) * 6;
    if (reserveIdx > idxScratch.length) {
      idxScratch = new Uint32Array(reserveIdx);
    }
  }
}

export function appendGreedyVoxelToScratch(
  data: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  paletteLinear: Float32Array,
  voxelSize: number,
  offsetX = 0,
  offsetY = 0,
  offsetZ = 0
): GreedyBucketSlice {
  const vertexStart = scratchVCount;
  const indexStart = scratchICount;
  if (sx <= 0 || sy <= 0 || sz <= 0) {
    return { vertexStart, vertexCount: 0, indexStart, indexCount: 0 };
  }

  meshSubVolume(
    data,
    sx,
    sy,
    sz,
    0,
    0,
    0,
    sx,
    sy,
    sz,
    paletteLinear,
    voxelSize,
    offsetX,
    offsetY,
    offsetZ
  );

  return {
    vertexStart,
    vertexCount: scratchVCount - vertexStart,
    indexStart,
    indexCount: scratchICount - indexStart,
  };
}

export function takeGreedyScratchBucket(): GreedyBucketRawData | null {
  const vCount = scratchVCount;
  const iCount = scratchICount;
  scratchVCount = 0;
  scratchICount = 0;
  if (vCount === 0 || iCount === 0) return null;

  const posLen = vCount * 3;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < posLen; i += 3) {
    const x = posScratch[i];
    const y = posScratch[i + 1];
    const z = posScratch[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  return {
    positions: posScratch.slice(0, posLen),
    normals: normScratch.slice(0, posLen),
    colors: colScratch.slice(0, posLen),
    indices: idxScratch.slice(0, iCount),
    vertexCount: vCount,
    indexCount: iCount,
    bboxMin: [minX, minY, minZ],
    bboxMax: [maxX, maxY, maxZ],
  };
}

export function buildGreedyVoxelRaw(
  data: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  paletteLinear: Float32Array,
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
): GreedyMeshRawData | null {
  const x0 = subMinX > 0 ? subMinX : 0;
  const y0 = subMinY > 0 ? subMinY : 0;
  const z0 = subMinZ > 0 ? subMinZ : 0;
  const x1 = subMaxX < sx ? subMaxX : sx;
  const y1 = subMaxY < sy ? subMaxY : sy;
  const z1 = subMaxZ < sz ? subMaxZ : sz;
  if (x0 >= x1 || y0 >= y1 || z0 >= z1) return null;

  scratchVCount = 0;
  scratchICount = 0;

  meshSubVolume(
    data,
    sx,
    sy,
    sz,
    x0,
    y0,
    z0,
    x1,
    y1,
    z1,
    paletteLinear,
    voxelSize,
    offsetX,
    offsetY,
    offsetZ
  );

  const vCount = scratchVCount;
  const iCount = scratchICount;
  if (vCount === 0) return null;

  const positions = posScratch.slice(0, vCount * 3);
  const normals = normScratch.slice(0, vCount * 3);
  const colors = colScratch.slice(0, vCount * 3);
  const indices =
    vCount <= 65535
      ? new Uint16Array(idxScratch.subarray(0, iCount))
      : idxScratch.slice(0, iCount);

  return { positions, normals, colors, indices, vertexCount: vCount, indexCount: iCount };
}
