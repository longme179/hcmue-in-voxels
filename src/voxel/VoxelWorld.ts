import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { LoadProgress } from '../types';
import { extractDisconnectedVoxelIslands, markChunkAndSeamNeighbors, splitDynamicVoxelGrid } from './VoxelConnectivity';
import { VoxelDebrisPool } from './VoxelDebrisPool';
import { buildGreedyVoxelGeometry } from './VoxelGreedyMesher';
import type { DetachedVoxelIsland, VoxelManifest, VoxelShapeSpec } from './VoxelTypes';

const RENDER_CHUNK_SIZE = 32;
const COARSE_COLLIDER_STEP = 4;
const SPATIAL_CELL_SIZE = 16;
const COLLIDER_EVICT_SEC = 10.0;
const CONNECTIVITY_COALESCE_SEC = 0.14;
const FRAME_WORK_BUDGET_MS = 7.0;

const COARSE_OCC = new Uint8Array(512);
const COARSE_VIS = new Uint8Array(512);

export interface StaticVoxelObject {
  spec: VoxelShapeSpec;
  sx: number;
  sy: number;
  sz: number;
  cX: number;
  cY: number;
  cZ: number;
  origin: THREE.Vector3;
  voxelSize: number;
  originalData: Uint8Array;
  data: Uint8Array;
  group: THREE.Group;
  intactMesh: THREE.Mesh | null;
  splitIntoChunks: boolean;
  chunkMeshes: (THREE.Mesh | null)[];
  chunkColliders: RAPIER.Collider[][];
  chunkColliderBuilt: Uint8Array;
  chunkColliderLastUsed: Float32Array;
  dirtyChunks: Set<number>;
  modified: boolean;
  needsConnectivity: boolean;
  connectivityCooldown: number;
  lastTriggerPos: THREE.Vector3;
  lastTriggerSpeed: number;
  worldBBoxMin: THREE.Vector3;
  worldBBoxMax: THREE.Vector3;
  lastQueryStamp: number;
}

export interface DynamicVoxelBody {
  id: number;
  sx: number;
  sy: number;
  sz: number;
  voxelSize: number;
  data: Uint8Array;
  solidCount: number;
  mesh: THREE.Mesh;
  body: RAPIER.RigidBody;
  halfExtents: THREE.Vector3;
  mass: number;
  age: number;
  lastSpeed: number;
  removed: boolean;
}

export interface VoxelProjectile {
  id: number;
  body: RAPIER.RigidBody;
  mesh: THREE.Object3D;
  radius: number;
  power: number;
  age: number;
  maxAge: number;
  isMeteor: boolean;
  isBreacher: boolean;
  hasImpacted: boolean;
  onImpact?: (pos: THREE.Vector3) => void;
}

export interface VoxelRaycastHit {
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
  staticObj?: StaticVoxelObject;
}

interface ActiveColliderSlot {
  obj: StaticVoxelObject;
  cIdx: number;
}

interface ProjectileStepSnapshot {
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  spd: number;
}

function hash3(x: number, y: number, z: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 2147483647);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function decodeRLE(buf: Uint8Array, byteOffset: number, byteLength: number, outLen: number): Uint8Array {
  const out = new Uint8Array(outLen);
  const view = new DataView(buf.buffer, buf.byteOffset + byteOffset, byteLength);
  let pos = 0;
  let off = 0;
  while (off + 3 <= byteLength && pos < outLen) {
    const run = view.getUint16(off, true);
    const val = view.getUint8(off + 2);
    off += 3;
    if (val !== 0) {
      out.fill(val, pos, Math.min(outLen, pos + run));
    }
    pos += run;
  }
  return out;
}

function rayAABBWithNormal(
  ox: number, oy: number, oz: number,
  invDx: number, invDy: number, invDz: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  maxDist: number
): [number, number, number, number, number] | null {
  const tx1 = (minX - ox) * invDx;
  const tx2 = (maxX - ox) * invDx;
  let tmin = tx1 < tx2 ? tx1 : tx2;
  let tmax = tx1 < tx2 ? tx2 : tx1;
  let nx = tx1 < tx2 ? -1 : 1;
  let ny = 0;
  let nz = 0;

  const ty1 = (minY - oy) * invDy;
  const ty2 = (maxY - oy) * invDy;
  const tyMin = ty1 < ty2 ? ty1 : ty2;
  const tyMax = ty1 < ty2 ? ty2 : ty1;
  if (tyMin > tmin) {
    tmin = tyMin;
    nx = 0;
    ny = ty1 < ty2 ? -1 : 1;
    nz = 0;
  }
  if (tyMax < tmax) tmax = tyMax;

  const tz1 = (minZ - oz) * invDz;
  const tz2 = (maxZ - oz) * invDz;
  const tzMin = tz1 < tz2 ? tz1 : tz2;
  const tzMax = tz1 < tz2 ? tz2 : tz1;
  if (tzMin > tmin) {
    tmin = tzMin;
    nx = 0;
    ny = 0;
    nz = tz1 < tz2 ? -1 : 1;
  }
  if (tzMax < tmax) tmax = tzMax;

  if (tmax < 0 || tmin > tmax || tmin > maxDist) return null;
  return [tmin < 0 ? 0 : tmin, tmax < maxDist ? tmax : maxDist, nx, ny, nz];
}

export class VoxelWorld {
  public readonly islandRoot = new THREE.Group();
  public readonly staticVoxelsRoot = new THREE.Group();
  public readonly dynamicBodiesRoot = new THREE.Group();
  public readonly debris: VoxelDebrisPool;

  public manifest!: VoxelManifest;
  public world!: RAPIER.World;
  public islandBody!: RAPIER.RigidBody;

  public staticObjects: StaticVoxelObject[] = [];
  public dynamicBodies = new Map<number, DynamicVoxelBody>();
  private dynOrder: number[] = [];
  private nextDynId = 1;
  private readonly maxDynamicBodies = 140;

  public projectiles: VoxelProjectile[] = [];
  private nextProjId = 1;

  private sharedVoxelMat: THREE.MeshStandardMaterial;

  private gridMinX = -320;
  private gridMinZ = -360;
  private gridW = 1;
  private gridH = 1;
  private spatialCells: StaticVoxelObject[][] = [];
  private queryStamp = 0;

  private pendingRemeshObjs = new Set<StaticVoxelObject>();
  private pendingConnectivityObjs = new Set<StaticVoxelObject>();
  private activeColliderSlots: ActiveColliderSlot[] = [];
  private simTime = 0;
  private evictTimer = 0;

  private scene: THREE.Scene;
  private tmpVec = new THREE.Vector3();
  private tmpVec2 = new THREE.Vector3();
  private tmpRaycaster = new THREE.Raycaster();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.islandRoot.name = 'VoxelIslandRoot';
    this.staticVoxelsRoot.name = 'StaticVoxels';
    this.dynamicBodiesRoot.name = 'DynamicVoxelBodies';

    this.islandRoot.add(this.staticVoxelsRoot);
    scene.add(this.islandRoot);
    scene.add(this.dynamicBodiesRoot);

