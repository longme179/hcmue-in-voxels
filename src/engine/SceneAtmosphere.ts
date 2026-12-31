import * as THREE from 'three';
import { MeshBasicNodeMaterial, PMREMGenerator, RenderPipeline, WebGPURenderer, type Node } from 'three/webgpu';
import {
  abs,
  clamp,
  dot,
  exp,
  float,
  floor,
  Fn,
  fract,
  length,
  max,
  mix,
  mrt,
  normalView,
  normalize,
  output,
  pass,
  positionLocal,
  pow,
  screenUV,
  select,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import type { LightingMode, QualityPreset } from '../types';
import { buildGreedyVoxelGeometry } from '../voxel/VoxelGreedyMesher';

interface VoxelCloudItem {
  offset: number;
  angle: number;
  radius: number;
  y: number;
  speed: number;
  rotY: number;
  sc: number;
  scY: number;
}

interface CloudInstancedBatch {
  mesh: THREE.InstancedMesh;
  matrixArray: Float32Array;
  items: VoxelCloudItem[];
}

interface FloatingVoxelRock {
  offset: number;
  angle: number;
  radiusX: number;
  radiusZ: number;
  baseY: number;
  bobAmp: number;
  bobSpeed: number;
  phase: number;
  sc: number;
  rx: number;
  ry: number;
  rz: number;
  rotSpeedX: number;
  rotSpeedY: number;
  rotSpeedZ: number;
}

interface RockInstancedBatch {
  mesh: THREE.InstancedMesh;
  matrixArray: Float32Array;
  items: FloatingVoxelRock[];
}

function writeCloudMatrix(
  out: Float32Array,
  offset: number,
  px: number,
  py: number,
  pz: number,
  ry: number,
  sc: number,
  scY: number
): void {
  const c = Math.cos(ry) * sc;
  const s = Math.sin(ry) * sc;
  out[offset] = c;
  out[offset + 1] = 0;
  out[offset + 2] = -s;
  out[offset + 3] = 0;
  out[offset + 4] = 0;
  out[offset + 5] = scY;
  out[offset + 6] = 0;
  out[offset + 7] = 0;
  out[offset + 8] = s;
  out[offset + 9] = 0;
  out[offset + 10] = c;
  out[offset + 11] = 0;
  out[offset + 12] = px;
  out[offset + 13] = py;
  out[offset + 14] = pz;
  out[offset + 15] = 1;
}

function writeRockMatrix(
  out: Float32Array,
  offset: number,
  px: number,
  py: number,
  pz: number,
  rx: number,
  ry: number,
  rz: number,
  sc: number
): void {
  const a = Math.cos(rx);
  const b = Math.sin(rx);
  const c = Math.cos(ry);
  const d = Math.sin(ry);
  const e = Math.cos(rz);
  const f = Math.sin(rz);

  const ae = a * e;
  const af = a * f;
  const be = b * e;
  const bf = b * f;

  out[offset] = c * e * sc;
  out[offset + 1] = (af + be * d) * sc;
  out[offset + 2] = (bf - ae * d) * sc;
  out[offset + 3] = 0;
  out[offset + 4] = -c * f * sc;
  out[offset + 5] = (ae - bf * d) * sc;
  out[offset + 6] = (be + af * d) * sc;
  out[offset + 7] = 0;
  out[offset + 8] = d * sc;
  out[offset + 9] = -b * c * sc;
  out[offset + 10] = a * c * sc;
  out[offset + 11] = 0;
  out[offset + 12] = px;
  out[offset + 13] = py;
  out[offset + 14] = pz;
  out[offset + 15] = 1;
}

const CLOUD_TOP = 1;
const CLOUD_MID = 2;
const CLOUD_UNDERBELLY = 3;

const ROCK_GRASS = 1;
const ROCK_SOIL = 2;
const ROCK_BASALT = 3;
const ROCK_DEEP = 4;

const BLOOM_THRESHOLD = 1.04;
const SUN_DISC_BLOOM_INTENSITY = BLOOM_THRESHOLD * 1.78;

export class SceneAtmosphere {
  public readonly scene: THREE.Scene;
  public readonly renderer: WebGPURenderer;

  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private backRimLight: THREE.DirectionalLight;
  private underRimLight: THREE.DirectionalLight;
  private portalLight: THREE.PointLight;
  private nightAccentLights: THREE.PointLight[] = [];

  private readonly uTopColor = uniform(new THREE.Color(0x0d1030));
  private readonly uMidColor = uniform(new THREE.Color(0xc83d14));
  private readonly uBottomColor = uniform(new THREE.Color(0x220c1e));
  private readonly uSunDir = uniform(new THREE.Vector3(-0.78, 0.22, -0.58).normalize());
  private readonly uSunColor = uniform(new THREE.Color(0xff9636));
  private readonly uStarIntensity = uniform(0.28);

  private readonly uBloomStrength = uniform(0.5);
  private readonly uVignetteStrength = uniform(0.34);

  private skyMesh: THREE.Mesh;
  private skyMat: MeshBasicNodeMaterial;

  private cloudGroup = new THREE.Group();
  private cloudMat: THREE.MeshStandardMaterial;
  private cloudBatches: CloudInstancedBatch[] = [];

  private rockGroup = new THREE.Group();
  private rockMat: THREE.MeshStandardMaterial;
  private rockBatches: RockInstancedBatch[] = [];

  private envTexture: THREE.Texture | null = null;
  private envRenderTarget: THREE.RenderTarget | null = null;
  private pmrem: PMREMGenerator | null = null;
  private pendingHdrUrl: string | null = null;
  private hdrLoading = false;
  private baseHemiIntensity = 0.44;

  private postCamera: THREE.PerspectiveCamera | null = null;
  private renderPipeline: RenderPipeline | null = null;
  private scenePass: ReturnType<typeof pass> | null = null;
  private aoPass: ReturnType<typeof ao> | null = null;
  private bloomPass: ReturnType<typeof bloom> | null = null;

  private currentLighting: LightingMode = 'sunset';
  private currentQuality: QualityPreset = 'low';
  private elapsed = 0;

  private baseTopColor = new THREE.Color(0x0d1030);
  private baseMidColor = new THREE.Color(0xc83d14);
  private baseBottomColor = new THREE.Color(0x220c1e);
  private baseSunColor = new THREE.Color(0xff9636);
  private baseSunLightColor = new THREE.Color(0xff9244);
  private baseBackRimColor = new THREE.Color(0xff7220);
  private baseFogColor = new THREE.Color(0x6b261b);
  private baseCloudColor = new THREE.Color(0xd98a6c);
  private baseSunIntensity = 2.45;
  private baseBackRimIntensity = 1.05;
  private baseFogDensity = 0.00024;
  private baseStarIntensity = 0.28;
  private baseBloomStrength = 0.5;
  private baseVignetteStrength = 0.34;
  private incursionIntensity = 0;

  private readonly incTopColor = new THREE.Color(0x040101);
  private readonly incMidColor = new THREE.Color(0x6b1404);
  private readonly incBottomColor = new THREE.Color(0x0e0302);
  private readonly incSunColor = new THREE.Color(0xff7414);
  private readonly incSunLightColor = new THREE.Color(0xff641e);
  private readonly incBackRimColor = new THREE.Color(0xff5a12);
  private readonly incFogColor = new THREE.Color(0x240703);
  private readonly incCloudColor = new THREE.Color(0x4a1a0c);

  constructor(scene: THREE.Scene, renderer: WebGPURenderer) {
    this.scene = scene;
    this.renderer = renderer;

    this.scene.fog = new THREE.FogExp2(0xc2705e, 0.0003);

    const skyGeo = new THREE.SphereGeometry(2800, 32, 20);
    const skyColorNode = Fn(() => {
      const dir = normalize(positionLocal);
      const h = dir.y;

      const upperT = pow(clamp(h, 0.0001, 1.0), 0.55);
      const lowerT = pow(clamp(h.negate(), 0.0001, 1.0), 0.6);
      const upperCol = mix(this.uMidColor, this.uTopColor, upperT);
      const lowerCol = mix(this.uMidColor, this.uBottomColor, lowerT);
      const gradCol = select(h.greaterThanEqual(0.0), upperCol, lowerCol);

      const horizonGlow = exp(abs(h).mul(-8.0)).mul(0.22);
      const withHorizon = gradCol.add(this.uMidColor.mul(horizonGlow));

      const sunAmt = max(dot(dir, normalize(this.uSunDir)), 0.0001);
      const sunDisc = pow(sunAmt, 200.0).mul(SUN_DISC_BLOOM_INTENSITY);
      const sunHalo = pow(sunAmt, 14.0).mul(0.26);
      const withSun = withHorizon.add(this.uSunColor.mul(sunDisc.add(sunHalo)));

      const cell = floor(dir.mul(240.0));
      const p = fract(cell.mul(0.1031));
      const pDot = dot(p, vec3(p.y, p.z, p.x).add(33.33));
      const p2 = p.add(pDot);
      const n = fract(p2.x.add(p2.y).mul(p2.z));
      const starMask = smoothstep(0.9965, 0.9998, n)
        .mul(this.uStarIntensity)
        .mul(smoothstep(0.04, 0.35, h));
      const starCol = vec3(0.9, 0.95, 1.0).mul(starMask.mul(1.5));

      return withSun.add(starCol);
    })();

    this.skyMat = new MeshBasicNodeMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.skyMat.colorNode = skyColorNode;

    this.skyMesh = new THREE.Mesh(skyGeo, this.skyMat);
    this.skyMesh.frustumCulled = false;
    this.scene.add(this.skyMesh);

    this.sunLight = new THREE.DirectionalLight(0xff954d, 2.1);
    this.sunLight.position.set(-300, 120, -230);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 40;
    this.sunLight.shadow.camera.far = 960;
    const d = 290;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.14;
    this.sunLight.shadow.radius = 2.0;
    this.sunLight.shadow.autoUpdate = false;
    this.sunLight.shadow.needsUpdate = true;
    this.scene.add(this.sunLight);

    this.hemiLight = new THREE.HemisphereLight(0xf49d7a, 0x36263d, 0.58);
    this.scene.add(this.hemiLight);

    this.backRimLight = new THREE.DirectionalLight(0xff7828, 0.85);
    this.backRimLight.position.set(260, 145, -310);
    this.scene.add(this.backRimLight);

    this.underRimLight = new THREE.DirectionalLight(0xc46772, 0.36);
    this.underRimLight.position.set(-180, -230, -160);
    this.scene.add(this.underRimLight);

    this.portalLight = new THREE.PointLight(0xff6b1a, 0, 860, 1.25);
    this.portalLight.position.set(0, 392, 0);
    this.scene.add(this.portalLight);

    const nightPositions: [number, number, number][] = [
      [28, 16, 100],
      [24, 12, 44],
      [2, 16, 4],
      [90, 14, 80],
      [92, 12, 2],
    ];
    for (const [x, y, z] of nightPositions) {
      const pl = new THREE.PointLight(0xffcb82, 0, 120, 1.5);
      pl.position.set(x, y, z);
      this.scene.add(pl);
      this.nightAccentLights.push(pl);
    }

    this.cloudMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.95,
      metalness: 0.0,
      transparent: true,
      opacity: 0.9,
    });
    this.rockMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.04,
    });

    this.scene.add(this.cloudGroup);
    this.scene.add(this.rockGroup);
    this.createVoxelCloudsBelowIsland();
    this.createFloatingVoxelRocks();
    this.setLighting('sunset');
    this.setQuality('low');
  }

  public isWebGPU(): boolean {
    if (!this.renderer.initialized) return false;
    const backend = this.renderer.backend as { isWebGPUBackend?: boolean } | undefined;
    return backend?.isWebGPUBackend === true;
  }

  public setPortalLightIntensity(intensity: number): void {
    this.portalLight.intensity = Math.max(0, intensity);
  }

  public initPostProcessing(camera: THREE.PerspectiveCamera): void {
    this.postCamera = camera;
    this.rebuildPostProcessing();
  }

  private disposePostProcessing(): void {
    if (this.renderPipeline) {
      this.renderPipeline.dispose();
      this.renderPipeline = null;
    }
    if (this.aoPass) {
      this.aoPass.dispose();
      this.aoPass = null;
    }
    if (this.bloomPass) {
      this.bloomPass.dispose();
      this.bloomPass = null;
    }
    if (this.scenePass) {
      this.scenePass.dispose();
      this.scenePass = null;
    }
  }

  private rebuildPostProcessing(): void {
    this.disposePostProcessing();

    if (!this.postCamera || this.currentQuality === 'low') {
      return;
    }

    const camera = this.postCamera;
    const scenePass = pass(this.scene, camera);
    this.scenePass = scenePass;

    let litColor: Node<'vec4'> = scenePass.getTextureNode('output');

    if (this.currentQuality === 'high') {
      scenePass.setMRT(mrt({ output, normal: normalView }));
      const scenePassColor = scenePass.getTextureNode('output');
      const scenePassDepth = scenePass.getTextureNode('depth');
      const scenePassNormal = scenePass.getTextureNode('normal');

      const aoPass = ao(scenePassDepth, scenePassNormal, camera);
      aoPass.resolutionScale = 0.5;
      aoPass.radius.value = 1.8;
      aoPass.scale.value = 1.0;
      aoPass.samples.value = 8;
      this.aoPass = aoPass;

      const aoVal = aoPass.getTextureNode().r;
      const aoFactor = mix(1.0, aoVal, 0.72);
      litColor = vec4(scenePassColor.rgb.mul(aoFactor), scenePassColor.a);
    }

    const bloomPass = bloom(litColor, this.uBloomStrength, 0.55, BLOOM_THRESHOLD);
    bloomPass.setResolutionScale(0.5);
    this.bloomPass = bloomPass;

    const bloomed = litColor.add(bloomPass);
    const vigDist = length(screenUV.sub(0.5).mul(vec2(1.15, 1.0)));
    const vigFactor = float(1.0).sub(smoothstep(0.45, 1.35, vigDist).mul(this.uVignetteStrength));
    const finalOutput = vec4(bloomed.rgb.mul(vigFactor), bloomed.a);

    const pipeline = new RenderPipeline(this.renderer);
    pipeline.outputNode = finalOutput;
    this.renderPipeline = pipeline;
  }

  public registerEnvironmentHDR(url: string): void {
    this.pendingHdrUrl = url;
    if (this.currentQuality !== 'low' && !this.envTexture && !this.hdrLoading) {
      void this.loadEnvironmentHDR(url);
    }
  }

  public async loadEnvironmentHDR(url: string): Promise<void> {
    if (this.envTexture || this.hdrLoading) return;
    this.hdrLoading = true;
    if (!this.renderer.initialized) {
      await this.renderer.init();
    }
    if (!this.pmrem) {
      this.pmrem = new PMREMGenerator(this.renderer);
    }

    const loader = new HDRLoader();
    return new Promise((resolve) => {
      loader.load(
        url,
        (tex) => {
          this.hdrLoading = false;
          if (!this.pmrem) {
            tex.dispose();
            resolve();
            return;
          }
          const envRT = this.pmrem.fromEquirectangular(tex);
          tex.dispose();
          if (this.envRenderTarget) {
            this.envRenderTarget.dispose();
          }
          this.envRenderTarget = envRT;
          this.envTexture = envRT.texture;
          this.scene.environment = this.envTexture;
          this.applyEnvIntensity();
          resolve();
        },
        undefined,
        () => {
          this.hdrLoading = false;
          resolve();
        }
      );
    });
  }

  private createVoxelCloudsBelowIsland(): void {
    const cloudPal: [r: number, g: number, b: number, kind: number][] = [
      [0, 0, 0, 0],
      [246, 250, 255, 0],
      [224, 236, 248, 0],
      [196, 214, 234, 0],
    ];

    const templates: THREE.BufferGeometry[] = [];
    for (let t = 0; t < 4; t++) {
      const sx = 18 + (t % 2) * 6;
      const sy = 6;
      const sz = 14 + ((t + 1) % 2) * 4;
      const grid = new Uint8Array(sx * sy * sz);
      const strideY = sz;
      const strideX = sy * sz;

      const puffs = 5 + (t % 3);
      for (let p = 0; p < puffs; p++) {
        const px = 3 + (((p * 7 + t * 5) % 10) / 10) * (sx - 6);
        const pz = 3 + (((p * 11 + t * 3) % 10) / 10) * (sz - 6);
        const radX = 3.2 + ((p + t) % 3) * 1.4;
        const radZ = 2.8 + ((p * 2 + t) % 3) * 1.2;
        const hTop = 2.4 + ((p + t * 2) % 3) * 1.1;

        for (let x = 0; x < sx; x++) {
          for (let y = 0; y < sy; y++) {
            for (let z = 0; z < sz; z++) {
              const nx = (x + 0.5 - px) / radX;
              const nz = (z + 0.5 - pz) / radZ;
              const ny = Math.max(0, y / hTop);
              if (nx * nx + nz * nz + ny * ny * 1.1 <= 1.0) {
                const col = y === 0 ? CLOUD_UNDERBELLY : y >= hTop - 1.1 ? CLOUD_TOP : CLOUD_MID;
                grid[x * strideX + y * strideY + z] = col;
              }
            }
          }
        }
      }

      const voxSize = 4.6;
      const geo = buildGreedyVoxelGeometry(
        grid, sx, sy, sz, cloudPal, voxSize,
        0, 0, 0, sx, sy, sz,
        -sx * voxSize * 0.5, -sy * voxSize * 0.5, -sz * voxSize * 0.5
      );
      if (geo) templates.push(geo);
    }

    if (templates.length === 0) return;

    const buckets: VoxelCloudItem[][] = templates.map(() => []);
    const count = 46;
    for (let i = 0; i < count; i++) {
      const bucket = buckets[i % templates.length];
      const sc = 0.85 + ((i * 19) % 10) * 0.14;
      const scY = sc * (0.75 + (i % 3) * 0.15);
      const angle = (i * 2.39996) % (Math.PI * 2);
      const radius = 65 + ((i * 67) % 690);
      const y = -124 - ((i * 37) % 140);
      const rotY = (i * 1.13) % (Math.PI * 2);
      bucket.push({
        offset: bucket.length * 16,
        angle,
        radius,
        y,
        speed: 0.0042 * (0.65 + ((i * 13) % 10) * 0.07),
        rotY,
        sc,
        scY,
      });
    }

    for (let t = 0; t < templates.length; t++) {
      const items = buckets[t];
      if (items.length === 0) {
        templates[t].dispose();
        continue;
      }
      const mesh = new THREE.InstancedMesh(templates[t], this.cloudMat, items.length);
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      const matrixArray = mesh.instanceMatrix.array as Float32Array;
      for (let i = 0; i < items.length; i++) {
        const c = items[i];
        writeCloudMatrix(
          matrixArray,
          c.offset,
          Math.cos(c.angle) * c.radius,
          c.y,
          Math.sin(c.angle) * c.radius,
          c.rotY,
          c.sc,
          c.scY
        );
      }
      mesh.instanceMatrix.needsUpdate = true;
      this.cloudGroup.add(mesh);
      this.cloudBatches.push({ mesh, matrixArray, items });
    }
  }

  private createFloatingVoxelRocks(): void {
    const rockPal: [r: number, g: number, b: number, kind: number][] = [
      [0, 0, 0, 0],
      [74, 146, 56, 5],
      [134, 82, 52, 7],
      [82, 82, 90, 7],
      [56, 58, 68, 7],
    ];

    const templates: THREE.BufferGeometry[] = [];
    for (let t = 0; t < 3; t++) {
      const s = 7;
      const grid = new Uint8Array(s * s * s);
      for (let x = 0; x < s; x++) {
        for (let y = 0; y < s; y++) {
          for (let z = 0; z < s; z++) {
            const dx = (x - 3) / 3.0;
            const dz = (z - 3) / 3.0;
            const taper = y < 3 ? 0.45 + (y / 3) * 0.55 : 1.0 - ((y - 3) / 4.2) * 0.35;
            const jitter = 0.8 + 0.35 * Math.sin(x * 2.1 + y * 1.7 + z * 2.3 + t * 4);
            if (Math.hypot(dx, dz) <= taper * jitter) {
              const col = y >= 5 ? ROCK_GRASS : y === 4 ? ROCK_SOIL : y >= 2 ? ROCK_BASALT : ROCK_DEEP;
              grid[(x * s + y) * s + z] = col;
            }
          }
        }
      }
      const vs = 1.8;
      const geo = buildGreedyVoxelGeometry(
        grid, s, s, s, rockPal, vs,
        0, 0, 0, s, s, s,
        -s * vs * 0.5, -s * vs * 0.5, -s * vs * 0.5
      );
      if (geo) templates.push(geo);
    }

    if (templates.length === 0) return;

    const buckets: FloatingVoxelRock[][] = templates.map(() => []);
    const count = 18;
    for (let i = 0; i < count; i++) {
      const bucket = buckets[i % templates.length];
      const sc = 0.65 + ((i * 17) % 10) * 0.14;
      const angle = (i / count) * Math.PI * 2 + (i % 3) * 0.1;
      const extra = 28 + ((i * 29) % 72);
      const radiusX = 245 + extra;
      const radiusZ = 305 + extra;
      const baseY = -24 - ((i * 23) % 85);
      bucket.push({
        offset: bucket.length * 16,
        angle,
        radiusX,
        radiusZ,
        baseY,
        bobAmp: 2.0 + (i % 4) * 1.0,
        bobSpeed: 0.4 + (i % 6) * 0.08,
        phase: i * 1.37,
        sc,
        rx: 0,
        ry: 0,
        rz: 0,
        rotSpeedX: 0.03 * ((i % 3) - 1),
        rotSpeedY: 0.07,
        rotSpeedZ: 0.02 * (((i + 1) % 3) - 1),
      });
    }

    for (let t = 0; t < templates.length; t++) {
      const items = buckets[t];
      if (items.length === 0) {
        templates[t].dispose();
        continue;
      }
      const mesh = new THREE.InstancedMesh(templates[t], this.rockMat, items.length);
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      const matrixArray = mesh.instanceMatrix.array as Float32Array;
      for (let i = 0; i < items.length; i++) {
        const r = items[i];
        writeRockMatrix(
          matrixArray,
          r.offset,
          Math.cos(r.angle) * r.radiusX,
          r.baseY,
          Math.sin(r.angle) * r.radiusZ,
          r.rx,
          r.ry,
          r.rz,
          r.sc
        );
      }
      mesh.instanceMatrix.needsUpdate = true;
      this.rockGroup.add(mesh);
      this.rockBatches.push({ mesh, matrixArray, items });
    }
  }

  public update(dt: number): void {
    this.elapsed += dt;
    for (let b = 0; b < this.cloudBatches.length; b++) {
      const batch = this.cloudBatches[b];
      const arr = batch.matrixArray;
      const items = batch.items;
      for (let i = 0; i < items.length; i++) {
        const c = items[i];
        c.angle += c.speed * dt;
        writeCloudMatrix(
          arr,
          c.offset,
          Math.cos(c.angle) * c.radius,
          c.y,
          Math.sin(c.angle) * c.radius,
          c.rotY - c.angle,
          c.sc,
          c.scY
        );
      }
      batch.mesh.instanceMatrix.needsUpdate = true;
    }
    for (let b = 0; b < this.rockBatches.length; b++) {
      const batch = this.rockBatches[b];
      const arr = batch.matrixArray;
      const items = batch.items;
      for (let i = 0; i < items.length; i++) {
        const r = items[i];
        r.angle += 0.004 * dt;
        r.rx += r.rotSpeedX * dt;
        r.ry += r.rotSpeedY * dt;
        r.rz += r.rotSpeedZ * dt;
        const y = r.baseY + Math.sin(this.elapsed * r.bobSpeed + r.phase) * r.bobAmp;
        writeRockMatrix(
          arr,
          r.offset,
          Math.cos(r.angle) * r.radiusX,
          y,
          Math.sin(r.angle) * r.radiusZ,
          r.rx,
          r.ry,
          r.rz,
          r.sc
        );
      }
      batch.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  public setLighting(mode: LightingMode): void {
    this.currentLighting = mode;
    if (mode === 'day') {
      this.baseTopColor.setHex(0x1048a0);
      this.baseMidColor.setHex(0x58a6e8);
      this.baseBottomColor.setHex(0xa8d4f5);
      this.uSunDir.value.set(0.55, 0.72, 0.42).normalize();
      this.baseSunColor.setHex(0xfff5db);
      this.baseStarIntensity = 0.0;

      this.sunLight.position.set(220, 310, 180);
      this.baseSunLightColor.setHex(0xfff4df);
      this.baseSunIntensity = 2.1;
      this.hemiLight.color.setHex(0xb8e0ff);
      this.hemiLight.groundColor.setHex(0x695544);
      this.baseHemiIntensity = 0.56;
      this.baseBackRimColor.setHex(0xffe2be);
      this.baseBackRimIntensity = 0.36;
      this.underRimLight.color.setHex(0x7fb4e8);
      this.underRimLight.intensity = 0.44;
      this.baseCloudColor.setHex(0xffffff);
      this.cloudMat.opacity = 0.9;
      this.baseFogColor.setHex(0x8ac2ee);
      this.baseFogDensity = 0.00018;
      this.baseBloomStrength = 0.32;
      this.baseVignetteStrength = 0.22;
      this.renderer.toneMappingExposure = 1.02;
      for (const pl of this.nightAccentLights) pl.intensity = 0;
    } else if (mode === 'sunset') {
      this.baseTopColor.setHex(0x0d1030);
      this.baseMidColor.setHex(0xc83d14);
      this.baseBottomColor.setHex(0x220c1e);
      this.uSunDir.value.set(-0.78, 0.22, -0.58).normalize();
      this.baseSunColor.setHex(0xff9636);
      this.baseStarIntensity = 0.28;

      this.sunLight.position.set(-300, 120, -230);
      this.baseSunLightColor.setHex(0xff9244);
      this.baseSunIntensity = 2.45;
      this.hemiLight.color.setHex(0xe88b68);
      this.hemiLight.groundColor.setHex(0x261a2e);
      this.baseHemiIntensity = 0.44;
      this.baseBackRimColor.setHex(0xff7220);
      this.baseBackRimIntensity = 1.05;
      this.underRimLight.color.setHex(0xb85560);
      this.underRimLight.intensity = 0.34;
      this.baseCloudColor.setHex(0xd98a6c);
      this.cloudMat.opacity = 0.88;
      this.baseFogColor.setHex(0x6b261b);
      this.baseFogDensity = 0.00024;
      this.baseBloomStrength = 0.5;
      this.baseVignetteStrength = 0.34;
      this.renderer.toneMappingExposure = 1.0;
      for (const pl of this.nightAccentLights) pl.intensity = 180;
    } else {
      this.baseTopColor.setHex(0x030610);
      this.baseMidColor.setHex(0x0a1328);
      this.baseBottomColor.setHex(0x040814);
      this.uSunDir.value.set(0.35, 0.55, -0.75).normalize();
      this.baseSunColor.setHex(0x88b4ff);
      this.baseStarIntensity = 1.0;

      this.sunLight.position.set(170, 250, -250);
      this.baseSunLightColor.setHex(0x6d99e8);
      this.baseSunIntensity = 0.32;
      this.hemiLight.color.setHex(0x1b305c);
      this.hemiLight.groundColor.setHex(0x0d0b17);
      this.baseHemiIntensity = 0.28;
      this.baseBackRimColor.setHex(0x4c78c8);
      this.baseBackRimIntensity = 0.42;
      this.underRimLight.color.setHex(0x284b8a);
      this.underRimLight.intensity = 0.22;
      this.baseCloudColor.setHex(0x263859);
      this.cloudMat.opacity = 0.72;
      this.baseFogColor.setHex(0x081022);
      this.baseFogDensity = 0.00034;
      this.baseBloomStrength = 0.66;
      this.baseVignetteStrength = 0.34;
      this.renderer.toneMappingExposure = 1.04;
      for (const pl of this.nightAccentLights) pl.intensity = 420;
    }
    this.applyIncursionBlend();
    this.applyEnvIntensity();
    this.markShadowsDirty();
  }

  public setIncursionIntensity(amount: number): void {
    const clamped = Math.max(0, Math.min(1, amount));
    if (Math.abs(clamped - this.incursionIntensity) < 0.002) return;
    this.incursionIntensity = clamped;
    this.applyIncursionBlend();
  }

  private applyIncursionBlend(): void {
    const t = this.incursionIntensity;
    this.uTopColor.value.copy(this.baseTopColor).lerp(this.incTopColor, t);
    this.uMidColor.value.copy(this.baseMidColor).lerp(this.incMidColor, t);
    this.uBottomColor.value.copy(this.baseBottomColor).lerp(this.incBottomColor, t);
    this.uSunColor.value.copy(this.baseSunColor).lerp(this.incSunColor, t);
    this.uStarIntensity.value = this.baseStarIntensity + (0.65 - this.baseStarIntensity) * t;
    this.sunLight.color.copy(this.baseSunLightColor).lerp(this.incSunLightColor, t);
    this.sunLight.intensity = this.baseSunIntensity + (1.75 - this.baseSunIntensity) * t;
    this.backRimLight.color.copy(this.baseBackRimColor).lerp(this.incBackRimColor, t);
    this.backRimLight.intensity = this.baseBackRimIntensity + (1.85 - this.baseBackRimIntensity) * t;
    this.cloudMat.color.copy(this.baseCloudColor).lerp(this.incCloudColor, t);
    this.uBloomStrength.value = this.baseBloomStrength + (1.05 - this.baseBloomStrength) * t;
    this.uVignetteStrength.value = this.baseVignetteStrength + (0.46 - this.baseVignetteStrength) * t;
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.copy(this.baseFogColor).lerp(this.incFogColor, t);
    fog.density = this.baseFogDensity + (0.00030 - this.baseFogDensity) * t;
  }

  public markShadowsDirty(): void {
    if (this.renderer.shadowMap.enabled && this.sunLight.castShadow) {
      this.sunLight.shadow.needsUpdate = true;
    }
  }

  private applyEnvIntensity(): void {
    this.scene.environmentIntensity =
      this.currentLighting === 'day' ? 0.38 : this.currentLighting === 'sunset' ? 0.28 : 0.12;
    const bounceLift = this.envTexture ? 0 : this.currentLighting === 'night' ? 0.06 : 0.12;
    this.hemiLight.intensity = this.baseHemiIntensity + bounceLift;
  }

  public setQuality(preset: QualityPreset): void {
    this.currentQuality = preset;
    if (preset === 'high') {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
      this.renderer.shadowMap.enabled = true;
      this.sunLight.castShadow = true;
      this.sunLight.shadow.mapSize.set(2048, 2048);
    } else if (preset === 'medium') {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
      this.renderer.shadowMap.enabled = true;
      this.sunLight.castShadow = true;
      this.sunLight.shadow.mapSize.set(1024, 1024);
    } else {
      this.renderer.setPixelRatio(1);
      this.renderer.shadowMap.enabled = false;
      this.sunLight.castShadow = false;
    }
    if (preset !== 'low' && this.pendingHdrUrl && !this.envTexture && !this.hdrLoading) {
      void this.loadEnvironmentHDR(this.pendingHdrUrl);
    }
    this.applyEnvIntensity();
    if (this.postCamera) {
      this.rebuildPostProcessing();
    }
    this.resize(window.innerWidth, window.innerHeight);
    this.markShadowsDirty();
  }

  public render(camera: THREE.PerspectiveCamera): void {
    if (!this.renderer.initialized) return;
    this.skyMesh.position.copy(camera.position);
    if (this.renderPipeline && this.currentQuality !== 'low') {
      this.renderPipeline.render();
    } else {
      this.renderer.render(this.scene, camera);
    }
  }

  public resize(width: number, height: number): void {
    this.renderer.setSize(width, height);
  }

  public getQuality(): QualityPreset {
    return this.currentQuality;
  }

  public dispose(): void {
    this.disposePostProcessing();
    if (this.pmrem) {
      this.pmrem.dispose();
      this.pmrem = null;
    }
    if (this.envRenderTarget) {
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }
    this.envTexture = null;
    for (const batch of this.cloudBatches) {
      batch.mesh.geometry.dispose();
      batch.mesh.dispose();
    }
    this.cloudBatches.length = 0;
    for (const batch of this.rockBatches) {
      batch.mesh.geometry.dispose();
      batch.mesh.dispose();
    }
    this.rockBatches.length = 0;
    this.skyMesh.geometry.dispose();
    this.skyMat.dispose();
    this.cloudMat.dispose();
    this.rockMat.dispose();
  }
}
