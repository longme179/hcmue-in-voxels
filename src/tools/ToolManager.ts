import * as THREE from 'three';
import type { CameraRig } from '../engine/CameraRig';
import type { NpcSystem } from '../npc/NpcSystem';
import {
  BUILD_MATERIALS,
  type BuildBrushSize,
  type BuildMaterialId,
  type BuildMode,
  type NpcSpawnBatch,
  type ProjectileKind,
  type ToolId,
} from '../types';
import type { VoxelWorld } from '../voxel/VoxelWorld';
import {
  BUILD_HASH_PREFIX,
  MAX_URL_TOKEN_CHARS,
  decodeBuildBytes,
  decodeBuildFromUrlToken,
  encodeBuildBytes,
  encodeBuildToUrlToken,
} from '../voxel/BuildShare';
import {
  createHollowPurpleVisual,
  createIncursionVisual,
  createMeteorMesh,
  createOrbitalLaserVisual,
  createProjectileMesh,
  createTornadoVisual,
  type HollowPurpleVisualRig,
  type IncursionVisualRig,
} from './ToolVisuals';

interface ActiveTornado {
  mesh: THREE.Group;
  pos: THREE.Vector3;
  age: number;
  wanderAngle: number;
}

interface ActiveHollowPurple {
  rig: HollowPurpleVisualRig;
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  perp: THREE.Vector3;
  upAxis: THREE.Vector3;
  age: number;
  eraseRadius: number;
  speed: number;
  maxDistance: number;
  traveled: number;
  carveTimer: number;
  ringTimer: number;
  fused: boolean;
}

export type IncursionState = 'idle' | 'active' | 'crashed';

interface ActiveIncursion {
  rig: IncursionVisualRig;
  age: number;
  currentY: number;
  portalCloseStartAge: number;
  shatterStartAge: number;
  clipCleared: boolean;
  shatterStarted: boolean;
  crashed: boolean;
  sparkTimer: number;
  tmpPos: THREE.Vector3;
  tmpQuat: THREE.Quaternion;
  tmpEuler: THREE.Euler;
}

export interface ToolStateCallbacks {
  onActiveTornadoCountChange?: (count: number) => void;
  onIncursionStateChange?: (state: IncursionState) => void;
  onIncursionIntensity?: (intensity: number) => void;
  onPortalLightIntensity?: (intensity: number) => void;
  onPlacedBlockCountChange?: (count: number, hasSaved: boolean) => void;
  onNpcCountChange?: (count: number) => void;
}

const PIERCE_SAMPLE_DEPTHS_M = [0, 5.5, 11.5, 17.5, 23.5];
const PURPLE_FUSE_TIME_SEC = 0.78;
const PURPLE_LAUNCH_TIME_SEC = 1.05;
const INCURSION_PORTAL_Y = 420;
const INCURSION_EMERGE_START_Y = 506;
const INCURSION_CLIP_CLEAR_Y = 286;
const INCURSION_CONTACT_SLOW_Y = 148;
const INCURSION_SHATTER_START_Y = 10;
const INCURSION_FINAL_DECK_Y = 2;
const INCURSION_DESCENT_SPEED_MPS = 15.0;
const INCURSION_CONTACT_SPEED_MPS = 6.5;
const INCURSION_YAW_RAD = THREE.MathUtils.degToRad(10);
const INCURSION_FINAL_TILT_X = THREE.MathUtils.degToRad(3.2);
const INCURSION_FINAL_TILT_Z = THREE.MathUtils.degToRad(-2.2);
const INCURSION_PORTAL_OPEN_SEC = 4.5;
const INCURSION_PORTAL_CLOSE_DUR_SEC = 4.0;
const INCURSION_SHATTER_DUR_SEC = 6.5;
const INCURSION_SHATTER_MAX_RADIUS = 460;

export class ToolManager {
  private scene: THREE.Scene;
  private domElement: HTMLElement;
  private cameraRig: CameraRig;
  private voxelWorld: VoxelWorld;
  private npcSystem: NpcSystem;
  private callbacks: ToolStateCallbacks;

  private activeTool: ToolId = 'hand';
  private projectileKind: ProjectileKind = 'breacher';
  private purpleMaxMode = false;
  private buildMode: BuildMode = 'place';
  private buildBrushSize: BuildBrushSize = 2;
  private buildMaterial: BuildMaterialId = 1;
  private npcSpawnBatch: NpcSpawnBatch = 5;

  private raycaster = new THREE.Raycaster();
  private pointerNDC = new THREE.Vector2();
  private pointerDownPos = new THREE.Vector2();
  private isPointerDown = false;
  private draggedFar = false;

  private tornadoes: ActiveTornado[] = [];
  private tornadoSteering = false;
  private hollowPurples: ActiveHollowPurple[] = [];
  private activeIncursion: ActiveIncursion | null = null;

  private laserActive = false;
  private laserMesh: THREE.Group;
  private laserHitPos = new THREE.Vector3();
  private laserPulseTimer = 0;

  private showerRemaining = 0;
  private showerCooldown = 0;

