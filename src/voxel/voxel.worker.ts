import {
  appendGreedyVoxelToScratch,
  buildGreedyVoxelRaw,
  decodeRLEWithChunkCounts,
  resetGreedyScratch,
  takeGreedyScratchBucket,
  type GreedyMeshRawData,
} from './VoxelGreedyRaw';
import { extractDisconnectedVoxelIslands } from './VoxelConnectivity';
import type { DetachedVoxelIsland } from './VoxelTypes';
import type {
  WorkerBucketShapeData,
  WorkerBucketsRequest,
  WorkerMeshedBucket,
  WorkerResponseMessage,
} from './VoxelWorkerPool';

export type RuntimePaletteId = 'manifest' | 'build';

export interface WorkerInitPalettesRequest {
  kind: 'init_palettes';
  manifestPalette: ArrayBuffer;
  buildPalette: ArrayBuffer;
}

export interface WorkerRemeshChunkRequest {
  kind: 'remesh_chunk';
  jobId: number;
  data: ArrayBuffer;
  sx: number;
  sy: number;
  sz: number;
  voxelSize: number;
  subMinX: number;
  subMinY: number;
  subMinZ: number;
  subMaxX: number;
  subMaxY: number;
  subMaxZ: number;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  paletteId: RuntimePaletteId;
}

export interface WorkerBfsConnectivityRequest {
  kind: 'bfs_connectivity';
  jobId: number;
  data: ArrayBuffer;
  chunkSolidCount: ArrayBuffer;
  sx: number;
  sy: number;
  sz: number;
  chunkSize: number;
  anchorLayers: number;
  minIslandVoxels: number;
  isMirror: boolean;
  totalSolidHint: number;
}

export type AnyWorkerRequest =
  | WorkerBucketsRequest
  | WorkerInitPalettesRequest
  | WorkerRemeshChunkRequest
  | WorkerBfsConnectivityRequest;

export interface WorkerRemeshChunkResponse {
  kind: 'remesh_result';
  jobId: number;
  raw: GreedyMeshRawData | null;
}

export interface WorkerBfsConnectivityResponse {
  kind: 'bfs_result';
  jobId: number;
  updatedData: ArrayBuffer;
  updatedChunkSolidCount: ArrayBuffer;
  removedSolidCount: number;
  dirtyChunkIndices: number[];
  islands: DetachedVoxelIsland[];
  looseVoxelQuadruples: number[];
}

export interface WorkerRuntimeErrorResponse {
  kind: 'runtime_error';
  jobId: number;
  message: string;
}

export type AnyWorkerResponse =
  | WorkerResponseMessage
  | WorkerRemeshChunkResponse
  | WorkerBfsConnectivityResponse
  | WorkerRuntimeErrorResponse;

interface VoxelWorkerScope {
  onmessage: ((ev: MessageEvent<AnyWorkerRequest>) => void) | null;
  postMessage(message: AnyWorkerResponse, transfer?: Transferable[]): void;
}

const workerScope = self as unknown as VoxelWorkerScope;

let manifestPaletteLinear: Float32Array | null = null;
let buildPaletteLinear: Float32Array | null = null;

function collectBucketTransfers(
  bucket: WorkerMeshedBucket | null,
  shapes: WorkerBucketShapeData[]
): Transferable[] {
  const transfers: Transferable[] = [];
  if (bucket) {
    transfers.push(
      bucket.positions.buffer,
      bucket.normals.buffer,
      bucket.colors.buffer,
      bucket.indices.buffer
    );
  }
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i];
    transfers.push(s.data.buffer, s.chunkSolidCount.buffer);
  }
  return transfers;
}