    this.debris = new VoxelDebrisPool(scene, this.islandRoot);
    this.sharedVoxelMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.85,
      metalness: 0.04,
    });
  }

  public async loadAndInit(
    onProgress: (p: LoadProgress) => void,
    loadHDR: (url: string) => Promise<void>
  ): Promise<void> {
    onProgress({ fraction: 0.08, status: 'Loading voxel world...', detail: '' });

    const [manifestResp, binResp] = await Promise.all([
      fetch('./assets/voxel_manifest.json'),
      fetch('./assets/hcmue_voxels.bin'),
      RAPIER.init(),
      loadHDR('./assets/saigon_sky.hdr'),
    ]);

    if (!manifestResp.ok || !binResp.ok) {
      throw new Error('Failed to load voxel_manifest.json or hcmue_voxels.bin');
    }

    this.manifest = (await manifestResp.json()) as VoxelManifest;
    const binBytes = new Uint8Array(await binResp.arrayBuffer());

    this.buildPhysicsWorld();

    onProgress({ fraction: 0.35, status: 'Meshing voxels...', detail: '' });

    const shapes = this.manifest.shapes;
    for (let i = 0; i < shapes.length; i++) {
      const sp = shapes[i];
      const [sx, sy, sz] = sp.dims;
      const decoded = decodeRLE(binBytes, sp.byteOffset, sp.byteLength, sx * sy * sz);
      const originalData = decoded.slice();

      const cX = Math.ceil(sx / RENDER_CHUNK_SIZE);
      const cY = Math.ceil(sy / RENDER_CHUNK_SIZE);
      const cZ = Math.ceil(sz / RENDER_CHUNK_SIZE);
      const totalChunks = cX * cY * cZ;

      const grp = new THREE.Group();
      grp.name = sp.id;
      grp.position.set(sp.origin[0], sp.origin[1], sp.origin[2]);
      this.staticVoxelsRoot.add(grp);

      const obj: StaticVoxelObject = {
        spec: sp,
        sx,
        sy,
        sz,
        cX,
        cY,
        cZ,
        origin: new THREE.Vector3(sp.origin[0], sp.origin[1], sp.origin[2]),
        voxelSize: sp.voxelSize,
        originalData,
        data: decoded,
        group: grp,
        intactMesh: null,
        splitIntoChunks: false,
        chunkMeshes: new Array<THREE.Mesh | null>(totalChunks).fill(null),
        chunkColliders: Array.from({ length: totalChunks }, () => []),
        chunkColliderBuilt: new Uint8Array(totalChunks),
        chunkColliderLastUsed: new Float32Array(totalChunks),
        dirtyChunks: new Set<number>(),
        modified: false,
        needsConnectivity: false,
        connectivityCooldown: 0,
        lastTriggerPos: new THREE.Vector3(),
        lastTriggerSpeed: 12,
        worldBBoxMin: new THREE.Vector3(sp.origin[0], sp.origin[1], sp.origin[2]),
        worldBBoxMax: new THREE.Vector3(
          sp.origin[0] + sx * sp.voxelSize,
          sp.origin[1] + sy * sp.voxelSize,
          sp.origin[2] + sz * sp.voxelSize
        ),
        lastQueryStamp: 0,
      };

      this.buildIntactMesh(obj);
      this.staticObjects.push(obj);

      if (i % 16 === 0) {
        onProgress({ fraction: 0.35 + 0.62 * (i / shapes.length), status: 'Building voxel island...', detail: '' });
      }
    }

    this.buildSpatialIndex();
    onProgress({ fraction: 1.0, status: 'Ready', detail: '' });
  }

  private buildPhysicsWorld(): void {
    this.world = new RAPIER.World({ x: 0, y: -23.5, z: 0 });
    this.islandBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 0, 0));
  }

  private buildSpatialIndex(): void {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const obj of this.staticObjects) {
      if (obj.worldBBoxMin.x < minX) minX = obj.worldBBoxMin.x;
      if (obj.worldBBoxMax.x > maxX) maxX = obj.worldBBoxMax.x;
      if (obj.worldBBoxMin.z < minZ) minZ = obj.worldBBoxMin.z;
      if (obj.worldBBoxMax.z > maxZ) maxZ = obj.worldBBoxMax.z;
    }

    this.gridMinX = Math.floor(minX / SPATIAL_CELL_SIZE) * SPATIAL_CELL_SIZE - SPATIAL_CELL_SIZE;
    this.gridMinZ = Math.floor(minZ / SPATIAL_CELL_SIZE) * SPATIAL_CELL_SIZE - SPATIAL_CELL_SIZE;
    this.gridW = Math.max(1, Math.ceil((maxX - this.gridMinX) / SPATIAL_CELL_SIZE) + 2);
    this.gridH = Math.max(1, Math.ceil((maxZ - this.gridMinZ) / SPATIAL_CELL_SIZE) + 2);
    this.spatialCells = Array.from({ length: this.gridW * this.gridH }, () => []);

    for (const obj of this.staticObjects) {
      const gx0 = Math.max(0, Math.floor((obj.worldBBoxMin.x - this.gridMinX) / SPATIAL_CELL_SIZE));
      const gx1 = Math.min(this.gridW - 1, Math.floor((obj.worldBBoxMax.x - this.gridMinX) / SPATIAL_CELL_SIZE));
      const gz0 = Math.max(0, Math.floor((obj.worldBBoxMin.z - this.gridMinZ) / SPATIAL_CELL_SIZE));
      const gz1 = Math.min(this.gridH - 1, Math.floor((obj.worldBBoxMax.z - this.gridMinZ) / SPATIAL_CELL_SIZE));
      for (let gz = gz0; gz <= gz1; gz++) {
        const row = gz * this.gridW;
        for (let gx = gx0; gx <= gx1; gx++) {
          this.spatialCells[row + gx].push(obj);
        }
      }
    }
  }

  private forEachStaticInXZ(minX: number, maxX: number, minZ: number, maxZ: number, fn: (obj: StaticVoxelObject) => void): void {
    const gx0 = Math.max(0, Math.floor((minX - this.gridMinX) / SPATIAL_CELL_SIZE));
    const gx1 = Math.min(this.gridW - 1, Math.floor((maxX - this.gridMinX) / SPATIAL_CELL_SIZE));
    const gz0 = Math.max(0, Math.floor((minZ - this.gridMinZ) / SPATIAL_CELL_SIZE));
    const gz1 = Math.min(this.gridH - 1, Math.floor((maxZ - this.gridMinZ) / SPATIAL_CELL_SIZE));
    if (gx0 > gx1 || gz0 > gz1) return;

    const stamp = ++this.queryStamp;
    for (let gz = gz0; gz <= gz1; gz++) {
      const row = gz * this.gridW;
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = this.spatialCells[row + gx];
        for (let i = 0; i < cell.length; i++) {
          const obj = cell[i];
          if (obj.lastQueryStamp === stamp) continue;
          obj.lastQueryStamp = stamp;
          fn(obj);
        }
      }
    }
  }

  private buildIntactMesh(obj: StaticVoxelObject): void {
    if (obj.intactMesh) {
      obj.group.remove(obj.intactMesh);
      obj.intactMesh.geometry.dispose();
      obj.intactMesh = null;
    }
    const geo = buildGreedyVoxelGeometry(
      obj.data,
      obj.sx,
      obj.sy,
      obj.sz,
      this.manifest.palette,
      obj.voxelSize,
      0, 0, 0,
      obj.sx, obj.sy, obj.sz
    );
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.sharedVoxelMat);
    mesh.castShadow = !obj.spec.isTerrain || obj.voxelSize < 1.5;
    mesh.receiveShadow = true;
    mesh.userData.staticVoxelObj = obj;
    obj.group.add(mesh);
    obj.intactMesh = mesh;
  }

  private removeSubChunkColliders(obj: StaticVoxelObject, cIdx: number): void {
    const oldCols = obj.chunkColliders[cIdx];
    for (let i = 0; i < oldCols.length; i++) {
      this.world.removeCollider(oldCols[i], false);
    }
    oldCols.length = 0;
    obj.chunkColliderBuilt[cIdx] = 0;
  }

  private rebuildSubChunkColliders(obj: StaticVoxelObject, cx: number, cy: number, cz: number, cIdx: number): void {
    const wasTracked = obj.chunkColliderBuilt[cIdx] !== 0;
    const oldCols = obj.chunkColliders[cIdx];
    for (let i = 0; i < oldCols.length; i++) {
      this.world.removeCollider(oldCols[i], false);
    }
    oldCols.length = 0;
    obj.chunkColliderBuilt[cIdx] = 1;
    obj.chunkColliderLastUsed[cIdx] = this.simTime;
    if (!wasTracked) {
      this.activeColliderSlots.push({ obj, cIdx });
    }

    const x0 = cx * RENDER_CHUNK_SIZE;
    const y0 = cy * RENDER_CHUNK_SIZE;
    const z0 = cz * RENDER_CHUNK_SIZE;
    const x1 = Math.min(obj.sx, x0 + RENDER_CHUNK_SIZE);
    const y1 = Math.min(obj.sy, y0 + RENDER_CHUNK_SIZE);
    const z1 = Math.min(obj.sz, z0 + RENDER_CHUNK_SIZE);

    const effStep = COARSE_COLLIDER_STEP;
    const nx = Math.ceil((x1 - x0) / effStep);
    const ny = Math.ceil((y1 - y0) / effStep);
    const nz = Math.ceil((z1 - z0) / effStep);
    const total = nx * ny * nz;
    if (total === 0) return;

    COARSE_OCC.fill(0, 0, total);
    COARSE_VIS.fill(0, 0, total);

    const strideY = obj.sz;
    const strideX = obj.sy * obj.sz;
    let hasAny = false;

    for (let bx = 0; bx < nx; bx++) {
      const vx0 = x0 + bx * effStep;
      const vx1 = Math.min(x1, vx0 + effStep);
      for (let by = 0; by < ny; by++) {
        const vy0 = y0 + by * effStep;
        const vy1 = Math.min(y1, vy0 + effStep);
        for (let bz = 0; bz < nz; bz++) {
          const vz0 = z0 + bz * effStep;
          const vz1 = Math.min(z1, vz0 + effStep);
          let occ = 0;
          scan: for (let x = vx0; x < vx1; x++) {
            const xOff = x * strideX;
            for (let y = vy0; y < vy1; y++) {
              const xyOff = xOff + y * strideY;
              for (let z = vz0; z < vz1; z++) {
                if (obj.data[xyOff + z] !== 0) {
                  occ = 1;
                  break scan;
                }
              }
            }
          }
          if (occ) {
            COARSE_OCC[(bx * ny + by) * nz + bz] = 1;
            hasAny = true;
          }
        }
      }
    }

    if (!hasAny) return;

    const vs = obj.voxelSize;
    const ox = obj.origin.x;
    const oy = obj.origin.y;
    const oz = obj.origin.z;

    for (let bx = 0; bx < nx; bx++) {
      for (let by = 0; by < ny; by++) {
        for (let bz = 0; bz < nz; bz++) {
          const idx = (bx * ny + by) * nz + bz;
          if (!COARSE_OCC[idx] || COARSE_VIS[idx]) continue;

          let dz = 1;
          while (bz + dz < nz && COARSE_OCC[idx + dz] && !COARSE_VIS[idx + dz]) dz++;

          let dx = 1;
          expandX: while (bx + dx < nx) {
            for (let kz = 0; kz < dz; kz++) {
              const ci = ((bx + dx) * ny + by) * nz + (bz + kz);
              if (!COARSE_OCC[ci] || COARSE_VIS[ci]) break expandX;
            }
            dx++;
          }

          let dy = 1;
          expandY: while (by + dy < ny) {
            for (let kx = 0; kx < dx; kx++) {
              for (let kz = 0; kz < dz; kz++) {
                const ci = ((bx + kx) * ny + (by + dy)) * nz + (bz + kz);
                if (!COARSE_OCC[ci] || COARSE_VIS[ci]) break expandY;
              }
            }
            dy++;
          }

          for (let kx = 0; kx < dx; kx++) {
            for (let ky = 0; ky < dy; ky++) {
              for (let kz = 0; kz < dz; kz++) {
                COARSE_VIS[((bx + kx) * ny + (by + ky)) * nz + (bz + kz)] = 1;
              }
            }
          }

          const minX = x0 + bx * effStep;
          const maxX = Math.min(x1, minX + dx * effStep);
          const minY = y0 + by * effStep;
          const maxY = Math.min(y1, minY + dy * effStep);
          const minZ = z0 + bz * effStep;
          const maxZ = Math.min(z1, minZ + dz * effStep);

          const hx = Math.max(0.2, (maxX - minX) * vs * 0.5);
          const hy = Math.max(0.2, (maxY - minY) * vs * 0.5);
          const hz = Math.max(0.2, (maxZ - minZ) * vs * 0.5);
          const tx = ox + (minX + maxX) * 0.5 * vs;
          const ty = oy + (minY + maxY) * 0.5 * vs;
          const tz = oz + (minZ + maxZ) * 0.5 * vs;

          const col = this.world.createCollider(
            RAPIER.ColliderDesc.cuboid(hx, hy, hz)
              .setTranslation(tx, ty, tz)
              .setFriction(0.84)
              .setRestitution(0.08),
            this.islandBody
          );
          oldCols.push(col);
        }
      }
    }
  }

  private ensureCollidersInAABB(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): void {
    this.forEachStaticInXZ(minX, maxX, minZ, maxZ, (obj) => {
      if (
        maxX < obj.worldBBoxMin.x || minX > obj.worldBBoxMax.x ||
        maxY < obj.worldBBoxMin.y || minY > obj.worldBBoxMax.y ||
        maxZ < obj.worldBBoxMin.z || minZ > obj.worldBBoxMax.z
      ) {
        return;
      }
      const invChunk = 1 / (obj.voxelSize * RENDER_CHUNK_SIZE);
      const cx0 = Math.max(0, Math.floor((minX - obj.origin.x) * invChunk));
      const cx1 = Math.min(obj.cX - 1, Math.floor((maxX - obj.origin.x) * invChunk));
      const cy0 = Math.max(0, Math.floor((minY - obj.origin.y) * invChunk));
      const cy1 = Math.min(obj.cY - 1, Math.floor((maxY - obj.origin.y) * invChunk));
      const cz0 = Math.max(0, Math.floor((minZ - obj.origin.z) * invChunk));
      const cz1 = Math.min(obj.cZ - 1, Math.floor((maxZ - obj.origin.z) * invChunk));

      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          for (let cz = cz0; cz <= cz1; cz++) {
            const cIdx = (cx * obj.cY + cy) * obj.cZ + cz;
            if (obj.chunkColliderBuilt[cIdx] === 1) {
              obj.chunkColliderLastUsed[cIdx] = this.simTime;
            } else {
              this.rebuildSubChunkColliders(obj, cx, cy, cz, cIdx);
            }
          }
        }
      }
    });
  }

  private evictStaleColliders(): void {
    const cutoff = this.simTime - COLLIDER_EVICT_SEC;
    for (let i = this.activeColliderSlots.length - 1; i >= 0; i--) {
      const slot = this.activeColliderSlots[i];
      if (slot.obj.chunkColliderBuilt[slot.cIdx] === 0) {
        this.activeColliderSlots.splice(i, 1);
        continue;
      }
      if (slot.obj.chunkColliderLastUsed[slot.cIdx] < cutoff) {
        this.removeSubChunkColliders(slot.obj, slot.cIdx);
        this.activeColliderSlots.splice(i, 1);
      }
    }
  }

  private rebuildSubChunkMesh(obj: StaticVoxelObject, cx: number, cy: number, cz: number): void {
    const cIdx = (cx * obj.cY + cy) * obj.cZ + cz;
    const oldMesh = obj.chunkMeshes[cIdx];
    if (oldMesh) {
      obj.group.remove(oldMesh);
      oldMesh.geometry.dispose();
      obj.chunkMeshes[cIdx] = null;
    }

    const x0 = cx * RENDER_CHUNK_SIZE;
    const y0 = cy * RENDER_CHUNK_SIZE;
    const z0 = cz * RENDER_CHUNK_SIZE;
    const geo = buildGreedyVoxelGeometry(
      obj.data,
      obj.sx,
      obj.sy,
      obj.sz,
      this.manifest.palette,
      obj.voxelSize,
      x0,
      y0,
      z0,
      x0 + RENDER_CHUNK_SIZE,
      y0 + RENDER_CHUNK_SIZE,
      z0 + RENDER_CHUNK_SIZE
    );

    if (obj.chunkColliderBuilt[cIdx] !== 0) {
      this.rebuildSubChunkColliders(obj, cx, cy, cz, cIdx);
    }

    if (!geo) return;

    const mesh = new THREE.Mesh(geo, this.sharedVoxelMat);
    mesh.castShadow = !obj.spec.isTerrain || obj.voxelSize < 1.5;
    mesh.receiveShadow = true;
    mesh.userData.staticVoxelObj = obj;
    obj.group.add(mesh);
    obj.chunkMeshes[cIdx] = mesh;
  }

  private splitIntactObjectIntoChunks(obj: StaticVoxelObject): void {
    obj.splitIntoChunks = true;
    if (obj.intactMesh) {
      obj.group.remove(obj.intactMesh);
      obj.intactMesh.geometry.dispose();
      obj.intactMesh = null;
    }
    for (let cx = 0; cx < obj.cX; cx++) {
      for (let cy = 0; cy < obj.cY; cy++) {
        for (let cz = 0; cz < obj.cZ; cz++) {
          this.rebuildSubChunkMesh(obj, cx, cy, cz);
        }
      }
    }
    obj.dirtyChunks.clear();
  }

  private markDirtyVoxel(obj: StaticVoxelObject, x: number, y: number, z: number): void {
    const prevSize = obj.dirtyChunks.size;
    markChunkAndSeamNeighbors(obj.dirtyChunks, x, y, z, RENDER_CHUNK_SIZE, obj.cX, obj.cY, obj.cZ);
    if (obj.dirtyChunks.size !== prevSize) {
      for (const cIdx of obj.dirtyChunks) {
        if (obj.chunkColliderBuilt[cIdx] === 1) {
          obj.chunkColliderBuilt[cIdx] = 2;
        }
      }
    }
  }

  private enforceDynamicBudget(): void {
    while (this.dynOrder.length >= this.maxDynamicBodies) {
      const oldest = this.dynOrder.shift();
      if (oldest === undefined) break;
      const d = this.dynamicBodies.get(oldest);
      if (!d || d.removed) continue;
      this.removeDynamicBody(d);
    }
  }

  private removeDynamicBody(d: DynamicVoxelBody): void {
    if (d.removed) return;
    d.removed = true;
    this.dynamicBodiesRoot.remove(d.mesh);
    d.mesh.geometry.dispose();
    this.world.removeRigidBody(d.body);
    this.dynamicBodies.delete(d.id);
  }

  private spawnDynamicVoxelIsland(
    island: DetachedVoxelIsland,
    worldOrigin: THREE.Vector3,
    worldQuat: THREE.Quaternion,
    voxelSize: number,
    initialVel?: THREE.Vector3,
    impulse?: THREE.Vector3
  ): DynamicVoxelBody | null {
    this.enforceDynamicBudget();
    const [sx, sy, sz] = island.dims;
    const halfX = sx * voxelSize * 0.5;
    const halfY = sy * voxelSize * 0.5;
    const halfZ = sz * voxelSize * 0.5;

    const geo = buildGreedyVoxelGeometry(
      island.data,
      sx,
      sy,
      sz,
      this.manifest.palette,
      voxelSize,
      0, 0, 0, sx, sy, sz,
      -halfX, -halfY, -halfZ
    );
    if (!geo) return null;

    const localCenter = new THREE.Vector3(halfX, halfY, halfZ).applyQuaternion(worldQuat);
    const worldCenter = worldOrigin.clone().add(localCenter);

    const mesh = new THREE.Mesh(geo, this.sharedVoxelMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.position.copy(worldCenter);
    mesh.quaternion.copy(worldQuat);

    const id = this.nextDynId++;
    mesh.userData.dynamicVoxelId = id;
    this.dynamicBodiesRoot.add(mesh);

    const mass = Math.max(8, Math.min(4200, island.solidCount * voxelSize * voxelSize * voxelSize * 1.45));
    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(worldCenter.x, worldCenter.y, worldCenter.z)
      .setRotation({ x: worldQuat.x, y: worldQuat.y, z: worldQuat.z, w: worldQuat.w })
      .setLinearDamping(0.14)
      .setAngularDamping(0.28);
    if (initialVel) {
      desc.setLinvel(initialVel.x, initialVel.y, initialVel.z);
    }
    const body = this.world.createRigidBody(desc);

    const strideY = sz;
    const strideX = sy * sz;
    let colliderCount = 0;
    const splitsX = sx >= 6 ? 2 : 1;
    const splitsY = sy >= 6 ? 2 : 1;
    const splitsZ = sz >= 6 ? 2 : 1;
    const stepX = Math.ceil(sx / splitsX);
    const stepY = Math.ceil(sy / splitsY);
    const stepZ = Math.ceil(sz / splitsZ);

    for (let ox = 0; ox < splitsX; ox++) {
      for (let oy = 0; oy < splitsY; oy++) {
        for (let oz = 0; oz < splitsZ; oz++) {
          let bMinX = sx, bMinY = sy, bMinZ = sz;
          let bMaxX = -1, bMaxY = -1, bMaxZ = -1;
          const xEnd = Math.min(sx, (ox + 1) * stepX);
          const yEnd = Math.min(sy, (oy + 1) * stepY);
          const zEnd = Math.min(sz, (oz + 1) * stepZ);
          for (let x = ox * stepX; x < xEnd; x++) {
            for (let y = oy * stepY; y < yEnd; y++) {
              const row = x * strideX + y * strideY;
              for (let z = oz * stepZ; z < zEnd; z++) {
                if (island.data[row + z] !== 0) {
                  if (x < bMinX) bMinX = x;
                  if (x > bMaxX) bMaxX = x;
                  if (y < bMinY) bMinY = y;
                  if (y > bMaxY) bMaxY = y;
                  if (z < bMinZ) bMinZ = z;
                  if (z > bMaxZ) bMaxZ = z;
                }
              }
            }
          }
          if (bMaxX < bMinX) continue;
          const chx = Math.max(0.2, (bMaxX - bMinX + 1) * voxelSize * 0.48);
          const chy = Math.max(0.2, (bMaxY - bMinY + 1) * voxelSize * 0.48);
          const chz = Math.max(0.2, (bMaxZ - bMinZ + 1) * voxelSize * 0.48);
          const ccx = (bMinX + bMaxX + 1) * 0.5 * voxelSize - halfX;
          const ccy = (bMinY + bMaxY + 1) * 0.5 * voxelSize - halfY;
          const ccz = (bMinZ + bMaxZ + 1) * 0.5 * voxelSize - halfZ;
          this.world.createCollider(
            RAPIER.ColliderDesc.cuboid(chx, chy, chz)
              .setTranslation(ccx, ccy, ccz)
              .setFriction(0.84)
              .setRestitution(0.06)
              .setDensity(Math.max(0.35, mass / Math.max(0.5, 8 * halfX * halfY * halfZ))),
            body
          );
          colliderCount++;
        }
      }
    }

    if (colliderCount === 0) {
      this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(Math.max(0.25, halfX), Math.max(0.25, halfY), Math.max(0.25, halfZ))
          .setFriction(0.88)
          .setRestitution(0.04),
        body
      );
    }

    if (impulse) {
      body.applyImpulse({ x: impulse.x, y: impulse.y, z: impulse.z }, true);
      body.applyTorqueImpulse(
        {
          x: (Math.random() - 0.5) * impulse.length() * 0.24,
          y: (Math.random() - 0.5) * impulse.length() * 0.16,
          z: (Math.random() - 0.5) * impulse.length() * 0.24,
        },
        true
      );
    }

    const dyn: DynamicVoxelBody = {
      id,
      sx,
      sy,
      sz,
      voxelSize,
      data: island.data,
      solidCount: island.solidCount,
      mesh,
      body,
      halfExtents: new THREE.Vector3(halfX, halfY, halfZ),
      mass,
      age: 0,
      lastSpeed: initialVel ? initialVel.length() : 0,
      removed: false,
    };
    this.dynamicBodies.set(id, dyn);
    this.dynOrder.push(id);
    return dyn;
  }

  public carveSphere(
    worldCenter: THREE.Vector3,
    radius: number,
    blastSpeed = 24,
    options: { fireVfx?: boolean; scorch?: boolean; shockColor?: number; maxDebrisSpawn?: number; immediate?: boolean } = {}
  ): number {
    const fireVfx = options.fireVfx ?? true;
    const maxDebris = options.maxDebrisSpawn ?? 140;

    if (fireVfx) {
      this.debris.burstSmokeFire(worldCenter, Math.min(26, Math.max(8, Math.floor(radius * 1.4))), radius * 0.45, 0.55);
      this.debris.spawnShockwave(worldCenter, radius * 1.35, options.shockColor ?? 0xffaa44);
    }
    if (options.scorch) {
      this.debris.spawnScorchMark(worldCenter, radius * 0.65);
    }
    this.debris.blastVoxels(worldCenter.x, worldCenter.y, worldCenter.z, radius * 1.8, blastSpeed * 45);

    const rPad = radius * 1.15;
    let totalCarved = 0;
    let debrisSpawned = 0;

    this.forEachStaticInXZ(worldCenter.x - rPad, worldCenter.x + rPad, worldCenter.z - rPad, worldCenter.z + rPad, (obj) => {
      const dxB = Math.max(0, obj.worldBBoxMin.x - worldCenter.x, worldCenter.x - obj.worldBBoxMax.x);
      const dyB = Math.max(0, obj.worldBBoxMin.y - worldCenter.y, worldCenter.y - obj.worldBBoxMax.y);
      const dzB = Math.max(0, obj.worldBBoxMin.z - worldCenter.z, worldCenter.z - obj.worldBBoxMax.z);
      if (dxB * dxB + dyB * dyB + dzB * dzB > radius * radius * 1.25) return;

      const vs = obj.voxelSize;
      const invVs = 1 / vs;
      const bx = (worldCenter.x - obj.origin.x) * invVs;
      const by = (worldCenter.y - obj.origin.y) * invVs;
      const bz = (worldCenter.z - obj.origin.z) * invVs;
      const rVox = rPad * invVs;

      const ix0 = Math.max(0, Math.floor(bx - rVox));
      const ix1 = Math.min(obj.sx - 1, Math.ceil(bx + rVox));
      const iy0 = Math.max(0, Math.floor(by - rVox));
      const iy1 = Math.min(obj.sy - 1, Math.ceil(by + rVox));
      const iz0 = Math.max(0, Math.floor(bz - rVox));
      const iz1 = Math.min(obj.sz - 1, Math.ceil(bz + rVox));

      const strideY = obj.sz;
      const strideX = obj.sy * obj.sz;
      let carvedHere = 0;
      const baseRVox = radius * invVs;

      for (let x = ix0; x <= ix1; x++) {
        const dx = x + 0.5 - bx;
        const xOff = x * strideX;
        for (let y = iy0; y <= iy1; y++) {
          const dy = y + 0.5 - by;
          const xyOff = xOff + y * strideY;
          for (let z = iz0; z <= iz1; z++) {
            const idx = xyOff + z;
            const pid = obj.data[idx];
            if (pid === 0) continue;
            const dz = z + 0.5 - bz;
            const dist = Math.hypot(dx, dy, dz);
            const jag = 0.8 + 0.36 * hash3(x, y, z);
            if (dist > baseRVox * jag) continue;

            obj.data[idx] = 0;
            this.markDirtyVoxel(obj, x, y, z);
            carvedHere++;
            totalCarved++;

            if (debrisSpawned < maxDebris && (carvedHere <= 40 || Math.random() < 0.22)) {
              const pal = this.manifest.palette[pid] ?? [180, 175, 168, 0];
              const lx = obj.origin.x + (x + 0.5) * vs;
              const ly = obj.origin.y + (y + 0.5) * vs;
              const lz = obj.origin.z + (z + 0.5) * vs;

              const invD = dist > 0.1 ? 1 / dist : 0;
              const spd = Math.min(18, blastSpeed * (0.26 + Math.random() * 0.34));
              this.debris.spawnVoxel(
                lx,
                ly,
                lz,
                (dx * invD + (Math.random() - 0.5) * 0.35) * spd,
                Math.min(12, Math.max(1.5, (dy * invD + 0.22) * spd)),
                (dz * invD + (Math.random() - 0.5) * 0.35) * spd,
                Math.min(0.95, vs),
                pal[0],
                pal[1],
                pal[2]
              );
              debrisSpawned++;
            }
          }
        }
      }

      if (carvedHere > 0) {
        obj.modified = true;
        this.pendingRemeshObjs.add(obj);
        if (!obj.spec.isTerrain) {
          obj.needsConnectivity = true;
          obj.connectivityCooldown = CONNECTIVITY_COALESCE_SEC;
          obj.lastTriggerPos.copy(worldCenter);
          obj.lastTriggerSpeed = blastSpeed;
          this.pendingConnectivityObjs.add(obj);
        }
      }
    });

    for (const dyn of [...this.dynamicBodies.values()]) {
      if (dyn.removed) continue;
      const dPos = dyn.mesh.position;
      const maxR = Math.max(dyn.halfExtents.x, dyn.halfExtents.y, dyn.halfExtents.z) + radius;
      if (dPos.distanceToSquared(worldCenter) > maxR * maxR * 1.4) continue;

      const invQ = dyn.mesh.quaternion.clone().invert();
      const locCenter = worldCenter.clone().sub(dPos).applyQuaternion(invQ);
      const vs = dyn.voxelSize;
      const invVs = 1 / vs;
      const bx = (locCenter.x + dyn.halfExtents.x) * invVs;
      const by = (locCenter.y + dyn.halfExtents.y) * invVs;
      const bz = (locCenter.z + dyn.halfExtents.z) * invVs;
      const rVox = radius * invVs;

      const ix0 = Math.max(0, Math.floor(bx - rVox));
      const ix1 = Math.min(dyn.sx - 1, Math.ceil(bx + rVox));
      const iy0 = Math.max(0, Math.floor(by - rVox));
      const iy1 = Math.min(dyn.sy - 1, Math.ceil(by + rVox));
      const iz0 = Math.max(0, Math.floor(bz - rVox));
      const iz1 = Math.min(dyn.sz - 1, Math.ceil(bz + rVox));

      const strideY = dyn.sz;
      const strideX = dyn.sy * dyn.sz;
      let carvedDyn = 0;

      for (let x = ix0; x <= ix1; x++) {
        for (let y = iy0; y <= iy1; y++) {
          const row = x * strideX + y * strideY;
          for (let z = iz0; z <= iz1; z++) {
            const idx = row + z;
            const pid = dyn.data[idx];
            if (pid === 0) continue;
            const dist = Math.hypot(x + 0.5 - bx, y + 0.5 - by, z + 0.5 - bz);
            if (dist > rVox * (0.85 + 0.3 * hash3(x, y, z))) continue;

            dyn.data[idx] = 0;
            dyn.solidCount--;
            carvedDyn++;
            totalCarved++;

            if (debrisSpawned < maxDebris + 40) {
              const pal = this.manifest.palette[pid] ?? [180, 175, 168, 0];
              this.tmpVec
                .set((x + 0.5) * vs - dyn.halfExtents.x, (y + 0.5) * vs - dyn.halfExtents.y, (z + 0.5) * vs - dyn.halfExtents.z)
                .applyQuaternion(dyn.mesh.quaternion)
                .add(dPos);
              this.debris.spawnVoxel(
                this.tmpVec.x, this.tmpVec.y, this.tmpVec.z,
                (Math.random() - 0.5) * Math.min(14, blastSpeed * 0.45),
                2 + Math.random() * Math.min(8, blastSpeed * 0.28),
                (Math.random() - 0.5) * Math.min(14, blastSpeed * 0.45),
                Math.min(0.95, vs), pal[0], pal[1], pal[2]
              );
              debrisSpawned++;
            }
          }
        }
      }

      if (carvedDyn > 0) {
        this.resplitOrRemoveDynamicBody(dyn, worldCenter, blastSpeed);
      } else {
        const dir = dPos.clone().sub(worldCenter);
        const dist = dir.length();
        if (dist < radius * 2.2 && dist > 0.1) {
          dir.normalize();
          dir.y = Math.max(0.3, dir.y + 0.4);
          dir.normalize();
          const fall = 1 - dist / (radius * 2.2);
          const imp = dir.multiplyScalar(dyn.mass * blastSpeed * fall * 0.7);
          dyn.body.wakeUp();
          dyn.body.applyImpulse({ x: imp.x, y: imp.y, z: imp.z }, true);
        }
      }
    }

    if (options.immediate) {
      this.processPendingUpdates(0, FRAME_WORK_BUDGET_MS);
    }
    return totalCarved;
  }

  private resplitOrRemoveDynamicBody(dyn: DynamicVoxelBody, blastPoint: THREE.Vector3, blastSpeed: number): void {
    const curPos = dyn.mesh.position.clone();
    const curQuat = dyn.mesh.quaternion.clone();
    const curVel = new THREE.Vector3(dyn.body.linvel().x, dyn.body.linvel().y, dyn.body.linvel().z);
    const vs = dyn.voxelSize;
    const he = dyn.halfExtents.clone();

    const { pieces, looseVoxelQuadruples } = splitDynamicVoxelGrid(dyn.data, dyn.sx, dyn.sy, dyn.sz, 10);
    this.removeDynamicBody(dyn);

    for (let i = 0; i < looseVoxelQuadruples.length; i += 4) {
      const lx = (looseVoxelQuadruples[i] + 0.5) * vs - he.x;
      const ly = (looseVoxelQuadruples[i + 1] + 0.5) * vs - he.y;
      const lz = (looseVoxelQuadruples[i + 2] + 0.5) * vs - he.z;
      const pal = this.manifest.palette[looseVoxelQuadruples[i + 3]] ?? [180, 175, 168, 0];
      this.tmpVec.set(lx, ly, lz).applyQuaternion(curQuat).add(curPos);
      this.debris.spawnVoxel(
        this.tmpVec.x, this.tmpVec.y, this.tmpVec.z,
        curVel.x * 0.5 + (Math.random() - 0.5) * 14,
        Math.max(4, curVel.y * 0.3 + 8),
        curVel.z * 0.5 + (Math.random() - 0.5) * 14,
        Math.min(0.95, vs), pal[0], pal[1], pal[2]
      );
    }

    for (const p of pieces) {
      const localOff = new THREE.Vector3(
        p.localOrigin[0] * vs - he.x,
        p.localOrigin[1] * vs - he.y,
        p.localOrigin[2] * vs - he.z
      ).applyQuaternion(curQuat);
      const pieceOrigin = curPos.clone().add(localOff);
      const pushDir = pieceOrigin.clone().sub(blastPoint);
      if (pushDir.lengthSq() < 0.05) pushDir.set(Math.random() - 0.5, 0.5, Math.random() - 0.5);
      pushDir.normalize();
      const imp = pushDir.multiplyScalar(Math.min(260, p.solidCount * 0.18) * Math.min(12, blastSpeed * 0.22));
      this.spawnDynamicVoxelIsland(p, pieceOrigin, curQuat, vs, curVel.clone().multiplyScalar(0.55), imp);
    }
  }

  private runConnectivityForObject(obj: StaticVoxelObject): void {
    obj.needsConnectivity = false;
    const res = extractDisconnectedVoxelIslands(obj.data, obj.sx, obj.sy, obj.sz, RENDER_CHUNK_SIZE, 2, 16);
    for (const ck of res.dirtyChunkIndices) obj.dirtyChunks.add(ck);
    if (obj.dirtyChunks.size > 0) {
      this.pendingRemeshObjs.add(obj);
    }

    const vs = obj.voxelSize;
    for (let i = 0; i < res.looseVoxelQuadruples.length; i += 4) {
      const lx = obj.origin.x + (res.looseVoxelQuadruples[i] + 0.5) * vs;
      const ly = obj.origin.y + (res.looseVoxelQuadruples[i + 1] + 0.5) * vs;
      const lz = obj.origin.z + (res.looseVoxelQuadruples[i + 2] + 0.5) * vs;
      const pal = this.manifest.palette[res.looseVoxelQuadruples[i + 3]] ?? [180, 175, 168, 0];
      this.debris.spawnVoxel(
        lx, ly, lz,
        (Math.random() - 0.5) * 5, 1.5 + Math.random() * 3.5, (Math.random() - 0.5) * 5,
        Math.min(0.95, vs), pal[0], pal[1], pal[2]
      );
    }

    const idQuat = new THREE.Quaternion();
    for (const island of res.islands) {
      const worldOrigin = new THREE.Vector3(
        obj.origin.x + island.localOrigin[0] * vs,
        obj.origin.y + island.localOrigin[1] * vs,
        obj.origin.z + island.localOrigin[2] * vs
      );
      const pushDir = worldOrigin.clone().sub(obj.lastTriggerPos);
      if (pushDir.lengthSq() < 0.05) pushDir.set(Math.random() - 0.5, 0.3, Math.random() - 0.5);
      pushDir.normalize();
      const estMass = Math.max(8, Math.min(4800, island.solidCount * vs * vs * vs * 1.75));
      const imp = pushDir.multiplyScalar(estMass * Math.min(8, obj.lastTriggerSpeed * 0.14));
      this.spawnDynamicVoxelIsland(island, worldOrigin, idQuat, vs, undefined, imp);
    }
  }

  private processPendingUpdates(dt: number, budgetMs: number): boolean {
    if (this.pendingRemeshObjs.size === 0 && this.pendingConnectivityObjs.size === 0) {
      return false;
    }

    const tStart = performance.now();
    let didWork = false;

    for (const obj of [...this.pendingRemeshObjs]) {
      if (!obj.splitIntoChunks) {
        this.splitIntactObjectIntoChunks(obj);
        this.pendingRemeshObjs.delete(obj);
        didWork = true;
        if (performance.now() - tStart >= budgetMs) break;
        continue;
      }

      for (const cIdx of [...obj.dirtyChunks]) {
        const cz = cIdx % obj.cZ;
        const rem = (cIdx - cz) / obj.cZ;
        const cy = rem % obj.cY;
        const cx = (rem - cy) / obj.cY;
        this.rebuildSubChunkMesh(obj, cx, cy, cz);
        obj.dirtyChunks.delete(cIdx);
        didWork = true;
        if (performance.now() - tStart >= budgetMs) break;
      }

      if (obj.dirtyChunks.size === 0) {
        this.pendingRemeshObjs.delete(obj);
      }
      if (performance.now() - tStart >= budgetMs) break;
    }

    let bfsRan = 0;
    for (const obj of [...this.pendingConnectivityObjs]) {
      obj.connectivityCooldown -= dt;
      if (obj.connectivityCooldown > 0) continue;
      if (bfsRan > 0 && performance.now() - tStart >= budgetMs) break;
      this.pendingConnectivityObjs.delete(obj);
      if (obj.needsConnectivity) {
        this.runConnectivityForObject(obj);
        didWork = true;
        bfsRan++;
      }
    }

    return didWork;
  }

  public isSolidStaticAt = (wx: number, wy: number, wz: number): boolean => {
    const gx = Math.floor((wx - this.gridMinX) / SPATIAL_CELL_SIZE);
    const gz = Math.floor((wz - this.gridMinZ) / SPATIAL_CELL_SIZE);
    if (gx < 0 || gx >= this.gridW || gz < 0 || gz >= this.gridH) return false;

    const cell = this.spatialCells[gz * this.gridW + gx];
    for (let i = 0; i < cell.length; i++) {
      const obj = cell[i];
      if (
        wx < obj.worldBBoxMin.x || wx >= obj.worldBBoxMax.x ||
        wy < obj.worldBBoxMin.y || wy >= obj.worldBBoxMax.y ||
        wz < obj.worldBBoxMin.z || wz >= obj.worldBBoxMax.z
      ) {
        continue;
      }
      const invVs = 1 / obj.voxelSize;
      const vx = Math.floor((wx - obj.origin.x) * invVs);
      const vy = Math.floor((wy - obj.origin.y) * invVs);
      const vz = Math.floor((wz - obj.origin.z) * invVs);
      if (vx >= 0 && vx < obj.sx && vy >= 0 && vy < obj.sy && vz >= 0 && vz < obj.sz) {
        if (obj.data[(vx * obj.sy + vy) * obj.sz + vz] !== 0) return true;
      }
    }
    return false;
  };

  public testPointSolidVoxel(worldPt: THREE.Vector3, probeRadius = 0.8): boolean {
    const wx = worldPt.x;
    const wy = worldPt.y;
    const wz = worldPt.z;
    let found = false;

    this.forEachStaticInXZ(wx - probeRadius, wx + probeRadius, wz - probeRadius, wz + probeRadius, (obj) => {
      if (found) return;
      if (
        wx < obj.worldBBoxMin.x - probeRadius || wx > obj.worldBBoxMax.x + probeRadius ||
        wy < obj.worldBBoxMin.y - probeRadius || wy > obj.worldBBoxMax.y + probeRadius ||
        wz < obj.worldBBoxMin.z - probeRadius || wz > obj.worldBBoxMax.z + probeRadius
      ) {
        return;
      }
      const invVs = 1 / obj.voxelSize;
      const cx = Math.floor((wx - obj.origin.x) * invVs);
      const cy = Math.floor((wy - obj.origin.y) * invVs);
      const cz = Math.floor((wz - obj.origin.z) * invVs);
      const step = Math.max(0, Math.ceil(probeRadius * invVs));
      const strideY = obj.sz;
      const strideX = obj.sy * obj.sz;
      for (let x = Math.max(0, cx - step); x <= Math.min(obj.sx - 1, cx + step); x++) {
        for (let y = Math.max(0, cy - step); y <= Math.min(obj.sy - 1, cy + step); y++) {
          const row = x * strideX + y * strideY;
          for (let z = Math.max(0, cz - step); z <= Math.min(obj.sz - 1, cz + step); z++) {
            if (obj.data[row + z] !== 0) {
              found = true;
              return;
            }
          }
        }
      }
    });
    return found;
  }

  private raycastStaticObjectDDA(
    obj: StaticVoxelObject,
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    invDx: number, invDy: number, invDz: number,
    maxDist: number
  ): { t: number; nx: number; ny: number; nz: number } | null {
    const slab = rayAABBWithNormal(
      ox, oy, oz, invDx, invDy, invDz,
      obj.worldBBoxMin.x, obj.worldBBoxMin.y, obj.worldBBoxMin.z,
      obj.worldBBoxMax.x, obj.worldBBoxMax.y, obj.worldBBoxMax.z,
      maxDist
    );
    if (!slab) return null;

    const vs = obj.voxelSize;
    const invVs = 1 / vs;
    const tStart = slab[0] + 1e-4;
    const tEnd = slab[1];

    const sx = obj.sx;
    const sy = obj.sy;
    const sz = obj.sz;
    const strideY = sz;
    const strideX = sy * sz;

    let vx = Math.floor((ox + dx * tStart - obj.origin.x) * invVs);
    let vy = Math.floor((oy + dy * tStart - obj.origin.y) * invVs);
    let vz = Math.floor((oz + dz * tStart - obj.origin.z) * invVs);
    vx = Math.max(0, Math.min(sx - 1, vx));
    vy = Math.max(0, Math.min(sy - 1, vy));
    vz = Math.max(0, Math.min(sz - 1, vz));

    const stepX = dx >= 0 ? 1 : -1;
    const stepY = dy >= 0 ? 1 : -1;
    const stepZ = dz >= 0 ? 1 : -1;

    const nextBoundX = obj.origin.x + (vx + (stepX > 0 ? 1 : 0)) * vs;
    const nextBoundY = obj.origin.y + (vy + (stepY > 0 ? 1 : 0)) * vs;
    const nextBoundZ = obj.origin.z + (vz + (stepZ > 0 ? 1 : 0)) * vs;

    let tMaxX = dx !== 0 ? (nextBoundX - ox) * invDx : Infinity;
    let tMaxY = dy !== 0 ? (nextBoundY - oy) * invDy : Infinity;
    let tMaxZ = dz !== 0 ? (nextBoundZ - oz) * invDz : Infinity;

    const tDeltaX = dx !== 0 ? Math.abs(vs * invDx) : Infinity;
    const tDeltaY = dy !== 0 ? Math.abs(vs * invDy) : Infinity;
    const tDeltaZ = dz !== 0 ? Math.abs(vs * invDz) : Infinity;

    let nx = slab[2], ny = slab[3], nz = slab[4];
    let tCur = tStart;
    const maxSteps = sx + sy + sz + 4;

    for (let s = 0; s < maxSteps; s++) {
      if (obj.data[vx * strideX + vy * strideY + vz] !== 0) {
        return { t: tCur, nx, ny, nz };
      }

      if (tMaxX < tMaxY) {
        if (tMaxX < tMaxZ) {
          tCur = tMaxX;
          vx += stepX;
          tMaxX += tDeltaX;
          nx = -stepX; ny = 0; nz = 0;
          if (vx < 0 || vx >= sx || tCur > tEnd) break;
        } else {
          tCur = tMaxZ;
          vz += stepZ;
          tMaxZ += tDeltaZ;
          nx = 0; ny = 0; nz = -stepZ;
          if (vz < 0 || vz >= sz || tCur > tEnd) break;
        }
      } else {
        if (tMaxY < tMaxZ) {
          tCur = tMaxY;
          vy += stepY;
          tMaxY += tDeltaY;
          nx = 0; ny = -stepY; nz = 0;
          if (vy < 0 || vy >= sy || tCur > tEnd) break;
        } else {
          tCur = tMaxZ;
          vz += stepZ;
          tMaxZ += tDeltaZ;
          nx = 0; ny = 0; nz = -stepZ;
          if (vz < 0 || vz >= sz || tCur > tEnd) break;
        }
      }
    }
    return null;
  }

  public raycastVoxels(rayOrigin: THREE.Vector3, rayDir: THREE.Vector3, maxDist = 1400): VoxelRaycastHit | null {
    const ox = rayOrigin.x;
    const oy = rayOrigin.y;
    const oz = rayOrigin.z;
    const dx = rayDir.x;
    const dy = rayDir.y;
    const dz = rayDir.z;
    const invDx = dx !== 0 ? 1 / dx : 1e30;
    const invDy = dy !== 0 ? 1 / dy : 1e30;
    const invDz = dz !== 0 ? 1 / dz : 1e30;

    const gridMaxX = this.gridMinX + this.gridW * SPATIAL_CELL_SIZE;
    const gridMaxZ = this.gridMinZ + this.gridH * SPATIAL_CELL_SIZE;
    const gridSlab = rayAABBWithNormal(
      ox, oy, oz, invDx, invDy, invDz,
      this.gridMinX, -200, this.gridMinZ,
      gridMaxX, 220, gridMaxZ,
      maxDist
    );

    let bestT = maxDist;
    let bestNx = 0, bestNy = 1, bestNz = 0;
    let bestObj: StaticVoxelObject | undefined;

    if (gridSlab) {
      const tEnter = gridSlab[0] + 1e-4;
      const tExit = gridSlab[1];
      let gx = Math.max(0, Math.min(this.gridW - 1, Math.floor((ox + dx * tEnter - this.gridMinX) / SPATIAL_CELL_SIZE)));
      let gz = Math.max(0, Math.min(this.gridH - 1, Math.floor((oz + dz * tEnter - this.gridMinZ) / SPATIAL_CELL_SIZE)));

      const stepX = dx >= 0 ? 1 : -1;
      const stepZ = dz >= 0 ? 1 : -1;
      const nextX = this.gridMinX + (gx + (stepX > 0 ? 1 : 0)) * SPATIAL_CELL_SIZE;
      const nextZ = this.gridMinZ + (gz + (stepZ > 0 ? 1 : 0)) * SPATIAL_CELL_SIZE;

      let tMaxX = dx !== 0 ? (nextX - ox) * invDx : Infinity;
      let tMaxZ = dz !== 0 ? (nextZ - oz) * invDz : Infinity;
      const tDeltaX = dx !== 0 ? Math.abs(SPATIAL_CELL_SIZE * invDx) : Infinity;
      const tDeltaZ = dz !== 0 ? Math.abs(SPATIAL_CELL_SIZE * invDz) : Infinity;

      const stamp = ++this.queryStamp;
      let tCell = tEnter;
      const maxCellSteps = this.gridW + this.gridH + 2;

      for (let s = 0; s < maxCellSteps; s++) {
        if (tCell > bestT || tCell > tExit) break;
        const cell = this.spatialCells[gz * this.gridW + gx];
        for (let i = 0; i < cell.length; i++) {
          const obj = cell[i];
          if (obj.lastQueryStamp === stamp) continue;
          obj.lastQueryStamp = stamp;
          const hit = this.raycastStaticObjectDDA(obj, ox, oy, oz, dx, dy, dz, invDx, invDy, invDz, bestT);
          if (hit && hit.t < bestT) {
            bestT = hit.t;
            bestNx = hit.nx;
            bestNy = hit.ny;
            bestNz = hit.nz;
            bestObj = obj;
          }
        }

        if (tMaxX < tMaxZ) {
          tCell = tMaxX;
          gx += stepX;
          tMaxX += tDeltaX;
          if (gx < 0 || gx >= this.gridW) break;
        } else {
          tCell = tMaxZ;
          gz += stepZ;
          tMaxZ += tDeltaZ;
          if (gz < 0 || gz >= this.gridH) break;
        }
      }
    }

    if (this.dynamicBodies.size > 0) {
      this.tmpRaycaster.set(rayOrigin, rayDir);
      this.tmpRaycaster.far = bestT;
      const dynHits = this.tmpRaycaster.intersectObjects(this.dynamicBodiesRoot.children, false);
      if (dynHits.length > 0 && dynHits[0].distance < bestT) {
        const h = dynHits[0];
        const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
        return { point: h.point, normal: n, distance: h.distance };
      }
    }

    if (bestObj) {
      return {
        point: new THREE.Vector3(ox + dx * bestT, oy + dy * bestT, oz + dz * bestT),
        normal: new THREE.Vector3(bestNx, bestNy, bestNz),
        distance: bestT,
        staticObj: bestObj,
      };
    }
    return null;
  }

  public applyVortexField(
    center: THREE.Vector3,
    radius: number,
    height: number,
    pullStrength: number,
    swirlStrength: number,
    liftStrength: number,
    dt: number
  ): void {
    this.debris.vortexVoxels(center.x, center.y, center.z, radius * 1.15, height, dt);

    if (Math.random() < dt * 8.5) {
      const ang = Math.random() * Math.PI * 2;
      const rr = Math.random() * radius * 0.42;
      const bitePt = new THREE.Vector3(center.x + Math.cos(ang) * rr, 2 + Math.random() * 24, center.z + Math.sin(ang) * rr);
      this.carveSphere(bitePt, 4.4, 22, { fireVfx: false, maxDebrisSpawn: 28 });
    }

    for (const dyn of this.dynamicBodies.values()) {
      if (dyn.removed) continue;
      const pos = dyn.mesh.position;
      const dx = center.x - pos.x;
      const dz = center.z - pos.z;
      const d = Math.hypot(dx, dz);
      const relY = pos.y - center.y;
      if (d > radius * 1.1 || relY < -14 || relY > height) continue;
      const fall = Math.max(0.12, 1 - d / (radius * 1.1));
      const nx = d > 0.3 ? dx / d : 0;
      const nz = d > 0.3 ? dz / d : 0;
      const topFling = relY > height * 0.65 ? -1.6 : 1.0;
      const mass = dyn.body.mass();
      dyn.body.wakeUp();
      dyn.body.applyImpulse(
        {
          x: (nx * pullStrength * topFling - nz * swirlStrength) * fall * mass * dt * 0.2,
          y: liftStrength * fall * (1 - Math.max(0, relY / height) * 0.55) * mass * dt * 0.18,
          z: (nz * pullStrength * topFling + nx * swirlStrength) * fall * mass * dt * 0.2,
        },
        true
      );
      dyn.body.applyTorqueImpulse({ x: nx * mass * dt * 8, y: mass * dt * 16 * fall, z: nz * mass * dt * 8 }, true);
    }
  }

  public applyIncursionShear(center: THREE.Vector3, worldY: number, radius: number, intensity: number, dt: number): void {
    this.debris.liftVoxelsForIncursion(center.x, worldY, center.z, radius * 1.25, 18 * intensity, dt);

    if (Math.random() < dt * (4.5 + intensity * 7.5)) {
      const ang = Math.random() * Math.PI * 2;
      const rr = Math.sqrt(Math.random()) * radius * 0.82;
      const bx = center.x + Math.cos(ang) * rr;
      const bz = center.z + Math.sin(ang) * rr;
      const by = 4 + Math.random() * 26;
      const pt = new THREE.Vector3(bx, by, bz);
      this.carveSphere(pt, 5.5 + intensity * 5.0, 18, {
        fireVfx: false,
        scorch: false,
        shockColor: Math.random() < 0.5 ? 0x10b981 : 0xef4444,
        maxDebrisSpawn: 36,
      });
      this.debris.burstIncursionEnergy(pt, 5, 6);
    }

    for (const dyn of this.dynamicBodies.values()) {
      if (dyn.removed) continue;
      const pos = dyn.mesh.position;
      const dx = center.x - pos.x;
      const dz = center.z - pos.z;
      const d = Math.hypot(dx, dz);
      if (d > radius * 1.2 || pos.y > worldY - 8) continue;
      const fall = Math.max(0.15, 1 - d / (radius * 1.2));
      const mass = dyn.body.mass();
      dyn.body.wakeUp();
      dyn.body.applyImpulse(
        {
          x: (d > 2 ? (dx / d * 4 - dz / d * 9) : 0) * fall * mass * dt * 0.25,
          y: (24.0 + 18.0 * intensity * fall) * mass * dt * 0.32,
          z: (d > 2 ? (dz / d * 4 + dx / d * 9) : 0) * fall * mass * dt * 0.25,
        },
        true
      );
      dyn.body.applyTorqueImpulse(
        {
          x: (Math.random() - 0.5) * mass * dt * 4,
          y: mass * dt * 6 * fall,
          z: (Math.random() - 0.5) * mass * dt * 4,
        },
        true
      );
    }
  }

  public erodeHollowPurple(worldCenter: THREE.Vector3, radius: number, travelDir: THREE.Vector3): number {
    const carved = this.carveSphere(worldCenter, radius, 26, {
      fireVfx: false,
      scorch: false,
      shockColor: 0xc084fc,
      maxDebrisSpawn: 38,
    });

    const pushR = radius * 2.2;
    for (const dyn of this.dynamicBodies.values()) {
      if (dyn.removed) continue;
      const diff = this.tmpVec2.subVectors(dyn.mesh.position, worldCenter);
      const dist = diff.length();
      if (dist > pushR || dist < 0.1) continue;
      const fall = 1 - dist / pushR;
      diff.normalize();
      const mass = dyn.body.mass();
      const imp = mass * fall * 16;
      dyn.body.wakeUp();
      dyn.body.applyImpulse(
        {
          x: (diff.x * 0.75 + travelDir.x * 0.55) * imp,
          y: Math.min(0.35, Math.max(0.05, diff.y + 0.15)) * imp,
          z: (diff.z * 0.75 + travelDir.z * 0.55) * imp,
        },
        true
      );
      dyn.body.applyTorqueImpulse(
        {
          x: (Math.random() - 0.5) * imp * 0.25,
          y: (Math.random() - 0.5) * imp * 0.25,
          z: (Math.random() - 0.5) * imp * 0.25,
        },
        true
      );
    }

    return carved;
  }

  public spawnProjectile(opts: {
    mesh: THREE.Object3D;
    pos: THREE.Vector3;
    vel: THREE.Vector3;
    radius: number;
    mass: number;
    power: number;
    restitution?: number;
    isMeteor?: boolean;
    isBreacher?: boolean;
    maxAge?: number;
    onImpact?: (pos: THREE.Vector3) => void;
  }): VoxelProjectile {
    opts.mesh.position.copy(opts.pos);
    this.scene.add(opts.mesh);

    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(opts.pos.x, opts.pos.y, opts.pos.z)
      .setLinvel(opts.vel.x, opts.vel.y, opts.vel.z)
      .setAngvel({ x: (Math.random() - 0.5) * 5, y: (Math.random() - 0.5) * 5, z: (Math.random() - 0.5) * 5 })
      .setCcdEnabled(true);
    const body = this.world.createRigidBody(desc);
    this.world.createCollider(
      RAPIER.ColliderDesc.ball(opts.radius)
        .setDensity(opts.mass / Math.max(0.5, (4 / 3) * Math.PI * Math.pow(opts.radius, 3)))
        .setRestitution(opts.restitution ?? 0.35)
        .setFriction(0.6),
      body
    );

    const pr: VoxelProjectile = {
      id: this.nextProjId++,
      body,
      mesh: opts.mesh,
      radius: opts.radius,
      power: opts.power,
      age: 0,
      maxAge: opts.maxAge ?? 16,
      isMeteor: opts.isMeteor ?? false,
      isBreacher: opts.isBreacher ?? false,
      hasImpacted: false,
      onImpact: opts.onImpact,
    };
    this.projectiles.push(pr);
    return pr;
  }

  public getDynamicBody(id: number): DynamicVoxelBody | undefined {
    return this.dynamicBodies.get(id);
  }

  private breachVoxelsBeforePhysicsStep(subDt: number): Map<number, ProjectileStepSnapshot> {
    const preSnap = new Map<number, ProjectileStepSnapshot>();
    const samplePt = new THREE.Vector3();

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const pr = this.projectiles[i];
      const t = pr.body.translation();
      const v = pr.body.linvel();
      const speed = Math.hypot(v.x, v.y, v.z);
      preSnap.set(pr.id, { px: t.x, py: t.y, pz: t.z, vx: v.x, vy: v.y, vz: v.z, spd: speed });

      if (speed < 1.0) continue;

      const travel = speed * subDt;
      const steps = Math.max(2, Math.min(8, Math.ceil(travel / Math.max(1.0, pr.radius * 0.55))));
      let hitPos: THREE.Vector3 | null = null;
      for (let s = 0; s <= steps; s++) {
        const frac = s / steps;
        samplePt.set(t.x + v.x * subDt * frac, t.y + v.y * subDt * frac, t.z + v.z * subDt * frac);
        if (this.testPointSolidVoxel(samplePt, pr.radius * 0.92)) {
          hitPos = samplePt.clone();
          break;
        }
      }

      if (!hitPos) continue;

      if (pr.isMeteor && !pr.hasImpacted) {
        pr.hasImpacted = true;
        pr.onImpact?.(hitPos);
        this.scene.remove(pr.mesh);
        this.world.removeRigidBody(pr.body);
        this.projectiles.splice(i, 1);
        continue;
      }

      if (pr.isBreacher && !pr.hasImpacted) {
        pr.hasImpacted = true;
        this.carveSphere(hitPos, 4.6, 28, { fireVfx: true, scorch: false, shockColor: 0x38e8ff, maxDebrisSpawn: 85 });
        this.scene.remove(pr.mesh);
        this.world.removeRigidBody(pr.body);
        this.projectiles.splice(i, 1);
        continue;
      }

      if (!pr.isMeteor && !pr.isBreacher && speed > 11) {
        this.carveSphere(hitPos, pr.radius * 1.32, Math.min(38, speed * 0.5), {
          fireVfx: false,
          maxDebrisSpawn: 55,
        });
        pr.body.setLinvel({ x: v.x * 0.78, y: v.y * 0.78, z: v.z * 0.78 }, true);
        preSnap.set(pr.id, {
          px: t.x,
          py: t.y,
          pz: t.z,
          vx: v.x * 0.78,
          vy: v.y * 0.78,
          vz: v.z * 0.78,
          spd: speed * 0.78,
        });
      }
    }

    return preSnap;
  }

  private resolvePostStepProjectileDeflections(subDt: number, preSnap: Map<number, ProjectileStepSnapshot>): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const pr = this.projectiles[i];
      pr.age += subDt;
      const t = pr.body.translation();
      const r = pr.body.rotation();
      const v = pr.body.linvel();
      pr.mesh.position.set(t.x, t.y, t.z);
      pr.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      const pos = pr.mesh.position;
      const speed = Math.hypot(v.x, v.y, v.z);

      if (pr.isMeteor && !pr.hasImpacted) {
        if (Math.random() < 0.8) this.debris.burstSmokeFire(pos, 2, pr.radius * 0.7, 0.72);
        if (this.testPointSolidVoxel(pos, pr.radius * 0.95)) {
          pr.hasImpacted = true;
          pr.onImpact?.(pos.clone());
          this.scene.remove(pr.mesh);
          this.world.removeRigidBody(pr.body);
          this.projectiles.splice(i, 1);
          continue;
        }
      } else if (pr.isBreacher && !pr.hasImpacted) {
        const snap = preSnap.get(pr.id);
        const deflected = snap && snap.spd > 15 && speed < snap.spd * 0.6;
        if (deflected || this.testPointSolidVoxel(pos, pr.radius * 0.95)) {
          pr.hasImpacted = true;
          this.carveSphere(pos.clone(), 4.6, 28, { fireVfx: true, scorch: false, shockColor: 0x38e8ff, maxDebrisSpawn: 85 });
          this.scene.remove(pr.mesh);
          this.world.removeRigidBody(pr.body);
          this.projectiles.splice(i, 1);
          continue;
        }
      } else if (!pr.isMeteor && !pr.isBreacher) {
        const snap = preSnap.get(pr.id);
        if (snap && snap.spd > 18) {
          const dot = speed > 0.1 ? (snap.vx * v.x + snap.vy * v.y + snap.vz * v.z) / (snap.spd * speed) : -1;
          if (dot < 0.65 || snap.spd - speed > 14) {
            const invS = 1 / snap.spd;
            const impactEst = new THREE.Vector3(
              snap.px + snap.vx * invS * pr.radius * 0.9,
              snap.py + snap.vy * invS * pr.radius * 0.9,
              snap.pz + snap.vz * invS * pr.radius * 0.9
            );
            const carved = this.carveSphere(impactEst, pr.radius * 1.28, Math.min(36, snap.spd * 0.48), {
              fireVfx: false,
              maxDebrisSpawn: 52,
            });
            if (carved > 0) {
              pr.body.setTranslation({ x: impactEst.x, y: impactEst.y, z: impactEst.z }, true);
              pr.body.setLinvel({ x: snap.vx * 0.72, y: snap.vy * 0.72, z: snap.vz * 0.72 }, true);
            }
          }
        }
      }

      if (pr.age > pr.maxAge || pos.y < -360) {
        this.scene.remove(pr.mesh);
        this.world.removeRigidBody(pr.body);
        this.projectiles.splice(i, 1);
      }
    }
  }

  public step(dt: number): boolean {
    if (dt <= 0) return false;
    const subDt = Math.min(dt, 1 / 30);
    this.simTime += subDt;

    let sceneMutated = this.processPendingUpdates(subDt, FRAME_WORK_BUDGET_MS);

    const hasPhysicsActors = this.projectiles.length > 0 || this.dynamicBodies.size > 0;
    if (hasPhysicsActors) {
      sceneMutated = true;
      const preSnap = this.breachVoxelsBeforePhysicsStep(subDt);

      for (const dyn of this.dynamicBodies.values()) {
        if (dyn.removed || dyn.body.isSleeping()) continue;
        const t = dyn.body.translation();
        const padX = dyn.halfExtents.x + 4.0;
        const padY = dyn.halfExtents.y + 4.5;
        const padZ = dyn.halfExtents.z + 4.0;
        this.ensureCollidersInAABB(t.x - padX, t.y - padY, t.z - padZ, t.x + padX, t.y + padY, t.z + padZ);
      }
      for (const pr of this.projectiles) {
        if (pr.isMeteor || pr.isBreacher) continue;
        const t = pr.body.translation();
        const pad = pr.radius + 4.0;
        this.ensureCollidersInAABB(t.x - pad, t.y - pad, t.z - pad, t.x + pad, t.y + pad, t.z + pad);
      }

      this.world.timestep = subDt;
      this.world.step();

      this.resolvePostStepProjectileDeflections(subDt, preSnap);

      for (const dyn of [...this.dynamicBodies.values()]) {
        if (dyn.removed) continue;
        dyn.age += subDt;
        const t = dyn.body.translation();
        const r = dyn.body.rotation();
        dyn.mesh.position.set(t.x, t.y, t.z);
        dyn.mesh.quaternion.set(r.x, r.y, r.z, r.w);

        const v = dyn.body.linvel();
        const spd = Math.hypot(v.x, v.y, v.z);
        const isGiant = dyn.solidCount > 1200;
        const slamThresh = isGiant ? 8.5 : 13.0;
        const dropThresh = isGiant ? 4.5 : 7.5;
        if (dyn.age > 0.25 && dyn.solidCount > 40 && dyn.lastSpeed > slamThresh && dyn.lastSpeed - spd > dropThresh) {
          const impactPt = new THREE.Vector3(t.x, Math.max(0.5, t.y - dyn.halfExtents.y * 0.45), t.z);
          const crackR = isGiant ? Math.min(8.5, Math.max(4.5, dyn.halfExtents.y * 0.38)) : Math.min(5.0, Math.max(2.6, dyn.halfExtents.y * 0.55));
          this.carveSphere(impactPt, crackR, 18, {
            fireVfx: false,
            maxDebrisSpawn: isGiant ? 95 : 50,
          });
          continue;
        }
        dyn.lastSpeed = spd;

        if (t.y < -350) {
          this.removeDynamicBody(dyn);
        }
      }
    }

    this.evictTimer += subDt;
    if (this.evictTimer >= 2.0 && this.activeColliderSlots.length > 0) {
      this.evictTimer = 0;
      this.evictStaleColliders();
    }

    if (this.debris.hasActiveEffects()) {
      this.debris.update(subDt, this.isSolidStaticAt);
    }

    return sceneMutated;
  }

  public reset(): void {
    this.debris.reset();
    for (const pr of this.projectiles) {
      this.scene.remove(pr.mesh);
      this.world.removeRigidBody(pr.body);
    }
    this.projectiles = [];

    for (const dyn of [...this.dynamicBodies.values()]) {
      this.removeDynamicBody(dyn);
    }
    this.dynOrder = [];

    this.pendingRemeshObjs.clear();
    this.pendingConnectivityObjs.clear();

    for (const slot of this.activeColliderSlots) {
      this.removeSubChunkColliders(slot.obj, slot.cIdx);
    }
    this.activeColliderSlots = [];

    for (const obj of this.staticObjects) {
      if (!obj.modified && !obj.splitIntoChunks) continue;
      obj.data.set(obj.originalData);
      obj.modified = false;
      obj.needsConnectivity = false;
      obj.connectivityCooldown = 0;
      obj.dirtyChunks.clear();

      for (let i = 0; i < obj.chunkMeshes.length; i++) {
        const m = obj.chunkMeshes[i];
        if (m) {
          obj.group.remove(m);
          m.geometry.dispose();
          obj.chunkMeshes[i] = null;
        }
        if (obj.chunkColliderBuilt[i] === 1) {
          this.removeSubChunkColliders(obj, i);
        }
      }
      obj.splitIntoChunks = false;
      this.buildIntactMesh(obj);
    }
  }
}
