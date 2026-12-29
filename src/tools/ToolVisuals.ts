import * as THREE from 'three';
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
      new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 1.35, 0.3) })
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
  jitterSkip = 0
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
  opacity: number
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
  blueOrb.add(buildVoxelSphereInstanced(2, voxCell * 0.9, [0xe0f2fe, 0xbae6fd], 1.0, false));
  blueOrb.add(buildVoxelSphereInstanced(3, voxCell * 1.05, [0x0ea5e9, 0x0284c7, 0x38bdf8], 0.65, true, 0.22));
  const blueRing = buildVoxelRingInstanced(5, voxCell * 0.85, [0x38bdf8, 0x7dd3fc], 0.88);
  blueRing.rotation.x = Math.PI / 5;
  blueOrb.add(blueRing);
  group.add(blueOrb);

  const redOrb = new THREE.Group();
  redOrb.add(buildVoxelSphereInstanced(2, voxCell * 0.9, [0xffe4e6, 0xfecdd3], 1.0, false));
  redOrb.add(buildVoxelSphereInstanced(3, voxCell * 1.05, [0xe11d48, 0xdc2626, 0xfb7185], 0.65, true, 0.22));
  const redRing = buildVoxelRingInstanced(5, voxCell * 0.85, [0xfb7185, 0xfda4af], 0.88);
  redRing.rotation.x = -Math.PI / 5;
  redOrb.add(redRing);
  group.add(redOrb);

  const purpleGroup = new THREE.Group();
  purpleGroup.visible = false;

  const purpleCore = buildVoxelSphereInstanced(3, voxCell * 1.15, [0xffffff, 0xfaf5ff, 0xf5d0fe], 1.0, false);
  purpleGroup.add(purpleCore);

  const purpleInnerShell = buildVoxelSphereInstanced(5, voxCell * 1.2, [0xd946ef, 0xc084fc, 0xe879f9], 0.72, true, 0.26);
  purpleGroup.add(purpleInnerShell);

  const purpleOuterShell = buildVoxelSphereInstanced(7, voxCell * 1.32, [0x7c3aed, 0x6d28d9, 0x9333ea], 0.42, true, 0.56);
  purpleGroup.add(purpleOuterShell);

  const rings: THREE.InstancedMesh[] = [];
  const ringSpecs = [
    { rv: 8, cs: voxCell * 1.15, cols: [0xf5d0fe, 0xe879f9], op: 0.86, rx: 0.45, ry: 0.3 },
    { rv: 10, cs: voxCell * 1.15, cols: [0xc084fc, 0xa855f7], op: 0.74, rx: -0.75, ry: -0.9 },
    { rv: 12, cs: voxCell * 1.1, cols: [0x7c3aed, 0x9333ea], op: 0.6, rx: 1.05, ry: 1.4 },
  ];
  for (const rs of ringSpecs) {
    const ring = buildVoxelRingInstanced(rs.rv, rs.cs, rs.cols, rs.op);
    ring.rotation.set(rs.rx, rs.ry, 0);
    purpleGroup.add(ring);
    rings.push(ring);
  }

  const bolts: THREE.Group[] = [];
  for (let i = 0; i < 6; i++) {
    const boltGrp = new THREE.Group();
    const boltMat = new THREE.MeshBasicMaterial({
      color: i % 2 === 0 ? 0xf5d0fe : 0xc084fc,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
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

  const flashMesh = buildVoxelSphereInstanced(5, voxCell * 1.5, [0xffffff, 0xf5d0fe, 0xd946ef], 0.0, true, 0.35);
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
    })
  );
  flare.position.y = 1.5;
  group.add(flare);

  return group;
}

export interface IncursionVisualRig {
  group: THREE.Group;
  invertedWorld: THREE.Group;
  riftGroup: THREE.Group;
  riftRings: THREE.InstancedMesh[];
  lightningBolts: THREE.Group[];
  impactFlash: THREE.InstancedMesh;
}

