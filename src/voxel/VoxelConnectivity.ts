import type { DetachedVoxelIsland } from './VoxelTypes';

let rowStartBuf = new Int32Array(32768);
let packedSpanZ0Z1Buf = new Uint32Array(65536);
let packedSpanXYBuf = new Uint32Array(65536);
let spanVisitedBuf = new Uint32Array(65536);
let spanQueueBuf = new Int32Array(65536);
let currentSpanStamp = 0;

let dirtyChunkStampBuf = new Uint32Array(256);
let currentDirtyChunkStamp = 0;

function ensureRowStartCapacity(numRowsPlusOne: number): void {
  if (rowStartBuf.length < numRowsPlusOne) {
    const nextSize = Math.max(numRowsPlusOne, rowStartBuf.length * 2);
    rowStartBuf = new Int32Array(nextSize);
  }
}

function growSpanMetadata(needed: number, copyLen: number): void {
  const nextSize = Math.max(needed, packedSpanZ0Z1Buf.length * 2);
  const nextZ = new Uint32Array(nextSize);
  const nextXY = new Uint32Array(nextSize);
  if (copyLen > 0) {
    nextZ.set(packedSpanZ0Z1Buf.subarray(0, copyLen));
    nextXY.set(packedSpanXYBuf.subarray(0, copyLen));
  }
  packedSpanZ0Z1Buf = nextZ;
  packedSpanXYBuf = nextXY;
}

function ensureSpanTraversalBuffers(spanCount: number): void {
  if (spanVisitedBuf.length < spanCount) {
    const nextSize = Math.max(spanCount, spanVisitedBuf.length * 2);
    spanVisitedBuf = new Uint32Array(nextSize);
    spanQueueBuf = new Int32Array(nextSize);
    currentSpanStamp = 0;
  }
}

function nextSpanStamp(spanCount: number): number {
  currentSpanStamp++;
  if (currentSpanStamp >= 0xfffffff0) {
    spanVisitedBuf.fill(0, 0, spanCount);
    currentSpanStamp = 1;
  }
  return currentSpanStamp;
}

function ensureDirtyChunkScratch(totalChunks: number): void {
  if (dirtyChunkStampBuf.length < totalChunks) {
    const nextSize = Math.max(totalChunks, dirtyChunkStampBuf.length * 2);
    dirtyChunkStampBuf = new Uint32Array(nextSize);
    currentDirtyChunkStamp = 0;
  }
}

function nextDirtyChunkStamp(totalChunks: number): number {
  currentDirtyChunkStamp++;
  if (currentDirtyChunkStamp >= 0xfffffff0) {
    dirtyChunkStampBuf.fill(0, 0, totalChunks);
    currentDirtyChunkStamp = 1;
  }
  return currentDirtyChunkStamp;
}

const zSpanSummary = { spanCount: 0, totalSolid: 0 };

