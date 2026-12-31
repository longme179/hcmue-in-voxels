#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const BRIDGE = 'http://127.0.0.1:7373';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PNG = path.resolve(__dirname, '..', 'public', 'og_preview.png');
const OUT_PXO = '/home/kimhoanglong/.gemini/antigravity/brain/5866f7b0-ee38-4494-913c-72981aab4d23/scratch/og_preview.pxo';

const W = 400;
const H = 210;

async function cmd(tool, params = {}) {
  const res = await fetch(`${BRIDGE}/command`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tool, params }),
  });
  const json = await res.json();
  if (!json.success) {
    throw new Error(`Pixelorama cmd '${tool}' failed: ${json.error || JSON.stringify(json)}`);
  }
  return json.data;
}

class PixelLayer {
  constructor(name) {
    this.name = name;
    this.grid = new Array(W * H).fill(null);
  }
  px(x, y, col) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || ix >= W || iy < 0 || iy >= H) return;
    this.grid[iy * W + ix] = col;
  }
  rect(x, y, w, h, col) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(W, Math.floor(x + w));
    const y1 = Math.min(H, Math.floor(y + h));
    for (let yy = y0; yy < y1; yy++) {
      const row = yy * W;
      for (let xx = x0; xx < x1; xx++) {
        this.grid[row + xx] = col;
      }
    }
  }
  line(x1, y1, x2, y2, col) {
    let ax = Math.round(x1), ay = Math.round(y1);
    const bx = Math.round(x2), by = Math.round(y2);
    const dx = Math.abs(bx - ax), dy = Math.abs(by - ay);
    const sx = ax < bx ? 1 : -1;
    const sy = ay < by ? 1 : -1;
    let err = dx - dy;
    while (true) {
      this.px(ax, ay, col);
      if (ax === bx && ay === by) break;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; ax += sx; }
      if (e2 < dx) { err += dx; ay += sy; }
    }
  }
  fillPoly(pts, colFn) {
    let minY = H, maxY = -1;
    for (const pt of pts) {
      if (pt[1] < minY) minY = pt[1];
      if (pt[1] > maxY) maxY = pt[1];
    }
    minY = Math.max(0, Math.floor(minY));
    maxY = Math.min(H - 1, Math.ceil(maxY));
    for (let y = minY; y <= maxY; y++) {
      const syLine = y + 0.5;
      const xs = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if ((a[1] <= syLine && b[1] > syLine) || (b[1] <= syLine && a[1] > syLine)) {
          const t = (syLine - a[1]) / (b[1] - a[1]);
          xs.push(a[0] + t * (b[0] - a[0]));
        }
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const xStart = Math.max(0, Math.ceil(xs[i] - 0.5));
        const xEnd = Math.min(W - 1, Math.floor(xs[i + 1] - 0.5));
        for (let x = xStart; x <= xEnd; x++) {
          this.px(x, y, typeof colFn === 'function' ? colFn(x, y) : colFn);
        }
      }
    }
  }
  async flush(isFirstLayer = false) {
    if (!isFirstLayer) {
      await cmd('add_layer', { name: this.name });
    }
    const byColor = new Map();
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const col = this.grid[row + x];
        if (col === null) continue;
        let arr = byColor.get(col);
        if (!arr) {
          arr = [];
          byColor.set(col, arr);
        }
        arr.push(x, y, col);
      }
    }
    const flat = [];
    for (const arr of byColor.values()) {
      for (let i = 0; i < arr.length; i++) flat.push(arr[i]);
    }
    const CHUNK = 15000 * 3;
    for (let i = 0; i < flat.length; i += CHUNK) {
      await cmd('draw_pixels_fast', { data: flat.slice(i, i + CHUNK) });
    }
    console.log(`  [Layer ${this.name}] flushed ${flat.length / 3} px`);
  }
}

const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

