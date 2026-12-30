import {
  appendGreedyVoxelToScratch,
  decodeRLEWithChunkCounts,
  packPaletteLinearRGB,
  resetGreedyScratch,
  takeGreedyScratchBucket,
} from './VoxelGreedyRaw';
import type { VoxelShapeSpec } from './VoxelTypes';

export const SPATIAL_BUCKET_COUNT = 14;

export function assignSpatialBucket(sp: VoxelShapeSpec): number {
  const castShadow = !sp.isTerrain || sp.voxelSize < 1.5;
  const cx = sp.origin[0] + sp.dims[0] * sp.voxelSize * 0.5;
  const cz = sp.origin[2] + sp.dims[2] * sp.voxelSize * 0.5;
  if (!castShadow) {
    return cz < 0 ? 12 : 13;
  }
  const col = cx < -40 ? 0 : cx < 45 ? 1 : 2;
  const band = cz < -85 ? 0 : cz < 20 ? 1 : cz < 88 ? 2 : 3;
  return col * 4 + band;
}

export interface WorkerMeshedBucket {
  bucketIdx: number;
  castShadow: boolean;
  positions: Float32Array;
  normals: Int8Array;
  colors: Uint8Array;
  indices: Uint32Array;
  vertexCount: number;
  indexCount: number;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
}

export interface WorkerBucketShapeData {
  shapeIndex: number;
  data: Uint8Array;
  chunkSolidCount: Uint32Array;
  totalSolid: number;
  bucketIdx: number;
  batchIndexStart: number;
  batchIndexCount: number;
}

export interface WorkerBucketMeshResult {
  buckets: WorkerMeshedBucket[];
  shapes: WorkerBucketShapeData[];
}

export interface WorkerShapeTask {
  shapeIndex: number;
  sx: number;
  sy: number;
  sz: number;
  voxelSize: number;
  ox: number;
  oy: number;
  oz: number;
  relOffset: number;
  byteLength: number;
}

export interface WorkerBucketTask {
  bucketIdx: number;
  castShadow: boolean;
  tasks: WorkerShapeTask[];
}

export interface WorkerBucketsRequest {
  buckets: WorkerBucketTask[];
  packedRle: ArrayBuffer;
  paletteLinear: ArrayBuffer;
  chunkSize: number;
}

export type WorkerResponseMessage =
  | { type: 'bucket'; bucket: WorkerMeshedBucket | null; shapes: WorkerBucketShapeData[]; done: boolean }
  | { type: 'error'; message: string };

interface GroupedSpatialBucket {
  bucketIdx: number;
  castShadow: boolean;
  shapeIndices: number[];
  weight: number;
}

function groupShapesIntoSpatialBuckets(shapes: VoxelShapeSpec[]): GroupedSpatialBucket[] {
  const buckets: GroupedSpatialBucket[] = Array.from({ length: SPATIAL_BUCKET_COUNT }, (_, b) => ({
    bucketIdx: b,
    castShadow: b < 12,
    shapeIndices: [],
    weight: 0,
  }));

  const volumes = new Float64Array(shapes.length);
  for (let i = 0; i < shapes.length; i++) {
    const sp = shapes[i];
    const b = assignSpatialBucket(sp);
    const vol = sp.dims[0] * sp.dims[1] * sp.dims[2];
    volumes[i] = vol;
    buckets[b].shapeIndices.push(i);
    buckets[b].weight += vol;
  }

  const nonEmpty: GroupedSpatialBucket[] = [];
  for (let b = 0; b < SPATIAL_BUCKET_COUNT; b++) {
    const grp = buckets[b];
    if (grp.shapeIndices.length > 0) {
      grp.shapeIndices.sort((a, c) => volumes[a] - volumes[c] || a - c);
      nonEmpty.push(grp);
    }
  }
  return nonEmpty;
}

function partitionSpatialBucketsLPT(
  buckets: GroupedSpatialBucket[],
  workerCount: number
): GroupedSpatialBucket[][] {
  const sorted = buckets.slice().sort((a, b) => b.weight - a.weight || a.bucketIdx - b.bucketIdx);
  const workerAssignments: GroupedSpatialBucket[][] = Array.from({ length: workerCount }, () => []);
  const loads = new Float64Array(workerCount);

  for (let i = 0; i < sorted.length; i++) {
    const grp = sorted[i];
    let minWorker = 0;
    let minLoad = loads[0];
    for (let w = 1; w < workerCount; w++) {
      if (loads[w] < minLoad) {
        minLoad = loads[w];
        minWorker = w;
      }
    }
    workerAssignments[minWorker].push(grp);
    loads[minWorker] += grp.weight;
  }

  for (let w = 0; w < workerCount; w++) {
    workerAssignments[w].reverse();
  }

  return workerAssignments;
}