function handleStartupBuckets(req: WorkerBucketsRequest): void {
  const { buckets, packedRle, paletteLinear: paletteBuf, chunkSize } = req;
  const rleBytes = new Uint8Array(packedRle);
  const paletteLinear = new Float32Array(paletteBuf);

  if (buckets.length === 0) {
    workerScope.postMessage({ type: 'bucket', bucket: null, shapes: [], done: true });
    return;
  }

  for (let b = 0; b < buckets.length; b++) {
    const bucketTask = buckets[b];
    const tasks = bucketTask.tasks;
    const bucketShapes = new Array<WorkerBucketShapeData>(tasks.length);

    let bucketCells = 0;
    for (let i = 0; i < tasks.length; i++) {
      bucketCells += tasks[i].sx * tasks[i].sy * tasks[i].sz;
    }
    resetGreedyScratch(Math.min(1310720, Math.max(65536, (bucketCells * 0.36) | 0)));

    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i];
      const { data, chunkSolidCount, totalSolid } = decodeRLEWithChunkCounts(
        rleBytes,
        task.relOffset,
        task.byteLength,
        task.sx,
        task.sy,
        task.sz,
        chunkSize
      );

      let bucketIdx = -1;
      let batchIndexStart = 0;
      let batchIndexCount = 0;

      if (totalSolid > 0) {
        const slice = appendGreedyVoxelToScratch(
          data,
          task.sx,
          task.sy,
          task.sz,
          paletteLinear,
          task.voxelSize,
          task.ox,
          task.oy,
          task.oz
        );
        if (slice.vertexCount > 0 && slice.indexCount > 0) {
          bucketIdx = bucketTask.bucketIdx;
          batchIndexStart = slice.indexStart;
          batchIndexCount = slice.indexCount;
        }
      }

      bucketShapes[i] = {
        shapeIndex: task.shapeIndex,
        data,
        chunkSolidCount,
        totalSolid,
        bucketIdx,
        batchIndexStart,
        batchIndexCount,
      };
    }

    const rawBucket = takeGreedyScratchBucket();
    const meshedBucket: WorkerMeshedBucket | null = rawBucket
      ? {
          bucketIdx: bucketTask.bucketIdx,
          castShadow: bucketTask.castShadow,
          positions: rawBucket.positions,
          normals: rawBucket.normals,
          colors: rawBucket.colors,
          indices: rawBucket.indices,
          vertexCount: rawBucket.vertexCount,
          indexCount: rawBucket.indexCount,
          bboxMin: rawBucket.bboxMin,
          bboxMax: rawBucket.bboxMax,
        }
      : null;

    const isLast = b === buckets.length - 1;
    workerScope.postMessage(
      { type: 'bucket', bucket: meshedBucket, shapes: bucketShapes, done: isLast },
      collectBucketTransfers(meshedBucket, bucketShapes)
    );
  }
}

function handleRemeshChunk(req: WorkerRemeshChunkRequest): void {
  const pal = req.paletteId === 'build' ? buildPaletteLinear : manifestPaletteLinear;
  if (!pal) {
    workerScope.postMessage({
      kind: 'runtime_error',
      jobId: req.jobId,
      message: `Palette '${req.paletteId}' not initialized in worker`,
    });
    return;
  }

  const raw = buildGreedyVoxelRaw(
    new Uint8Array(req.data),
    req.sx,
    req.sy,
    req.sz,
    pal,
    req.voxelSize,
    req.subMinX,
    req.subMinY,
    req.subMinZ,
    req.subMaxX,
    req.subMaxY,
    req.subMaxZ,
    req.offsetX,
    req.offsetY,
    req.offsetZ
  );

  const transfers: Transferable[] = raw
    ? [raw.positions.buffer, raw.normals.buffer, raw.colors.buffer, raw.indices.buffer]
    : [];
  workerScope.postMessage({ kind: 'remesh_result', jobId: req.jobId, raw }, transfers);
}

function handleBfsConnectivity(req: WorkerBfsConnectivityRequest): void {
  const data = new Uint8Array(req.data);
  const chunkSolidCount = new Uint32Array(req.chunkSolidCount);
  const res = extractDisconnectedVoxelIslands(
    data,
    req.sx,
    req.sy,
    req.sz,
    req.chunkSize,
    req.anchorLayers,
    req.minIslandVoxels,
    req.isMirror,
    req.totalSolidHint,
    chunkSolidCount
  );

  const transfers: Transferable[] = [data.buffer, chunkSolidCount.buffer];
  for (let i = 0; i < res.islands.length; i++) {
    transfers.push(res.islands[i].data.buffer);
  }

  workerScope.postMessage(
    {
      kind: 'bfs_result',
      jobId: req.jobId,
      updatedData: data.buffer,
      updatedChunkSolidCount: chunkSolidCount.buffer,
      removedSolidCount: res.removedSolidCount,
      dirtyChunkIndices: Array.from(res.dirtyChunkIndices),
      islands: res.islands,
      looseVoxelQuadruples: res.looseVoxelQuadruples,
    },
    transfers
  );
}

workerScope.onmessage = (ev: MessageEvent<AnyWorkerRequest>): void => {
  const req = ev.data;
  if ('kind' in req) {
    try {
      if (req.kind === 'init_palettes') {
        manifestPaletteLinear = new Float32Array(req.manifestPalette);
        buildPaletteLinear = new Float32Array(req.buildPalette);
      } else if (req.kind === 'remesh_chunk') {
        handleRemeshChunk(req);
      } else if (req.kind === 'bfs_connectivity') {
        handleBfsConnectivity(req);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const jobId = 'jobId' in req ? req.jobId : -1;
      workerScope.postMessage({ kind: 'runtime_error', jobId, message });
    }
    return;
  }

  try {
    handleStartupBuckets(req);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({ type: 'error', message });
  }
};
