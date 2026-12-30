import * as THREE from 'three';
import { MeshBasicNodeMaterial, type UniformNode } from 'three/webgpu';
import {
  Fn,
  If,
  Discard,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  float,
  length,
  atan,
  sin,
  cos,
  abs,
  floor,
  fract,
  dot,
  step,
  smoothstep,
  mix,
  clamp,
  positionWorld,
  normalWorld,
  cameraPosition,
  normalize,
  pow,
  max,
} from 'three/tsl';
import type { ProjectileKind } from '../types';

export function createProjectileMesh(kind: ProjectileKind): {
  mesh: THREE.Object3D;
  radius: number;
  mass: number;
  power: number;
  speed: number;
  isBreacher?: boolean;
} {
  if (kind === 'breacher') {
    const group = new THREE.Group();
    const core = new THREE.Mesh(
      new THREE.SphereGeometry(1.75, 16, 12),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 1.35, 0.3), toneMapped: false })
    );
    group.add(core);
    const shell = new THREE.Mesh(
      new THREE.CylinderGeometry(1.3, 1.65, 3.6, 12),
      new THREE.MeshStandardMaterial({ color: 0x2a2f38, roughness: 0.35, metalness: 0.85 })
    );
    shell.rotation.x = Math.PI / 2;
    group.add(shell);
    return { mesh: group, radius: 1.9, mass: 260, power: 1650, speed: 195, isBreacher: true };
  }

  if (kind === 'boulder') {
    const geo = new THREE.DodecahedronGeometry(4.2, 1);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const n = 0.82 + 0.32 * Math.abs(Math.sin(x * 1.1 + y * 0.9) * Math.cos(z * 1.2));
      pos.setXYZ(i, x * n, y * n, z * n);
    }
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: 0x6f665e,
      roughness: 0.92,
      metalness: 0.05,
      flatShading: true,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return { mesh, radius: 4.2, mass: 520, power: 1150, speed: 125 };
  }

  if (kind === 'wreckingball') {
    const group = new THREE.Group();
    const ball = new THREE.Mesh(
      new THREE.SphereGeometry(5.2, 24, 18),
      new THREE.MeshStandardMaterial({ color: 0x22262e, roughness: 0.35, metalness: 0.88 })
    );
    ball.castShadow = true;
    group.add(ball);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.6, 0.42, 10, 20),
      new THREE.MeshStandardMaterial({ color: 0x777e88, roughness: 0.4, metalness: 0.9 })
    );
    ring.position.y = 5.4;
    group.add(ring);
    return { mesh: group, radius: 5.2, mass: 1250, power: 1850, speed: 135 };
  }

  if (kind === 'container') {
    const group = new THREE.Group();
    const bodyColor = Math.random() > 0.5 ? 0xc0392b : 0x1d5fa7;
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(11.5, 4.4, 4.6),
      new THREE.MeshStandardMaterial({ color: bodyColor, roughness: 0.55, metalness: 0.45 })
    );
    box.castShadow = true;
    box.receiveShadow = true;
    group.add(box);
    const ribMat = new THREE.MeshStandardMaterial({ color: 0x262a30, roughness: 0.5, metalness: 0.7 });
    for (let x = -4.5; x <= 4.5; x += 2.25) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.28, 4.52, 4.72), ribMat);
      rib.position.x = x;
      group.add(rib);
    }
    return { mesh: group, radius: 4.5, mass: 780, power: 1350, speed: 118 };
  }

  const bowlingKind: 'bowling' = kind;
  void bowlingKind;
  const group = new THREE.Group();
  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(5.6, 28, 22),
    new THREE.MeshStandardMaterial({ color: 0x151824, roughness: 0.14, metalness: 0.35 })
  );
  sphere.castShadow = true;
  group.add(sphere);
  const holeMat = new THREE.MeshBasicMaterial({ color: 0x050507 });
  const holeOffsets: [number, number, number][] = [
    [0, 5.45, 0.9],
    [-0.95, 5.45, -0.45],
    [0.95, 5.45, -0.45],
  ];
  for (const [hx, hy, hz] of holeOffsets) {
    const hole = new THREE.Mesh(new THREE.SphereGeometry(0.58, 10, 10), holeMat);
    hole.position.set(hx, hy, hz);
    group.add(hole);
  }
  return { mesh: group, radius: 5.6, mass: 1450, power: 2100, speed: 142 };
}