function hash2(x, y, seed = 17) {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function ditherPick(palette, t, x, y, spread = 0.78) {
  const clamped = Math.max(0, Math.min(0.9999, t));
  const scaled = clamped * (palette.length - 1);
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const bayer = (BAYER4[y & 3][x & 3] + 0.5) / 16;
  const pick = frac > 0.5 + (bayer - 0.5) * spread ? Math.min(palette.length - 1, idx + 1) : idx;
  return palette[pick];
}

function drawIsoBox(layer, x0, y0, z0, sx, sy, sz, cols, proj, outlineCol = null) {
  const p = (x, y, z) => proj(x, y, z);
  const c100 = p(x0 + sx, y0, z0);
  const c010 = p(x0, y0 + sy, z0);
  const c110 = p(x0 + sx, y0 + sy, z0);
  const c001 = p(x0, y0, z0 + sz);
  const c101 = p(x0 + sx, y0, z0 + sz);
  const c011 = p(x0, y0 + sy, z0 + sz);
  const c111 = p(x0 + sx, y0 + sy, z0 + sz);

  layer.fillPoly([c001, c101, c111, c011], cols.left);
  layer.fillPoly([c100, c101, c111, c110], cols.right);
  layer.fillPoly([c010, c110, c111, c011], cols.top);

  if (cols.hiEdge) {
    layer.line(c010[0], c010[1], c011[0], c011[1], cols.hiEdge);
    layer.line(c011[0], c011[1], c111[0], c111[1], cols.hiEdge);
  }
  if (outlineCol) {
    layer.line(c010[0], c010[1], c110[0], c110[1], outlineCol);
    layer.line(c110[0], c110[1], c100[0], c100[1], outlineCol);
    layer.line(c100[0], c100[1], c101[0], c101[1], outlineCol);
    layer.line(c101[0], c101[1], c001[0], c001[1], outlineCol);
    layer.line(c001[0], c001[1], c011[0], c011[1], outlineCol);
    layer.line(c011[0], c011[1], c010[0], c010[1], outlineCol);
  }
}

function drawIsoWireframe(layer, x0, y0, z0, sx, sy, sz, proj, col) {
  const p = (x, y, z) => proj(x, y, z);
  const c000 = p(x0, y0, z0);
  const c100 = p(x0 + sx, y0, z0);
  const c010 = p(x0, y0 + sy, z0);
  const c110 = p(x0 + sx, y0 + sy, z0);
  const c001 = p(x0, y0, z0 + sz);
  const c101 = p(x0 + sx, y0, z0 + sz);
  const c011 = p(x0, y0 + sy, z0 + sz);
  const c111 = p(x0 + sx, y0 + sy, z0 + sz);
  const edges = [
    [c010, c110], [c110, c111], [c111, c011], [c011, c010],
    [c001, c101], [c101, c100], [c001, c011], [c101, c111], [c100, c110],
    [c000, c010],
  ];
  for (const [a, b] of edges) {
    layer.line(a[0], a[1], b[0], b[1], col);
  }
}

function drawIsoQuad(layer, p0, p1, p2, p3, col, shineCol = null) {
  layer.fillPoly([p0, p1, p2, p3], col);
  if (shineCol) {
    layer.line(p0[0], p0[1], p3[0], p3[1], shineCol);
  }
}

function drawVoxelCloud(layer, cx, cy, puffs, palette) {
  const mask = new Map();
  for (const pf of puffs) {
    const [ox, oy, rx, ry] = pf;
    const x0 = Math.floor(cx + ox - rx);
    const x1 = Math.ceil(cx + ox + rx);
    const y0 = Math.floor(cy + oy - ry);
    const y1 = Math.ceil(cy + oy + ry);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const bx = Math.floor(x / 3) * 3;
        const by = Math.floor(y / 3) * 3;
        const nx = (bx + 1.5 - (cx + ox)) / rx;
        const ny = (by + 1.5 - (cy + oy)) / ry;
        if (nx * nx + ny * ny <= 1.0) {
          const relY = (by + 1.5 - (cy + oy - ry)) / (ry * 2);
          const key = `${bx},${by}`;
          const prev = mask.get(key);
          if (prev === undefined || relY < prev) mask.set(key, relY);
        }
      }
    }
  }
  for (const [key, relY] of mask.entries()) {
    const [bx, by] = key.split(',').map(Number);
    const above = mask.has(`${bx},${by - 3}`);
    const below = mask.has(`${bx},${by + 3}`);
    const left = mask.has(`${bx - 3},${by}`);
    const right = mask.has(`${bx + 3},${by}`);
    let col = palette.mid;
    if (!above) col = palette.top;
    else if (!below) col = palette.deep;
    else if (relY > 0.68) col = palette.shadow;
    else if (relY < 0.28) col = palette.top;
    else if (!left && right) col = palette.light;

    for (let dy = 0; dy < 3; dy++) {
      for (let dx = 0; dx < 3; dx++) {
        let pxCol = col;
        if (!above && dy === 0) pxCol = palette.hi;
        if (!below && dy === 2) pxCol = palette.deep;
        layer.px(bx + dx, by + dy, pxCol);
      }
    }
  }
}

const FONT_5X7 = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  ' ': ['000', '000', '000', '000', '000', '000', '000'],
};

const FONT_4X5 = {
  A: ['0110', '1001', '1111', '1001', '1001'],
  B: ['1110', '1001', '1110', '1001', '1110'],
  C: ['0111', '1000', '1000', '1000', '0111'],
  D: ['1110', '1001', '1001', '1001', '1110'],
  E: ['1111', '1000', '1110', '1000', '1111'],
  F: ['1111', '1000', '1110', '1000', '1000'],
  G: ['0111', '1000', '1011', '1001', '0111'],
  H: ['1001', '1001', '1111', '1001', '1001'],
  I: ['111', '010', '010', '010', '111'],
  K: ['1001', '1010', '1100', '1010', '1001'],
  L: ['1000', '1000', '1000', '1000', '1111'],
  M: ['10001', '11011', '10101', '10001', '10001'],
  N: ['1001', '1101', '1011', '1001', '1001'],
  O: ['0110', '1001', '1001', '1001', '0110'],
  P: ['1110', '1001', '1110', '1000', '1000'],
  R: ['1110', '1001', '1110', '1010', '1001'],
  S: ['0111', '1000', '0110', '0001', '1110'],
  T: ['111', '010', '010', '010', '010'],
  U: ['1001', '1001', '1001', '1001', '0110'],
  V: ['1001', '1001', '1001', '0110', '0110'],
  W: ['10001', '10001', '10101', '11011', '10001'],
  X: ['1001', '0110', '0110', '1001', '1001'],
  Y: ['101', '101', '010', '010', '010'],
  '0': ['0110', '1001', '1001', '1001', '0110'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['1110', '0001', '0110', '1000', '1111'],
  '3': ['1110', '0001', '0110', '0001', '1110'],
  '4': ['1001', '1001', '1111', '0001', '0001'],
  '5': ['1111', '1000', '1110', '0001', '1110'],
  '6': ['0111', '1000', '1110', '1001', '0110'],
  '7': ['1111', '0001', '0010', '0100', '0100'],
  '8': ['0110', '1001', '0110', '1001', '0110'],
  '9': ['0110', '1001', '0111', '0001', '1110'],
  '.': ['0', '0', '0', '0', '1'],
  '·': ['0', '0', '1', '0', '0'],
  '-': ['000', '000', '111', '000', '000'],
  '+': ['000', '010', '111', '010', '000'],
  ' ': ['00', '00', '00', '00', '00'],
};

function measure4x5(text) {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const g = FONT_4X5[text[i]] || FONT_4X5[' '];
    w += g[0].length + (i < text.length - 1 ? 1 : 0);
  }
  return w;
}

