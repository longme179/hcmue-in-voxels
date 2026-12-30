import {
  appendGreedyVoxelToScratch,
  decodeRLEWithChunkCounts,
  resetGreedyScratch,
  takeGreedyScratchBucket,
} from './VoxelGreedyRaw';
import type {
  WorkerBucketShapeData,
  WorkerBucketsRequest,
  WorkerMeshedBucket,
  WorkerResponseMessage,
} from './VoxelWorkerPool';

interface VoxelWorkerScope {
  onmessage: ((ev: MessageEvent<WorkerBucketsRequest>) => void) | null;
  postMessage(message: WorkerResponseMessage, transfer?: Transferable[]): void;
}

const workerScope = self as unknown as VoxelWorkerScope;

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

workerScope.onmessage = (ev: MessageEvent<WorkerBucketsRequest>): void => {
  try {
    const { buckets, packedRle, paletteLinear: paletteBuf, chunkSize } = ev.data;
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
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({ type: 'error', message });
  }
};