function extractZSpans(data: Uint8Array, sx: number, sy: number, sz: number): { spanCount: number; totalSolid: number } {
  const numRows = sx * sy;
  ensureRowStartCapacity(numRows + 1);
  const rowStart = rowStartBuf;
  const maxSpansPerRow = (sz + 1) >>> 1;

  let spanZ = packedSpanZ0Z1Buf;
  let spanXY = packedSpanXYBuf;
  let spanCap = spanZ.length;
  let spanCount = 0;
  let totalSolid = 0;
  let row = 0;
  let rowOff = 0;

  if ((data.byteOffset & 3) === 0 && sz >= 8) {
    const u32 = new Uint32Array(data.buffer, data.byteOffset, data.byteLength >>> 2);

    for (let x = 0; x < sx; x++) {
      const xBits = x << 16;
      for (let y = 0; y < sy; y++, row++) {
        rowStart[row] = spanCount;
        if (spanCount + maxSpansPerRow > spanCap) {
          growSpanMetadata(spanCount + maxSpansPerRow, spanCount);
          spanZ = packedSpanZ0Z1Buf;
          spanXY = packedSpanXYBuf;
          spanCap = spanZ.length;
        }

        const xyBits = xBits | y;
        let p = rowOff;
        const rowEnd = rowOff + sz;
        const wEnd = rowEnd >>> 2;

        while (p < rowEnd) {
          while (p < rowEnd && (p & 3) !== 0 && data[p] === 0) p++;
          if (p < rowEnd && data[p] === 0) {
            let w = p >>> 2;
            const wEnd2 = wEnd - 1;
            while (w < wEnd2 && (u32[w] | u32[w + 1]) === 0) w += 2;
            while (w < wEnd && u32[w] === 0) w++;
            p = w << 2;
            while (p < rowEnd && data[p] === 0) p++;
          }
          if (p >= rowEnd) break;

          const p0 = p;
          p++;
          while (p < rowEnd && (p & 3) !== 0 && data[p] !== 0) p++;
          if (p < rowEnd && (p & 3) === 0) {
            let w = p >>> 2;
            while (w < wEnd) {
              const v = u32[w];
              if (((v - 0x01010101) & ~v & 0x80808080) !== 0) break;
              w++;
            }
            p = w << 2;
            while (p < rowEnd && data[p] !== 0) p++;
          }

          spanZ[spanCount] = ((p0 - rowOff) << 16) | (p - rowOff);
          spanXY[spanCount] = xyBits;
          spanCount++;
          totalSolid += p - p0;
        }

        rowOff = rowEnd;
      }
    }
  } else {
    for (let x = 0; x < sx; x++) {
      const xBits = x << 16;
      for (let y = 0; y < sy; y++, row++) {
        rowStart[row] = spanCount;
        if (spanCount + maxSpansPerRow > spanCap) {
          growSpanMetadata(spanCount + maxSpansPerRow, spanCount);
          spanZ = packedSpanZ0Z1Buf;
          spanXY = packedSpanXYBuf;
          spanCap = spanZ.length;
        }

        const xyBits = xBits | y;
        let z = 0;
        while (z < sz) {
          if (data[rowOff + z] === 0) {
            z++;
            continue;
          }
          const z0 = z;
          z++;
          while (z < sz && data[rowOff + z] !== 0) z++;
          spanZ[spanCount] = (z0 << 16) | z;
          spanXY[spanCount] = xyBits;
          spanCount++;
          totalSolid += z - z0;
        }

        rowOff += sz;
      }
    }
  }

  rowStart[numRows] = spanCount;
  zSpanSummary.spanCount = spanCount;
  zSpanSummary.totalSolid = totalSolid;
  return zSpanSummary;
}

