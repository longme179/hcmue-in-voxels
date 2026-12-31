import { BUILD_CHUNK_WORLD_SIZE, BUILD_PALETTE, type SparseChunkGrid } from './SparseChunkGrid';
import type { StaticVoxelObject } from './VoxelWorld';

export const UNIFIED_CHUNK_WORLD = BUILD_CHUNK_WORLD_SIZE;
const INV_UNIFIED_CHUNK_WORLD = 1 / UNIFIED_CHUNK_WORLD;
const NEIGHBOR_DIRS: readonly [number, number, number][] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

export interface UnifiedChunkCell {
  key: string;
  cx: number;
  cy: number;
  cz: number;
  staticShapes: StaticVoxelObject[];
}

export interface UnifiedVoxelSample {
  solid: true;
  paletteIndex: number;
  rgb: [number, number, number];
  source: 'user' | 'campus';
  voxelSize: number;
  staticObj?: StaticVoxelObject;
}

export interface UnifiedGridStats {
  unifiedChunkCount: number;
  indexedStaticShapes: number;
  userChunkCount: number;
  userSolidVoxels: number;
  campusSolidVoxels: number;
}

function cellKey(cx: number, cy: number, cz: number): string {
  return `${cx},${cy},${cz}`;
}

export class UnifiedVoxelGrid {
  private cells = new Map<string, UnifiedChunkCell>();
  private indexedShapes: StaticVoxelObject[] = [];
  private queryStamp = 0;

  constructor(
    private readonly sparseGrid: SparseChunkGrid,
    private readonly getPalette: () => [r: number, g: number, b: number, kind: number][]
  ) {}

