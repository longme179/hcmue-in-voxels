import type { GreedyMeshRawData } from './VoxelGreedyRaw';
import { packPaletteLinearRGB } from './VoxelGreedyRaw';
import type { DetachedVoxelIsland } from './VoxelTypes';
import type {
  AnyWorkerResponse,
  RuntimePaletteId,
  WorkerBfsConnectivityResponse,
} from './voxel.worker';

export interface RuntimeBfsResult {
  updatedData: Uint8Array;
  updatedChunkSolidCount: Uint32Array;
  removedSolidCount: number;
  dirtyChunkIndices: number[];
  islands: DetachedVoxelIsland[];
  looseVoxelQuadruples: number[];
}

export interface RuntimeWorkerStats {
  workerCount: number;
  remeshDispatched: number;
  remeshCompleted: number;
  bfsDispatched: number;
  bfsCompleted: number;
  inFlightJobs: number;
}

type PendingJob =
  | { kind: 'remesh'; workerIdx: number; onDone: (raw: GreedyMeshRawData | null) => void }
  | { kind: 'bfs'; workerIdx: number; onDone: (res: RuntimeBfsResult | null) => void };

export class RuntimeWorkerPool {
  private workers: Worker[] = [];
  private workerLoads: number[] = [];
  private pending = new Map<number, PendingJob>();
  private nextJobId = 1;
  private manifestPalette: Float32Array | null = null;
  private buildPalette: Float32Array | null = null;
  private initialized = false;
  private disposed = false;

  private remeshDispatched = 0;
  private remeshCompleted = 0;
  private bfsDispatched = 0;
  private bfsCompleted = 0;

  public configurePalettes(
    manifestPal: [r: number, g: number, b: number, kind: number][],
    buildPal: [r: number, g: number, b: number, kind: number][]
  ): void {
    this.manifestPalette = packPaletteLinearRGB(manifestPal);
    this.buildPalette = packPaletteLinearRGB(buildPal);
    if (this.initialized) {
      this.broadcastPalettes();
    }
  }

  public isAvailable(): boolean {
    return !this.disposed && typeof Worker !== 'undefined' && this.manifestPalette !== null && this.buildPalette !== null;
  }

  private ensureWorkers(): boolean {
    if (!this.isAvailable()) return false;
    if (this.initialized) return this.workers.length > 0;
    this.initialized = true;

    const cores =
      typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
        ? navigator.hardwareConcurrency
        : 4;
    const count = Math.min(3, Math.max(2, Math.floor(cores / 2)));

    try {
      for (let i = 0; i < count; i++) {
        const w = new Worker(new URL('./voxel.worker.ts', import.meta.url), { type: 'module' });
        const workerIdx = i;
        w.onmessage = (ev: MessageEvent<AnyWorkerResponse>) => this.handleMessage(workerIdx, ev.data);
        w.onerror = () => this.failWorkerJobs(workerIdx);
        this.workers.push(w);
        this.workerLoads.push(0);
      }
      this.broadcastPalettes();
      return true;
    } catch {
      this.dispose();
      return false;
    }
  }

  private broadcastPalettes(): void {
    if (!this.manifestPalette || !this.buildPalette) return;
    for (let i = 0; i < this.workers.length; i++) {
      const mBuf = this.manifestPalette.slice().buffer;
      const bBuf = this.buildPalette.slice().buffer;
      this.workers[i].postMessage(
        { kind: 'init_palettes', manifestPalette: mBuf, buildPalette: bBuf },
        [mBuf, bBuf]
      );
    }
  }

