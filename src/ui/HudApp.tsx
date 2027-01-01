import { useEffect, useRef } from 'preact/hooks';
import { uiIconUrl } from '../assetManifest';
import { CAMERA_PRESETS } from '../engine/CameraRig';
import type { SandboxApp } from '../engine/SandboxApp';
import { triggerCleanReload } from '../engine/versionCheck';
import { extractBuildTokenFromLocation } from '../voxel/BuildShare';
import {
  BUILD_MATERIALS,
  type BuildBrushSize,
  type BuildMaterialId,
  type BuildMode,
  type CameraMode,
  type LightingMode,
  type NpcSpawnBatch,
  type ProjectileKind,
  type QualityPreset,
  type TimeScale,
  type ToolId,
} from '../types';
import type { DeckTab, HudStore } from './hudStore';

interface ToolDef {
  id: ToolId;
  key: string;
  icon: string;
  label: string;
  group: 'fx' | 'create';
}

const FX_TOOLS: readonly ToolDef[] = [
  { id: 'throw', key: '1', icon: uiIconUrl('icon_throw.png'), label: 'Throw', group: 'fx' },
  { id: 'meteor', key: '2', icon: uiIconUrl('icon_meteor.png'), label: 'Meteor', group: 'fx' },
  { id: 'tornado', key: '3', icon: uiIconUrl('icon_tornado.png'), label: 'Tornado', group: 'fx' },
  { id: 'purple', key: '4', icon: uiIconUrl('icon_purple.png'), label: 'Purple', group: 'fx' },
  { id: 'laser', key: '5', icon: uiIconUrl('icon_laser.png'), label: 'Laser', group: 'fx' },
  { id: 'incursion', key: '6', icon: uiIconUrl('icon_incursion.png'), label: 'Incursion', group: 'fx' },
];

const CREATE_TOOLS: readonly ToolDef[] = [
  { id: 'build', key: '7', icon: uiIconUrl('icon_build.png'), label: 'Build', group: 'create' },
  { id: 'npc', key: '8', icon: uiIconUrl('icon_npc.png'), label: 'NPC', group: 'create' },
];

const ALL_ACTION_TOOLS: readonly ToolDef[] = [...FX_TOOLS, ...CREATE_TOOLS];

const DECK_TABS: readonly { id: DeckTab; label: string; icon: string; title: string }[] = [
  { id: 'all', label: 'All', icon: uiIconUrl('icon_tab_all.png'), title: 'All Sandbox Tools' },
  { id: 'powers', label: 'Powers', icon: uiIconUrl('icon_tab_powers.png'), title: 'Destruction & God Powers' },
  { id: 'create', label: 'Create', icon: uiIconUrl('icon_tab_create.png'), title: 'Build Voxels & Spawn Mini-Figs' },
];

const PROJECTILE_KINDS: readonly { id: ProjectileKind; icon: string; label: string }[] = [
  { id: 'breacher', icon: uiIconUrl('icon_breacher.png'), label: 'Breach' },
  { id: 'boulder', icon: uiIconUrl('icon_boulder.png'), label: 'Rock' },
  { id: 'wreckingball', icon: uiIconUrl('icon_wreckingball.png'), label: 'Ball' },
  { id: 'container', icon: uiIconUrl('icon_container.png'), label: 'Crate' },
  { id: 'bowling', icon: uiIconUrl('icon_bowling.png'), label: 'Bowl' },
];

const BRUSH_SIZES: readonly BuildBrushSize[] = [1, 2, 4];
const NPC_BATCHES: readonly NpcSpawnBatch[] = [1, 5, 20];

const TOOL_TITLES: Record<ToolId, string> = {
  hand: 'Divine Hand',
  throw: 'Throw',
  meteor: 'Meteor',
  tornado: 'Tornado',
  purple: 'Purple',
  laser: 'Laser',
  incursion: 'Incursion',
  build: 'Build',
  npc: 'Mini-Figs',
};

interface HudAppProps {
  app: SandboxApp;
  store: HudStore;
}

