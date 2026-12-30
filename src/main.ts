import './ui/hud.css';
import { SandboxApp, selectRendererBackend } from './engine/SandboxApp';
import { SandboxHUD } from './ui/hud';
import { VoxelWorld } from './voxel/VoxelWorld';
import type { LoadProgress } from './types';

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement;
  const hudRoot = document.getElementById('hud-root') as HTMLElement;
  const overlay = document.getElementById('loading-overlay') as HTMLElement;
  const statusEl = document.getElementById('loading-status') as HTMLElement;
  const fillEl = document.getElementById('loading-bar-fill') as HTMLElement;
  const pctEl = document.getElementById('loading-pct') as HTMLElement;

  const updateProgress = (p: LoadProgress): void => {
    const pct = Math.round(p.fraction * 100);
    fillEl.style.width = `${pct}%`;
    pctEl.textContent = `${pct}%`;
    statusEl.textContent = p.status.toUpperCase();
  };

  try {
    const preloadPromise = VoxelWorld.startBackgroundPreload(updateProgress);
    const backendChoice = await selectRendererBackend();

    let hud: SandboxHUD | null = null;
    const app = new SandboxApp(
      canvas,
      {
        onC4CountChange: (count) => hud?.setC4Count(count),
        onActiveTornadoCountChange: (count) => hud?.setTornadoCount(count),
        onIncursionStateChange: (state) => hud?.setIncursionState(state),
      },
      backendChoice
    );

    (window as unknown as Record<string, unknown>).__SANDBOX__ = app;

    await app.init(updateProgress, preloadPromise);

    hud = new SandboxHUD(hudRoot, app);
    overlay.classList.add('hidden');
  } catch (err) {
    console.error('Failed to initialize sandbox:', err);
    statusEl.textContent = 'LOAD ERROR';
    pctEl.textContent = err instanceof Error ? err.message : String(err);
  }
}

bootstrap();