  private reticle: THREE.Mesh;
  private buildGhostGroup: THREE.Group;
  private buildGhostFillMat: THREE.MeshBasicMaterial;
  private buildGhostLineMat: THREE.LineBasicMaterial;
  private reticleDirty = false;
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  constructor(
    scene: THREE.Scene,
    domElement: HTMLElement,
    cameraRig: CameraRig,
    voxelWorld: VoxelWorld,
    npcSystem: NpcSystem,
    callbacks: ToolStateCallbacks = {}
  ) {
    this.scene = scene;
    this.domElement = domElement;
    this.cameraRig = cameraRig;
    this.voxelWorld = voxelWorld;
    this.npcSystem = npcSystem;
    this.callbacks = callbacks;

    const retGeo = new THREE.RingGeometry(1.8, 2.5, 24);
    retGeo.rotateX(-Math.PI / 2);
    this.reticle = new THREE.Mesh(
      retGeo,
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.reticle.visible = false;
    this.scene.add(this.reticle);

    this.buildGhostGroup = new THREE.Group();
    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.buildGhostFillMat = new THREE.MeshBasicMaterial({
      color: 0xd8d6d0,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    const ghostFill = new THREE.Mesh(unitBox, this.buildGhostFillMat);
    this.buildGhostLineMat = new THREE.LineBasicMaterial({ color: 0xfef08a });
    const ghostEdges = new THREE.LineSegments(new THREE.EdgesGeometry(unitBox), this.buildGhostLineMat);
    this.buildGhostGroup.add(ghostFill, ghostEdges);
    this.buildGhostGroup.visible = false;
    this.scene.add(this.buildGhostGroup);

    this.laserMesh = createOrbitalLaserVisual();
    this.laserMesh.visible = false;
    this.scene.add(this.laserMesh);

    this.bindInput();
  }

  private bindInput(): void {
    this.domElement.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.isPointerDown = true;
      this.draggedFar = false;
      this.pointerDownPos.set(e.clientX, e.clientY);
      this.updatePointerNDC(e);

      if (this.activeTool === 'hand') {
        return;
      } else if (this.activeTool === 'laser') {
        this.startLaser();
      } else if (this.activeTool === 'tornado' && this.tornadoes.length > 0 && e.shiftKey) {
        this.tornadoSteering = true;
        this.cameraRig.setOrbitEnabled(false);
      }
    });

    window.addEventListener('pointermove', (e) => {
      this.updatePointerNDC(e);
      if (this.isPointerDown) {
        const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
        if (dist > 7) this.draggedFar = true;
      }
      if (this.laserActive) {
        this.updateLaserTarget();
      } else if (this.tornadoSteering && this.tornadoes.length > 0) {
        const hit = this.raycastSurface();
        if (hit) {
          this.tornadoes[this.tornadoes.length - 1].pos.x = hit.point.x;
          this.tornadoes[this.tornadoes.length - 1].pos.z = hit.point.z;
        }
      } else {
        this.reticleDirty = true;
      }
    });

    window.addEventListener('pointerup', (e) => {
      if (e.button !== 0 || !this.isPointerDown) return;
      this.isPointerDown = false;
      this.updatePointerNDC(e);

      if (this.laserActive) {
        this.laserActive = false;
        this.laserMesh.visible = false;
        this.cameraRig.setOrbitEnabled(true);
        return;
      }
      if (this.tornadoSteering) {
        this.tornadoSteering = false;
        this.cameraRig.setOrbitEnabled(true);
        return;
      }

      if (this.draggedFar || this.activeTool === 'hand') return;

      if (this.activeTool === 'throw') {
        this.fireThrowable();
      } else if (this.activeTool === 'meteor') {
        this.summonMeteorAtCursor();
      } else if (this.activeTool === 'tornado') {
        this.spawnTornadoAtCursor();
      } else if (this.activeTool === 'purple') {
        this.fireHollowPurpleAtCursor();
      } else if (this.activeTool === 'incursion') {
        this.triggerIncursionAtCursor();
      } else if (this.activeTool === 'build') {
        this.applyBuildAtCursor(e.altKey);
      } else if (this.activeTool === 'npc') {
        this.spawnNpcsAtCursor();
      }
    });
  }

  private updatePointerNDC(e: PointerEvent): void {
    const rect = this.domElement.getBoundingClientRect();
    this.pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private raycastSurface(): {
    point: THREE.Vector3;
    normal: THREE.Vector3;
    distance: number;
  } | null {
    this.raycaster.setFromCamera(this.pointerNDC, this.cameraRig.camera);
    const hit = this.voxelWorld.raycastVoxels(this.raycaster.ray.origin, this.raycaster.ray.direction, 1400);
    if (hit) {
      return { point: hit.point, normal: hit.normal, distance: hit.distance };
    }
    const pt = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(this.groundPlane, pt)) {
      if (Math.hypot(pt.x, pt.z) <= Math.max(this.voxelWorld.manifest.islandRx, this.voxelWorld.manifest.islandRy) + 40) {
        return {
          point: pt,
          normal: new THREE.Vector3(0, 1, 0),
          distance: this.cameraRig.camera.position.distanceTo(pt),
        };
      }
    }
    return null;
  }

  private updateReticle(): void {
    if (this.activeTool === 'hand') {
      this.reticle.visible = false;
      this.buildGhostGroup.visible = false;
      return;
    }
    const hit = this.raycastSurface();
    if (!hit) {
      this.reticle.visible = false;
      this.buildGhostGroup.visible = false;
      return;
    }
    if (this.activeTool === 'build') {
      this.reticle.visible = false;
      const isErase = this.buildMode === 'erase';
      const box = this.voxelWorld.sparseGrid.computePreviewBox(
        hit.point,
        hit.normal,
        this.buildBrushSize,
        isErase
      );
      this.buildGhostGroup.visible = true;
      this.buildGhostGroup.position.copy(box.center);
      this.buildGhostGroup.scale.setScalar(box.size + 0.03);
      if (isErase) {
        this.buildGhostFillMat.color.setHex(0xef4444);
        this.buildGhostLineMat.color.setHex(0xfca5a5);
      } else {
        const matDef = BUILD_MATERIALS.find((m) => m.id === this.buildMaterial);
        this.buildGhostFillMat.color.set(matDef?.hex ?? '#d8d6d0');
        this.buildGhostLineMat.color.setHex(0xfef08a);
      }
      return;
    }

    this.buildGhostGroup.visible = false;
    this.reticle.visible = true;
    this.reticle.position.copy(hit.point).addScaledVector(hit.normal, 0.25);
    const mat = this.reticle.material as THREE.MeshBasicMaterial;
    if (this.activeTool === 'meteor') {
      mat.color.setHex(0xff6b2b);
      this.reticle.scale.setScalar(2.6);
    } else if (this.activeTool === 'tornado') {
      mat.color.setHex(0x94d2ff);
      this.reticle.scale.setScalar(3.2);
    } else if (this.activeTool === 'purple') {
      mat.color.setHex(0xc084fc);
      this.reticle.scale.setScalar(this.purpleMaxMode ? 4.4 : 3.2);
    } else if (this.activeTool === 'laser') {
      mat.color.setHex(0x22d3ee);
      this.reticle.scale.setScalar(1.5);
    } else if (this.activeTool === 'incursion') {
      mat.color.setHex(0xf97316);
      this.reticle.scale.setScalar(5.5);
    } else if (this.activeTool === 'npc') {
      mat.color.setHex(0x10b981);
      this.reticle.scale.setScalar(1.7);
    } else {
      mat.color.setHex(0x38bdf8);
      this.reticle.scale.setScalar(1.2);
    }
  }

  private applyBuildAtCursor(altErase: boolean): void {
    const hit = this.raycastSurface();
    if (!hit) return;
    if (this.buildMode === 'erase' || altErase) {
      this.voxelWorld.eraseBuildBrushAt(hit.point, hit.normal, this.buildBrushSize);
    } else {
      this.voxelWorld.sparseGrid.placeBrushAt(hit.point, hit.normal, this.buildBrushSize, this.buildMaterial);
    }
    this.reticleDirty = true;
  }

  public async exportBuildFile(): Promise<{ ok: boolean; message: string }> {
    const entries = this.voxelWorld.sparseGrid.exportChunkRecords();
    if (entries.length === 0) {
      return { ok: false, message: 'No blocks to export' };
    }
    const bytes = await encodeBuildBytes(entries);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'hcmue-build.hcmuebuild';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    return {
      ok: true,
      message: `Exported ${this.voxelWorld.sparseGrid.getTotalSolidCount()} blocks`,
    };
  }

  public async shareBuildLink(): Promise<{ ok: boolean; message: string; url?: string }> {
    const entries = this.voxelWorld.sparseGrid.exportChunkRecords();
    if (entries.length === 0) {
      return { ok: false, message: 'Place blocks first' };
    }
    const token = await encodeBuildToUrlToken(entries);
    if (token.length > MAX_URL_TOKEN_CHARS) {
      return { ok: false, message: 'Too large for URL, use Export' };
    }
    const shareUrl = `${window.location.origin}${window.location.pathname}${BUILD_HASH_PREFIX}${token}`;
    try {
      window.history.replaceState(null, '', `${BUILD_HASH_PREFIX}${token}`);
    } catch {}
    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(shareUrl);
        copied = true;
      } catch {}
    }
    return {
      ok: true,
      url: shareUrl,
      message: copied ? 'Share link copied' : 'URL updated',
    };
  }

  public async importBuildFromFile(file: File): Promise<{ ok: boolean; importedVoxels: number; message: string }> {
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      let entries;
      if (file.name.endsWith('.txt') || buf[0] === 0x23 || buf[0] === 0x68) {
        const text = new TextDecoder().decode(buf);
        entries = await decodeBuildFromUrlToken(text);
      } else {
        entries = await decodeBuildBytes(buf);
      }
      const res = await this.voxelWorld.sparseGrid.importChunkRecords(entries, this.voxelWorld.world, 'merge');
      return {
        ok: true,
        importedVoxels: res.importedVoxels,
        message: `Imported ${res.importedVoxels} blocks`,
      };
    } catch (err) {
      return {
        ok: false,
        importedVoxels: 0,
        message: err instanceof Error ? err.message : 'Invalid build file',
      };
    }
  }

  public async importBuildFromToken(rawInput: string): Promise<{ ok: boolean; importedVoxels: number; message: string }> {
    try {
      const entries = await decodeBuildFromUrlToken(rawInput);
      const res = await this.voxelWorld.sparseGrid.importChunkRecords(entries, this.voxelWorld.world, 'merge');
      return {
        ok: true,
        importedVoxels: res.importedVoxels,
        message: `Loaded ${res.importedVoxels} shared blocks`,
      };
    } catch (err) {
      return {
        ok: false,
        importedVoxels: 0,
        message: err instanceof Error ? err.message : 'Invalid share link',
      };
    }
  }

  private spawnNpcsAtCursor(): void {
    const hit = this.raycastSurface();
    if (!hit) return;
    this.npcSystem.spawnAt(hit.point, this.npcSpawnBatch);
  }

  private fireThrowable(): void {
    const hit = this.raycastSurface();
    const camPos = this.cameraRig.camera.position;
    this.raycaster.setFromCamera(this.pointerNDC, this.cameraRig.camera);
    const dir = hit ? hit.point.clone().sub(camPos).normalize() : this.raycaster.ray.direction.clone().normalize();

    const spec = createProjectileMesh(this.projectileKind);
    const spawnPos = camPos.clone().addScaledVector(dir, 10);
    const dist = hit ? hit.distance : 150;
    const arcLift = spec.isBreacher ? Math.min(0.08, dist * 0.0002) : Math.min(0.24, dist * 0.0005);
    const launchDir = dir.clone();
    launchDir.y += arcLift;
    launchDir.normalize();

    this.voxelWorld.spawnProjectile({
      mesh: spec.mesh,
      pos: spawnPos,
      vel: launchDir.multiplyScalar(spec.speed),
      radius: spec.radius,
      mass: spec.mass,
      power: spec.power,
      isBreacher: spec.isBreacher ?? false,
      restitution: this.projectileKind === 'bowling' ? 0.52 : 0.28,
      maxAge: 16,
    });
  }

  private summonMeteorAt(target: THREE.Vector3, radius = 7.5): void {
    const angle = Math.random() * Math.PI * 2;
    const spawnPos = new THREE.Vector3(target.x + Math.cos(angle) * 140, target.y + 260, target.z + Math.sin(angle) * 140);
    const dir = target.clone().sub(spawnPos).normalize();
    const mesh = createMeteorMesh(radius);
    const blastRadius = radius * 2.15;

    this.voxelWorld.spawnProjectile({
      mesh,
      pos: spawnPos,
      vel: dir.multiplyScalar(170),
      radius,
      mass: 2200,
      power: radius * 300,
      isMeteor: true,
      maxAge: 9,
      onImpact: (impactPos) => {
        this.voxelWorld.carveSphere(impactPos, blastRadius, 34, {
          fireVfx: true,
          scorch: true,
          shockColor: 0xff8833,
          maxDebrisSpawn: 190,
        });
      },
    });
  }

  private summonMeteorAtCursor(): void {
    const hit = this.raycastSurface();
    if (!hit) return;
    this.summonMeteorAt(hit.point, 7.5);
  }

  public triggerMeteorShower(): void {
    this.showerRemaining = 12;
    this.showerCooldown = 0;
  }

  private spawnTornadoAtCursor(): void {
    const hit = this.raycastSurface();
    if (!hit) return;
    if (this.tornadoes.length >= 2) {
      const old = this.tornadoes.shift()!;
      this.scene.remove(old.mesh);
    }
    const mesh = createTornadoVisual();
    mesh.position.set(hit.point.x, 0, hit.point.z);
    this.scene.add(mesh);
    this.tornadoes.push({
      mesh,
      pos: new THREE.Vector3(hit.point.x, 0, hit.point.z),
      age: 0,
      wanderAngle: Math.random() * Math.PI * 2,
    });
    this.callbacks.onActiveTornadoCountChange?.(this.tornadoes.length);
  }

  public clearTornadoes(): void {
    for (const t of this.tornadoes) this.scene.remove(t.mesh);
    this.tornadoes = [];
    this.callbacks.onActiveTornadoCountChange?.(0);
  }

  private computeLevelFlightDirection(from: THREE.Vector3, target: THREE.Vector3): THREE.Vector3 {
    const rawDir = target.clone().sub(from).normalize();
    const horizDir = new THREE.Vector3(target.x - from.x, 0, target.z - from.z);
    if (horizDir.lengthSq() < 0.01) horizDir.set(0, 0, -1);
    horizDir.normalize();
    const dir = rawDir.lerp(horizDir, 0.62).normalize();
    dir.y = THREE.MathUtils.clamp(dir.y, -0.18, 0.14);
    return dir.normalize();
  }

  private fireHollowPurpleAtCursor(): void {
    const hit = this.raycastSurface();
    const camPos = this.cameraRig.camera.position;
    this.raycaster.setFromCamera(this.pointerNDC, this.cameraRig.camera);
    const targetPt = hit
      ? hit.point.clone()
      : camPos.clone().addScaledVector(this.raycaster.ray.direction, 180);

    const dir = this.computeLevelFlightDirection(camPos, targetPt);

    const startPos = targetPt.clone().addScaledVector(dir, -32);
    startPos.y = Math.max(10.5, targetPt.y + 3.0);

    const worldUp = new THREE.Vector3(0, 1, 0);
    const perp = new THREE.Vector3().crossVectors(dir, worldUp);
    if (perp.lengthSq() < 0.01) perp.set(1, 0, 0);
    perp.normalize();
    const upAxis = new THREE.Vector3().crossVectors(perp, dir).normalize();

    const isMax = this.purpleMaxMode;
    const rig = createHollowPurpleVisual(isMax ? 1.48 : 1.0);
    rig.group.position.copy(startPos);
    this.scene.add(rig.group);

    this.hollowPurples.push({
      rig,
      pos: startPos,
      dir,
      perp,
      upAxis,
      age: 0,
      eraseRadius: isMax ? 17.5 : 11.5,
      speed: isMax ? 105 : 118,
      maxDistance: 520,
      traveled: 0,
      carveTimer: 0,
      ringTimer: 0,
      fused: false,
    });
  }

  public setPurpleMaxMode(max: boolean): void {
    this.purpleMaxMode = max;
  }

  public isPurpleMaxMode(): boolean {
    return this.purpleMaxMode;
  }

  private carvePiercingLaserBeam(hitPoint: THREE.Vector3): void {
    this.raycaster.setFromCamera(this.pointerNDC, this.cameraRig.camera);
    const dir = this.raycaster.ray.direction.clone().normalize();
    for (let i = 0; i < PIERCE_SAMPLE_DEPTHS_M.length; i++) {
      const pt = hitPoint.clone().addScaledVector(dir, PIERCE_SAMPLE_DEPTHS_M[i]);
      if (pt.y < 0.2) pt.y = 0.4;
      this.voxelWorld.carveSphere(pt, 3.8, 22, {
        fireVfx: i === 0,
        scorch: i === 0,
        shockColor: 0x22d3ee,
        maxDebrisSpawn: i === 0 ? 45 : 22,
      });
    }
  }

  private startLaser(): void {
    const hit = this.raycastSurface();
    if (!hit) return;
    this.laserActive = true;
    this.laserHitPos.copy(hit.point);
    this.laserMesh.position.copy(hit.point);
    this.laserMesh.visible = true;
    this.laserPulseTimer = 0;
    this.cameraRig.setOrbitEnabled(false);
    this.carvePiercingLaserBeam(hit.point);
  }

  private updateLaserTarget(): void {
    const hit = this.raycastSurface();
    if (!hit) return;
    this.laserHitPos.lerp(hit.point, 0.42);
    this.laserMesh.position.copy(this.laserHitPos);
  }

  private stepHollowPurpleConvergence(hp: ActiveHollowPurple, simDt: number, realDt: number): void {
    const rig = hp.rig;
    const t = hp.age / PURPLE_FUSE_TIME_SEC;
    const sep = (1 - t * t) * (rig.baseRadius * 2.1);
    const angle = t * t * Math.PI * 3.5;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const ox = (hp.perp.x * cosA + hp.upAxis.x * sinA) * sep;
    const oy = (hp.perp.y * cosA + hp.upAxis.y * sinA) * sep;
    const oz = (hp.perp.z * cosA + hp.upAxis.z * sinA) * sep;

    rig.blueOrb.visible = true;
    rig.redOrb.visible = true;
    rig.purpleGroup.visible = false;
    rig.blueOrb.position.set(ox, oy, oz);
    rig.redOrb.position.set(-ox, -oy, -oz);
    rig.blueOrb.rotation.y += realDt * 8;
    rig.redOrb.rotation.y -= realDt * 8;

    if (simDt > 0) {
      this.voxelWorld.debris.pullVoxels(hp.pos.x, hp.pos.y, hp.pos.z, hp.eraseRadius * 3.5, 45, simDt);
      if (Math.random() < simDt * 18) {
        this.voxelWorld.debris.burstPurpleEnergy(hp.pos.clone().add(rig.blueOrb.position), 1, 3.5, 'blue');
        this.voxelWorld.debris.burstPurpleEnergy(hp.pos.clone().add(rig.redOrb.position), 1, 3.5, 'red');
      }
    }
  }

  private stepHollowPurpleFlight(hp: ActiveHollowPurple, simDt: number, realDt: number): void {
    const rig = hp.rig;
    if (!hp.fused) {
      hp.fused = true;
      rig.blueOrb.visible = false;
      rig.redOrb.visible = false;
      rig.purpleGroup.visible = true;
      rig.flashMesh.visible = true;
      this.voxelWorld.debris.spawnShockwave(hp.pos, hp.eraseRadius * 2.8, 0xc084fc);
      this.voxelWorld.debris.burstPurpleEnergy(hp.pos, 24, hp.eraseRadius * 0.9, 'purple');
      this.voxelWorld.erodeHollowPurple(hp.pos, hp.eraseRadius * 1.05, hp.dir);
    }

    const flashAge = hp.age - PURPLE_FUSE_TIME_SEC;
    const flashMat = rig.flashMesh.material as THREE.MeshBasicMaterial;
    if (flashAge < 0.35) {
      const ft = flashAge / 0.35;
      rig.flashMesh.visible = true;
      rig.flashMesh.scale.setScalar(0.8 + ft * 2.2);
      flashMat.opacity = 0.85 * (1 - ft);
    } else {
      rig.flashMesh.visible = false;
    }

    const swell = Math.min(1.0, 0.45 + (hp.age - PURPLE_FUSE_TIME_SEC) * 3.2);
    const pulse = 1.0 + 0.05 * Math.sin(hp.age * 34);
    rig.purpleGroup.scale.setScalar(swell * pulse);
    rig.purpleCore.rotation.y += realDt * 4.5;
    rig.purpleInnerShell.rotation.y -= realDt * 6.0;
    rig.purpleInnerShell.rotation.x += realDt * 3.2;
    rig.purpleOuterShell.rotation.z += realDt * 5.2;
    rig.rings[0].rotation.z += realDt * 10;
    rig.rings[1].rotation.x += realDt * 8.5;
    rig.rings[2].rotation.y -= realDt * 12;

    const stepQ = Math.max(0.8, rig.baseRadius * 0.14);
    for (let b = 0; b < rig.bolts.length; b++) {
      const boltGrp = rig.bolts[b];
      const theta = (b / rig.bolts.length) * Math.PI * 2 + hp.age * 6.5;
      const phi = Math.sin(hp.age * 8 + b * 2.1) * 1.05;
      const dirX = Math.cos(theta) * Math.cos(phi);
      const dirY = Math.sin(phi);
      const dirZ = Math.sin(theta) * Math.cos(phi);
      for (let s = 0; s < boltGrp.children.length; s++) {
        const cube = boltGrp.children[s];
        const r = rig.baseRadius * (0.65 + (s / 5) * 1.45);
        const jitter = s === 0 ? 0 : rig.baseRadius * 0.28;
        cube.position.set(
          Math.round((dirX * r + (Math.random() - 0.5) * jitter) / stepQ) * stepQ,
          Math.round((dirY * r + (Math.random() - 0.5) * jitter) / stepQ) * stepQ,
          Math.round((dirZ * r + (Math.random() - 0.5) * jitter) / stepQ) * stepQ
        );
      }
    }

    if (hp.age >= PURPLE_LAUNCH_TIME_SEC && simDt > 0) {
      const stepDist = hp.speed * simDt;
      hp.pos.addScaledVector(hp.dir, stepDist);
      hp.traveled += stepDist;
      rig.group.position.copy(hp.pos);

      hp.carveTimer -= simDt;
      if (hp.carveTimer <= 0) {
        hp.carveTimer = 0.06;
        this.voxelWorld.erodeHollowPurple(hp.pos, hp.eraseRadius, hp.dir);
        this.voxelWorld.debris.burstPurpleEnergy(hp.pos, 6, hp.eraseRadius * 0.75, 'purple');
      }

      hp.ringTimer -= simDt;
      if (hp.ringTimer <= 0) {
        hp.ringTimer = 0.2;
        this.voxelWorld.debris.spawnShockwave(hp.pos, hp.eraseRadius * 1.85, 0xa855f7);
      }
    }
  }

  public triggerIncursion(): void {
    if (this.activeIncursion) return;

    const rig = createIncursionVisual();
    rig.group.position.set(0, INCURSION_PORTAL_Y, 0);
    rig.portalGroup.position.set(0, 0, 0);
    rig.portalGroup.scale.setScalar(0.02);
    rig.godRayGroup.visible = false;
    rig.godRayUniforms.uOpacity.value = 0;
    this.scene.add(rig.group);

    const startPos = new THREE.Vector3(0, INCURSION_EMERGE_START_Y, 0);
    const startQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, INCURSION_YAW_RAD, 0, 'YXZ'));
    this.voxelWorld.spawnIncursionMirrorIsland(INCURSION_PORTAL_Y, startPos, startQuat);
    this.voxelWorld.mirrorIslandRoot.visible = false;

    this.activeIncursion = {
      rig,
      age: 0,
      currentY: INCURSION_EMERGE_START_Y,
      portalCloseStartAge: -1,
      shatterStartAge: -1,
      clipCleared: false,
      shatterStarted: false,
      crashed: false,
      sparkTimer: 0,
      tmpPos: startPos.clone(),
      tmpQuat: startQuat.clone(),
      tmpEuler: new THREE.Euler(0, INCURSION_YAW_RAD, 0, 'YXZ'),
    };
    this.callbacks.onIncursionStateChange?.('active');
  }

  public triggerIncursionAtCenter(): void {
    this.triggerIncursion();
  }

  private triggerIncursionAtCursor(): void {
    this.triggerIncursion();
  }

  public abortIncursion(): void {
    if (!this.activeIncursion) return;
    this.scene.remove(this.activeIncursion.rig.group);
    this.activeIncursion = null;
    this.voxelWorld.setZeroGravity(false);
    this.voxelWorld.destroyIncursionMirrorIsland();
    this.callbacks.onIncursionIntensity?.(0);
    this.callbacks.onPortalLightIntensity?.(0);
    this.callbacks.onIncursionStateChange?.('idle');
  }

  public isIncursionActive(): boolean {
    return this.activeIncursion !== null;
  }

  private stepIncursion(simDt: number, realDt: number): void {
    const inc = this.activeIncursion;
    if (!inc) return;
    inc.age += simDt;
    const rig = inc.rig;

    const descentProgress = THREE.MathUtils.clamp(
      (INCURSION_EMERGE_START_Y - inc.currentY) / (INCURSION_EMERGE_START_Y - INCURSION_SHATTER_START_Y),
      0,
      1
    );
    const skyIntensity = inc.age < INCURSION_PORTAL_OPEN_SEC
      ? (inc.age / INCURSION_PORTAL_OPEN_SEC) * 0.65
      : 0.65 + descentProgress * 0.35;
    this.callbacks.onIncursionIntensity?.(skyIntensity);

    if (rig.portalGroup.visible) {
      rig.portalUniforms.uTime.value += realDt;
      rig.portalRings[0].rotation.z += realDt * 0.9;
      rig.portalRings[1].rotation.z -= realDt * 0.62;
      rig.portalRings[2].rotation.z += realDt * 0.42;
      rig.portalRings[3].rotation.z -= realDt * 0.28;
      rig.portalShards.rotation.z += realDt * 0.22;
    }

    let portalOpen = 0;
    let portalOpacity = 0;

    if (inc.age < INCURSION_PORTAL_OPEN_SEC) {
      const t = inc.age / INCURSION_PORTAL_OPEN_SEC;
      const ease = 1 - Math.pow(1 - t, 3);
      portalOpen = ease;
      portalOpacity = Math.min(1, t * 2.0);
      rig.portalGroup.visible = true;
      rig.portalGroup.scale.setScalar(0.02 + ease * 0.98);
      rig.portalUniforms.uOpacity.value = portalOpacity;
      rig.godRayUniforms.uTime.value = inc.age;
      rig.godRayUniforms.uOpacity.value = portalOpen * portalOpacity;
      rig.godRayGroup.visible = portalOpacity > 0.02;
      this.callbacks.onPortalLightIntensity?.(portalOpen * portalOpacity);
      this.voxelWorld.mirrorIslandRoot.visible = false;
      this.voxelWorld.stepMirrorBatchPreparation();
      return;
    }

    if (!inc.crashed) {
      if (simDt > 0 && inc.currentY > INCURSION_FINAL_DECK_Y) {
        const curSpeed = inc.shatterStarted
          ? INCURSION_CONTACT_SPEED_MPS * 0.65
          : inc.currentY <= INCURSION_CONTACT_SLOW_Y
          ? INCURSION_CONTACT_SPEED_MPS
          : INCURSION_DESCENT_SPEED_MPS;
        inc.currentY = Math.max(INCURSION_FINAL_DECK_Y, inc.currentY - curSpeed * simDt);
      }

      if (!inc.clipCleared && inc.currentY <= INCURSION_CLIP_CLEAR_Y) {
        inc.clipCleared = true;
        inc.portalCloseStartAge = inc.age;
      }

      if (!inc.clipCleared) {
        portalOpen = 1.0;
        portalOpacity = 1.0;
        rig.portalGroup.visible = true;
        rig.portalGroup.scale.setScalar(1.0 + 0.015 * Math.sin(inc.age * 3.2));
        rig.portalUniforms.uOpacity.value = 1.0;

        inc.sparkTimer -= simDt;
        if (simDt > 0 && inc.sparkTimer <= 0) {
          inc.sparkTimer = 0.22;
          const ang = Math.random() * Math.PI * 2;
          const rr = 160 + Math.random() * 185;
          this.voxelWorld.debris.burstIncursionEnergy(
            new THREE.Vector3(Math.cos(ang) * rr, INCURSION_PORTAL_Y - 4, Math.sin(ang) * rr),
            4,
            24
          );
        }
      } else {
        const closeT = (inc.age - inc.portalCloseStartAge) / INCURSION_PORTAL_CLOSE_DUR_SEC;
        if (closeT < 1) {
          const closeEase = 1 - closeT * closeT;
          portalOpen = Math.max(0, closeEase);
          portalOpacity = Math.max(0, closeEase);
          rig.portalGroup.visible = true;
          rig.portalGroup.scale.setScalar(Math.max(0.01, closeEase));
          rig.portalUniforms.uOpacity.value = portalOpacity;
        } else {
          portalOpen = 0;
          portalOpacity = 0;
          rig.portalGroup.visible = false;
        }
      }

      if (this.voxelWorld.isMirrorIslandActive()) {
        this.voxelWorld.ensureAllMirrorBatchesReady();
        const tiltFrac = THREE.MathUtils.clamp((168 - inc.currentY) / (168 - INCURSION_FINAL_DECK_Y), 0, 1);
        const sTilt = tiltFrac * tiltFrac * (3 - 2 * tiltFrac);
        inc.tmpPos.set(0, inc.currentY, 0);
        inc.tmpEuler.set(INCURSION_FINAL_TILT_X * sTilt, INCURSION_YAW_RAD, INCURSION_FINAL_TILT_Z * sTilt, 'YXZ');
        inc.tmpQuat.setFromEuler(inc.tmpEuler);
        this.voxelWorld.mirrorIslandRoot.visible = true;
        this.voxelWorld.setMirrorIslandPose(inc.tmpPos, inc.tmpQuat, !inc.clipCleared, false);
      }

      if (simDt > 0) {
        if (!inc.shatterStarted) {
          if (inc.currentY < 355) {
            const riseIn = THREE.MathUtils.clamp((355 - inc.currentY) / 115, 0, 1);
            this.voxelWorld.applySubtleReverseGravity(inc.currentY, riseIn, simDt);
          }

          if (inc.currentY < 165) {
            this.voxelWorld.stepIncursionIslandCollision(false);
          }

          if (inc.currentY <= INCURSION_SHATTER_START_Y) {
            inc.shatterStarted = true;
            inc.shatterStartAge = inc.age;
            this.voxelWorld.beginIncursionTotalShatter();
            this.callbacks.onIncursionStateChange?.('crashed');
          }
        } else {
          const shatterElapsed = inc.age - inc.shatterStartAge;
          const waveFrac = Math.min(1.15, shatterElapsed / INCURSION_SHATTER_DUR_SEC);
          const waveR = waveFrac * INCURSION_SHATTER_MAX_RADIUS;
          const done = this.voxelWorld.stepIncursionTotalShatter(waveR);
          if (done) {
            inc.crashed = true;
          }
        }
      }
    } else {
      portalOpen = 0;
      portalOpacity = 0;
      rig.portalGroup.visible = false;
    }

    rig.godRayUniforms.uTime.value = inc.age;
    rig.godRayUniforms.uOpacity.value = portalOpen * portalOpacity;
    rig.godRayGroup.visible = portalOpacity > 0.02;
    this.callbacks.onPortalLightIntensity?.(portalOpen * portalOpacity);
  }

  public update(simDt: number, realDt: number): void {
    if (this.reticleDirty) {
      this.reticleDirty = false;
      this.updateReticle();
    }
    if (this.showerRemaining > 0 && simDt > 0) {
      this.showerCooldown -= simDt;
      if (this.showerCooldown <= 0) {
        this.showerRemaining--;
        this.showerCooldown = 0.25 + Math.random() * 0.16;
        const a = Math.random() * Math.PI * 2;
        const rr = Math.random() * 140;
        this.summonMeteorAt(new THREE.Vector3(Math.cos(a) * rr, 4, Math.sin(a) * rr * 1.25), 5.8 + Math.random() * 3.2);
      }
    }

    for (const t of this.tornadoes) {
      t.age += simDt;
      if (simDt > 0 && !this.tornadoSteering) {
        t.wanderAngle += (Math.sin(t.age * 0.7) * 0.8 + (Math.random() - 0.5) * 0.4) * simDt;
        t.pos.x += Math.cos(t.wanderAngle) * 20 * simDt;
        t.pos.z += Math.sin(t.wanderAngle) * 20 * simDt;
        if (Math.hypot(t.pos.x / this.voxelWorld.manifest.islandRx, t.pos.z / this.voxelWorld.manifest.islandRy) > 0.85) {
          t.wanderAngle = Math.atan2(-t.pos.z, -t.pos.x);
        }
      }
      t.mesh.position.set(t.pos.x, 0, t.pos.z);
      t.mesh.rotation.y += realDt * 4.5;
      t.mesh.children.forEach((ring) => {
        const rt = (ring.userData.ringT as number) ?? 0;
        ring.position.x = Math.sin(t.age * 3.5 + rt * 5.0) * (rt * 9.0);
        ring.position.z = Math.cos(t.age * 3.1 + rt * 4.2) * (rt * 9.0);
      });
      if (simDt > 0) {
        this.voxelWorld.applyVortexField(t.pos, 64, 140, 42, 74, 62, simDt);
      }
    }

    for (let i = this.hollowPurples.length - 1; i >= 0; i--) {
      const hp = this.hollowPurples[i];
      hp.age += simDt;
      if (hp.age < PURPLE_FUSE_TIME_SEC) {
        this.stepHollowPurpleConvergence(hp, simDt, realDt);
      } else {
        this.stepHollowPurpleFlight(hp, simDt, realDt);
      }
      if (hp.traveled >= hp.maxDistance || hp.age >= 5.5) {
        this.scene.remove(hp.rig.group);
        this.hollowPurples.splice(i, 1);
      }
    }

    if (this.activeIncursion) {
      this.stepIncursion(simDt, realDt);
    }

    if (this.laserActive && simDt > 0) {
      this.laserMesh.rotation.y += realDt * 6;
      this.laserPulseTimer -= simDt;
      if (this.laserPulseTimer <= 0) {
        this.laserPulseTimer = 0.08;
        this.carvePiercingLaserBeam(this.laserHitPos);
      }
    }
  }

  public setActiveTool(tool: ToolId): void {
    this.activeTool = tool;
    if (tool === 'hand') {
      this.reticle.visible = false;
      this.buildGhostGroup.visible = false;
    } else if (tool !== 'build') {
      this.buildGhostGroup.visible = false;
    }
    this.reticleDirty = true;
    if (this.laserActive) {
      this.laserActive = false;
      this.laserMesh.visible = false;
      this.cameraRig.setOrbitEnabled(true);
    }
  }

  public getActiveTool(): ToolId {
    return this.activeTool;
  }

  public setProjectileKind(kind: ProjectileKind): void {
    this.projectileKind = kind;
  }

  public getProjectileKind(): ProjectileKind {
    return this.projectileKind;
  }

  public setBuildMode(mode: BuildMode): void {
    this.buildMode = mode;
    this.reticleDirty = true;
  }

  public getBuildMode(): BuildMode {
    return this.buildMode;
  }

  public setBuildBrushSize(size: BuildBrushSize): void {
    this.buildBrushSize = size;
    this.reticleDirty = true;
  }

  public getBuildBrushSize(): BuildBrushSize {
    return this.buildBrushSize;
  }

  public setBuildMaterial(mat: BuildMaterialId): void {
    this.buildMaterial = mat;
    this.reticleDirty = true;
  }

  public getBuildMaterial(): BuildMaterialId {
    return this.buildMaterial;
  }

  public async clearUserBuilds(): Promise<void> {
    await this.voxelWorld.sparseGrid.clearAllBuilds(this.voxelWorld.world);
  }

  public setNpcSpawnBatch(batch: NpcSpawnBatch): void {
    this.npcSpawnBatch = batch;
  }

  public getNpcSpawnBatch(): NpcSpawnBatch {
    return this.npcSpawnBatch;
  }

  public spawnNpcCrowd(count = 50): number {
    return this.npcSystem.spawnCampusCrowd(count);
  }

  public clearNpcs(): void {
    this.npcSystem.clearAll();
  }

  public reset(): void {
    this.clearTornadoes();
    this.abortIncursion();
    this.callbacks.onPortalLightIntensity?.(0);
    for (const hp of this.hollowPurples) this.scene.remove(hp.rig.group);
    this.hollowPurples = [];
    this.showerRemaining = 0;
    this.laserActive = false;
    this.laserMesh.visible = false;
    this.cameraRig.setOrbitEnabled(true);
  }
}