function drawText4x5(layer, text, x, y, color, shadowColor = null) {
  let cx = Math.floor(x);
  for (let i = 0; i < text.length; i++) {
    const g = FONT_4X5[text[i]] || FONT_4X5[' '];
    const gw = g[0].length;
    for (let gy = 0; gy < 5; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        if (g[gy][gx] === '1') {
          if (shadowColor) layer.px(cx + gx, y + gy + 1, shadowColor);
          layer.px(cx + gx, y + gy, color);
        }
      }
    }
    cx += gw + 1;
  }
  return cx - x;
}

function drawHeroTitle(layer, text, startX, startY, scale, opts) {
  const mask = new Set();
  const faceColors = new Map();
  let cx = startX;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const g = FONT_5X7[ch] || FONT_5X7[' '];
    const gw = g[0].length;
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        if (g[gy][gx] !== '1') continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const pxX = cx + gx * scale + sx;
            const pxY = startY + gy * scale + sy;
            const key = `${pxX},${pxY}`;
            mask.add(key);
            const relY = (gy * scale + sy) / (7 * scale - 1);
            let col = opts.mid;
            if (relY < 0.22) col = opts.top;
            else if (relY > 0.78) col = opts.bot;
            else if (relY > 0.56) col = opts.low;
            faceColors.set(key, col);
          }
        }
      }
    }
    cx += gw * scale + (ch === ' ' ? 2 : scale);
  }

  for (const key of mask) {
    const [x, y] = key.split(',').map(Number);
    for (let d = 1; d <= opts.extrude; d++) {
      const k2 = `${x + d},${y + d + 1}`;
      if (!mask.has(k2)) layer.px(x + d, y + d + 1, opts.shadow);
    }
  }

  for (const key of mask) {
    const [x, y] = key.split(',').map(Number);
    for (let dy = -opts.outline; dy <= opts.outline; dy++) {
      for (let dx = -opts.outline; dx <= opts.outline; dx++) {
        if (Math.abs(dx) + Math.abs(dy) > opts.outline + 1) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (!mask.has(`${nx},${ny}`)) {
          layer.px(nx, ny, opts.outlineColor);
        }
      }
    }
  }

  for (const [key, col] of faceColors.entries()) {
    const [x, y] = key.split(',').map(Number);
    const hasTop = mask.has(`${x},${y - 1}`);
    layer.px(x, y, !hasTop ? opts.specular : col);
  }
}

function drawNineSliceBox(layer, x, y, w, h, pal) {
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      if ((xx === 0 || xx === w - 1) && (yy === 0 || yy === h - 1)) continue;
      layer.px(x + xx + 2, y + yy + 2, pal.drop);
    }
  }
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      const eL = xx === 0, eR = xx === w - 1, eT = yy === 0, eB = yy === h - 1;
      if ((eL || eR) && (eT || eB)) continue;
      const inL = xx === 1, inR = xx === w - 2, inT = yy === 1, inB = yy === h - 2;
      let col = pal.fill;
      if (eL || eR || eT || eB) col = pal.outline;
      else if ((inL && inT) || (inR && inT) || (inL && inB) || (inR && inB)) col = pal.outline;
      else if (inT || inL) col = pal.hi;
      else if (inB || inR) col = pal.lo;
      layer.px(x + xx, y + yy, col);
    }
  }
}

function drawMiniIcon(layer, ox, oy, rows, pal) {
  for (let y = 0; y < rows.length; y++) {
    for (let x = 0; x < rows[y].length; x++) {
      const ch = rows[y][x];
      if (ch === '.' || ch === ' ') continue;
      const col = pal[ch];
      if (col) layer.px(ox + x, oy + y, col);
    }
  }
}

function buildSkyLayer() {
  const layer = new PixelLayer('Sky_Atmosphere');
  const skyRamp = [
    '#1b3f7a',
    '#27569c',
    '#3973bc',
    '#5795d4',
    '#8cb9e0',
    '#d9b589',
    '#f4b36c',
    '#ffd17e',
    '#ffefc2',
  ];
  const sunCx = 250;
  const sunCy = 86;

  for (let y = 0; y < H; y++) {
    const ny = y / (H - 1);
    for (let x = 0; x < W; x++) {
      const nx = x / (W - 1);
      const dist = Math.hypot(x - sunCx, y - sunCy);
      const warmPull = Math.max(0, 1 - Math.hypot((x - sunCx) / 155, (y - sunCy) / 102));
      const angle = Math.atan2(y - sunCy, x - sunCx);
      const rayWave = dist > 18 && dist < 170 && y < sunCy + 28
        ? Math.max(0, Math.sin(angle * 6.0 + 0.4) - 0.55) / 0.45
        : 0;
      const rayLift = rayWave * (1 - Math.min(1, dist / 170)) * 0.24;

      const t = Math.min(0.999, ny * 0.86 + warmPull * 0.34 + rayLift + (nx > 0.48 ? (nx - 0.48) * 0.12 : 0));
      let col = ditherPick(skyRamp, t, x, y, 0.82);

      if (dist < 42) {
        const b = (BAYER4[y & 3][x & 3] + 0.5) / 16;
        if (dist < 18) col = '#fffde8';
        else if (dist < 26 && (26 - dist) / 8 > b * 0.85) col = '#fff2be';
        else if (dist < 42 && (42 - dist) / 16 > b) col = '#ffdc94';
      }

      layer.px(x, y, col);
    }
  }

  const stars = [
    [26, 15, 2], [62, 13, 1], [122, 15, 2], [160, 21, 1], [192, 16, 2],
    [226, 14, 1], [374, 18, 2], [350, 14, 1], [88, 19, 1], [176, 36, 1],
    [214, 29, 1], [384, 34, 1], [144, 12, 1],
  ];
  for (const [sx, sy, sz] of stars) {
    layer.px(sx, sy, '#fffef2');
    if (sz >= 2) {
      layer.px(sx - 1, sy, '#cfe6ff');
      layer.px(sx + 1, sy, '#cfe6ff');
      layer.px(sx, sy - 1, '#cfe6ff');
      layer.px(sx, sy + 1, '#cfe6ff');
    }
  }
  return layer;
}

