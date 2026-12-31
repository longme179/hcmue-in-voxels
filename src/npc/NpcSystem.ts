import * as THREE from 'three';
import type { WalkGrid } from './WalkGrid';

export const MAX_NPCS = 512;

const STATE_IDLE = 0;
const STATE_WALK = 1;
const STATE_FLEE = 2;
const STATE_AIRBORNE = 3;
const STATE_FALLEN = 4;

const GRAVITY = -23.5;
const WALK_SPEED_MIN = 2.6;
const WALK_SPEED_MAX = 3.7;
const FLEE_SPEED_MULT = 2.35;
const MAX_STEP_UP = 1.45;
const MAX_STEP_DOWN = 2.0;

const UNIFORM_RATIO = 0.32;

const SHIRT_COLORS = [
  0xf8fafc,
  0xe2e8f0,
  0x2563eb,
  0x1d4ed8,
  0xef4444,
  0xf97316,
  0x10b981,
  0x8b5cf6,
  0xf59e0b,
  0x06b6d4,
  0xec4899,
  0x334155,
].map((hex) => new THREE.Color(hex));

const UNIFORM_SHIRT_INDICES = [0, 1] as const;

const PANTS_COLORS = [
  0x1e293b,
  0x1e3a5f,
  0x334155,
  0x475569,
  0x0f172a,
  0x78716c,
  0xf1f5f9,
].map((hex) => new THREE.Color(hex));

const UNIFORM_PANTS_INDICES = [0, 6] as const;
const CASUAL_PANTS_INDICES = [0, 1, 2, 3, 4, 5] as const;

const SKIN_COLORS = [0xf6cfa8, 0xeec097, 0xe0ab7e, 0xd49b6c].map((hex) => new THREE.Color(hex));
const HAIR_COLORS = [0x1a1615, 0x2d221c, 0x433024, 0x111114].map((hex) => new THREE.Color(hex));

interface CampusHotspot {
  name: string;
  x: number;
  y: number;
  z: number;
}

const CAMPUS_HOTSPOTS: readonly CampusHotspot[] = [
  { name: 'FrontGateCourtyard', x: 26, y: 2.0, z: 118 },
  { name: 'AnDuongVuongSidewalk', x: 28, y: 2.0, z: 134 },
  { name: 'MainCourtyard', x: 24, y: 2.0, z: 62 },
  { name: 'EastCourtyardBlockC', x: 48, y: 2.0, z: 72 },
  { name: 'WestCourtyard', x: 6, y: 2.0, z: 66 },
  { name: 'BlockCWalkway', x: 76, y: 2.0, z: 48 },
  { name: 'LibraryGWalkway', x: -12, y: 2.0, z: 32 },
  { name: 'LibraryGPlaza', x: -28, y: 2.0, z: -24 },
  { name: 'GymBlockHCourtyard', x: 64, y: 2.0, z: 10 },
  { name: 'WestAnDuongVuong', x: -8, y: 2.0, z: 136 },
  { name: 'EastAnDuongVuong', x: 68, y: 2.0, z: 136 },
];

function pickRandomFrom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function pickStudentOutfit(): { shirt: number; pants: number } {
  if (Math.random() < UNIFORM_RATIO) {
    return {
      shirt: pickRandomFrom(UNIFORM_SHIRT_INDICES),
      pants: pickRandomFrom(UNIFORM_PANTS_INDICES),
    };
  }
  return {
    shirt: Math.floor(Math.random() * SHIRT_COLORS.length),
    pants: pickRandomFrom(CASUAL_PANTS_INDICES),
  };
}

const STEER_ANGLES = [0, 0.55, -0.55, 1.15, -1.15, 2.1, -2.1, Math.PI];

export class NpcSystem {
  public readonly group = new THREE.Group();
  private readonly walkGrid: WalkGrid;
  private readonly isSolidAt: (wx: number, wy: number, wz: number) => boolean;
  private onCountChange?: (count: number) => void;

