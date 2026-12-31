import * as THREE from 'three';
import { ClippingGroup, type WebGPURenderer } from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import { ASSET_MANIFEST, withCacheBust } from '../assetManifest';
import type { BuildBrushSize, LoadProgress } from '../types';
import {
  BUILD_PALETTE,
  BUILD_VOXEL_SIZE,
  SPARSE_CHUNK_SIZE,
  SparseChunkGrid,
  type DirtyBoundsXZ,
} from './SparseChunkGrid';
import { RuntimeWorkerPool, type RuntimeWorkerStats } from './RuntimeWorkerPool';
import { UnifiedVoxelGrid } from './UnifiedVoxelGrid';
import { extractDisconnectedVoxelIslands, splitDynamicVoxelGrid } from './VoxelConnectivity';
import { VoxelDebrisPool } from './VoxelDebrisPool';
import { buildGreedyVoxelGeometry, rawToBufferGeometry } from './VoxelGreedyMesher';
import {
  SPATIAL_BUCKET_COUNT,
  decodeAndMeshBucketsInWorkers,
  type WorkerBucketMeshResult,
  type WorkerMeshedBucket,
} from './VoxelWorkerPool';
import type { DetachedVoxelIsland, VoxelManifest, VoxelShapeSpec } from './VoxelTypes';

const RENDER_CHUNK_SIZE = 32;
const COARSE_COLLIDER_STEP = 4;
const SPATIAL_CELL_SIZE = 16;
const COLLIDER_EVICT_SEC = 10.0;
const CONNECTIVITY_COALESCE_SEC = 0.14;
const INCURSION_CONNECTIVITY_COALESCE_SEC = 0.06;
const FRAME_WORK_BUDGET_MS = 3.2;
const INCURSION_FRAME_BUDGET_MS = 5.5;
const INCURSION_COLLISION_BUDGET_MS = 6.2;
const COLLIDER_BUILD_BUDGET_MS = 1.5;
const EMPTY_UINT8 = new Uint8Array(0);
const EMPTY_UINT32 = new Uint32Array(0);

export interface VoxelPreloadBundle {
  manifest: VoxelManifest;
  meshResult: WorkerBucketMeshResult;
}

export interface IncursionCollisionStats {
  totalContactVoxelsCarved: number;
  mainVoxelsCrushed: number;
  mirrorVoxelsCrushed: number;
  userVoxelsCrushed: number;
  activeOverlapPairs: number;
  collisionTicks: number;
}

const COARSE_OCC = new Uint8Array(512);
const COARSE_VIS = new Uint8Array(512);

interface SpatialBatchBucket {
  castShadow: boolean;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  indexAttr: THREE.BufferAttribute;
  indexArray: Uint32Array;
  originalIndices: Uint32Array | null;
  dirty: boolean;
  dirtyMin: number;
  dirtyMax: number;
  mirrorMesh: THREE.Mesh | null;
  mirrorGeometry: THREE.BufferGeometry | null;
  mirrorIndexAttr: THREE.BufferAttribute | null;
  mirrorIndexArray: Uint32Array | null;
  mirrorOriginalIndices: Uint32Array | null;
  mirrorDirty: boolean;
  mirrorDirtyMin: number;
  mirrorDirtyMax: number;
}

interface PendingIslandSpawn {
  island: DetachedVoxelIsland;
  worldOrigin: THREE.Vector3;
  worldQuat: THREE.Quaternion;
  voxelSize: number;
  impulse: THREE.Vector3;
  palette?: [r: number, g: number, b: number, kind: number][];
}

export interface StaticVoxelObject {
  spec: VoxelShapeSpec;
  isMirror: boolean;
  sx: number;
  sy: number;
  sz: number;
  cX: number;
  cY: number;
  cZ: number;
  origin: THREE.Vector3;
  voxelSize: number;
  invVoxelSize: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  originalData: Uint8Array;
  data: Uint8Array;
  lazyMirrorSource: Uint8Array | null;
  originalSolidCount: number;
  solidCount: number;
  originalChunkSolidCount: Uint32Array;
  chunkSolidCount: Uint32Array;
  group: THREE.Group;
  intactMesh: THREE.Mesh | null;
  batchBucketIdx: number;
  batchIndexStart: number;
  batchIndexCount: number;
  batchHidden: boolean;
  splitIntoChunks: boolean;
  splitCursor: number;
  splitPendingChunks: number;
  chunkMeshes: (THREE.Mesh | null)[];
  chunkMeshRevs: Uint32Array;
  chunkColliders: RAPIER.Collider[][];
  chunkColliderBuilt: Uint8Array;
  chunkColliderLastUsed: Float32Array;
  dirtyChunks: Set<number>;
  modified: boolean;
  editVersion: number;
  bfsInFlight: boolean;
  needsConnectivity: boolean;
  connectivityCooldown: number;
  lastTriggerPos: THREE.Vector3;
  lastTriggerSpeed: number;
  worldBBoxMin: THREE.Vector3;
  worldBBoxMax: THREE.Vector3;
  solidMinY: number;
  solidMaxY: number;
  lastQueryStamp: number;
  unifiedQueryStamp: number;
}

export interface DynamicVoxelBody {
  id: number;
  sx: number;
  sy: number;
  sz: number;
  voxelSize: number;
  data: Uint8Array;
  solidCount: number;
  palette: [r: number, g: number, b: number, kind: number][];
  mesh: THREE.Mesh;
  body: RAPIER.RigidBody;
  halfExtents: THREE.Vector3;
  mass: number;
  age: number;
  lastSpeed: number;
  lastColX: number;
  lastColY: number;
  lastColZ: number;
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

function flipVoxelGridY(src: Uint8Array, sx: number, sy: number, sz: number): Uint8Array {
  const dst = new Uint8Array(src.length);
  const strideX = sy * sz;
  for (let x = 0; x < sx; x++) {
    const xBase = x * strideX;
    for (let y = 0; y < sy; y++) {
      const srcOff = xBase + (sy - 1 - y) * sz;
      const dstOff = xBase + y * sz;
      dst.set(src.subarray(srcOff, srcOff + sz), dstOff);
    }
  }
  return dst;
}

function computeChunkSolidCounts(
  data: Uint8Array,
  sx: number,
  sy: number,
  sz: number,
  cX: number,
  cY: number,
  cZ: number
): Uint32Array {
  const counts = new Uint32Array(cX * cY * cZ);
  const strideX = sy * sz;
  for (let x = 0; x < sx; x++) {
    const cx = x >> 5;
    const cxOff = cx * cY;
    const xOff = x * strideX;
    for (let y = 0; y < sy; y++) {
      const cyOff = (cxOff + (y >> 5)) * cZ;
      const xyOff = xOff + y * sz;
      for (let z = 0; z < sz; z++) {
        if (data[xyOff + z] !== 0) {
          counts[cyOff + (z >> 5)]++;
        }
      }
    }
  }
  return counts;
}

function markDirtyBox(
  obj: StaticVoxelObject,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number
): void {
  const cx0 = Math.max(0, (x0 - 1) >> 5);
  const cy0 = Math.max(0, (y0 - 1) >> 5);
  const cz0 = Math.max(0, (z0 - 1) >> 5);
  const cx1 = Math.min(obj.cX - 1, (x1 + 1) >> 5);
  const cy1 = Math.min(obj.cY - 1, (y1 + 1) >> 5);
  const cz1 = Math.min(obj.cZ - 1, (z1 + 1) >> 5);
  const cY = obj.cY;
  const cZ = obj.cZ;
  for (let cx = cx0; cx <= cx1; cx++) {
    const cxOff = cx * cY;
    for (let cy = cy0; cy <= cy1; cy++) {
      const cyOff = (cxOff + cy) * cZ;
      for (let cz = cz0; cz <= cz1; cz++) {
        const cIdx = cyOff + cz;
        obj.dirtyChunks.add(cIdx);
        if (obj.chunkColliderBuilt[cIdx] === 1) {
          obj.chunkColliderBuilt[cIdx] = 2;
        }
      }
    }
  }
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
  private readonly staticIntactGroup = new THREE.Group();
  public readonly mirrorIslandRoot = new THREE.Group();
  public readonly mirrorVoxelsRoot = new THREE.Group();
  private readonly mirrorIntactGroup = new THREE.Group();
  public readonly dynamicBodiesRoot = new THREE.Group();
  public readonly debris: VoxelDebrisPool;
  public readonly sparseGrid: SparseChunkGrid;
  public readonly unifiedGrid: UnifiedVoxelGrid;

  private onRegionChanged?: (bounds: DirtyBoundsXZ) => void;
  private onBlastOccurred?: (center: THREE.Vector3, radius: number, blastSpeed: number) => void;
  private onVortexOccurred?: (center: THREE.Vector3, radius: number, height: number, dt: number) => void;
  private onWorldReset?: () => void;
  private onZeroGravityChange?: (enabled: boolean) => void;

  private batchBuckets: (SpatialBatchBucket | null)[] = new Array(SPATIAL_BUCKET_COUNT).fill(null);

  public manifest!: VoxelManifest;
  public world!: RAPIER.World;
  public islandBody!: RAPIER.RigidBody;

  public staticObjects: StaticVoxelObject[] = [];
  public mirrorObjects: StaticVoxelObject[] = [];
  public dynamicBodies = new Map<number, DynamicVoxelBody>();
  private dynOrder: number[] = [];
  private nextDynId = 1;
  private readonly maxDynamicBodies = 96;

  public projectiles: VoxelProjectile[] = [];
  private nextProjId = 1;

  private sharedVoxelMat: THREE.MeshStandardMaterial;
  private mirrorVoxelMat: THREE.MeshStandardMaterial;
  private mirrorClipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 420);
  private mirrorClipGroup = new ClippingGroup();
  private mirrorActive = false;
  private mirrorSettled = false;
  private mirrorClipActive = false;
  private mirrorPoseDirty = false;
  private zeroGravityActive = false;
  private shatterQueue: { obj: StaticVoxelObject; radius: number; stage: number }[] = [];
  private shatterQueueBuilt = false;
  private mirrorClipY = 420;
  private mirrorPos = new THREE.Vector3(0, 520, 0);
  private mirrorQuat = new THREE.Quaternion();
  private invMirrorQuat = new THREE.Quaternion();
  private mirrorIslandBody: RAPIER.RigidBody | null = null;
  private mirrorSpatialCells: StaticVoxelObject[][] = [];
  private mirrorBatchPrepCursor = SPATIAL_BUCKET_COUNT;
  private collisionCursor = 0;
  private antiGravPluckTimer = 0;
  private incursionNpcBlastTimer = 0;
  private tmpUnifiedCandidates: StaticVoxelObject[] = [];
  private incursionStats: IncursionCollisionStats = {
    totalContactVoxelsCarved: 0,
    mainVoxelsCrushed: 0,
    mirrorVoxelsCrushed: 0,
    userVoxelsCrushed: 0,
    activeOverlapPairs: 0,
    collisionTicks: 0,
  };

  private gridMinX = -320;
  private gridMinZ = -360;
  private gridW = 1;
  private gridH = 1;
  private spatialCells: StaticVoxelObject[][] = [];
  private queryStamp = 0;

  private pendingRemeshObjs = new Set<StaticVoxelObject>();
  private pendingConnectivityObjs = new Set<StaticVoxelObject>();
  private pendingIslandSpawns: PendingIslandSpawn[] = [];
  private activeColliderSlots: ActiveColliderSlot[] = [];
  private simTime = 0;
  private evictTimer = 0;
  public readonly runtimeWorkers = new RuntimeWorkerPool();
  private resetEpoch = 0;
  private asyncSceneMutated = false;

  private scene: THREE.Scene;
  private tmpVec = new THREE.Vector3();
  private tmpVec2 = new THREE.Vector3();
  private tmpLocal = new THREE.Vector3();
  private tmpWorld = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();
  private tmpCorner = new THREE.Vector3();
  private tmpMMin = new THREE.Vector3();
  private tmpMMax = new THREE.Vector3();
  private tmpSMin = new THREE.Vector3();
  private tmpSMax = new THREE.Vector3();
  private tmpCrushBase = new THREE.Vector3();
  private tmpCrushOBase = new THREE.Vector3();
  private tmpCrushStepX = new THREE.Vector3();
  private tmpCrushStepY = new THREE.Vector3();
  private tmpCrushStepZ = new THREE.Vector3();
  private tmpMirrorCenter = new THREE.Vector3();
  private tmpDynInvQ = new THREE.Quaternion();
  private tmpDynLocCenter = new THREE.Vector3();
  private tmpSamplePt = new THREE.Vector3();
  private tmpRaycaster = new THREE.Raycaster();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.islandRoot.name = 'VoxelIslandRoot';
    this.staticVoxelsRoot.name = 'StaticVoxels';
    this.staticIntactGroup.name = 'StaticIntactBatches';
    this.mirrorIslandRoot.name = 'MirrorVoxelIslandRoot';
    this.mirrorVoxelsRoot.name = 'MirrorStaticVoxels';
    this.mirrorIntactGroup.name = 'MirrorIntactBatches';
    this.mirrorIntactGroup.scale.set(1, -1, 1);
    this.mirrorIslandRoot.visible = false;
    this.dynamicBodiesRoot.name = 'DynamicVoxelBodies';

    this.islandRoot.add(this.staticIntactGroup);
    this.islandRoot.add(this.staticVoxelsRoot);
    this.mirrorIslandRoot.add(this.mirrorIntactGroup);
    this.mirrorIslandRoot.add(this.mirrorVoxelsRoot);
    this.mirrorClipGroup.name = 'MirrorClippingGroup';
    this.mirrorClipGroup.clippingPlanes = [this.mirrorClipPlane];
    this.mirrorClipGroup.clipShadows = true;
    this.mirrorClipGroup.enabled = false;
    this.mirrorClipGroup.add(this.mirrorIslandRoot);
    scene.add(this.islandRoot);
    scene.add(this.mirrorClipGroup);
    scene.add(this.dynamicBodiesRoot);