function buildBackCloudsAndSatellites() {
  const layer = new PixelLayer('Back_Clouds_Islands');
  const farCloudPal = {
    hi: '#fffef7',
    top: '#fff6e0',
    light: '#ffebd0',
    mid: '#f7d6b4',
    shadow: '#c9b4c4',
    deep: '#8e98bd',
  };
  const midCloudPal = {
    hi: '#ffffff',
    top: '#fff9ea',
    light: '#ffe8c6',
    mid: '#f5cfa8',
    shadow: '#b0b8d6',
    deep: '#788ab2',
  };

  drawVoxelCloud(layer, 56, 174, [
    [-26, 6, 22, 11], [-4, 0, 26, 14], [24, 5, 24, 11], [46, 10, 16, 8],
  ], farCloudPal);
  drawVoxelCloud(layer, 172, 168, [
    [-22, 4, 22, 10], [4, -2, 24, 12], [28, 6, 18, 9],
  ], farCloudPal);
  drawVoxelCloud(layer, 352, 146, [
    [-26, 6, 22, 10], [0, -2, 26, 12], [24, 5, 20, 10],
  ], midCloudPal);
  drawVoxelCloud(layer, 292, 198, [
    [-38, 3, 30, 9], [0, -2, 32, 11], [40, 3, 28, 9],
  ], midCloudPal);

  const satProj = (cx, cy) => (x, y, z) => [cx + (x - z) * 0.92, cy + (x + z) * 0.46 - y * 0.92];
  const miniRocks = [
    { cx: 196, cy: 146, s: 6.5, tree: true },
    { cx: 376, cy: 82, s: 5.5, tree: true },
    { cx: 372, cy: 158, s: 4.5, tree: false },
    { cx: 204, cy: 48, s: 4.0, tree: false },
  ];
  for (const r of miniRocks) {
    const pr = satProj(r.cx, r.cy);
    drawIsoBox(layer, -r.s * 0.45, -r.s * 1.1, -r.s * 0.45, r.s * 0.8, r.s * 0.9, r.s * 0.8, {
      top: '#606782', left: '#4a4f66', right: '#2f3345',
    }, pr, '#1f2333');
    drawIsoBox(layer, -r.s * 0.68, -2, -r.s * 0.68, r.s * 1.36, 2.4, r.s * 1.36, {
      top: '#b86f43', left: '#995731', right: '#703c20',
    }, pr, '#2d1c15');
    drawIsoBox(layer, -r.s * 0.72, 0.4, -r.s * 0.72, r.s * 1.44, 2.1, r.s * 1.44, {
      top: '#78db58', left: '#53b344', right: '#368036', hiEdge: '#a9f279',
    }, pr, '#1d3b22');
    if (r.tree) {
      drawIsoBox(layer, -1, 2.5, -1, 2, 2.8, 2, {
        top: '#8c5a3c', left: '#75482e', right: '#54321f',
      }, pr);
      drawIsoBox(layer, -2.3, 5.2, -2.3, 4.6, 4.2, 4.6, {
        top: '#8ce663', left: '#59bd46', right: '#357d34', hiEdge: '#b8f78b',
      }, pr, '#1c3b20');
    }
  }
  return layer;
}

const ISLAND_ORIGIN_X = 294;
const ISLAND_ORIGIN_Y = 116;
function iso(x, y, z) {
  return [
    ISLAND_ORIGIN_X + (x - z) * 1.36,
    ISLAND_ORIGIN_Y + (x + z) * 0.68 - y * 1.36,
  ];
}

