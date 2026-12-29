import * as THREE from 'three';
import type { ProjectileKind } from '../types';
import { buildGreedyVoxelGeometry } from '../voxel/VoxelGreedyMesher';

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
  portalGroup: THREE.Group;
  portalUniforms: {
    uTime: { value: number };
    uOpacity: { value: number };
  };
  portalRings: THREE.InstancedMesh[];
  portalShards: THREE.InstancedMesh;
  invertedWorld: THREE.Group;
  invertedWorldMat: THREE.MeshStandardMaterial;
  clipPlane: THREE.Plane;
  lightningBolts: THREE.Group[];
  impactFlash: THREE.InstancedMesh;
}

let cachedInvertedIslandGeo: THREE.BufferGeometry | null = null;

function getInvertedIslandGeometry(): THREE.BufferGeometry {
  if (cachedInvertedIslandGeo) return cachedInvertedIslandGeo;

  const sx = 68;
  const sy = 36;
  const sz = 78;
  const vs = 3.6;
  const grid = new Uint8Array(sx * sy * sz);
  const strideY = sz;
  const strideX = sy * sz;

  const pal: [r: number, g: number, b: number, kind: number][] = [
    [0, 0, 0, 0],
    [68, 128, 56, 5],
    [52, 104, 46, 5],
    [116, 72, 54, 7],
    [142, 68, 52, 7],
    [82, 74, 86, 7],
    [54, 48, 62, 7],
    [98, 94, 96, 0],
    [226, 214, 200, 0],
    [186, 152, 122, 0],
    [112, 142, 168, 2],
    [232, 64, 74, 6],
    [32, 224, 148, 6],
    [88, 62, 46, 4],
  ];

  const cx = sx * 0.5;
  const cz = sz * 0.5;
  const deckY = 14;

  for (let x = 0; x < sx; x++) {
    for (let z = 0; z < sz; z++) {
      const dx = (x - cx) / (sx * 0.44);
      const dz = (z - cz) / (sz * 0.44);
      const ang = Math.atan2(dz, dx);
      const jitter = 0.08 * Math.sin(5 * ang + 0.4) + 0.05 * Math.cos(9 * ang - 1.0);
      const normR = Math.hypot(dx, dz) - jitter;
      if (normR > 1.0) continue;

      const inUrban = Math.abs(x - cx) <= 21 && Math.abs(z - cz) <= 25;
      const taper = Math.max(0, 1 - Math.pow(Math.max(0, normR), 1.6));
      const crag =
        3.2 * Math.sin(x * 0.24 + 0.5) * Math.cos(z * 0.22 - 0.3) +
        2.0 * Math.cos(x * 0.45 - z * 0.42);
      const spireTop = Math.min(sy - 1, Math.max(deckY + 2, Math.round(deckY + 2 + taper * 16 + taper * crag)));
      const hillDrop = inUrban
        ? 0
        : Math.max(0, Math.round((1.5 + 1.4 * Math.sin(x * 0.22) * Math.cos(z * 0.2)) * (1 - normR * 0.6)));
      const surfaceY = deckY - hillDrop;

      const isCrimsonFault = Math.abs(Math.sin(x * 0.28 + z * 0.21)) < 0.06;
      const isDoomFault = Math.abs(Math.cos(x * 0.25 - z * 0.31)) < 0.05;

      for (let y = surfaceY; y <= spireTop; y++) {
        const depthFromSurface = y - surfaceY;
        let pid: number;
        if (depthFromSurface === 0) {
          pid = inUrban ? 7 : (x + z) % 2 === 0 ? 1 : 2;
        } else if (isDoomFault && depthFromSurface > 2 && depthFromSurface < 9) {
          pid = 12;
        } else if (isCrimsonFault && depthFromSurface > 1 && depthFromSurface < 10) {
          pid = 11;
        } else if (depthFromSurface <= 1) {
          pid = 3;
        } else if (depthFromSurface <= 4) {
          pid = 4;
        } else if (depthFromSurface <= 10) {
          pid = 5;
        } else {
          pid = 6;
        }
        grid[x * strideX + y * strideY + z] = pid;
      }

      if (!inUrban && normR < 0.86 && x % 4 === 0 && z % 4 === 0) {
        const h = ((x * 73856093) ^ (z * 19349663)) & 0xff;
        if (h < 72 && surfaceY >= 4) {
          grid[x * strideX + (surfaceY - 1) * strideY + z] = 13;
          for (let tx = -1; tx <= 1; tx++) {
            for (let tz = -1; tz <= 1; tz++) {
              const nx = x + tx;
              const nz = z + tz;
              if (nx >= 0 && nx < sx && nz >= 0 && nz < sz) {
                grid[nx * strideX + (surfaceY - 2) * strideY + nz] = (nx + nz) % 2 === 0 ? 1 : 2;
              }
            }
          }
          grid[x * strideX + (surfaceY - 3) * strideY + z] = 2;
        }
      }
    }
  }

  const stampInvertedBuilding = (
    bx: number, bz: number, bw: number, bd: number, bh: number, wallPid: number, glassPid: number, roofPid: number
  ) => {
    const x0 = Math.max(1, Math.floor(cx + bx - bw * 0.5));
    const x1 = Math.min(sx - 2, Math.ceil(cx + bx + bw * 0.5));
    const z0 = Math.max(1, Math.floor(cz + bz - bd * 0.5));
    const z1 = Math.min(sz - 2, Math.ceil(cz + bz + bd * 0.5));
    const yBot = Math.max(0, deckY - bh);
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        for (let y = yBot; y < deckY; y++) {
          const isEdge = x === x0 || x === x1 || z === z0 || z === z1;
          const isRoof = y === yBot;
          const isWin = isEdge && !isRoof && (deckY - y) % 2 === 0 && (x + z) % 2 === 0;
          grid[x * strideX + y * strideY + z] = isRoof ? roofPid : isWin ? glassPid : wallPid;
        }
      }
    }
  };

  stampInvertedBuilding(3, 12, 16, 4, 5, 8, 10, 9);
  stampInvertedBuilding(3, 4, 15, 5, 6, 9, 10, 8);
  stampInvertedBuilding(14, 9, 6, 12, 5, 8, 10, 9);
  stampInvertedBuilding(1, -4, 7, 7, 8, 8, 10, 12);
  stampInvertedBuilding(-15, 9, 8, 7, 13, 8, 10, 11);
  stampInvertedBuilding(-2, 20, 18, 6, 5, 9, 10, 8);
  stampInvertedBuilding(12, -16, 14, 8, 6, 8, 10, 9);
  stampInvertedBuilding(-13, -12, 9, 9, 5, 9, 10, 8);
  stampInvertedBuilding(-13, 20, 8, 7, 4, 8, 10, 9);
  stampInvertedBuilding(14, 19, 8, 6, 4, 9, 10, 8);

  const geo = buildGreedyVoxelGeometry(
    grid, sx, sy, sz, pal, vs,
    0, 0, 0, sx, sy, sz,
    -cx * vs, -deckY * vs, -cz * vs
  );
  cachedInvertedIslandGeo = geo ?? new THREE.BoxGeometry(120, 40, 120);
  return cachedInvertedIslandGeo;
}

