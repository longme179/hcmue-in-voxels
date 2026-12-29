import * as THREE from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import type { LightingMode, QualityPreset } from '../types';
import { buildGreedyVoxelGeometry } from '../voxel/VoxelGreedyMesher';

interface VoxelCloudItem {
  mesh: THREE.Mesh;
  angle: number;
  radius: number;
  y: number;
  speed: number;
  rotY: number;
}

interface FloatingVoxelRock {
  mesh: THREE.Mesh;
  angle: number;
  radiusX: number;
  radiusZ: number;
  baseY: number;
  bobAmp: number;
  bobSpeed: number;
  phase: number;
  rotSpeed: THREE.Vector3;
}

const CLOUD_TOP = 1;
const CLOUD_MID = 2;
const CLOUD_UNDERBELLY = 3;

const ROCK_GRASS = 1;
const ROCK_SOIL = 2;
const ROCK_BASALT = 3;
const ROCK_DEEP = 4;

export class SceneAtmosphere {
  public readonly scene: THREE.Scene;
  public readonly renderer: THREE.WebGLRenderer;

  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private underRimLight: THREE.DirectionalLight;
  private nightAccentLights: THREE.PointLight[] = [];

  private skyUniforms: {
    uTopColor: { value: THREE.Color };
    uMidColor: { value: THREE.Color };
    uBottomColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uStarIntensity: { value: number };
  };
  private skyMesh: THREE.Mesh;

  private cloudGroup = new THREE.Group();
  private cloudMat: THREE.MeshStandardMaterial;
  private clouds: VoxelCloudItem[] = [];

  private rockGroup = new THREE.Group();
  private rockMat: THREE.MeshStandardMaterial;
  private rocks: FloatingVoxelRock[] = [];

  private envTexture: THREE.Texture | null = null;
  private pmrem: THREE.PMREMGenerator;

  private currentLighting: LightingMode = 'sunset';
  private currentQuality: QualityPreset = 'medium';
  private elapsed = 0;

  private baseTopColor = new THREE.Color(0x212454);
  private baseMidColor = new THREE.Color(0xe27245);
  private baseBottomColor = new THREE.Color(0x462642);
  private baseSunColor = new THREE.Color(0xff9b42);
  private baseSunLightColor = new THREE.Color(0xff954d);
  private baseFogColor = new THREE.Color(0xc2705e);
  private baseCloudColor = new THREE.Color(0xffc2a3);
  private baseSunIntensity = 2.05;
  private baseFogDensity = 0.0003;
  private baseStarIntensity = 0.25;
  private incursionIntensity = 0;

  private readonly incTopColor = new THREE.Color(0x1f0524);
  private readonly incMidColor = new THREE.Color(0xb91c1c);
  private readonly incBottomColor = new THREE.Color(0x3b0718);
  private readonly incSunColor = new THREE.Color(0x34d399);
  private readonly incSunLightColor = new THREE.Color(0xff4d4d);
  private readonly incFogColor = new THREE.Color(0x7f1d1d);
  private readonly incCloudColor = new THREE.Color(0xd96b75);

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();

    this.scene.fog = new THREE.FogExp2(0xb8dbf4, 0.00024);

    this.skyUniforms = {
      uTopColor: { value: new THREE.Color(0x1f62b5) },
      uMidColor: { value: new THREE.Color(0x8ec6f2) },
      uBottomColor: { value: new THREE.Color(0xd4e7f7) },
      uSunDir: { value: new THREE.Vector3(0.55, 0.72, 0.42).normalize() },
      uSunColor: { value: new THREE.Color(0xfff5db) },
      uStarIntensity: { value: 0.0 },
    };

    const skyGeo = new THREE.SphereGeometry(2800, 28, 18);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: this.skyUniforms,
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTopColor;
        uniform vec3 uMidColor;
        uniform vec3 uBottomColor;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uStarIntensity;
        varying vec3 vWorldDir;

        float hash31(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.yzx + 33.33);
          return fract((p.x + p.y) * p.z);
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = dir.y;
          vec3 col = h >= 0.0
            ? mix(uMidColor, uTopColor, pow(clamp(h, 0.0, 1.0), 0.55))
            : mix(uMidColor, uBottomColor, pow(clamp(-h, 0.0, 1.0), 0.6));
          float sunAmt = max(dot(dir, normalize(uSunDir)), 0.0);
          col += uSunColor * (pow(sunAmt, 200.0) * 1.3 + pow(sunAmt, 14.0) * 0.22);

          if (uStarIntensity > 0.01 && h > 0.04) {
            vec3 cell = floor(dir * 240.0);
            float n = hash31(cell);
            float star = smoothstep(0.9965, 0.9998, n) * uStarIntensity * smoothstep(0.04, 0.35, h);
            col += vec3(0.9, 0.95, 1.0) * star * 1.4;
          }
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.skyMesh.frustumCulled = false;
    this.scene.add(this.skyMesh);

