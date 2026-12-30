import * as THREE from 'three';
import {
  MeshStandardNodeMaterial,
  StorageBufferAttribute,
  StorageInstancedBufferAttribute,
  type ComputeNode,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn,
  If,
  abs,
  clamp,
  cos,
  float,
  instanceIndex,
  max,
  min,
  normalGeometry,
  positionGeometry,
  pow,
  rotate,
  select,
  sin,
  sqrt,
  storage,
  transformNormalToView,
  uint,
  uniform,
  varying,
  vec3,
  vec4,
} from 'three/tsl';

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

const GPU_MAX_VOXELS = 32768;
const GPU_MAX_VOXELS_MASK = GPU_MAX_VOXELS - 1;
const GPU_SPAWN_BATCH = 1024;

const TRIG_SIZE = 4096;
const TRIG_MASK = TRIG_SIZE - 1;
const TRIG_QUARTER = TRIG_SIZE >> 2;
const TRIG_SCALE = TRIG_SIZE / (Math.PI * 2);
const TRIG_SIN = new Float32Array(TRIG_SIZE);
for (let i = 0; i < TRIG_SIZE; i++) {
  TRIG_SIN[i] = Math.sin((i / TRIG_SIZE) * Math.PI * 2);
}
TRIG_SIN[0] = 0;
TRIG_SIN[TRIG_QUARTER] = 1;
TRIG_SIN[TRIG_QUARTER * 2] = 0;
TRIG_SIN[TRIG_QUARTER * 3] = -1;

function writeEulerScalePos(
  arr: Float32Array | (ArrayLike<number> & { [index: number]: number }),
  offset: number,
  px: number,
  py: number,
  pz: number,
  rx: number,
  ry: number,
  rz: number,
  s: number
): void {
  const ix = (rx * TRIG_SCALE) | 0;
  const iy = (ry * TRIG_SCALE) | 0;
  const iz = (rz * TRIG_SCALE) | 0;

  const a = TRIG_SIN[(ix + TRIG_QUARTER) & TRIG_MASK];
  const b = TRIG_SIN[ix & TRIG_MASK];
  const c = TRIG_SIN[(iy + TRIG_QUARTER) & TRIG_MASK];
  const d = TRIG_SIN[iy & TRIG_MASK];
  const e = TRIG_SIN[(iz + TRIG_QUARTER) & TRIG_MASK];
  const f = TRIG_SIN[iz & TRIG_MASK];

  const ae = a * e;
  const af = a * f;
  const be = b * e;
  const bf = b * f;
  const cs = c * s;

  arr[offset] = cs * e;
  arr[offset + 1] = (af + be * d) * s;
  arr[offset + 2] = (bf - ae * d) * s;
  arr[offset + 3] = 0;

  arr[offset + 4] = -cs * f;
  arr[offset + 5] = (ae - bf * d) * s;
  arr[offset + 6] = (be + af * d) * s;
  arr[offset + 7] = 0;

  arr[offset + 8] = d * s;
  arr[offset + 9] = -b * cs;
  arr[offset + 10] = a * cs;
  arr[offset + 11] = 0;

  arr[offset + 12] = px;
  arr[offset + 13] = py;
  arr[offset + 14] = pz;
  arr[offset + 15] = 1;
}