function packSpatialBucketsRequest(
  assignedBuckets: GroupedSpatialBucket[],
  shapes: VoxelShapeSpec[],
  binBytes: Uint8Array,
  paletteLinear: Float32Array,
  chunkSize: number
): WorkerBucketsRequest {
  let totalBytes = 0;
  for (let b = 0; b < assignedBuckets.length; b++) {
    const indices = assignedBuckets[b].shapeIndices;
    for (let i = 0; i < indices.length; i++) {
      const sp = shapes[indices[i]];
      const end = Math.min(binBytes.byteLength, sp.byteOffset + sp.byteLength);
      if (end > sp.byteOffset) {
        totalBytes += end - sp.byteOffset;
      }
    }
  }

  const packedRle = new Uint8Array(totalBytes);
  const bucketTasks = new Array<WorkerBucketTask>(assignedBuckets.length);
  let relOffset = 0;

  for (let b = 0; b < assignedBuckets.length; b++) {
    const grp = assignedBuckets[b];
    const indices = grp.shapeIndices;
    const tasks = new Array<WorkerShapeTask>(indices.length);

    for (let i = 0; i < indices.length; i++) {
      const shapeIndex = indices[i];
      const sp = shapes[shapeIndex];
      const slice = binBytes.subarray(sp.byteOffset, sp.byteOffset + sp.byteLength);
      packedRle.set(slice, relOffset);
      tasks[i] = {
        shapeIndex,
        sx: sp.dims[0],
        sy: sp.dims[1],
        sz: sp.dims[2],
        voxelSize: sp.voxelSize,
        ox: sp.origin[0],
        oy: sp.origin[1],
        oz: sp.origin[2],
        relOffset,
        byteLength: slice.byteLength,
      };
      relOffset += slice.byteLength;
    }

    bucketTasks[b] = {
      bucketIdx: grp.bucketIdx,
      castShadow: grp.castShadow,
      tasks,
    };
  }

  return {
    buckets: bucketTasks,
    packedRle: packedRle.buffer,
    paletteLinear: paletteLinear.slice().buffer,
    chunkSize,
  };
}

function decodeAndMeshBucketsSync(
  groupedBuckets: GroupedSpatialBucket[],
  shapes: VoxelShapeSpec[],
  binBytes: Uint8Array,
  paletteLinear: Float32Array,
  chunkSize: number,
  onProgress?: (completed: number, total: number) => void
): WorkerBucketMeshResult {
  const total = shapes.length;
  const shapeResults = new Array<WorkerBucketShapeData>(total);
  const meshedBuckets: WorkerMeshedBucket[] = [];
  let completed = 0;

  for (let b = 0; b < groupedBuckets.length; b++) {
    const grp = groupedBuckets[b];
    const indices = grp.shapeIndices;

    resetGreedyScratch();

    for (let i = 0; i < indices.length; i++) {
      const shapeIndex = indices[i];
      const sp = shapes[shapeIndex];
      const [sx, sy, sz] = sp.dims;
      const { data, chunkSolidCount, totalSolid } = decodeRLEWithChunkCounts(
        binBytes,
        sp.byteOffset,
        sp.byteLength,
        sx,
        sy,
        sz,
        chunkSize
      );

      let bucketIdx = -1;
      let batchIndexStart = 0;
      let batchIndexCount = 0;

      if (totalSolid > 0) {
        const slice = appendGreedyVoxelToScratch(
          data,
          sx,
          sy,
          sz,
          paletteLinear,
          sp.voxelSize,
          sp.origin[0],
          sp.origin[1],
          sp.origin[2]
        );
        if (slice.vertexCount > 0 && slice.indexCount > 0) {
          bucketIdx = grp.bucketIdx;
          batchIndexStart = slice.indexStart;
          batchIndexCount = slice.indexCount;
        }
      }

      shapeResults[shapeIndex] = {
        shapeIndex,
        data,
        chunkSolidCount,
        totalSolid,
        bucketIdx,
        batchIndexStart,
        batchIndexCount,
      };
      completed++;
    }

    const rawBucket = takeGreedyScratchBucket();
    if (rawBucket) {
      meshedBuckets.push({
        bucketIdx: grp.bucketIdx,
        castShadow: grp.castShadow,
        positions: rawBucket.positions,
        normals: rawBucket.normals,
        colors: rawBucket.colors,
        indices: rawBucket.indices,
        vertexCount: rawBucket.vertexCount,
        indexCount: rawBucket.indexCount,
        bboxMin: rawBucket.bboxMin,
        bboxMax: rawBucket.bboxMax,
      });
    }

    onProgress?.(completed, total);
  }

  return { buckets: meshedBuckets, shapes: shapeResults };
}