    this.sunLight = new THREE.DirectionalLight(0xfff4df, 1.85);
    this.sunLight.position.set(220, 310, 180);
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
    this.scene.add(this.sunLight);

    this.hemiLight = new THREE.HemisphereLight(0xb8e0ff, 0x695544, 0.65);
    this.scene.add(this.hemiLight);

    this.underRimLight = new THREE.DirectionalLight(0x7fb4e8, 0.5);
    this.underRimLight.position.set(-180, -230, -160);
    this.scene.add(this.underRimLight);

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
    this.setQuality('medium');
  }

  public async loadEnvironmentHDR(url: string): Promise<void> {
    const loader = new RGBELoader();
    return new Promise((resolve) => {
      loader.load(
        url,
        (tex) => {
          const envRT = this.pmrem.fromEquirectangular(tex);
          tex.dispose();
          this.envTexture = envRT.texture;
          this.scene.environment = this.envTexture;
          this.applyEnvIntensity();
          resolve();
        },
        undefined,
        () => resolve()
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

    const count = 46;
    for (let i = 0; i < count; i++) {
      const geo = templates[i % templates.length];
      const mesh = new THREE.Mesh(geo, this.cloudMat);
      const sc = 0.85 + ((i * 19) % 10) * 0.14;
      mesh.scale.set(sc, sc * (0.75 + (i % 3) * 0.15), sc);
      const angle = (i * 2.39996) % (Math.PI * 2);
      const radius = 65 + ((i * 67) % 690);
      const y = -124 - ((i * 37) % 140);
      const rotY = (i * 1.13) % (Math.PI * 2);
      mesh.position.set(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
      mesh.rotation.y = rotY;
      this.cloudGroup.add(mesh);
      this.clouds.push({
        mesh,
        angle,
        radius,
        y,
        speed: 0.0042 * (0.65 + ((i * 13) % 10) * 0.07),
        rotY,
      });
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
      const geo = buildGreedyVoxelGeometry(grid, s, s, s, rockPal, vs, 0, 0, 0, s, s, s, -s * vs * 0.5, -s * vs * 0.5, -s * vs * 0.5);
      if (geo) templates.push(geo);
    }

    if (templates.length === 0) return;

    const count = 18;
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(templates[i % templates.length], this.rockMat);
      const sc = 0.65 + ((i * 17) % 10) * 0.14;
      mesh.scale.setScalar(sc);
      const angle = (i / count) * Math.PI * 2 + (i % 3) * 0.1;
      const extra = 28 + ((i * 29) % 72);
      const radiusX = 245 + extra;
      const radiusZ = 305 + extra;
      const baseY = -24 - ((i * 23) % 85);
      mesh.position.set(Math.cos(angle) * radiusX, baseY, Math.sin(angle) * radiusZ);
      this.rockGroup.add(mesh);
      this.rocks.push({
        mesh,
        angle,
        radiusX,
        radiusZ,
        baseY,
        bobAmp: 2.0 + (i % 4) * 1.0,
        bobSpeed: 0.4 + (i % 6) * 0.08,
        phase: i * 1.37,
        rotSpeed: new THREE.Vector3(0.03 * ((i % 3) - 1), 0.07, 0.02 * (((i + 1) % 3) - 1)),
      });
    }
  }

  public update(dt: number): void {
    this.elapsed += dt;
    for (const c of this.clouds) {
      c.angle += c.speed * dt;
      c.mesh.position.set(Math.cos(c.angle) * c.radius, c.y, Math.sin(c.angle) * c.radius);
      c.mesh.rotation.y = c.rotY - c.angle;
    }
    for (const r of this.rocks) {
      r.angle += 0.004 * dt;
      r.mesh.rotation.x += r.rotSpeed.x * dt;
      r.mesh.rotation.y += r.rotSpeed.y * dt;
      r.mesh.rotation.z += r.rotSpeed.z * dt;
      const y = r.baseY + Math.sin(this.elapsed * r.bobSpeed + r.phase) * r.bobAmp;
      r.mesh.position.set(Math.cos(r.angle) * r.radiusX, y, Math.sin(r.angle) * r.radiusZ);
    }
  }

  public setLighting(mode: LightingMode): void {
    this.currentLighting = mode;
    if (mode === 'day') {
      this.baseTopColor.setHex(0x1f62b5);
      this.baseMidColor.setHex(0x8ec6f2);
      this.baseBottomColor.setHex(0xd4e7f7);
      this.skyUniforms.uSunDir.value.set(0.55, 0.72, 0.42).normalize();
      this.baseSunColor.setHex(0xfff5db);
      this.baseStarIntensity = 0.0;

      this.sunLight.position.set(220, 310, 180);
      this.baseSunLightColor.setHex(0xfff4df);
      this.baseSunIntensity = 1.9;
      this.hemiLight.color.setHex(0xb8e0ff);
      this.hemiLight.groundColor.setHex(0x695544);
      this.hemiLight.intensity = 0.65;
      this.underRimLight.color.setHex(0x7fb4e8);
      this.underRimLight.intensity = 0.48;
      this.baseCloudColor.setHex(0xffffff);
      this.cloudMat.opacity = 0.9;
      this.baseFogColor.setHex(0xb8dbf4);
      this.baseFogDensity = 0.00022;
      this.renderer.toneMappingExposure = 0.96;
      for (const pl of this.nightAccentLights) pl.intensity = 0;
    } else if (mode === 'sunset') {
      this.baseTopColor.setHex(0x212454);
      this.baseMidColor.setHex(0xe27245);
      this.baseBottomColor.setHex(0x462642);
      this.skyUniforms.uSunDir.value.set(-0.78, 0.22, -0.58).normalize();
      this.baseSunColor.setHex(0xff9b42);
      this.baseStarIntensity = 0.25;

      this.sunLight.position.set(-300, 120, -230);
      this.baseSunLightColor.setHex(0xff954d);
      this.baseSunIntensity = 2.05;
      this.hemiLight.color.setHex(0xf49d7a);
      this.hemiLight.groundColor.setHex(0x36263d);
      this.hemiLight.intensity = 0.58;
      this.underRimLight.color.setHex(0xc46772);
      this.underRimLight.intensity = 0.36;
      this.baseCloudColor.setHex(0xffc2a3);
      this.cloudMat.opacity = 0.88;
      this.baseFogColor.setHex(0xc2705e);
      this.baseFogDensity = 0.0003;
      this.renderer.toneMappingExposure = 0.98;
      for (const pl of this.nightAccentLights) pl.intensity = 180;
    } else {
      this.baseTopColor.setHex(0x030610);
      this.baseMidColor.setHex(0x0a1328);
      this.baseBottomColor.setHex(0x040814);
      this.skyUniforms.uSunDir.value.set(0.35, 0.55, -0.75).normalize();
      this.baseSunColor.setHex(0x88b4ff);
      this.baseStarIntensity = 1.0;

      this.sunLight.position.set(170, 250, -250);
      this.baseSunLightColor.setHex(0x6d99e8);
      this.baseSunIntensity = 0.32;
      this.hemiLight.color.setHex(0x1b305c);
      this.hemiLight.groundColor.setHex(0x0d0b17);
      this.hemiLight.intensity = 0.28;
      this.underRimLight.color.setHex(0x284b8a);
      this.underRimLight.intensity = 0.22;
      this.baseCloudColor.setHex(0x263859);
      this.cloudMat.opacity = 0.72;
      this.baseFogColor.setHex(0x081022);
      this.baseFogDensity = 0.00034;
      this.renderer.toneMappingExposure = 1.0;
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
    this.skyUniforms.uTopColor.value.copy(this.baseTopColor).lerp(this.incTopColor, t);
    this.skyUniforms.uMidColor.value.copy(this.baseMidColor).lerp(this.incMidColor, t);
    this.skyUniforms.uBottomColor.value.copy(this.baseBottomColor).lerp(this.incBottomColor, t);
    this.skyUniforms.uSunColor.value.copy(this.baseSunColor).lerp(this.incSunColor, t);
    this.skyUniforms.uStarIntensity.value = this.baseStarIntensity + (0.65 - this.baseStarIntensity) * t;
    this.sunLight.color.copy(this.baseSunLightColor).lerp(this.incSunLightColor, t);
    this.sunLight.intensity = this.baseSunIntensity + (2.35 - this.baseSunIntensity) * t;
    this.cloudMat.color.copy(this.baseCloudColor).lerp(this.incCloudColor, t);
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.copy(this.baseFogColor).lerp(this.incFogColor, t);
    fog.density = this.baseFogDensity + (0.00042 - this.baseFogDensity) * t;
  }

  public markShadowsDirty(): void {
    if (this.renderer.shadowMap.enabled) {
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  private applyEnvIntensity(): void {
    this.scene.environmentIntensity =
      this.currentLighting === 'day' ? 0.42 : this.currentLighting === 'sunset' ? 0.32 : 0.1;
  }

  public setQuality(preset: QualityPreset): void {
    this.currentQuality = preset;
    if (preset === 'high') {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
      this.renderer.shadowMap.enabled = true;
      this.sunLight.castShadow = true;
      this.sunLight.shadow.mapSize.set(2048, 2048);
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    } else if (preset === 'medium') {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
      this.renderer.shadowMap.enabled = true;
      this.sunLight.castShadow = true;
      this.sunLight.shadow.mapSize.set(1024, 1024);
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    } else {
      this.renderer.setPixelRatio(1);
      this.renderer.shadowMap.enabled = false;
      this.sunLight.castShadow = false;
    }
    this.resize(window.innerWidth, window.innerHeight);
    this.markShadowsDirty();
  }

  public render(camera: THREE.PerspectiveCamera): void {
    this.skyMesh.position.copy(camera.position);
    this.renderer.render(this.scene, camera);
  }

  public resize(width: number, height: number): void {
    this.renderer.setSize(width, height);
  }

  public getQuality(): QualityPreset {
    return this.currentQuality;
  }
}
