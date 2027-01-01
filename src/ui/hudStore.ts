import { signal, type Signal } from '@preact/signals';
import type { IncursionState } from '../tools/ToolManager';
import type {
  BuildBrushSize,
  BuildMaterialId,
  BuildMode,
  CameraMode,
  LightingMode,
  NpcSpawnBatch,
  ProjectileKind,
  QualityPreset,
  TimeScale,
  ToolId,
} from '../types';

export type DeckTab = 'all' | 'powers' | 'create';

export interface HudStore {
  activeTool: Signal<ToolId>;
  deckTab: Signal<DeckTab>;
  cameraMode: Signal<CameraMode>;
  cameraPreset: Signal<string>;
  timeScale: Signal<TimeScale>;
  lighting: Signal<LightingMode>;
  quality: Signal<QualityPreset>;
  settingsOpen: Signal<boolean>;
  infoOpen: Signal<boolean>;
  projectileKind: Signal<ProjectileKind>;
  purpleMaxMode: Signal<boolean>;
  tornadoCount: Signal<number>;
  incursionState: Signal<IncursionState>;
  buildMode: Signal<BuildMode>;
  buildBrushSize: Signal<BuildBrushSize>;
  buildMaterial: Signal<BuildMaterialId>;
  placedBlockCount: Signal<number>;
  hasSavedBuilds: Signal<boolean>;
  buildToast: Signal<string | null>;
  npcSpawnBatch: Signal<NpcSpawnBatch>;
  npcCount: Signal<number>;
  pendingUpdateVersion: Signal<string | null>;
}

export function createHudStore(
  initialQuality: QualityPreset = 'low',
  initialPlacedBlocks = 0,
  initialHasSavedBuilds = false,
  initialNpcCount = 0
): HudStore {
  return {
    activeTool: signal<ToolId>('hand'),
    deckTab: signal<DeckTab>('all'),
    cameraMode: signal<CameraMode>('orbit'),
    cameraPreset: signal<string>('island_hero'),
    timeScale: signal<TimeScale>(1),
    lighting: signal<LightingMode>('sunset'),
    quality: signal<QualityPreset>(initialQuality),
    settingsOpen: signal<boolean>(false),
    infoOpen: signal<boolean>(false),
    projectileKind: signal<ProjectileKind>('breacher'),
    purpleMaxMode: signal<boolean>(false),
    tornadoCount: signal<number>(0),
    incursionState: signal<IncursionState>('idle'),
    buildMode: signal<BuildMode>('place'),
    buildBrushSize: signal<BuildBrushSize>(2),
    buildMaterial: signal<BuildMaterialId>(1),
    placedBlockCount: signal<number>(initialPlacedBlocks),
    hasSavedBuilds: signal<boolean>(initialHasSavedBuilds),
    buildToast: signal<string | null>(null),
    npcSpawnBatch: signal<NpcSpawnBatch>(5),
    npcCount: signal<number>(initialNpcCount),
    pendingUpdateVersion: signal<string | null>(null),
  };
}