    this.debris = new VoxelDebrisPool(scene, this.islandRoot);
    this.sharedVoxelMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.85,
      metalness: 0.04,
    });
    this.mirrorVoxelMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.85,
      metalness: 0.04,
    });
    this.sparseGrid = new SparseChunkGrid(this.sharedVoxelMat);
    this.unifiedGrid = new UnifiedVoxelGrid(this.sparseGrid, () => this.manifest?.palette ?? []);
    this.islandRoot.add(this.sparseGrid.root);
  }

  public setWorldEventHooks(hooks: {
    onRegionChanged?: (bounds: DirtyBoundsXZ) => void;
    onBlastOccurred?: (center: THREE.Vector3, radius: number, blastSpeed: number) => void;
    onVortexOccurred?: (center: THREE.Vector3, radius: number, height: number, dt: number) => void;
    onWorldReset?: () => void;
    onZeroGravityChange?: (enabled: boolean) => void;
    onPlacedBlockCountChange?: (count: number, hasSaved: boolean) => void;
  }): void {
    this.onRegionChanged = hooks.onRegionChanged;
    this.onBlastOccurred = hooks.onBlastOccurred;
    this.onVortexOccurred = hooks.onVortexOccurred;
    this.onWorldReset = hooks.onWorldReset;
    this.onZeroGravityChange = hooks.onZeroGravityChange;
    this.sparseGrid.setCallbacks({
      onCountChange: hooks.onPlacedBlockCountChange,
      onRegionChanged: hooks.onRegionChanged,
    });
  }

  public initRenderer(renderer: WebGPURenderer): void {
    this.debris.initRenderer(renderer);
  }

  public getRuntimeWorkerStats(): RuntimeWorkerStats {
    return this.runtimeWorkers.getStats();
  }

  public disposeWorkers(): void {
    this.runtimeWorkers.dispose();
  }

  public getIncursionCollisionStats(): IncursionCollisionStats {
    return { ...this.incursionStats };
  }

  private static validateVoxelPayload(
    manifest: VoxelManifest,
    binBytes: Uint8Array
  ): string | null {
    if (!Array.isArray(manifest.shapes) || manifest.shapes.length === 0) {
      return 'missing shapes in manifest';
    }
    if (!Array.isArray(manifest.palette) || manifest.palette.length === 0) {
      return 'missing palette in manifest';
    }
    if (ASSET_MANIFEST.appVersion !== 'dev') {
      if (ASSET_MANIFEST.shapeCount > 0 && manifest.shapes.length !== ASSET_MANIFEST.shapeCount) {
        return `shape count ${manifest.shapes.length} !== expected ${ASSET_MANIFEST.shapeCount}`;
      }
      if (
        ASSET_MANIFEST.totalSolidVoxels > 0 &&
        manifest.totalSolidVoxels !== ASSET_MANIFEST.totalSolidVoxels
      ) {
        return `voxel count ${manifest.totalSolidVoxels} !== expected ${ASSET_MANIFEST.totalSolidVoxels}`;
      }
    }
    for (let i = 0; i < manifest.shapes.length; i++) {
      const sp = manifest.shapes[i];
      if (
        sp.byteOffset < 0 ||
        sp.byteLength < 0 ||
        sp.byteOffset + sp.byteLength > binBytes.byteLength
      ) {
        return `shape ${sp.id} byte range exceeds bin size ${binBytes.byteLength}`;
      }
    }
    return null;
  }

  private static async fetchVoxelAssets(
    cacheBustNonce?: string
  ): Promise<{ manifest: VoxelManifest; binBytes: Uint8Array }> {
    const manifestUrl = cacheBustNonce
      ? withCacheBust(ASSET_MANIFEST.assets.voxelManifest, cacheBustNonce)
      : ASSET_MANIFEST.assets.voxelManifest;
    const binUrl = cacheBustNonce
      ? withCacheBust(ASSET_MANIFEST.assets.voxelBin, cacheBustNonce)
      : ASSET_MANIFEST.assets.voxelBin;
    const init: RequestInit | undefined = cacheBustNonce ? { cache: 'reload' } : undefined;

    const [manifestResp, binResp] = await Promise.all([
      fetch(manifestUrl, init),
      fetch(binUrl, init),
    ]);

    if (!manifestResp.ok || !binResp.ok) {
      throw new Error(
        `Failed to load voxel assets (${manifestResp.status}/${binResp.status})`
      );
    }

    const [manifest, binBuf] = await Promise.all([
      manifestResp.json() as Promise<VoxelManifest>,
      binResp.arrayBuffer(),
    ]);
    return { manifest, binBytes: new Uint8Array(binBuf) };
  }

  public static async startBackgroundPreload(
    onProgress?: (p: LoadProgress) => void
  ): Promise<VoxelPreloadBundle> {
    onProgress?.({ fraction: 0.08, status: 'Loading voxel world...', detail: '' });

    const rapierReady = RAPIER.init();
    let loaded = await VoxelWorld.fetchVoxelAssets();
    let validationErr = VoxelWorld.validateVoxelPayload(loaded.manifest, loaded.binBytes);
    if (validationErr) {
      console.warn('[VoxelWorld] Asset mismatch detected, retrying fresh fetch:', validationErr);
      loaded = await VoxelWorld.fetchVoxelAssets(String(Date.now()));
      validationErr = VoxelWorld.validateVoxelPayload(loaded.manifest, loaded.binBytes);
      if (validationErr) {
        throw new Error(`Voxel asset verification failed: ${validationErr}`);
      }
    }
    const { manifest, binBytes } = loaded;

    onProgress?.({ fraction: 0.28, status: 'Meshing voxels...', detail: '' });

    const [meshResult] = await Promise.all([
      decodeAndMeshBucketsInWorkers(
        manifest.shapes,
        binBytes,
        manifest.palette,
        RENDER_CHUNK_SIZE,
        (completed, total) => {
          onProgress?.({
            fraction: 0.28 + 0.66 * (completed / total),
            status: 'Building voxel island...',
            detail: '',
          });
        }
      ),
      rapierReady,
    ]);

    return { manifest, meshResult };
  }

  public finishInitFromPreload(
    bundle: VoxelPreloadBundle,
    onProgress?: (p: LoadProgress) => void
  ): void {
    this.manifest = bundle.manifest;
    this.buildPhysicsWorld();
    this.runtimeWorkers.configurePalettes(this.manifest.palette, BUILD_PALETTE);

    const shapes = this.manifest.shapes;
    const shapeDataList = bundle.meshResult.shapes;

    for (let i = 0; i < shapes.length; i++) {
      const sp = shapes[i];
      const sd = shapeDataList[i];
      const [sx, sy, sz] = sp.dims;

      const cX = Math.ceil(sx / RENDER_CHUNK_SIZE);
      const cY = Math.ceil(sy / RENDER_CHUNK_SIZE);
      const cZ = Math.ceil(sz / RENDER_CHUNK_SIZE);
      const totalChunks = cX * cY * cZ;

      const grp = new THREE.Group();
      grp.name = sp.id;
      grp.position.set(sp.origin[0], sp.origin[1], sp.origin[2]);
      this.staticVoxelsRoot.add(grp);

      const minX = sp.origin[0];
      const minY = sp.origin[1];
      const minZ = sp.origin[2];
      const maxX = minX + sx * sp.voxelSize;
      const maxY = minY + sy * sp.voxelSize;
      const maxZ = minZ + sz * sp.voxelSize;

      const obj: StaticVoxelObject = {
        spec: sp,
        isMirror: false,
        sx,
        sy,
        sz,
        cX,
        cY,
        cZ,
        origin: new THREE.Vector3(minX, minY, minZ),
        voxelSize: sp.voxelSize,
        invVoxelSize: 1 / sp.voxelSize,
        minX,
        minY,
        minZ,
        maxX,
        maxY,
        maxZ,
        originalData: sd.data,
        data: sd.data,
        lazyMirrorSource: null,
        originalSolidCount: sd.totalSolid,
        solidCount: sd.totalSolid,
        originalChunkSolidCount: sd.chunkSolidCount,
        chunkSolidCount: sd.chunkSolidCount,
        group: grp,
        intactMesh: null,
        batchBucketIdx: sd.bucketIdx,
        batchIndexStart: sd.batchIndexStart,
        batchIndexCount: sd.batchIndexCount,
        batchHidden: sd.bucketIdx < 0,
        splitIntoChunks: false,
        splitCursor: 0,
        splitPendingChunks: 0,
        chunkMeshes: new Array<THREE.Mesh | null>(totalChunks).fill(null),
        chunkMeshRevs: new Uint32Array(totalChunks),
        chunkColliders: Array.from({ length: totalChunks }, () => []),
        chunkColliderBuilt: new Uint8Array(totalChunks),
        chunkColliderLastUsed: new Float32Array(totalChunks),
        dirtyChunks: new Set<number>(),
        modified: false,
        editVersion: 0,
        bfsInFlight: false,
        needsConnectivity: false,
        connectivityCooldown: 0,
        lastTriggerPos: new THREE.Vector3(),
        lastTriggerSpeed: 12,
        worldBBoxMin: new THREE.Vector3(minX, minY, minZ),
        worldBBoxMax: new THREE.Vector3(maxX, maxY, maxZ),
        solidMinY: 0,
        solidMaxY: sy - 1,
        lastQueryStamp: 0,
        unifiedQueryStamp: 0,
      };

      this.staticObjects.push(obj);
    }

    this.attachWorkerBatches(bundle.meshResult.buckets);
    this.buildSpatialIndex();
    this.unifiedGrid.rebuildStaticIndex(this.staticObjects);
    onProgress?.({ fraction: 1.0, status: 'Ready', detail: '' });
  }

  public async loadAndInit(
    onProgress: (p: LoadProgress) => void,
    loadHDR: (url: string) => Promise<void>
  ): Promise<void> {
    const [bundle] = await Promise.all([
      VoxelWorld.startBackgroundPreload(onProgress),
      loadHDR(ASSET_MANIFEST.assets.skyHdr),
    ]);
    this.finishInitFromPreload(bundle, onProgress);
  }

  private attachWorkerBatches(workerBuckets: WorkerMeshedBucket[]): void {
    for (let i = 0; i < workerBuckets.length; i++) {
      const wb = workerBuckets[i];
      const b = wb.bucketIdx;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(wb.positions, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(wb.normals, 3, true));
      geo.setAttribute('color', new THREE.BufferAttribute(wb.colors, 3, true));
      const indexAttr = new THREE.BufferAttribute(wb.indices, 1);
      geo.setIndex(indexAttr);

      const minV = new THREE.Vector3(wb.bboxMin[0], wb.bboxMin[1], wb.bboxMin[2]);
      const maxV = new THREE.Vector3(wb.bboxMax[0], wb.bboxMax[1], wb.bboxMax[2]);
      geo.boundingBox = new THREE.Box3(minV, maxV);
      const center = new THREE.Vector3().addVectors(minV, maxV).multiplyScalar(0.5);
      geo.boundingSphere = new THREE.Sphere(center, center.distanceTo(maxV));

      const mesh = new THREE.Mesh(geo, this.sharedVoxelMat);
      mesh.name = `StaticBatch_${b}`;
      mesh.castShadow = wb.castShadow;
      mesh.receiveShadow = true;
      this.staticIntactGroup.add(mesh);

      this.batchBuckets[b] = {
        castShadow: wb.castShadow,
        mesh,
        geometry: geo,
        indexAttr,
        indexArray: wb.indices,
        originalIndices: null,
        dirty: false,
        dirtyMin: wb.indexCount,
        dirtyMax: 0,
        mirrorMesh: null,
        mirrorGeometry: null,
        mirrorIndexAttr: null,
        mirrorIndexArray: null,
        mirrorOriginalIndices: null,
        mirrorDirty: false,
        mirrorDirtyMin: wb.indexCount,
        mirrorDirtyMax: 0,
      };
    }
  }

  private prepareMirrorBatchBucket(b: number): void {
    const bucket = this.batchBuckets[b];
    if (!bucket) return;

    if (!bucket.mirrorGeometry) {
      const srcOrig = bucket.originalIndices ?? bucket.indexArray;
      const len = srcOrig.length;
      const mirrorOrig = new Uint32Array(len);
      for (let k = 0; k + 2 < len; k += 3) {
        mirrorOrig[k] = srcOrig[k];
        mirrorOrig[k + 1] = srcOrig[k + 2];
        mirrorOrig[k + 2] = srcOrig[k + 1];
      }
      const mirrorIdxArr = mirrorOrig.slice();
      const mGeo = new THREE.BufferGeometry();
      mGeo.setAttribute('position', bucket.geometry.getAttribute('position'));
      mGeo.setAttribute('normal', bucket.geometry.getAttribute('normal'));
      mGeo.setAttribute('color', bucket.geometry.getAttribute('color'));
      const mIdxAttr = new THREE.BufferAttribute(mirrorIdxArr, 1);
      mGeo.setIndex(mIdxAttr);
      if (bucket.geometry.boundingBox) {
        mGeo.boundingBox = bucket.geometry.boundingBox.clone();
      }
      if (bucket.geometry.boundingSphere) {
        mGeo.boundingSphere = bucket.geometry.boundingSphere.clone();
      }

      const mMesh = new THREE.Mesh(mGeo, this.mirrorVoxelMat);
      mMesh.name = `MirrorBatch_${b}`;
      mMesh.castShadow = bucket.castShadow;
      mMesh.receiveShadow = true;
      this.mirrorIntactGroup.add(mMesh);

      bucket.mirrorMesh = mMesh;
      bucket.mirrorGeometry = mGeo;
      bucket.mirrorIndexAttr = mIdxAttr;
      bucket.mirrorIndexArray = mirrorIdxArr;
      bucket.mirrorOriginalIndices = mirrorOrig;
      bucket.mirrorDirty = false;
      bucket.mirrorDirtyMin = len;
      bucket.mirrorDirtyMax = 0;
    } else if (bucket.mirrorIndexArray && bucket.mirrorOriginalIndices && bucket.mirrorIndexAttr) {
      bucket.mirrorIndexArray.set(bucket.mirrorOriginalIndices);
      bucket.mirrorIndexAttr.clearUpdateRanges();
      bucket.mirrorIndexAttr.needsUpdate = true;
      bucket.mirrorDirty = false;
      bucket.mirrorDirtyMin = bucket.mirrorIndexArray.length;
      bucket.mirrorDirtyMax = 0;
      if (bucket.mirrorMesh) bucket.mirrorMesh.visible = true;
    }
  }

  public stepMirrorBatchPreparation(): void {
    while (this.mirrorBatchPrepCursor < SPATIAL_BUCKET_COUNT) {
      const b = this.mirrorBatchPrepCursor++;
      if (this.batchBuckets[b]) {
        this.prepareMirrorBatchBucket(b);
        return;
      }
    }
  }

  public ensureAllMirrorBatchesReady(): void {
    while (this.mirrorBatchPrepCursor < SPATIAL_BUCKET_COUNT) {
      const b = this.mirrorBatchPrepCursor++;
      if (this.batchBuckets[b]) {
        this.prepareMirrorBatchBucket(b);
      }
    }
  }

  private hideObjectInBatch(obj: StaticVoxelObject): void {
    if (obj.batchHidden || obj.batchBucketIdx < 0 || obj.batchIndexCount === 0) return;
    const bucket = this.batchBuckets[obj.batchBucketIdx];
    obj.batchHidden = true;
    if (!bucket) return;

    const start = obj.batchIndexStart;
    const end = start + obj.batchIndexCount;
    if (obj.isMirror) {
      if (!bucket.mirrorIndexArray) return;
      bucket.mirrorIndexArray.fill(0, start, end);
      bucket.mirrorDirty = true;
      if (start < bucket.mirrorDirtyMin) bucket.mirrorDirtyMin = start;
      if (end > bucket.mirrorDirtyMax) bucket.mirrorDirtyMax = end;
    } else {
      if (bucket.originalIndices === null) {
        bucket.originalIndices = bucket.indexArray.slice();
      }
      bucket.indexArray.fill(0, start, end);
      bucket.dirty = true;
      if (start < bucket.dirtyMin) bucket.dirtyMin = start;
      if (end > bucket.dirtyMax) bucket.dirtyMax = end;
    }
  }

  private flushDirtyBatches(): void {
    for (let b = 0; b < SPATIAL_BUCKET_COUNT; b++) {
      const bucket = this.batchBuckets[b];
      if (!bucket) continue;
      if (bucket.dirty && bucket.dirtyMax > bucket.dirtyMin) {
        bucket.indexAttr.addUpdateRange(bucket.dirtyMin, bucket.dirtyMax - bucket.dirtyMin);
        bucket.indexAttr.needsUpdate = true;
        bucket.dirty = false;
        bucket.dirtyMin = bucket.indexArray.length;
        bucket.dirtyMax = 0;
      }
      if (bucket.mirrorDirty && bucket.mirrorIndexAttr && bucket.mirrorIndexArray && bucket.mirrorDirtyMax > bucket.mirrorDirtyMin) {
        bucket.mirrorIndexAttr.addUpdateRange(bucket.mirrorDirtyMin, bucket.mirrorDirtyMax - bucket.mirrorDirtyMin);
        bucket.mirrorIndexAttr.needsUpdate = true;
        bucket.mirrorDirty = false;
        bucket.mirrorDirtyMin = bucket.mirrorIndexArray.length;
        bucket.mirrorDirtyMax = 0;
      }
    }
  }

  private ensureMirrorDataMaterialized(obj: StaticVoxelObject): void {
    if (!obj.lazyMirrorSource) return;
    obj.data = flipVoxelGridY(obj.lazyMirrorSource, obj.sx, obj.sy, obj.sz);
    obj.originalData = EMPTY_UINT8;
    obj.chunkSolidCount = computeChunkSolidCounts(obj.data, obj.sx, obj.sy, obj.sz, obj.cX, obj.cY, obj.cZ);
    obj.lazyMirrorSource = null;
  }

  private ensureMutableData(obj: StaticVoxelObject): void {
    if (obj.lazyMirrorSource) {
      this.ensureMirrorDataMaterialized(obj);
      return;
    }
    if (!obj.isMirror && obj.data === obj.originalData) {
      obj.data = obj.originalData.slice();
      obj.chunkSolidCount = obj.originalChunkSolidCount.slice();
    }
  }

  private buildPhysicsWorld(): void {
    this.world = new RAPIER.World({ x: 0, y: -23.5, z: 0 });
    this.islandBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 0, 0));

    // Pre-warm Rapier WASM contact solver + broadphase pipeline so first gameplay impact never stalls.
    const warmFloor = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -9000, 0));
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(2, 0.5, 2), warmFloor);
    const warmDyn = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, -8999.2, 0));
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5), warmDyn);
    this.world.timestep = 1 / 60;
    this.world.step();
    this.world.removeRigidBody(warmDyn);
    this.world.removeRigidBody(warmFloor);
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

  private forEachInGridXZ(
    cells: StaticVoxelObject[][],
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    fn: (obj: StaticVoxelObject) => void
  ): void {
    if (cells.length === 0) return;
    const gx0 = Math.max(0, Math.floor((minX - this.gridMinX) / SPATIAL_CELL_SIZE));
    const gx1 = Math.min(this.gridW - 1, Math.floor((maxX - this.gridMinX) / SPATIAL_CELL_SIZE));
    const gz0 = Math.max(0, Math.floor((minZ - this.gridMinZ) / SPATIAL_CELL_SIZE));
    const gz1 = Math.min(this.gridH - 1, Math.floor((maxZ - this.gridMinZ) / SPATIAL_CELL_SIZE));
    if (gx0 > gx1 || gz0 > gz1) return;

    const stamp = ++this.queryStamp;
    for (let gz = gz0; gz <= gz1; gz++) {
      const row = gz * this.gridW;
      for (let gx = gx0; gx <= gx1; gx++) {
        const cell = cells[row + gx];
        for (let i = 0; i < cell.length; i++) {
          const obj = cell[i];
          if (obj.lastQueryStamp === stamp) continue;
          obj.lastQueryStamp = stamp;
          fn(obj);
        }
      }
    }
  }

  private worldToMirrorLocal(wx: number, wy: number, wz: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(wx - this.mirrorPos.x, wy - this.mirrorPos.y, wz - this.mirrorPos.z).applyQuaternion(this.invMirrorQuat);
  }

  private mirrorLocalToWorld(lx: number, ly: number, lz: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(lx, ly, lz).applyQuaternion(this.mirrorQuat).add(this.mirrorPos);
  }

  public isMirrorIslandActive(): boolean {
    return this.mirrorActive;
  }

  public isZeroGravityActive(): boolean {
    return this.zeroGravityActive;
  }

  public setZeroGravity(enabled: boolean): void {
    this.zeroGravityActive = enabled;
    this.world.gravity = enabled ? { x: 0, y: 0, z: 0 } : { x: 0, y: -23.5, z: 0 };
    this.debris.setZeroGravityMode(enabled);
    this.onZeroGravityChange?.(enabled);
    if (enabled) {
      for (const dyn of this.dynamicBodies.values()) {
        if (dyn.removed) continue;
        dyn.body.setLinearDamping(0.45);
        dyn.body.setAngularDamping(0.14);
        dyn.body.wakeUp();
      }
    }
  }

  private eraseStaticObjectCompletely(obj: StaticVoxelObject): void {
    obj.lazyMirrorSource = null;
    obj.data = EMPTY_UINT8;
    obj.solidCount = 0;
    obj.chunkSolidCount = EMPTY_UINT32;
    obj.solidMinY = 1;
    obj.solidMaxY = 0;
    obj.modified = true;
    obj.editVersion++;
    obj.bfsInFlight = false;
    obj.splitPendingChunks = 0;
    obj.needsConnectivity = false;
    obj.dirtyChunks.clear();
    this.pendingRemeshObjs.delete(obj);
    this.pendingConnectivityObjs.delete(obj);

    this.hideObjectInBatch(obj);

    if (obj.intactMesh) {
      obj.group.remove(obj.intactMesh);
      obj.intactMesh.geometry.dispose();
      obj.intactMesh = null;
    }
    for (let i = 0; i < obj.chunkMeshes.length; i++) {
      const m = obj.chunkMeshes[i];
      if (m) {
        obj.group.remove(m);
        m.geometry.dispose();
        obj.chunkMeshes[i] = null;
      }
      if (obj.chunkColliderBuilt[i] !== 0) {
        this.removeSubChunkColliders(obj, i);
      }
    }
  }

  private extractShatterChunkFromObject(
    obj: StaticVoxelObject,
    rxVox: number,
    ryVox: number,
    rzVox: number
  ): boolean {
    if (obj.solidMinY > obj.solidMaxY || obj.solidCount === 0) return false;
    const lazySrc = obj.lazyMirrorSource;
    const buf = lazySrc ?? obj.data;
    const sy1 = obj.sy - 1;
    const strideY = obj.sz;
    const strideX = obj.sy * obj.sz;

    let seedX = -1, seedY = -1, seedZ = -1;
    const ySpan = Math.max(1, obj.solidMaxY - obj.solidMinY + 1);
    for (let attempt = 0; attempt < 28; attempt++) {
      const tx = Math.floor(Math.random() * obj.sx);
      const ty = obj.solidMinY + Math.floor(Math.random() * ySpan);
      const tz = Math.floor(Math.random() * obj.sz);
      const readY = lazySrc ? sy1 - ty : ty;
      if (buf[tx * strideX + readY * strideY + tz] !== 0) {
        seedX = tx;
        seedY = ty;
        seedZ = tz;
        break;
      }
    }
    if (seedX < 0) return false;

    const x0 = Math.max(0, seedX - rxVox);
    const x1 = Math.min(obj.sx - 1, seedX + rxVox);
    const y0 = Math.max(0, seedY - ryVox);
    const y1 = Math.min(obj.sy - 1, seedY + ryVox);
    const z0 = Math.max(0, seedZ - rzVox);
    const z1 = Math.min(obj.sz - 1, seedZ + rzVox);

    const dxLen = x1 - x0 + 1;
    const dyLen = y1 - y0 + 1;
    const dzLen = z1 - z0 + 1;
    const subData = new Uint8Array(dxLen * dyLen * dzLen);
    const subStrideY = dzLen;
    const subStrideX = dyLen * dzLen;
    const invRx = 1 / Math.max(1, rxVox);
    const invRy = 1 / Math.max(1, ryVox);
    const invRz = 1 / Math.max(1, rzVox);

    let solidCount = 0;
    let bMinX = dxLen, bMinY = dyLen, bMinZ = dzLen;
    let bMaxX = -1, bMaxY = -1, bMaxZ = -1;

    for (let x = x0; x <= x1; x++) {
      const nx = (x - seedX) * invRx;
      const xOff = x * strideX;
      for (let y = y0; y <= y1; y++) {
        const ny = (y - seedY) * invRy;
        const readY = lazySrc ? sy1 - y : y;
        const xyOff = xOff + readY * strideY;
        for (let z = z0; z <= z1; z++) {
          const idx = xyOff + z;
          const pid = buf[idx];
          if (pid === 0) continue;
          const nz = (z - seedZ) * invRz;
          const d2 = nx * nx + ny * ny + nz * nz;
          if (d2 > 1.32) continue;
          if (d2 > 0.5184) {
            const lim = 0.72 + 0.42 * hash3(x, y, z);
            if (d2 > lim * lim) continue;
          }

          const lx = x - x0;
          const ly = y - y0;
          const lz = z - z0;
          subData[lx * subStrideX + ly * subStrideY + lz] = pid;
          if (!lazySrc && obj.data !== obj.originalData) obj.data[idx] = 0;
          solidCount++;
          if (lx < bMinX) bMinX = lx;
          if (lx > bMaxX) bMaxX = lx;
          if (ly < bMinY) bMinY = ly;
          if (ly > bMaxY) bMaxY = ly;
          if (lz < bMinZ) bMinZ = lz;
          if (lz > bMaxZ) bMaxZ = lz;
        }
      }
    }

    if (solidCount < 14 || bMaxX < bMinX) return false;

    const ix = bMaxX - bMinX + 1;
    const iy = bMaxY - bMinY + 1;
    const iz = bMaxZ - bMinZ + 1;
    const tightData = new Uint8Array(ix * iy * iz);
    const tStrideY = iz;
    const tStrideX = iy * iz;
    for (let x = bMinX; x <= bMaxX; x++) {
      for (let y = bMinY; y <= bMaxY; y++) {
        const srcRow = x * subStrideX + y * subStrideY;
        const dstRow = (x - bMinX) * tStrideX + (y - bMinY) * tStrideY;
        for (let z = bMinZ; z <= bMaxZ; z++) {
          tightData[dstRow + (z - bMinZ)] = subData[srcRow + z];
        }
      }
    }

    const vs = obj.voxelSize;
    const localOrigin = new THREE.Vector3(
      obj.origin.x + (x0 + bMinX) * vs,
      obj.origin.y + (y0 + bMinY) * vs,
      obj.origin.z + (z0 + bMinZ) * vs
    );
    const worldOrigin = obj.isMirror
      ? this.mirrorLocalToWorld(localOrigin.x, localOrigin.y, localOrigin.z, new THREE.Vector3())
      : localOrigin;
    const spawnQuat = obj.isMirror ? this.mirrorQuat.clone() : new THREE.Quaternion();

    const radial = new THREE.Vector3(worldOrigin.x, 0, worldOrigin.z);
    const rLen = radial.length();
    if (rLen > 1) radial.divideScalar(rLen);
    else radial.set(Math.random() - 0.5, 0, Math.random() - 0.5).normalize();

    const outSpd = 6.5 + Math.random() * 14.0;
    const vertSpd = (obj.isMirror ? 3.5 : -2.5) + (Math.random() - 0.45) * 14.0;
    const initVel = new THREE.Vector3(
      radial.x * outSpd + (Math.random() - 0.5) * 6.0,
      vertSpd,
      radial.z * outSpd + (Math.random() - 0.5) * 6.0
    );

    const island: DetachedVoxelIsland = {
      dims: [ix, iy, iz],
      localOrigin: [x0 + bMinX, y0 + bMinY, z0 + bMinZ],
      data: tightData,
      solidCount,
    };

    this.spawnDynamicVoxelIsland(island, worldOrigin, spawnQuat, vs, initVel, undefined, {
      singleCollider: true,
      zeroG: true,
    });
    return true;
  }

  private scatterVoxelsFromObjectIntoZeroG(obj: StaticVoxelObject, count: number): void {
    if (obj.solidMinY > obj.solidMaxY || obj.solidCount === 0) return;
    const lazySrc = obj.lazyMirrorSource;
    const buf = lazySrc ?? obj.data;
    const sy1 = obj.sy - 1;
    const strideY = obj.sz;
    const strideX = obj.sy * obj.sz;
    const vs = obj.voxelSize;
    const ySpan = Math.max(1, obj.solidMaxY - obj.solidMinY + 1);
    let spawned = 0;

    for (let tries = 0; tries < count * 5 && spawned < count; tries++) {
      const rx = Math.floor(Math.random() * obj.sx);
      const ry = obj.solidMinY + Math.floor(Math.random() * ySpan);
      const rz = Math.floor(Math.random() * obj.sz);
      const readY = lazySrc ? sy1 - ry : ry;
      const pid = buf[rx * strideX + readY * strideY + rz];
      if (pid === 0) continue;

      const pal = this.manifest.palette[pid] ?? [165, 160, 152, 0];
      const lx = obj.origin.x + (rx + 0.5) * vs;
      const ly = obj.origin.y + (ry + 0.5) * vs;
      const lz = obj.origin.z + (rz + 0.5) * vs;
      let wx = lx, wy = ly, wz = lz;
      if (obj.isMirror) {
        this.mirrorLocalToWorld(lx, ly, lz, this.tmpWorld);
        wx = this.tmpWorld.x;
        wy = this.tmpWorld.y;
        wz = this.tmpWorld.z;
      }
      const rLen = Math.hypot(wx, wz);
      const nx = rLen > 1 ? wx / rLen : Math.cos(tries);
      const nz = rLen > 1 ? wz / rLen : Math.sin(tries);
      const spd = 8.0 + Math.random() * 18.0;
      this.debris.spawnVoxel(
        wx, wy, wz,
        nx * spd + (Math.random() - 0.5) * 9.0,
        (obj.isMirror ? 4.0 : -3.0) + (Math.random() - 0.45) * 16.0,
        nz * spd + (Math.random() - 0.5) * 9.0,
        Math.min(1.45, vs * (obj.spec.isTerrain ? 0.72 : 1.15)),
        pal[0], pal[1], pal[2]
      );
      spawned++;
    }
  }

  public beginIncursionTotalShatter(): void {
    if (this.shatterQueueBuilt) return;
    this.shatterQueueBuilt = true;
    this.setZeroGravity(true);

    for (const slot of this.activeColliderSlots) {
      this.removeSubChunkColliders(slot.obj, slot.cIdx);
    }
    this.activeColliderSlots = [];
    this.pendingRemeshObjs.clear();
    this.pendingConnectivityObjs.clear();

    const queue: { obj: StaticVoxelObject; radius: number; stage: number }[] = [];
    const pushObj = (obj: StaticVoxelObject) => {
      if (obj.solidMinY > obj.solidMaxY) return;
      const cx = (obj.worldBBoxMin.x + obj.worldBBoxMax.x) * 0.5;
      const cy = (obj.worldBBoxMin.y + obj.worldBBoxMax.y) * 0.5;
      const cz = (obj.worldBBoxMin.z + obj.worldBBoxMax.z) * 0.5;
      if (obj.isMirror) {
        this.mirrorLocalToWorld(cx, cy, cz, this.tmpWorld);
      } else {
        this.tmpWorld.set(cx, cy, cz);
      }
      const ang = Math.atan2(this.tmpWorld.z, this.tmpWorld.x);
      const faultJitter = Math.sin(ang * 5.0) * 26.0 + Math.cos(ang * 3.0) * 16.0;
      const radius = Math.max(0, Math.hypot(this.tmpWorld.x, this.tmpWorld.z) + faultJitter);
      queue.push({ obj, radius, stage: 0 });
    };

    for (const s of this.staticObjects) pushObj(s);
    for (const m of this.mirrorObjects) pushObj(m);
    queue.sort((a, b) => a.radius - b.radius);
    this.shatterQueue = queue;
  }

  public stepIncursionTotalShatter(waveRadius: number): boolean {
    if (!this.shatterQueueBuilt) return false;
    if (this.shatterQueue.length === 0) {
      if (this.mirrorActive) {
        this.destroyIncursionMirrorIsland();
      }
      return true;
    }

    const tStart = performance.now();
    const budgetMs = 6.0;
    let processed = 0;

    while (this.shatterQueue.length > 0 && processed < 8 && performance.now() - tStart < budgetMs) {
      const head = this.shatterQueue[0];
      if (head.radius > waveRadius) break;
      this.shatterQueue.shift();

      const obj = head.obj;
      const isTerr = obj.spec.isTerrain;
      const wantChunk = this.dynamicBodies.size < 250 || Math.random() < 0.28;
      if (wantChunk) {
        const chunksToPop = obj.sx * obj.sy * obj.sz > 220000 ? 2 : 1;
        for (let k = 0; k < chunksToPop; k++) {
          const rx = isTerr ? 3 + Math.floor(Math.random() * 4) : 4 + Math.floor(Math.random() * 5);
          const ry = isTerr ? 3 + Math.floor(Math.random() * 3) : 4 + Math.floor(Math.random() * 4);
          const rz = isTerr ? 3 + Math.floor(Math.random() * 4) : 4 + Math.floor(Math.random() * 5);
          this.extractShatterChunkFromObject(obj, rx, ry, rz);
        }
      }

      this.scatterVoxelsFromObjectIntoZeroG(obj, isTerr ? 24 : 16);

      if (Math.random() < 0.35) {
        const cx = (obj.worldBBoxMin.x + obj.worldBBoxMax.x) * 0.5;
        const cy = (obj.worldBBoxMin.y + obj.worldBBoxMax.y) * 0.5;
        const cz = (obj.worldBBoxMin.z + obj.worldBBoxMax.z) * 0.5;
        const pt = obj.isMirror
          ? this.mirrorLocalToWorld(cx, cy, cz, new THREE.Vector3())
          : new THREE.Vector3(cx, cy, cz);
        this.debris.burstSmokeFire(pt, 3, isTerr ? 16 : 9, 0.12);
      }

      this.eraseStaticObjectCompletely(obj);
      processed++;
    }

    this.flushDirtyBatches();

    if (this.shatterQueue.length === 0) {
      this.destroyIncursionMirrorIsland();
      return true;
    }
    return false;
  }

  public getRemainingIntactStaticCount(): number {
    let count = 0;
    for (const s of this.staticObjects) {
      if (!s.batchHidden || s.intactMesh || s.chunkMeshes.some((m) => m !== null)) count++;
    }
    for (const m of this.mirrorObjects) {
      if (!m.batchHidden || m.intactMesh || m.chunkMeshes.some((c) => c !== null)) count++;
    }
    return count;
  }

  public spawnIncursionMirrorIsland(portalY: number, startPos: THREE.Vector3, quat: THREE.Quaternion): void {
    this.destroyIncursionMirrorIsland();

    this.mirrorClipY = portalY;
    this.mirrorClipPlane.set(new THREE.Vector3(0, -1, 0), portalY);
    this.mirrorClipActive = true;
    this.mirrorClipGroup.enabled = true;

    this.mirrorBatchPrepCursor = 0;

    this.mirrorSpatialCells = Array.from({ length: this.gridW * this.gridH }, () => []);
    this.mirrorIslandBody = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed()
        .setTranslation(startPos.x, startPos.y, startPos.z)
        .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
    );

    for (let i = 0; i < this.staticObjects.length; i++) {
      const src = this.staticObjects[i];
      const sp = src.spec;
      const sx = src.sx;
      const sy = src.sy;
      const sz = src.sz;
      const vs = src.voxelSize;
      const heightM = sy * vs;
      const originY = -(src.origin.y + heightM);
      const totalChunks = src.cX * src.cY * src.cZ;

      const grp = new THREE.Group();
      grp.name = `Mirror_${sp.id}`;
      grp.position.set(src.origin.x, originY, src.origin.z);
      this.mirrorVoxelsRoot.add(grp);

      const minX = src.origin.x;
      const minY = originY;
      const minZ = src.origin.z;
      const maxX = minX + sx * vs;
      const maxY = minY + heightM;
      const maxZ = minZ + sz * vs;

      const mObj: StaticVoxelObject = {
        spec: sp,
        isMirror: true,
        sx,
        sy,
        sz,
        cX: src.cX,
        cY: src.cY,
        cZ: src.cZ,
        origin: new THREE.Vector3(minX, minY, minZ),
        voxelSize: vs,
        invVoxelSize: src.invVoxelSize,
        minX,
        minY,
        minZ,
        maxX,
        maxY,
        maxZ,
        originalData: EMPTY_UINT8,
        data: EMPTY_UINT8,
        lazyMirrorSource: src.originalData,
        originalSolidCount: src.originalSolidCount,
        solidCount: src.originalSolidCount,
        originalChunkSolidCount: EMPTY_UINT32,
        chunkSolidCount: EMPTY_UINT32,
        group: grp,
        intactMesh: null,
        batchBucketIdx: src.batchBucketIdx,
        batchIndexStart: src.batchIndexStart,
        batchIndexCount: src.batchIndexCount,
        batchHidden: src.batchBucketIdx < 0,
        splitIntoChunks: false,
        splitCursor: 0,
        splitPendingChunks: 0,
        chunkMeshes: new Array<THREE.Mesh | null>(totalChunks).fill(null),
        chunkMeshRevs: new Uint32Array(totalChunks),
        chunkColliders: Array.from({ length: totalChunks }, () => []),
        chunkColliderBuilt: new Uint8Array(totalChunks),
        chunkColliderLastUsed: new Float32Array(totalChunks),
        dirtyChunks: new Set<number>(),
        modified: false,
        editVersion: 0,
        bfsInFlight: false,
        needsConnectivity: false,
        connectivityCooldown: 0,
        lastTriggerPos: new THREE.Vector3(),
        lastTriggerSpeed: 12,
        worldBBoxMin: new THREE.Vector3(minX, minY, minZ),
        worldBBoxMax: new THREE.Vector3(maxX, maxY, maxZ),
        solidMinY: 0,
        solidMaxY: sy - 1,
        lastQueryStamp: 0,
        unifiedQueryStamp: 0,
      };

      this.mirrorObjects.push(mObj);

      const gx0 = Math.max(0, Math.floor((minX - this.gridMinX) / SPATIAL_CELL_SIZE));
      const gx1 = Math.min(this.gridW - 1, Math.floor((maxX - this.gridMinX) / SPATIAL_CELL_SIZE));
      const gz0 = Math.max(0, Math.floor((minZ - this.gridMinZ) / SPATIAL_CELL_SIZE));
      const gz1 = Math.min(this.gridH - 1, Math.floor((maxZ - this.gridMinZ) / SPATIAL_CELL_SIZE));
      for (let gz = gz0; gz <= gz1; gz++) {
        const row = gz * this.gridW;
        for (let gx = gx0; gx <= gx1; gx++) {
          this.mirrorSpatialCells[row + gx].push(mObj);
        }
      }
    }

    this.collisionCursor = 0;
    this.antiGravPluckTimer = 0;
    this.incursionNpcBlastTimer = 0;
    this.incursionStats = {
      totalContactVoxelsCarved: 0,
      mainVoxelsCrushed: 0,
      mirrorVoxelsCrushed: 0,
      userVoxelsCrushed: 0,
      activeOverlapPairs: 0,
      collisionTicks: 0,
    };
    this.mirrorActive = true;
    this.mirrorSettled = false;
    this.mirrorIslandRoot.visible = true;
    this.setMirrorIslandPose(startPos, quat, true);
  }

  public setMirrorIslandPose(pos: THREE.Vector3, quat: THREE.Quaternion, clipActive: boolean, settled = false): void {
    if (!this.mirrorActive) return;
    this.mirrorPos.copy(pos);
    this.mirrorQuat.copy(quat);
    this.invMirrorQuat.copy(quat).invert();
    this.mirrorSettled = settled;

    this.mirrorIslandRoot.position.copy(pos);
    this.mirrorIslandRoot.quaternion.copy(quat);
    this.mirrorPoseDirty = true;

    if (this.mirrorIslandBody) {
      this.mirrorIslandBody.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
      this.mirrorIslandBody.setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w }, true);
    }

    if (this.mirrorClipActive !== clipActive) {
      this.mirrorClipActive = clipActive;
      this.mirrorClipGroup.enabled = clipActive;
    }
  }

  public destroyIncursionMirrorIsland(): void {
    if (!this.mirrorActive && this.mirrorObjects.length === 0) return;

    for (let i = this.activeColliderSlots.length - 1; i >= 0; i--) {
      const slot = this.activeColliderSlots[i];
      if (slot.obj.isMirror) {
        this.removeSubChunkColliders(slot.obj, slot.cIdx);
        this.activeColliderSlots.splice(i, 1);
      }
    }

    if (this.mirrorIslandBody) {
      this.world.removeRigidBody(this.mirrorIslandBody);
      this.mirrorIslandBody = null;
    }

    for (const mObj of this.mirrorObjects) {
      mObj.solidCount = 0;
      mObj.editVersion++;
      mObj.bfsInFlight = false;
      mObj.splitPendingChunks = 0;
      this.pendingRemeshObjs.delete(mObj);
      this.pendingConnectivityObjs.delete(mObj);
      if (mObj.intactMesh) {
        mObj.group.remove(mObj.intactMesh);
        mObj.intactMesh.geometry.dispose();
        mObj.intactMesh = null;
      }
      for (let i = 0; i < mObj.chunkMeshes.length; i++) {
        const cm = mObj.chunkMeshes[i];
        if (cm) {
          mObj.group.remove(cm);
          cm.geometry.dispose();
          mObj.chunkMeshes[i] = null;
        }
      }
      this.mirrorVoxelsRoot.remove(mObj.group);
    }

    for (let b = 0; b < SPATIAL_BUCKET_COUNT; b++) {
      const bucket = this.batchBuckets[b];
      if (bucket?.mirrorMesh) bucket.mirrorMesh.visible = false;
    }

    this.mirrorObjects = [];
    this.mirrorSpatialCells = [];
    this.mirrorBatchPrepCursor = SPATIAL_BUCKET_COUNT;
    this.mirrorActive = false;
    this.mirrorSettled = false;
    this.mirrorClipActive = false;
    this.mirrorClipGroup.enabled = false;
    this.mirrorIslandRoot.visible = false;
  }

  private trimObjectSolidYBounds(obj: StaticVoxelObject): void {
    if (obj.lazyMirrorSource) return;
    if (obj.solidCount <= 0) {
      obj.solidMinY = 1;
      obj.solidMaxY = 0;
      return;
    }
    const strideY = obj.sz;
    const strideX = obj.sy * obj.sz;
    while (obj.solidMaxY >= obj.solidMinY) {
      const y = obj.solidMaxY;
      let any = false;
      scanTop: for (let x = 0; x < obj.sx; x++) {
        const off = x * strideX + y * strideY;
        for (let z = 0; z < obj.sz; z++) {
          if (obj.data[off + z] !== 0) {
            any = true;
            break scanTop;
          }
        }
      }
      if (any) break;
      obj.solidMaxY--;
    }
    while (obj.solidMinY <= obj.solidMaxY) {
      const y = obj.solidMinY;
      let any = false;
      scanBot: for (let x = 0; x < obj.sx; x++) {
        const off = x * strideX + y * strideY;
        for (let z = 0; z < obj.sz; z++) {
          if (obj.data[off + z] !== 0) {
            any = true;
            break scanBot;
          }
        }
      }
      if (any) break;
      obj.solidMinY++;
    }
  }

  private getObjectActiveWorldAABB(obj: StaticVoxelObject, outMin: THREE.Vector3, outMax: THREE.Vector3): boolean {
    if (obj.solidMinY > obj.solidMaxY) return false;
    const minY = obj.origin.y + obj.solidMinY * obj.voxelSize;
    const maxY = obj.origin.y + (obj.solidMaxY + 1) * obj.voxelSize;
    if (!obj.isMirror) {
      outMin.set(obj.worldBBoxMin.x, minY, obj.worldBBoxMin.z);
      outMax.set(obj.worldBBoxMax.x, maxY, obj.worldBBoxMax.z);
      return true;
    }
    let mwMinX = Infinity, mwMinY = Infinity, mwMinZ = Infinity;
    let mwMaxX = -Infinity, mwMaxY = -Infinity, mwMaxZ = -Infinity;
    for (let cx = 0; cx < 2; cx++) {
      const lx = cx === 0 ? obj.worldBBoxMin.x : obj.worldBBoxMax.x;
      for (let cy = 0; cy < 2; cy++) {
        const ly = cy === 0 ? minY : maxY;
        for (let cz = 0; cz < 2; cz++) {
          const lz = cz === 0 ? obj.worldBBoxMin.z : obj.worldBBoxMax.z;
          this.mirrorLocalToWorld(lx, ly, lz, this.tmpCorner);
          if (this.tmpCorner.x < mwMinX) mwMinX = this.tmpCorner.x;
          if (this.tmpCorner.x > mwMaxX) mwMaxX = this.tmpCorner.x;
          if (this.tmpCorner.y < mwMinY) mwMinY = this.tmpCorner.y;
          if (this.tmpCorner.y > mwMaxY) mwMaxY = this.tmpCorner.y;
          if (this.tmpCorner.z < mwMinZ) mwMinZ = this.tmpCorner.z;
          if (this.tmpCorner.z > mwMaxZ) mwMaxZ = this.tmpCorner.z;
        }
      }
    }
    outMin.set(mwMinX, mwMinY, mwMinZ);
    outMax.set(mwMaxX, mwMaxY, mwMaxZ);
    return true;
  }

  private isShallowTerrainCrust(obj: StaticVoxelObject, vy: number): boolean {
    const localY = obj.origin.y + (vy + 0.5) * obj.voxelSize;
    if (obj.isMirror) {
      return localY <= 2.6;
    }
    return localY >= -2.6;
  }

  private crushOverlappingPair(
    mObj: StaticVoxelObject,
    sObj: StaticVoxelObject,
    ox0: number, oy0: number, oz0: number,
    ox1: number, oy1: number, oz1: number,
    debrisBudget: { remaining: number; dustRemaining: number },
    tDeadline: number
  ): number {
    const fineIsMain = !sObj.spec.isTerrain && mObj.spec.isTerrain
      ? true
      : sObj.spec.isTerrain && !mObj.spec.isTerrain
      ? false
      : sObj.voxelSize <= mObj.voxelSize;

    const fine = fineIsMain ? sObj : mObj;
    const other = fineIsMain ? mObj : sObj;
    if (fine.solidCount <= 0 || other.solidCount <= 0) return 0;

    let fMinX = Infinity, fMinY = Infinity, fMinZ = Infinity;
    let fMaxX = -Infinity, fMaxY = -Infinity, fMaxZ = -Infinity;
    if (!fine.isMirror) {
      fMinX = ox0; fMaxX = ox1;
      fMinY = oy0; fMaxY = oy1;
      fMinZ = oz0; fMaxZ = oz1;
    } else {
      for (let ix = 0; ix < 2; ix++) {
        const wx = ix === 0 ? ox0 : ox1;
        for (let iy = 0; iy < 2; iy++) {
          const wy = iy === 0 ? oy0 : oy1;
          for (let iz = 0; iz < 2; iz++) {
            const wz = iz === 0 ? oz0 : oz1;
            this.worldToMirrorLocal(wx, wy, wz, this.tmpCorner);
            if (this.tmpCorner.x < fMinX) fMinX = this.tmpCorner.x;
            if (this.tmpCorner.x > fMaxX) fMaxX = this.tmpCorner.x;
            if (this.tmpCorner.y < fMinY) fMinY = this.tmpCorner.y;
            if (this.tmpCorner.y > fMaxY) fMaxY = this.tmpCorner.y;
            if (this.tmpCorner.z < fMinZ) fMinZ = this.tmpCorner.z;
            if (this.tmpCorner.z > fMaxZ) fMaxZ = this.tmpCorner.z;
          }
        }
      }
    }

    const fVs = fine.voxelSize;
    const fInvVs = fine.invVoxelSize;
    const fx0 = Math.max(0, Math.floor((fMinX - fine.minX) * fInvVs));
    const fx1 = Math.min(fine.sx - 1, Math.ceil((fMaxX - fine.minX) * fInvVs));
    const fy0 = Math.max(fine.solidMinY, Math.floor((fMinY - fine.minY) * fInvVs));
    const fy1 = Math.min(fine.solidMaxY, Math.ceil((fMaxY - fine.minY) * fInvVs));
    const fz0 = Math.max(0, Math.floor((fMinZ - fine.minZ) * fInvVs));
    const fz1 = Math.min(fine.sz - 1, Math.ceil((fMaxZ - fine.minZ) * fInvVs));
    if (fx0 > fx1 || fy0 > fy1 || fz0 > fz1) return 0;

    if (fine.lazyMirrorSource) this.ensureMirrorDataMaterialized(fine);
    if (other.lazyMirrorSource) this.ensureMirrorDataMaterialized(other);

    const oVs = other.voxelSize;
    const oInvVs = other.invVoxelSize;
    const mapFineToOther = (lx: number, ly: number, lz: number, out: THREE.Vector3) => {
      if (fine.isMirror) {
        this.mirrorLocalToWorld(lx, ly, lz, out);
      } else {
        this.worldToMirrorLocal(lx, ly, lz, out);
      }
      out.set(
        (out.x - other.minX) * oInvVs,
        (out.y - other.minY) * oInvVs,
        (out.z - other.minZ) * oInvVs
      );
      return out;
    };

    const baseL = this.tmpCrushBase.set(
      fine.minX + (fx0 + 0.5) * fVs,
      fine.minY + (fy0 + 0.5) * fVs,
      fine.minZ + (fz0 + 0.5) * fVs
    );
    const oBase = mapFineToOther(baseL.x, baseL.y, baseL.z, this.tmpCrushOBase);
    const oStepX = mapFineToOther(baseL.x + fVs, baseL.y, baseL.z, this.tmpCrushStepX).sub(oBase);
    const oStepY = mapFineToOther(baseL.x, baseL.y + fVs, baseL.z, this.tmpCrushStepY).sub(oBase);
    const oStepZ = mapFineToOther(baseL.x, baseL.y, baseL.z + fVs, this.tmpCrushStepZ).sub(oBase);

    const fStrideY = fine.sz;
    const fStrideX = fine.sy * fine.sz;
    const oStrideY = other.sz;
    const oStrideX = other.sy * other.sz;
    const oSx = other.sx;
    const oSy = other.sy;
    const oSz = other.sz;
    const bothBuildings = !fine.spec.isTerrain && !other.spec.isTerrain;
    const fineIsBldgOtherTerrain = !fine.spec.isTerrain && other.spec.isTerrain;
    const fineCrushDirY = fine.isMirror ? 1 : -1;
    const otherCrushDirY = other.isMirror ? 1 : -1;

    let carvedFine = 0;
    let carvedOther = 0;
    let sumFx = 0, sumFy = 0, sumFz = 0;
    let sumOx = 0, sumOy = 0, sumOz = 0;
    let fDirtyMinX = fine.sx, fDirtyMinY = fine.sy, fDirtyMinZ = fine.sz;
    let fDirtyMaxX = -1, fDirtyMaxY = -1, fDirtyMaxZ = -1;
    let oDirtyMinX = oSx, oDirtyMinY = oSy, oDirtyMinZ = oSz;
    let oDirtyMaxX = -1, oDirtyMaxY = -1, oDirtyMaxZ = -1;
    const fCy = fine.cY, fCz = fine.cZ;
    const oCy = other.cY, oCz = other.cZ;
    let fData = fine.data;
    let fChunkCounts = fine.chunkSolidCount;
    let oData = other.data;
    let oChunkCounts = other.chunkSolidCount;

    for (let fx = fx0; fx <= fx1; fx++) {
      if (tDeadline > 0 && ((fx - fx0) & 3) === 3 && performance.now() >= tDeadline) break;
      const dfx = fx - fx0;
      const fxOff = fx * fStrideX;
      const fCxOff = (fx >> 5) * fCy;
      const bx = oBase.x + oStepX.x * dfx;
      const by = oBase.y + oStepX.y * dfx;
      const bz = oBase.z + oStepX.z * dfx;

      for (let fy = fy0; fy <= fy1; fy++) {
        const dfy = fy - fy0;
        const fxyOff = fxOff + fy * fStrideY;
        const fCyOff = (fCxOff + (fy >> 5)) * fCz;
        let ox = bx + oStepY.x * dfy;
        let oy = by + oStepY.y * dfy;
        let oz = bz + oStepY.z * dfy;

        for (let fz = fz0; fz <= fz1; fz++) {
          if (fChunkCounts[fCyOff + (fz >> 5)] === 0) {
            const nextFz = Math.min(fz1 + 1, ((fz >> 5) + 1) * RENDER_CHUNK_SIZE);
            const skip = nextFz - fz;
            ox += oStepZ.x * skip;
            oy += oStepZ.y * skip;
            oz += oStepZ.z * skip;
            fz = nextFz - 1;
            continue;
          }
          const fIdx = fxyOff + fz;
          const fPid = fData[fIdx];
          if (fPid !== 0) {
            const oix = Math.floor(ox);
            const oiy = Math.floor(oy);
            const oiz = Math.floor(oz);
            if (oix >= 0 && oix < oSx && oiy >= 0 && oiy < oSy && oiz >= 0 && oiz < oSz) {
              const oIdx = oix * oStrideX + oiy * oStrideY + oiz;
              const oPid = oData[oIdx];
              if (oPid !== 0) {
                const jag = hash3(fx, fy, fz);

                if (carvedFine === 0) {
                  this.ensureMutableData(fine);
                  fData = fine.data;
                  fChunkCounts = fine.chunkSolidCount;
                }
                fData[fIdx] = 0;
                fine.solidCount--;
                fChunkCounts[fCyOff + (fz >> 5)]--;
                if (fx < fDirtyMinX) fDirtyMinX = fx; if (fx > fDirtyMaxX) fDirtyMaxX = fx;
                if (fy < fDirtyMinY) fDirtyMinY = fy; if (fy > fDirtyMaxY) fDirtyMaxY = fy;
                if (fz < fDirtyMinZ) fDirtyMinZ = fz; if (fz > fDirtyMaxZ) fDirtyMaxZ = fz;
                carvedFine++;
                sumFx += fx;
                sumFy += fy;
                sumFz += fz;

                if (!fine.spec.isTerrain && jag < 0.48) {
                  const ny = fy + fineCrushDirY;
                  if (ny >= 0 && ny < fine.sy) {
                    const nIdx = fxOff + ny * fStrideY + fz;
                    if (fData[nIdx] !== 0) {
                      fData[nIdx] = 0;
                      fine.solidCount--;
                      fChunkCounts[(fCxOff + (ny >> 5)) * fCz + (fz >> 5)]--;
                      if (ny < fDirtyMinY) fDirtyMinY = ny; if (ny > fDirtyMaxY) fDirtyMaxY = ny;
                      carvedFine++;
                    }
                  }
                }

                const canCarveOther = bothBuildings
                  || (!fineIsBldgOtherTerrain && this.isShallowTerrainCrust(other, oiy))
                  || (fineIsBldgOtherTerrain && this.isShallowTerrainCrust(other, oiy) && jag < 0.78);
                if (canCarveOther) {
                  if (carvedOther === 0) {
                    this.ensureMutableData(other);
                    oData = other.data;
                    oChunkCounts = other.chunkSolidCount;
                  }
                  oData[oIdx] = 0;
                  other.solidCount--;
                  oChunkCounts[((oix >> 5) * oCy + (oiy >> 5)) * oCz + (oiz >> 5)]--;
                  if (oix < oDirtyMinX) oDirtyMinX = oix; if (oix > oDirtyMaxX) oDirtyMaxX = oix;
                  if (oiy < oDirtyMinY) oDirtyMinY = oiy; if (oiy > oDirtyMaxY) oDirtyMaxY = oiy;
                  if (oiz < oDirtyMinZ) oDirtyMinZ = oiz; if (oiz > oDirtyMaxZ) oDirtyMaxZ = oiz;
                  carvedOther++;
                  sumOx += oix;
                  sumOy += oiy;
                  sumOz += oiz;

                  if (bothBuildings && jag > 0.52) {
                    const ony = oiy + otherCrushDirY;
                    if (ony >= 0 && ony < oSy) {
                      const onIdx = oix * oStrideX + ony * oStrideY + oiz;
                      if (oData[onIdx] !== 0) {
                        oData[onIdx] = 0;
                        other.solidCount--;
                        oChunkCounts[((oix >> 5) * oCy + (ony >> 5)) * oCz + (oiz >> 5)]--;
                        if (ony < oDirtyMinY) oDirtyMinY = ony; if (ony > oDirtyMaxY) oDirtyMaxY = ony;
                        carvedOther++;
                      }
                    }
                  }
                }

                if (debrisBudget.remaining > 0 && (carvedFine <= 6 || carvedFine % 11 === 0)) {
                  const emitPid = (carvedFine & 1) === 0 ? fPid : oPid;
                  const pal = this.manifest.palette[emitPid] ?? [180, 175, 168, 0];
                  const lx = fine.minX + (fx + 0.5) * fVs;
                  const ly = fine.minY + (fy + 0.5) * fVs;
                  const lz = fine.minZ + (fz + 0.5) * fVs;
                  let wx = lx, wy = ly, wz = lz;
                  if (fine.isMirror) {
                    this.mirrorLocalToWorld(lx, ly, lz, this.tmpWorld);
                    wx = this.tmpWorld.x; wy = this.tmpWorld.y; wz = this.tmpWorld.z;
                  }
                  const ang = jag * Math.PI * 2;
                  const spd = 6.0 + jag * 10.5;
                  this.debris.spawnVoxel(
                    wx, wy, wz,
                    Math.cos(ang) * spd,
                    (Math.random() - 0.5) * 6.5,
                    Math.sin(ang) * spd,
                    Math.min(0.95, fVs),
                    pal[0], pal[1], pal[2]
                  );
                  debrisBudget.remaining--;

                  if (debrisBudget.dustRemaining > 0 && carvedFine % 28 === 0) {
                    this.tmpVec.set(wx, wy, wz);
                    this.debris.burstSmokeFire(this.tmpVec, 2, 4.2, 0.16);
                    debrisBudget.dustRemaining--;
                  }
                }
              }
            }
          }
          ox += oStepZ.x;
          oy += oStepZ.y;
          oz += oStepZ.z;
        }
      }
    }

    if (carvedFine > 0) {
      markDirtyBox(fine, fDirtyMinX, fDirtyMinY, fDirtyMinZ, fDirtyMaxX, fDirtyMaxY, fDirtyMaxZ);
      fine.modified = true;
      fine.editVersion++;
      if (fine.solidCount <= 0 || fDirtyMinY <= fine.solidMinY || fDirtyMaxY >= fine.solidMaxY) {
        this.trimObjectSolidYBounds(fine);
      }
      this.pendingRemeshObjs.add(fine);
      if (!fine.spec.isTerrain) {
        const invC = 1 / carvedFine;
        fine.needsConnectivity = true;
        fine.connectivityCooldown = Math.min(fine.connectivityCooldown, INCURSION_CONNECTIVITY_COALESCE_SEC);
        if (fine.connectivityCooldown <= 0) fine.connectivityCooldown = INCURSION_CONNECTIVITY_COALESCE_SEC;
        fine.lastTriggerPos.set(
          fine.minX + sumFx * invC * fVs,
          fine.minY + sumFy * invC * fVs,
          fine.minZ + sumFz * invC * fVs
        );
        fine.lastTriggerSpeed = 18;
        this.pendingConnectivityObjs.add(fine);
      }
      if (fine.isMirror) this.incursionStats.mirrorVoxelsCrushed += carvedFine;
      else this.incursionStats.mainVoxelsCrushed += carvedFine;
    }

    if (carvedOther > 0) {
      markDirtyBox(other, oDirtyMinX, oDirtyMinY, oDirtyMinZ, oDirtyMaxX, oDirtyMaxY, oDirtyMaxZ);
      other.modified = true;
      other.editVersion++;
      if (other.solidCount <= 0 || oDirtyMinY <= other.solidMinY || oDirtyMaxY >= other.solidMaxY) {
        this.trimObjectSolidYBounds(other);
      }
      this.pendingRemeshObjs.add(other);
      if (!other.spec.isTerrain) {
        const invC = 1 / carvedOther;
        other.needsConnectivity = true;
        other.connectivityCooldown = Math.min(other.connectivityCooldown, INCURSION_CONNECTIVITY_COALESCE_SEC);
        if (other.connectivityCooldown <= 0) other.connectivityCooldown = INCURSION_CONNECTIVITY_COALESCE_SEC;
        other.lastTriggerPos.set(
          other.minX + sumOx * invC * oVs,
          other.minY + sumOy * invC * oVs,
          other.minZ + sumOz * invC * oVs
        );
        other.lastTriggerSpeed = 18;
        this.pendingConnectivityObjs.add(other);
      }
      if (other.isMirror) this.incursionStats.mirrorVoxelsCrushed += carvedOther;
      else this.incursionStats.mainVoxelsCrushed += carvedOther;
    }

    return carvedFine + carvedOther;
  }

  private crushMirrorAgainstSparseGrid(
    mObj: StaticVoxelObject,
    mMin: THREE.Vector3,
    mMax: THREE.Vector3,
    debrisBudget: { remaining: number; dustRemaining: number },
    tDeadline: number
  ): number {
    if (mObj.solidCount <= 0 || !this.sparseGrid.hasChunksNearAABB(mMin.x, mMin.y, mMin.z, mMax.x, mMax.y, mMax.z)) {
      return 0;
    }
    if (mObj.lazyMirrorSource) {
      this.ensureMirrorDataMaterialized(mObj);
    }

    const uVs = BUILD_VOXEL_SIZE;
    const invUVs = 1 / uVs;
    const S = SPARSE_CHUNK_SIZE;
    const mInvVs = mObj.invVoxelSize;
    const mSx = mObj.sx;
    const mSy = mObj.sy;
    const mSz = mObj.sz;
    const mStrideY = mSz;
    const mStrideX = mSy * mSz;
    const mCy = mObj.cY;
    const mCz = mObj.cZ;
    let mData = mObj.data;
    let mCounts = mObj.chunkSolidCount;
    let mCarved = 0;
    let uCarvedTotal = 0;
    let mDirtyMinX = mSx, mDirtyMinY = mSy, mDirtyMinZ = mSz;
    let mDirtyMaxX = -1, mDirtyMaxY = -1, mDirtyMaxZ = -1;
    let hitX = 0, hitY = 0, hitZ = 0;

    this.sparseGrid.forEachChunkInAABB(mMin.x, mMin.y, mMin.z, mMax.x, mMax.y, mMax.z, (chunk) => {
      if (tDeadline > 0 && performance.now() >= tDeadline) return;
      const ox0 = Math.max(mMin.x, chunk.minX);
      const ox1 = Math.min(mMax.x, chunk.maxX);
      const oy0 = Math.max(mMin.y, chunk.minY);
      const oy1 = Math.min(mMax.y, chunk.maxY);
      const oz0 = Math.max(mMin.z, chunk.minZ);
      const oz1 = Math.min(mMax.z, chunk.maxZ);
      if (ox0 >= ox1 || oy0 >= oy1 || oz0 >= oz1) return;

      const ix0 = Math.max(0, Math.floor((ox0 - chunk.minX) * invUVs));
      const ix1 = Math.min(S - 1, Math.ceil((ox1 - chunk.minX) * invUVs));
      const iy0 = Math.max(0, Math.floor((oy0 - chunk.minY) * invUVs));
      const iy1 = Math.min(S - 1, Math.ceil((oy1 - chunk.minY) * invUVs));
      const iz0 = Math.max(0, Math.floor((oz0 - chunk.minZ) * invUVs));
      const iz1 = Math.min(S - 1, Math.ceil((oz1 - chunk.minZ) * invUVs));
      if (ix0 > ix1 || iy0 > iy1 || iz0 > iz1) return;

      let chunkCarved = 0;
      const uData = chunk.data;
      for (let ux = ix0; ux <= ix1; ux++) {
        const wx = chunk.minX + (ux + 0.5) * uVs;
        const xOff = ux * S * S;
        for (let uy = iy0; uy <= iy1; uy++) {
          const wy = chunk.minY + (uy + 0.5) * uVs;
          const xyOff = xOff + uy * S;
          for (let uz = iz0; uz <= iz1; uz++) {
            const uIdx = xyOff + uz;
            const uMat = uData[uIdx];
            if (uMat === 0) continue;
            const wz = chunk.minZ + (uz + 0.5) * uVs;

            this.worldToMirrorLocal(wx, wy, wz, this.tmpLocal);
            const mix = Math.floor((this.tmpLocal.x - mObj.minX) * mInvVs);
            const miy = Math.floor((this.tmpLocal.y - mObj.minY) * mInvVs);
            const miz = Math.floor((this.tmpLocal.z - mObj.minZ) * mInvVs);
            if (mix < 0 || mix >= mSx || miy < 0 || miy >= mSy || miz < 0 || miz >= mSz) continue;

            const mIdx = mix * mStrideX + miy * mStrideY + miz;
            const mPid = mData[mIdx];
            if (mPid === 0) continue;

            uData[uIdx] = 0;
            chunk.solidCount--;
            chunkCarved++;
            uCarvedTotal++;
            hitX = wx;
            hitY = wy;
            hitZ = wz;

            if (!mObj.spec.isTerrain || this.isShallowTerrainCrust(mObj, miy)) {
              if (mCarved === 0) {
                this.ensureMutableData(mObj);
                mData = mObj.data;
                mCounts = mObj.chunkSolidCount;
              }
              mData[mIdx] = 0;
              mObj.solidCount--;
              mCounts[((mix >> 5) * mCy + (miy >> 5)) * mCz + (miz >> 5)]--;
              if (mix < mDirtyMinX) mDirtyMinX = mix; if (mix > mDirtyMaxX) mDirtyMaxX = mix;
              if (miy < mDirtyMinY) mDirtyMinY = miy; if (miy > mDirtyMaxY) mDirtyMaxY = miy;
              if (miz < mDirtyMinZ) mDirtyMinZ = miz; if (miz > mDirtyMaxZ) mDirtyMaxZ = miz;
              mCarved++;
            }

            if (debrisBudget.remaining > 0 && (uCarvedTotal <= 8 || uCarvedTotal % 4 === 0)) {
              const pal = BUILD_PALETTE[uMat] ?? [216, 214, 208, 0];
              const ang = hash3(ux, uy, uz) * Math.PI * 2;
              const spd = 6.5 + Math.random() * 8.0;
              this.debris.spawnVoxel(
                wx, wy, wz,
                Math.cos(ang) * spd,
                (Math.random() - 0.45) * 6.0,
                Math.sin(ang) * spd,
                uVs,
                pal[0], pal[1], pal[2]
              );
              debrisBudget.remaining--;
            }
          }
        }
      }

      if (chunkCarved > 0) {
        this.sparseGrid.notifyCollisionCarve(chunk, chunkCarved, this.world);
      }
    });

    if (uCarvedTotal > 0) {
      this.incursionStats.userVoxelsCrushed += uCarvedTotal;
      this.sparseGrid.needsConnectivity = true;
      this.sparseGrid.connectivityCooldown = INCURSION_CONNECTIVITY_COALESCE_SEC;
      this.sparseGrid.lastTriggerPos.set(hitX, hitY, hitZ);
      this.sparseGrid.lastTriggerSpeed = 18;
    }

    if (mCarved > 0) {
      this.incursionStats.mirrorVoxelsCrushed += mCarved;
      markDirtyBox(mObj, mDirtyMinX, mDirtyMinY, mDirtyMinZ, mDirtyMaxX, mDirtyMaxY, mDirtyMaxZ);
      mObj.modified = true;
      mObj.editVersion++;
      if (mObj.solidCount <= 0 || mDirtyMinY <= mObj.solidMinY || mDirtyMaxY >= mObj.solidMaxY) {
        this.trimObjectSolidYBounds(mObj);
      }
      this.pendingRemeshObjs.add(mObj);
    }

    return uCarvedTotal + mCarved;
  }

  public stepIncursionIslandCollision(exhaustive = false): number {
    if (!this.mirrorActive || this.mirrorObjects.length === 0) return 0;

    const tStart = performance.now();
    const budgetMs = exhaustive ? 14.0 : INCURSION_COLLISION_BUDGET_MS;
    const tDeadline = exhaustive ? 0 : tStart + budgetMs;
    const debrisBudget = { remaining: exhaustive ? 140 : 110, dustRemaining: exhaustive ? 18 : 14 };
    let totalCarved = 0;

    const mMin = this.tmpMMin;
    const mMax = this.tmpMMax;
    const sMin = this.tmpSMin;
    const sMax = this.tmpSMax;

    interface OverlapCandidate {
      mObj: StaticVoxelObject;
      sObj: StaticVoxelObject;
      ox0: number;
      oy0: number;
      oz0: number;
      ox1: number;
      oy1: number;
      oz1: number;
      priority: number;
      depth: number;
    }

    const candidates: OverlapCandidate[] = [];
    const totalMirror = this.mirrorObjects.length;

    for (let mIdx = 0; mIdx < totalMirror; mIdx++) {
      const mObj = this.mirrorObjects[mIdx];
      if (mObj.solidCount <= 0) continue;
      if (!this.getObjectActiveWorldAABB(mObj, mMin, mMax)) continue;
      if (mMin.y > 92 || mMax.y < -132) continue;

      totalCarved += this.crushMirrorAgainstSparseGrid(mObj, mMin, mMax, debrisBudget, tDeadline);

      const hitCount = this.unifiedGrid.collectStaticShapesInAABB(
        mMin.x,
        mMin.y,
        mMin.z,
        mMax.x,
        mMax.y,
        mMax.z,
        this.tmpUnifiedCandidates
      );
      for (let i = 0; i < hitCount; i++) {
        const sObj = this.tmpUnifiedCandidates[i];
        if (!this.getObjectActiveWorldAABB(sObj, sMin, sMax)) continue;

        const ox0 = Math.max(mMin.x, sMin.x);
        const ox1 = Math.min(mMax.x, sMax.x);
        const oy0 = Math.max(mMin.y, sMin.y);
        const oy1 = Math.min(mMax.y, sMax.y);
        const oz0 = Math.max(mMin.z, sMin.z);
        const oz1 = Math.min(mMax.z, sMax.z);
        if (ox0 >= ox1 || oy0 >= oy1 || oz0 >= oz1) continue;

        const priority =
          !mObj.spec.isTerrain && !sObj.spec.isTerrain
            ? 0
            : !mObj.spec.isTerrain || !sObj.spec.isTerrain
            ? 1
            : 2;
        candidates.push({
          mObj,
          sObj,
          ox0,
          oy0,
          oz0,
          ox1,
          oy1,
          oz1,
          priority,
          depth: oy1 - oy0,
        });
      }
    }

    candidates.sort((a, b) => a.priority - b.priority || b.depth - a.depth);
    this.incursionStats.activeOverlapPairs = candidates.length;
    this.incursionStats.collisionTicks++;

    let contactMinX = Infinity, contactMaxX = -Infinity, contactMinZ = Infinity, contactMaxZ = -Infinity;
    let impactX = 0, impactY = 0, impactZ = 0;
    let hadStaticContact = false;

    const pairCount = candidates.length;
    const startOffset = pairCount > 0 ? this.collisionCursor % pairCount : 0;
    let processedPairs = 0;
    for (let k = 0; k < pairCount; k++) {
      if (!exhaustive && k > 0 && performance.now() >= tDeadline) break;
      const c = candidates[(startOffset + k) % pairCount];
      const carved = this.crushOverlappingPair(
        c.mObj,
        c.sObj,
        c.ox0,
        c.oy0,
        c.oz0,
        c.ox1,
        c.oy1,
        c.oz1,
        debrisBudget,
        tDeadline
      );
      processedPairs++;
      if (carved > 0) {
        totalCarved += carved;
        if (!hadStaticContact) {
          hadStaticContact = true;
          impactX = (c.ox0 + c.ox1) * 0.5;
          impactY = (c.oy0 + c.oy1) * 0.5;
          impactZ = (c.oz0 + c.oz1) * 0.5;
        }
        if (c.ox0 < contactMinX) contactMinX = c.ox0;
        if (c.ox1 > contactMaxX) contactMaxX = c.ox1;
        if (c.oz0 < contactMinZ) contactMinZ = c.oz0;
        if (c.oz1 > contactMaxZ) contactMaxZ = c.oz1;
      }
    }
    if (pairCount > 0) {
      this.collisionCursor = (startOffset + Math.max(1, processedPairs)) % pairCount;
    }

    if (this.dynamicBodies.size > 0 && !this.zeroGravityActive) {
      for (const dyn of this.dynamicBodies.values()) {
        if (dyn.removed || dyn.age < 0.08) continue;
        const p = dyn.mesh.position;
        if (p.y < -40 || p.y > 140) continue;
        this.worldToMirrorLocal(p.x, p.y + dyn.halfExtents.y * 0.65, p.z, this.tmpLocal);
        if (this.isSolidInGridAt(this.mirrorSpatialCells, this.tmpLocal.x, this.tmpLocal.y, this.tmpLocal.z)) {
          dyn.body.wakeUp();
          const m = dyn.body.mass();
          dyn.body.applyImpulse(
            {
              x: (Math.random() - 0.5) * m * 5.5,
              y: -m * 7.5,
              z: (Math.random() - 0.5) * m * 5.5,
            },
            true
          );
        }
      }
    }

    if (totalCarved > 0) {
      this.incursionStats.totalContactVoxelsCarved += totalCarved;
      if (contactMinX <= contactMaxX && contactMinZ <= contactMaxZ) {
        this.onRegionChanged?.({
          minX: contactMinX - 1,
          maxX: contactMaxX + 1,
          minZ: contactMinZ - 1,
          maxZ: contactMaxZ + 1,
        });
      }
      if (hadStaticContact && this.simTime - this.incursionNpcBlastTimer >= 0.22) {
        this.incursionNpcBlastTimer = this.simTime;
        this.tmpVec.set(impactX, impactY, impactZ);
        this.onBlastOccurred?.(this.tmpVec, 24, 20);
      }
    }

    return totalCarved;
  }

  public applySubtleReverseGravity(ceilingY: number, strength: number, dt: number): void {
    if (strength <= 0.01 || dt <= 0) return;

    this.debris.applySubtleReverseGravity(ceilingY, strength, dt, this.isSolidStaticAt);

    this.antiGravPluckTimer -= dt;
    if (this.antiGravPluckTimer <= 0 && strength > 0.16 && this.staticObjects.length > 0) {
      this.antiGravPluckTimer = Math.max(0.06, 0.24 - strength * 0.16);
      const pluckCount = strength > 0.55 ? 3 : 2;
      for (let p = 0; p < pluckCount; p++) {
        const obj = this.staticObjects[Math.floor(Math.random() * this.staticObjects.length)];
        if (obj.solidMinY > obj.solidMaxY) continue;
        const rx = Math.floor(Math.random() * obj.sx);
        const rz = Math.floor(Math.random() * obj.sz);
        const strideY = obj.sz;
        const strideX = obj.sy * obj.sz;
        const baseOff = rx * strideX + rz;
        for (let y = obj.solidMaxY; y >= obj.solidMinY; y--) {
          const pid = obj.data[baseOff + y * strideY];
          if (pid !== 0) {
            const pal = this.manifest.palette[pid] ?? [180, 175, 168, 0];
            const wx = obj.origin.x + (rx + 0.5) * obj.voxelSize;
            const wy = obj.origin.y + (y + 0.9) * obj.voxelSize;
            const wz = obj.origin.z + (rz + 0.5) * obj.voxelSize;
            if (wy < ceilingY - 12) {
              this.debris.spawnVoxel(
                wx, wy, wz,
                (Math.random() - 0.5) * 0.9,
                0.8 + Math.random() * 1.6,
                (Math.random() - 0.5) * 0.9,
                Math.min(0.65, obj.voxelSize * 0.85),
                pal[0], pal[1], pal[2]
              );
            }
            break;
          }
        }
      }
    }

    const liftAccel = 23.5 * (0.72 + 0.34 * strength);
    for (const dyn of this.dynamicBodies.values()) {
      if (dyn.removed) continue;
      const pos = dyn.mesh.position;
      if (pos.y > ceilingY - 8) continue;
      const v = dyn.body.linvel();
      const mass = dyn.body.mass();
      if (v.y < 5.5) {
        dyn.body.wakeUp();
        dyn.body.applyImpulse({ x: 0, y: liftAccel * mass * dt, z: 0 }, true);
        dyn.body.applyTorqueImpulse(
          {
            x: (Math.random() - 0.5) * mass * dt * 1.2,
            y: (Math.random() - 0.5) * mass * dt * 1.2,
            z: (Math.random() - 0.5) * mass * dt * 1.2,
          },
          true
        );
      }
    }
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
    const parentBody = obj.isMirror ? this.mirrorIslandBody : this.islandBody;
    if (!parentBody) return;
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

    if (obj.lazyMirrorSource) {
      this.ensureMirrorDataMaterialized(obj);
    }
    if (obj.chunkSolidCount[cIdx] === 0) return;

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
            parentBody
          );
          oldCols.push(col);
        }
      }
    }
  }

  private ensureCollidersInGridAABB(
    cells: StaticVoxelObject[][],
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    tDeadline: number
  ): boolean {
    let completed = true;
    this.forEachInGridXZ(cells, minX, maxX, minZ, maxZ, (obj) => {
      if (!completed || obj.solidCount <= 0) return;
      if (tDeadline > 0 && performance.now() >= tDeadline) {
        completed = false;
        return;
      }
      if (
        maxX < obj.minX || minX > obj.maxX ||
        maxY < obj.minY || minY > obj.maxY ||
        maxZ < obj.minZ || minZ > obj.maxZ
      ) {
        return;
      }
      const invChunk = obj.invVoxelSize * (1 / RENDER_CHUNK_SIZE);
      const cx0 = Math.max(0, Math.floor((minX - obj.minX) * invChunk));
      const cx1 = Math.min(obj.cX - 1, Math.floor((maxX - obj.minX) * invChunk));
      const cy0 = Math.max(0, Math.floor((minY - obj.minY) * invChunk));
      const cy1 = Math.min(obj.cY - 1, Math.floor((maxY - obj.minY) * invChunk));
      const cz0 = Math.max(0, Math.floor((minZ - obj.minZ) * invChunk));
      const cz1 = Math.min(obj.cZ - 1, Math.floor((maxZ - obj.minZ) * invChunk));

      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          for (let cz = cz0; cz <= cz1; cz++) {
            const cIdx = (cx * obj.cY + cy) * obj.cZ + cz;
            if (obj.chunkColliderBuilt[cIdx] === 1) {
              obj.chunkColliderLastUsed[cIdx] = this.simTime;
            } else {
              if (!obj.lazyMirrorSource && obj.chunkSolidCount[cIdx] === 0) {
                if (obj.chunkColliderBuilt[cIdx] === 2) this.removeSubChunkColliders(obj, cIdx);
                continue;
              }
              if (tDeadline > 0 && performance.now() >= tDeadline) {
                completed = false;
                return;
              }
              this.rebuildSubChunkColliders(obj, cx, cy, cz, cIdx);
            }
          }
        }
      }
    });
    return completed;
  }

  private ensureCollidersInAABB(
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    tDeadline = 0
  ): boolean {
    this.sparseGrid.ensureCollidersInAABB(
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      this.world,
      this.islandBody
    );
    if (!this.ensureCollidersInGridAABB(this.spatialCells, minX, minY, minZ, maxX, maxY, maxZ, tDeadline)) {
      return false;
    }

    if (this.mirrorActive && this.mirrorSettled && this.mirrorIslandBody) {
      if (tDeadline > 0 && performance.now() >= tDeadline) return false;
      let mMinX = Infinity, mMinY = Infinity, mMinZ = Infinity;
      let mMaxX = -Infinity, mMaxY = -Infinity, mMaxZ = -Infinity;
      for (let ix = 0; ix < 2; ix++) {
        const wx = ix === 0 ? minX : maxX;
        for (let iy = 0; iy < 2; iy++) {
          const wy = iy === 0 ? minY : maxY;
          for (let iz = 0; iz < 2; iz++) {
            const wz = iz === 0 ? minZ : maxZ;
            this.worldToMirrorLocal(wx, wy, wz, this.tmpCorner);
            if (this.tmpCorner.x < mMinX) mMinX = this.tmpCorner.x;
            if (this.tmpCorner.x > mMaxX) mMaxX = this.tmpCorner.x;
            if (this.tmpCorner.y < mMinY) mMinY = this.tmpCorner.y;
            if (this.tmpCorner.y > mMaxY) mMaxY = this.tmpCorner.y;
            if (this.tmpCorner.z < mMinZ) mMinZ = this.tmpCorner.z;
            if (this.tmpCorner.z > mMaxZ) mMaxZ = this.tmpCorner.z;
          }
        }
      }
      return this.ensureCollidersInGridAABB(this.mirrorSpatialCells, mMinX, mMinY, mMinZ, mMaxX, mMaxY, mMaxZ, tDeadline);
    }
    return true;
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

  private attachSubChunkMesh(
    obj: StaticVoxelObject,
    cIdx: number,
    geo: THREE.BufferGeometry | null,
    visible: boolean
  ): void {
    const oldMesh = obj.chunkMeshes[cIdx];
    if (oldMesh) {
      obj.group.remove(oldMesh);
      oldMesh.geometry.dispose();
      obj.chunkMeshes[cIdx] = null;
    }
    if (!geo) return;

    const mesh = new THREE.Mesh(geo, obj.isMirror ? this.mirrorVoxelMat : this.sharedVoxelMat);
    mesh.castShadow = !obj.spec.isTerrain || obj.voxelSize < 1.5;
    mesh.receiveShadow = true;
    mesh.visible = visible;
    mesh.userData.staticVoxelObj = obj;
    obj.group.add(mesh);
    obj.chunkMeshes[cIdx] = mesh;
  }

  private finalizeObjectSplit(obj: StaticVoxelObject): void {
    if (obj.splitIntoChunks) return;
    this.hideObjectInBatch(obj);
    if (obj.intactMesh) {
      obj.group.remove(obj.intactMesh);
      obj.intactMesh.geometry.dispose();
      obj.intactMesh = null;
    }
    for (let i = 0; i < obj.chunkMeshes.length; i++) {
      const m = obj.chunkMeshes[i];
      if (m) m.visible = true;
    }
    obj.splitIntoChunks = true;
    this.flushDirtyBatches();
    this.asyncSceneMutated = true;
  }

  private rebuildSubChunkMesh(
    obj: StaticVoxelObject,
    cx: number,
    cy: number,
    cz: number,
    visible = true,
    onAsyncDone?: () => void
  ): boolean {
    const cIdx = (cx * obj.cY + cy) * obj.cZ + cz;
    const rev = ++obj.chunkMeshRevs[cIdx];

    if (obj.lazyMirrorSource) {
      this.ensureMirrorDataMaterialized(obj);
    }

    if (obj.chunkColliderBuilt[cIdx] === 1) {
      obj.chunkColliderBuilt[cIdx] = 2;
    }

    if (obj.chunkSolidCount[cIdx] === 0) {
      this.attachSubChunkMesh(obj, cIdx, null, visible);
      if (obj.chunkColliderBuilt[cIdx] !== 0) {
        this.removeSubChunkColliders(obj, cIdx);
      }
      return false;
    }

    const x0 = cx * RENDER_CHUNK_SIZE;
    const y0 = cy * RENDER_CHUNK_SIZE;
    const z0 = cz * RENDER_CHUNK_SIZE;

    if (this.runtimeWorkers.isAvailable()) {
      const epoch = this.resetEpoch;
      const dispatched = this.runtimeWorkers.dispatchSubChunkRemesh(
        obj.data,
        obj.sx,
        obj.sy,
        obj.sz,
        obj.voxelSize,
        x0,
        y0,
        z0,
        x0 + RENDER_CHUNK_SIZE,
        y0 + RENDER_CHUNK_SIZE,
        z0 + RENDER_CHUNK_SIZE,
        'manifest',
        (raw) => {
          if (epoch !== this.resetEpoch) return;
          if (obj.solidCount > 0 && rev === obj.chunkMeshRevs[cIdx]) {
            const geo = raw ? rawToBufferGeometry(raw) : null;
            this.attachSubChunkMesh(obj, cIdx, geo, obj.splitIntoChunks ? true : visible);
            this.asyncSceneMutated = true;
          }
          onAsyncDone?.();
        }
      );
      if (dispatched) return true;
    }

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
    this.attachSubChunkMesh(obj, cIdx, geo, visible);
    return false;
  }

  private stepProgressiveSplit(obj: StaticVoxelObject, tStart: number, budgetMs: number): { finished: boolean; didWork: boolean } {
    if (obj.lazyMirrorSource) {
      this.ensureMirrorDataMaterialized(obj);
    }
    const totalChunks = obj.cX * obj.cY * obj.cZ;
    let builtThisTick = 0;

    while (obj.splitCursor < totalChunks) {
      const cIdx = obj.splitCursor++;
      if (obj.chunkSolidCount[cIdx] === 0) {
        obj.dirtyChunks.delete(cIdx);
        continue;
      }
      const cz = cIdx % obj.cZ;
      const rem = (cIdx - cz) / obj.cZ;
      const cy = rem % obj.cY;
      const cx = (rem - cy) / obj.cY;
      let trackedPending = false;
      const isAsync = this.rebuildSubChunkMesh(obj, cx, cy, cz, false, () => {
        if (!trackedPending) return;
        obj.splitPendingChunks = Math.max(0, obj.splitPendingChunks - 1);
        if (!obj.splitIntoChunks && obj.splitCursor >= totalChunks && obj.splitPendingChunks === 0) {
          this.finalizeObjectSplit(obj);
        }
      });
      if (isAsync) {
        trackedPending = true;
        obj.splitPendingChunks++;
      }
      obj.dirtyChunks.delete(cIdx);
      builtThisTick++;
      if (builtThisTick >= 1 && performance.now() - tStart >= budgetMs) {
        return { finished: false, didWork: true };
      }
    }

    if (obj.splitPendingChunks === 0) {
      this.finalizeObjectSplit(obj);
      return { finished: true, didWork: true };
    }
    return { finished: false, didWork: builtThisTick > 0 };
  }

  private enforceDynamicBudget(): void {
    const cap = this.zeroGravityActive
      ? 260
      : this.mirrorActive && !this.mirrorSettled
      ? 48
      : this.maxDynamicBodies;
    while (this.dynOrder.length >= cap) {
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
    impulse?: THREE.Vector3,
    opts?: {
      singleCollider?: boolean;
      zeroG?: boolean;
      palette?: [r: number, g: number, b: number, kind: number][];
    }
  ): DynamicVoxelBody | null {
    this.enforceDynamicBudget();
    const [sx, sy, sz] = island.dims;
    const halfX = sx * voxelSize * 0.5;
    const halfY = sy * voxelSize * 0.5;
    const halfZ = sz * voxelSize * 0.5;
    const pal = opts?.palette ?? this.manifest.palette;

    const geo = buildGreedyVoxelGeometry(
      island.data,
      sx,
      sy,
      sz,
      pal,
      voxelSize,
      0, 0, 0, sx, sy, sz,
      -halfX, -halfY, -halfZ
    );
    if (!geo) return null;

    const localCenter = new THREE.Vector3(halfX, halfY, halfZ).applyQuaternion(worldQuat);
    const worldCenter = worldOrigin.clone().add(localCenter);

    const mesh = new THREE.Mesh(geo, this.sharedVoxelMat);
    mesh.castShadow = !opts?.zeroG;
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
      .setLinearDamping(opts?.zeroG ? 0.45 : 0.14)
      .setAngularDamping(opts?.zeroG ? 0.14 : 0.28);
    if (initialVel) {
      desc.setLinvel(initialVel.x, initialVel.y, initialVel.z);
    }
    if (opts?.zeroG) {
      desc.setAngvel({
        x: (Math.random() - 0.5) * 0.48,
        y: (Math.random() - 0.5) * 0.48,
        z: (Math.random() - 0.5) * 0.48,
      });
    }
    const body = this.world.createRigidBody(desc);

    let colliderCount = 0;
    const useCompound = !opts?.singleCollider && island.solidCount >= 180 && (sx >= 6 || sy >= 6 || sz >= 6);
    if (useCompound) {
      const strideY = sz;
      const strideX = sy * sz;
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
    }

    if (colliderCount === 0) {
      this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(Math.max(0.25, halfX * 0.92), Math.max(0.25, halfY * 0.92), Math.max(0.25, halfZ * 0.92))
          .setFriction(0.75)
          .setRestitution(opts?.zeroG ? 0.25 : 0.04),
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
      palette: pal,
      mesh,
      body,
      halfExtents: new THREE.Vector3(halfX, halfY, halfZ),
      mass,
      age: 0,
      lastSpeed: initialVel ? initialVel.length() : 0,
      lastColX: 1e9,
      lastColY: 1e9,
      lastColZ: 1e9,
      removed: false,
    };
    this.dynamicBodies.set(id, dyn);
    this.dynOrder.push(id);
    return dyn;
  }

  public eraseBuildBrushAt(
    hitPoint: THREE.Vector3,
    hitNormal: THREE.Vector3,
    brushSize: BuildBrushSize
  ): number {
    let carvedTotal = this.sparseGrid.eraseBrushAt(hitPoint, hitNormal, brushSize, this.world);
    const box = this.sparseGrid.computePreviewBox(hitPoint, hitNormal, brushSize, true);
    const half = box.size * 0.5 + 0.04;
    const minX = box.center.x - half;
    const maxX = box.center.x + half;
    const minY = box.center.y - half;
    const maxY = box.center.y + half;
    const minZ = box.center.z - half;
    const maxZ = box.center.z + half;

    const hitCount = this.unifiedGrid.collectStaticShapesInAABB(
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      this.tmpUnifiedCandidates
    );
    let carvedCampus = 0;
    let chipsSpawned = 0;

    for (let i = 0; i < hitCount; i++) {
      const obj = this.tmpUnifiedCandidates[i];
      if (obj.solidCount <= 0) continue;
      const vs = obj.voxelSize;
      const invVs = obj.invVoxelSize;
      const ix0 = Math.max(0, Math.floor((minX - obj.minX) * invVs));
      const ix1 = Math.min(obj.sx - 1, Math.floor((maxX - obj.minX) * invVs));
      const iy0 = Math.max(0, Math.floor((minY - obj.minY) * invVs));
      const iy1 = Math.min(obj.sy - 1, Math.floor((maxY - obj.minY) * invVs));
      const iz0 = Math.max(0, Math.floor((minZ - obj.minZ) * invVs));
      const iz1 = Math.min(obj.sz - 1, Math.floor((maxZ - obj.minZ) * invVs));
      if (ix0 > ix1 || iy0 > iy1 || iz0 > iz1) continue;

      const strideY = obj.sz;
      const strideX = obj.sy * obj.sz;
      const cY = obj.cY;
      const cZ = obj.cZ;
      let data = obj.data;
      let counts = obj.chunkSolidCount;
      let carvedHere = 0;
      let dMinX = obj.sx, dMinY = obj.sy, dMinZ = obj.sz;
      let dMaxX = -1, dMaxY = -1, dMaxZ = -1;

      for (let x = ix0; x <= ix1; x++) {
        const xOff = x * strideX;
        const cxOff = (x >> 5) * cY;
        for (let y = iy0; y <= iy1; y++) {
          const xyOff = xOff + y * strideY;
          const cyOff = (cxOff + (y >> 5)) * cZ;
          for (let z = iz0; z <= iz1; z++) {
            const idx = xyOff + z;
            const pid = data[idx];
            if (pid === 0) continue;
            if (carvedHere === 0) {
              this.ensureMutableData(obj);
              data = obj.data;
              counts = obj.chunkSolidCount;
            }
            data[idx] = 0;
            counts[cyOff + (z >> 5)]--;
            if (x < dMinX) dMinX = x; if (x > dMaxX) dMaxX = x;
            if (y < dMinY) dMinY = y; if (y > dMaxY) dMaxY = y;
            if (z < dMinZ) dMinZ = z; if (z > dMaxZ) dMaxZ = z;
            carvedHere++;
            carvedCampus++;
            if (chipsSpawned < 28) {
              const pal = this.manifest.palette[pid] ?? [180, 175, 168, 0];
              this.debris.spawnVoxel(
                obj.minX + (x + 0.5) * vs,
                obj.minY + (y + 0.5) * vs,
                obj.minZ + (z + 0.5) * vs,
                (Math.random() - 0.5) * 4.5,
                1.5 + Math.random() * 2.5,
                (Math.random() - 0.5) * 4.5,
                Math.min(0.85, vs),
                pal[0],
                pal[1],
                pal[2]
              );
              chipsSpawned++;
            }
          }
        }
      }

      if (carvedHere > 0) {
        obj.solidCount = Math.max(0, obj.solidCount - carvedHere);
        markDirtyBox(obj, dMinX, dMinY, dMinZ, dMaxX, dMaxY, dMaxZ);
        obj.modified = true;
        obj.editVersion++;
        this.pendingRemeshObjs.add(obj);
        if (!obj.spec.isTerrain) {
          obj.needsConnectivity = true;
          obj.connectivityCooldown = CONNECTIVITY_COALESCE_SEC;
          obj.lastTriggerPos.copy(box.center);
          obj.lastTriggerSpeed = 10;
          this.pendingConnectivityObjs.add(obj);
        }
      }
    }

    if (carvedCampus > 0) {
      carvedTotal += carvedCampus;
      if (this.sparseGrid.hasChunksNearAABB(minX - 1.2, minY - 1.2, minZ - 1.2, maxX + 1.2, maxY + 1.2, maxZ + 1.2)) {
        this.sparseGrid.needsConnectivity = true;
        this.sparseGrid.connectivityCooldown = CONNECTIVITY_COALESCE_SEC;
        this.sparseGrid.lastTriggerPos.copy(box.center);
        this.sparseGrid.lastTriggerSpeed = 10;
      }
      this.onRegionChanged?.({
        minX: minX - 1,
        maxX: maxX + 1,
        minZ: minZ - 1,
        maxZ: maxZ + 1,
      });
    }
    return carvedTotal;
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

    const carveStaticSet = (cells: StaticVoxelObject[][], localCenter: THREE.Vector3, isMirror: boolean) => {
      const rPadSq = radius * radius * 1.25;
      this.forEachInGridXZ(cells, localCenter.x - rPad, localCenter.x + rPad, localCenter.z - rPad, localCenter.z + rPad, (obj) => {
        const dxB = Math.max(0, obj.minX - localCenter.x, localCenter.x - obj.maxX);
        const dyB = Math.max(0, obj.minY - localCenter.y, localCenter.y - obj.maxY);
        const dzB = Math.max(0, obj.minZ - localCenter.z, localCenter.z - obj.maxZ);
        if (dxB * dxB + dyB * dyB + dzB * dzB > rPadSq) return;
        if (obj.solidCount <= 0) return;

        const vs = obj.voxelSize;
        const invVs = obj.invVoxelSize;
        const bx = (localCenter.x - obj.minX) * invVs;
        const by = (localCenter.y - obj.minY) * invVs;
        const bz = (localCenter.z - obj.minZ) * invVs;
        const rVox = rPad * invVs;

        const ix0 = Math.max(0, Math.floor(bx - rVox));
        const ix1 = Math.min(obj.sx - 1, Math.ceil(bx + rVox));
        const iy0 = Math.max(0, Math.floor(by - rVox));
        const iy1 = Math.min(obj.sy - 1, Math.ceil(by + rVox));
        const iz0 = Math.max(0, Math.floor(bz - rVox));
        const iz1 = Math.min(obj.sz - 1, Math.ceil(bz + rVox));
        if (ix0 > ix1 || iy0 > iy1 || iz0 > iz1) return;

        if (obj.lazyMirrorSource) {
          this.ensureMirrorDataMaterialized(obj);
        }

        const strideY = obj.sz;
        const strideX = obj.sy * obj.sz;
        let carvedHere = 0;
        const baseRVox = radius * invVs;
        const minR2 = (baseRVox * 0.8) * (baseRVox * 0.8);
        const maxR2 = (baseRVox * 1.16) * (baseRVox * 1.16);
        let dMinX = obj.sx, dMinY = obj.sy, dMinZ = obj.sz;
        let dMaxX = -1, dMaxY = -1, dMaxZ = -1;
        const cY = obj.cY;
        const cZ = obj.cZ;
        let chunkCounts = obj.chunkSolidCount;
        let data = obj.data;

        for (let x = ix0; x <= ix1; x++) {
          const dx = x + 0.5 - bx;
          const dx2 = dx * dx;
          if (dx2 > maxR2) continue;
          const xOff = x * strideX;
          const cxOff = (x >> 5) * cY;
          for (let y = iy0; y <= iy1; y++) {
            const dy = y + 0.5 - by;
            const dxy2 = dx2 + dy * dy;
            if (dxy2 > maxR2) continue;
            const xyOff = xOff + y * strideY;
            const cyOff = (cxOff + (y >> 5)) * cZ;
            for (let z = iz0; z <= iz1; z++) {
              if (chunkCounts[cyOff + (z >> 5)] === 0) {
                z = Math.min(iz1, ((z >> 5) + 1) * RENDER_CHUNK_SIZE - 1);
                continue;
              }
              const idx = xyOff + z;
              const pid = data[idx];
              if (pid === 0) continue;
              const dz = z + 0.5 - bz;
              const d2 = dxy2 + dz * dz;
              if (d2 > maxR2) continue;
              if (d2 > minR2) {
                const lim = baseRVox * (0.8 + 0.36 * hash3(x, y, z));
                if (d2 > lim * lim) continue;
              }

              if (carvedHere === 0) {
                this.ensureMutableData(obj);
                data = obj.data;
                chunkCounts = obj.chunkSolidCount;
              }
              data[idx] = 0;
              chunkCounts[cyOff + (z >> 5)]--;
              if (x < dMinX) dMinX = x; if (x > dMaxX) dMaxX = x;
              if (y < dMinY) dMinY = y; if (y > dMaxY) dMaxY = y;
              if (z < dMinZ) dMinZ = z; if (z > dMaxZ) dMaxZ = z;
              carvedHere++;
              totalCarved++;

              if (debrisSpawned < maxDebris && (carvedHere <= 40 || Math.random() < 0.22)) {
                const pal = this.manifest.palette[pid] ?? [180, 175, 168, 0];
                const lx = obj.minX + (x + 0.5) * vs;
                const ly = obj.minY + (y + 0.5) * vs;
                const lz = obj.minZ + (z + 0.5) * vs;
                const invD = d2 > 0.01 ? 1 / Math.sqrt(d2) : 0;
                const spd = Math.min(18, blastSpeed * (0.26 + Math.random() * 0.34));

                if (isMirror) {
                  this.mirrorLocalToWorld(lx, ly, lz, this.tmpWorld);
                  this.tmpDir
                    .set(dx * invD + (Math.random() - 0.5) * 0.35, dy * invD, dz * invD + (Math.random() - 0.5) * 0.35)
                    .applyQuaternion(this.mirrorQuat);
                  this.debris.spawnVoxel(
                    this.tmpWorld.x,
                    this.tmpWorld.y,
                    this.tmpWorld.z,
                    this.tmpDir.x * spd,
                    Math.min(12, Math.max(-6, (this.tmpDir.y + 0.15) * spd)),
                    this.tmpDir.z * spd,
                    Math.min(0.95, vs),
                    pal[0],
                    pal[1],
                    pal[2]
                  );
                } else {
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
                }
                debrisSpawned++;
              }
            }
          }
        }

        if (carvedHere > 0) {
          obj.solidCount = Math.max(0, obj.solidCount - carvedHere);
          markDirtyBox(obj, dMinX, dMinY, dMinZ, dMaxX, dMaxY, dMaxZ);
          obj.modified = true;
          obj.editVersion++;
          this.pendingRemeshObjs.add(obj);
          if (!obj.spec.isTerrain) {
            obj.needsConnectivity = true;
            obj.connectivityCooldown = CONNECTIVITY_COALESCE_SEC;
            obj.lastTriggerPos.copy(localCenter);
            obj.lastTriggerSpeed = blastSpeed;
            this.pendingConnectivityObjs.add(obj);
          }
        }
      });
    };

    carveStaticSet(this.spatialCells, worldCenter, false);
    const carvedSparse = this.sparseGrid.carveSphere(
      worldCenter,
      radius,
      blastSpeed,
      this.debris,
      Math.max(0, maxDebris - debrisSpawned),
      this.world
    );
    totalCarved += carvedSparse;

    if (
      carvedSparse > 0 ||
      (totalCarved > 0 &&
        this.sparseGrid.hasChunksNearAABB(
          worldCenter.x - rPad - 1.2,
          worldCenter.y - rPad - 1.2,
          worldCenter.z - rPad - 1.2,
          worldCenter.x + rPad + 1.2,
          worldCenter.y + rPad + 1.2,
          worldCenter.z + rPad + 1.2
        ))
    ) {
      this.sparseGrid.needsConnectivity = true;
      this.sparseGrid.connectivityCooldown = CONNECTIVITY_COALESCE_SEC;
      this.sparseGrid.lastTriggerPos.copy(worldCenter);
      this.sparseGrid.lastTriggerSpeed = blastSpeed;
    }

    if (totalCarved > 0) {
      this.onRegionChanged?.({
        minX: worldCenter.x - rPad,
        maxX: worldCenter.x + rPad,
        minZ: worldCenter.z - rPad,
        maxZ: worldCenter.z + rPad,
      });
    }
    this.onBlastOccurred?.(worldCenter, radius, blastSpeed);

    if (this.mirrorActive) {
      const mirrorCenter = this.worldToMirrorLocal(worldCenter.x, worldCenter.y, worldCenter.z, this.tmpMirrorCenter);
      carveStaticSet(this.mirrorSpatialCells, mirrorCenter, true);
    }

    for (const dyn of [...this.dynamicBodies.values()]) {
      if (dyn.removed) continue;
      const dPos = dyn.mesh.position;
      const maxR = Math.max(dyn.halfExtents.x, dyn.halfExtents.y, dyn.halfExtents.z) + radius;
      if (dPos.distanceToSquared(worldCenter) > maxR * maxR * 1.4) continue;

      const invQ = this.tmpDynInvQ.copy(dyn.mesh.quaternion).invert();
      const locCenter = this.tmpDynLocCenter.copy(worldCenter).sub(dPos).applyQuaternion(invQ);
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
              const pal = dyn.palette[pid] ?? [180, 175, 168, 0];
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
      const pal = dyn.palette[looseVoxelQuadruples[i + 3]] ?? [180, 175, 168, 0];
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
      this.spawnDynamicVoxelIsland(p, pieceOrigin, curQuat, vs, curVel.clone().multiplyScalar(0.55), imp, {
        singleCollider: this.zeroGravityActive,
        zeroG: this.zeroGravityActive,
        palette: dyn.palette,
      });
    }
  }

  private applyConnectivityResultForObject(
    obj: StaticVoxelObject,
    res: {
      removedSolidCount: number;
      dirtyChunkIndices: Iterable<number>;
      islands: DetachedVoxelIsland[];
      looseVoxelQuadruples: number[];
    }
  ): void {
    if (res.removedSolidCount > 0) {
      obj.solidCount = Math.max(0, obj.solidCount - res.removedSolidCount);
      if (
        !obj.isMirror &&
        this.sparseGrid.hasChunksNearAABB(
          obj.minX - 1.2,
          obj.minY - 1.2,
          obj.minZ - 1.2,
          obj.maxX + 1.2,
          obj.maxY + 1.2,
          obj.maxZ + 1.2
        )
      ) {
        this.sparseGrid.needsConnectivity = true;
        this.sparseGrid.connectivityCooldown = CONNECTIVITY_COALESCE_SEC;
        this.sparseGrid.lastTriggerPos.copy(obj.lastTriggerPos);
        this.sparseGrid.lastTriggerSpeed = obj.lastTriggerSpeed;
      }
    }
    for (const ck of res.dirtyChunkIndices) {
      obj.dirtyChunks.add(ck);
      if (obj.chunkColliderBuilt[ck] === 1) obj.chunkColliderBuilt[ck] = 2;
    }
    if (obj.dirtyChunks.size > 0) {
      this.pendingRemeshObjs.add(obj);
    }

    const vs = obj.voxelSize;
    for (let i = 0; i < res.looseVoxelQuadruples.length; i += 4) {
      const lx = obj.minX + (res.looseVoxelQuadruples[i] + 0.5) * vs;
      const ly = obj.minY + (res.looseVoxelQuadruples[i + 1] + 0.5) * vs;
      const lz = obj.minZ + (res.looseVoxelQuadruples[i + 2] + 0.5) * vs;
      const pal = this.manifest.palette[res.looseVoxelQuadruples[i + 3]] ?? [180, 175, 168, 0];
      if (obj.isMirror) {
        this.mirrorLocalToWorld(lx, ly, lz, this.tmpWorld);
        this.debris.spawnVoxel(
          this.tmpWorld.x, this.tmpWorld.y, this.tmpWorld.z,
          (Math.random() - 0.5) * 6, -2.5 - Math.random() * 4.0, (Math.random() - 0.5) * 6,
          Math.min(0.95, vs), pal[0], pal[1], pal[2]
        );
      } else {
        this.debris.spawnVoxel(
          lx, ly, lz,
          (Math.random() - 0.5) * 5, 1.5 + Math.random() * 3.5, (Math.random() - 0.5) * 5,
          Math.min(0.95, vs), pal[0], pal[1], pal[2]
        );
      }
    }

    const spawnQuat = obj.isMirror ? this.mirrorQuat.clone() : new THREE.Quaternion();
    for (const island of res.islands) {
      const localOrigin = new THREE.Vector3(
        obj.minX + island.localOrigin[0] * vs,
        obj.minY + island.localOrigin[1] * vs,
        obj.minZ + island.localOrigin[2] * vs
      );
      const pushDir = localOrigin.clone().sub(obj.lastTriggerPos);
      if (pushDir.lengthSq() < 0.05) pushDir.set(Math.random() - 0.5, obj.isMirror ? -0.35 : 0.3, Math.random() - 0.5);
      pushDir.normalize();

      const worldOrigin = obj.isMirror
        ? this.mirrorLocalToWorld(localOrigin.x, localOrigin.y, localOrigin.z, new THREE.Vector3())
        : localOrigin;
      if (obj.isMirror) {
        pushDir.applyQuaternion(this.mirrorQuat);
        pushDir.y = Math.min(0.1, pushDir.y - 0.25);
        pushDir.normalize();
      }
      const estMass = Math.max(8, Math.min(4800, island.solidCount * vs * vs * vs * 1.75));
      const imp = pushDir.multiplyScalar(estMass * Math.min(8, obj.lastTriggerSpeed * 0.14));
      this.pendingIslandSpawns.push({
        island,
        worldOrigin,
        worldQuat: spawnQuat,
        voxelSize: vs,
        impulse: imp,
      });
    }
  }

  private runConnectivityForObject(obj: StaticVoxelObject): void {
    if (obj.bfsInFlight) return;
    obj.needsConnectivity = false;
    if (obj.lazyMirrorSource || obj.solidCount <= 0) return;
    this.ensureMutableData(obj);

    if (this.runtimeWorkers.isAvailable()) {
      const epoch = this.resetEpoch;
      const version = obj.editVersion;
      obj.bfsInFlight = true;
      const dispatched = this.runtimeWorkers.dispatchConnectivity(
        obj.data,
        obj.chunkSolidCount,
        obj.sx,
        obj.sy,
        obj.sz,
        RENDER_CHUNK_SIZE,
        2,
        16,
        obj.isMirror,
        obj.solidCount,
        (res) => {
          if (epoch !== this.resetEpoch) return;
          obj.bfsInFlight = false;
          if (obj.solidCount <= 0) return;
          if (obj.editVersion !== version) {
            obj.needsConnectivity = true;
            obj.connectivityCooldown = 0.05;
            this.pendingConnectivityObjs.add(obj);
            return;
          }
          if (!res || res.removedSolidCount === 0) return;
          obj.data = res.updatedData;
          obj.chunkSolidCount = res.updatedChunkSolidCount;
          this.applyConnectivityResultForObject(obj, res);
          this.asyncSceneMutated = true;
        }
      );
      if (dispatched) return;
      obj.bfsInFlight = false;
    }

    const res = extractDisconnectedVoxelIslands(
      obj.data,
      obj.sx,
      obj.sy,
      obj.sz,
      RENDER_CHUNK_SIZE,
      2,
      16,
      obj.isMirror,
      obj.solidCount,
      obj.chunkSolidCount
    );
    this.applyConnectivityResultForObject(obj, res);
  }

  private runConnectivityForSparseGrid(): void {
    const res = this.sparseGrid.extractDetachedIslands(
      (wx, wy, wz) => this.isSolidInGridAt(this.spatialCells, wx, wy, wz),
      this.world,
      6
    );
    if (res.removedCount === 0) return;

    for (let i = 0; i < res.looseVoxels.length; i++) {
      const lv = res.looseVoxels[i];
      this.debris.spawnVoxel(
        lv.x,
        lv.y,
        lv.z,
        (Math.random() - 0.5) * 5,
        1.5 + Math.random() * 3.5,
        (Math.random() - 0.5) * 5,
        BUILD_VOXEL_SIZE,
        lv.rgb[0],
        lv.rgb[1],
        lv.rgb[2]
      );
    }

    const identityQuat = new THREE.Quaternion();
    for (const island of res.islands) {
      const worldOrigin = new THREE.Vector3(
        island.localOrigin[0] * BUILD_VOXEL_SIZE,
        island.localOrigin[1] * BUILD_VOXEL_SIZE,
        island.localOrigin[2] * BUILD_VOXEL_SIZE
      );
      const pushDir = worldOrigin.clone().sub(this.sparseGrid.lastTriggerPos);
      if (pushDir.lengthSq() < 0.05) pushDir.set(Math.random() - 0.5, 0.3, Math.random() - 0.5);
      pushDir.normalize();
      const estMass = Math.max(
        8,
        Math.min(4800, island.solidCount * BUILD_VOXEL_SIZE * BUILD_VOXEL_SIZE * BUILD_VOXEL_SIZE * 1.75)
      );
      const imp = pushDir.multiplyScalar(estMass * Math.min(8, this.sparseGrid.lastTriggerSpeed * 0.14));
      this.pendingIslandSpawns.push({
        island,
        worldOrigin,
        worldQuat: identityQuat.clone(),
        voxelSize: BUILD_VOXEL_SIZE,
        impulse: imp,
        palette: BUILD_PALETTE,
      });
    }
  }

  private processPendingUpdates(dt: number, budgetMs: number): boolean {
    if (
      this.pendingRemeshObjs.size === 0 &&
      this.pendingConnectivityObjs.size === 0 &&
      this.pendingIslandSpawns.length === 0 &&
      !this.sparseGrid.needsConnectivity
    ) {
      return false;
    }

    const tStart = performance.now();
    const effBudget = this.mirrorActive ? Math.max(budgetMs, INCURSION_FRAME_BUDGET_MS) : budgetMs;
    let didWork = false;

    let spawnedNow = 0;
    while (this.pendingIslandSpawns.length > 0 && spawnedNow < 4) {
      const next = this.pendingIslandSpawns.shift()!;
      this.spawnDynamicVoxelIsland(
        next.island,
        next.worldOrigin,
        next.worldQuat,
        next.voxelSize,
        undefined,
        next.impulse,
        next.palette ? { palette: next.palette } : undefined
      );
      didWork = true;
      spawnedNow++;
      if (performance.now() - tStart >= effBudget * 0.5) break;
    }

    if (this.pendingRemeshObjs.size > 0 && performance.now() - tStart < effBudget) {
      const remeshList = [...this.pendingRemeshObjs];
      remeshList.sort((a, b) => Number(a.spec.isTerrain) - Number(b.spec.isTerrain));

      for (const obj of remeshList) {
        if (!obj.splitIntoChunks) {
          const splitRes = this.stepProgressiveSplit(obj, tStart, effBudget);
          if (splitRes.didWork) didWork = true;
          if (splitRes.finished && obj.dirtyChunks.size === 0) {
            this.pendingRemeshObjs.delete(obj);
          }
          if (performance.now() - tStart >= effBudget) break;
          continue;
        }

        for (const cIdx of [...obj.dirtyChunks]) {
          const cz = cIdx % obj.cZ;
          const rem = (cIdx - cz) / obj.cZ;
          const cy = rem % obj.cY;
          const cx = (rem - cy) / obj.cY;
          this.rebuildSubChunkMesh(obj, cx, cy, cz, true);
          obj.dirtyChunks.delete(cIdx);
          didWork = true;
          if (performance.now() - tStart >= effBudget) break;
        }

        if (obj.dirtyChunks.size === 0) {
          this.pendingRemeshObjs.delete(obj);
        }
        if (performance.now() - tStart >= effBudget) break;
      }
    }

    let bfsCandidate: StaticVoxelObject | null = null;
    for (const obj of this.pendingConnectivityObjs) {
      if (obj.bfsInFlight) continue;
      obj.connectivityCooldown -= dt;
      if (obj.connectivityCooldown <= 0 && !bfsCandidate) {
        bfsCandidate = obj;
      }
    }
    if (bfsCandidate && (!didWork || performance.now() - tStart < 1.8)) {
      this.pendingConnectivityObjs.delete(bfsCandidate);
      if (bfsCandidate.needsConnectivity) {
        this.runConnectivityForObject(bfsCandidate);
        didWork = true;
        while (this.pendingIslandSpawns.length > 0 && spawnedNow < 4 && performance.now() - tStart < effBudget) {
          const next = this.pendingIslandSpawns.shift()!;
          this.spawnDynamicVoxelIsland(
            next.island,
            next.worldOrigin,
            next.worldQuat,
            next.voxelSize,
            undefined,
            next.impulse,
            next.palette ? { palette: next.palette } : undefined
          );
          spawnedNow++;
        }
      }
    }

    if (this.sparseGrid.needsConnectivity) {
      this.sparseGrid.connectivityCooldown -= dt;
      if (this.sparseGrid.connectivityCooldown <= 0 && (!didWork || performance.now() - tStart < 2.2)) {
        this.runConnectivityForSparseGrid();
        didWork = true;
        while (this.pendingIslandSpawns.length > 0 && spawnedNow < 4 && performance.now() - tStart < effBudget) {
          const next = this.pendingIslandSpawns.shift()!;
          this.spawnDynamicVoxelIsland(
            next.island,
            next.worldOrigin,
            next.worldQuat,
            next.voxelSize,
            undefined,
            next.impulse,
            next.palette ? { palette: next.palette } : undefined
          );
          spawnedNow++;
        }
      }
    }

    this.flushDirtyBatches();
    return didWork;
  }

  private isSolidInGridAt(cells: StaticVoxelObject[][], lx: number, ly: number, lz: number): boolean {
    if (cells.length === 0) return false;
    const gx = Math.floor((lx - this.gridMinX) * (1 / SPATIAL_CELL_SIZE));
    const gz = Math.floor((lz - this.gridMinZ) * (1 / SPATIAL_CELL_SIZE));
    if (gx < 0 || gx >= this.gridW || gz < 0 || gz >= this.gridH) return false;

    const cell = cells[gz * this.gridW + gx];
    const len = cell.length;
    for (let i = 0; i < len; i++) {
      const obj = cell[i];
      if (
        obj.solidCount <= 0 ||
        lx < obj.minX || lx >= obj.maxX ||
        ly < obj.minY || ly >= obj.maxY ||
        lz < obj.minZ || lz >= obj.maxZ
      ) {
        continue;
      }
      const invVs = obj.invVoxelSize;
      const vx = ((lx - obj.minX) * invVs) | 0;
      const vy = ((ly - obj.minY) * invVs) | 0;
      const vz = ((lz - obj.minZ) * invVs) | 0;
      if (vx >= 0 && vx < obj.sx && vy >= 0 && vy < obj.sy && vz >= 0 && vz < obj.sz) {
        const lazySrc = obj.lazyMirrorSource;
        if (lazySrc) {
          if (lazySrc[(vx * obj.sy + (obj.sy - 1 - vy)) * obj.sz + vz] !== 0) return true;
        } else if (obj.data[(vx * obj.sy + vy) * obj.sz + vz] !== 0) {
          return true;
        }
      }
    }
    return false;
  }

  public isSolidStaticAt = (wx: number, wy: number, wz: number): boolean => {
    if (this.sparseGrid.isSolidAt(wx, wy, wz)) return true;
    if (this.isSolidInGridAt(this.spatialCells, wx, wy, wz)) return true;
    if (this.mirrorActive && (!this.mirrorClipActive || wy <= this.mirrorClipY)) {
      this.worldToMirrorLocal(wx, wy, wz, this.tmpLocal);
      return this.isSolidInGridAt(this.mirrorSpatialCells, this.tmpLocal.x, this.tmpLocal.y, this.tmpLocal.z);
    }
    return false;
  };

  public collectWalkableTopsAt(wx: number, wz: number, out: number[]): void {
    out.length = 0;
    if (this.spatialCells.length > 0) {
      const gx = Math.floor((wx - this.gridMinX) * (1 / SPATIAL_CELL_SIZE));
      const gz = Math.floor((wz - this.gridMinZ) * (1 / SPATIAL_CELL_SIZE));
      if (gx >= 0 && gx < this.gridW && gz >= 0 && gz < this.gridH) {
        const cell = this.spatialCells[gz * this.gridW + gx];
        for (let i = 0; i < cell.length; i++) {
          const obj = cell[i];
          if (obj.solidCount <= 0) continue;
          if (wx < obj.minX || wx >= obj.maxX || wz < obj.minZ || wz >= obj.maxZ) continue;
          const vx = ((wx - obj.minX) * obj.invVoxelSize) | 0;
          const vz = ((wz - obj.minZ) * obj.invVoxelSize) | 0;
          if (vx < 0 || vx >= obj.sx || vz < 0 || vz >= obj.sz) continue;

          const data = obj.data;
          const sy = obj.sy;
          const sz = obj.sz;
          const vs = obj.voxelSize;
          const base = vx * sy * sz + vz;
          for (let y = 0; y < sy; y++) {
            if (data[base + y * sz] === 0) continue;
            if (y + 1 >= sy || data[base + (y + 1) * sz] === 0) {
              out.push(obj.minY + (y + 1) * vs);
            }
          }
        }
      }
    }
    this.sparseGrid.collectWalkableTopsAt(wx, wz, out);
  }

  private testPointSolidInGrid(cells: StaticVoxelObject[][], lx: number, ly: number, lz: number, probeRadius: number): boolean {
    let found = false;
    this.forEachInGridXZ(cells, lx - probeRadius, lx + probeRadius, lz - probeRadius, lz + probeRadius, (obj) => {
      if (found || obj.solidCount <= 0) return;
      if (
        lx < obj.worldBBoxMin.x - probeRadius || lx > obj.worldBBoxMax.x + probeRadius ||
        ly < obj.worldBBoxMin.y - probeRadius || ly > obj.worldBBoxMax.y + probeRadius ||
        lz < obj.worldBBoxMin.z - probeRadius || lz > obj.worldBBoxMax.z + probeRadius
      ) {
        return;
      }
      const invVs = 1 / obj.voxelSize;
      const cx = Math.floor((lx - obj.origin.x) * invVs);
      const cy = Math.floor((ly - obj.origin.y) * invVs);
      const cz = Math.floor((lz - obj.origin.z) * invVs);
      const step = Math.max(0, Math.ceil(probeRadius * invVs));
      const strideY = obj.sz;
      const strideX = obj.sy * obj.sz;
      const lazySrc = obj.lazyMirrorSource;
      const buf = lazySrc ?? obj.data;
      const sy1 = obj.sy - 1;
      for (let x = Math.max(0, cx - step); x <= Math.min(obj.sx - 1, cx + step); x++) {
        for (let y = Math.max(0, cy - step); y <= Math.min(obj.sy - 1, cy + step); y++) {
          const readY = lazySrc ? sy1 - y : y;
          const row = x * strideX + readY * strideY;
          for (let z = Math.max(0, cz - step); z <= Math.min(obj.sz - 1, cz + step); z++) {
            if (buf[row + z] !== 0) {
              found = true;
              return;
            }
          }
        }
      }
    });
    return found;
  }

  public testPointSolidVoxel(worldPt: THREE.Vector3, probeRadius = 0.8): boolean {
    if (this.sparseGrid.testPointSolid(worldPt.x, worldPt.y, worldPt.z, probeRadius)) return true;
    if (this.testPointSolidInGrid(this.spatialCells, worldPt.x, worldPt.y, worldPt.z, probeRadius)) return true;
    if (this.mirrorActive && (!this.mirrorClipActive || worldPt.y - probeRadius <= this.mirrorClipY)) {
      this.worldToMirrorLocal(worldPt.x, worldPt.y, worldPt.z, this.tmpLocal);
      if (this.testPointSolidInGrid(this.mirrorSpatialCells, this.tmpLocal.x, this.tmpLocal.y, this.tmpLocal.z, probeRadius)) {
        return true;
      }
    }
    if (this.zeroGravityActive) {
      for (const dyn of this.dynamicBodies.values()) {
        if (dyn.removed) continue;
        const p = dyn.mesh.position;
        const r = Math.max(dyn.halfExtents.x, dyn.halfExtents.y, dyn.halfExtents.z) + probeRadius;
        if (p.distanceToSquared(worldPt) <= r * r) return true;
      }
    }
    return false;
  }

  private raycastStaticObjectDDA(
    obj: StaticVoxelObject,
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    invDx: number, invDy: number, invDz: number,
    maxDist: number
  ): { t: number; nx: number; ny: number; nz: number } | null {
    if (obj.solidCount <= 0) return null;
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
    const lazySrc = obj.lazyMirrorSource;
    const buf = lazySrc ?? obj.data;
    const sy1 = sy - 1;

    for (let s = 0; s < maxSteps; s++) {
      const readY = lazySrc ? sy1 - vy : vy;
      if (buf[vx * strideX + readY * strideY + vz] !== 0) {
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

  private raycastGridDDA(
    cells: StaticVoxelObject[][],
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    minYBound: number, maxYBound: number,
    minT: number, maxDist: number
  ): { t: number; nx: number; ny: number; nz: number; obj: StaticVoxelObject } | null {
    if (cells.length === 0 || minT >= maxDist) return null;
    const invDx = dx !== 0 ? 1 / dx : 1e30;
    const invDy = dy !== 0 ? 1 / dy : 1e30;
    const invDz = dz !== 0 ? 1 / dz : 1e30;

    const gridMaxX = this.gridMinX + this.gridW * SPATIAL_CELL_SIZE;
    const gridMaxZ = this.gridMinZ + this.gridH * SPATIAL_CELL_SIZE;
    const gridSlab = rayAABBWithNormal(
      ox, oy, oz, invDx, invDy, invDz,
      this.gridMinX, minYBound, this.gridMinZ,
      gridMaxX, maxYBound, gridMaxZ,
      maxDist
    );
    if (!gridSlab) return null;

    const tEnter = Math.max(minT, gridSlab[0]) + 1e-4;
    const tExit = gridSlab[1];
    if (tEnter > tExit) return null;

    let bestT = maxDist;
    let bestNx = 0, bestNy = 1, bestNz = 0;
    let bestObj: StaticVoxelObject | undefined;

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
      const cell = cells[gz * this.gridW + gx];
      for (let i = 0; i < cell.length; i++) {
        const obj = cell[i];
        if (obj.lastQueryStamp === stamp) continue;
        obj.lastQueryStamp = stamp;
        const hit = this.raycastStaticObjectDDA(
          obj,
          ox + dx * minT, oy + dy * minT, oz + dz * minT,
          dx, dy, dz,
          invDx, invDy, invDz,
          bestT - minT
        );
        if (hit && hit.t + minT < bestT) {
          bestT = hit.t + minT;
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

    if (!bestObj) return null;
    return { t: bestT, nx: bestNx, ny: bestNy, nz: bestNz, obj: bestObj };
  }

  public raycastVoxels(rayOrigin: THREE.Vector3, rayDir: THREE.Vector3, maxDist = 1400): VoxelRaycastHit | null {
    const ox = rayOrigin.x;
    const oy = rayOrigin.y;
    const oz = rayOrigin.z;
    const dx = rayDir.x;
    const dy = rayDir.y;
    const dz = rayDir.z;

    let bestT = maxDist;
    let bestNx = 0, bestNy = 1, bestNz = 0;
    let bestObj: StaticVoxelObject | undefined;
    let hitSparse = false;

    const mainHit = this.raycastGridDDA(this.spatialCells, ox, oy, oz, dx, dy, dz, -200, 220, 0, bestT);
    if (mainHit) {
      bestT = mainHit.t;
      bestNx = mainHit.nx;
      bestNy = mainHit.ny;
      bestNz = mainHit.nz;
      bestObj = mainHit.obj;
    }

    const sparseHit = this.sparseGrid.raycast(ox, oy, oz, dx, dy, dz, bestT);
    if (sparseHit && sparseHit.t < bestT) {
      bestT = sparseHit.t;
      bestNx = sparseHit.nx;
      bestNy = sparseHit.ny;
      bestNz = sparseHit.nz;
      bestObj = undefined;
      hitSparse = true;
    }

    if (this.mirrorActive) {
      let mMinT = 0;
      let mMaxT = bestT;
      let skipMirror = false;
      if (this.mirrorClipActive) {
        if (oy > this.mirrorClipY) {
          if (dy >= 0) {
            skipMirror = true;
          } else {
            mMinT = (this.mirrorClipY - oy) / dy;
          }
        } else if (dy > 0) {
          mMaxT = Math.min(mMaxT, (this.mirrorClipY - oy) / dy);
        }
      }
      if (!skipMirror && mMinT < mMaxT) {
        this.worldToMirrorLocal(ox, oy, oz, this.tmpLocal);
        this.tmpDir.set(dx, dy, dz).applyQuaternion(this.invMirrorQuat);
        const mHit = this.raycastGridDDA(
          this.mirrorSpatialCells,
          this.tmpLocal.x, this.tmpLocal.y, this.tmpLocal.z,
          this.tmpDir.x, this.tmpDir.y, this.tmpDir.z,
          -220, 220,
          mMinT, mMaxT
        );
        if (mHit && mHit.t < bestT) {
          this.tmpVec.set(mHit.nx, mHit.ny, mHit.nz).applyQuaternion(this.mirrorQuat);
          bestT = mHit.t;
          bestNx = this.tmpVec.x;
          bestNy = this.tmpVec.y;
          bestNz = this.tmpVec.z;
          bestObj = mHit.obj;
        }
      }
    }

    if (this.dynamicBodies.size > 0) {
      this.dynamicBodiesRoot.updateMatrixWorld(true);
      this.tmpRaycaster.set(rayOrigin, rayDir);
      this.tmpRaycaster.far = bestT;
      const dynHits = this.tmpRaycaster.intersectObjects(this.dynamicBodiesRoot.children, false);
      if (dynHits.length > 0 && dynHits[0].distance < bestT) {
        const h = dynHits[0];
        const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
        return { point: h.point, normal: n, distance: h.distance };
      }
    }

    if (bestObj || hitSparse) {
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
    this.onVortexOccurred?.(center, radius, height, dt);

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
    const samplePt = this.tmpSamplePt;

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
    if (this.asyncSceneMutated) {
      this.asyncSceneMutated = false;
      sceneMutated = true;
    }
    if (this.sparseGrid.flushDirtyMeshes(this.world)) {
      sceneMutated = true;
    }
    if (this.mirrorPoseDirty) {
      this.mirrorPoseDirty = false;
      sceneMutated = true;
    }

    const hasPhysicsActors = this.projectiles.length > 0 || this.dynamicBodies.size > 0;
    if (hasPhysicsActors) {
      sceneMutated = true;
      const preSnap = this.breachVoxelsBeforePhysicsStep(subDt);

      if (!this.zeroGravityActive) {
        const colDeadline = performance.now() + COLLIDER_BUILD_BUDGET_MS;
        for (const dyn of this.dynamicBodies.values()) {
          if (dyn.removed || dyn.body.isSleeping()) continue;
          const t = dyn.body.translation();
          const dmx = t.x - dyn.lastColX;
          const dmy = t.y - dyn.lastColY;
          const dmz = t.z - dyn.lastColZ;
          if (dmx * dmx + dmy * dmy + dmz * dmz < 2.0) continue;
          const padX = dyn.halfExtents.x + 4.5;
          const padY = dyn.halfExtents.y + 5.0;
          const padZ = dyn.halfExtents.z + 4.5;
          if (this.ensureCollidersInAABB(t.x - padX, t.y - padY, t.z - padZ, t.x + padX, t.y + padY, t.z + padZ, colDeadline)) {
            dyn.lastColX = t.x;
            dyn.lastColY = t.y;
            dyn.lastColZ = t.z;
          }
        }
        for (const pr of this.projectiles) {
          if (pr.isMeteor || pr.isBreacher) continue;
          const t = pr.body.translation();
          const pad = pr.radius + 4.0;
          this.ensureCollidersInAABB(t.x - pad, t.y - pad, t.z - pad, t.x + pad, t.y + pad, t.z + pad, colDeadline);
        }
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

        if (this.zeroGravityActive) {
          const rHorizSq = t.x * t.x + t.z * t.z;
          const mass = dyn.body.mass();
          let fx = 0, fy = Math.sin(this.simTime * 0.45 + dyn.id * 1.13) * 0.65, fz = 0;
          if (rHorizSq > 265 * 265) {
            fx = -t.x * 0.015;
            fz = -t.z * 0.015;
          }
          if (t.y < -85) fy += 2.6;
          else if (t.y > 205) fy -= 2.6;
          dyn.body.applyImpulse({ x: fx * mass * subDt, y: fy * mass * subDt, z: fz * mass * subDt }, true);
          const av = dyn.body.angvel();
          if (Math.hypot(av.x, av.y, av.z) < 0.06) {
            dyn.body.setAngvel(
              {
                x: Math.sin(dyn.id * 2.1) * 0.14,
                y: Math.cos(dyn.id * 1.7) * 0.16,
                z: Math.sin(dyn.id * 3.3) * 0.12,
              },
              true
            );
          }
          if (t.y < -520) {
            this.removeDynamicBody(dyn);
          }
          continue;
        }

        const v = dyn.body.linvel();
        const spd = Math.hypot(v.x, v.y, v.z);
        const isGiant = dyn.solidCount > 1200;
        const slamThresh = isGiant ? 8.5 : 13.0;
        const dropThresh = isGiant ? 4.5 : 7.5;
        if (this.dynamicBodies.size <= 54 && dyn.age > 0.25 && dyn.solidCount > 40 && dyn.lastSpeed > slamThresh && dyn.lastSpeed - spd > dropThresh) {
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
    this.resetEpoch++;
    this.asyncSceneMutated = false;
    this.sparseGrid.needsConnectivity = false;
    this.sparseGrid.connectivityCooldown = 0;
    this.incursionNpcBlastTimer = 0;
    this.incursionStats = {
      totalContactVoxelsCarved: 0,
      mainVoxelsCrushed: 0,
      mirrorVoxelsCrushed: 0,
      userVoxelsCrushed: 0,
      activeOverlapPairs: 0,
      collisionTicks: 0,
    };
    this.shatterQueue = [];
    this.shatterQueueBuilt = false;
    this.setZeroGravity(false);
    this.destroyIncursionMirrorIsland();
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
    this.pendingIslandSpawns.length = 0;

    for (const slot of this.activeColliderSlots) {
      this.removeSubChunkColliders(slot.obj, slot.cIdx);
    }
    this.activeColliderSlots = [];

    for (const obj of this.staticObjects) {
      if (
        !obj.modified &&
        !obj.splitIntoChunks &&
        !obj.batchHidden &&
        obj.splitCursor === 0 &&
        obj.splitPendingChunks === 0 &&
        !obj.bfsInFlight
      ) {
        continue;
      }
      obj.data = obj.originalData;
      obj.solidCount = obj.originalSolidCount;
      obj.chunkSolidCount = obj.originalChunkSolidCount;
      obj.modified = false;
      obj.editVersion++;
      obj.bfsInFlight = false;
      obj.needsConnectivity = false;
      obj.connectivityCooldown = 0;
      obj.solidMinY = 0;
      obj.solidMaxY = obj.sy - 1;
      obj.dirtyChunks.clear();
      obj.splitCursor = 0;
      obj.splitPendingChunks = 0;
      obj.chunkMeshRevs.fill(0);
      obj.batchHidden = obj.batchBucketIdx < 0;

      if (obj.intactMesh) {
        obj.group.remove(obj.intactMesh);
        obj.intactMesh.geometry.dispose();
        obj.intactMesh = null;
      }
      for (let i = 0; i < obj.chunkMeshes.length; i++) {
        const m = obj.chunkMeshes[i];
        if (m) {
          obj.group.remove(m);
          m.geometry.dispose();
          obj.chunkMeshes[i] = null;
        }
        if (obj.chunkColliderBuilt[i] !== 0) {
          this.removeSubChunkColliders(obj, i);
        }
      }
      obj.splitIntoChunks = false;
    }

    for (let b = 0; b < SPATIAL_BUCKET_COUNT; b++) {
      const bucket = this.batchBuckets[b];
      if (!bucket || !bucket.originalIndices) continue;
      bucket.indexArray.set(bucket.originalIndices);
      bucket.indexAttr.clearUpdateRanges();
      bucket.indexAttr.needsUpdate = true;
      bucket.dirty = false;
      bucket.dirtyMin = bucket.indexArray.length;
      bucket.dirtyMax = 0;
    }

    void this.sparseGrid.loadFromStorage(this.world);
    this.onWorldReset?.();
  }
}
