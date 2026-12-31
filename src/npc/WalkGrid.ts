import type { DirtyBoundsXZ } from '../voxel/SparseChunkGrid';
import type { VoxelWorld } from '../voxel/VoxelWorld';

export const WALK_CELL_SIZE = 1.0;
export const WALK_CHUNK_CELLS = 16;
export const WALK_CHUNK_WORLD = WALK_CELL_SIZE * WALK_CHUNK_CELLS;
const CELLS_PER_CHUNK = WALK_CHUNK_CELLS * WALK_CHUNK_CELLS;

const MIN_WALKABLE_Y = -6.0;
const HEADROOM_CHECK_1 = 0.55;
const HEADROOM_CHECK_2 = 1.25;
const HEADROOM_CHECK_3 = 1.85;
const DISTINCT_LAYER_GAP = 2.2;
const REBUILD_CHUNKS_PER_FRAME = 2;

export interface WalkChunk {
  cx: number;
  cz: number;
  key: string;
  lowY: Float32Array;
  highY: Float32Array;
  dirty: boolean;
}

function walkChunkKey(cx: number, cz: number): string {
  return `${cx},${cz}`;
}

export class WalkGrid {
  private readonly voxelWorld: VoxelWorld;
  private chunks = new Map<string, WalkChunk>();
  private dirtyQueue: WalkChunk[] = [];
  private scratchTops: number[] = [];

  constructor(voxelWorld: VoxelWorld) {
    this.voxelWorld = voxelWorld;
  }

  public getBuiltChunkCount(): number {
    return this.chunks.size;
  }

  public getDirtyChunkCount(): number {
    return this.dirtyQueue.length;
  }

