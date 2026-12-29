import { CAMERA_PRESETS } from '../engine/CameraRig';
import type { SandboxApp } from '../engine/SandboxApp';
import type { IncursionState } from '../tools/ToolManager';
import type { CameraMode, LightingMode, ProjectileKind, QualityPreset, TimeScale, ToolId } from '../types';

interface ToolDef {
  id: ToolId;
  key: string;
  icon: string;
  label: string;
}

const ACTION_TOOLS: ToolDef[] = [
  { id: 'throw', key: '1', icon: './ui/icon_throw.png', label: 'Throw' },
  { id: 'meteor', key: '2', icon: './ui/icon_meteor.png', label: 'Meteor' },
  { id: 'tornado', key: '3', icon: './ui/icon_tornado.png', label: 'Tornado' },
  { id: 'purple', key: '4', icon: './ui/icon_purple.png', label: 'Purple' },
  { id: 'laserc4', key: '5', icon: './ui/icon_laser.png', label: 'Laser' },
  { id: 'incursion', key: '6', icon: './ui/icon_incursion.png', label: 'Incursion' },
];

export class SandboxHUD {
  private root: HTMLElement;
  private app: SandboxApp;
  private subBarEl!: HTMLElement;
  private settingsPanelEl!: HTMLElement;
  private settingsBtnEl!: HTMLButtonElement;
  private toolButtons = new Map<ToolId, HTMLButtonElement>();
  private timeButtons = new Map<TimeScale, HTMLButtonElement>();
  private camButtons = new Map<CameraMode, HTMLButtonElement>();
  private lightButtons = new Map<LightingMode, HTMLButtonElement>();
  private qualityButtons = new Map<QualityPreset, HTMLButtonElement>();

  private activeTool: ToolId = 'hand';
  private settingsOpen = false;
  private c4Count = 0;
  private tornadoCount = 0;
  private incursionState: IncursionState = 'idle';

  constructor(root: HTMLElement, app: SandboxApp) {
    this.root = root;
    this.app = app;
    this.render();
    this.selectTool('hand');
    this.bindShortcuts();
  }

