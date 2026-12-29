import type { DetachedVoxelIsland } from './VoxelTypes';

const STATE_GROUNDED = 1;
const STATE_DETACHED = 2;

let visitedBuf = new Uint8Array(262144);
let queueBuf = new Int32Array(262144);
let compBuf = new Int32Array(65536);

function ensureScratch(totalCells: number): void {
  if (visitedBuf.length < totalCells) {
    const nextSize = Math.max(totalCells, visitedBuf.length * 2);
    visitedBuf = new Uint8Array(nextSize);
    queueBuf = new Int32Array(nextSize);
  }
  if (compBuf.length < totalCells) {
    compBuf = new Int32Array(Math.max(totalCells, compBuf.length * 2));
  }
}

export function markChunkAndSeamNeighbors(
  dirtyChunks: Set<number>,
  x: number,
  y: number,
  z: number,
  chunkSize: number,
  cX: number,
  cY: number,
  cZ: number
): void {
  const cx = Math.floor(x / chunkSize);
  const cy = Math.floor(y / chunkSize);
  const cz = Math.floor(z / chunkSize);
  dirtyChunks.add((cx * cY + cy) * cZ + cz);
  if (x % chunkSize === 0 && cx > 0) dirtyChunks.add(((cx - 1) * cY + cy) * cZ + cz);
  if (x % chunkSize === chunkSize - 1 && cx + 1 < cX) dirtyChunks.add(((cx + 1) * cY + cy) * cZ + cz);
  if (y % chunkSize === 0 && cy > 0) dirtyChunks.add((cx * cY + (cy - 1)) * cZ + cz);
  if (y % chunkSize === chunkSize - 1 && cy + 1 < cY) dirtyChunks.add((cx * cY + (cy + 1)) * cZ + cz);
  if (z % chunkSize === 0 && cz > 0) dirtyChunks.add((cx * cY + cy) * cZ + (cz - 1));
  if (z % chunkSize === chunkSize - 1 && cz + 1 < cZ) dirtyChunks.add((cx * cY + cy) * cZ + (cz + 1));
}

export interface ConnectivityResult {
  islands: DetachedVoxelIsland[];
  looseVoxelQuadruples: number[];
  dirtyChunkIndices: Set<number>;
}

export function extractDisconnectedVoxelIslands(
  data: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  chunkSize: number,
  groundRows = 1,
  minIslandVoxels = 8,
  anchorTop = false
): ConnectivityResult {
  const total = sx * sy * sz;
  ensureScratch(total);
  visitedBuf.fill(0, 0, total);

  const strideY = sz;
  const strideX = sy * sz;
  const cX = Math.ceil(sx / chunkSize);
  const cY = Math.ceil(sy / chunkSize);
  const cZ = Math.ceil(sz / chunkSize);

  let qHead = 0;
  let qTail = 0;

  const yStart = anchorTop ? Math.max(0, sy - 1 - groundRows) : 0;
  const yEnd = anchorTop ? sy - 1 : Math.min(sy - 1, groundRows);
  for (let x = 0; x < sx; x++) {
    const xOff = x * strideX;
    for (let y = yStart; y <= yEnd; y++) {
      const xyOff = xOff + y * strideY;
      for (let z = 0; z < sz; z++) {
        const idx = xyOff + z;
        if (data[idx] !== 0 && visitedBuf[idx] === 0) {
          visitedBuf[idx] = STATE_GROUNDED;
          queueBuf[qTail++] = idx;
        }
      }
    }
  }

  while (qHead < qTail) {
    const idx = queueBuf[qHead++];
    const z = idx % sz;
    const rem = (idx - z) / sz;
    const y = rem % sy;
    const x = (rem - y) / sy;

    if (x > 0) {
      const n = idx - strideX;
      if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_GROUNDED; queueBuf[qTail++] = n; }
    }
    if (x + 1 < sx) {
      const n = idx + strideX;
      if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_GROUNDED; queueBuf[qTail++] = n; }
    }
    if (y > 0) {
      const n = idx - strideY;
      if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_GROUNDED; queueBuf[qTail++] = n; }
    }
    if (y + 1 < sy) {
      const n = idx + strideY;
      if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_GROUNDED; queueBuf[qTail++] = n; }
    }
    if (z > 0) {
      const n = idx - 1;
      if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_GROUNDED; queueBuf[qTail++] = n; }
    }
    if (z + 1 < sz) {
      const n = idx + 1;
      if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_GROUNDED; queueBuf[qTail++] = n; }
    }
  }

  const islands: DetachedVoxelIsland[] = [];
  const looseVoxelQuadruples: number[] = [];
  const dirtyChunkIndices = new Set<number>();

  for (let startIdx = 0; startIdx < total; startIdx++) {
    if (data[startIdx] === 0 || visitedBuf[startIdx] !== 0) continue;

    let compLen = 0;
    qHead = 0;
    qTail = 0;
    visitedBuf[startIdx] = STATE_DETACHED;
    queueBuf[qTail++] = startIdx;

    let minX = sx, minY = sy, minZ = sz;
    let maxX = -1, maxY = -1, maxZ = -1;

    while (qHead < qTail) {
      const idx = queueBuf[qHead++];
      compBuf[compLen++] = idx;

      const z = idx % sz;
      const rem = (idx - z) / sz;
      const y = rem % sy;
      const x = (rem - y) / sy;

      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;

      if (x > 0) {
        const n = idx - strideX;
        if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_DETACHED; queueBuf[qTail++] = n; }
      }
      if (x + 1 < sx) {
        const n = idx + strideX;
        if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_DETACHED; queueBuf[qTail++] = n; }
      }
      if (y > 0) {
        const n = idx - strideY;
        if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_DETACHED; queueBuf[qTail++] = n; }
      }
      if (y + 1 < sy) {
        const n = idx + strideY;
        if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_DETACHED; queueBuf[qTail++] = n; }
      }
      if (z > 0) {
        const n = idx - 1;
        if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_DETACHED; queueBuf[qTail++] = n; }
      }
      if (z + 1 < sz) {
        const n = idx + 1;
        if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_DETACHED; queueBuf[qTail++] = n; }
      }
    }

    if (compLen < minIslandVoxels) {
      for (let i = 0; i < compLen; i++) {
        const idx = compBuf[i];
        const z = idx % sz;
        const rem = (idx - z) / sz;
        const y = rem % sy;
        const x = (rem - y) / sy;
        looseVoxelQuadruples.push(x, y, z, data[idx]);
        data[idx] = 0;
        markChunkAndSeamNeighbors(dirtyChunkIndices, x, y, z, chunkSize, cX, cY, cZ);
      }
    } else {
      const ix = maxX - minX + 1;
      const iy = maxY - minY + 1;
      const iz = maxZ - minZ + 1;
      const subData = new Uint8Array(ix * iy * iz);
      const subStrideY = iz;
      const subStrideX = iy * iz;

      for (let i = 0; i < compLen; i++) {
        const idx = compBuf[i];
        const z = idx % sz;
        const rem = (idx - z) / sz;
        const y = rem % sy;
        const x = (rem - y) / sy;
        subData[(x - minX) * subStrideX + (y - minY) * subStrideY + (z - minZ)] = data[idx];
        data[idx] = 0;
        markChunkAndSeamNeighbors(dirtyChunkIndices, x, y, z, chunkSize, cX, cY, cZ);
      }

      islands.push({
        dims: [ix, iy, iz],
        localOrigin: [minX, minY, minZ],
        data: subData,
        solidCount: compLen,
      });
    }
  }

  return { islands, looseVoxelQuadruples, dirtyChunkIndices };
}