function buildIslandBaseLayer() {
  const layer = new PixelLayer('Floating_Island_Base');

  const rockPal = {
    top: '#606680',
    left: (x, y) => (hash2(x >> 1, y >> 1, 19) < 0.34 ? '#3f4459' : '#515770'),
    right: (x, y) => (hash2(x >> 1, y >> 1, 23) < 0.35 ? '#232636' : '#31354a'),
  };
  const soilPal = {
    top: '#c77c48',
    left: (x, y) => (hash2(x >> 1, y >> 1, 7) < 0.3 ? '#9a542d' : '#b36638'),
    right: (x, y) => (hash2(x >> 1, y >> 1, 11) < 0.32 ? '#69351c' : '#804425'),
  };

  drawIsoBox(layer, -5, -42, -5, 10, 9, 10, rockPal, iso, '#171926');
  drawIsoBox(layer, -11, -34, -10, 22, 10, 20, rockPal, iso, '#171926');

  drawIsoBox(layer, -21, -24, -18, 42, 10, 36, rockPal, iso, '#191c29');
  drawIsoBox(layer, -14, -28, 8, 12, 10, 12, rockPal, iso, '#191c29');
  drawIsoBox(layer, 10, -27, -14, 12, 10, 12, rockPal, iso, '#191c29');

  drawIsoBox(layer, -30, -15, -26, 60, 8, 52, soilPal, iso, '#2b1b15');
  drawIsoBox(layer, -36, -8, -32, 72, 6, 64, soilPal, iso, '#2b1b15');

  drawIsoBox(layer, -38, -2, -34, 76, 3.6, 68, {
    top: (x, y) => {
      const h = hash2(x >> 1, y >> 1, 31);
      if (h < 0.18) return '#58bd46';
      if (h < 0.36) return '#7be05c';
      return '#67cc4e';
    },
    left: '#49a63d',
    right: '#2e7330',
    hiEdge: '#a7f279',
  }, iso, '#1b3620');

  drawIsoBox(layer, -31, 1.6, -27, 62, 1.1, 54, {
    top: (x, y) => {
      const checker = (((x >> 2) + (y >> 2)) & 1) === 0;
      return checker ? '#ece6da' : '#dfd8c8';
    },
    left: '#cfc6b4',
    right: '#b0a694',
    hiEdge: '#faf6ed',
  }, iso, '#5c5549');

  drawIsoBox(layer, -10, 2.7, 10, 20, 0.35, 16, {
    top: (x, y) => (hash2(x >> 1, y >> 1, 41) < 0.25 ? '#d8d0c0' : '#e6dfd1'),
    left: '#c4bba8',
    right: '#a89f8d',
  }, iso);

  const grassHills = [
    [-36, 1.6, -32, 7, 2.1, 14],
    [29, 1.6, -32, 7, 2.2, 16],
    [-36, 1.6, 18, 7, 1.8, 14],
    [29, 1.6, 18, 7, 1.9, 14],
  ];
  for (const [gx, gy, gz, gw, gh, gd] of grassHills) {
    drawIsoBox(layer, gx, gy, gz, gw, gh, gd, {
      top: '#78de5b', left: '#53b344', right: '#357d34', hiEdge: '#a8f57d',
    }, iso, '#1e3c22');
  }

  const vines = [
    [-26, -2, 34, 6], [-12, -2, 34, 9], [8, -2, 34, 7], [26, -2, 34, 5],
    [38, -2, 16, 8], [38, -2, -6, 6],
  ];
  for (const [vx, vy, vz, len] of vines) {
    const [sx, sy] = iso(vx, vy, vz);
    for (let i = 0; i < len; i++) {
      layer.px(sx, sy + i, i % 2 === 0 ? '#49a63d' : '#2e7330');
    }
  }

  const pebbles = [
    [-10, -45, 2], [4, -47, -2], [-2, -51, 0], [18, -32, 16], [-22, -26, 20],
  ];
  for (const [px, py, pz] of pebbles) {
    const [sx, sy] = iso(px, py, pz);
    layer.rect(sx, sy, 2, 2, '#3b4054');
    layer.px(sx, sy, '#6b7391');
  }

  return layer;
}

function drawIsoWindows(layer, xStart, yStart, zStart, axis, cols, rows, stepW, stepH, winW, winH, side) {
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const wy = yStart + r * stepH;
      const lit = hash2(c * 3 + r, r * 5 + c, 77) > 0.68;
      const col = side === 'left'
        ? (lit ? '#a8e4ff' : '#467ca8')
        : (lit ? '#85c6ed' : '#2d5378');
      const shine = '#dff6ff';

      if (axis === 'x') {
        const wx = xStart + c * stepW;
        const p0 = iso(wx, wy + winH, zStart);
        const p1 = iso(wx + winW, wy + winH, zStart);
        const p2 = iso(wx + winW, wy, zStart);
        const p3 = iso(wx, wy, zStart);
        drawIsoQuad(layer, p0, p1, p2, p3, col, shine);
      } else {
        const wz = zStart + c * stepW;
        const p0 = iso(xStart, wy + winH, wz);
        const p1 = iso(xStart, wy + winH, wz + winW);
        const p2 = iso(xStart, wy, wz + winW);
        const p3 = iso(xStart, wy, wz);
        drawIsoQuad(layer, p0, p1, p2, p3, col, shine);
      }
    }
  }
}

function drawVoxelTree(layer, tx, ty, tz, scale = 1.0) {
  const tr = 1.6 * scale;
  drawIsoBox(layer, tx - tr * 0.5, ty, tz - tr * 0.5, tr, 4.0 * scale, tr, {
    top: '#8c5a3c', left: '#75482e', right: '#52301d',
  }, iso);
  const cs = 5.2 * scale;
  drawIsoBox(layer, tx - cs * 0.5, ty + 3.4 * scale, tz - cs * 0.5, cs, 4.6 * scale, cs, {
    top: '#8ae362', left: '#58ba45', right: '#327832', hiEdge: '#bbf78b',
  }, iso, '#1d3b21');
  const cs2 = 3.2 * scale;
  drawIsoBox(layer, tx - cs2 * 0.5, ty + 7.8 * scale, tz - cs2 * 0.5, cs2, 2.2 * scale, cs2, {
    top: '#a5f277', left: '#6dd152', right: '#42943b',
  }, iso, '#1d3b21');
}

