import { h, render } from 'preact';
import type { SandboxApp } from '../engine/SandboxApp';
import type { ServerVersionPayload } from '../engine/versionCheck';
import type { IncursionState } from '../tools/ToolManager';
import { HudApp } from './HudApp';
import { createHudStore, type HudStore } from './hudStore';

export class SandboxHUD {
  private readonly root: HTMLElement;
  private readonly store: HudStore;

  constructor(root: HTMLElement, app: SandboxApp) {
    this.root = root;
    this.store = createHudStore(
      app.atmosphere.getQuality(),
      app.voxelWorld.sparseGrid.getTotalSolidCount(),
      app.voxelWorld.sparseGrid.hasSavedBuilds(),
      app.npcSystem.getCount()
    );
    render(h(HudApp, { app, store: this.store }), this.root);
  }

  public setTornadoCount(count: number): void {
    this.store.tornadoCount.value = count;
  }

  public setIncursionState(state: IncursionState): void {
    this.store.incursionState.value = state;
  }

  public setPlacedBlockCount(count: number, hasSaved: boolean): void {
    this.store.placedBlockCount.value = count;
    this.store.hasSavedBuilds.value = hasSaved;
  }

  public setNpcCount(count: number): void {
    this.store.npcCount.value = count;
  }

  public showUpdateAvailable(server: ServerVersionPayload): void {
    this.store.pendingUpdateVersion.value = server.appVersion;
  }

  public dispose(): void {
    render(null, this.root);
  }
}
