export type ToolId =
  | 'hand'
  | 'throw'
  | 'meteor'
  | 'tornado'
  | 'purple'
  | 'laserc4'
  | 'incursion';

export type ProjectileKind = 'breacher' | 'boulder' | 'wreckingball' | 'container' | 'bowling';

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