  private activeCount = 0;
  private readonly state = new Uint8Array(MAX_NPCS);
  private readonly px = new Float32Array(MAX_NPCS);
  private readonly py = new Float32Array(MAX_NPCS);
  private readonly pz = new Float32Array(MAX_NPCS);
  private readonly vx = new Float32Array(MAX_NPCS);
  private readonly vy = new Float32Array(MAX_NPCS);
  private readonly vz = new Float32Array(MAX_NPCS);
  private readonly yaw = new Float32Array(MAX_NPCS);
  private readonly speed = new Float32Array(MAX_NPCS);
  private readonly targetX = new Float32Array(MAX_NPCS);
  private readonly targetZ = new Float32Array(MAX_NPCS);
  private readonly stateTimer = new Float32Array(MAX_NPCS);
  private readonly animPhase = new Float32Array(MAX_NPCS);
  private readonly panicTimer = new Float32Array(MAX_NPCS);
  private readonly panicSrcX = new Float32Array(MAX_NPCS);
  private readonly panicSrcZ = new Float32Array(MAX_NPCS);
  private readonly rotX = new Float32Array(MAX_NPCS);
  private readonly rotZ = new Float32Array(MAX_NPCS);
  private readonly angVelX = new Float32Array(MAX_NPCS);
  private readonly angVelZ = new Float32Array(MAX_NPCS);
  private readonly scaleVar = new Float32Array(MAX_NPCS);
  private readonly shirtIdx = new Uint8Array(MAX_NPCS);
  private readonly pantsIdx = new Uint8Array(MAX_NPCS);
  private readonly skinIdx = new Uint8Array(MAX_NPCS);
  private readonly hairIdx = new Uint8Array(MAX_NPCS);

  private zeroGravity = false;
  private colorsDirty = false;

  private readonly headMesh: THREE.InstancedMesh;
  private readonly hairMesh: THREE.InstancedMesh;
  private readonly torsoMesh: THREE.InstancedMesh;
  private readonly leftArmMesh: THREE.InstancedMesh;
  private readonly rightArmMesh: THREE.InstancedMesh;
  private readonly leftLegMesh: THREE.InstancedMesh;
  private readonly rightLegMesh: THREE.InstancedMesh;

  private readonly tmpRoot = new THREE.Matrix4();
  private readonly tmpPart = new THREE.Matrix4();
  private readonly tmpFinal = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpPartEuler = new THREE.Euler(0, 0, 0, 'XYZ');
  private readonly tmpPartQuat = new THREE.Quaternion();
  private readonly tmpOne = new THREE.Vector3(1, 1, 1);

