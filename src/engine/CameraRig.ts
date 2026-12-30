import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CameraMode, CameraPreset } from '../types';

export const CAMERA_PRESETS: CameraPreset[] = [
  {
    id: 'island_hero',
    label: 'Island',
    pos: [370, 148, 415],
    target: [-8, -22, -10],
  },
  {
    id: 'block_a',
    label: 'Block A',
    pos: [28, 24, 172],
    target: [28, 12, 100],
  },
  {
    id: 'library_baobab',
    label: 'Library G',
    pos: [-82, 28, -8],
    target: [-20, 18, -46],
  },
  {
    id: 'sanh_b',
    label: 'Hall B',
    pos: [-20, 17, 88],
    target: [24, 5, 44],
  },
  {
    id: 'canteen_c',
    label: 'Block C',
    pos: [136, 20, 120],
    target: [88, 10, 80],
  },
  {
    id: 'gym_court_m',
    label: 'Gym',
    pos: [128, 24, 44],
    target: [90, 6, 0],
  },
  {
    id: 'underside',
    label: 'Underside',
    pos: [375, -62, 390],
    target: [-10, -56, -10],
  },
];

const CAMERA_NEAR_M = 1.8;
const CAMERA_FAR_M = 4500;
const MOUSE_BUTTON_MIDDLE = 1;
const MOUSE_BUTTON_RIGHT = 2;

export class CameraRig {
  public readonly camera: THREE.PerspectiveCamera;
  public readonly controls: OrbitControls;
  private mode: CameraMode = 'orbit';

  private keys = new Set<string>();
  private droneLooking = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private yaw = 0;
  private pitch = 0;

  private animActive = false;
  private animElapsed = 0;
  private animDuration = 0.85;
  private animStartPos = new THREE.Vector3();
  private animEndPos = new THREE.Vector3();
  private animStartTarget = new THREE.Vector3();
  private animEndTarget = new THREE.Vector3();

  private tmpForward = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();
  private tmpMove = new THREE.Vector3();

  constructor(domElement: HTMLElement) {
    this.camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, CAMERA_NEAR_M, CAMERA_FAR_M);
    const hero = CAMERA_PRESETS[0];
    this.camera.position.set(...hero.pos);

    this.controls = new OrbitControls(this.camera, domElement);
    this.controls.target.set(...hero.target);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.maxDistance = 2100;
    this.controls.minDistance = 5;
    this.controls.maxPolarAngle = Math.PI * 0.92;
    this.controls.screenSpacePanning = true;
    this.controls.update();

    this.syncEulerFromCamera();
    this.bindEvents(domElement);
  }

  private bindEvents(domElement: HTMLElement): void {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.droneLooking = false;
    });

    domElement.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'drone') return;
      if (e.button === MOUSE_BUTTON_RIGHT || e.button === MOUSE_BUTTON_MIDDLE) {
        this.droneLooking = true;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
        this.animActive = false;
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.droneLooking || this.mode !== 'drone') return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.yaw -= dx * 0.0032;
      this.pitch = Math.max(-Math.PI * 0.48, Math.min(Math.PI * 0.48, this.pitch - dy * 0.0032));
      const euler = new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ');
      this.camera.quaternion.setFromEuler(euler);
    });

    window.addEventListener('pointerup', () => {
      this.droneLooking = false;
    });

    domElement.addEventListener('contextmenu', (e) => {
      if (this.mode === 'drone') e.preventDefault();
    });
  }

  private syncEulerFromCamera(): void {
    const euler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.yaw = euler.y;
    this.pitch = Math.max(-Math.PI * 0.48, Math.min(Math.PI * 0.48, euler.x));
  }

  public setMode(mode: CameraMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.animActive = false;
    if (mode === 'drone') {
      this.controls.enabled = false;
      this.syncEulerFromCamera();
    } else {
      this.camera.getWorldDirection(this.tmpForward);
      this.controls.target.copy(this.camera.position).addScaledVector(this.tmpForward, 65);
      this.controls.enabled = true;
      this.controls.update();
    }
  }

  public getMode(): CameraMode {
    return this.mode;
  }

  public setOrbitEnabled(enabled: boolean): void {
    if (this.mode === 'orbit') {
      this.controls.enabled = enabled;
    }
  }

  public flyToPreset(presetId: string): void {
    const p = CAMERA_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    this.animStartPos.copy(this.camera.position);
    this.animEndPos.set(...p.pos);
    this.animStartTarget.copy(this.controls.target);
    this.animEndTarget.set(...p.target);
    this.animElapsed = 0;
    this.animActive = true;
  }

  public update(dt: number): void {
    if (this.animActive) {
      this.animElapsed += dt;
      const t = Math.min(1, this.animElapsed / this.animDuration);
      const ease = 1 - Math.pow(1 - t, 3);
      this.camera.position.lerpVectors(this.animStartPos, this.animEndPos, ease);
      this.controls.target.lerpVectors(this.animStartTarget, this.animEndTarget, ease);
      this.camera.lookAt(this.controls.target);
      this.syncEulerFromCamera();
      if (t >= 1) {
        this.animActive = false;
        this.controls.update();
      }
      return;
    }

    if (this.mode === 'orbit') {
      this.controls.update();
      return;
    }

    const speed = (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 135 : 42) * dt;
    this.tmpMove.set(0, 0, 0);
    this.camera.getWorldDirection(this.tmpForward);
    this.tmpRight.crossVectors(this.tmpForward, THREE.Object3D.DEFAULT_UP).normalize();

    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) this.tmpMove.add(this.tmpForward);
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) this.tmpMove.sub(this.tmpForward);
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) this.tmpMove.add(this.tmpRight);
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) this.tmpMove.sub(this.tmpRight);
    if (this.keys.has('KeyE') || this.keys.has('Space')) this.tmpMove.y += 1;
    if (this.keys.has('KeyQ') || this.keys.has('KeyC')) this.tmpMove.y -= 1;

    if (this.tmpMove.lengthSq() > 0) {
      this.tmpMove.normalize().multiplyScalar(speed);
      this.camera.position.add(this.tmpMove);
    }
  }

  public resize(width: number, height: number): void {
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }
}