export function splitDynamicVoxelGrid(
  data: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  minPieceVoxels = 6
): { pieces: DetachedVoxelIsland[]; looseVoxelQuadruples: number[] } {
  const total = sx * sy * sz;
  ensureScratch(total);
  visitedBuf.fill(0, 0, total);

  const strideY = sz;
  const strideX = sy * sz;
  const pieces: DetachedVoxelIsland[] = [];
  const looseVoxelQuadruples: number[] = [];

  for (let startIdx = 0; startIdx < total; startIdx++) {
    if (data[startIdx] === 0 || visitedBuf[startIdx] !== 0) continue;

    let compLen = 0;
    let qHead = 0;
    let qTail = 0;
    visitedBuf[startIdx] = STATE_GROUNDED;
    queueBuf[qTail++] = startIdx;

    let minX = sx, minY = sy, minZ = sz;
    let maxX = -1, maxY = -1, maxZ = -1;

    while (qHead < qTail) {
      const idx = queueBuf[qHead++];
      compBuf[compLen++] = idx;
      const z = idx % sz;
      const rem = (idx - z) / sz;
      const y = rem % sy;
      const x = (rem - y) / sy;

      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;

      if (x > 0) { const n = idx - strideX; if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_GROUNDED; queueBuf[qTail++] = n; } }
      if (x + 1 < sx) { const n = idx + strideX; if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_GROUNDED; queueBuf[qTail++] = n; } }
      if (y > 0) { const n = idx - strideY; if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_GROUNDED; queueBuf[qTail++] = n; } }
      if (y + 1 < sy) { const n = idx + strideY; if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_GROUNDED; queueBuf[qTail++] = n; } }
      if (z > 0) { const n = idx - 1; if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_GROUNDED; queueBuf[qTail++] = n; } }
      if (z + 1 < sz) { const n = idx + 1; if (data[n] !== 0 && visitedBuf[n] === 0) { visitedBuf[n] = STATE_GROUNDED; queueBuf[qTail++] = n; } }
    }

    if (compLen < minPieceVoxels) {
      for (let i = 0; i < compLen; i++) {
        const idx = compBuf[i];
        const z = idx % sz;
        const rem = (idx - z) / sz;
        const y = rem % sy;
        const x = (rem - y) / sy;
        looseVoxelQuadruples.push(x, y, z, data[idx]);
      }
    } else {
      const ix = maxX - minX + 1;
      const iy = maxY - minY + 1;
      const iz = maxZ - minZ + 1;
      const subData = new Uint8Array(ix * iy * iz);
      const subStrideY = iz;
      const subStrideX = iy * iz;
      for (let i = 0; i < compLen; i++) {
        const idx = compBuf[i];
        const z = idx % sz;
        const rem = (idx - z) / sz;
        const y = rem % sy;
        const x = (rem - y) / sy;
        subData[(x - minX) * subStrideX + (y - minY) * subStrideY + (z - minZ)] = data[idx];
      }
      pieces.push({
        dims: [ix, iy, iz],
        localOrigin: [minX, minY, minZ],
        data: subData,
        solidCount: compLen,
      });
    }
  }

  return { pieces, looseVoxelQuadruples };
}
