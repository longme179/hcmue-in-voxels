import { h, render } from 'preact';
import type { SandboxApp } from '../engine/SandboxApp';
import type { ServerVersionPayload } from '../engine/versionCheck';
import type { IncursionState } from '../tools/ToolManager';
import { HudApp } from './HudApp';
import { createHudStore, type HudStore } from './hudStore';

export class SandboxHUD {
  private readonly root: HTMLElement;
  private readonly store: HudStore;
  private toastTimer: number | null = null;

  constructor(root: HTMLElement, app: SandboxApp) {
    this.root = root;
    this.store = createHudStore(
      app.atmosphere.getQuality(),
      app.voxelWorld.sparseGrid.getTotalSolidCount(),
      app.voxelWorld.sparseGrid.hasSavedBuilds(),
      app.npcSystem.getCount()
    );
    render(h(HudApp, { app, store: this.store }), this.root);
    if (app.initialToastMessage) {
      this.showToast(app.initialToastMessage);
    }
  }

  public showToast(message: string): void {
    this.store.buildToast.value = message;
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastTimer = null;
      this.store.buildToast.value = null;
    }, 3400);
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
    this.showToast('New update available — click Update');
  }

  public dispose(): void {
    render(null, this.root);
  }
}