export function createMeteorMesh(radius: number): THREE.Group {
  const group = new THREE.Group();
  const rockGeo = new THREE.IcosahedronGeometry(radius, 2);
  const pos = rockGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n = 0.8 + 0.36 * Math.abs(Math.sin(x * 0.7 + y * 0.5) * Math.cos(z * 0.8));
    pos.setXYZ(i, x * n, y * n, z * n);
  }
  rockGeo.computeVertexNormals();
  const rockMat = new THREE.MeshStandardMaterial({
    color: 0x2b1812,
    emissive: new THREE.Color(0xff4a08).multiplyScalar(2.4),
    emissiveIntensity: 1.5,
    roughness: 0.85,
    flatShading: true,
  });
  group.add(new THREE.Mesh(rockGeo, rockMat));

  const auraMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.8, 1.1, 0.25),
    transparent: true,
    opacity: 0.52,
    depthWrite: false,
    toneMapped: false,
  });
  group.add(new THREE.Mesh(new THREE.SphereGeometry(radius * 1.45, 16, 12), auraMat));
  return group;
}

export function createTornadoVisual(): THREE.Group {
  const group = new THREE.Group();
  const ringCount = 22;
  for (let i = 0; i < ringCount; i++) {
    const t = i / (ringCount - 1);
    const r = 6.5 + Math.pow(t, 1.45) * 46;
    const h = t * 145;
    const torus = new THREE.Mesh(
      new THREE.TorusGeometry(r, 1.6 + t * 4.2, 8, 28),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color().setHSL(0.58, 0.14, 0.62 - t * 0.18),
        transparent: true,
        opacity: 0.28 + (1 - Math.abs(t - 0.5) * 1.6) * 0.22,
        depthWrite: false,
      })
    );
    torus.rotation.x = Math.PI / 2;
    torus.position.y = h;
    torus.userData.ringT = t;
    group.add(torus);
  }
  return group;
}

export interface HollowPurpleVisualRig {
  group: THREE.Group;
  blueOrb: THREE.Group;
  redOrb: THREE.Group;
  purpleGroup: THREE.Group;
  purpleCore: THREE.InstancedMesh;
  purpleInnerShell: THREE.InstancedMesh;
  purpleOuterShell: THREE.InstancedMesh;
  flashMesh: THREE.InstancedMesh;
  rings: THREE.InstancedMesh[];
  bolts: THREE.Group[];
  baseRadius: number;
}

const VOXEL_UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);

function buildVoxelSphereInstanced(
  radiusVox: number,
  cellSize: number,
  colors: number[],
  opacity: number,
  shellOnly: boolean,
  jitterSkip = 0,
  hdrBoost = 1.0
): THREE.InstancedMesh {
  const coords: [number, number, number][] = [];
  const rSq = radiusVox * radiusVox;
  const innerSq = Math.max(0, (radiusVox - 1.15) * (radiusVox - 1.15));
  for (let x = -radiusVox; x <= radiusVox; x++) {
    for (let y = -radiusVox; y <= radiusVox; y++) {
      for (let z = -radiusVox; z <= radiusVox; z++) {
        const dSq = x * x + y * y + z * z;
        if (dSq > rSq + 0.35) continue;
        if (shellOnly && dSq < innerSq) continue;
        if (jitterSkip > 0) {
          const h = Math.abs(Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453) % 1;
          if (h < jitterSkip) continue;
        }
        coords.push([x, y, z]);
      }
    }
  }

  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: opacity < 0.99,
    opacity,
    depthWrite: opacity >= 0.99,
    toneMapped: hdrBoost <= 1.01,
  });
  const mesh = new THREE.InstancedMesh(VOXEL_UNIT_BOX, mat, Math.max(1, coords.length));
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  for (let i = 0; i < coords.length; i++) {
    const [cx, cy, cz] = coords[i];
    dummy.position.set(cx * cellSize, cy * cellSize, cz * cellSize);
    dummy.scale.setScalar(cellSize * 0.98);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    col.setHex(colors[(Math.abs(cx * 3 + cy * 5 + cz * 7)) % colors.length]);
    if (hdrBoost > 1.01) col.multiplyScalar(hdrBoost);
    mesh.setColorAt(i, col);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return mesh;
}