function markSpanDirtyAndDecrement(
  x: number,
  y: number,
  z0: number,
  z1: number,
  chunkSize: number,
  chunkSizeM1: number,
  cX: number,
  cY: number,
  cZ: number,
  dirtyStamp: Uint32Array,
  dStamp: number,
  dirtyChunks: Set<number>,
  chunkSolidCount: Uint32Array | undefined
): void {
  const cx = (x / chunkSize) | 0;
  const cy = (y / chunkSize) | 0;
  const czStart = (z0 / chunkSize) | 0;
  const zLast = z1 - 1;
  const czEnd = (zLast / chunkSize) | 0;

  const rx = x - cx * chunkSize;
  const ry = y - cy * chunkSize;
  const markXm = rx === 0 && cx > 0;
  const markXp = rx === chunkSizeM1 && cx + 1 < cX;
  const markYm = ry === 0 && cy > 0;
  const markYp = ry === chunkSizeM1 && cy + 1 < cY;

  const base = (cx * cY + cy) * cZ;
  const cYZ = cY * cZ;

  for (let cz = czStart; cz <= czEnd; cz++) {
    const ck = base + cz;
    if (dirtyStamp[ck] !== dStamp) {
      dirtyStamp[ck] = dStamp;
      dirtyChunks.add(ck);
    }
    if (markXm) {
      const n = ck - cYZ;
      if (dirtyStamp[n] !== dStamp) {
        dirtyStamp[n] = dStamp;
        dirtyChunks.add(n);
      }
    }
    if (markXp) {
      const n = ck + cYZ;
      if (dirtyStamp[n] !== dStamp) {
        dirtyStamp[n] = dStamp;
        dirtyChunks.add(n);
      }
    }
    if (markYm) {
      const n = ck - cZ;
      if (dirtyStamp[n] !== dStamp) {
        dirtyStamp[n] = dStamp;
        dirtyChunks.add(n);
      }
    }
    if (markYp) {
      const n = ck + cZ;
      if (dirtyStamp[n] !== dStamp) {
        dirtyStamp[n] = dStamp;
        dirtyChunks.add(n);
      }
    }
  }

  if (czStart > 0 && z0 === czStart * chunkSize) {
    const n = base + czStart - 1;
    if (dirtyStamp[n] !== dStamp) {
      dirtyStamp[n] = dStamp;
      dirtyChunks.add(n);
    }
  }
  if (czEnd + 1 < cZ && zLast === czEnd * chunkSize + chunkSizeM1) {
    const n = base + czEnd + 1;
    if (dirtyStamp[n] !== dStamp) {
      dirtyStamp[n] = dStamp;
      dirtyChunks.add(n);
    }
  }

  if (chunkSolidCount !== undefined) {
    if (czStart === czEnd) {
      const idx = base + czStart;
      const len = z1 - z0;
      const cur = chunkSolidCount[idx];
      chunkSolidCount[idx] = cur > len ? cur - len : 0;
    } else {
      let segStart = z0;
      for (let cz = czStart; cz <= czEnd; cz++) {
        const chunkEnd = (cz + 1) * chunkSize;
        const segEnd = chunkEnd < z1 ? chunkEnd : z1;
        const idx = base + cz;
        const len = segEnd - segStart;
        const cur = chunkSolidCount[idx];
        chunkSolidCount[idx] = cur > len ? cur - len : 0;
        segStart = segEnd;
      }
    }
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
  const cx = (x / chunkSize) | 0;
  const cy = (y / chunkSize) | 0;
  const cz = (z / chunkSize) | 0;
  dirtyChunks.add((cx * cY + cy) * cZ + cz);
  const rx = x - cx * chunkSize;
  const ry = y - cy * chunkSize;
  const rz = z - cz * chunkSize;
  if (rx === 0 && cx > 0) dirtyChunks.add(((cx - 1) * cY + cy) * cZ + cz);
  if (rx === chunkSize - 1 && cx + 1 < cX) dirtyChunks.add(((cx + 1) * cY + cy) * cZ + cz);
  if (ry === 0 && cy > 0) dirtyChunks.add((cx * cY + (cy - 1)) * cZ + cz);
  if (ry === chunkSize - 1 && cy + 1 < cY) dirtyChunks.add((cx * cY + (cy + 1)) * cZ + cz);
  if (rz === 0 && cz > 0) dirtyChunks.add((cx * cY + cy) * cZ + (cz - 1));
  if (rz === chunkSize - 1 && cz + 1 < cZ) dirtyChunks.add((cx * cY + cy) * cZ + (cz + 1));
}

export interface ConnectivityResult {
  islands: DetachedVoxelIsland[];
  looseVoxelQuadruples: number[];
  dirtyChunkIndices: Set<number>;
  removedSolidCount: number;
}

export function extractDisconnectedVoxelIslands(
  data: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  chunkSize: number,
  groundRows = 1,
  minIslandVoxels = 8,
  anchorTop = false,
  knownSolidCount = -1,
  chunkSolidCount?: Uint32Array
): ConnectivityResult {
  const islands: DetachedVoxelIsland[] = [];
  const looseVoxelQuadruples: number[] = [];
  const dirtyChunkIndices = new Set<number>();

  if (sx <= 0 || sy <= 0 || sz <= 0 || knownSolidCount === 0) {
    return { islands, looseVoxelQuadruples, dirtyChunkIndices, removedSolidCount: 0 };
  }

  const { spanCount, totalSolid: totalSolidFound } = extractZSpans(data, sx, sy, sz);

  if (totalSolidFound === 0) {
    return { islands, looseVoxelQuadruples, dirtyChunkIndices, removedSolidCount: 0 };
  }

  ensureSpanTraversalBuffers(spanCount);
  const stamp = nextSpanStamp(spanCount);
  const rowStart = rowStartBuf;
  const spanZ = packedSpanZ0Z1Buf;
  const spanXY = packedSpanXYBuf;
  const spanVisited = spanVisitedBuf;
  const spanQueue = spanQueueBuf;

  const sx1 = sx - 1;
  const sy1 = sy - 1;

  let qHead = 0;
  let qTail = 0;
  const yStart = anchorTop ? Math.max(0, sy - 1 - groundRows) : 0;
  const yEnd = anchorTop ? sy - 1 : Math.min(sy - 1, groundRows);
  if (yStart <= yEnd) {
    for (let x = 0; x < sx; x++) {
      const rBase = x * sy;
      const sStart = rowStart[rBase + yStart];
      const sEnd = rowStart[rBase + yEnd + 1];
      for (let s = sStart; s < sEnd; s++) {
        spanVisited[s] = stamp;
        spanQueue[qTail++] = s;
      }
    }
  }

  let groundedVoxels = 0;
  while (qHead < qTail) {
    const s = spanQueue[qHead++];
    const zPack = spanZ[s];
    const z0 = zPack >>> 16;
    const z1 = zPack & 0xffff;
    groundedVoxels += z1 - z0;

    const xy = spanXY[s];
    const x = xy >>> 16;
    const y = xy & 0xffff;
    const row = x * sy + y;

    if (x > 0) {
      const nr = row - sy;
      const nsEnd = rowStart[nr + 1];
      for (let ns = rowStart[nr]; ns < nsEnd; ns++) {
        const nzPack = spanZ[ns];
        if ((nzPack >>> 16) >= z1) break;
        if ((nzPack & 0xffff) > z0 && spanVisited[ns] !== stamp) {
          spanVisited[ns] = stamp;
          spanQueue[qTail++] = ns;
        }
      }
    }
    if (x < sx1) {
      const nr = row + sy;
      const nsEnd = rowStart[nr + 1];
      for (let ns = rowStart[nr]; ns < nsEnd; ns++) {
        const nzPack = spanZ[ns];
        if ((nzPack >>> 16) >= z1) break;
        if ((nzPack & 0xffff) > z0 && spanVisited[ns] !== stamp) {
          spanVisited[ns] = stamp;
          spanQueue[qTail++] = ns;
        }
      }
    }
    if (y > 0) {
      const nr = row - 1;
      const nsEnd = rowStart[nr + 1];
      for (let ns = rowStart[nr]; ns < nsEnd; ns++) {
        const nzPack = spanZ[ns];
        if ((nzPack >>> 16) >= z1) break;
        if ((nzPack & 0xffff) > z0 && spanVisited[ns] !== stamp) {
          spanVisited[ns] = stamp;
          spanQueue[qTail++] = ns;
        }
      }
    }
    if (y < sy1) {
      const nr = row + 1;
      const nsEnd = rowStart[nr + 1];
      for (let ns = rowStart[nr]; ns < nsEnd; ns++) {
        const nzPack = spanZ[ns];
        if ((nzPack >>> 16) >= z1) break;
        if ((nzPack & 0xffff) > z0 && spanVisited[ns] !== stamp) {
          spanVisited[ns] = stamp;
          spanQueue[qTail++] = ns;
        }
      }
    }
  }

  if (
    groundedVoxels >= totalSolidFound ||
    (knownSolidCount >= 0 && groundedVoxels >= knownSolidCount)
  ) {
    return { islands, looseVoxelQuadruples, dirtyChunkIndices, removedSolidCount: 0 };
  }

  const cX = Math.ceil(sx / chunkSize);
  const cY = Math.ceil(sy / chunkSize);
  const cZ = Math.ceil(sz / chunkSize);
  const totalChunks = cX * cY * cZ;
  ensureDirtyChunkScratch(totalChunks);
  const dStamp = nextDirtyChunkStamp(totalChunks);
  const dirtyStamp = dirtyChunkStampBuf;
  const chunkSizeM1 = chunkSize - 1;

  let visitedSpans = qTail;
  let removedSolidCount = 0;

  for (let s0 = 0; s0 < spanCount; s0++) {
    if (spanVisited[s0] === stamp) continue;

    qHead = 0;
    qTail = 0;
    spanVisited[s0] = stamp;
    spanQueue[qTail++] = s0;

    let compVoxels = 0;
    let minX = sx, minY = sy, minZ = sz;
    let maxX = -1, maxY = -1, maxZExcl = 0;

    while (qHead < qTail) {
      const s = spanQueue[qHead++];
      const zPack = spanZ[s];
      const z0 = zPack >>> 16;
      const z1 = zPack & 0xffff;
      const xy = spanXY[s];
      const x = xy >>> 16;
      const y = xy & 0xffff;
      const row = x * sy + y;

      compVoxels += z1 - z0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z0 < minZ) minZ = z0;
      if (z1 > maxZExcl) maxZExcl = z1;

      if (x > 0) {
        const nr = row - sy;
        const nsEnd = rowStart[nr + 1];
        for (let ns = rowStart[nr]; ns < nsEnd; ns++) {
          const nzPack = spanZ[ns];
          if ((nzPack >>> 16) >= z1) break;
          if ((nzPack & 0xffff) > z0 && spanVisited[ns] !== stamp) {
            spanVisited[ns] = stamp;
            spanQueue[qTail++] = ns;
          }
        }
      }
      if (x < sx1) {
        const nr = row + sy;
        const nsEnd = rowStart[nr + 1];
        for (let ns = rowStart[nr]; ns < nsEnd; ns++) {
          const nzPack = spanZ[ns];
          if ((nzPack >>> 16) >= z1) break;
          if ((nzPack & 0xffff) > z0 && spanVisited[ns] !== stamp) {
            spanVisited[ns] = stamp;
            spanQueue[qTail++] = ns;
          }
        }
      }
      if (y > 0) {
        const nr = row - 1;
        const nsEnd = rowStart[nr + 1];
        for (let ns = rowStart[nr]; ns < nsEnd; ns++) {
          const nzPack = spanZ[ns];
          if ((nzPack >>> 16) >= z1) break;
          if ((nzPack & 0xffff) > z0 && spanVisited[ns] !== stamp) {
            spanVisited[ns] = stamp;
            spanQueue[qTail++] = ns;
          }
        }
      }
      if (y < sy1) {
        const nr = row + 1;
        const nsEnd = rowStart[nr + 1];
        for (let ns = rowStart[nr]; ns < nsEnd; ns++) {
          const nzPack = spanZ[ns];
          if ((nzPack >>> 16) >= z1) break;
          if ((nzPack & 0xffff) > z0 && spanVisited[ns] !== stamp) {
            spanVisited[ns] = stamp;
            spanQueue[qTail++] = ns;
          }
        }
      }
    }

    visitedSpans += qTail;
    removedSolidCount += compVoxels;

    if (compVoxels < minIslandVoxels) {
      for (let i = 0; i < qTail; i++) {
        const s = spanQueue[i];
        const zPack = spanZ[s];
        const z0 = zPack >>> 16;
        const z1 = zPack & 0xffff;
        const xy = spanXY[s];
        const x = xy >>> 16;
        const y = xy & 0xffff;
        const rowOff = (x * sy + y) * sz;
        for (let z = z0; z < z1; z++) {
          looseVoxelQuadruples.push(x, y, z, data[rowOff + z]);
          data[rowOff + z] = 0;
        }
        markSpanDirtyAndDecrement(
          x, y, z0, z1, chunkSize, chunkSizeM1, cX, cY, cZ,
          dirtyStamp, dStamp, dirtyChunkIndices, chunkSolidCount
        );
      }
    } else {
      const ix = maxX - minX + 1;
      const iy = maxY - minY + 1;
      const iz = maxZExcl - minZ;
      const subData = new Uint8Array(ix * iy * iz);
      const subStrideY = iz;
      const subStrideX = iy * iz;

      for (let i = 0; i < qTail; i++) {
        const s = spanQueue[i];
        const zPack = spanZ[s];
        const z0 = zPack >>> 16;
        const z1 = zPack & 0xffff;
        const xy = spanXY[s];
        const x = xy >>> 16;
        const y = xy & 0xffff;
        const rowOff = (x * sy + y) * sz;
        const dstBase = (x - minX) * subStrideX + (y - minY) * subStrideY - minZ;
        if (z1 - z0 >= 32) {
          subData.set(data.subarray(rowOff + z0, rowOff + z1), dstBase + z0);
          data.fill(0, rowOff + z0, rowOff + z1);
        } else {
          for (let z = z0; z < z1; z++) {
            subData[dstBase + z] = data[rowOff + z];
            data[rowOff + z] = 0;
          }
        }
        markSpanDirtyAndDecrement(
          x, y, z0, z1, chunkSize, chunkSizeM1, cX, cY, cZ,
          dirtyStamp, dStamp, dirtyChunkIndices, chunkSolidCount
        );
      }

      islands.push({
        dims: [ix, iy, iz],
        localOrigin: [minX, minY, minZ],
        data: subData,
        solidCount: compVoxels,
      });
    }

    if (visitedSpans >= spanCount) break;
  }

  return { islands, looseVoxelQuadruples, dirtyChunkIndices, removedSolidCount };
}

