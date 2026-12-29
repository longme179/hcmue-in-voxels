import * as THREE from 'three';

interface SingleVoxel {
  active: boolean;
  settled: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  rvx: number;
  rvy: number;
  rvz: number;
  size: number;
  life: number;
  maxLife: number;
  cr: number;
  cg: number;
  cb: number;
}

interface Puff {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  scale: number;
  grow: number;
  life: number;
  maxLife: number;
  cr: number;
  cg: number;
  cb: number;
}

interface ShockRing {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  maxRadius: number;
}

const DEBRIS_GRAVITY_MPS2 = 25.0;
const DEBRIS_AIR_DRAG_PER_SEC = 0.86;
const DEBRIS_FLOOR_BOUNCE = 0.16;
const DEBRIS_FLOOR_FRICTION = 0.48;
const DEBRIS_WALL_BOUNCE = 0.24;
const MERGE_CLUSTER_SIZE = 5;
const MERGE_CELL_SIZE_M = 1.85;
const MERGE_INTERVAL_SEC = 0.35;

export class VoxelDebrisPool {
  private readonly maxVoxels = 6500;
  private readonly maxPuffs = 360;

  private voxMesh: THREE.InstancedMesh;
  private voxels: SingleVoxel[] = [];
  private activeVoxCount = 0;

  private puffMesh: THREE.InstancedMesh;
  private puffs: Puff[] = [];
  private activePuffCount = 0;

  private shockwaves: ShockRing[] = [];
  private scorchGroup = new THREE.Group();
  private scorchGeo: THREE.CircleGeometry;
  private scorchMat: THREE.MeshBasicMaterial;

