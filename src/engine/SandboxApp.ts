import * as THREE from 'three';
import { CameraRig } from './CameraRig';
import { SceneAtmosphere } from './SceneAtmosphere';
import { ToolManager, type ToolStateCallbacks } from '../tools/ToolManager';
import { VoxelWorld } from '../voxel/VoxelWorld';
import type {
  CameraMode,
  LightingMode,
  LoadProgress,
  ProjectileKind,
  QualityPreset,
  TimeScale,
  ToolId,
} from '../types';

export class SandboxApp {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly cameraRig: CameraRig;
  public readonly atmosphere: SceneAtmosphere;
  public readonly voxelWorld: VoxelWorld;
  public readonly tools: ToolManager;

  private timeScale: TimeScale = 1;
  private rafId = 0;
  private lastTime = 0;
  private shadowRefreshCooldown = 0;

  constructor(canvas: HTMLCanvasElement, toolCallbacks: ToolStateCallbacks = {}) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.96;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.localClippingEnabled = true;

    this.scene = new THREE.Scene();
    this.cameraRig = new CameraRig(canvas);
    this.atmosphere = new SceneAtmosphere(this.scene, this.renderer);
    this.voxelWorld = new VoxelWorld(this.scene);
    this.tools = new ToolManager(this.scene, canvas, this.cameraRig, this.voxelWorld, {
      ...toolCallbacks,
      onIncursionIntensity: (amount) => this.atmosphere.setIncursionIntensity(amount),
    });

    window.addEventListener('resize', this.handleResize);
  }

  public async init(onProgress: (p: LoadProgress) => void): Promise<void> {
    await this.voxelWorld.loadAndInit(onProgress, (url) => this.atmosphere.loadEnvironmentHDR(url));
    this.atmosphere.markShadowsDirty();
    this.lastTime = performance.now();
    this.loop(this.lastTime);
  }

  private handleResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.cameraRig.resize(w, h);
    this.atmosphere.resize(w, h);
  };

  private loop = (now: number): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const realDt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    const simDt = realDt * this.timeScale;
    this.cameraRig.update(realDt);
    this.atmosphere.update(simDt > 0 ? simDt : realDt * 0.12);
    this.tools.update(simDt, realDt);
    let sceneMutated = false;
    if (simDt > 0) {
      sceneMutated = this.voxelWorld.step(simDt);
    }

    if (sceneMutated) {
      this.shadowRefreshCooldown -= realDt;
      if (this.shadowRefreshCooldown <= 0) {
        this.atmosphere.markShadowsDirty();
        this.shadowRefreshCooldown = 1 / 30;
      }
    }

    this.atmosphere.render(this.cameraRig.camera);
  };

  public setTool(tool: ToolId): void {
    this.tools.setActiveTool(tool);
  }

  public setProjectileKind(kind: ProjectileKind): void {
    this.tools.setProjectileKind(kind);
  }

  public setLaserSubMode(mode: 'laser' | 'c4'): void {
    this.tools.setLaserSubMode(mode);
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
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    this.renderer.dispose();
  }
}