export function splitDynamicVoxelGrid(
  data: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  minPieceVoxels = 6
): { pieces: DetachedVoxelIsland[]; looseVoxelQuadruples: number[] } {
  const pieces: DetachedVoxelIsland[] = [];
  const looseVoxelQuadruples: number[] = [];

  if (sx <= 0 || sy <= 0 || sz <= 0) {
    return { pieces, looseVoxelQuadruples };
  }

  const { spanCount, totalSolid } = extractZSpans(data, sx, sy, sz);
  if (totalSolid === 0) {
    return { pieces, looseVoxelQuadruples };
  }

  ensureSpanTraversalBuffers(spanCount);
  const stamp = nextSpanStamp(spanCount);
  const rowStart = rowStartBuf;
  const spanZ = packedSpanZ0Z1Buf;
  const spanXY = packedSpanXYBuf;
  const spanVisited = spanVisitedBuf;
  const spanQueue = spanQueueBuf;

  const sx1 = sx - 1;
  const sy1 = sy - 1;
  let visitedSpans = 0;

  for (let s0 = 0; s0 < spanCount; s0++) {
    if (spanVisited[s0] === stamp) continue;

    let qHead = 0;
    let qTail = 0;
    spanVisited[s0] = stamp;
    spanQueue[qTail++] = s0;

    let compVoxels = 0;
    let minX = sx, minY = sy, minZ = sz;
    let maxX = -1, maxY = -1, maxZExcl = 0;

    while (qHead < qTail) {
      const s = spanQueue[qHead++];
      const zPack = spanZ[s];
      const z0 = zPack >>> 16;
      const z1 = zPack & 0xffff;
      const xy = spanXY[s];
      const x = xy >>> 16;
      const y = xy & 0xffff;
      const row = x * sy + y;

      compVoxels += z1 - z0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z0 < minZ) minZ = z0;
      if (z1 > maxZExcl) maxZExcl = z1;

      if (x > 0) {
        const nr = row - sy;
        const nsEnd = rowStart[nr + 1];
        for (let ns = rowStart[nr]; ns < nsEnd; ns++) {
          const nzPack = spanZ[ns];
          if ((nzPack >>> 16) >= z1) break;
          if ((nzPack & 0xffff) > z0 && spanVisited[ns] !== stamp) {
            spanVisited[ns] = stamp;
            spanQueue[qTail++] = ns;
          }
        }
      }
      if (x < sx1) {
        const nr = row + sy;
        const nsEnd = rowStart[nr + 1];
        for (let ns = rowStart[nr]; ns < nsEnd; ns++) {
          const nzPack = spanZ[ns];
          if ((nzPack >>> 16) >= z1) break;
          if ((nzPack & 0xffff) > z0 && spanVisited[ns] !== stamp) {
            spanVisited[ns] = stamp;
            spanQueue[qTail++] = ns;
          }
        }
      }
      if (y > 0) {
        const nr = row - 1;
        const nsEnd = rowStart[nr + 1];
        for (let ns = rowStart[nr]; ns < nsEnd; ns++) {
          const nzPack = spanZ[ns];
          if ((nzPack >>> 16) >= z1) break;
          if ((nzPack & 0xffff) > z0 && spanVisited[ns] !== stamp) {
            spanVisited[ns] = stamp;
            spanQueue[qTail++] = ns;
          }
        }
      }
      if (y < sy1) {
        const nr = row + 1;
        const nsEnd = rowStart[nr + 1];
        for (let ns = rowStart[nr]; ns < nsEnd; ns++) {
          const nzPack = spanZ[ns];
          if ((nzPack >>> 16) >= z1) break;
          if ((nzPack & 0xffff) > z0 && spanVisited[ns] !== stamp) {
            spanVisited[ns] = stamp;
            spanQueue[qTail++] = ns;
          }
        }
      }
    }

    visitedSpans += qTail;

    if (compVoxels < minPieceVoxels) {
      for (let i = 0; i < qTail; i++) {
        const s = spanQueue[i];
        const zPack = spanZ[s];
        const z0 = zPack >>> 16;
        const z1 = zPack & 0xffff;
        const xy = spanXY[s];
        const x = xy >>> 16;
        const y = xy & 0xffff;
        const rowOff = (x * sy + y) * sz;
        for (let z = z0; z < z1; z++) {
          looseVoxelQuadruples.push(x, y, z, data[rowOff + z]);
        }
      }
    } else {
      const ix = maxX - minX + 1;
      const iy = maxY - minY + 1;
      const iz = maxZExcl - minZ;
      const subData = new Uint8Array(ix * iy * iz);
      const subStrideY = iz;
      const subStrideX = iy * iz;

      for (let i = 0; i < qTail; i++) {
        const s = spanQueue[i];
        const zPack = spanZ[s];
        const z0 = zPack >>> 16;
        const z1 = zPack & 0xffff;
        const xy = spanXY[s];
        const x = xy >>> 16;
        const y = xy & 0xffff;
        const rowOff = (x * sy + y) * sz;
        const dstBase = (x - minX) * subStrideX + (y - minY) * subStrideY - minZ;
        if (z1 - z0 >= 32) {
          subData.set(data.subarray(rowOff + z0, rowOff + z1), dstBase + z0);
        } else {
          for (let z = z0; z < z1; z++) {
            subData[dstBase + z] = data[rowOff + z];
          }
        }
      }

      pieces.push({
        dims: [ix, iy, iz],
        localOrigin: [minX, minY, minZ],
        data: subData,
        solidCount: compVoxels,
      });
    }

    if (visitedSpans >= spanCount) break;
  }

  return { pieces, looseVoxelQuadruples };
}