export function createIncursionVisual(): IncursionVisualRig {
  const group = new THREE.Group();

  const invertedWorld = new THREE.Group();
  const blocks: { x: number; y: number; z: number; sx: number; sy: number; sz: number; col: number }[] = [];
  const cell = 7.5;
  const rad = 11;

  for (let ix = -rad; ix <= rad; ix++) {
    for (let iz = -rad; iz <= rad; iz++) {
      const dist = Math.hypot(ix, iz);
      const ang = Math.atan2(iz, ix);
      const rim = rad - 1.1 + 1.4 * Math.sin(ang * 5 + 0.6) + 0.9 * Math.cos(ang * 9 - 0.5);
      if (dist > rim) continue;

      const norm = dist / Math.max(1, rim);
      const thickness = Math.max(1, Math.round((1 - norm * norm) * 4.5));
      const isFault = Math.abs(Math.sin(ix * 0.45 + iz * 0.35)) < 0.14;
      const isDoomSeam = Math.abs(Math.cos(ix * 0.38 - iz * 0.52)) < 0.11;

      const topH = thickness * cell;
      blocks.push({
        x: ix * cell,
        y: topH * 0.5,
        z: iz * cell,
        sx: cell * 0.99,
        sy: topH,
        sz: cell * 0.99,
        col: isDoomSeam ? 0x10b981 : isFault ? 0xdc2626 : (ix + iz) % 2 === 0 ? 0x2a1426 : 0x3f1d2e,
      });

      if (norm < 0.84) {
        const hHash = Math.abs(Math.sin(ix * 12.9898 + iz * 78.233) * 43758.5453) % 1;
        if (hHash > 0.34) {
          const towerH = (1.5 + Math.pow(hHash, 2) * 5.2) * cell * (1.1 - norm * 0.5);
          const towerCol =
            isDoomSeam && hHash > 0.72
              ? 0x34d399
              : isFault && hHash > 0.65
                ? 0xef4444
                : hHash > 0.78
                  ? 0x6b2140
                  : hHash > 0.55
                    ? 0x451a2e
                    : 0x271222;
          blocks.push({
            x: ix * cell,
            y: -towerH * 0.5,
            z: iz * cell,
            sx: cell * (0.72 + (hHash % 0.24)),
            sy: towerH,
            sz: cell * (0.72 + ((hHash * 3.1) % 0.24)),
            col: towerCol,
          });
        }
      }
    }
  }

  const worldMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.75,
    metalness: 0.12,
    emissive: new THREE.Color(0x280614),
    emissiveIntensity: 0.65,
  });
  const worldInst = new THREE.InstancedMesh(VOXEL_UNIT_BOX, worldMat, Math.max(1, blocks.length));
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    dummy.position.set(b.x, b.y, b.z);
    dummy.scale.set(b.sx, b.sy, b.sz);
    dummy.updateMatrix();
    worldInst.setMatrixAt(i, dummy.matrix);
    col.setHex(b.col);
    worldInst.setColorAt(i, col);
  }
  worldInst.instanceMatrix.needsUpdate = true;
  if (worldInst.instanceColor) worldInst.instanceColor.needsUpdate = true;
  invertedWorld.add(worldInst);
  group.add(invertedWorld);

  const riftGroup = new THREE.Group();
  const riftRings: THREE.InstancedMesh[] = [
    buildVoxelRingInstanced(14, 5.2, [0x10b981, 0x6ee7b7, 0x34d399], 0.92),
    buildVoxelRingInstanced(18, 5.8, [0xdc2626, 0xfb7185, 0xef4444], 0.78),
    buildVoxelRingInstanced(22, 6.2, [0x7e22ce, 0x10b981, 0xb91c1c], 0.62),
  ];
  riftRings[0].rotation.x = 0.08;
  riftRings[1].rotation.z = -0.1;
  riftRings[2].rotation.x = -0.06;
  for (const r of riftRings) riftGroup.add(r);
  group.add(riftGroup);

  const lightningBolts: THREE.Group[] = [];
  for (let i = 0; i < 10; i++) {
    const boltGrp = new THREE.Group();
    const isGreen = i % 2 === 0;
    const boltMat = new THREE.MeshBasicMaterial({
      color: isGreen ? 0x34d399 : 0xfb7185,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    for (let s = 0; s < 8; s++) {
      const seg = new THREE.Mesh(VOXEL_UNIT_BOX, boltMat);
      seg.scale.set(2.4, 3.6, 2.4);
      boltGrp.add(seg);
    }
    group.add(boltGrp);
    lightningBolts.push(boltGrp);
  }

  const impactFlash = buildVoxelSphereInstanced(6, 11.0, [0xffffff, 0x6ee7b7, 0xfb7185, 0xdc2626], 0.0, true, 0.25);
  impactFlash.visible = false;
  group.add(impactFlash);

  return {
    group,
    invertedWorld,
    riftGroup,
    riftRings,
    lightningBolts,
    impactFlash,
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
    new THREE.MeshBasicMaterial({ color: new THREE.Color(3.5, 0.15, 0.15) })
  );
  led.position.set(0, 0.45, 0);
  led.name = 'c4_led';
  group.add(led);
  return group;
}
