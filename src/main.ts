import './ui/hud.css';
import { SandboxApp } from './engine/SandboxApp';
import { SandboxHUD } from './ui/hud';

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement;
  const hudRoot = document.getElementById('hud-root') as HTMLElement;
  const overlay = document.getElementById('loading-overlay') as HTMLElement;
  const statusEl = document.getElementById('loading-status') as HTMLElement;
  const fillEl = document.getElementById('loading-bar-fill') as HTMLElement;
  const pctEl = document.getElementById('loading-pct') as HTMLElement;

  let hud: SandboxHUD | null = null;
  const app = new SandboxApp(canvas, {
    onC4CountChange: (count) => hud?.setC4Count(count),
    onActiveTornadoCountChange: (count) => hud?.setTornadoCount(count),
    onIncursionStateChange: (active) => hud?.setIncursionActive(active),
  });

  (window as unknown as Record<string, unknown>).__SANDBOX__ = app;

  try {
    await app.init((p) => {
      const pct = Math.round(p.fraction * 100);
      fillEl.style.width = `${pct}%`;
      pctEl.textContent = `${pct}%`;
      statusEl.textContent = p.status.toUpperCase();
    });

    hud = new SandboxHUD(hudRoot, app);
    overlay.classList.add('hidden');
  } catch (err) {
    console.error('Failed to initialize sandbox:', err);
    statusEl.textContent = 'LOAD ERROR';
    pctEl.textContent = err instanceof Error ? err.message : String(err);
  }
}

bootstrap();