  public rebuildStaticIndex(staticObjects: StaticVoxelObject[]): void {
    this.cells.clear();
    this.indexedShapes = staticObjects;

    for (let i = 0; i < staticObjects.length; i++) {
      const obj = staticObjects[i];
      const cx0 = Math.floor(obj.minX * INV_UNIFIED_CHUNK_WORLD);
      const cx1 = Math.floor(obj.maxX * INV_UNIFIED_CHUNK_WORLD);
      const cy0 = Math.floor(obj.minY * INV_UNIFIED_CHUNK_WORLD);
      const cy1 = Math.floor(obj.maxY * INV_UNIFIED_CHUNK_WORLD);
      const cz0 = Math.floor(obj.minZ * INV_UNIFIED_CHUNK_WORLD);
      const cz1 = Math.floor(obj.maxZ * INV_UNIFIED_CHUNK_WORLD);

      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          for (let cz = cz0; cz <= cz1; cz++) {
            const key = cellKey(cx, cy, cz);
            let cell = this.cells.get(key);
            if (!cell) {
              cell = { key, cx, cy, cz, staticShapes: [] };
              this.cells.set(key, cell);
            }
            cell.staticShapes.push(obj);
          }
        }
      }
    }
  }

  public getChunkCellAt(wx: number, wy: number, wz: number): UnifiedChunkCell | undefined {
    const cx = Math.floor(wx * INV_UNIFIED_CHUNK_WORLD);
    const cy = Math.floor(wy * INV_UNIFIED_CHUNK_WORLD);
    const cz = Math.floor(wz * INV_UNIFIED_CHUNK_WORLD);
    return this.cells.get(cellKey(cx, cy, cz));
  }

  public collectStaticShapesInAABB(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    out: StaticVoxelObject[]
  ): number {
    out.length = 0;
    const cx0 = Math.floor(minX * INV_UNIFIED_CHUNK_WORLD);
    const cx1 = Math.floor(maxX * INV_UNIFIED_CHUNK_WORLD);
    const cy0 = Math.floor(minY * INV_UNIFIED_CHUNK_WORLD);
    const cy1 = Math.floor(maxY * INV_UNIFIED_CHUNK_WORLD);
    const cz0 = Math.floor(minZ * INV_UNIFIED_CHUNK_WORLD);
    const cz1 = Math.floor(maxZ * INV_UNIFIED_CHUNK_WORLD);

    const stamp = ++this.queryStamp;
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cz = cz0; cz <= cz1; cz++) {
          const cell = this.cells.get(cellKey(cx, cy, cz));
          if (!cell) continue;
          const shapes = cell.staticShapes;
          for (let i = 0; i < shapes.length; i++) {
            const obj = shapes[i];
            if (obj.unifiedQueryStamp === stamp || obj.solidCount <= 0) continue;
            obj.unifiedQueryStamp = stamp;
            if (
              maxX < obj.minX || minX > obj.maxX ||
              maxY < obj.minY || minY > obj.maxY ||
              maxZ < obj.minZ || minZ > obj.maxZ
            ) {
              continue;
            }
            out.push(obj);
          }
        }
      }
    }
    return out.length;
  }

  public getVoxelAt(wx: number, wy: number, wz: number): UnifiedVoxelSample | null {
    const [uvx, uvy, uvz] = this.sparseGrid.worldToVoxel(wx, wy, wz);
    const userMat = this.sparseGrid.getVoxel(uvx, uvy, uvz);
    if (userMat !== 0) {
      const pal = BUILD_PALETTE[userMat] ?? [216, 214, 208, 0];
      return {
        solid: true,
        paletteIndex: userMat,
        rgb: [pal[0], pal[1], pal[2]],
        source: 'user',
        voxelSize: 0.38,
      };
    }

    const cell = this.getChunkCellAt(wx, wy, wz);
    if (!cell) return null;
    const shapes = cell.staticShapes;
    const palette = this.getPalette();

    for (let i = 0; i < shapes.length; i++) {
      const obj = shapes[i];
      if (
        obj.solidCount <= 0 ||
        wx < obj.minX || wx >= obj.maxX ||
        wy < obj.minY || wy >= obj.maxY ||
        wz < obj.minZ || wz >= obj.maxZ
      ) {
        continue;
      }
      const vx = ((wx - obj.minX) * obj.invVoxelSize) | 0;
      const vy = ((wy - obj.minY) * obj.invVoxelSize) | 0;
      const vz = ((wz - obj.minZ) * obj.invVoxelSize) | 0;
      if (vx < 0 || vx >= obj.sx || vy < 0 || vy >= obj.sy || vz < 0 || vz >= obj.sz) continue;
      const pid = obj.data[(vx * obj.sy + vy) * obj.sz + vz];
      if (pid !== 0) {
        const pal = palette[pid] ?? [180, 175, 168, 0];
        return {
          solid: true,
          paletteIndex: pid,
          rgb: [pal[0], pal[1], pal[2]],
          source: 'campus',
          voxelSize: obj.voxelSize,
          staticObj: obj,
        };
      }
    }
    return null;
  }

  public forEachNeighbor6(
    wx: number,
    wy: number,
    wz: number,
    step: number,
    cb: (nx: number, ny: number, nz: number, sample: UnifiedVoxelSample | null) => void
  ): void {
    for (let i = 0; i < NEIGHBOR_DIRS.length; i++) {
      const [dx, dy, dz] = NEIGHBOR_DIRS[i];
      const nx = wx + dx * step;
      const ny = wy + dy * step;
      const nz = wz + dz * step;
      cb(nx, ny, nz, this.getVoxelAt(nx, ny, nz));
    }
  }

  public getStats(): UnifiedGridStats {
    let campusSolidVoxels = 0;
    for (let i = 0; i < this.indexedShapes.length; i++) {
      campusSolidVoxels += this.indexedShapes[i].solidCount;
    }
    return {
      unifiedChunkCount: this.cells.size,
      indexedStaticShapes: this.indexedShapes.length,
      userChunkCount: this.sparseGrid.getActiveChunkCount(),
      userSolidVoxels: this.sparseGrid.getTotalSolidCount(),
      campusSolidVoxels,
    };
  }
}