function drawNpc(layer, nx, ny, nz, shirt, pants) {
  const [sx, sy] = iso(nx, ny, nz);
  const bx = Math.round(sx);
  const by = Math.round(sy);
  layer.rect(bx - 1, by, 4, 1, '#9c9282');
  layer.px(bx, by - 1, pants);
  layer.px(bx + 2, by - 1, pants);
  layer.rect(bx, by - 4, 3, 3, shirt);
  layer.px(bx, by - 4, '#ffffff');
  layer.rect(bx, by - 6, 3, 2, '#fbd1a2');
  layer.rect(bx, by - 7, 3, 1, '#292524');
}

function buildCampusArchitectureLayer() {
  const layer = new PixelLayer('Voxel_Campus_Architecture');

  drawVoxelTree(layer, -32, 2.7, -14, 0.95);
  drawVoxelTree(layer, 29, 2.7, -16, 0.9);

  drawIsoBox(layer, 6, 2.7, -25, 20, 36, 15, {
    top: '#f4efe4',
    left: '#ebe4d6',
    right: '#bfb8aa',
    hiEdge: '#ffffff',
  }, iso, '#232e42');

  drawIsoBox(layer, 8, 38.7, -23, 15, 4.0, 11, {
    top: '#f7f3eb', left: '#dfd8ca', right: '#b0a89a', hiEdge: '#ffffff',
  }, iso, '#232e42');

  drawIsoBox(layer, 11, 42.7, -19, 5, 2.8, 5, {
    top: '#8cc9e8', left: '#64a6cc', right: '#3f769c', hiEdge: '#d4f1ff',
  }, iso, '#232e42');

  drawIsoWindows(layer, 7.6, 5.5, -10, 'x', 5, 7, 3.5, 4.4, 2.1, 2.4, 'left');
  drawIsoWindows(layer, 26, 5.5, -23.4, 'z', 4, 7, 3.4, 4.4, 2.0, 2.4, 'right');

  drawIsoBox(layer, -27, 2.7, -23, 25, 16, 13, {
    top: '#faeed9', left: '#f5e2c1', right: '#ccb593', hiEdge: '#fff9ed',
  }, iso, '#332920');
  drawIsoBox(layer, -28, 18.7, -24, 27, 2.5, 15, {
    top: '#e36b42', left: '#c74f2a', right: '#943519', hiEdge: '#ff9b70',
  }, iso, '#3b1c12');
  drawIsoBox(layer, -25, 21.2, -21, 21, 2.1, 9, {
    top: '#eb794f', left: '#cf5630', right: '#9c3a1d', hiEdge: '#ffab85',
  }, iso, '#3b1c12');
  drawIsoWindows(layer, -24.8, 5.2, -10, 'x', 6, 3, 3.7, 4.1, 2.1, 2.3, 'left');

  drawVoxelTree(layer, -32, 2.7, 0, 0.95);
  drawVoxelTree(layer, 29, 2.7, 2, 0.95);

  drawIsoBox(layer, -16, 2.7, 1, 33, 12.8, 11.5, {
    top: '#fff6e3', left: '#f7e5c6', right: '#d1ba96', hiEdge: '#ffffff',
  }, iso, '#33281e');

  drawIsoBox(layer, -5.5, 2.7, 12, 12, 14.5, 4.2, {
    top: '#fff9eb', left: '#fae9cc', right: '#d6bf9c', hiEdge: '#ffffff',
  }, iso, '#33281e');

  drawIsoBox(layer, -2.5, 2.7, 16.0, 6, 5.2, 0.6, {
    top: '#52493e', left: '#38322c', right: '#24201c',
  }, iso);

  drawIsoBox(layer, -4.5, 2.7, 16.5, 10, 0.8, 2.0, {
    top: '#f0e7d8', left: '#d9cebc', right: '#b8ad9b',
  }, iso, '#5c5244');

  drawIsoBox(layer, -17, 15.5, 0, 35, 2.4, 13.5, {
    top: '#e0663d', left: '#c24b27', right: '#8f3217', hiEdge: '#ff986e',
  }, iso, '#3b1c12');
  drawIsoBox(layer, -6.5, 17.2, 11.2, 14, 2.3, 5.8, {
    top: '#eb7349', left: '#cc532d', right: '#96371a', hiEdge: '#ffa780',
  }, iso, '#3b1c12');

  drawIsoWindows(layer, -14.2, 5.0, 12.5, 'x', 2, 2, 3.8, 4.4, 2.1, 2.4, 'left');
  drawIsoWindows(layer, 8.2, 5.0, 12.5, 'x', 2, 2, 3.8, 4.4, 2.1, 2.4, 'left');
  drawIsoWindows(layer, 17, 5.0, 3.0, 'z', 2, 2, 4.0, 4.4, 2.0, 2.4, 'right');

  drawNpc(layer, -9, 2.7, 20, '#ef4444', '#1d4ed8');
  drawNpc(layer, -3, 2.7, 22, '#38bdf8', '#1e293b');
  drawNpc(layer, 3, 2.7, 20, '#facc15', '#334155');
  drawNpc(layer, 9, 2.7, 22, '#22c55e', '#1e293b');
  drawNpc(layer, 17, 2.7, 17, '#a855f7', '#334155');

  const frontTrees = [
    [-28, 2.7, 25, 0.95],
    [-16, 2.7, 28, 0.88],
    [16, 2.7, 27, 0.9],
    [27, 2.7, 20, 0.98],
  ];
  for (const [tx, ty, tz, sc] of frontTrees) {
    drawVoxelTree(layer, tx, ty, tz, sc);
  }

  return layer;
}

