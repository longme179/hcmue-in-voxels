export interface VoxelShapeSpec {
  id: string;
  source: 'campus' | 'neighbor' | 'terrain';
  isTerrain?: boolean;
  voxelSize: number;
  origin: [number, number, number];
  dims: [number, number, number];
  solidCount: number;
  byteOffset: number;
  byteLength: number;
}

export interface VoxelManifest {
  version: number;
  binHash?: string;
  campusShift?: [number, number];
  islandRx: number;
  islandRy: number;
  palette: [r: number, g: number, b: number, kind: number][];
  totalSolidVoxels: number;
  shapes: VoxelShapeSpec[];
}

export interface DetachedVoxelIsland {
  dims: [number, number, number];
  localOrigin: [number, number, number];
  data: Uint8Array;
  solidCount: number;
}