export async function decodeAndMeshBucketsInWorkers(
  shapes: VoxelShapeSpec[],
  binBytes: Uint8Array,
  palette: [r: number, g: number, b: number, kind: number][],
  chunkSize: number,
  onProgress?: (completed: number, total: number) => void
): Promise<WorkerBucketMeshResult> {
  if (chunkSize <= 0) {
    throw new RangeError(`chunkSize must be > 0, got ${chunkSize}`);
  }
  const total = shapes.length;
  if (total === 0) return { buckets: [], shapes: [] };

  const paletteLinear = packPaletteLinearRGB(palette);
  const groupedBuckets = groupShapesIntoSpatialBuckets(shapes);

  const hardwareConcurrency =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4;
  const workerCount =
    typeof Worker !== 'undefined' ? Math.min(Math.max(2, hardwareConcurrency - 1), 8) : 0;

  if (workerCount === 0) {
    return decodeAndMeshBucketsSync(groupedBuckets, shapes, binBytes, paletteLinear, chunkSize, onProgress);
  }

  const activeWorkerCount = Math.min(workerCount, groupedBuckets.length);
  const workerAssignments = partitionSpatialBucketsLPT(groupedBuckets, activeWorkerCount);
  const workers: Worker[] = [];

  try {
    return await new Promise<WorkerBucketMeshResult>((resolve, reject) => {
      const bucketSlots = new Array<WorkerMeshedBucket | null>(SPATIAL_BUCKET_COUNT).fill(null);
      const shapeResults = new Array<WorkerBucketShapeData>(total);
      let completed = 0;
      let finishedWorkers = 0;
      let settled = false;

      const fail = (err: unknown): void => {
        if (settled) return;
        settled = true;
        reject(err instanceof Error ? err : new Error(String(err)));
      };

      for (let w = 0; w < activeWorkerCount; w++) {
        const worker = new Worker(new URL('./voxel.worker.ts', import.meta.url), {
          type: 'module',
        });
        workers.push(worker);

        worker.onmessage = (ev: MessageEvent<WorkerResponseMessage>): void => {
          if (settled) return;
          const msg = ev.data;
          if (msg.type === 'error') {
            fail(new Error(`Voxel worker failed: ${msg.message}`));
            return;
          }

          if (msg.bucket) {
            bucketSlots[msg.bucket.bucketIdx] = msg.bucket;
          }

          for (let i = 0; i < msg.shapes.length; i++) {
            const item = msg.shapes[i];
            shapeResults[item.shapeIndex] = item;
            completed++;
          }

          if (onProgress && msg.shapes.length > 0) {
            try {
              onProgress(completed, total);
            } catch (err) {
              fail(err);
              return;
            }
          }

          if (msg.done) {
            finishedWorkers++;
            if (finishedWorkers === activeWorkerCount) {
              if (completed !== total) {
                fail(new Error(`Voxel worker pool completed ${completed}/${total} shapes`));
                return;
              }
              const buckets: WorkerMeshedBucket[] = [];
              for (let b = 0; b < SPATIAL_BUCKET_COUNT; b++) {
                const mb = bucketSlots[b];
                if (mb) buckets.push(mb);
              }
              settled = true;
              resolve({ buckets, shapes: shapeResults });
            }
          }
        };

        worker.onerror = (ev: ErrorEvent): void => {
          fail(new Error(ev.message || 'Voxel worker runtime error'));
        };

        worker.onmessageerror = (): void => {
          fail(new Error('Voxel worker message deserialization failed'));
        };

        const req = packSpatialBucketsRequest(
          workerAssignments[w],
          shapes,
          binBytes,
          paletteLinear,
          chunkSize
        );
        worker.postMessage(req, [req.packedRle, req.paletteLinear]);
      }
    });
  } finally {
    for (let i = 0; i < workers.length; i++) {
      workers[i].terminate();
    }
  }
}
