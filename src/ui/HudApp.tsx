import { useEffect, useRef } from 'preact/hooks';
import { uiIconUrl } from '../assetManifest';
import { CAMERA_PRESETS } from '../engine/CameraRig';
import type { SandboxApp } from '../engine/SandboxApp';
import { triggerCleanReload } from '../engine/versionCheck';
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
import type { HudStore } from './hudStore';

interface ToolDef {
  id: ToolId;
  key: string;
  icon: string;
  label: string;
}

const ACTION_TOOLS: readonly ToolDef[] = [
  { id: 'throw', key: '1', icon: uiIconUrl('icon_throw.png'), label: 'Throw' },
  { id: 'meteor', key: '2', icon: uiIconUrl('icon_meteor.png'), label: 'Meteor' },
  { id: 'tornado', key: '3', icon: uiIconUrl('icon_tornado.png'), label: 'Tornado' },
  { id: 'purple', key: '4', icon: uiIconUrl('icon_purple.png'), label: 'Purple' },
  { id: 'laser', key: '5', icon: uiIconUrl('icon_laser.png'), label: 'Laser' },
  { id: 'incursion', key: '6', icon: uiIconUrl('icon_incursion.png'), label: 'Incursion' },
  { id: 'build', key: '7', icon: uiIconUrl('icon_build.png'), label: 'Build' },
  { id: 'npc', key: '8', icon: uiIconUrl('icon_npc.png'), label: 'NPC' },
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

interface HudAppProps {
  app: SandboxApp;
  store: HudStore;
}

export function HudApp({ app, store }: HudAppProps) {
  const settingsRef = useRef<HTMLDivElement>(null);
  const settingsBtnRef = useRef<HTMLButtonElement>(null);

  const selectTool = (tool: ToolId): void => {
    store.activeTool.value = tool;
    app.setTool(tool);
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
      const toolByKey = ACTION_TOOLS.find((t) => t.key === e.key);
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

    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [app, store]);

  const activeTool = store.activeTool.value;
  const cameraMode = store.cameraMode.value;
  const timeScale = store.timeScale.value;
  const lighting = store.lighting.value;
  const quality = store.quality.value;
  const settingsOpen = store.settingsOpen.value;
  const pendingUpdate = store.pendingUpdateVersion.value;

  const renderSubpanel = () => {
    if (activeTool === 'throw') {
      const cur = store.projectileKind.value;
      return (
        <div class="px-panel sub-bar" id="tool-subpanel">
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
        <div class="px-panel sub-bar" id="tool-subpanel">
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
      const count = store.tornadoCount.value;
      return (
        <div class={`px-panel sub-bar ${count === 0 ? 'hidden' : ''}`} id="tool-subpanel">
          {count > 0 && (
            <button
              class="px-btn danger"
              id="btn-clear-tornado"
              onClick={() => app.tools.clearTornadoes()}
            >
              Clear ({count})
            </button>
          )}
        </div>
      );
    }

    if (activeTool === 'purple') {
      const isMax = store.purpleMaxMode.value;
      return (
        <div class="px-panel sub-bar" id="tool-subpanel">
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
        <div class="px-panel sub-bar" id="tool-subpanel">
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
      const blockCount = store.placedBlockCount.value;
      const hasSaved = store.hasSavedBuilds.value;
      return (
        <div class="px-panel sub-bar" id="tool-subpanel">
          <button
            class={`px-btn ${mode === 'place' ? 'active' : ''}`}
            data-bmode="place"
            title="Place voxel blocks (LMB)"
            onClick={() => setBuildMode('place')}
          >
            Place
          </button>
          <button
            class={`px-btn ${mode === 'erase' ? 'active danger' : ''}`}
            data-bmode="erase"
            title="Erase placed blocks (or Alt+Click)"
            onClick={() => setBuildMode('erase')}
          >
            Erase
          </button>
          <span class="px-sep" />
          {BRUSH_SIZES.map((sz) => (
            <button
              key={sz}
              class={`px-btn ${brush === sz ? 'active' : ''}`}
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
          {(blockCount > 0 || hasSaved) && (
            <>
              <span class="px-sep" />
              <button
                class="px-btn danger"
                id="btn-clear-builds"
                title="Delete all saved custom blocks"
                onClick={() => void app.tools.clearUserBuilds()}
              >
                {blockCount > 0 ? `Clear (${blockCount})` : 'Clear Saved'}
              </button>
            </>
          )}
        </div>
      );
    }

    if (activeTool === 'npc') {
      const batch = store.npcSpawnBatch.value;
      const npcCount = store.npcCount.value;
      return (
        <div class="px-panel sub-bar" id="tool-subpanel">
          {NPC_BATCHES.map((b) => (
            <button
              key={b}
              class={`px-btn ${batch === b ? 'active' : ''}`}
              data-npcbatch={b}
              title={`Click map to spawn ${b} NPC${b > 1 ? 's' : ''}`}
              onClick={() => setNpcSpawnBatch(b)}
            >
              x{b}
            </button>
          ))}
          <span class="px-sep" />
          <button
            class="px-btn warm"
            id="btn-spawn-crowd"
            title="Spawn 50 students across HCMUE"
            onClick={() => app.tools.spawnNpcCrowd(50)}
          >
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

    return <div class="px-panel sub-bar hidden" id="tool-subpanel" />;
  };

  return (
    <>
      <div class="px-panel hud-top-left">
        <button
          class={`px-btn ${cameraMode === 'orbit' ? 'active' : ''}`}
          data-cam="orbit"
          title="Orbit Camera"
          onClick={() => setCameraMode('orbit')}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_orbit.png')} alt="Orbit" />
          Orbit
        </button>
        <button
          class={`px-btn ${cameraMode === 'drone' ? 'active' : ''}`}
          data-cam="drone"
          title="Free-Fly (WASD + RMB)"
          onClick={() => setCameraMode('drone')}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_drone.png')} alt="Drone" />
          Fly
        </button>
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
          title="0.2x"
          onClick={() => setTimeScale(0.2)}
        >
          0.2x
        </button>
        <button
          class={`px-btn ${timeScale === 0.5 ? 'active' : ''}`}
          data-time="0.5"
          title="0.5x"
          onClick={() => setTimeScale(0.5)}
        >
          0.5x
        </button>
        <button
          class={`px-btn px-btn-icon-only ${timeScale === 1 ? 'active' : ''}`}
          data-time="1"
          title="1x"
          onClick={() => setTimeScale(1)}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_play.png')} alt="1x" />
        </button>
        <span class="px-sep" />
        <button
          class={`px-btn px-btn-icon-only ${lighting === 'day' ? 'active' : ''}`}
          data-light="day"
          title="Day"
          onClick={() => setLighting('day')}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_day.png')} alt="Day" />
        </button>
        <button
          class={`px-btn px-btn-icon-only ${lighting === 'sunset' ? 'active' : ''}`}
          data-light="sunset"
          title="Sunset"
          onClick={() => setLighting('sunset')}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_sunset.png')} alt="Sunset" />
        </button>
        <button
          class={`px-btn px-btn-icon-only ${lighting === 'night' ? 'active' : ''}`}
          data-light="night"
          title="Night"
          onClick={() => setLighting('night')}
        >
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_night.png')} alt="Night" />
        </button>
        <span class="px-sep" />
        <button
          ref={settingsBtnRef}
          class={`px-btn ${settingsOpen ? 'active' : ''}`}
          id="btn-settings"
          title="Graphics Settings"
          onClick={(e) => {
            e.stopPropagation();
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
          <img class="px-icon px-icon-16" src={uiIconUrl('icon_reset.png')} alt="Update" />
          Update
        </button>
        <button
          class="px-btn danger"
          id="btn-reset-island"
          title="Reset (R)"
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
        <div class="settings-section-title">Graphics</div>
        <div class="settings-gfx-row">
          <button
            class={`px-btn gfx-card ${quality === 'low' ? 'active' : ''}`}
            data-quality="low"
            title="Low — No Shadows"
            onClick={() => setQuality('low')}
          >
            <img class="px-icon px-icon-16" src={uiIconUrl('icon_gfx_low.png')} alt="Low" />
            <span class="gfx-label">Low</span>
          </button>
          <button
            class={`px-btn gfx-card ${quality === 'medium' ? 'active' : ''}`}
            data-quality="medium"
            title="Medium — Balanced"
            onClick={() => setQuality('medium')}
          >
            <img class="px-icon px-icon-16" src={uiIconUrl('icon_gfx_med.png')} alt="Medium" />
            <span class="gfx-label">Medium</span>
          </button>
          <button
            class={`px-btn gfx-card ${quality === 'high' ? 'active' : ''}`}
            data-quality="high"
            title="High — Crisp Shadows"
            onClick={() => setQuality('high')}
          >
            <img class="px-icon px-icon-16" src={uiIconUrl('icon_gfx_high.png')} alt="High" />
            <span class="gfx-label">High</span>
          </button>
        </div>
      </div>

      <div class="hud-bottom">
        {renderSubpanel()}
        <div class="hotbar-row">
          <div class="px-panel hotbar-hand">
            <button
              class={`hotbar-slot ${activeTool === 'hand' ? 'active' : ''}`}
              data-tool="hand"
              title="Hand — Pan & Orbit (H)"
              onClick={() => selectTool('hand')}
            >
              <span class="slot-key">H</span>
              <img class="px-icon px-icon-20" src={uiIconUrl('icon_hand.png')} alt="Hand" />
              <span class="slot-name">Hand</span>
            </button>
          </div>
          <div class="px-panel hotbar" id="tool-dock">
            {ACTION_TOOLS.map((t) => (
              <button
                key={t.id}
                class={`hotbar-slot ${activeTool === t.id ? 'active' : ''}`}
                data-tool={t.id}
                title={`${t.label} (${t.key})`}
                onClick={() => selectTool(t.id)}
              >
                <span class="slot-key">{t.key}</span>
                <img class="px-icon px-icon-20" src={t.icon} alt={t.label} />
                <span class="slot-name">{t.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