function buildSandboxPlayLayer() {
  const layer = new PixelLayer('Sandbox_Play_Magic');

  const blockPals = {
    gold: { top: '#fef08a', left: '#facc15', right: '#ca8a04', hiEdge: '#ffffff' },
    brick: { top: '#fb923c', left: '#ea580c', right: '#9a3412', hiEdge: '#fed7aa' },
    cyan: { top: '#bae6fd', left: '#38bdf8', right: '#0284c7', hiEdge: '#ffffff' },
    mint: { top: '#bbf7d0', left: '#4ade80', right: '#15803d', hiEdge: '#ffffff' },
    coral: { top: '#fecdd3', left: '#fb7185', right: '#be123c', hiEdge: '#ffffff' },
  };

  const buildX = -25;
  const buildZ = 9;
  const stack = [
    [0, 0, 0, 'brick'], [4, 0, 0, 'gold'], [0, 0, 4, 'gold'], [4, 0, 4, 'brick'],
    [0, 4, 0, 'gold'], [4, 4, 0, 'cyan'], [0, 4, 4, 'brick'],
    [-8, 8, 0, 'gold'], [-4, 8, 0, 'brick'], [0, 8, 0, 'cyan'], [4, 8, 0, 'mint'],
    [4, 12, 0, 'gold'],
  ];
  stack.sort((a, b) => (a[0] + a[2]) - (b[0] + b[2]) || a[1] - b[1]);
  for (const [dx, dy, dz, key] of stack) {
    drawIsoBox(layer, buildX + dx, 2.7 + dy, buildZ + dz, 3.8, 3.8, 3.8, blockPals[key], iso, '#1d2638');
  }
  drawIsoWireframe(layer, buildX + 4, 2.7 + 16, buildZ, 3.8, 3.8, 3.8, iso, '#e0f7ff');

  const floatingCubes = [
    { x: -16, y: 40, z: -14, s: 2.6, pal: blockPals.cyan },
    { x: -24, y: 31, z: -6, s: 2.8, pal: blockPals.gold },
    { x: -21, y: 23, z: 7, s: 3.2, pal: blockPals.cyan },
    { x: -12, y: 29, z: 2, s: 2.9, pal: blockPals.coral },
    { x: -2, y: 35, z: -6, s: 3.0, pal: blockPals.mint },
    { x: 24, y: 30, z: 4, s: 2.9, pal: blockPals.cyan },
    { x: 18, y: 43, z: -4, s: 2.6, pal: blockPals.brick },
  ];
  for (const fc of floatingCubes) {
    drawIsoBox(layer, fc.x, fc.y, fc.z, fc.s, fc.s, fc.s, fc.pal, iso, '#1a2336');
    const pt = iso(fc.x + fc.s * 0.5, fc.y - 2.0, fc.z + fc.s * 0.5);
    layer.px(pt[0], pt[1], '#fffef2');
    layer.px(pt[0] - 2, pt[1] + 2, '#93e5ff');
    layer.px(pt[0] + 2, pt[1] + 3, '#fde047');
  }

  const ringCx = 348;
  const ringCy = 32;
  for (let a = 0; a < 48; a++) {
    const ang = (a / 48) * Math.PI * 2;
    const rx = ringCx + Math.cos(ang) * 19;
    const ry = ringCy + Math.sin(ang) * 7.0;
    const col = a % 3 === 0 ? '#fffbe6' : a % 2 === 0 ? '#7dd3fc' : '#fbbf24';
    layer.rect(rx, ry, 2, 2, col);
  }
  const coreProj = (x, y, z) => [ringCx + (x - z) * 1.05, ringCy + (x + z) * 0.52 - y * 1.05];
  drawIsoBox(layer, -3, -3, -3, 6, 6, 6, blockPals.gold, coreProj, '#1c263b');
  layer.px(ringCx - 11, ringCy - 9, '#ffffff');
  layer.px(ringCx + 14, ringCy - 8, '#bae6fd');
  layer.px(ringCx + 22, ringCy + 4, '#fde047');

  return layer;
}

function buildFrontCloudsLayer() {
  const layer = new PixelLayer('Front_Clouds_Lighting');
  const fgCloudPal = {
    hi: '#ffffff',
    top: '#fffdf5',
    light: '#ffedd4',
    mid: '#f7d8b8',
    shadow: '#b6c1de',
    deep: '#8293ba',
  };
  drawVoxelCloud(layer, 368, 198, [
    [-26, 4, 22, 10], [0, -2, 26, 12], [26, 4, 22, 10],
  ], fgCloudPal);
  drawVoxelCloud(layer, 22, 204, [
    [-18, 2, 22, 9], [12, 4, 24, 9],
  ], fgCloudPal);
  return layer;
}