  constructor(
    parent: THREE.Object3D,
    walkGrid: WalkGrid,
    isSolidAt: (wx: number, wy: number, wz: number) => boolean,
    onCountChange?: (count: number) => void
  ) {
    this.group.name = 'VoxelNpcGroup';
    this.group.visible = false;
    this.walkGrid = walkGrid;
    this.isSolidAt = isSolidAt;
    this.onCountChange = onCountChange;

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.82,
      metalness: 0.04,
    });

    const createPart = (
      w: number,
      h: number,
      d: number,
      name: string,
      pivotOffsetY = 0
    ): THREE.InstancedMesh => {
      const geo = new THREE.BoxGeometry(w, h, d);
      if (pivotOffsetY !== 0) {
        geo.translate(0, pivotOffsetY, 0);
      }
      const mesh = new THREE.InstancedMesh(geo, mat, MAX_NPCS);
      mesh.name = name;
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      // Pre-allocate instanceColor attribute before first pipeline compilation for WebGPU/WebGL2 parity
      mesh.setColorAt(0, new THREE.Color(0xffffff));
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.group.add(mesh);
      return mesh;
    };

    this.headMesh = createPart(0.48, 0.48, 0.48, 'NpcHeads');
    this.hairMesh = createPart(0.52, 0.22, 0.52, 'NpcHair');
    this.torsoMesh = createPart(0.54, 0.72, 0.28, 'NpcTorsos');
    this.leftArmMesh = createPart(0.20, 0.62, 0.20, 'NpcLeftArms', -0.25);
    this.rightArmMesh = createPart(0.20, 0.62, 0.20, 'NpcRightArms', -0.25);
    this.leftLegMesh = createPart(0.22, 0.68, 0.22, 'NpcLeftLegs', -0.34);
    this.rightLegMesh = createPart(0.22, 0.68, 0.22, 'NpcRightLegs', -0.34);

    parent.add(this.group);
  }

  public setCountChangeCallback(cb?: (count: number) => void): void {
    this.onCountChange = cb;
  }

  public getCount(): number {
    return this.activeCount;
  }

  public setZeroGravity(enabled: boolean): void {
    this.zeroGravity = enabled;
    if (enabled) {
      for (let i = 0; i < this.activeCount; i++) {
        this.state[i] = STATE_AIRBORNE;
        this.vy[i] = Math.max(this.vy[i], 1.5 + Math.random() * 4.5);
        this.vx[i] += (Math.random() - 0.5) * 3.5;
        this.vz[i] += (Math.random() - 0.5) * 3.5;
        this.angVelX[i] = (Math.random() - 0.5) * 3.2;
        this.angVelZ[i] = (Math.random() - 0.5) * 3.2;
      }
    }
  }

  public spawnAt(worldPos: THREE.Vector3, count = 1): number {
    let spawned = 0;
    const spread = count > 1 ? Math.min(8.5, 1.4 + Math.sqrt(count) * 1.1) : 0;

    for (let k = 0; k < count; k++) {
      if (this.activeCount >= MAX_NPCS) break;
      const angle = Math.random() * Math.PI * 2;
      const dist = k === 0 ? 0 : Math.sqrt(Math.random()) * spread;
      const sx = worldPos.x + Math.cos(angle) * dist;
      const sz = worldPos.z + Math.sin(angle) * dist;
      let sy = this.walkGrid.querySurfaceNear(sx, sz, worldPos.y, 2.2, 3.0);
      if (Number.isNaN(sy)) {
        sy = worldPos.y + 0.05;
      }
      this.insertNpc(sx, sy, sz);
      spawned++;
    }

    if (spawned > 0) {
      this.syncColors();
      this.syncMatrices();
      this.onCountChange?.(this.activeCount);
    }
    return spawned;
  }

  public spawnCampusCrowd(count = 50): number {
    let spawned = 0;
    for (let k = 0; k < count; k++) {
      if (this.activeCount >= MAX_NPCS) break;
      const spot = CAMPUS_HOTSPOTS[k % CAMPUS_HOTSPOTS.length];
      let placed = false;
      for (let attempt = 0; attempt < 8; attempt++) {
        const ang = Math.random() * Math.PI * 2;
        const r = Math.random() * 14.0;
        const sx = spot.x + Math.cos(ang) * r;
        const sz = spot.z + Math.sin(ang) * r;
        const sy = this.walkGrid.querySurfaceNear(sx, sz, spot.y, 3.5, 3.0);
        if (!Number.isNaN(sy)) {
          this.insertNpc(sx, sy, sz);
          spawned++;
          placed = true;
          break;
        }
      }
      if (!placed) {
        const sy = this.walkGrid.queryHighestSurface(spot.x, spot.z);
        if (!Number.isNaN(sy)) {
          this.insertNpc(spot.x, sy, spot.z);
          spawned++;
        }
      }
    }

    if (spawned > 0) {
      this.syncColors();
      this.syncMatrices();
      this.onCountChange?.(this.activeCount);
    }
    return spawned;
  }

  private insertNpc(x: number, y: number, z: number): void {
    const i = this.activeCount++;
    this.state[i] = STATE_WALK;
    this.px[i] = x;
    this.py[i] = y;
    this.pz[i] = z;
    this.vx[i] = 0;
    this.vy[i] = 0;
    this.vz[i] = 0;
    this.yaw[i] = Math.random() * Math.PI * 2;
    this.speed[i] = WALK_SPEED_MIN + Math.random() * (WALK_SPEED_MAX - WALK_SPEED_MIN);
    this.pickRandomTarget(i);
    this.stateTimer[i] = 2.0 + Math.random() * 5.0;
    this.animPhase[i] = Math.random() * Math.PI * 2;
    this.panicTimer[i] = 0;
    this.panicSrcX[i] = x;
    this.panicSrcZ[i] = z;
    this.rotX[i] = 0;
    this.rotZ[i] = 0;
    this.angVelX[i] = 0;
    this.angVelZ[i] = 0;
    this.scaleVar[i] = 0.92 + Math.random() * 0.16;

    const outfit = pickStudentOutfit();
    this.shirtIdx[i] = outfit.shirt;
    this.pantsIdx[i] = outfit.pants;
    this.skinIdx[i] = Math.floor(Math.random() * SKIN_COLORS.length);
    this.hairIdx[i] = Math.floor(Math.random() * HAIR_COLORS.length);
    this.colorsDirty = true;
  }

  private swapRemove(i: number): void {
    const last = this.activeCount - 1;
    if (i !== last) {
      this.state[i] = this.state[last];
      this.px[i] = this.px[last];
      this.py[i] = this.py[last];
      this.pz[i] = this.pz[last];
      this.vx[i] = this.vx[last];
      this.vy[i] = this.vy[last];
      this.vz[i] = this.vz[last];
      this.yaw[i] = this.yaw[last];
      this.speed[i] = this.speed[last];
      this.targetX[i] = this.targetX[last];
      this.targetZ[i] = this.targetZ[last];
      this.stateTimer[i] = this.stateTimer[last];
      this.animPhase[i] = this.animPhase[last];
      this.panicTimer[i] = this.panicTimer[last];
      this.panicSrcX[i] = this.panicSrcX[last];
      this.panicSrcZ[i] = this.panicSrcZ[last];
      this.rotX[i] = this.rotX[last];
      this.rotZ[i] = this.rotZ[last];
      this.angVelX[i] = this.angVelX[last];
      this.angVelZ[i] = this.angVelZ[last];
      this.scaleVar[i] = this.scaleVar[last];
      this.shirtIdx[i] = this.shirtIdx[last];
      this.pantsIdx[i] = this.pantsIdx[last];
      this.skinIdx[i] = this.skinIdx[last];
      this.hairIdx[i] = this.hairIdx[last];
      this.colorsDirty = true;
    }
    this.activeCount--;
  }

  private pickRandomTarget(i: number): void {
    const curX = this.px[i];
    const curY = this.py[i];
    const curZ = this.pz[i];

    for (let attempt = 0; attempt < 6; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 7 + Math.random() * 24;
      const tx = curX + Math.cos(ang) * dist;
      const tz = curZ + Math.sin(ang) * dist;
      const ty = this.walkGrid.querySurfaceNear(tx, tz, curY, 4.0, 4.0);
      if (!Number.isNaN(ty)) {
        this.targetX[i] = tx;
        this.targetZ[i] = tz;
        return;
      }
    }
    this.targetX[i] = curX + (Math.random() - 0.5) * 10;
    this.targetZ[i] = curZ + (Math.random() - 0.5) * 10;
  }

  public notifyBlast(center: THREE.Vector3, radius: number, blastSpeed: number): void {
    if (this.activeCount === 0) return;
    const launchR = Math.max(6, radius * 1.65);
    const launchR2 = launchR * launchR;
    const panicR = Math.max(24, radius * 4.8);
    const panicR2 = panicR * panicR;

    for (let i = 0; i < this.activeCount; i++) {
      const dx = this.px[i] - center.x;
      const dy = this.py[i] + 0.9 - center.y;
      const dz = this.pz[i] - center.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > panicR2) continue;

      if (d2 <= launchR2) {
        const d = Math.max(0.4, Math.sqrt(d2));
        const fall = 1 - d / launchR;
        const spd = Math.min(28, (9 + blastSpeed * 0.65) * (0.45 + fall * 0.85));
        this.state[i] = STATE_AIRBORNE;
        this.vx[i] = (dx / d) * spd + (Math.random() - 0.5) * 4;
        this.vy[i] = Math.max(6.5, (dy / d + 0.65) * spd * 0.72);
        this.vz[i] = (dz / d) * spd + (Math.random() - 0.5) * 4;
        this.angVelX[i] = (Math.random() - 0.5) * 11;
        this.angVelZ[i] = (Math.random() - 0.5) * 11;
        this.panicTimer[i] = 5.5 + Math.random() * 3.0;
        this.panicSrcX[i] = center.x;
        this.panicSrcZ[i] = center.z;
      } else if (this.state[i] !== STATE_AIRBORNE) {
        this.state[i] = STATE_FLEE;
        this.panicTimer[i] = Math.max(this.panicTimer[i], 4.5 + Math.random() * 3.5);
        this.panicSrcX[i] = center.x;
        this.panicSrcZ[i] = center.z;
      }
    }
  }

  public applyVortex(center: THREE.Vector3, radius: number, height: number, dt: number): void {
    if (this.activeCount === 0 || dt <= 0) return;
    const pullR = radius * 1.45;
    const pullR2 = pullR * pullR;
    const panicR2 = (radius * 3.2) * (radius * 3.2);

    for (let i = 0; i < this.activeCount; i++) {
      const dx = center.x - this.px[i];
      const dz = center.z - this.pz[i];
      const d2 = dx * dx + dz * dz;
      const relY = this.py[i] - center.y;
      if (d2 > panicR2 || relY < -20 || relY > height + 20) continue;

      if (d2 <= pullR2) {
        const d = Math.max(0.5, Math.sqrt(d2));
        const fall = Math.max(0.15, 1 - d / pullR);
        const nx = dx / d;
        const nz = dz / d;
        this.state[i] = STATE_AIRBORNE;
        const radial = relY > height * 0.65 ? -18 : 22;
        this.vx[i] += (nx * radial - nz * 30) * fall * dt;
        this.vy[i] += (34 * fall - GRAVITY * 0.9) * dt;
        this.vz[i] += (nz * radial + nx * 30) * fall * dt;
        this.angVelX[i] = 7.5 * fall;
        this.angVelZ[i] = -6.5 * fall;
        this.panicTimer[i] = 6.0;
        this.panicSrcX[i] = center.x;
        this.panicSrcZ[i] = center.z;
      } else if (this.state[i] !== STATE_AIRBORNE) {
        this.state[i] = STATE_FLEE;
        this.panicTimer[i] = Math.max(this.panicTimer[i], 3.5);
        this.panicSrcX[i] = center.x;
        this.panicSrcZ[i] = center.z;
      }
    }
  }

  public update(dt: number): boolean {
    this.walkGrid.stepRebuildBudget();
    if (this.activeCount === 0 || dt <= 0) return false;

    const subDt = Math.min(dt, 0.05);
    let removedAny = false;

    for (let i = this.activeCount - 1; i >= 0; i--) {
      const st = this.state[i];

      if (st === STATE_AIRBORNE) {
        if (this.zeroGravity) {
          this.vx[i] *= 1 - subDt * 0.35;
          this.vy[i] += Math.sin(this.animPhase[i] * 0.6 + i) * 0.4 * subDt;
          this.vy[i] *= 1 - subDt * 0.35;
          this.vz[i] *= 1 - subDt * 0.35;
        } else {
          this.vy[i] += GRAVITY * subDt;
        }

        const nextX = this.px[i] + this.vx[i] * subDt;
        const nextY = this.py[i] + this.vy[i] * subDt;
        const nextZ = this.pz[i] + this.vz[i] * subDt;

        this.rotX[i] += this.angVelX[i] * subDt;
        this.rotZ[i] += this.angVelZ[i] * subDt;
        this.animPhase[i] += subDt * 16;

        if (!this.zeroGravity && this.vy[i] < 0) {
          const groundY = this.walkGrid.querySurfaceNear(nextX, nextZ, nextY, 1.2, 0.65);
          if (!Number.isNaN(groundY) && nextY <= groundY) {
            this.px[i] = nextX;
            this.py[i] = groundY;
            this.pz[i] = nextZ;
            this.vx[i] *= 0.25;
            this.vy[i] = 0;
            this.vz[i] *= 0.25;
            this.state[i] = STATE_FALLEN;
            this.stateTimer[i] = 0.85 + Math.random() * 0.7;
            this.rotX[i] = Math.PI * 0.48;
            this.rotZ[i] = 0;
            continue;
          }
        }

        this.px[i] = nextX;
        this.py[i] = nextY;
        this.pz[i] = nextZ;

        if (nextY < -190 || Math.hypot(nextX, nextZ) > 620) {
          this.swapRemove(i);
          removedAny = true;
        }
        continue;
      }

      if (st === STATE_FALLEN) {
        this.stateTimer[i] -= subDt;
        const supportY = this.walkGrid.querySurfaceNear(this.px[i], this.pz[i], this.py[i], 0.8, 1.5);
        if (Number.isNaN(supportY)) {
          this.state[i] = STATE_AIRBORNE;
          this.vy[i] = -1.5;
          continue;
        }
        this.py[i] = supportY;
        if (this.stateTimer[i] <= 0) {
          this.rotX[i] = 0;
          this.rotZ[i] = 0;
          this.state[i] = this.panicTimer[i] > 0 ? STATE_FLEE : STATE_WALK;
          this.pickRandomTarget(i);
        }
        continue;
      }

      const underY = this.walkGrid.querySurfaceNear(this.px[i], this.pz[i], this.py[i], MAX_STEP_UP, MAX_STEP_DOWN);
      if (Number.isNaN(underY)) {
        this.state[i] = STATE_AIRBORNE;
        this.vy[i] = -1.0;
        this.angVelX[i] = (Math.random() - 0.5) * 4.5;
        this.angVelZ[i] = (Math.random() - 0.5) * 4.5;
        continue;
      }
      this.py[i] += (underY - this.py[i]) * Math.min(1, subDt * 18);

      if (this.panicTimer[i] > 0) {
        this.panicTimer[i] -= subDt;
        if (this.panicTimer[i] <= 0 && st === STATE_FLEE) {
          this.state[i] = STATE_WALK;
          this.pickRandomTarget(i);
        }
      }

      if (st === STATE_IDLE) {
        this.stateTimer[i] -= subDt;
        if (this.stateTimer[i] <= 0) {
          this.state[i] = STATE_WALK;
          this.pickRandomTarget(i);
          this.stateTimer[i] = 3.0 + Math.random() * 5.0;
        }
        continue;
      }

      const isFlee = st === STATE_FLEE;
      const moveSpd = this.speed[i] * (isFlee ? FLEE_SPEED_MULT : 1.0);
      let desiredAngle: number;

      if (isFlee) {
        desiredAngle = Math.atan2(this.px[i] - this.panicSrcX[i], this.pz[i] - this.panicSrcZ[i]);
      } else {
        const dx = this.targetX[i] - this.px[i];
        const dz = this.targetZ[i] - this.pz[i];
        const distSq = dx * dx + dz * dz;
        this.stateTimer[i] -= subDt;
        if (distSq < 2.25 || this.stateTimer[i] <= 0) {
          if (Math.random() < 0.35) {
            this.state[i] = STATE_IDLE;
            this.stateTimer[i] = 0.9 + Math.random() * 2.2;
          } else {
            this.pickRandomTarget(i);
            this.stateTimer[i] = 3.5 + Math.random() * 5.5;
          }
          continue;
        }
        desiredAngle = Math.atan2(dx, dz);
      }

      const stepDist = Math.max(0.55, moveSpd * subDt * 2.0);
      let moved = false;
      for (let s = 0; s < STEER_ANGLES.length; s++) {
        const candYaw = desiredAngle + STEER_ANGLES[s];
        const dirX = Math.sin(candYaw);
        const dirZ = Math.cos(candYaw);
        const probeX = this.px[i] + dirX * stepDist;
        const probeZ = this.pz[i] + dirZ * stepDist;
        const probeY = this.walkGrid.querySurfaceNear(probeX, probeZ, this.py[i], MAX_STEP_UP, MAX_STEP_DOWN);
        if (Number.isNaN(probeY)) continue;
        if (this.isSolidAt(probeX, probeY + 1.05, probeZ)) continue;

        const actualStep = moveSpd * subDt;
        this.px[i] += dirX * actualStep;
        this.pz[i] += dirZ * actualStep;
        const nextGround = this.walkGrid.querySurfaceNear(this.px[i], this.pz[i], this.py[i], MAX_STEP_UP, MAX_STEP_DOWN);
        if (!Number.isNaN(nextGround)) {
          this.py[i] += (nextGround - this.py[i]) * Math.min(1, subDt * 18);
        }
        let deltaYaw = candYaw - this.yaw[i];
        while (deltaYaw > Math.PI) deltaYaw -= Math.PI * 2;
        while (deltaYaw < -Math.PI) deltaYaw += Math.PI * 2;
        this.yaw[i] += deltaYaw * Math.min(1, subDt * 10);
        this.animPhase[i] += subDt * (isFlee ? 17.5 : 9.2);
        moved = true;
        break;
      }

      if (!moved && !isFlee) {
        this.pickRandomTarget(i);
      }
    }

    if (this.colorsDirty) {
      this.syncColors();
    }
    this.syncMatrices();
    if (removedAny) {
      this.onCountChange?.(this.activeCount);
    }
    return true;
  }

  private syncColors(): void {
    this.colorsDirty = false;
    const n = this.activeCount;
    for (let i = 0; i < n; i++) {
      const skin = SKIN_COLORS[this.skinIdx[i]];
      const hair = HAIR_COLORS[this.hairIdx[i]];
      const shirt = SHIRT_COLORS[this.shirtIdx[i]];
      const pants = PANTS_COLORS[this.pantsIdx[i]];
      this.headMesh.setColorAt(i, skin);
      this.hairMesh.setColorAt(i, hair);
      this.torsoMesh.setColorAt(i, shirt);
      this.leftArmMesh.setColorAt(i, shirt);
      this.rightArmMesh.setColorAt(i, shirt);
      this.leftLegMesh.setColorAt(i, pants);
      this.rightLegMesh.setColorAt(i, pants);
    }
    if (this.headMesh.instanceColor) this.headMesh.instanceColor.needsUpdate = true;
    if (this.hairMesh.instanceColor) this.hairMesh.instanceColor.needsUpdate = true;
    if (this.torsoMesh.instanceColor) this.torsoMesh.instanceColor.needsUpdate = true;
    if (this.leftArmMesh.instanceColor) this.leftArmMesh.instanceColor.needsUpdate = true;
    if (this.rightArmMesh.instanceColor) this.rightArmMesh.instanceColor.needsUpdate = true;
    if (this.leftLegMesh.instanceColor) this.leftLegMesh.instanceColor.needsUpdate = true;
    if (this.rightLegMesh.instanceColor) this.rightLegMesh.instanceColor.needsUpdate = true;
  }

  private setPartMatrix(
    mesh: THREE.InstancedMesh,
    idx: number,
    ox: number,
    oy: number,
    oz: number,
    rx: number,
    rz = 0
  ): void {
    this.tmpPos.set(ox, oy, oz);
    this.tmpPartEuler.set(rx, 0, rz);
    this.tmpPartQuat.setFromEuler(this.tmpPartEuler);
    this.tmpPart.compose(this.tmpPos, this.tmpPartQuat, this.tmpOne);
    this.tmpFinal.multiplyMatrices(this.tmpRoot, this.tmpPart);
    mesh.setMatrixAt(idx, this.tmpFinal);
  }

  private syncMatrices(): void {
    const n = this.activeCount;
    this.group.visible = n > 0;
    this.headMesh.count = n;
    this.hairMesh.count = n;
    this.torsoMesh.count = n;
    this.leftArmMesh.count = n;
    this.rightArmMesh.count = n;
    this.leftLegMesh.count = n;
    this.rightLegMesh.count = n;

    if (n === 0) return;

    for (let i = 0; i < n; i++) {
      const st = this.state[i];
      const phase = this.animPhase[i];
      const sc = this.scaleVar[i];
      const walking = st === STATE_WALK || st === STATE_FLEE;
      const fleeing = st === STATE_FLEE;
      const airborne = st === STATE_AIRBORNE;
      const bob = walking ? Math.abs(Math.sin(phase)) * (fleeing ? 0.10 : 0.05) : 0;

      this.tmpEuler.set(this.rotX[i], this.yaw[i], this.rotZ[i], 'YXZ');
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpPos.set(this.px[i], this.py[i] + bob + (st === STATE_FALLEN ? 0.24 : 0), this.pz[i]);
      this.tmpScale.setScalar(sc);
      this.tmpRoot.compose(this.tmpPos, this.tmpQuat, this.tmpScale);

      const legSwing = walking ? Math.sin(phase) * (fleeing ? 0.85 : 0.58) : airborne ? Math.sin(phase) * 0.7 : 0;
      const armSwing = fleeing || airborne
        ? -2.85 + Math.sin(phase * 1.4) * 0.4
        : walking
          ? -legSwing * 0.85
          : 0;
      const armSpread = fleeing || airborne ? 0.28 : 0.06;

      this.setPartMatrix(this.headMesh, i, 0, 1.62, 0, 0);
      this.setPartMatrix(this.hairMesh, i, 0, 1.82, 0, 0);
      this.setPartMatrix(this.torsoMesh, i, 0, 1.04, 0, 0);
      this.setPartMatrix(this.leftArmMesh, i, -0.37, 1.32, 0, armSwing, -armSpread);
      this.setPartMatrix(
        this.rightArmMesh,
        i,
        0.37,
        1.32,
        0,
        fleeing || airborne ? -2.85 - Math.sin(phase * 1.4) * 0.4 : -armSwing,
        armSpread
      );
      this.setPartMatrix(this.leftLegMesh, i, -0.14, 0.68, 0, legSwing);
      this.setPartMatrix(this.rightLegMesh, i, 0.14, 0.68, 0, -legSwing);
    }

    this.headMesh.instanceMatrix.needsUpdate = true;
    this.hairMesh.instanceMatrix.needsUpdate = true;
    this.torsoMesh.instanceMatrix.needsUpdate = true;
    this.leftArmMesh.instanceMatrix.needsUpdate = true;
    this.rightArmMesh.instanceMatrix.needsUpdate = true;
    this.leftLegMesh.instanceMatrix.needsUpdate = true;
    this.rightLegMesh.instanceMatrix.needsUpdate = true;
  }

  public clearAll(): void {
    if (this.activeCount === 0) return;
    this.activeCount = 0;
    this.syncMatrices();
    this.onCountChange?.(0);
  }
}
