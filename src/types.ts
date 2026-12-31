export type ToolId =
  | 'hand'
  | 'throw'
  | 'meteor'
  | 'tornado'
  | 'purple'
  | 'laser'
  | 'incursion'
  | 'build'
  | 'npc';

export type ProjectileKind = 'breacher' | 'boulder' | 'wreckingball' | 'container' | 'bowling';

export type BuildMode = 'place' | 'erase';
export type BuildBrushSize = 1 | 2 | 4;
export type BuildMaterialId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface BuildMaterialDef {
  id: BuildMaterialId;
  name: string;
  hex: string;
  rgb: [number, number, number];
}

export const BUILD_MATERIALS: readonly BuildMaterialDef[] = [
  { id: 1, name: 'Concrete', hex: '#d8d6d0', rgb: [216, 214, 208] },
  { id: 2, name: 'Brick', hex: '#ba523e', rgb: [186, 82, 62] },
  { id: 3, name: 'Wood', hex: '#a87644', rgb: [168, 118, 68] },
  { id: 4, name: 'Glass', hex: '#86cae8', rgb: [134, 202, 232] },
  { id: 5, name: 'Steel', hex: '#4c5666', rgb: [76, 86, 102] },
  { id: 6, name: 'Grass', hex: '#66a24a', rgb: [102, 162, 74] },
  { id: 7, name: 'Gold', hex: '#eeba38', rgb: [238, 186, 56] },
  { id: 8, name: 'Neon', hex: '#38e0f8', rgb: [56, 224, 248] },
];

export type NpcSpawnBatch = 1 | 5 | 20;

export type CameraMode = 'orbit' | 'drone';

export type LightingMode = 'day' | 'sunset' | 'night';

export type QualityPreset = 'high' | 'medium' | 'low';

export type TimeScale = 0 | 0.2 | 0.5 | 1;

export interface CameraPreset {
  id: string;
  label: string;
  pos: [number, number, number];
  target: [number, number, number];
}

export interface LoadProgress {
  fraction: number;
  status: string;
  detail: string;
}
