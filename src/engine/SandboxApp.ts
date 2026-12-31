import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { ASSET_MANIFEST } from '../assetManifest';
import { NpcSystem } from '../npc/NpcSystem';
import { WalkGrid } from '../npc/WalkGrid';
import { extractBuildTokenFromLocation } from '../voxel/BuildShare';
import { CameraRig } from './CameraRig';
import { SceneAtmosphere } from './SceneAtmosphere';
import { ToolManager, type ToolStateCallbacks } from '../tools/ToolManager';
import { VoxelWorld, type VoxelPreloadBundle } from '../voxel/VoxelWorld';
import type {
  CameraMode,
  LightingMode,
  LoadProgress,
  ProjectileKind,
  QualityPreset,
  TimeScale,
  ToolId,
} from '../types';

export type PowerPreference = 'low-power' | 'high-performance';

export interface RendererBackendChoice {
  powerPreference: PowerPreference;
  forceWebGL: boolean;
}

interface ProbeGPUDevice {
  addEventListener(type: string, listener: () => void): void;
  lost: Promise<{ reason?: string }>;
  createCommandEncoder(): {
    beginRenderPass(desc: unknown): { end(): void };
    finish(): unknown;
  };
  queue: {
    submit(cmds: unknown[]): void;
    onSubmittedWorkDone(): Promise<void>;
  };
  destroy(): void;
}

interface ProbeGPUAdapter {
  info?: { vendor?: string; architecture?: string; device?: string; description?: string };
  requestDevice(): Promise<ProbeGPUDevice>;
}

interface ProbeGPU {
  requestAdapter(options?: { powerPreference?: PowerPreference }): Promise<ProbeGPUAdapter | null>;
  getPreferredCanvasFormat(): string;
}

interface ProbeGPUCanvasContext {
  configure(config: { device: ProbeGPUDevice; format: string; alphaMode: string }): void;
  getCurrentTexture(): { createView(): unknown };
  unconfigure(): void;
}

async function probeWebGPUSwapchain(
  powerPreference: PowerPreference
): Promise<{ ok: boolean; adapterKey: string }> {
  const gpu = typeof navigator !== 'undefined' ? (navigator as Navigator & { gpu?: ProbeGPU }).gpu : undefined;
  if (!gpu) return { ok: false, adapterKey: '' };

  let device: ProbeGPUDevice | null = null;
  let ctx: ProbeGPUCanvasContext | null = null;
  try {
    const adapter = await gpu.requestAdapter({ powerPreference });
    if (!adapter) return { ok: false, adapterKey: '' };
    const info = adapter.info;
    const adapterKey = info ? `${info.vendor ?? ''}|${info.architecture ?? ''}|${info.device ?? ''}|${info.description ?? ''}` : powerPreference;

    device = await adapter.requestDevice();
    let failed = false;
    device.addEventListener('uncapturederror', () => {
      failed = true;
    });
    void device.lost.then((lostInfo) => {
      if (lostInfo.reason !== 'destroyed') failed = true;
    });

    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 4;
    probeCanvas.height = 4;
    ctx = probeCanvas.getContext('webgpu') as unknown as ProbeGPUCanvasContext | null;
    if (!ctx) return { ok: false, adapterKey };

    ctx.configure({
      device,
      format: gpu.getPreferredCanvasFormat(),
      alphaMode: 'premultiplied',
    });

    const encoder = device.createCommandEncoder();
    const view = ctx.getCurrentTexture().createView();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    pass.end();
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
    await new Promise((resolve) => setTimeout(resolve, 25));

    return { ok: !failed, adapterKey };
  } catch {
    return { ok: false, adapterKey: '' };
  } finally {
    try {
      ctx?.unconfigure();
    } catch {}
    try {
      device?.destroy();
    } catch {}
  }
}

export async function selectRendererBackend(): Promise<RendererBackendChoice> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) {
    return { powerPreference: 'high-performance', forceWebGL: true };
  }

  const highPerf = await probeWebGPUSwapchain('high-performance');
  if (highPerf.ok) {
    return { powerPreference: 'high-performance', forceWebGL: false };
  }
  if (!highPerf.adapterKey) {
    return { powerPreference: 'high-performance', forceWebGL: true };
  }

  const lowPower = await probeWebGPUSwapchain('low-power');
  if (lowPower.ok) {
    return { powerPreference: 'low-power', forceWebGL: false };
  }

  return { powerPreference: 'high-performance', forceWebGL: true };
}

export class SandboxApp {
  public readonly renderer: WebGPURenderer;
  public readonly scene: THREE.Scene;
  public readonly cameraRig: CameraRig;
  public readonly atmosphere: SceneAtmosphere;
  public readonly voxelWorld: VoxelWorld;
  public readonly walkGrid: WalkGrid;
  public readonly npcSystem: NpcSystem;
  public readonly tools: ToolManager;