function markBufferRange(attr: THREE.BufferAttribute, count: number): void {
  if (count <= 0) return;
  const ranges = attr.updateRanges;
  if (ranges.length === 1 && ranges[0].start === 0) {
    ranges[0].count = count;
  } else {
    attr.clearUpdateRanges();
    attr.addUpdateRange(0, count);
  }
  attr.needsUpdate = true;
}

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

  private tmpColor = new THREE.Color();

  private frameTick = 0;
  private clampTimer = 0;
  private clampBuckets = new Map<number, number[]>();
  public totalClampedCount = 0;
  private zeroGravityMode = false;
  private zeroGTime = 0;

  private scene: THREE.Scene;
  private islandRoot: THREE.Group;

  // WebGPU Compute Debris state (32,768 GPU-simulated voxels + HDR glowing sparks)
  private renderer: WebGPURenderer | null = null;
  private gpuEnabled = false;
  private gpuVoxMesh: THREE.InstancedMesh | null = null;

  private posSizeAttr: StorageInstancedBufferAttribute | null = null;
  private velLifeAttr: StorageInstancedBufferAttribute | null = null;
  private rotMaxAttr: StorageInstancedBufferAttribute | null = null;
  private colFlagsAttr: StorageInstancedBufferAttribute | null = null;

  private spawnPosSizeArr = new Float32Array(GPU_SPAWN_BATCH * 4);
  private spawnVelLifeArr = new Float32Array(GPU_SPAWN_BATCH * 4);
  private spawnRotMaxArr = new Float32Array(GPU_SPAWN_BATCH * 4);
  private spawnColFlagsArr = new Float32Array(GPU_SPAWN_BATCH * 4);
  private spawnPosSizeAttr: StorageBufferAttribute | null = null;
  private spawnVelLifeAttr: StorageBufferAttribute | null = null;
  private spawnRotMaxAttr: StorageBufferAttribute | null = null;
  private spawnColFlagsAttr: StorageBufferAttribute | null = null;

  private computeSpawn: ComputeNode | null = null;
  private computeUpdate: ComputeNode | null = null;
  private computeReset: ComputeNode | null = null;

  private uSpawnBase = uniform(0, 'uint');
  private uSpawnCount = uniform(0, 'uint');
  private uDt = uniform(0.016);
  private uZeroG = uniform(0.0);
  private uTime = uniform(0.0);
  private uRevGravStrength = uniform(0.0);
  private uRevGravCeilY = uniform(200.0);
  private uRevGravDt = uniform(0.0);
  private uBlastPosRad = uniform(new THREE.Vector4(0, 0, 0, 1));
  private uBlastStrength = uniform(0.0);
  private uVortexPosRad = uniform(new THREE.Vector4(0, 0, 0, 1));
  private uVortexHeight = uniform(0.0);
  private uVortexDt = uniform(0.0);
  private uPullPosRad = uniform(new THREE.Vector4(0, 0, 0, 1));
  private uPullStrength = uniform(0.0);
  private uPullDt = uniform(0.0);

  private pendingSpawnCount = 0;
  private gpuRingCursor = 0;
  private gpuSimTime = 0;
  private gpuActiveApprox = 0;
  private gpuRecountTimer = 0;
  private gpuSlotExpiry = new Float32Array(GPU_MAX_VOXELS);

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
    const voxMatArr = this.voxMesh.instanceMatrix.array as Float32Array;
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
      voxMatArr[i * 16 + 15] = 1;
    }
    this.tmpColor.setHex(0xb8b0a4);
    this.voxMesh.setColorAt(0, this.tmpColor);
    const voxColArr = this.voxMesh.instanceColor!.array as Float32Array;
    for (let i = 1; i < this.maxVoxels; i++) {
      const o = i * 3;
      voxColArr[o] = this.tmpColor.r;
      voxColArr[o + 1] = this.tmpColor.g;
      voxColArr[o + 2] = this.tmpColor.b;
    }
    this.voxMesh.instanceMatrix.needsUpdate = true;
    this.voxMesh.instanceColor!.needsUpdate = true;
    scene.add(this.voxMesh);

    const puffGeo = new THREE.BoxGeometry(1, 1, 1);
    const puffMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
      toneMapped: false,
    });
    this.puffMesh = new THREE.InstancedMesh(puffGeo, puffMat, this.maxPuffs);
    this.puffMesh.frustumCulled = false;
    this.puffMesh.count = 0;
    const puffMatArr = this.puffMesh.instanceMatrix.array as Float32Array;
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
      puffMatArr[i * 16 + 15] = 1;
    }
    this.tmpColor.setHex(0xcfc8be);
    this.puffMesh.setColorAt(0, this.tmpColor);
    const puffColArr = this.puffMesh.instanceColor!.array as Float32Array;
    for (let i = 1; i < this.maxPuffs; i++) {
      const o = i * 3;
      puffColArr[o] = this.tmpColor.r;
      puffColArr[o + 1] = this.tmpColor.g;
      puffColArr[o + 2] = this.tmpColor.b;
    }
    this.puffMesh.instanceMatrix.needsUpdate = true;
    this.puffMesh.instanceColor!.needsUpdate = true;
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

  public initRenderer(renderer: WebGPURenderer): void {
    this.renderer = renderer;
    const isWebGPU = Boolean((renderer.backend as { isWebGPUBackend?: boolean })?.isWebGPUBackend);
    if (isWebGPU && !this.gpuEnabled) {
      this.initGpuComputeDebris();
    }
  }

  private initGpuComputeDebris(): void {
    this.gpuEnabled = true;
    this.voxMesh.visible = false;

    this.posSizeAttr = new StorageInstancedBufferAttribute(new Float32Array(GPU_MAX_VOXELS * 4), 4);
    this.velLifeAttr = new StorageInstancedBufferAttribute(new Float32Array(GPU_MAX_VOXELS * 4), 4);
    this.rotMaxAttr = new StorageInstancedBufferAttribute(new Float32Array(GPU_MAX_VOXELS * 4), 4);
    this.colFlagsAttr = new StorageInstancedBufferAttribute(new Float32Array(GPU_MAX_VOXELS * 4), 4);

    this.spawnPosSizeAttr = new StorageBufferAttribute(this.spawnPosSizeArr, 4);
    this.spawnVelLifeAttr = new StorageBufferAttribute(this.spawnVelLifeArr, 4);
    this.spawnRotMaxAttr = new StorageBufferAttribute(this.spawnRotMaxArr, 4);
    this.spawnColFlagsAttr = new StorageBufferAttribute(this.spawnColFlagsArr, 4);

    // Read-write storage views for compute kernels
    const posSizeStorage = storage(this.posSizeAttr, 'vec4');
    const velLifeStorage = storage(this.velLifeAttr, 'vec4');
    const rotMaxStorage = storage(this.rotMaxAttr, 'vec4');
    const colFlagsStorage = storage(this.colFlagsAttr, 'vec4');

    // Read-only staging views for spawn kernel
    const spawnPosSizeStorage = storage(this.spawnPosSizeAttr, 'vec4').toReadOnly();
    const spawnVelLifeStorage = storage(this.spawnVelLifeAttr, 'vec4').toReadOnly();
    const spawnRotMaxStorage = storage(this.spawnRotMaxAttr, 'vec4').toReadOnly();
    const spawnColFlagsStorage = storage(this.spawnColFlagsAttr, 'vec4').toReadOnly();

    // Separate read-only views for vertex/fragment rendering
    const renderPosSizeStorage = storage(this.posSizeAttr, 'vec4').toReadOnly();
    const renderVelLifeStorage = storage(this.velLifeAttr, 'vec4').toReadOnly();
    const renderRotMaxStorage = storage(this.rotMaxAttr, 'vec4').toReadOnly();
    const renderColFlagsStorage = storage(this.colFlagsAttr, 'vec4').toReadOnly();

    // 1. Race-free GPU spawn staging kernel (1024 slots/dispatch)
    this.computeSpawn = Fn(() => {
      If(instanceIndex.lessThan(this.uSpawnCount), () => {
        const dstIdx = this.uSpawnBase.add(instanceIndex).bitAnd(uint(GPU_MAX_VOXELS_MASK));
        posSizeStorage.element(dstIdx).assign(spawnPosSizeStorage.element(instanceIndex));
        velLifeStorage.element(dstIdx).assign(spawnVelLifeStorage.element(instanceIndex));
        rotMaxStorage.element(dstIdx).assign(spawnRotMaxStorage.element(instanceIndex));
        colFlagsStorage.element(dstIdx).assign(spawnColFlagsStorage.element(instanceIndex));
      });
    })().compute(GPU_SPAWN_BATCH);

    // 2. GPU reset kernel (zeroes all 32,768 slots without CPU buffer clobber)
    this.computeReset = Fn(() => {
      posSizeStorage.element(instanceIndex).assign(vec4(0.0, -9999.0, 0.0, 0.0));
      velLifeStorage.element(instanceIndex).assign(vec4(0.0, 0.0, 0.0, 0.0));
    })().compute(GPU_MAX_VOXELS);

    // 3. Main 32,768-voxel physics & force compute kernel
    this.computeUpdate = Fn(() => {
      const posSize = posSizeStorage.element(instanceIndex).toVar();
      const size = posSize.w.toVar();

      If(size.greaterThan(0.001), () => {
        const velLife = velLifeStorage.element(instanceIndex).toVar();
        const rotMax = rotMaxStorage.element(instanceIndex).toVar();

        const px = posSize.x.toVar();
        const py = posSize.y.toVar();
        const pz = posSize.z.toVar();

        const vx = velLife.x.toVar();
        const vy = velLife.y.toVar();
        const vz = velLife.z.toVar();
        const life = velLife.w.toVar();

        const rx = rotMax.x.toVar();
        const ry = rotMax.y.toVar();
        const rz = rotMax.z.toVar();
        const maxLife = rotMax.w;

        const dt = this.uDt;
        const fIdx = float(instanceIndex);

        const spinX = sin(fIdx.mul(1.73).add(0.41)).mul(2.6);
        const spinY = cos(fIdx.mul(2.31).add(1.17)).mul(2.6);
        const spinZ = sin(fIdx.mul(3.19).add(2.03)).mul(2.6);

        // One-shot blast impulse
        If(this.uBlastStrength.greaterThan(0.001), () => {
          const bdx = px.sub(this.uBlastPosRad.x);
          const bdy = py.sub(this.uBlastPosRad.y);
          const bdz = pz.sub(this.uBlastPosRad.z);
          const bdSq = bdx.mul(bdx).add(bdy.mul(bdy)).add(bdz.mul(bdz));
          const bRad = max(this.uBlastPosRad.w, float(0.01));
          const bRadSq = bRad.mul(bRad);
          If(bdSq.lessThan(bRadSq).and(bdSq.greaterThan(0.01)), () => {
            const bd = sqrt(bdSq);
            const fall = float(1.0).sub(bd.div(bRad));
            const invD = float(1.0).div(bd);
            const boost = min(float(20.0), float(4.5).add(this.uBlastStrength.mul(0.011)).mul(fall));
            vx.addAssign(bdx.mul(invD).mul(boost));
            vy.addAssign(min(float(11.0), max(float(2.2), bdy.mul(invD).add(0.24).mul(boost))));
            vz.addAssign(bdz.mul(invD).mul(boost));
          });
        });

        // Tornado vortex swirl
        If(this.uVortexHeight.greaterThan(0.001), () => {
          const vdx = this.uVortexPosRad.x.sub(px);
          const vdz = this.uVortexPosRad.z.sub(pz);
          const vd = sqrt(vdx.mul(vdx).add(vdz.mul(vdz)));
          const relY = py.sub(this.uVortexPosRad.y);
          const vRad = max(this.uVortexPosRad.w, float(0.01));
          If(vd.lessThan(vRad).and(relY.greaterThan(-10.0)).and(relY.lessThan(this.uVortexHeight)), () => {
            const fall = float(1.0).sub(vd.div(vRad));
            const safeInv = select(vd.greaterThan(0.2), float(1.0).div(max(vd, float(0.2))), float(0.0));
            const nx = vdx.mul(safeInv);
            const nz = vdz.mul(safeInv);
            const vdt = this.uVortexDt;
            vx.addAssign(nx.mul(46.0).sub(nz.mul(92.0)).mul(fall).mul(vdt));
            vz.addAssign(nz.mul(46.0).add(nx.mul(92.0)).mul(fall).mul(vdt));
            vy.addAssign(float(58.0).mul(fall).mul(vdt));
          });
        });

        // Purple singularity pull
        If(this.uPullStrength.greaterThan(0.001), () => {
          const pdx = this.uPullPosRad.x.sub(px);
          const pdy = this.uPullPosRad.y.sub(py);
          const pdz = this.uPullPosRad.z.sub(pz);
          const pdSq = pdx.mul(pdx).add(pdy.mul(pdy)).add(pdz.mul(pdz));
          const pRad = max(this.uPullPosRad.w, float(0.01));
          const pRadSq = pRad.mul(pRad);
          If(pdSq.lessThan(pRadSq).and(pdSq.greaterThan(1.0)), () => {
            const pd = sqrt(pdSq);
            const fall = float(1.0).sub(pd.div(pRad));
            const invD = float(1.0).div(pd);
            const pull = this.uPullStrength.mul(fall).mul(this.uPullDt).mul(1.4);
            vx.addAssign(pdx.mul(invD).sub(pdz.mul(invD).mul(0.45)).mul(pull));
            vy.addAssign(pdy.mul(invD).mul(pull));
            vz.addAssign(pdz.mul(invD).add(pdx.mul(invD).mul(0.45)).mul(pull));
          });
        });

        If(this.uZeroG.greaterThan(0.5), () => {
          // Permanent zero-G floating debris field — never expires
          const zeroDrag = pow(float(0.52), dt);
          vx.mulAssign(zeroDrag);
          vy.mulAssign(zeroDrag);
          vz.mulAssign(zeroDrag);

          const phase = fIdx.mul(0.73);
          const driftX = sin(this.uTime.mul(0.35).add(phase)).mul(0.85);
          const driftY = cos(this.uTime.mul(0.42).add(phase.mul(1.3))).mul(0.65);
          const driftZ = cos(this.uTime.mul(0.31).add(phase.mul(0.9))).mul(0.85);

          const rSq = px.mul(px).add(pz.mul(pz));
          If(rSq.greaterThan(330.0 * 330.0), () => {
            vx.subAssign(px.mul(0.008).mul(dt));
            vz.subAssign(pz.mul(0.008).mul(dt));
          });

          If(py.lessThan(-115.0), () => {
            vy.addAssign(float(3.0).mul(dt));
          }).ElseIf(py.greaterThan(235.0), () => {
            vy.subAssign(float(3.0).mul(dt));
          });

          px.addAssign(vx.add(driftX).mul(dt));
          py.addAssign(vy.add(driftY).mul(dt));
          pz.addAssign(vz.add(driftZ).mul(dt));

          rx.addAssign(spinX.mul(dt).mul(0.24));
          ry.addAssign(spinY.mul(dt).mul(0.24));
          rz.addAssign(spinZ.mul(dt).mul(0.24));

          posSizeStorage.element(instanceIndex).assign(vec4(px, py, pz, size));
          velLifeStorage.element(instanceIndex).assign(vec4(vx, vy, vz, life));
          rotMaxStorage.element(instanceIndex).assign(vec4(rx, ry, rz, maxLife));
        }).Else(() => {
          life.addAssign(dt);

          If(life.greaterThanEqual(maxLife).or(py.lessThan(-320.0)), () => {
            posSizeStorage.element(instanceIndex).assign(vec4(0.0, -9999.0, 0.0, 0.0));
            velLifeStorage.element(instanceIndex).assign(vec4(0.0, 0.0, 0.0, 0.0));
          }).Else(() => {
            // Subtle reverse gravity upward lift during Incursion approach
            If(this.uRevGravStrength.greaterThan(0.01).and(py.lessThan(this.uRevGravCeilY.sub(4.0))), () => {
              const rStr = this.uRevGravStrength;
              const rdt = this.uRevGravDt;
              const liftAccel = float(DEBRIS_GRAVITY_MPS2).mul(float(0.98).add(rStr.mul(0.24)));
              const maxRise = float(2.6).add(rStr.mul(4.8));
              const horizDamp = pow(float(0.55), rdt);
              vy.addAssign(liftAccel.mul(rdt));
              If(vy.greaterThan(maxRise), () => {
                vy.addAssign(maxRise.sub(vy).mul(min(float(1.0), rdt.mul(3.5))));
              });
              vx.mulAssign(horizDamp);
              vz.mulAssign(horizDamp);
            });

            // Gravity & air drag
            const airDamp = pow(float(DEBRIS_AIR_DRAG_PER_SEC), dt);
            vy.subAssign(float(DEBRIS_GRAVITY_MPS2).mul(dt));
            vx.mulAssign(airDamp);
            vz.mulAssign(airDamp);

            px.addAssign(vx.mul(dt));
            py.addAssign(vy.mul(dt));
            pz.addAssign(vz.mul(dt));

            // Campus floating island ellipse floor collision: (px/228)^2 + (pz/302)^2 < 1.0
            const ex = px.div(228.0);
            const ez = pz.div(302.0);
            const ellipseD2 = ex.mul(ex).add(ez.mul(ez));
            const halfSize = size.mul(0.5);
            If(ellipseD2.lessThan(1.0).and(py.lessThan(halfSize)).and(py.greaterThan(-4.0)), () => {
              py.assign(halfSize);
              If(abs(vy).greaterThan(2.2), () => {
                vy.assign(vy.negate().mul(DEBRIS_FLOOR_BOUNCE));
              }).Else(() => {
                vy.assign(0.0);
              });
              vx.mulAssign(DEBRIS_FLOOR_FRICTION);
              vz.mulAssign(DEBRIS_FLOOR_FRICTION);
              const hSpeedSq = vx.mul(vx).add(vz.mul(vz));
              If(abs(vy).lessThan(1.2).and(hSpeedSq.lessThan(1.0)), () => {
                vx.assign(0.0);
                vy.assign(0.0);
                vz.assign(0.0);
              });
            });

            // Tumble proportional to linear velocity so settled voxels come to rest
            const speedSq = vx.mul(vx).add(vy.mul(vy)).add(vz.mul(vz));
            const spinScale = min(float(1.0), sqrt(speedSq).mul(0.35));
            rx.addAssign(spinX.mul(dt).mul(spinScale));
            ry.addAssign(spinY.mul(dt).mul(spinScale));
            rz.addAssign(spinZ.mul(dt).mul(spinScale));

            posSizeStorage.element(instanceIndex).assign(vec4(px, py, pz, size));
            velLifeStorage.element(instanceIndex).assign(vec4(vx, vy, vz, life));
            rotMaxStorage.element(instanceIndex).assign(vec4(rx, ry, rz, maxLife));
          });
        });
      });
    })().compute(GPU_MAX_VOXELS);

    // 4. GPU-driven InstancedMesh reading directly from storage buffers via MeshStandardNodeMaterial
    const gpuBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    const gpuVoxMat = new MeshStandardNodeMaterial({
      roughness: 0.84,
      metalness: 0.05,
    });

    const vPosSize = renderPosSizeStorage.element(instanceIndex);
    const vVelLife = renderVelLifeStorage.element(instanceIndex);
    const vRotMax = renderRotMaxStorage.element(instanceIndex);
    const vColFlags = renderColFlagsStorage.element(instanceIndex);

    const lifeRatio = vVelLife.w.div(max(vRotMax.w, float(0.001)));
    const fade = select(
      this.uZeroG.greaterThan(0.5),
      float(1.0),
      clamp(float(1.0).sub(lifeRatio.sub(0.88).div(0.12)), float(0.0), float(1.0))
    );
    const isAlive = vPosSize.w.greaterThan(0.001);
    const activeScale = select(isAlive, vPosSize.w.mul(fade), float(0.0));

    const rotatedPos = rotate(positionGeometry.mul(activeScale), vRotMax.xyz);
    gpuVoxMat.positionNode = select(isAlive, rotatedPos.add(vPosSize.xyz), vec3(0.0, -9999.0, 0.0));

    const vWorldNormal = varying(rotate(normalGeometry, vRotMax.xyz), 'vDebrisNormal');
    gpuVoxMat.normalNode = transformNormalToView(vWorldNormal.normalize());

    const vDebrisColFlags = varying(vColFlags, 'vDebrisColFlags');
    gpuVoxMat.colorNode = vDebrisColFlags.xyz;
    gpuVoxMat.emissiveNode = select(
      vDebrisColFlags.w.greaterThan(0.5),
      vDebrisColFlags.xyz.mul(vDebrisColFlags.w.mul(2.2)),
      vec3(0.0, 0.0, 0.0)
    );

    const gpuMesh = new THREE.InstancedMesh(gpuBoxGeo, gpuVoxMat, GPU_MAX_VOXELS);
    gpuMesh.frustumCulled = false;
    gpuMesh.castShadow = false;
    gpuMesh.receiveShadow = true;
    gpuMesh.count = GPU_MAX_VOXELS;
    gpuMesh.visible = false;

    // Initialize instanceMatrix to identity so internal Three.js passes see valid transforms
    const matArr = gpuMesh.instanceMatrix.array as Float32Array;
    for (let i = 0; i < GPU_MAX_VOXELS; i++) {
      const o = i * 16;
      matArr[o] = 1;
      matArr[o + 5] = 1;
      matArr[o + 10] = 1;
      matArr[o + 15] = 1;
    }
    gpuMesh.instanceMatrix.needsUpdate = true;

    this.gpuVoxMesh = gpuMesh;
    this.scene.add(gpuMesh);

    // Migrate any CPU voxels that might have been spawned prior to initRenderer()
    if (this.activeVoxCount > 0) {
      for (let i = 0; i < this.activeVoxCount; i++) {
        const v = this.voxels[i];
        this.tmpColor.setRGB(v.cr / 255, v.cg / 255, v.cb / 255, THREE.SRGBColorSpace);
        this.enqueueGpuVoxel(
          v.px, v.py, v.pz,
          v.vx, v.vy, v.vz,
          v.size,
          this.tmpColor.r, this.tmpColor.g, this.tmpColor.b,
          Math.max(1, v.maxLife - v.life),
          0.0
        );
        v.active = false;
        v.settled = false;
      }
      this.activeVoxCount = 0;
      this.voxMesh.count = 0;
    }
  }

  private enqueueGpuVoxel(
    wx: number,
    wy: number,
    wz: number,
    vx: number,
    vy: number,
    vz: number,
    size: number,
    linR: number,
    linG: number,
    linB: number,
    maxLife: number,
    flags: number
  ): void {
    if (this.pendingSpawnCount >= GPU_SPAWN_BATCH) {
      this.flushGpuSpawns();
    }
    const k = this.pendingSpawnCount++;
    const o = k * 4;
    this.spawnPosSizeArr[o] = wx;
    this.spawnPosSizeArr[o + 1] = wy;
    this.spawnPosSizeArr[o + 2] = wz;
    this.spawnPosSizeArr[o + 3] = size;

    this.spawnVelLifeArr[o] = vx;
    this.spawnVelLifeArr[o + 1] = vy;
    this.spawnVelLifeArr[o + 2] = vz;
    this.spawnVelLifeArr[o + 3] = 0;

    this.spawnRotMaxArr[o] = Math.random() * 6.283185;
    this.spawnRotMaxArr[o + 1] = Math.random() * 6.283185;
    this.spawnRotMaxArr[o + 2] = Math.random() * 6.283185;
    this.spawnRotMaxArr[o + 3] = maxLife;

    this.spawnColFlagsArr[o] = linR;
    this.spawnColFlagsArr[o + 1] = linG;
    this.spawnColFlagsArr[o + 2] = linB;
    this.spawnColFlagsArr[o + 3] = flags;

    const dst = (this.gpuRingCursor + k) & GPU_MAX_VOXELS_MASK;
    if (this.gpuSlotExpiry[dst] <= this.gpuSimTime) {
      this.gpuActiveApprox++;
    }
    this.gpuSlotExpiry[dst] = this.gpuSimTime + maxLife;
  }

  private flushGpuSpawns(): void {
    if (
      !this.gpuEnabled ||
      this.pendingSpawnCount === 0 ||
      !this.renderer ||
      !this.computeSpawn ||
      !this.spawnPosSizeAttr ||
      !this.spawnVelLifeAttr ||
      !this.spawnRotMaxAttr ||
      !this.spawnColFlagsAttr
    ) {
      return;
    }

    const count = this.pendingSpawnCount;
    const floatCount = count * 4;

    this.spawnPosSizeAttr.clearUpdateRanges();
    this.spawnPosSizeAttr.addUpdateRange(0, floatCount);
    this.spawnPosSizeAttr.needsUpdate = true;

    this.spawnVelLifeAttr.clearUpdateRanges();
    this.spawnVelLifeAttr.addUpdateRange(0, floatCount);
    this.spawnVelLifeAttr.needsUpdate = true;

    this.spawnRotMaxAttr.clearUpdateRanges();
    this.spawnRotMaxAttr.addUpdateRange(0, floatCount);
    this.spawnRotMaxAttr.needsUpdate = true;

    this.spawnColFlagsAttr.clearUpdateRanges();
    this.spawnColFlagsAttr.addUpdateRange(0, floatCount);
    this.spawnColFlagsAttr.needsUpdate = true;

    this.uSpawnBase.value = this.gpuRingCursor;
    this.uSpawnCount.value = count;
    void this.renderer.compute(this.computeSpawn);

    this.gpuRingCursor = (this.gpuRingCursor + count) & GPU_MAX_VOXELS_MASK;
    this.pendingSpawnCount = 0;

    if (this.gpuVoxMesh && !this.gpuVoxMesh.visible) {
      this.gpuVoxMesh.visible = true;
    }
  }

  private swapRemoveVoxel(idx: number): void {
    const last = this.activeVoxCount - 1;
    if (idx < last) {
      const a = this.voxels[idx];
      const b = this.voxels[last];
      this.voxels[idx] = b;
      this.voxels[last] = a;
      const matArr = this.voxMesh.instanceMatrix.array as Float32Array;
      matArr.copyWithin(idx * 16, last * 16, last * 16 + 16);
      const colAttr = this.voxMesh.instanceColor;
      if (colAttr) {
        const colArr = colAttr.array as Float32Array;
        const dst = idx * 3;
        const src = last * 3;
        colArr[dst] = colArr[src];
        colArr[dst + 1] = colArr[src + 1];
        colArr[dst + 2] = colArr[src + 2];
        markBufferRange(colAttr, last * 3);
      }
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
      const matArr = this.puffMesh.instanceMatrix.array as Float32Array;
      matArr.copyWithin(idx * 16, last * 16, last * 16 + 16);
      const colAttr = this.puffMesh.instanceColor;
      if (colAttr) {
        const colArr = colAttr.array as Float32Array;
        const dst = idx * 3;
        const src = last * 3;
        colArr[dst] = colArr[src];
        colArr[dst + 1] = colArr[src + 1];
        colArr[dst + 2] = colArr[src + 2];
        markBufferRange(colAttr, last * 3);
      }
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
    if (this.gpuEnabled) {
      this.tmpColor.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
      const voxSize = size * (0.84 + Math.random() * 0.24);
      const maxLife = 26 + Math.random() * 16;
      this.enqueueGpuVoxel(
        wx, wy, wz,
        vx, vy, vz,
        voxSize,
        this.tmpColor.r, this.tmpColor.g, this.tmpColor.b,
        maxLife,
        0.0
      );
      return;
    }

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

    writeEulerScalePos(
      this.voxMesh.instanceMatrix.array as Float32Array,
      idx * 16,
      wx, wy, wz,
      v.rx, v.ry, v.rz,
      v.size
    );
    markBufferRange(this.voxMesh.instanceMatrix, this.activeVoxCount * 16);

    const colAttr = this.voxMesh.instanceColor;
    if (colAttr) {
      this.tmpColor.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
      const colArr = colAttr.array as Float32Array;
      const co = idx * 3;
      colArr[co] = this.tmpColor.r;
      colArr[co + 1] = this.tmpColor.g;
      colArr[co + 2] = this.tmpColor.b;
      markBufferRange(colAttr, this.activeVoxCount * 3);
    }
  }

  public blastVoxels(cx: number, cy: number, cz: number, radius: number, strength: number): void {
    if (this.gpuEnabled) {
      if (strength >= this.uBlastStrength.value) {
        this.uBlastPosRad.value.set(cx, cy, cz, radius);
        this.uBlastStrength.value = strength;
      }
      return;
    }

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
    if (this.gpuEnabled) {
      this.uVortexPosRad.value.set(cx, cy, cz, radius);
      this.uVortexHeight.value = height;
      this.uVortexDt.value = dt;
      return;
    }

    const rSq = radius * radius;
    for (let i = 0; i < this.activeVoxCount; i++) {
      const v = this.voxels[i];
      const relY = v.py - cy;
      if (relY < -10 || relY > height) continue;
      const dx = cx - v.px;
      const dz = cz - v.pz;
      const dSq = dx * dx + dz * dz;
      if (dSq > rSq) continue;
      const d = Math.sqrt(dSq);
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
    if (this.gpuEnabled) {
      this.uPullPosRad.value.set(cx, cy, cz, radius);
      this.uPullStrength.value = strength;
      this.uPullDt.value = dt;
      return;
    }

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
    const puffColAttr = this.puffMesh.instanceColor;
    const puffColArr = puffColAttr ? (puffColAttr.array as Float32Array) : null;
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
        p.cr = 2.6;
        p.cg = 1.15 + Math.random() * 0.95;
        p.cb = 0.22;
      } else {
        const g = 0.58 + Math.random() * 0.22;
        p.cr = g * 1.03;
        p.cg = g;
        p.cb = g * 0.96;
      }
      if (puffColArr) {
        const co = idx * 3;
        puffColArr[co] = p.cr;
        puffColArr[co + 1] = p.cg;
        puffColArr[co + 2] = p.cb;
      }
    }
    if (puffColAttr && count > 0) markBufferRange(puffColAttr, this.activePuffCount * 3);

    // Emit incandescent HDR GPU ember sparks into the 32,768-slot WebGPU compute pool
    if (this.gpuEnabled && fireRatio > 0.15) {
      const sparkCount = Math.min(48, Math.max(4, Math.round(count * fireRatio * 2.2)));
      for (let i = 0; i < sparkCount; i++) {
        const a = Math.random() * Math.PI * 2;
        const spd = 8.0 + Math.random() * 22.0;
        const hot = Math.random();
        const linR = 1.9 + hot * 0.9;
        const linG = 0.65 + hot * 1.15;
        const linB = 0.12 + hot * 0.25;
        this.enqueueGpuVoxel(
          origin.x + (Math.random() - 0.5) * radius * 0.7,
          origin.y + Math.random() * radius * 0.45,
          origin.z + (Math.random() - 0.5) * radius * 0.7,
          Math.cos(a) * spd,
          7.0 + Math.random() * 17.0,
          Math.sin(a) * spd,
          0.18 + Math.random() * 0.22,
          linR,
          linG,
          linB,
          0.55 + Math.random() * 0.95,
          1.0
        );
      }
    }
  }

  public setZeroGravityMode(enabled: boolean): void {
    this.zeroGravityMode = enabled;
    if (this.gpuEnabled) {
      this.uZeroG.value = enabled ? 1.0 : 0.0;
      return;
    }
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

    if (this.gpuEnabled) {
      this.uRevGravCeilY.value = ceilingY;
      this.uRevGravStrength.value = strength;
      this.uRevGravDt.value = dt;
      return;
    }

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
    const puffColAttr = this.puffMesh.instanceColor;
    const puffColArr = puffColAttr ? (puffColAttr.array as Float32Array) : null;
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
        p.cr = 2.8; p.cg = 1.05; p.cb = 0.16;
      } else if (pick < 0.72) {
        p.cr = 3.1; p.cg = 2.05; p.cb = 0.35;
      } else if (pick < 0.90) {
        p.cr = 0.14; p.cg = 0.08; p.cb = 0.07;
      } else {
        p.cr = 2.4; p.cg = 0.48; p.cb = 0.12;
      }
      if (puffColArr) {
        const co = idx * 3;
        puffColArr[co] = p.cr;
        puffColArr[co + 1] = p.cg;
        puffColArr[co + 2] = p.cb;
      }
    }
    if (puffColAttr && count > 0) markBufferRange(puffColAttr, this.activePuffCount * 3);

    if (this.gpuEnabled) {
      const sparkCount = Math.min(64, Math.max(6, Math.round(count * 2.5)));
      for (let i = 0; i < sparkCount; i++) {
        const a = Math.random() * Math.PI * 2;
        const spd = 10.0 + Math.random() * 28.0;
        const hot = Math.random();
        this.enqueueGpuVoxel(
          origin.x + (Math.random() - 0.5) * radius * 1.2,
          origin.y + (Math.random() - 0.3) * radius * 0.9,
          origin.z + (Math.random() - 0.5) * radius * 1.2,
          Math.cos(a) * spd,
          6.0 + Math.random() * 20.0,
          Math.sin(a) * spd,
          0.22 + Math.random() * 0.28,
          2.2 + hot * 0.9,
          0.7 + hot * 1.2,
          0.14 + hot * 0.24,
          0.6 + Math.random() * 1.15,
          1.2
        );
      }
    }
  }

  public burstPurpleEnergy(origin: THREE.Vector3, count: number, radius: number, colorMode: 'purple' | 'blue' | 'red' = 'purple'): void {
    const puffColAttr = this.puffMesh.instanceColor;
    const puffColArr = puffColAttr ? (puffColAttr.array as Float32Array) : null;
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
        p.cr = 0.42; p.cg = 1.75 + Math.random() * 0.65; p.cb = 3.0;
      } else if (colorMode === 'red') {
        p.cr = 3.0; p.cg = 0.45 + Math.random() * 0.55; p.cb = 0.72;
      } else {
        const pick = Math.random();
        if (pick < 0.28) {
          p.cr = 2.6; p.cg = 2.1; p.cb = 3.2;
        } else if (pick < 0.68) {
          p.cr = 2.35; p.cg = 0.75; p.cb = 2.95;
        } else {
          p.cr = 1.35; p.cg = 0.55; p.cb = 2.65;
        }
      }
      if (puffColArr) {
        const co = idx * 3;
        puffColArr[co] = p.cr;
        puffColArr[co + 1] = p.cg;
        puffColArr[co + 2] = p.cb;
      }
    }
    if (puffColAttr && count > 0) markBufferRange(puffColAttr, this.activePuffCount * 3);

    if (this.gpuEnabled) {
      const sparkCount = Math.min(48, Math.max(3, Math.round(count * 2.0)));
      for (let i = 0; i < sparkCount; i++) {
        const a = Math.random() * Math.PI * 2;
        const spd = 8.0 + Math.random() * 20.0;
        let linR = 2.1;
        let linG = 0.75;
        let linB = 2.8;
        if (colorMode === 'blue') {
          linR = 0.35; linG = 1.65; linB = 2.9;
        } else if (colorMode === 'red') {
          linR = 2.9; linG = 0.45; linB = 0.68;
        }
        this.enqueueGpuVoxel(
          origin.x + (Math.random() - 0.5) * radius * 1.1,
          origin.y + (Math.random() - 0.5) * radius * 1.1,
          origin.z + (Math.random() - 0.5) * radius * 1.1,
          Math.cos(a) * spd,
          (Math.random() - 0.25) * spd,
          Math.sin(a) * spd,
          0.18 + Math.random() * 0.24,
          linR,
          linG,
          linB,
          0.45 + Math.random() * 0.8,
          1.25
        );
      }
    }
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
    const voxMatArr = this.voxMesh.instanceMatrix.array as Float32Array;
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

        writeEulerScalePos(
          voxMatArr,
          sIdx * 16,
          vS.px, vS.py, vS.pz,
          vS.rx, vS.ry, vS.rz,
          vS.size
        );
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
    return this.gpuEnabled
      ? Math.min(GPU_MAX_VOXELS, this.gpuActiveApprox + this.pendingSpawnCount)
      : this.activeVoxCount;
  }

  public hasActiveEffects(): boolean {
    const hasVoxels = this.gpuEnabled
      ? this.gpuActiveApprox > 0 || this.pendingSpawnCount > 0
      : this.activeVoxCount > 0;
    return hasVoxels || this.activePuffCount > 0 || this.shockwaves.length > 0;
  }

  public spawnShockwave(origin: THREE.Vector3, maxRadius: number, colorHex = 0xffaa44): void {
    const geo = new THREE.RingGeometry(0.76, 1.0, 32);
    geo.rotateX(-Math.PI / 2);
    const hdrColor = new THREE.Color(colorHex).multiplyScalar(2.2);
    const mat = new THREE.MeshBasicMaterial({
      color: hdrColor,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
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

    if (this.gpuEnabled) {
      if (this.pendingSpawnCount > 0) {
        this.flushGpuSpawns();
      }

      const hasPendingForce =
        this.uBlastStrength.value > 0 ||
        this.uVortexHeight.value > 0 ||
        this.uPullStrength.value > 0 ||
        this.uRevGravStrength.value > 0;

      if (this.gpuActiveApprox > 0 || hasPendingForce) {
        if (this.zeroGravityMode) {
          this.zeroGTime += dt;
        } else {
          this.gpuSimTime += dt;
        }

        if (this.renderer && this.computeUpdate) {
          this.uDt.value = dt;
          this.uTime.value = this.zeroGravityMode ? this.zeroGTime : this.gpuSimTime;
          this.uZeroG.value = this.zeroGravityMode ? 1.0 : 0.0;
          void this.renderer.compute(this.computeUpdate);
        }

        if (hasPendingForce) {
          this.uBlastStrength.value = 0;
          this.uVortexHeight.value = 0;
          this.uVortexDt.value = 0;
          this.uPullStrength.value = 0;
          this.uPullDt.value = 0;
          this.uRevGravStrength.value = 0;
          this.uRevGravDt.value = 0;
        }

        if (!this.zeroGravityMode && this.gpuActiveApprox > 0) {
          this.gpuRecountTimer += dt;
          if (this.gpuRecountTimer >= 0.5) {
            this.gpuRecountTimer = 0;
            const now = this.gpuSimTime;
            const exp = this.gpuSlotExpiry;
            let alive = 0;
            for (let i = 0; i < GPU_MAX_VOXELS; i++) {
              if (exp[i] > now) alive++;
            }
            this.gpuActiveApprox = alive;
            if (alive === 0 && this.gpuVoxMesh) {
              this.gpuVoxMesh.visible = false;
            }
          }
        }
      }
    } else if (this.activeVoxCount > 0) {
      let voxDirty = false;
      const voxMatArr = this.voxMesh.instanceMatrix.array as Float32Array;
      if (this.zeroGravityMode) {
        this.zeroGTime += dt;
        const zeroDrag = Math.pow(0.52, dt);
        const tNow = this.zeroGTime;
        const tX = tNow * 0.35;
        const tY = tNow * 0.42;
        const tZ = tNow * 0.31;
        const rotScale = dt * 0.45;
        for (let i = this.activeVoxCount - 1; i >= 0; i--) {
          const v = this.voxels[i];
          voxDirty = true;
          v.settled = false;
          v.vx *= zeroDrag;
          v.vy *= zeroDrag;
          v.vz *= zeroDrag;

          const phase = i * 0.73;
          const driftX = TRIG_SIN[((tX + phase) * TRIG_SCALE) & TRIG_MASK] * 0.85;
          const driftY = TRIG_SIN[(((tY + phase * 1.3) * TRIG_SCALE) + TRIG_QUARTER) & TRIG_MASK] * 0.65;
          const driftZ = TRIG_SIN[(((tZ + phase * 0.9) * TRIG_SCALE) + TRIG_QUARTER) & TRIG_MASK] * 0.85;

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
          v.rx += v.rvx * rotScale;
          v.ry += v.rvy * rotScale;
          v.rz += v.rvz * rotScale;

          writeEulerScalePos(voxMatArr, i * 16, v.px, v.py, v.pz, v.rx, v.ry, v.rz, v.size);
        }
      } else {
        const frameTick = this.frameTick++;
        const airDamp = Math.pow(DEBRIS_AIR_DRAG_PER_SEC, dt);
        const gravDt = DEBRIS_GRAVITY_MPS2 * dt;

        for (let i = this.activeVoxCount - 1; i >= 0; i--) {
          const v = this.voxels[i];
          const life = v.life + dt;
          v.life = life;
          const maxLife = v.maxLife;
          let py = v.py;
          if (life >= maxLife || py < -320) {
            this.swapRemoveVoxel(i);
            voxDirty = true;
            continue;
          }
          const size = v.size;
          if (v.settled) {
            if (
              isSolidWorld &&
              ((i + frameTick) & 7) === 0 &&
              !isSolidWorld(v.px, py - size * 0.55, v.pz)
            ) {
              v.settled = false;
            } else {
              const fadeStart = maxLife * 0.88;
              if (life < fadeStart) {
                continue;
              }
              voxDirty = true;
              const fade = 1 - (life - fadeStart) / (maxLife * 0.12);
              const sc = Math.max(0.01, size * fade);
              writeEulerScalePos(voxMatArr, i * 16, v.px, py, v.pz, v.rx, v.ry, v.rz, sc);
              continue;
            }
          }

          voxDirty = true;
          let px = v.px;
          let pz = v.pz;
          let vx = v.vx * airDamp;
          let vy = v.vy - gravDt;
          let vz = v.vz * airDamp;
          const nextX = px + vx * dt;
          const nextY = py + vy * dt;
          const nextZ = pz + vz * dt;
          const rx = v.rx + v.rvx * dt;
          const ry = v.ry + v.rvy * dt;
          const rz = v.rz + v.rvz * dt;
          v.rx = rx;
          v.ry = ry;
          v.rz = rz;

          const footY = nextY - size * 0.35;
          if (isSolidWorld && isSolidWorld(nextX, footY, nextZ)) {
            if (isSolidWorld(px, footY, pz)) {
              vy = Math.abs(vy) > 2.2 ? -vy * DEBRIS_FLOOR_BOUNCE : 0;
              vx *= DEBRIS_FLOOR_FRICTION;
              vz *= DEBRIS_FLOOR_FRICTION;
              px = nextX;
              pz = nextZ;
              if (Math.abs(vy) < 1.2 && vx * vx + vz * vz < 1.0) {
                vx = vy = vz = 0;
                v.rvx = v.rvy = v.rvz = 0;
                v.settled = true;
              } else {
                v.rvx *= 0.4;
                v.rvy *= 0.4;
                v.rvz *= 0.4;
              }
            } else {
              vx *= -DEBRIS_WALL_BOUNCE;
              vz *= -DEBRIS_WALL_BOUNCE;
              py = nextY;
            }
          } else {
            px = nextX;
            py = nextY;
            pz = nextZ;
          }

          v.px = px;
          v.py = py;
          v.pz = pz;
          v.vx = vx;
          v.vy = vy;
          v.vz = vz;

          const fadeStart = maxLife * 0.88;
          const fade = life > fadeStart ? 1 - (life - fadeStart) / (maxLife * 0.12) : 1;
          const sc = Math.max(0.01, size * fade);
          writeEulerScalePos(voxMatArr, i * 16, px, py, pz, rx, ry, rz, sc);
        }

        this.clampTimer += dt;
        if (this.clampTimer >= MERGE_INTERVAL_SEC && this.activeVoxCount >= MERGE_CLUSTER_SIZE) {
          this.clampTimer = 0;
          if (this.mergeSettledVoxelClusters()) {
            voxDirty = true;
          }
        }
      }

      if (voxDirty && this.activeVoxCount > 0) {
        markBufferRange(this.voxMesh.instanceMatrix, this.activeVoxCount * 16);
      }
    }

    if (this.activePuffCount > 0) {
      let puffDirty = false;
      const puffDamp = Math.pow(0.25, dt);
      const puffMatArr = this.puffMesh.instanceMatrix.array as Float32Array;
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
        writeEulerScalePos(puffMatArr, i * 16, p.px, p.py, p.pz, t * 2, t * 3, 0, sc);
      }
      if (puffDirty && this.activePuffCount > 0) {
        markBufferRange(this.puffMesh.instanceMatrix, this.activePuffCount * 16);
      }
    }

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
    this.frameTick = 0;
    this.clampTimer = 0;
    this.totalClampedCount = 0;
    this.zeroGravityMode = false;
    this.zeroGTime = 0;

    if (this.gpuEnabled) {
      this.pendingSpawnCount = 0;
      this.gpuRingCursor = 0;
      this.gpuSimTime = 0;
      this.gpuActiveApprox = 0;
      this.gpuRecountTimer = 0;
      this.gpuSlotExpiry.fill(0);
      this.uZeroG.value = 0;
      this.uBlastStrength.value = 0;
      this.uVortexHeight.value = 0;
      this.uVortexDt.value = 0;
      this.uPullStrength.value = 0;
      this.uPullDt.value = 0;
      this.uRevGravStrength.value = 0;
      this.uRevGravDt.value = 0;
      if (this.gpuVoxMesh) {
        this.gpuVoxMesh.visible = false;
      }
      if (this.renderer && this.computeReset) {
        void this.renderer.compute(this.computeReset);
      }
    }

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