  public markRegionDirty(bounds: DirtyBoundsXZ): void {
    const cx0 = Math.floor((bounds.minX - WALK_CELL_SIZE) / WALK_CHUNK_WORLD);
    const cx1 = Math.floor((bounds.maxX + WALK_CELL_SIZE) / WALK_CHUNK_WORLD);
    const cz0 = Math.floor((bounds.minZ - WALK_CELL_SIZE) / WALK_CHUNK_WORLD);
    const cz1 = Math.floor((bounds.maxZ + WALK_CELL_SIZE) / WALK_CHUNK_WORLD);

    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const chunk = this.chunks.get(walkChunkKey(cx, cz));
        if (!chunk || chunk.dirty) continue;
        chunk.dirty = true;
        this.dirtyQueue.push(chunk);
      }
    }
  }

  public invalidateAll(): void {
    this.dirtyQueue.length = 0;
    for (const chunk of this.chunks.values()) {
      chunk.dirty = true;
      this.dirtyQueue.push(chunk);
    }
  }

  public stepRebuildBudget(): void {
    let rebuilt = 0;
    while (this.dirtyQueue.length > 0 && rebuilt < REBUILD_CHUNKS_PER_FRAME) {
      const chunk = this.dirtyQueue.shift()!;
      if (!chunk.dirty) continue;
      this.rebuildChunk(chunk);
      rebuilt++;
    }
  }

  private getOrBuildChunk(cx: number, cz: number): WalkChunk {
    const key = walkChunkKey(cx, cz);
    let chunk = this.chunks.get(key);
    if (!chunk) {
      chunk = {
        cx,
        cz,
        key,
        lowY: new Float32Array(CELLS_PER_CHUNK),
        highY: new Float32Array(CELLS_PER_CHUNK),
        dirty: true,
      };
      this.chunks.set(key, chunk);
      this.rebuildChunk(chunk);
      return chunk;
    }
    if (chunk.dirty) {
      this.rebuildChunk(chunk);
    }
    return chunk;
  }

  private rebuildChunk(chunk: WalkChunk): void {
    chunk.dirty = false;
    const baseX = chunk.cx * WALK_CHUNK_WORLD;
    const baseZ = chunk.cz * WALK_CHUNK_WORLD;
    const tops = this.scratchTops;
    const world = this.voxelWorld;

    for (let lx = 0; lx < WALK_CHUNK_CELLS; lx++) {
      const wx = baseX + (lx + 0.5) * WALK_CELL_SIZE;
      const rowOff = lx * WALK_CHUNK_CELLS;
      for (let lz = 0; lz < WALK_CHUNK_CELLS; lz++) {
        const wz = baseZ + (lz + 0.5) * WALK_CELL_SIZE;
        const idx = rowOff + lz;

        world.collectWalkableTopsAt(wx, wz, tops);
        let bestLow = NaN;
        let bestHigh = NaN;

        for (let i = 0; i < tops.length; i++) {
          const y = tops[i];
          if (y < MIN_WALKABLE_Y) continue;
          if (
            world.isSolidStaticAt(wx, y + HEADROOM_CHECK_1, wz) ||
            world.isSolidStaticAt(wx, y + HEADROOM_CHECK_2, wz) ||
            world.isSolidStaticAt(wx, y + HEADROOM_CHECK_3, wz)
          ) {
            continue;
          }
          if (Number.isNaN(bestLow) || y < bestLow) {
            bestLow = y;
          }
          if (Number.isNaN(bestHigh) || y > bestHigh) {
            bestHigh = y;
          }
        }

        chunk.lowY[idx] = bestLow;
        chunk.highY[idx] =
          !Number.isNaN(bestHigh) && !Number.isNaN(bestLow) && bestHigh - bestLow >= DISTINCT_LAYER_GAP
            ? bestHigh
            : NaN;
      }
    }
  }

  public querySurfaceNear(
    wx: number,
    wz: number,
    refY: number,
    maxStepUp = 1.4,
    maxStepDown = 2.2
  ): number {
    const gx = Math.floor(wx / WALK_CELL_SIZE);
    const gz = Math.floor(wz / WALK_CELL_SIZE);
    const cx = Math.floor(gx / WALK_CHUNK_CELLS);
    const cz = Math.floor(gz / WALK_CHUNK_CELLS);
    const lx = ((gx % WALK_CHUNK_CELLS) + WALK_CHUNK_CELLS) % WALK_CHUNK_CELLS;
    const lz = ((gz % WALK_CHUNK_CELLS) + WALK_CHUNK_CELLS) % WALK_CHUNK_CELLS;

    const chunk = this.getOrBuildChunk(cx, cz);
    const idx = lx * WALK_CHUNK_CELLS + lz;

    const lo = chunk.lowY[idx];
    const hi = chunk.highY[idx];
    let best = NaN;
    let bestDist = Infinity;

    if (!Number.isNaN(lo)) {
      const diff = lo - refY;
      if (diff <= maxStepUp && diff >= -maxStepDown) {
        const d = Math.abs(diff);
        if (d < bestDist) {
          bestDist = d;
          best = lo;
        }
      }
    }
    if (!Number.isNaN(hi)) {
      const diff = hi - refY;
      if (diff <= maxStepUp && diff >= -maxStepDown) {
        const d = Math.abs(diff);
        if (d < bestDist) {
          best = hi;
        }
      }
    }
    return best;
  }

  public queryHighestSurface(wx: number, wz: number): number {
    const gx = Math.floor(wx / WALK_CELL_SIZE);
    const gz = Math.floor(wz / WALK_CELL_SIZE);
    const cx = Math.floor(gx / WALK_CHUNK_CELLS);
    const cz = Math.floor(gz / WALK_CHUNK_CELLS);
    const lx = ((gx % WALK_CHUNK_CELLS) + WALK_CHUNK_CELLS) % WALK_CHUNK_CELLS;
    const lz = ((gz % WALK_CHUNK_CELLS) + WALK_CHUNK_CELLS) % WALK_CHUNK_CELLS;

    const chunk = this.getOrBuildChunk(cx, cz);
    const idx = lx * WALK_CHUNK_CELLS + lz;
    return !Number.isNaN(chunk.highY[idx]) ? chunk.highY[idx] : chunk.lowY[idx];
  }
}