  private timeScale: TimeScale = 1;
  private rafId = 0;
  private lastTime = 0;
  private shadowRefreshCooldown = 0;
  private initialized = false;
  public initialToastMessage: string | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    toolCallbacks: ToolStateCallbacks = {},
    backendChoice: RendererBackendChoice = { powerPreference: 'high-performance', forceWebGL: false }
  ) {
    this.renderer = new WebGPURenderer({
      canvas,
      antialias: true,
      powerPreference: backendChoice.powerPreference,
      forceWebGL: backendChoice.forceWebGL,
    });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = false;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.cameraRig = new CameraRig(canvas);
    this.atmosphere = new SceneAtmosphere(this.scene, this.renderer);
    this.voxelWorld = new VoxelWorld(this.scene);
    this.walkGrid = new WalkGrid(this.voxelWorld);
    this.npcSystem = new NpcSystem(
      this.voxelWorld.islandRoot,
      this.walkGrid,
      this.voxelWorld.isSolidStaticAt,
      toolCallbacks.onNpcCountChange
    );
    this.voxelWorld.setWorldEventHooks({
      onRegionChanged: (bounds) => this.walkGrid.markRegionDirty(bounds),
      onBlastOccurred: (center, radius, speed) => this.npcSystem.notifyBlast(center, radius, speed),
      onVortexOccurred: (center, radius, height, dt) => this.npcSystem.applyVortex(center, radius, height, dt),
      onZeroGravityChange: (enabled) => this.npcSystem.setZeroGravity(enabled),
      onWorldReset: () => {
        this.walkGrid.invalidateAll();
        this.npcSystem.clearAll();
      },
      onPlacedBlockCountChange: toolCallbacks.onPlacedBlockCountChange,
    });
    this.tools = new ToolManager(this.scene, canvas, this.cameraRig, this.voxelWorld, this.npcSystem, {
      ...toolCallbacks,
      onIncursionIntensity: (amount) => {
        this.atmosphere.setIncursionIntensity(amount);
        toolCallbacks.onIncursionIntensity?.(amount);
      },
      onPortalLightIntensity: (intensity) => {
        this.atmosphere.setPortalLightIntensity(intensity);
        toolCallbacks.onPortalLightIntensity?.(intensity);
      },
    });

    window.addEventListener('resize', this.handleResize);
  }

  public async init(
    onProgress: (p: LoadProgress) => void,
    preloadPromise?: Promise<VoxelPreloadBundle>
  ): Promise<void> {
    const preload = preloadPromise ?? VoxelWorld.startBackgroundPreload(onProgress);

    await this.renderer.init();
    this.atmosphere.initPostProcessing(this.cameraRig.camera);
    this.voxelWorld.initRenderer(this.renderer);
    this.initialized = true;

    this.atmosphere.registerEnvironmentHDR(ASSET_MANIFEST.assets.skyHdr);

    const bundle = await preload;
    this.voxelWorld.finishInitFromPreload(bundle, onProgress);
    await this.voxelWorld.sparseGrid.loadFromStorage(this.voxelWorld.world);

    const sharedToken = extractBuildTokenFromLocation();
    if (sharedToken) {
      const importRes = await this.tools.importBuildFromToken(sharedToken);
      if (importRes.ok && importRes.importedVoxels > 0) {
        this.initialToastMessage = importRes.message;
      }
    }

    this.atmosphere.markShadowsDirty();
    this.lastTime = performance.now();
    this.loop(this.lastTime);
  }

  public isWebGPU(): boolean {
    return this.atmosphere.isWebGPU();
  }

  private handleResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.cameraRig.resize(w, h);
    this.atmosphere.resize(w, h);
  };

  private loop = (now: number): void => {
    this.rafId = requestAnimationFrame(this.loop);
    if (!this.initialized) return;

    const realDt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    const simDt = realDt * this.timeScale;
    this.cameraRig.update(realDt);
    this.atmosphere.update(simDt > 0 ? simDt : realDt * 0.12);
    this.tools.update(simDt, realDt);
    let sceneMutated = false;
    if (simDt > 0) {
      sceneMutated = this.voxelWorld.step(simDt);
      if (this.npcSystem.update(simDt)) {
        sceneMutated = true;
      }
    }

    if (this.shadowRefreshCooldown > 0) {
      this.shadowRefreshCooldown = Math.max(0, this.shadowRefreshCooldown - realDt);
    }
    if (sceneMutated && this.shadowRefreshCooldown <= 0) {
      this.atmosphere.markShadowsDirty();
      this.shadowRefreshCooldown = 1 / 20;
    }

    this.atmosphere.render(this.cameraRig.camera);
  };

  public setTool(tool: ToolId): void {
    this.tools.setActiveTool(tool);
  }

  public setProjectileKind(kind: ProjectileKind): void {
    this.tools.setProjectileKind(kind);
  }

  public setTimeScale(scale: TimeScale): void {
    this.timeScale = scale;
  }

  public getTimeScale(): TimeScale {
    return this.timeScale;
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraRig.setMode(mode);
  }

  public flyToPreset(presetId: string): void {
    this.cameraRig.flyToPreset(presetId);
  }

  public setLighting(mode: LightingMode): void {
    this.atmosphere.setLighting(mode);
  }

  public setQuality(preset: QualityPreset): void {
    this.atmosphere.setQuality(preset);
  }

  public resetIsland(): void {
    this.tools.reset();
    this.voxelWorld.reset();
    this.atmosphere.markShadowsDirty();
  }

  public dispose(): void {
    this.initialized = false;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    this.voxelWorld.disposeWorkers();
    this.atmosphere.dispose();
    void this.renderer.dispose();
  }
}