  private render(): void {
    this.root.innerHTML = `
      <div class="px-panel hud-top-left">
        <button class="px-btn active" data-cam="orbit" title="Orbit Camera">
          <img class="px-icon px-icon-16" src="./ui/icon_orbit.png" alt="Orbit" />Orbit
        </button>
        <button class="px-btn" data-cam="drone" title="Free-Fly (WASD + RMB)">
          <img class="px-icon px-icon-16" src="./ui/icon_drone.png" alt="Drone" />Fly
        </button>
        <select class="px-select" id="preset-select" aria-label="Camera View">
          ${CAMERA_PRESETS.map((p) => `<option value="${p.id}">${p.label}</option>`).join('')}
        </select>
      </div>

      <div class="px-panel hud-top-right">
        <button class="px-btn px-btn-icon-only" data-time="0" title="Pause (P)">
          <img class="px-icon px-icon-16" src="./ui/icon_pause.png" alt="Pause" />
        </button>
        <button class="px-btn" data-time="0.2" title="0.2x">0.2x</button>
        <button class="px-btn" data-time="0.5" title="0.5x">0.5x</button>
        <button class="px-btn px-btn-icon-only active" data-time="1" title="1x">
          <img class="px-icon px-icon-16" src="./ui/icon_play.png" alt="1x" />
        </button>
        <span class="px-sep"></span>
        <button class="px-btn px-btn-icon-only" data-light="day" title="Day">
          <img class="px-icon px-icon-16" src="./ui/icon_day.png" alt="Day" />
        </button>
        <button class="px-btn px-btn-icon-only active" data-light="sunset" title="Sunset">
          <img class="px-icon px-icon-16" src="./ui/icon_sunset.png" alt="Sunset" />
        </button>
        <button class="px-btn px-btn-icon-only" data-light="night" title="Night">
          <img class="px-icon px-icon-16" src="./ui/icon_night.png" alt="Night" />
        </button>
        <span class="px-sep"></span>
        <button class="px-btn" id="btn-settings" title="Graphics Settings">
          <img class="px-icon px-icon-16" src="./ui/icon_settings.png" alt="Settings" />Settings
        </button>
        <span class="px-sep"></span>
        <button class="px-btn danger" id="btn-reset-island" title="Reset (R)">
          <img class="px-icon px-icon-16" src="./ui/icon_reset.png" alt="Reset" />Reset
        </button>
      </div>

      <div class="px-panel settings-popover hidden" id="settings-popover">
        <div class="settings-section-title">Graphics</div>
        <div class="settings-gfx-row">
          <button class="px-btn gfx-card" data-quality="low" title="Low — No Shadows">
            <img class="px-icon px-icon-16" src="./ui/icon_gfx_low.png" alt="Low" />
            <span class="gfx-label">Low</span>
          </button>
          <button class="px-btn gfx-card active" data-quality="medium" title="Medium — Balanced">
            <img class="px-icon px-icon-16" src="./ui/icon_gfx_med.png" alt="Medium" />
            <span class="gfx-label">Medium</span>
          </button>
          <button class="px-btn gfx-card" data-quality="high" title="High — Crisp Shadows">
            <img class="px-icon px-icon-16" src="./ui/icon_gfx_high.png" alt="High" />
            <span class="gfx-label">High</span>
          </button>
        </div>
      </div>

      <div class="hud-bottom">
        <div class="px-panel sub-bar" id="tool-subpanel"></div>
        <div class="hotbar-row">
          <div class="px-panel hotbar-hand">
            <button class="hotbar-slot" data-tool="hand" title="Hand — Pan & Orbit (H)">
              <span class="slot-key">H</span>
              <img class="px-icon px-icon-20" src="./ui/icon_hand.png" alt="Hand" />
              <span class="slot-name">Hand</span>
            </button>
          </div>
          <div class="px-panel hotbar" id="tool-dock">
            ${ACTION_TOOLS.map(
              (t) => `
              <button class="hotbar-slot" data-tool="${t.id}" title="${t.label} (${t.key})">
                <span class="slot-key">${t.key}</span>
                <img class="px-icon px-icon-20" src="${t.icon}" alt="${t.label}" />
                <span class="slot-name">${t.label}</span>
              </button>
            `
            ).join('')}
          </div>
        </div>
      </div>
    `;

    this.subBarEl = this.root.querySelector('#tool-subpanel')!;
    this.settingsPanelEl = this.root.querySelector('#settings-popover')!;
    this.settingsBtnEl = this.root.querySelector('#btn-settings')!;

    this.settingsBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleSettings(!this.settingsOpen);
    });
    window.addEventListener('pointerdown', (e) => {
      if (!this.settingsOpen) return;
      const target = e.target as Node;
      if (!this.settingsPanelEl.contains(target) && !this.settingsBtnEl.contains(target)) {
        this.toggleSettings(false);
      }
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      const id = btn.dataset.tool as ToolId;
      this.toolButtons.set(id, btn);
      btn.addEventListener('click', () => this.selectTool(id));
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((btn) => {
      const mode = btn.dataset.cam as CameraMode;
      this.camButtons.set(mode, btn);
      btn.addEventListener('click', () => this.setCameraMode(mode));
    });

    const presetSelect = this.root.querySelector<HTMLSelectElement>('#preset-select')!;
    presetSelect.addEventListener('change', () => this.app.flyToPreset(presetSelect.value));

    this.root.querySelectorAll<HTMLButtonElement>('[data-time]').forEach((btn) => {
      const sc = Number(btn.dataset.time) as TimeScale;
      this.timeButtons.set(sc, btn);
      btn.addEventListener('click', () => this.setTimeScale(sc));
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-light]').forEach((btn) => {
      const mode = btn.dataset.light as LightingMode;
      this.lightButtons.set(mode, btn);
      btn.addEventListener('click', () => {
        this.app.setLighting(mode);
        this.lightButtons.forEach((b, k) => b.classList.toggle('active', k === mode));
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-quality]').forEach((btn) => {
      const q = btn.dataset.quality as QualityPreset;
      this.qualityButtons.set(q, btn);
      btn.addEventListener('click', () => {
        this.app.setQuality(q);
        this.qualityButtons.forEach((b, k) => b.classList.toggle('active', k === q));
      });
    });

    this.root.querySelector<HTMLButtonElement>('#btn-reset-island')!.addEventListener('click', () => {
      this.resetIsland();
    });
  }

  public setC4Count(count: number): void {
    this.c4Count = count;
    if (this.activeTool === 'laserc4') this.renderSubpanel();
  }

  public setTornadoCount(count: number): void {
    this.tornadoCount = count;
    if (this.activeTool === 'tornado') this.renderSubpanel();
  }

  public setIncursionState(state: IncursionState): void {
    this.incursionState = state;
    if (this.activeTool === 'incursion') this.renderSubpanel();
  }

  private toggleSettings(open: boolean): void {
    this.settingsOpen = open;
    this.settingsPanelEl.classList.toggle('hidden', !open);
    this.settingsBtnEl.classList.toggle('active', open);
  }

  private setCameraMode(mode: CameraMode): void {
    this.app.setCameraMode(mode);
    this.camButtons.forEach((b, k) => b.classList.toggle('active', k === mode));
  }

  private setTimeScale(sc: TimeScale): void {
    this.app.setTimeScale(sc);
    this.timeButtons.forEach((b, k) => b.classList.toggle('active', k === sc));
  }

  private resetIsland(): void {
    this.c4Count = 0;
    this.tornadoCount = 0;
    this.incursionState = 'idle';
    this.app.resetIsland();
    this.renderSubpanel();
  }

  private selectTool(tool: ToolId): void {
    this.activeTool = tool;
    this.app.setTool(tool);
    this.toolButtons.forEach((b, k) => b.classList.toggle('active', k === tool));
    this.renderSubpanel();
  }

  private renderSubpanel(): void {
    if (this.activeTool === 'throw') {
      this.subBarEl.classList.remove('hidden');
      const cur = this.app.tools.getProjectileKind();
      const kinds: { id: ProjectileKind; icon: string; label: string }[] = [
        { id: 'breacher', icon: './ui/icon_breacher.png', label: 'Breach' },
        { id: 'boulder', icon: './ui/icon_boulder.png', label: 'Rock' },
        { id: 'wreckingball', icon: './ui/icon_wreckingball.png', label: 'Ball' },
        { id: 'container', icon: './ui/icon_container.png', label: 'Crate' },
        { id: 'bowling', icon: './ui/icon_bowling.png', label: 'Bowl' },
      ];
      this.subBarEl.innerHTML = kinds
        .map(
          (k) => `
          <button class="px-btn ${cur === k.id ? 'active' : ''}" data-proj="${k.id}">
            <img class="px-icon px-icon-16" src="${k.icon}" alt="${k.label}" />${k.label}
          </button>`
        )
        .join('');
      this.subBarEl.querySelectorAll<HTMLButtonElement>('[data-proj]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.app.setProjectileKind(btn.dataset.proj as ProjectileKind);
          this.renderSubpanel();
        });
      });
      return;
    }

    if (this.activeTool === 'meteor') {
      this.subBarEl.classList.remove('hidden');
      this.subBarEl.innerHTML = `
        <button class="px-btn warm" id="btn-meteor-shower">
          <img class="px-icon px-icon-16" src="./ui/icon_shower.png" alt="Shower" />Shower x12
        </button>
      `;
      this.subBarEl.querySelector('#btn-meteor-shower')!.addEventListener('click', () => {
        this.app.tools.triggerMeteorShower();
      });
      return;
    }

    if (this.activeTool === 'tornado') {
      if (this.tornadoCount === 0) {
        this.subBarEl.classList.add('hidden');
        return;
      }
      this.subBarEl.classList.remove('hidden');
      this.subBarEl.innerHTML = `
        <button class="px-btn danger" id="btn-clear-tornado">Clear (${this.tornadoCount})</button>
      `;
      this.subBarEl.querySelector('#btn-clear-tornado')!.addEventListener('click', () => {
        this.app.tools.clearTornadoes();
      });
      return;
    }

    if (this.activeTool === 'purple') {
      this.subBarEl.classList.remove('hidden');
      const isMax = this.app.tools.isPurpleMaxMode();
      this.subBarEl.innerHTML = `
        <button class="px-btn ${!isMax ? 'active' : ''}" data-pmode="100">100%</button>
        <button class="px-btn ${isMax ? 'active' : ''}" data-pmode="200">200%</button>
      `;
      this.subBarEl.querySelectorAll<HTMLButtonElement>('[data-pmode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.app.tools.setPurpleMaxMode(btn.dataset.pmode === '200');
          this.renderSubpanel();
        });
      });
      return;
    }

    if (this.activeTool === 'laserc4') {
      this.subBarEl.classList.remove('hidden');
      const sub = this.app.tools.getLaserSubMode();
      this.subBarEl.innerHTML = `
        <button class="px-btn ${sub === 'laser' ? 'active' : ''}" data-lmode="laser">
          <img class="px-icon px-icon-16" src="./ui/icon_laser.png" alt="Beam" />Beam
        </button>
        <button class="px-btn ${sub === 'c4' ? 'active' : ''}" data-lmode="c4">
          <img class="px-icon px-icon-16" src="./ui/icon_c4.png" alt="C4" />C4 ${this.c4Count > 0 ? `(${this.c4Count})` : ''}
        </button>
        ${
          this.c4Count > 0
            ? `<button class="px-btn danger" id="btn-detonate-c4">
                 <img class="px-icon px-icon-16" src="./ui/icon_detonate.png" alt="Detonate" />Detonate
               </button>`
            : ''
        }
      `;
      this.subBarEl.querySelectorAll<HTMLButtonElement>('[data-lmode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.app.setLaserSubMode(btn.dataset.lmode as 'laser' | 'c4');
          this.renderSubpanel();
        });
      });
      this.subBarEl.querySelector('#btn-detonate-c4')?.addEventListener('click', () => {
        this.app.tools.detonateAllC4();
      });
      return;
    }

    if (this.activeTool === 'incursion') {
      this.subBarEl.classList.remove('hidden');
      if (this.incursionState === 'idle') {
        this.subBarEl.innerHTML = `<button class="px-btn warm" id="btn-incursion-trigger">
             <img class="px-icon px-icon-16" src="./ui/icon_incursion.png" alt="Incursion" />Trigger
           </button>`;
        this.subBarEl.querySelector('#btn-incursion-trigger')?.addEventListener('click', () => {
          this.app.tools.triggerIncursionAtCenter();
        });
      } else if (this.incursionState === 'active') {
        this.subBarEl.innerHTML = `<button class="px-btn danger" id="btn-incursion-abort">Abort</button>`;
        this.subBarEl.querySelector('#btn-incursion-abort')?.addEventListener('click', () => {
          this.app.tools.abortIncursion();
        });
      } else {
        this.subBarEl.innerHTML = `<button class="px-btn danger" id="btn-incursion-reset">
             <img class="px-icon px-icon-16" src="./ui/icon_reset.png" alt="Reset" />Reset
           </button>`;
        this.subBarEl.querySelector('#btn-incursion-reset')?.addEventListener('click', () => {
          this.resetIsland();
        });
      }
      return;
    }

    this.subBarEl.classList.add('hidden');
  }

  private bindShortcuts(): void {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'KeyH' || e.code === 'Escape') {
        this.selectTool('hand');
        return;
      }
      const toolByKey = ACTION_TOOLS.find((t) => t.key === e.key);
      if (toolByKey) {
        this.selectTool(toolByKey.id);
        return;
      }
      if (e.code === 'KeyR') {
        this.resetIsland();
      } else if (e.code === 'KeyP') {
        this.setTimeScale(this.app.getTimeScale() === 0 ? 1 : 0);
      } else if (e.code === 'KeyV') {
        this.setCameraMode(this.app.cameraRig.getMode() === 'orbit' ? 'drone' : 'orbit');
      }
    });
  }
}