function buildVoxelRingInstanced(
  radiusVox: number,
  cellSize: number,
  colors: number[],
  opacity: number,
  hdrBoost = 1.0
): THREE.InstancedMesh {
  const seen = new Set<string>();
  const coords: [number, number, number][] = [];
  const steps = Math.max(24, radiusVox * 8);
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const gx = Math.round(Math.cos(a) * radiusVox);
    const gz = Math.round(Math.sin(a) * radiusVox);
    const gy = (i % 6 === 0) ? 1 : (i % 6 === 3) ? -1 : 0;
    const key = `${gx},${gy},${gz}`;
    if (seen.has(key)) continue;
    seen.add(key);
    coords.push([gx, gy, gz]);
  }

  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity,
    depthWrite: false,
    toneMapped: hdrBoost <= 1.01,
  });
  const mesh = new THREE.InstancedMesh(VOXEL_UNIT_BOX, mat, Math.max(1, coords.length));
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  for (let i = 0; i < coords.length; i++) {
    const [cx, cy, cz] = coords[i];
    dummy.position.set(cx * cellSize, cy * cellSize, cz * cellSize);
    dummy.scale.setScalar(cellSize * 0.95);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    col.setHex(colors[i % colors.length]);
    if (hdrBoost > 1.01) col.multiplyScalar(hdrBoost);
    mesh.setColorAt(i, col);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return mesh;
}

export function createHollowPurpleVisual(scale = 1.0): HollowPurpleVisualRig {
  const group = new THREE.Group();
  const baseRadius = 8.5 * scale;
  const voxCell = 1.35 * scale;

  const blueOrb = new THREE.Group();
  blueOrb.add(buildVoxelSphereInstanced(2, voxCell * 0.9, [0xe0f2fe, 0xbae6fd], 1.0, false, 0, 2.4));
  blueOrb.add(buildVoxelSphereInstanced(3, voxCell * 1.05, [0x0ea5e9, 0x0284c7, 0x38bdf8], 0.65, true, 0.22, 1.45));
  const blueRing = buildVoxelRingInstanced(5, voxCell * 0.85, [0x38bdf8, 0x7dd3fc], 0.88, 1.8);
  blueRing.rotation.x = Math.PI / 5;
  blueOrb.add(blueRing);
  group.add(blueOrb);

  const redOrb = new THREE.Group();
  redOrb.add(buildVoxelSphereInstanced(2, voxCell * 0.9, [0xffe4e6, 0xfecdd3], 1.0, false, 0, 2.4));
  redOrb.add(buildVoxelSphereInstanced(3, voxCell * 1.05, [0xe11d48, 0xdc2626, 0xfb7185], 0.65, true, 0.22, 1.45));
  const redRing = buildVoxelRingInstanced(5, voxCell * 0.85, [0xfb7185, 0xfda4af], 0.88, 1.8);
  redRing.rotation.x = -Math.PI / 5;
  redOrb.add(redRing);
  group.add(redOrb);

  const purpleGroup = new THREE.Group();
  purpleGroup.visible = false;

  const purpleCore = buildVoxelSphereInstanced(3, voxCell * 1.15, [0xffffff, 0xfaf5ff, 0xf5d0fe], 1.0, false, 0, 2.8);
  purpleGroup.add(purpleCore);

  const purpleInnerShell = buildVoxelSphereInstanced(5, voxCell * 1.2, [0xd946ef, 0xc084fc, 0xe879f9], 0.72, true, 0.26, 1.65);
  purpleGroup.add(purpleInnerShell);

  const purpleOuterShell = buildVoxelSphereInstanced(7, voxCell * 1.32, [0x7c3aed, 0x6d28d9, 0x9333ea], 0.42, true, 0.56, 1.25);
  purpleGroup.add(purpleOuterShell);

  const rings: THREE.InstancedMesh[] = [];
  const ringSpecs = [
    { rv: 8, cs: voxCell * 1.15, cols: [0xf5d0fe, 0xe879f9], op: 0.86, rx: 0.45, ry: 0.3, hdr: 1.9 },
    { rv: 10, cs: voxCell * 1.15, cols: [0xc084fc, 0xa855f7], op: 0.74, rx: -0.75, ry: -0.9, hdr: 1.5 },
    { rv: 12, cs: voxCell * 1.1, cols: [0x7c3aed, 0x9333ea], op: 0.6, rx: 1.05, ry: 1.4, hdr: 1.25 },
  ];
  for (const rs of ringSpecs) {
    const ring = buildVoxelRingInstanced(rs.rv, rs.cs, rs.cols, rs.op, rs.hdr);
    ring.rotation.set(rs.rx, rs.ry, 0);
    purpleGroup.add(ring);
    rings.push(ring);
  }

  const bolts: THREE.Group[] = [];
  for (let i = 0; i < 6; i++) {
    const boltGrp = new THREE.Group();
    const boltMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 0.95, 2.8),
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      toneMapped: false,
    });
    for (let s = 0; s < 6; s++) {
      const seg = new THREE.Mesh(VOXEL_UNIT_BOX, boltMat);
      const sz = (1.05 - s * 0.08) * voxCell;
      seg.scale.set(sz, sz, sz);
      boltGrp.add(seg);
    }
    purpleGroup.add(boltGrp);
    bolts.push(boltGrp);
  }

  group.add(purpleGroup);

  const flashMesh = buildVoxelSphereInstanced(5, voxCell * 1.5, [0xffffff, 0xf5d0fe, 0xd946ef], 0.0, true, 0.35, 2.6);
  flashMesh.visible = false;
  group.add(flashMesh);

  return {
    group,
    blueOrb,
    redOrb,
    purpleGroup,
    purpleCore,
    purpleInnerShell,
    purpleOuterShell,
    flashMesh,
    rings,
    bolts,
    baseRadius,
  };
}