export function HudApp({ app, store }: HudAppProps) {
  const settingsRef = useRef<HTMLDivElement>(null);
  const settingsBtnRef = useRef<HTMLButtonElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);

  const flashToast = (msg: string): void => {
    store.buildToast.value = msg;
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      store.buildToast.value = null;
    }, 3400);
  };

  const selectTool = (tool: ToolId): void => {
    store.activeTool.value = tool;
    const tab = store.deckTab.value;
    if (tab === 'powers' && (tool === 'build' || tool === 'npc')) {
      store.deckTab.value = 'all';
    } else if (tab === 'create' && FX_TOOLS.some((t) => t.id === tool)) {
      store.deckTab.value = 'all';
    }
    app.setTool(tool);
  };

  const selectDeckTab = (tab: DeckTab): void => {
    store.deckTab.value = tab;
    const cur = store.activeTool.value;
    if (tab === 'powers' && (cur === 'build' || cur === 'npc')) {
      store.activeTool.value = 'meteor';
      app.setTool('meteor');
    } else if (tab === 'create' && FX_TOOLS.some((t) => t.id === cur)) {
      store.activeTool.value = 'build';
      app.setTool('build');
    }
  };

  const setCameraMode = (mode: CameraMode): void => {
    store.cameraMode.value = mode;
    app.setCameraMode(mode);
  };

  const setTimeScale = (sc: TimeScale): void => {
    store.timeScale.value = sc;
    app.setTimeScale(sc);
  };

  const setLighting = (mode: LightingMode): void => {
    store.lighting.value = mode;
    app.setLighting(mode);
  };

  const setQuality = (q: QualityPreset): void => {
    store.quality.value = q;
    app.setQuality(q);
  };

  const resetIsland = (): void => {
    store.tornadoCount.value = 0;
    store.incursionState.value = 'idle';
    store.npcCount.value = 0;
    app.resetIsland();
  };

  const setBuildMode = (mode: BuildMode): void => {
    store.buildMode.value = mode;
    app.tools.setBuildMode(mode);
  };

  const setBuildBrushSize = (sz: BuildBrushSize): void => {
    store.buildBrushSize.value = sz;
    app.tools.setBuildBrushSize(sz);
  };

  const setBuildMaterial = (mat: BuildMaterialId): void => {
    store.buildMaterial.value = mat;
    store.buildMode.value = 'place';
    app.tools.setBuildMode('place');
    app.tools.setBuildMaterial(mat);
  };

  const setNpcSpawnBatch = (batch: NpcSpawnBatch): void => {
    store.npcSpawnBatch.value = batch;
    app.tools.setNpcSpawnBatch(batch);
  };

  useEffect(() => {
    app.setTool('hand');

    const onPointerDown = (e: PointerEvent): void => {
      if (!store.settingsOpen.value) return;
      const target = e.target as Node;
      if (
        settingsRef.current &&
        settingsBtnRef.current &&
        !settingsRef.current.contains(target) &&
        !settingsBtnRef.current.contains(target)
      ) {
        store.settingsOpen.value = false;
      }
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'Escape' && store.infoOpen.value) {
        store.infoOpen.value = false;
        return;
      }
      if (store.infoOpen.value) return;

      if (e.code === 'KeyH' || e.code === 'Escape') {
        selectTool('hand');
        return;
      }
      if (e.code === 'KeyB') {
        selectTool('build');
        return;
      }
      if (e.code === 'KeyN') {
        selectTool('npc');
        return;
      }
      const toolByKey = ALL_ACTION_TOOLS.find((t) => t.key === e.key);
      if (toolByKey) {
        selectTool(toolByKey.id);
        return;
      }
      if (e.code === 'KeyR') {
        resetIsland();
      } else if (e.code === 'KeyP') {
        setTimeScale(app.getTimeScale() === 0 ? 1 : 0);
      } else if (e.code === 'KeyV') {
        setCameraMode(app.cameraRig.getMode() === 'orbit' ? 'drone' : 'orbit');
      }
    };

    const onHashChange = (): void => {
      const token = extractBuildTokenFromLocation();
      if (!token) return;
      void app.tools.importBuildFromToken(token).then((res) => {
        flashToast(res.message);
      });
    };

    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('hashchange', onHashChange);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [app, store]);

  const activeTool = store.activeTool.value;
  const deckTab = store.deckTab.value;
  const cameraMode = store.cameraMode.value;
  const timeScale = store.timeScale.value;
  const lighting = store.lighting.value;
  const quality = store.quality.value;
  const settingsOpen = store.settingsOpen.value;
  const infoOpen = store.infoOpen.value;
  const pendingUpdate = store.pendingUpdateVersion.value;
  const tornadoCount = store.tornadoCount.value;
  const placedBlockCount = store.placedBlockCount.value;
  const npcCount = store.npcCount.value;

  const showFxTools = deckTab === 'all' || deckTab === 'powers';
  const showCreateTools = deckTab === 'all' || deckTab === 'create';

  const getActivePlaqueText = (): string => {
    const base = TOOL_TITLES[activeTool];
    if (activeTool === 'build' && placedBlockCount > 0) return `${base} · ${placedBlockCount}`;
    if (activeTool === 'npc' && npcCount > 0) return `${base} · ${npcCount}`;
    if (activeTool === 'tornado' && tornadoCount > 0) return `${base} · ${tornadoCount}`;
    return base;
  };

  const renderSubpanel = () => {
    if (activeTool === 'throw') {
      const cur = store.projectileKind.value;
      return (
        <div class="px-drawer sub-bar" id="tool-subpanel">
          <span class="sub-bar-tag">Ammo</span>
          {PROJECTILE_KINDS.map((k) => (
            <button
              key={k.id}
              class={`px-btn ${cur === k.id ? 'active' : ''}`}
              data-proj={k.id}
              onClick={() => {
                store.projectileKind.value = k.id;
                app.setProjectileKind(k.id);
              }}
            >
              <img class="px-icon px-icon-16" src={k.icon} alt={k.label} />
              {k.label}
            </button>
          ))}
        </div>
      );
    }

    if (activeTool === 'meteor') {
      return (
        <div class="px-drawer sub-bar" id="tool-subpanel">
          <span class="sub-bar-tag">Sky Strike</span>
          <button
            class="px-btn warm"
            id="btn-meteor-shower"
            onClick={() => app.tools.triggerMeteorShower()}
          >
            <img class="px-icon px-icon-16" src={uiIconUrl('icon_shower.png')} alt="Shower" />
            Shower x12
          </button>
        </div>
      );
    }

    if (activeTool === 'tornado') {
      return (
        <div class={`px-drawer sub-bar ${tornadoCount === 0 ? 'hidden' : ''}`} id="tool-subpanel">
          {tornadoCount > 0 && (
            <>
              <span class="sub-bar-tag">Active: {tornadoCount}</span>
              <button
                class="px-btn danger"
                id="btn-clear-tornado"
                onClick={() => app.tools.clearTornadoes()}
              >
                Clear ({tornadoCount})
              </button>
            </>
          )}
        </div>
      );
    }

    if (activeTool === 'purple') {
      const isMax = store.purpleMaxMode.value;
      return (
        <div class="px-drawer sub-bar" id="tool-subpanel">
          <span class="sub-bar-tag">Output</span>
          <button
            class={`px-btn ${!isMax ? 'active' : ''}`}
            data-pmode="100"
            onClick={() => {
              store.purpleMaxMode.value = false;
              app.tools.setPurpleMaxMode(false);
            }}
          >
            100%
          </button>
          <button
            class={`px-btn ${isMax ? 'active' : ''}`}
            data-pmode="200"
            onClick={() => {
              store.purpleMaxMode.value = true;
              app.tools.setPurpleMaxMode(true);
            }}
          >
            200%
          </button>
        </div>
      );
    }

    if (activeTool === 'incursion') {
      const st = store.incursionState.value;
      return (
        <div class="px-drawer sub-bar" id="tool-subpanel">
          <span class="sub-bar-tag">Rift</span>
          {st === 'idle' && (
            <button
              class="px-btn warm"
              id="btn-incursion-trigger"
              onClick={() => app.tools.triggerIncursionAtCenter()}
            >
              <img class="px-icon px-icon-16" src={uiIconUrl('icon_incursion.png')} alt="Incursion" />
              Trigger
            </button>
          )}
          {st === 'active' && (
            <button
              class="px-btn danger"
              id="btn-incursion-abort"
              onClick={() => app.tools.abortIncursion()}
            >
              Abort
            </button>
          )}
          {st === 'crashed' && (
            <button class="px-btn danger" id="btn-incursion-reset" onClick={resetIsland}>
              <img class="px-icon px-icon-16" src={uiIconUrl('icon_reset.png')} alt="Reset" />
              Reset
            </button>
          )}
        </div>
      );
    }

    if (activeTool === 'build') {
      const mode = store.buildMode.value;
      const brush = store.buildBrushSize.value;
      const matId = store.buildMaterial.value;
      const hasSaved = store.hasSavedBuilds.value;
      return (
        <div class="px-drawer sub-bar" id="tool-subpanel">
          <button
            class={`px-btn ${mode === 'place' ? 'mint' : ''}`}
            data-bmode="place"
            title="Place voxel blocks (LMB)"
            onClick={() => setBuildMode('place')}
          >
            <img class="px-icon px-icon-16" src={uiIconUrl('icon_place.png')} alt="Place" />
            Place
          </button>
          <button
            class={`px-btn ${mode === 'erase' ? 'danger' : ''}`}
            data-bmode="erase"
            title="Erase placed blocks or sculpt campus walls (Alt+Click)"
            onClick={() => setBuildMode('erase')}
          >
            <img class="px-icon px-icon-16" src={uiIconUrl('icon_erase.png')} alt="Erase" />
            Erase
          </button>
          <span class="px-sep" />
          {BRUSH_SIZES.map((sz) => (
            <button
              key={sz}
              class={`px-btn ${brush === sz ? 'sky' : ''}`}
              data-brush={sz}
              title={`Brush ${sz}x${sz}x${sz}`}
              onClick={() => setBuildBrushSize(sz)}
            >
              {sz}x
            </button>
          ))}
          <span class="px-sep" />
          <div class="swatch-row">
            {BUILD_MATERIALS.map((m) => (
              <button
                key={m.id}
                class={`px-swatch ${matId === m.id && mode === 'place' ? 'active' : ''}`}
                data-mat={m.id}
                title={m.name}
                style={{ backgroundColor: m.hex }}
                onClick={() => setBuildMaterial(m.id)}
              />
            ))}
          </div>
          <span class="px-sep" />
          {placedBlockCount > 0 && (
            <>
              <button
                class="px-btn sky"
                id="btn-share-build"
                title="Copy zero-cost URL share link (#build=...)"
                onClick={() => {
                  void app.tools.shareBuildLink().then((res) => flashToast(res.message));
                }}
              >
                <img class="px-icon px-icon-16" src={uiIconUrl('icon_share.png')} alt="Share" />
                Share
              </button>
              <button
                class="px-btn"
                id="btn-export-build"
                title="Download .hcmuebuild file"
                onClick={() => {
                  void app.tools.exportBuildFile().then((res) => flashToast(res.message));
                }}
              >
                <img class="px-icon px-icon-16" src={uiIconUrl('icon_export.png')} alt="Export" />
                Export
              </button>
            </>
          )}
          <button
            class="px-btn"
            id="btn-import-build"
            title="Import .hcmuebuild file or share link text"
            onClick={() => importInputRef.current?.click()}
          >
            <img class="px-icon px-icon-16" src={uiIconUrl('icon_import.png')} alt="Import" />
            Import
          </button>
          <input
            ref={importInputRef}
            id="input-import-build"
            type="file"
            accept=".hcmuebuild,.txt"
            style={{ display: 'none' }}
            onChange={(e) => {
              const input = e.currentTarget as HTMLInputElement;
              const file = input.files?.[0];
              input.value = '';
              if (!file) return;
              void app.tools.importBuildFromFile(file).then((res) => flashToast(res.message));
            }}
          />
          {(placedBlockCount > 0 || hasSaved) && (
            <>
              <span class="px-sep" />
              <button
                class="px-btn danger"
                id="btn-clear-builds"
                title="Delete all saved custom blocks"
                onClick={() => void app.tools.clearUserBuilds()}
              >
                {placedBlockCount > 0 ? `Clear (${placedBlockCount})` : 'Clear Saved'}
              </button>
            </>
          )}
        </div>
      );
    }

    if (activeTool === 'npc') {
      const batch = store.npcSpawnBatch.value;
      return (
        <div class="px-drawer sub-bar" id="tool-subpanel">
          <span class="sub-bar-tag">Spawn</span>
          {NPC_BATCHES.map((b) => (
            <button
              key={b}
              class={`px-btn ${batch === b ? 'mint' : ''}`}
              data-npcbatch={b}
              title={`Click map to spawn ${b} voxel mini-fig${b > 1 ? 's' : ''}`}
              onClick={() => setNpcSpawnBatch(b)}
            >
              x{b}
            </button>
          ))}
          <span class="px-sep" />
          <button
            class="px-btn warm"
            id="btn-spawn-crowd"
            title="Spawn 50 voxel mini-figs across the island"
            onClick={() => app.tools.spawnNpcCrowd(50)}
          >
            <img class="px-icon px-icon-16" src={uiIconUrl('icon_crowd.png')} alt="Crowd" />
            Crowd +50
          </button>
          {npcCount > 0 && (
            <>
              <span class="px-sep" />
              <button
                class="px-btn danger"
                id="btn-clear-npcs"
                title="Remove all NPCs"
                onClick={() => app.tools.clearNpcs()}
              >
                Clear ({npcCount})
              </button>
            </>
          )}
        </div>
      );
    }

    return <div class="px-drawer sub-bar hidden" id="tool-subpanel" />;
  };

  return (
    <>
      <div class="px-panel hud-top-left">
        <button
          class={`px-btn ${cameraMode === 'orbit' ? 'sky' : ''}`}
          data-cam="orbit"
          title="Orbit Camera (V)"
          onClick={() => setCameraMode('orbit')}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_orbit.png')} alt="Orbit" />
          Orbit
        </button>
        <button
          class={`px-btn ${cameraMode === 'drone' ? 'sky' : ''}`}
          data-cam="drone"
          title="Free-Fly (WASD + RMB)"
          onClick={() => setCameraMode('drone')}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_drone.png')} alt="Drone" />
          Fly
        </button>
        <span class="px-select-wrap">
          <select
            class="px-select"
            id="preset-select"
            aria-label="Camera View"
            value={store.cameraPreset.value}
            onChange={(e) => {
              const val = (e.currentTarget as HTMLSelectElement).value;
              store.cameraPreset.value = val;
              app.flyToPreset(val);
            }}
          >
            {CAMERA_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </span>
        <span class="px-sep" />
        <button
          class={`px-btn ${infoOpen ? 'sky' : ''}`}
          id="btn-info"
          title="Disclaimer & Project Info"
          onClick={() => {
            store.settingsOpen.value = false;
            store.infoOpen.value = !store.infoOpen.value;
          }}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_info.png')} alt="Info" />
          Info
        </button>
      </div>

      <div class="px-panel hud-top-right">
        <button
          class={`px-btn px-btn-icon-only ${timeScale === 0 ? 'active' : ''}`}
          data-time="0"
          title="Pause (P)"
          onClick={() => setTimeScale(0)}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_pause.png')} alt="Pause" />
        </button>
        <button
          class={`px-btn ${timeScale === 0.2 ? 'active' : ''}`}
          data-time="0.2"
          title="0.2x Slow Motion"
          onClick={() => setTimeScale(0.2)}
        >
          0.2x
        </button>
        <button
          class={`px-btn ${timeScale === 0.5 ? 'active' : ''}`}
          data-time="0.5"
          title="0.5x Half Speed"
          onClick={() => setTimeScale(0.5)}
        >
          0.5x
        </button>
        <button
          class={`px-btn px-btn-icon-only ${timeScale === 1 ? 'mint' : ''}`}
          data-time="1"
          title="1x Normal Speed"
          onClick={() => setTimeScale(1)}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_play.png')} alt="1x" />
        </button>
        <span class="px-sep" />
        <button
          class={`px-btn px-btn-icon-only ${lighting === 'day' ? 'active' : ''}`}
          data-light="day"
          title="Daylight"
          onClick={() => setLighting('day')}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_day.png')} alt="Day" />
        </button>
        <button
          class={`px-btn px-btn-icon-only ${lighting === 'sunset' ? 'active' : ''}`}
          data-light="sunset"
          title="Golden Sunset"
          onClick={() => setLighting('sunset')}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_sunset.png')} alt="Sunset" />
        </button>
        <button
          class={`px-btn px-btn-icon-only ${lighting === 'night' ? 'sky' : ''}`}
          data-light="night"
          title="Starlit Night"
          onClick={() => setLighting('night')}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_night.png')} alt="Night" />
        </button>
        <span class="px-sep" />
        <button
          ref={settingsBtnRef}
          class={`px-btn ${settingsOpen ? 'sky' : ''}`}
          id="btn-settings"
          title="Graphics Settings"
          onClick={(e) => {
            e.stopPropagation();
            store.infoOpen.value = false;
            store.settingsOpen.value = !store.settingsOpen.value;
          }}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_settings.png')} alt="Settings" />
          Settings
        </button>
        <span class="px-sep" />
        <button
          class={`px-btn warm ${pendingUpdate ? '' : 'hidden'}`}
          id="btn-update-app"
          title="New version available — click to reload"
          onClick={() => void triggerCleanReload(pendingUpdate ?? String(Date.now()))}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_update.png')} alt="Update" />
          Update
        </button>
        <button
          class="px-btn danger"
          id="btn-reset-island"
          title="Reset Island (R)"
          onClick={resetIsland}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_reset.png')} alt="Reset" />
          Reset
        </button>
      </div>

      <div
        ref={settingsRef}
        class={`px-panel settings-popover ${settingsOpen ? '' : 'hidden'}`}
        id="settings-popover"
      >
        <div class="settings-section-title">Graphics Quality</div>
        <div class="settings-gfx-row">
          <button
            class={`px-btn gfx-card ${quality === 'low' ? 'mint' : ''}`}
            data-quality="low"
            title="Low — Fast & No Shadows"
            onClick={() => setQuality('low')}
          >
            <img class="px-icon px-icon-16" src={uiIconUrl('icon_gfx_low.png')} alt="Low" />
            <span class="gfx-label">Low</span>
            <span class="gfx-hint">Fast</span>
          </button>
          <button
            class={`px-btn gfx-card ${quality === 'medium' ? 'active' : ''}`}
            data-quality="medium"
            title="Medium — Balanced Shadows"
            onClick={() => setQuality('medium')}
          >
            <img class="px-icon px-icon-16" src={uiIconUrl('icon_gfx_med.png')} alt="Medium" />
            <span class="gfx-label">Medium</span>
            <span class="gfx-hint">Shadows</span>
          </button>
          <button
            class={`px-btn gfx-card ${quality === 'high' ? 'sky' : ''}`}
            data-quality="high"
            title="High — Crisp Shadows & AO"
            onClick={() => setQuality('high')}
          >
            <img class="px-icon px-icon-16" src={uiIconUrl('icon_gfx_high.png')} alt="High" />
            <span class="gfx-label">High</span>
            <span class="gfx-hint">Crisp AO</span>
          </button>
        </div>
      </div>

      {infoOpen && (
        <div
          class="modal-backdrop"
          id="disclaimer-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) store.infoOpen.value = false;
          }}
        >
          <div class="px-modal info-modal-card" role="dialog" aria-modal="true" aria-label="Disclaimer and Info">
            <div class="info-modal-header">
              <div class="info-modal-title-wrap">
                <img class="px-icon px-icon-16" src={uiIconUrl('icon_shield.png')} alt="Disclaimer" />
                <span class="info-modal-title">DISCLAIMER &amp; INFO</span>
              </div>
              <button
                class="px-btn danger"
                id="btn-close-info"
                onClick={() => {
                  store.infoOpen.value = false;
                }}
              >
                Close
              </button>
            </div>

            <div class="px-inset info-section">
              <div class="info-section-label">DISCLAIMER (VIETNAMESE)</div>
              <p>
                <strong>Tuyên bố miễn trừ trách nhiệm:</strong> <strong>HCMUE in Voxels</strong> là <strong>dự án cá nhân phi chính thức, phi thương mại</strong> do
                tác giả độc lập thực hiện phục vụ học tập và trình diễn kỹ thuật đồ họa WebGL/WebGPU 3D.
              </p>
              <p>
                Trang web <strong>không đại diện, không liên kết, không giả mạo và không được bảo trợ</strong> bởi
                Trường Đại học Sư phạm TP.HCM (HCMUE) hay bất kỳ cơ quan, tổ chức nào. Mọi tương tác vật lý voxel chỉ
                là mô phỏng hư cấu và không phản ánh ý kiến hay tác động thực tế nào. Hình ảnh Quốc kỳ và các biểu trưng
                nhà nước đã được chủ động lược bỏ khỏi bản đồ voxel để tuân thủ quy định pháp luật.
              </p>
            </div>

            <div class="px-inset info-section">
              <div class="info-section-label">Unofficial Fan Project Notice (English)</div>
              <p>
                Non-commercial personal portfolio sandbox inspired by campus architecture. No ads, no monetization, no
                user accounts, and no personal data collection. National flags and official state emblems are
                intentionally omitted from the voxel map for legal compliance. Custom blocks stay locally in your
                browser (IndexedDB).
              </p>
              <p>
                Map footprint references inspired by OpenStreetMap contributors (ODbL). For inquiries, edits, or
                takedown requests, contact the author directly via{' '}
                <a
                  href="https://github.com/longme179/hcmue-in-voxels/issues"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  GitHub (@longme179)
                </a>
                .
              </p>
            </div>
          </div>
        </div>
      )}

      <div class="hud-bottom">
        {store.buildToast.value && (
          <div class="px-badge build-toast" id="build-toast" role="status">
            {store.buildToast.value}
          </div>
        )}
        {renderSubpanel()}
        <div class="deck-shell">
          <div class="deck-tabs-row" role="tablist" aria-label="Tool Categories">
            <div class="deck-tabs-group">
              {DECK_TABS.map((tab) => {
                const isActive = deckTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    role="tab"
                    aria-selected={isActive}
                    data-tab={tab.id}
                    title={tab.title}
                    class={`deck-tab ${isActive ? `active tab-${tab.id}` : ''}`}
                    onClick={() => selectDeckTab(tab.id)}
                  >
                    <img class="px-icon px-icon-14" src={tab.icon} alt={tab.label} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
            <div class="px-badge active-power-plaque" id="active-power-plaque">
              {getActivePlaqueText()}
            </div>
          </div>

          <div class="px-deck hotbar-deck" id="tool-dock">
            <button
              class={`hotbar-slot slot-hand ${activeTool === 'hand' ? 'active-sky' : ''}`}
              data-tool="hand"
              title="Divine Hand — Pan & Orbit (H)"
              onClick={() => selectTool('hand')}
            >
              <span class="slot-key">H</span>
              <img class="px-icon px-icon-24" src={uiIconUrl('icon_hand.png')} alt="Hand" />
              <span class="slot-name">Hand</span>
            </button>

            {showFxTools && (
              <>
                <span class="deck-divider" />
                <div class="hotbar-group" id="tool-dock-powers">
                  {FX_TOOLS.map((t) => (
                    <button
                      key={t.id}
                      class={`hotbar-slot ${activeTool === t.id ? 'active' : ''}`}
                      data-tool={t.id}
                      title={`${t.label} (${t.key})`}
                      onClick={() => selectTool(t.id)}
                    >
                      <span class="slot-key">{t.key}</span>
                      <img class="px-icon px-icon-24" src={t.icon} alt={t.label} />
                      <span class="slot-name">{t.label}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {showCreateTools && (
              <>
                <span class="deck-divider" />
                <div class="hotbar-group" id="tool-dock-create">
                  {CREATE_TOOLS.map((t) => (
                    <button
                      key={t.id}
                      class={`hotbar-slot ${activeTool === t.id ? 'active-emerald' : ''}`}
                      data-tool={t.id}
                      title={`${t.label} (${t.key})`}
                      onClick={() => selectTool(t.id)}
                    >
                      <span class="slot-key">{t.key}</span>
                      <img class="px-icon px-icon-24" src={t.icon} alt={t.label} />
                      <span class="slot-name">{t.label}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