function buildTitleAndFrameLayer() {
  const layer = new PixelLayer('Title_Plaque_And_Frame');

  drawHeroTitle(layer, 'HCMUE', 18, 20, 4, {
    specular: '#ffffff',
    top: '#fffef5',
    mid: '#fff2cc',
    low: '#ffd885',
    bot: '#f5b041',
    outline: 2,
    outlineColor: '#152036',
    extrude: 3,
    shadow: '#1e2c47',
  });

  drawHeroTitle(layer, 'IN VOXELS', 18, 56, 3, {
    specular: '#fffef0',
    top: '#fde047',
    mid: '#facc15',
    low: '#f59e0b',
    bot: '#ea580c',
    outline: 2,
    outlineColor: '#1b1d30',
    extrude: 2,
    shadow: '#522214',
  });

  drawNineSliceBox(layer, 16, 92, 160, 66, {
    outline: '#1e293b',
    hi: '#ffffff',
    fill: '#fffdf7',
    lo: '#ddd5c5',
    drop: '#233554',
  });

  layer.rect(22, 98, 148, 13, '#0284c7');
  layer.rect(22, 98, 148, 1, '#38bdf8');
  layer.rect(22, 110, 148, 1, '#0369a1');
  const shieldIcon = [
    '.yyy.',
    'ywwwy',
    'ywswy',
    '.ywy.',
    '..y..',
  ];
  const shieldPal = { y: '#fde047', w: '#ffffff', s: '#0284c7' };
  const badgeText = 'UNOFFICIAL FAN SANDBOX';
  const badgeW = measure4x5(badgeText);
  const badgeStartX = 22 + Math.floor((148 - (badgeW + 8)) / 2);
  drawMiniIcon(layer, badgeStartX, 102, shieldIcon, shieldPal);
  drawText4x5(layer, badgeText, badgeStartX + 8, 102, '#ffffff', '#0c4a6e');

  const cubeIcon = [
    '..kkk..',
    '.kyyyk.',
    'kyyywyk',
    'kooyddk',
    'kooyddk',
    '.koddk.',
    '..kkk..',
  ];
  const cubePal = { k: '#1e293b', w: '#ffffff', y: '#fde047', o: '#f59e0b', d: '#b45309' };
  drawMiniIcon(layer, 25, 116, cubeIcon, cubePal);
  drawText4x5(layer, '7.8M VOXEL CAMPUS', 36, 117, '#1e293b');

  const brickIcon = [
    '.kkkkk.',
    'krryrrk',
    'krrrrrk',
    'kkkkkkk',
    'kcckbbk',
    'kcckbbk',
    'kkkkkkk',
  ];
  const brickPal = { k: '#1e293b', r: '#ea580c', y: '#fdba74', c: '#38bdf8', b: '#0284c7' };
  drawMiniIcon(layer, 25, 129, brickIcon, brickPal);
  drawText4x5(layer, 'BUILD BLOCKS + SAVE', 36, 130, '#1e293b');

  const figIcon = [
    '..kkk..',
    '.kpppk.',
    '..kkk..',
    '.kgggk.',
    'kgggggk',
    '.kbbbk.',
    '.kb.bk.',
  ];
  const figPal = { k: '#1e293b', p: '#fbd1a2', g: '#22c55e', b: '#2563eb' };
  drawMiniIcon(layer, 25, 142, figIcon, figPal);
  drawText4x5(layer, '3D PHYSICS + NPCS', 36, 143, '#1e293b');

  const discText = 'NON-COMMERCIAL FAN DEMO · NOT AFFILIATED WITH HCMUE';
  const discW = measure4x5(discText);
  const barW = discW + 12;
  drawNineSliceBox(layer, 16, 185, barW, 13, {
    outline: '#1e293b',
    hi: '#ffffff',
    fill: '#fffdf7',
    lo: '#dfd7c7',
    drop: '#2a3d5e',
  });
  drawText4x5(layer, discText, 22, 189, '#334155');

  const frameOut = '#1b263b';
  const frameHi = '#fffbf2';
  const frameLo = '#d6ccb8';
  for (let x = 0; x < W; x++) {
    layer.px(x, 0, frameOut);
    layer.px(x, 1, frameOut);
    layer.px(x, 2, frameHi);
    layer.px(x, 3, frameHi);
    layer.px(x, H - 1, frameOut);
    layer.px(x, H - 2, frameOut);
    layer.px(x, H - 3, frameLo);
    layer.px(x, H - 4, frameLo);
  }
  for (let y = 0; y < H; y++) {
    layer.px(0, y, frameOut);
    layer.px(1, y, frameOut);
    layer.px(2, y, frameHi);
    layer.px(3, y, frameHi);
    layer.px(W - 1, y, frameOut);
    layer.px(W - 2, y, frameOut);
    layer.px(W - 3, y, frameLo);
    layer.px(W - 4, y, frameLo);
  }
  for (const [rx, ry] of [[5, 5], [W - 7, 5], [5, H - 7], [W - 7, H - 7]]) {
    layer.rect(rx, ry, 2, 2, '#f59e0b');
    layer.px(rx, ry, '#fef08a');
  }

  return layer;
}

async function main() {
  const health = await fetch(`${BRIDGE}/health`).then((r) => r.json());
  console.log(`Connected to Pixelorama ${health.pixelorama_version} (${health.status})`);

  await cmd('create_canvas', { width: W, height: H, name: 'HCMUE_OG_Preview_1200x630' });

  const layers = [
    buildSkyLayer(),
    buildBackCloudsAndSatellites(),
    buildIslandBaseLayer(),
    buildCampusArchitectureLayer(),
    buildSandboxPlayLayer(),
    buildFrontCloudsLayer(),
    buildTitleAndFrameLayer(),
  ];

  for (let i = 0; i < layers.length; i++) {
    await layers[i].flush(i === 0);
  }

  await cmd('fit_viewport', {});
  fs.mkdirSync(path.dirname(OUT_PXO), { recursive: true });
  await cmd('save_project', { path: OUT_PXO });
  await cmd('export_image', { path: OUT_PNG, frame: 0, scale: 3 });

  const sz = fs.statSync(OUT_PNG).size;
  console.log(`Exported ${OUT_PNG} (1200x630 PNG, ${(sz / 1024).toFixed(1)} KB)`);
  console.log(`Saved native project ${OUT_PXO}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
