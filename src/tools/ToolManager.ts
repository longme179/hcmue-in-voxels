import * as THREE from 'three';
import type { CameraRig } from '../engine/CameraRig';
import type { ProjectileKind, ToolId } from '../types';
import type { VoxelWorld } from '../voxel/VoxelWorld';
import {
  createC4Mesh,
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

interface PlacedC4 {
  mesh: THREE.Group;
  localOffset: THREE.Vector3;
  worldPos: THREE.Vector3;
  age: number;
}

interface ActiveIncursion {
  rig: IncursionVisualRig;
  center: THREE.Vector3;
  age: number;
  impacted: boolean;
  ringTimer: number;
}

export interface ToolStateCallbacks {
  onC4CountChange?: (count: number) => void;
  onActiveTornadoCountChange?: (count: number) => void;
  onIncursionStateChange?: (active: boolean) => void;
  onIncursionIntensity?: (intensity: number) => void;
}

const PIERCE_SAMPLE_DEPTHS_M = [0, 5.5, 11.5, 17.5, 23.5];
const PURPLE_FUSE_TIME_SEC = 0.78;
const PURPLE_LAUNCH_TIME_SEC = 1.05;
const INCURSION_RIFT_END_SEC = 2.8;
const INCURSION_IMPACT_SEC = 8.4;
const INCURSION_TOTAL_SEC = 12.6;

export class ToolManager {
  private scene: THREE.Scene;
  private domElement: HTMLElement;
  private cameraRig: CameraRig;
  private voxelWorld: VoxelWorld;
  private callbacks: ToolStateCallbacks;

  private activeTool: ToolId = 'hand';
  private projectileKind: ProjectileKind = 'breacher';
  private laserSubMode: 'laser' | 'c4' = 'laser';
  private purpleMaxMode = false;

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

  private c4List: PlacedC4[] = [];
  private c4DetonateQueue: { pos: THREE.Vector3; delay: number }[] = [];

  private showerRemaining = 0;
  private showerCooldown = 0;

  private reticle: THREE.Mesh;
  private reticleDirty = false;
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  constructor(
    scene: THREE.Scene,
    domElement: HTMLElement,
    cameraRig: CameraRig,
    voxelWorld: VoxelWorld,
    callbacks: ToolStateCallbacks = {}
  ) {
    this.scene = scene;
    this.domElement = domElement;
    this.cameraRig = cameraRig;
    this.voxelWorld = voxelWorld;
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
      } else if (this.activeTool === 'laserc4' && this.laserSubMode === 'laser') {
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
      } else if (this.activeTool === 'laserc4' && this.laserSubMode === 'c4') {
        this.placeC4AtCursor();
      } else if (this.activeTool === 'incursion') {
        this.triggerIncursionAtCursor();
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if ((e.code === 'KeyG' || e.code === 'Enter') && this.c4List.length > 0) {
        this.detonateAllC4();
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
      return;
    }
    const hit = this.raycastSurface();
    if (!hit) {
      this.reticle.visible = false;
      return;
    }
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
    } else if (this.activeTool === 'laserc4') {
      mat.color.setHex(this.laserSubMode === 'laser' ? 0x22d3ee : 0xef4444);
      this.reticle.scale.setScalar(this.laserSubMode === 'laser' ? 1.5 : 0.85);
    } else if (this.activeTool === 'incursion') {
      mat.color.setHex(0x10b981);
      this.reticle.scale.setScalar(5.5);
    } else {
      mat.color.setHex(0x38bdf8);
      this.reticle.scale.setScalar(1.2);
    }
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

  private placeC4AtCursor(): void {
    const hit = this.raycastSurface();
    if (!hit) return;
    const mesh = createC4Mesh();
    mesh.position.copy(hit.point).addScaledVector(hit.normal, 0.35);
    this.scene.add(mesh);
    const localOffset = this.voxelWorld.islandRoot.worldToLocal(mesh.position.clone());
    this.c4List.push({ mesh, localOffset, worldPos: mesh.position.clone(), age: 0 });
    this.callbacks.onC4CountChange?.(this.c4List.length);
  }

  public detonateAllC4(): void {
    if (this.c4List.length === 0) return;
    this.c4List.forEach((c4, idx) => {
      this.c4DetonateQueue.push({ pos: c4.worldPos.clone(), delay: idx * 0.085 });
      this.scene.remove(c4.mesh);
    });
    this.c4List = [];
    this.callbacks.onC4CountChange?.(0);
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

  public triggerIncursionAt(target: THREE.Vector3): void {
    if (this.activeIncursion) {
      this.abortIncursion();
    }
    const rig = createIncursionVisual();
    const center = new THREE.Vector3(target.x, 0, target.z);
    rig.group.position.copy(center);
    rig.riftGroup.position.set(0, 235, 0);
    rig.invertedWorld.position.set(0, 255, 0);
    rig.invertedWorld.scale.setScalar(0.05);
    this.scene.add(rig.group);

    this.activeIncursion = {
      rig,
      center,
      age: 0,
      impacted: false,
      ringTimer: 0,
    };
    this.voxelWorld.debris.spawnShockwave(new THREE.Vector3(center.x, 225, center.z), 140, 0x10b981);
    this.callbacks.onIncursionStateChange?.(true);
  }

  public triggerIncursionAtCenter(): void {
    this.triggerIncursionAt(new THREE.Vector3(18, 0, 52));
  }

  private triggerIncursionAtCursor(): void {
    const hit = this.raycastSurface();
    this.triggerIncursionAt(hit ? hit.point : new THREE.Vector3(18, 0, 52));
  }

  public abortIncursion(): void {
    if (!this.activeIncursion) return;
    this.scene.remove(this.activeIncursion.rig.group);
    this.activeIncursion = null;
    this.callbacks.onIncursionIntensity?.(0);
    this.callbacks.onIncursionStateChange?.(false);
  }

  public isIncursionActive(): boolean {
    return this.activeIncursion !== null;
  }

  private stepIncursion(simDt: number, realDt: number): void {
    const inc = this.activeIncursion;
    if (!inc) return;
    inc.age += simDt;
    const rig = inc.rig;

    let skyIntensity = 1.0;
    if (inc.age < INCURSION_RIFT_END_SEC) {
      skyIntensity = Math.min(1, inc.age / 1.8);
    } else if (inc.age > INCURSION_IMPACT_SEC + 1.0) {
      const fadeT = (inc.age - (INCURSION_IMPACT_SEC + 1.0)) / (INCURSION_TOTAL_SEC - INCURSION_IMPACT_SEC - 1.0);
      skyIntensity = Math.max(0, 1 - fadeT);
    }
    this.callbacks.onIncursionIntensity?.(skyIntensity);

    rig.riftRings[0].rotation.y += realDt * 1.4;
    rig.riftRings[1].rotation.y -= realDt * 1.05;
    rig.riftRings[2].rotation.y += realDt * 0.72;
    rig.invertedWorld.rotation.y += realDt * 0.22;

    if (inc.age < INCURSION_RIFT_END_SEC) {
      const t = inc.age / INCURSION_RIFT_END_SEC;
      const ease = 1 - Math.pow(1 - t, 3);
      rig.riftGroup.scale.setScalar(0.15 + ease * 0.95);
      rig.invertedWorld.scale.setScalar(0.08 + ease * 0.92);
      rig.invertedWorld.position.y = 255 - ease * 35;
      for (const b of rig.lightningBolts) b.visible = t > 0.35;
    } else if (inc.age < INCURSION_IMPACT_SEC) {
      const t = (inc.age - INCURSION_RIFT_END_SEC) / (INCURSION_IMPACT_SEC - INCURSION_RIFT_END_SEC);
      const descent = t * t * 0.65 + t * 0.35;
      const curY = 220 - descent * 174;
      rig.invertedWorld.position.y = curY;
      rig.invertedWorld.scale.setScalar(1.0 + descent * 0.22);
      rig.riftGroup.position.y = curY + 26;

      if (simDt > 0) {
        this.voxelWorld.applyIncursionShear(inc.center, curY - 12, 118, 0.35 + descent * 0.95, simDt);
        inc.ringTimer -= simDt;
        if (inc.ringTimer <= 0) {
          inc.ringTimer = 0.65;
          this.voxelWorld.debris.spawnShockwave(new THREE.Vector3(inc.center.x, 4, inc.center.z), 95 + descent * 55, Math.random() < 0.5 ? 0x10b981 : 0xef4444);
        }
      }
    } else {
      if (!inc.impacted) {
        inc.impacted = true;
        rig.impactFlash.visible = true;
        rig.impactFlash.position.set(0, 26, 0);
        this.voxelWorld.debris.spawnShockwave(new THREE.Vector3(inc.center.x, 6, inc.center.z), 195, 0x10b981);
        this.voxelWorld.debris.spawnShockwave(new THREE.Vector3(inc.center.x, 12, inc.center.z), 155, 0xef4444);
        this.voxelWorld.debris.burstIncursionEnergy(new THREE.Vector3(inc.center.x, 22, inc.center.z), 48, 72);

        const impactOffsets: [number, number, number][] = [
          [0, 12, 0],
          [34, 14, 18],
          [-36, 14, 22],
          [24, 12, -32],
          [-28, 12, -26],
          [0, 16, 42],
        ];
        for (const [ox, oy, oz] of impactOffsets) {
          this.voxelWorld.carveSphere(new THREE.Vector3(inc.center.x + ox, oy, inc.center.z + oz), 21, 32, {
            fireVfx: true,
            scorch: true,
            shockColor: ox >= 0 ? 0x10b981 : 0xef4444,
            maxDebrisSpawn: 75,
          });
        }
      }

      const postT = (inc.age - INCURSION_IMPACT_SEC) / (INCURSION_TOTAL_SEC - INCURSION_IMPACT_SEC);
      const flashMat = rig.impactFlash.material as THREE.MeshBasicMaterial;
      if (postT < 0.4) {
        const ft = postT / 0.4;
        rig.impactFlash.visible = true;
        rig.impactFlash.scale.setScalar(1.0 + ft * 2.8);
        flashMat.opacity = 0.88 * (1 - ft);
      } else {
        rig.impactFlash.visible = false;
      }

      const shrink = Math.max(0.01, 1.22 * (1 - postT));
      rig.invertedWorld.scale.setScalar(shrink);
      rig.invertedWorld.position.y = 46 + postT * 110;
      rig.riftGroup.scale.setScalar(Math.max(0.01, 1 - postT));
      for (const b of rig.lightningBolts) b.visible = postT < 0.25;
    }

    const worldY = rig.invertedWorld.position.y;
    for (let i = 0; i < rig.lightningBolts.length; i++) {
      const bolt = rig.lightningBolts[i];
      if (!bolt.visible) continue;
      const ang = (i / rig.lightningBolts.length) * Math.PI * 2 + inc.age * 1.1;
      const rad = 28 + ((i * 23) % 68);
      const gx = Math.cos(ang) * rad;
      const gz = Math.sin(ang) * rad;
      for (let s = 0; s < bolt.children.length; s++) {
        const frac = s / (bolt.children.length - 1);
        const y = worldY - 12 - frac * Math.max(20, worldY - 14);
        const jx = Math.round((Math.random() - 0.5) * 14 / 3) * 3;
        const jz = Math.round((Math.random() - 0.5) * 14 / 3) * 3;
        bolt.children[s].position.set(gx + jx, Math.max(2, y), gz + jz);
      }
    }

    if (inc.age >= INCURSION_TOTAL_SEC) {
      this.abortIncursion();
    }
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

    for (const c4 of this.c4List) {
      c4.age += realDt;
      c4.worldPos.copy(this.voxelWorld.islandRoot.localToWorld(c4.localOffset.clone()));
      c4.mesh.position.copy(c4.worldPos);
      const led = c4.mesh.getObjectByName('c4_led');
      if (led) led.visible = Math.floor(c4.age * 5) % 2 === 0;
    }

    if (simDt > 0 && this.c4DetonateQueue.length > 0) {
      for (let i = this.c4DetonateQueue.length - 1; i >= 0; i--) {
        const item = this.c4DetonateQueue[i];
        item.delay -= simDt;
        if (item.delay <= 0) {
          this.voxelWorld.carveSphere(item.pos, 8.2, 32, {
            fireVfx: true,
            scorch: true,
            shockColor: 0xff5533,
            maxDebrisSpawn: 130,
          });
          this.c4DetonateQueue.splice(i, 1);
        }
      }
    }
  }

  public setActiveTool(tool: ToolId): void {
    this.activeTool = tool;
    if (tool === 'hand') {
      this.reticle.visible = false;
    }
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

  public setLaserSubMode(mode: 'laser' | 'c4'): void {
    this.laserSubMode = mode;
  }

  public getLaserSubMode(): 'laser' | 'c4' {
    return this.laserSubMode;
  }

  public reset(): void {
    this.clearTornadoes();
    this.abortIncursion();
    for (const hp of this.hollowPurples) this.scene.remove(hp.rig.group);
    this.hollowPurples = [];
    for (const c4 of this.c4List) this.scene.remove(c4.mesh);
    this.c4List = [];
    this.c4DetonateQueue = [];
    this.callbacks.onC4CountChange?.(0);
    this.showerRemaining = 0;
    this.laserActive = false;
    this.laserMesh.visible = false;
    this.cameraRig.setOrbitEnabled(true);
  }
}