export function createOrbitalLaserVisual(): THREE.Group {
  const group = new THREE.Group();
  const beamHeight = 650;

  const core = new THREE.Mesh(
    new THREE.CylinderGeometry(1.6, 1.6, beamHeight, 16, 1, true),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.2, 3.4, 4.0),
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    })
  );
  core.position.y = beamHeight * 0.5;
  group.add(core);

  const outer = new THREE.Mesh(
    new THREE.CylinderGeometry(4.8, 4.8, beamHeight, 16, 1, true),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.3, 1.6, 3.0),
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    })
  );
  outer.position.y = beamHeight * 0.5;
  group.add(outer);

  const flare = new THREE.Mesh(
    new THREE.SphereGeometry(6.5, 16, 12),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.6, 3.2, 4.0),
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      toneMapped: false,
    })
  );
  flare.position.y = 1.5;
  group.add(flare);

  return group;
}

export interface IncursionVisualRig {
  group: THREE.Group;
  portalGroup: THREE.Group;
  portalUniforms: {
    uTime: UniformNode<'float'>;
    uOpacity: UniformNode<'float'>;
  };
  godRayGroup: THREE.Group;
  godRayUniforms: {
    uTime: UniformNode<'float'>;
    uOpacity: UniformNode<'float'>;
  };
  portalRings: THREE.InstancedMesh[];
  portalShards: THREE.InstancedMesh;
}

function buildPortalRingXY(
  radiusVox: number,
  cellSize: number,
  colors: number[],
  opacity: number,
  jitterAmt = 0,
  hdrBoost = 1.0
): THREE.InstancedMesh {
  const seen = new Set<string>();
  const coords: [number, number, number][] = [];
  const steps = Math.max(64, radiusVox * 10);
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const radJ = radiusVox + (jitterAmt > 0 ? Math.sin(a * 7 + i) * jitterAmt : 0);
    const gx = Math.round(Math.cos(a) * radJ);
    const gy = Math.round(Math.sin(a) * radJ);
    const gz = i % 5 === 0 ? 1 : i % 5 === 2 ? -1 : 0;
    const key = `${gx},${gy},${gz}`;
    if (seen.has(key)) continue;
    seen.add(key);
    coords.push([gx, gy, gz]);
  }
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity,
    depthWrite: false,
    toneMapped: hdrBoost <= 1.01,
  });
  const mesh = new THREE.InstancedMesh(VOXEL_UNIT_BOX, mat, Math.max(1, coords.length));
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  for (let i = 0; i < coords.length; i++) {
    const [cx, cy, cz] = coords[i];
    dummy.position.set(cx * cellSize, cy * cellSize, cz * cellSize);
    dummy.scale.setScalar(cellSize * 0.96);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    col.setHex(colors[i % colors.length]);
    if (hdrBoost > 1.01) col.multiplyScalar(hdrBoost);
    mesh.setColorAt(i, col);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return mesh;
}