function buildPortalRingXY(radiusVox: number, cellSize: number, colors: number[], opacity: number, jitterAmt = 0): THREE.InstancedMesh {
  const seen = new Set<string>();
  const coords: [number, number, number][] = [];
  const steps = Math.max(48, radiusVox * 10);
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
    mesh.setColorAt(i, col);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  return mesh;
}

export function createIncursionVisual(): IncursionVisualRig {
  const group = new THREE.Group();

  const portalGroup = new THREE.Group();
  const portalUniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 1 },
  };
  const portalDiscMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: portalUniforms,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      varying vec2 vUv;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      void main() {
        float r = length(vUv);
        if (r > 1.0) discard;
        float ang = atan(vUv.y, vUv.x);

        vec2 qUv = floor(vUv * 42.0) / 42.0;
        float qr = length(qUv);
        float qAng = atan(qUv.y, qUv.x);

        float swirl1 = sin(qAng * 6.0 - qr * 16.0 + uTime * 3.8);
        float swirl2 = cos(qAng * 10.0 + qr * 22.0 - uTime * 5.2);
        float cracks = smoothstep(0.72, 0.96, abs(sin(qAng * 9.0 + sin(qr * 12.0 - uTime * 2.4) * 1.4)));
        float sparkle = step(0.92, hash21(floor(qUv * 42.0) + floor(uTime * 6.0)));

        vec3 voidCol = vec3(0.05, 0.01, 0.09);
        vec3 purpleCol = vec3(0.36, 0.06, 0.48);
        vec3 crimsonCol = vec3(0.88, 0.12, 0.22);
        vec3 doomGreen = vec3(0.10, 0.95, 0.56);
        vec3 hotWhite = vec3(0.95, 1.0, 0.96);

        vec3 col = mix(voidCol, purpleCol, smoothstep(0.15, 0.72, qr) * (0.55 + 0.45 * swirl1));
        col = mix(col, crimsonCol, smoothstep(0.45, 0.90, qr) * (0.5 + 0.5 * swirl2));
        col = mix(col, doomGreen, cracks * smoothstep(0.28, 0.95, qr) * 0.85);
        col += doomGreen * smoothstep(0.76, 0.94, r) * 1.35;
        col += hotWhite * smoothstep(0.86, 0.96, r) * 0.95;
        col += mix(crimsonCol, doomGreen, 0.5) * sparkle * 0.65;

        float edgeFade = 1.0 - smoothstep(0.90, 1.0, r);
        float alpha = clamp((0.88 * smoothstep(0.0, 0.18, r) + 0.22) * edgeFade, 0.0, 1.0) * uOpacity;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const portalDisc = new THREE.Mesh(new THREE.CircleGeometry(155, 64), portalDiscMat);
  portalGroup.add(portalDisc);

  const portalRings: THREE.InstancedMesh[] = [
    buildPortalRingXY(24, 6.2, [0xffffff, 0x6ee7b7, 0x34d399], 0.96, 0.4),
    buildPortalRingXY(27, 6.2, [0x10b981, 0x34d399, 0x059669], 0.9, 1.2),
    buildPortalRingXY(30, 6.4, [0xdc2626, 0xfb7185, 0x991b1b], 0.82, 1.8),
    buildPortalRingXY(34, 6.6, [0x7e22ce, 0x10b981, 0xef4444], 0.66, 2.5),
  ];
  portalRings[0].position.z = 4;
  portalRings[1].position.z = 1;
  portalRings[2].position.z = -3;
  portalRings[3].position.z = -7;
  for (const ring of portalRings) portalGroup.add(ring);

  const shardCount = 72;
  const shardMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  const portalShards = new THREE.InstancedMesh(VOXEL_UNIT_BOX, shardMat, shardCount);
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  const shardColors = [0x34d399, 0x10b981, 0xef4444, 0xfb7185, 0xa855f7, 0xf8fafc];
  for (let i = 0; i < shardCount; i++) {
    const a = (i / shardCount) * Math.PI * 2;
    const rad = 148 + ((i * 37) % 68);
    const zOff = ((i * 19) % 36) - 18;
    const len = 8 + ((i * 13) % 16);
    dummy.position.set(Math.cos(a) * rad, Math.sin(a) * rad, zOff);
    dummy.rotation.set(0, 0, a + Math.PI * 0.5);
    dummy.scale.set(4.5, len, 4.5);
    dummy.updateMatrix();
    portalShards.setMatrixAt(i, dummy.matrix);
    col.setHex(shardColors[i % shardColors.length]);
    portalShards.setColorAt(i, col);
  }
  portalShards.instanceMatrix.needsUpdate = true;
  if (portalShards.instanceColor) portalShards.instanceColor.needsUpdate = true;
  portalGroup.add(portalShards);
  group.add(portalGroup);

  const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  const invertedWorldMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.82,
    metalness: 0.06,
    emissive: new THREE.Color(0x2a0714),
    emissiveIntensity: 0.45,
    clippingPlanes: [clipPlane],
    clipShadows: false,
  });
  const invertedWorld = new THREE.Group();
  const islandMesh = new THREE.Mesh(getInvertedIslandGeometry(), invertedWorldMat);
  islandMesh.castShadow = false;
  islandMesh.receiveShadow = true;
  invertedWorld.add(islandMesh);
  group.add(invertedWorld);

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
      seg.scale.set(2.4, 3.8, 2.4);
      boltGrp.add(seg);
    }
    boltGrp.visible = false;
    group.add(boltGrp);
    lightningBolts.push(boltGrp);
  }

  const impactFlash = buildVoxelSphereInstanced(6, 12.0, [0xffffff, 0x6ee7b7, 0xfb7185, 0xdc2626], 0.0, true, 0.25);
  impactFlash.visible = false;
  group.add(impactFlash);

  return {
    group,
    portalGroup,
    portalUniforms,
    portalRings,
    portalShards,
    invertedWorld,
    invertedWorldMat,
    clipPlane,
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