  private dummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();
  private tmpMat = new THREE.Matrix4();
  private zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);

  private clampTimer = 0;
  private clampBuckets = new Map<number, number[]>();
  public totalClampedCount = 0;
  private zeroGravityMode = false;
  private zeroGTime = 0;

  private scene: THREE.Scene;
  private islandRoot: THREE.Group;

  constructor(scene: THREE.Scene, islandRoot: THREE.Group) {
    this.scene = scene;
    this.islandRoot = islandRoot;

    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const boxMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.86,
      metalness: 0.05,
    });
    this.voxMesh = new THREE.InstancedMesh(boxGeo, boxMat, this.maxVoxels);
    this.voxMesh.frustumCulled = false;
    this.voxMesh.castShadow = false;
    this.voxMesh.receiveShadow = true;
    this.voxMesh.count = 0;
    for (let i = 0; i < this.maxVoxels; i++) {
      this.voxels.push({
        active: false,
        settled: false,
        px: 0, py: 0, pz: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        rvx: 0, rvy: 0, rvz: 0,
        size: 0.65,
        life: 0,
        maxLife: 1,
        cr: 180, cg: 176, cb: 164,
      });
      this.voxMesh.setMatrixAt(i, this.zeroMat);
      this.voxMesh.setColorAt(i, new THREE.Color(0xb8b0a4));
    }
    this.voxMesh.instanceMatrix.needsUpdate = true;
    if (this.voxMesh.instanceColor) this.voxMesh.instanceColor.needsUpdate = true;
    scene.add(this.voxMesh);

    const puffGeo = new THREE.BoxGeometry(1, 1, 1);
    const puffMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.puffMesh = new THREE.InstancedMesh(puffGeo, puffMat, this.maxPuffs);
    this.puffMesh.frustumCulled = false;
    this.puffMesh.count = 0;
    for (let i = 0; i < this.maxPuffs; i++) {
      this.puffs.push({
        active: false,
        px: 0, py: 0, pz: 0,
        vx: 0, vy: 0, vz: 0,
        scale: 1,
        grow: 1,
        life: 0,
        maxLife: 1,
        cr: 0.8, cg: 0.78, cb: 0.75,
      });
      this.puffMesh.setMatrixAt(i, this.zeroMat);
      this.puffMesh.setColorAt(i, new THREE.Color(0xcfc8be));
    }
    this.puffMesh.instanceMatrix.needsUpdate = true;
    if (this.puffMesh.instanceColor) this.puffMesh.instanceColor.needsUpdate = true;
    scene.add(this.puffMesh);

    this.scorchGeo = new THREE.CircleGeometry(1, 24);
    this.scorchGeo.rotateX(-Math.PI / 2);
    const cv = document.createElement('canvas');
    cv.width = 96;
    cv.height = 96;
    const ctx = cv.getContext('2d')!;
    const g = ctx.createRadialGradient(48, 48, 3, 48, 48, 46);
    g.addColorStop(0.0, 'rgba(18, 12, 10, 0.90)');
    g.addColorStop(0.4, 'rgba(32, 22, 16, 0.65)');
    g.addColorStop(0.75, 'rgba(48, 40, 35, 0.25)');
    g.addColorStop(1.0, 'rgba(40, 36, 32, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 96, 96);
    this.scorchMat = new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(cv),
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.islandRoot.add(this.scorchGroup);
  }

  private swapRemoveVoxel(idx: number): void {
    const last = this.activeVoxCount - 1;
    if (idx < last) {
      const a = this.voxels[idx];
      const b = this.voxels[last];
      this.voxels[idx] = b;
      this.voxels[last] = a;
      this.voxMesh.getMatrixAt(last, this.tmpMat);
      this.voxMesh.setMatrixAt(idx, this.tmpMat);
      this.tmpColor.setRGB(b.cr / 255, b.cg / 255, b.cb / 255, THREE.SRGBColorSpace);
      this.voxMesh.setColorAt(idx, this.tmpColor);
      if (this.voxMesh.instanceColor) this.voxMesh.instanceColor.needsUpdate = true;
    }
    this.voxels[last].active = false;
    this.voxels[last].settled = false;
    this.activeVoxCount = last;
    this.voxMesh.count = last;
  }

  private swapRemovePuff(idx: number): void {
    const last = this.activePuffCount - 1;
    if (idx < last) {
      const a = this.puffs[idx];
      const b = this.puffs[last];
      this.puffs[idx] = b;
      this.puffs[last] = a;
      this.puffMesh.getMatrixAt(last, this.tmpMat);
      this.puffMesh.setMatrixAt(idx, this.tmpMat);
      this.tmpColor.setRGB(b.cr, b.cg, b.cb);
      this.puffMesh.setColorAt(idx, this.tmpColor);
      if (this.puffMesh.instanceColor) this.puffMesh.instanceColor.needsUpdate = true;
    }
    this.puffs[last].active = false;
    this.activePuffCount = last;
    this.puffMesh.count = last;
  }

  public spawnVoxel(
    wx: number,
    wy: number,
    wz: number,
    vx: number,
    vy: number,
    vz: number,
    size: number,
    r: number,
    g: number,
    b: number
  ): void {
    let idx: number;
    if (this.activeVoxCount < this.maxVoxels) {
      idx = this.activeVoxCount++;
      this.voxMesh.count = this.activeVoxCount;
    } else {
      idx = Math.floor(Math.random() * this.maxVoxels);
    }
    const v = this.voxels[idx];
    v.active = true;
    v.settled = false;
    v.px = wx;
    v.py = wy;
    v.pz = wz;
    v.vx = vx;
    v.vy = vy;
    v.vz = vz;
    v.rx = Math.random() * 6.28;
    v.ry = Math.random() * 6.28;
    v.rz = Math.random() * 6.28;
    v.rvx = (Math.random() - 0.5) * 5.2;
    v.rvy = (Math.random() - 0.5) * 5.2;
    v.rvz = (Math.random() - 0.5) * 5.2;
    v.size = size * (0.84 + Math.random() * 0.24);
    v.life = 0;
    v.maxLife = 26 + Math.random() * 16;
    v.cr = r;
    v.cg = g;
    v.cb = b;

    this.dummy.position.set(wx, wy, wz);
    this.dummy.rotation.set(v.rx, v.ry, v.rz);
    this.dummy.scale.setScalar(v.size);
    this.dummy.updateMatrix();
    this.voxMesh.setMatrixAt(idx, this.dummy.matrix);
    this.voxMesh.instanceMatrix.needsUpdate = true;

    this.tmpColor.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
    this.voxMesh.setColorAt(idx, this.tmpColor);
    if (this.voxMesh.instanceColor) this.voxMesh.instanceColor.needsUpdate = true;
  }

  public blastVoxels(cx: number, cy: number, cz: number, radius: number, strength: number): void {
    const rSq = radius * radius;
    for (let i = 0; i < this.activeVoxCount; i++) {
      const v = this.voxels[i];
      const dx = v.px - cx;
      const dy = v.py - cy;
      const dz = v.pz - cz;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq > rSq || dSq < 0.01) continue;
      const d = Math.sqrt(dSq);
      const fall = 1 - d / radius;
      const inv = 1 / d;
      const boost = Math.min(20, (4.5 + strength * 0.011) * fall);
      v.vx += dx * inv * boost;
      v.vy += Math.min(11, Math.max(2.2, (dy * inv + 0.24) * boost));
      v.vz += dz * inv * boost;
      v.rvx = (Math.random() - 0.5) * 5.5;
      v.rvy = (Math.random() - 0.5) * 5.5;
      v.rvz = (Math.random() - 0.5) * 5.5;
      v.settled = false;
    }
  }

  public vortexVoxels(cx: number, cy: number, cz: number, radius: number, height: number, dt: number): void {
    for (let i = 0; i < this.activeVoxCount; i++) {
      const v = this.voxels[i];
      const dx = cx - v.px;
      const dz = cz - v.pz;
      const d = Math.hypot(dx, dz);
      const relY = v.py - cy;
      if (d > radius || relY < -10 || relY > height) continue;
      const fall = 1 - d / radius;
      const nx = d > 0.2 ? dx / d : 0;
      const nz = d > 0.2 ? dz / d : 0;
      v.settled = false;
      v.vx += (nx * 46 - nz * 92) * fall * dt;
      v.vz += (nz * 46 + nx * 92) * fall * dt;
      v.vy += 58 * fall * dt;
    }
  }

  public pullVoxels(cx: number, cy: number, cz: number, radius: number, strength: number, dt: number): void {
    const rSq = radius * radius;
    for (let i = 0; i < this.activeVoxCount; i++) {
      const v = this.voxels[i];
      const dx = cx - v.px;
      const dy = cy - v.py;
      const dz = cz - v.pz;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq > rSq || dSq < 1.0) continue;
      const d = Math.sqrt(dSq);
      const fall = 1 - d / radius;
      const inv = 1 / d;
      const pull = strength * fall * dt * 1.4;
      v.settled = false;
      v.vx += (dx * inv - dz * inv * 0.45) * pull;
      v.vy += dy * inv * pull;
      v.vz += (dz * inv + dx * inv * 0.45) * pull;
    }
  }

  private allocatePuffSlot(): number {
    if (this.activePuffCount < this.maxPuffs) {
      const idx = this.activePuffCount++;
      this.puffMesh.count = this.activePuffCount;
      return idx;
    }
    return Math.floor(Math.random() * this.maxPuffs);
  }

  public burstSmokeFire(origin: THREE.Vector3, count: number, radius: number, fireRatio = 0.45): void {
    for (let i = 0; i < count; i++) {
      const idx = this.allocatePuffSlot();
      const p = this.puffs[idx];
      const isFire = Math.random() < fireRatio;
      p.active = true;
      p.life = 0;
      p.maxLife = isFire ? 0.28 + Math.random() * 0.26 : 0.55 + Math.random() * 0.45;
      p.px = origin.x + (Math.random() - 0.5) * radius;
      p.py = origin.y + Math.random() * radius * 0.4;
      p.pz = origin.z + (Math.random() - 0.5) * radius;
      const a = Math.random() * Math.PI * 2;
      const spd = (isFire ? 8.5 : 3.8) * (0.4 + Math.random() * 0.8);
      p.vx = Math.cos(a) * spd;
      p.vy = (isFire ? 8.5 : 3.2) + Math.random() * 5.5;
      p.vz = Math.sin(a) * spd;
      p.scale = (isFire ? 0.8 : 0.75) + Math.random() * Math.min(2.2, radius * 0.22);
      p.grow = isFire ? 3.5 : 1.4;

      if (isFire) {
        p.cr = 1.0; p.cg = 0.48 + Math.random() * 0.35; p.cb = 0.12;
      } else {
        const g = 0.58 + Math.random() * 0.22;
        p.cr = g * 1.03; p.cg = g; p.cb = g * 0.96;
      }
      this.tmpColor.setRGB(p.cr, p.cg, p.cb);
      this.puffMesh.setColorAt(idx, this.tmpColor);
    }
    if (this.puffMesh.instanceColor) this.puffMesh.instanceColor.needsUpdate = true;
  }

  public setZeroGravityMode(enabled: boolean): void {
    this.zeroGravityMode = enabled;
    if (enabled) {
      for (let i = 0; i < this.activeVoxCount; i++) {
        const v = this.voxels[i];
        v.settled = false;
        v.rvx = (Math.random() - 0.5) * 1.4;
        v.rvy = (Math.random() - 0.5) * 1.4;
        v.rvz = (Math.random() - 0.5) * 1.4;
      }
    }
  }

  public isZeroGravityMode(): boolean {
    return this.zeroGravityMode;
  }

  public applySubtleReverseGravity(
    ceilingY: number,
    strength: number,
    dt: number,
    isSolidWorld?: (wx: number, wy: number, wz: number) => boolean
  ): void {
    if (strength <= 0.01 || dt <= 0) return;
    const liftAccel = DEBRIS_GRAVITY_MPS2 * (0.98 + 0.24 * strength);
    const maxRise = 2.6 + 4.8 * strength;
    const horizDamp = Math.pow(0.55, dt);

    for (let i = 0; i < this.activeVoxCount; i++) {
      const v = this.voxels[i];
      if (v.py >= ceilingY - 4) continue;

      if (v.settled) {
        if (strength > 0.2 && Math.random() < dt * strength * 1.35) {
          v.settled = false;
          v.vy = 0.6 + Math.random() * 1.4;
          v.rvx = (Math.random() - 0.5) * 1.2;
          v.rvy = (Math.random() - 0.5) * 1.2;
          v.rvz = (Math.random() - 0.5) * 1.2;
        } else {
          continue;
        }
      }

      if (isSolidWorld && isSolidWorld(v.px, v.py + v.size * 0.65, v.pz)) {
        v.vy = Math.min(0, v.vy);
        continue;
      }

      v.vy += liftAccel * dt;
      if (v.vy > maxRise) {
        v.vy += (maxRise - v.vy) * Math.min(1, dt * 3.5);
      }
      v.vx *= horizDamp;
      v.vz *= horizDamp;
    }
  }

  public burstIncursionEnergy(origin: THREE.Vector3, count: number, radius: number): void {
    for (let i = 0; i < count; i++) {
      const idx = this.allocatePuffSlot();
      const p = this.puffs[idx];
      p.active = true;
      p.life = 0;
      p.maxLife = 0.35 + Math.random() * 0.4;
      p.px = origin.x + (Math.random() - 0.5) * radius * 1.5;
      p.py = origin.y + (Math.random() - 0.3) * radius * 1.1;
      p.pz = origin.z + (Math.random() - 0.5) * radius * 1.5;
      const a = Math.random() * Math.PI * 2;
      const spd = 8.0 + Math.random() * 18.0;
      p.vx = Math.cos(a) * spd;
      p.vy = 6.0 + Math.random() * 14.0;
      p.vz = Math.sin(a) * spd;
      p.scale = 1.1 + Math.random() * Math.min(3.4, radius * 0.18);
      p.grow = 3.2;

      const pick = Math.random();
      if (pick < 0.42) {
        p.cr = 0.98; p.cg = 0.42; p.cb = 0.08;
      } else if (pick < 0.72) {
        p.cr = 0.99; p.cg = 0.72; p.cb = 0.16;
      } else if (pick < 0.90) {
        p.cr = 0.14; p.cg = 0.08; p.cb = 0.07;
      } else {
        p.cr = 0.92; p.cg = 0.22; p.cb = 0.06;
      }
      this.tmpColor.setRGB(p.cr, p.cg, p.cb);
      this.puffMesh.setColorAt(idx, this.tmpColor);
    }
    if (this.puffMesh.instanceColor) this.puffMesh.instanceColor.needsUpdate = true;
  }

  public burstPurpleEnergy(origin: THREE.Vector3, count: number, radius: number, colorMode: 'purple' | 'blue' | 'red' = 'purple'): void {
    for (let i = 0; i < count; i++) {
      const idx = this.allocatePuffSlot();
      const p = this.puffs[idx];
      p.active = true;
      p.life = 0;
      p.maxLife = 0.22 + Math.random() * 0.28;
      p.px = origin.x + (Math.random() - 0.5) * radius * 1.4;
      p.py = origin.y + (Math.random() - 0.5) * radius * 1.4;
      p.pz = origin.z + (Math.random() - 0.5) * radius * 1.4;
      const a = Math.random() * Math.PI * 2;
      const spd = 6.0 + Math.random() * 14.0;
      p.vx = Math.cos(a) * spd;
      p.vy = (Math.random() - 0.3) * spd;
      p.vz = Math.sin(a) * spd;
      p.scale = 0.9 + Math.random() * Math.min(2.6, radius * 0.24);
      p.grow = 2.8;

      if (colorMode === 'blue') {
        p.cr = 0.22; p.cg = 0.72 + Math.random() * 0.25; p.cb = 1.0;
      } else if (colorMode === 'red') {
        p.cr = 1.0; p.cg = 0.2 + Math.random() * 0.25; p.cb = 0.34;
      } else {
        const pick = Math.random();
        if (pick < 0.28) {
          p.cr = 0.96; p.cg = 0.86; p.cb = 1.0;
        } else if (pick < 0.68) {
          p.cr = 0.84; p.cg = 0.34; p.cb = 0.96;
        } else {
          p.cr = 0.48; p.cg = 0.22; p.cb = 0.92;
        }
      }
      this.tmpColor.setRGB(p.cr, p.cg, p.cb);
      this.puffMesh.setColorAt(idx, this.tmpColor);
    }
    if (this.puffMesh.instanceColor) this.puffMesh.instanceColor.needsUpdate = true;
  }

  private mergeSettledVoxelClusters(): boolean {
    this.clampBuckets.clear();
    const invCell = 1 / MERGE_CELL_SIZE_M;

    for (let i = 0; i < this.activeVoxCount; i++) {
      const v = this.voxels[i];
      if (!v.settled) continue;
      const gx = Math.floor(v.px * invCell) + 512;
      const gy = Math.floor(v.py * invCell) + 512;
      const gz = Math.floor(v.pz * invCell) + 512;
      const key = gx * 1048576 + gy * 1024 + gz;
      let list = this.clampBuckets.get(key);
      if (!list) {
        list = [];
        this.clampBuckets.set(key, list);
      }
      list.push(i);
    }

    const victims: number[] = [];
    const invCluster = 1 / MERGE_CLUSTER_SIZE;
    for (const list of this.clampBuckets.values()) {
      if (list.length < MERGE_CLUSTER_SIZE) continue;
      for (let k = 0; k + MERGE_CLUSTER_SIZE - 1 < list.length; k += MERGE_CLUSTER_SIZE) {
        const sIdx = list[k];
        const vS = this.voxels[sIdx];
        let mx = vS.px;
        let my = vS.py;
        let mz = vS.pz;

        for (let j = 1; j < MERGE_CLUSTER_SIZE; j++) {
          const victimIdx = list[k + j];
          const vv = this.voxels[victimIdx];
          mx += vv.px;
          my += vv.py;
          mz += vv.pz;
          victims.push(victimIdx);
          this.totalClampedCount++;
        }

        vS.px = mx * invCluster;
        vS.py = my * invCluster;
        vS.pz = mz * invCluster;
        vS.size = Math.min(1.32, vS.size * 1.22);
        vS.life = Math.min(vS.life, vS.maxLife * 0.45);

        this.dummy.position.set(vS.px, vS.py, vS.pz);
        this.dummy.rotation.set(vS.rx, vS.ry, vS.rz);
        this.dummy.scale.set(vS.size, vS.size, vS.size);
        this.dummy.updateMatrix();
        this.voxMesh.setMatrixAt(sIdx, this.dummy.matrix);
      }
    }

    if (victims.length === 0) return false;
    victims.sort((a, b) => b - a);
    for (let i = 0; i < victims.length; i++) {
      this.swapRemoveVoxel(victims[i]);
    }
    return true;
  }

  public getActiveVoxelCount(): number {
    return this.activeVoxCount;
  }

  public hasActiveEffects(): boolean {
    return this.activeVoxCount > 0 || this.activePuffCount > 0 || this.shockwaves.length > 0;
  }

  public spawnShockwave(origin: THREE.Vector3, maxRadius: number, colorHex = 0xffaa44): void {
    const geo = new THREE.RingGeometry(0.76, 1.0, 32);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(origin.x, Math.max(0.4, origin.y + 0.4), origin.z);
    this.scene.add(mesh);
    this.shockwaves.push({ mesh, mat, age: 0, duration: 0.48, maxRadius });
  }

  public spawnScorchMark(worldPos: THREE.Vector3, radius: number): void {
    if (this.scorchGroup.children.length > 42) {
      this.scorchGroup.remove(this.scorchGroup.children[0]);
    }
    const localPos = this.islandRoot.worldToLocal(worldPos.clone());
    const mesh = new THREE.Mesh(this.scorchGeo, this.scorchMat);
    mesh.position.set(localPos.x, 0.14 + Math.random() * 0.04, localPos.z);
    mesh.scale.set(radius, 1, radius);
    this.scorchGroup.add(mesh);
  }

  public update(
    dt: number,
    isSolidWorld?: (wx: number, wy: number, wz: number) => boolean
  ): void {
    if (dt <= 0) return;

    let voxDirty = false;
    if (this.zeroGravityMode) {
      this.zeroGTime += dt;
      const zeroDrag = Math.pow(0.52, dt);
      const tNow = this.zeroGTime;
      for (let i = this.activeVoxCount - 1; i >= 0; i--) {
        const v = this.voxels[i];
        voxDirty = true;
        v.settled = false;
        v.vx *= zeroDrag;
        v.vy *= zeroDrag;
        v.vz *= zeroDrag;

        const phase = i * 0.73;
        const driftX = Math.sin(tNow * 0.35 + phase) * 0.85;
        const driftY = Math.cos(tNow * 0.42 + phase * 1.3) * 0.65;
        const driftZ = Math.cos(tNow * 0.31 + phase * 0.9) * 0.85;

        const rSq = v.px * v.px + v.pz * v.pz;
        if (rSq > 330 * 330) {
          v.vx -= v.px * 0.008 * dt;
          v.vz -= v.pz * 0.008 * dt;
        }
        if (v.py < -115) v.vy += 3.0 * dt;
        else if (v.py > 235) v.vy -= 3.0 * dt;

        v.px += (v.vx + driftX) * dt;
        v.py += (v.vy + driftY) * dt;
        v.pz += (v.vz + driftZ) * dt;
        v.rx += v.rvx * dt * 0.45;
        v.ry += v.rvy * dt * 0.45;
        v.rz += v.rvz * dt * 0.45;

        this.dummy.position.set(v.px, v.py, v.pz);
        this.dummy.rotation.set(v.rx, v.ry, v.rz);
        this.dummy.scale.setScalar(v.size);
        this.dummy.updateMatrix();
        this.voxMesh.setMatrixAt(i, this.dummy.matrix);
      }
    } else {
      const airDamp = Math.pow(DEBRIS_AIR_DRAG_PER_SEC, dt);

      for (let i = this.activeVoxCount - 1; i >= 0; i--) {
        const v = this.voxels[i];
        v.life += dt;
        if (v.life >= v.maxLife || v.py < -320) {
          this.swapRemoveVoxel(i);
          voxDirty = true;
          continue;
        }
        if (v.settled) {
          if (isSolidWorld && !isSolidWorld(v.px, v.py - v.size * 0.55, v.pz)) {
            v.settled = false;
          } else if (v.life < v.maxLife * 0.88) {
            continue;
          }
        }

        voxDirty = true;
        v.vy -= DEBRIS_GRAVITY_MPS2 * dt;
        v.vx *= airDamp;
        v.vz *= airDamp;
        const nextX = v.px + v.vx * dt;
        const nextY = v.py + v.vy * dt;
        const nextZ = v.pz + v.vz * dt;
        v.rx += v.rvx * dt;
        v.ry += v.rvy * dt;
        v.rz += v.rvz * dt;

        if (isSolidWorld && isSolidWorld(nextX, nextY - v.size * 0.35, nextZ)) {
          if (isSolidWorld(v.px, nextY - v.size * 0.35, v.pz)) {
            v.vy = Math.abs(v.vy) > 2.2 ? -v.vy * DEBRIS_FLOOR_BOUNCE : 0;
            v.vx *= DEBRIS_FLOOR_FRICTION;
            v.vz *= DEBRIS_FLOOR_FRICTION;
            v.rvx *= 0.4;
            v.rvy *= 0.4;
            v.rvz *= 0.4;
            v.px = nextX;
            v.pz = nextZ;
            if (Math.abs(v.vy) < 1.2 && Math.hypot(v.vx, v.vz) < 1.0) {
              v.vx = v.vy = v.vz = 0;
              v.rvx = v.rvy = v.rvz = 0;
              v.settled = true;
            }
          } else {
            v.vx *= -DEBRIS_WALL_BOUNCE;
            v.vz *= -DEBRIS_WALL_BOUNCE;
            v.py = nextY;
          }
        } else {
          v.px = nextX;
          v.py = nextY;
          v.pz = nextZ;
        }

        const fade = v.life > v.maxLife * 0.88 ? 1 - (v.life - v.maxLife * 0.88) / (v.maxLife * 0.12) : 1;
        const sc = Math.max(0.01, v.size * fade);
        this.dummy.position.set(v.px, v.py, v.pz);
        this.dummy.rotation.set(v.rx, v.ry, v.rz);
        this.dummy.scale.set(sc, sc, sc);
        this.dummy.updateMatrix();
        this.voxMesh.setMatrixAt(i, this.dummy.matrix);
      }

      this.clampTimer += dt;
      if (this.clampTimer >= MERGE_INTERVAL_SEC && this.activeVoxCount >= MERGE_CLUSTER_SIZE) {
        this.clampTimer = 0;
        if (this.mergeSettledVoxelClusters()) {
          voxDirty = true;
        }
      }
    }

    if (voxDirty) this.voxMesh.instanceMatrix.needsUpdate = true;

    let puffDirty = false;
    const puffDamp = Math.pow(0.25, dt);
    for (let i = this.activePuffCount - 1; i >= 0; i--) {
      const p = this.puffs[i];
      puffDirty = true;
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.swapRemovePuff(i);
        continue;
      }
      const t = p.life / p.maxLife;
      p.px += p.vx * dt;
      p.py += p.vy * dt;
      p.pz += p.vz * dt;
      p.vx *= puffDamp;
      p.vy *= puffDamp;
      p.vz *= puffDamp;
      const sc = Math.max(0.01, (p.scale + p.grow * p.life) * (1 - t * t));
      this.dummy.position.set(p.px, p.py, p.pz);
      this.dummy.rotation.set(t * 2, t * 3, 0);
      this.dummy.scale.set(sc, sc, sc);
      this.dummy.updateMatrix();
      this.puffMesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (puffDirty) this.puffMesh.instanceMatrix.needsUpdate = true;

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.age += dt;
      const t = sw.age / sw.duration;
      if (t >= 1) {
        this.scene.remove(sw.mesh);
        sw.mesh.geometry.dispose();
        sw.mat.dispose();
        this.shockwaves.splice(i, 1);
        continue;
      }
      const r = 1 + (sw.maxRadius - 1) * (1 - Math.pow(1 - t, 3));
      sw.mesh.scale.set(r, r, r);
      sw.mat.opacity = 0.88 * (1 - t);
    }
  }

  public reset(): void {
    this.clampTimer = 0;
    this.totalClampedCount = 0;
    this.zeroGravityMode = false;
    this.zeroGTime = 0;
    for (let i = 0; i < this.activeVoxCount; i++) {
      this.voxels[i].active = false;
      this.voxels[i].settled = false;
    }
    this.activeVoxCount = 0;
    this.voxMesh.count = 0;

    for (let i = 0; i < this.activePuffCount; i++) {
      this.puffs[i].active = false;
    }
    this.activePuffCount = 0;
    this.puffMesh.count = 0;

    for (const sw of this.shockwaves) {
      this.scene.remove(sw.mesh);
      sw.mesh.geometry.dispose();
      sw.mat.dispose();
    }
    this.shockwaves = [];

    while (this.scorchGroup.children.length > 0) {
      this.scorchGroup.remove(this.scorchGroup.children[0]);
    }
  }
}