export function createIncursionVisual(): IncursionVisualRig {
  const group = new THREE.Group();

  const portalGroup = new THREE.Group();
  portalGroup.rotation.x = Math.PI / 2;
  const portalUniforms = {
    uTime: uniform(0),
    uOpacity: uniform(1),
  };

  const portalShader = Fn(() => {
    const p = uv().mul(2.0).sub(1.0);
    const r = length(p);
    If(r.greaterThan(1.0), () => {
      Discard();
    });

    const qUv = floor(p.mul(56.0)).div(56.0);
    const qr = length(qUv);
    const qAng = atan(qUv.y, qUv.x.add(1e-5));

    const swirl1 = sin(qAng.mul(7.0).sub(qr.mul(18.0)).add(portalUniforms.uTime.mul(3.1)));
    const swirl2 = cos(qAng.mul(11.0).add(qr.mul(24.0)).sub(portalUniforms.uTime.mul(4.4)));
    const flames = smoothstep(
      0.66,
      0.96,
      abs(sin(qAng.mul(8.0).add(sin(qr.mul(14.0).sub(portalUniforms.uTime.mul(2.2))).mul(1.6))))
    );

    const hashIn = floor(qUv.mul(56.0)).add(floor(portalUniforms.uTime.mul(5.0)));
    const hp0 = fract(hashIn.mul(vec2(123.34, 456.21)));
    const hp = hp0.add(dot(hp0, hp0.add(45.32)));
    const ember = step(0.915, fract(hp.x.mul(hp.y)));

    const voidBlack = vec3(0.015, 0.008, 0.006);
    const charredAsh = vec3(0.11, 0.04, 0.02);
    const burntOrange = vec3(1.2, 0.36, 0.05);
    const moltenAmber = vec3(1.9, 0.88, 0.14);
    const hotGold = vec3(2.8, 1.85, 0.72);

    const col1 = mix(
      voidBlack,
      charredAsh,
      smoothstep(0.18, 0.65, qr).mul(swirl1.mul(0.55).add(0.45))
    );
    const col2 = mix(
      col1,
      burntOrange,
      smoothstep(0.46, 0.90, qr).mul(swirl2.mul(0.55).add(0.45))
    );
    const col3 = mix(
      col2,
      moltenAmber,
      flames.mul(smoothstep(0.32, 0.95, qr)).mul(0.82)
    );
    const col = col3
      .add(burntOrange.mul(smoothstep(0.76, 0.93, r).mul(1.35)))
      .add(hotGold.mul(smoothstep(0.86, 0.96, r).mul(0.95)))
      .add(mix(burntOrange, hotGold, 0.55).mul(ember).mul(smoothstep(0.25, 0.95, qr)).mul(0.72));

    const edgeFade = float(1.0).sub(smoothstep(0.90, 1.0, r));
    const alpha = clamp(
      smoothstep(0.0, 0.16, r).mul(0.94).add(0.30).mul(edgeFade),
      0.0,
      1.0
    ).mul(portalUniforms.uOpacity);

    return vec4(col, alpha);
  });

  const portalDiscMat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
    fog: false,
  });
  portalDiscMat.colorNode = portalShader();

  const portalDisc = new THREE.Mesh(new THREE.CircleGeometry(355, 72), portalDiscMat);
  portalGroup.add(portalDisc);

  const portalRings: THREE.InstancedMesh[] = [
    buildPortalRingXY(31, 10.6, [0xfff7ed, 0xfbbf24, 0xf97316], 0.96, 0.45, 2.2),
    buildPortalRingXY(34, 10.8, [0xf97316, 0xea580c, 0xc2410c], 0.92, 1.25, 1.45),
    buildPortalRingXY(37, 11.2, [0x110a08, 0x1c1210, 0x9a3412, 0xea580c], 0.88, 1.9),
    buildPortalRingXY(40, 11.6, [0x090605, 0x7c2d12, 0xf97316, 0x18100d], 0.76, 2.6),
  ];
  portalRings[0].position.z = 5;
  portalRings[1].position.z = 1;
  portalRings[2].position.z = -5;
  portalRings[3].position.z = -11;
  for (const ring of portalRings) portalGroup.add(ring);

  const shardCount = 88;
  const shardMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    toneMapped: false,
  });
  const portalShards = new THREE.InstancedMesh(VOXEL_UNIT_BOX, shardMat, shardCount);
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  const shardColors = [0x0d0806, 0x1f120d, 0x9a3412, 0xea580c, 0xf97316, 0xfbbf24];
  for (let i = 0; i < shardCount; i++) {
    const a = (i / shardCount) * Math.PI * 2;
    const rad = 350 + ((i * 43) % 115);
    const zOff = ((i * 23) % 44) - 22;
    const len = 14 + ((i * 17) % 26);
    dummy.position.set(Math.cos(a) * rad, Math.sin(a) * rad, zOff);
    dummy.rotation.set(0, 0, a + Math.PI * 0.5);
    dummy.scale.set(7.5, len, 7.5);
    dummy.updateMatrix();
    portalShards.setMatrixAt(i, dummy.matrix);
    const hex = shardColors[i % shardColors.length];
    col.setHex(hex);
    if (hex === 0xea580c || hex === 0xf97316 || hex === 0xfbbf24) {
      col.multiplyScalar(1.85);
    }
    portalShards.setColorAt(i, col);
  }
  portalShards.instanceMatrix.needsUpdate = true;
  if (portalShards.instanceColor) portalShards.instanceColor.needsUpdate = true;
  portalGroup.add(portalShards);
  group.add(portalGroup);

  const godRayUniforms = {
    uTime: uniform(0),
    uOpacity: uniform(0),
  };
  const godRayShader = Fn(() => {
    const vUv = uv();
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const ndotv = abs(dot(normalize(normalWorld), viewDir));
    const fresnel = pow(max(ndotv, 0.0001), 1.35);
    const vFade = smoothstep(0.0, 0.28, vUv.y).mul(float(1.0).sub(smoothstep(0.75, 1.0, vUv.y)));

    const ray1 = sin(vUv.x.mul(Math.PI * 14.0).add(godRayUniforms.uTime.mul(0.55)).sub(vUv.y.mul(2.4)))
      .mul(0.5)
      .add(0.5);
    const ray2 = sin(vUv.x.mul(Math.PI * 26.0).sub(godRayUniforms.uTime.mul(0.85)).add(vUv.y.mul(3.2)))
      .mul(0.5)
      .add(0.5);
    const rays = float(0.38).add(ray1.mul(0.36)).add(ray2.mul(0.26));

    const rayColor = mix(vec3(1.15, 0.32, 0.05), vec3(2.1, 0.92, 0.22), vUv.y);
    const alpha = fresnel.mul(vFade).mul(rays).mul(0.14).mul(godRayUniforms.uOpacity);
    return vec4(rayColor, alpha);
  });

  const godRayMat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    fog: false,
  });
  godRayMat.colorNode = godRayShader();

  const godRayGroup = new THREE.Group();
  godRayGroup.position.set(0, -228, 0);
  godRayGroup.visible = false;

  const outerCone = new THREE.Mesh(
    new THREE.CylinderGeometry(260, 440, 420, 48, 1, true),
    godRayMat
  );
  godRayGroup.add(outerCone);

  const innerCone = new THREE.Mesh(
    new THREE.CylinderGeometry(175, 340, 415, 48, 1, true),
    godRayMat
  );
  innerCone.rotation.y = 1.1;
  godRayGroup.add(innerCone);

  group.add(godRayGroup);

  return {
    group,
    portalGroup,
    portalUniforms,
    godRayGroup,
    godRayUniforms,
    portalRings,
    portalShards,
  };
}

export function createC4Mesh(): THREE.Group {
  const group = new THREE.Group();
  const pack = new THREE.Mesh(
    new THREE.BoxGeometry(1.8, 0.7, 1.2),
    new THREE.MeshStandardMaterial({ color: 0x3b4432, roughness: 0.8 })
  );
  group.add(pack);
  const led = new THREE.Mesh(
    new THREE.SphereGeometry(0.32, 10, 8),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(3.5, 0.15, 0.15), toneMapped: false })
  );
  led.position.set(0, 0.45, 0);
  led.name = 'c4_led';
  group.add(led);
  return group;
}