  private pickLeastBusyWorker(): number {
    let bestIdx = 0;
    let bestLoad = this.workerLoads[0];
    for (let i = 1; i < this.workerLoads.length; i++) {
      if (this.workerLoads[i] < bestLoad) {
        bestLoad = this.workerLoads[i];
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private handleMessage(_workerIdx: number, msg: AnyWorkerResponse): void {
    if (!('kind' in msg)) return;
    const job = this.pending.get(msg.jobId);
    if (!job) return;
    this.pending.delete(msg.jobId);
    if (this.workerLoads[job.workerIdx] > 0) {
      this.workerLoads[job.workerIdx]--;
    }

    if (msg.kind === 'runtime_error') {
      job.onDone(null);
      return;
    }

    if (msg.kind === 'remesh_result' && job.kind === 'remesh') {
      this.remeshCompleted++;
      job.onDone(msg.raw);
      return;
    }

    if (msg.kind === 'bfs_result' && job.kind === 'bfs') {
      this.bfsCompleted++;
      const res: WorkerBfsConnectivityResponse = msg;
      job.onDone({
        updatedData: new Uint8Array(res.updatedData),
        updatedChunkSolidCount: new Uint32Array(res.updatedChunkSolidCount),
        removedSolidCount: res.removedSolidCount,
        dirtyChunkIndices: res.dirtyChunkIndices,
        islands: res.islands,
        looseVoxelQuadruples: res.looseVoxelQuadruples,
      });
    }
  }

  private failWorkerJobs(workerIdx: number): void {
    for (const [id, job] of [...this.pending.entries()]) {
      if (job.workerIdx !== workerIdx) continue;
      this.pending.delete(id);
      job.onDone(null);
    }
    this.workerLoads[workerIdx] = 0;
  }

  public dispatchSubChunkRemesh(
    srcData: Uint8Array,
    sx: number,
    sy: number,
    sz: number,
    voxelSize: number,
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    paletteId: RuntimePaletteId,
    onDone: (raw: GreedyMeshRawData | null) => void
  ): boolean {
    if (!this.ensureWorkers()) return false;

    const cx1 = Math.min(sx, x1);
    const cy1 = Math.min(sy, y1);
    const cz1 = Math.min(sz, z1);
    const pMinX = Math.max(0, x0 - 1);
    const pMaxX = Math.min(sx, cx1 + 1);
    const pMinY = Math.max(0, y0 - 1);
    const pMaxY = Math.min(sy, cy1 + 1);
    const pMinZ = Math.max(0, z0 - 1);
    const pMaxZ = Math.min(sz, cz1 + 1);

    const pSx = pMaxX - pMinX;
    const pSy = pMaxY - pMinY;
    const pSz = pMaxZ - pMinZ;
    if (pSx <= 0 || pSy <= 0 || pSz <= 0) return false;

    const padded = new Uint8Array(pSx * pSy * pSz);
    const srcStrideY = sz;
    const srcStrideX = sy * sz;
    const dstStrideY = pSz;
    const dstStrideX = pSy * pSz;

    for (let x = pMinX; x < pMaxX; x++) {
      const srcX = x * srcStrideX;
      const dstX = (x - pMinX) * dstStrideX;
      for (let y = pMinY; y < pMaxY; y++) {
        const srcRow = srcX + y * srcStrideY + pMinZ;
        const dstRow = dstX + (y - pMinY) * dstStrideY;
        padded.set(srcData.subarray(srcRow, srcRow + pSz), dstRow);
      }
    }

    const workerIdx = this.pickLeastBusyWorker();
    const jobId = this.nextJobId++;
    this.workerLoads[workerIdx]++;
    this.remeshDispatched++;
    this.pending.set(jobId, { kind: 'remesh', workerIdx, onDone });

    this.workers[workerIdx].postMessage(
      {
        kind: 'remesh_chunk',
        jobId,
        data: padded.buffer,
        sx: pSx,
        sy: pSy,
        sz: pSz,
        voxelSize,
        subMinX: x0 - pMinX,
        subMinY: y0 - pMinY,
        subMinZ: z0 - pMinZ,
        subMaxX: cx1 - pMinX,
        subMaxY: cy1 - pMinY,
        subMaxZ: cz1 - pMinZ,
        offsetX: pMinX * voxelSize,
        offsetY: pMinY * voxelSize,
        offsetZ: pMinZ * voxelSize,
        paletteId,
      },
      [padded.buffer]
    );
    return true;
  }

  public dispatchConnectivity(
    data: Uint8Array,
    chunkSolidCount: Uint32Array,
    sx: number,
    sy: number,
    sz: number,
    chunkSize: number,
    anchorLayers: number,
    minIslandVoxels: number,
    isMirror: boolean,
    totalSolidHint: number,
    onDone: (res: RuntimeBfsResult | null) => void
  ): boolean {
    if (!this.ensureWorkers()) return false;

    const dataCopy = data.slice();
    const countsCopy = chunkSolidCount.slice();
    const workerIdx = this.pickLeastBusyWorker();
    const jobId = this.nextJobId++;
    this.workerLoads[workerIdx]++;
    this.bfsDispatched++;
    this.pending.set(jobId, { kind: 'bfs', workerIdx, onDone });

    this.workers[workerIdx].postMessage(
      {
        kind: 'bfs_connectivity',
        jobId,
        data: dataCopy.buffer,
        chunkSolidCount: countsCopy.buffer,
        sx,
        sy,
        sz,
        chunkSize,
        anchorLayers,
        minIslandVoxels,
        isMirror,
        totalSolidHint,
      },
      [dataCopy.buffer, countsCopy.buffer]
    );
    return true;
  }

  public getStats(): RuntimeWorkerStats {
    return {
      workerCount: this.workers.length,
      remeshDispatched: this.remeshDispatched,
      remeshCompleted: this.remeshCompleted,
      bfsDispatched: this.bfsDispatched,
      bfsCompleted: this.bfsCompleted,
      inFlightJobs: this.pending.size,
    };
  }

  public dispose(): void {
    this.disposed = true;
    for (const w of this.workers) {
      w.terminate();
    }
    this.workers = [];
    this.workerLoads = [];
    this.pending.clear();
  }
}
