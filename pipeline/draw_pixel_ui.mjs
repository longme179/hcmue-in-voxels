#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const BRIDGE = 'http://127.0.0.1:7373';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '..', 'public', 'ui');
fs.mkdirSync(OUT_DIR, { recursive: true });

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

function parseAsciiSprite(name, rows, palette, expectedSize) {
  const pixels = [];
  const h = rows.length;
  if (expectedSize && h !== expectedSize) {
    throw new Error(`Sprite '${name}' height is ${h}, expected ${expectedSize}`);
  }
  const w = rows[0].length;
  if (expectedSize && w !== expectedSize) {
    throw new Error(`Sprite '${name}' width is ${w}, expected ${expectedSize}`);
  }
  for (let y = 0; y < h; y++) {
    const row = rows[y];
    if (row.length !== w) {
      throw new Error(`Sprite '${name}' row ${y} has length ${row.length}, expected ${w}`);
    }
    for (let x = 0; x < w; x++) {
      const ch = row[x];
      if (ch === '.' || ch === ' ') continue;
      const col = palette[ch];
      if (!col) {
        throw new Error(`Sprite '${name}' unknown palette char '${ch}' at (${x},${y})`);
      }
      pixels.push([x, y, col]);
    }
  }
  return { w, h, pixels };
}

async function drawAndExport(name, w, h, pixels, scale = 2) {
  await cmd('create_canvas', { width: w, height: h, name });
  if (pixels.length > 0) {
    await cmd('draw_pixels_fast', { data: pixels.flat() });
  }
  const outPath = path.join(OUT_DIR, `${name}.png`);
  await cmd('export_image', { path: outPath, frame: 0, scale });
  console.log(`  [Pixelorama] Exported ${name}.png (${w * scale}x${h * scale})`);
}

/**
 * WorldBox / Godus inspired crafted honey-oak + gilded brass + parchment frame.
 * Supports multi-pixel wooden bevel rails, subtle plank grain, corner brass clasps,
 * and clean recessed sunlit parchment interiors.
 */
function makeWoodFramePixels(w, h, pal) {
  const pixels = [];
  const woodRail = pal.woodRail ?? 3; // border thickness before inner well
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const eL = x === 0;
      const eR = x === w - 1;
      const eT = y === 0;
      const eB = y === h - 1;

      // Crisp 1px chamfered corners for pixel-art charm
      if ((eL || eR) && (eT || eB)) continue;

      const dL = x;
      const dR = w - 1 - x;
      const dT = y;
      const dB = h - 1 - y;
      const minEdge = Math.min(dL, dR, dT, dB);

      let col = pal.fill;

      // Outer espresso ink outline + rounded inner corner pixel
      if (minEdge === 0 || (dL <= 1 && dT <= 1) || (dR <= 1 && dT <= 1) || (dL <= 1 && dB <= 1) || (dR <= 1 && dB <= 1)) {
        col = pal.outline;
      } else if (minEdge <= woodRail) {
        // Wooden frame rail with top sun highlight, warm wood grain, and deep bottom bevel
        const isCornerClasp =
          (dL <= woodRail && dT <= woodRail) ||
          (dR <= woodRail && dT <= woodRail) ||
          (dL <= woodRail && dB <= woodRail) ||
          (dR <= woodRail && dB <= woodRail);

        if (isCornerClasp && pal.brassMid) {
          if ((dL === 2 && dT === 2) || (dR === 2 && dT === 2)) {
            col = pal.brassHi;
          } else if ((dL === 2 && dB === 2) || (dR === 2 && dB === 2)) {
            col = pal.brassMid;
          } else if (dT === 1 || dL === 1) {
            col = pal.brassHi;
          } else if (dB === 1 || dR === 1) {
            col = pal.brassLo;
          } else {
            col = pal.brassMid;
          }
        } else if (dT === 1) {
          col = pal.woodHi;
        } else if (dB === 1) {
          col = pal.woodDeep;
        } else if (dB === 2 && pal.woodLo) {
          col = pal.woodLo;
        } else if (dL === 1) {
          col = pal.woodMidHi ?? pal.woodHi;
        } else if (dR === 1) {
          col = pal.woodLo;
        } else {
          // Subtle alternating horizontal wood grain
          const grain = (x + y * 2) % 5 === 0;
          col = grain ? pal.woodGrain : pal.woodMid;
        }
      } else if (minEdge === woodRail + 1) {
        // Inner carved trim separating wood frame from parchment well
        col = pal.innerOutline;
      } else if (dT === woodRail + 2 || dL === woodRail + 2) {
        col = pal.wellHi;
      } else if (dB === woodRail + 2 || dR === woodRail + 2) {
        col = pal.wellLo;
      } else if (pal.rivet && ((dL === woodRail + 3 || dR === woodRail + 3) && (dT === woodRail + 3 || dB === woodRail + 3))) {
        col = pal.rivet;
      } else {
        col = pal.fill;
      }

      pixels.push([x, y, col]);
    }
  }
  return pixels;
}

/**
 * Tactile 3D-beveled WorldBox/Godus button & tool slot tile with thick lower ledge,
 * crisp specular top highlight, and optional upper corner sparkle glints.
 */
function makeTactileTilePixels(w, h, pal) {
  const pixels = [];
  const bottomLip = pal.bottomLip ?? 3; // chunky pressable bottom bevel
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const eL = x === 0;
      const eR = x === w - 1;
      const eT = y === 0;
      const eB = y === h - 1;
      if ((eL || eR) && (eT || eB)) continue;

      const dL = x;
      const dR = w - 1 - x;
      const dT = y;
      const dB = h - 1 - y;

      let col = pal.fill;
      if (eL || eR || eT || eB) {
        col = pal.outline;
      } else if ((dL === 1 && dT === 1) || (dR === 1 && dT === 1) || (dL === 1 && dB === 1) || (dR === 1 && dB === 1)) {
        col = pal.corner ?? pal.outline;
      } else if (dB === 1) {
        col = pal.ledgeDeep;
      } else if (dB <= bottomLip - 1) {
        col = pal.ledge;
      } else if (dT === 1) {
        col = pal.hi;
      } else if (dT === 2 && pal.hi2) {
        col = pal.hi2;
      } else if (dL === 1) {
        col = pal.sideHi ?? pal.hi;
      } else if (dR === 1) {
        col = pal.sideLo ?? pal.ledge;
      } else if (dB === bottomLip && pal.innerShadow) {
        col = pal.innerShadow;
      } else if (pal.sparkle && ((dL === 2 && dT === 2) || (dR === 2 && dT === 2))) {
        col = pal.sparkle;
      } else if (pal.centerGlow && dT >= 4 && dB >= bottomLip + 2 && dL >= 4 && dR >= 4) {
        col = pal.centerGlow;
      }
      pixels.push([x, y, col]);
    }
  }
  return pixels;
}

/**
 * WorldBox-style Bookmark / Category Tab perched cleanly on top of the wooden deck.
 * Rounded top corners, raised crown highlight, flat bottom edge that fuses into the deck rail.
 */
function makeBookmarkTabPixels(w, h, pal) {
  const pixels = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const eL = x === 0;
      const eR = x === w - 1;
      const eT = y === 0;
      const dL = x;
      const dR = w - 1 - x;
      const dT = y;
      const dB = h - 1 - y;

      // Double-chamfered rounded bookmark top corners
      if ((eL || eR) && dT <= 1) continue;
      if ((dL === 1 || dR === 1) && eT) continue;

      let col = pal.fill;
      if (eT || eL || eR) {
        col = pal.outline;
      } else if ((dL === 1 && dT === 1) || (dR === 1 && dT === 1) || (dL === 2 && dT === 1) || (dR === 2 && dT === 1)) {
        col = pal.outline;
      } else if (dT === 1 || (dT === 2 && dL >= 2 && dR >= 2 && dT === 2)) {
        col = dT === 1 ? pal.outline : pal.hi;
      } else if (dL === 1) {
        col = pal.sideHi;
      } else if (dR === 1) {
        col = pal.sideLo;
      } else if (dB === 0 && pal.seam) {
        col = pal.seam;
      } else if (dT === 3 && pal.hi2) {
        col = pal.hi2;
      }
      pixels.push([x, y, col]);
    }
  }
  return pixels;
}

/**
 * Recessed parchment/vellum scroll inset box.
 */
function makeInsetPixels(w, h, pal) {
  const pixels = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const eL = x === 0;
      const eR = x === w - 1;
      const eT = y === 0;
      const eB = y === h - 1;
      if ((eL || eR) && (eT || eB)) continue;

      let col = pal.fill;
      if (eL || eR || eT || eB) {
        col = pal.outline;
      } else if (y === 1 || x === 1) {
        col = pal.innerShadow;
      } else if (y === h - 2 || x === w - 2) {
        col = pal.innerHighlight;
      }
      pixels.push([x, y, col]);
    }
  }
  return pixels;
}

// ============================================================================
// 24x24 HERO TOOL ICONS (48x48 @ 2x) — WorldBox × Godus Vivid Pixel Craft
// ============================================================================
const ICONS_24 = {
  // Iconic Divine Hand / God Finger with warm golden aura & sky cuff
  icon_hand: {
    pal: {
      k: '#3b2214', // warm espresso ink
      g: '#fde047', // divine aura gold
      y: '#f59e0b', // aura amber
      h: '#fff5e4', // skin specular
      l: '#fdd3a6', // skin light
      m: '#eba56c', // skin mid
      d: '#c27942', // skin shade
      c: '#38bdf8', // sky cuff light
      b: '#0284c7', // sky cuff mid
      n: '#0c4a6e', // sky cuff shade
      w: '#ffffff',
    },
    rows: [
      '..........gg............',
      '.....g...gwwg...g.......',
      '........kkggkk..........',
      '.....kkklhlmklkk........',
      '....klhklhllklmlk.kk....',
      '....klmklhllklmlkklhk...',
      '....klmklmllklmlkklmk...',
      '....klmklmllklmlkklmk...',
      '..kkklmklmllklmlkklmk...',
      '.klhklmllmmllmmllmlmk...',
      '.klmkllmhhhllhhllmmdk...',
      '.kdmklmmhhhhhhhhlmmdk...',
      '..kdmlllhhhhhhhhllmdk...',
      '..kdmmllhhhhhhhhllmdk...',
      '...kdmlllllllllllmdk....',
      '...kddmmlllllllmmddk....',
      '....kddmmmmmmmmmddk.....',
      '.....kkddmmmmmmddkk.....',
      '.....kkccwwwwccbbkk.....',
      '.....kcbbccccbbbbbk.....',
      '.....knbbbbbbbbbbnk.....',
      '.....kkkkkkkkkkkkkk.....',
      '........................',
      '........................',
    ],
  },

  // Playful flying physics orb streaking along crisp sky-cyan & white kinetic swoosh lines
  icon_throw: {
    pal: {
      k: '#3b2214', // warm espresso ink
      w: '#ffffff', // specular shine
      y: '#fef08a', // bright gold highlight
      a: '#fbbf24', // sunny amber light
      o: '#f59e0b', // warm gold mid
      d: '#b45309', // amber shade
      s: '#78350f', // deep shade
      c: '#38bdf8', // sky-cyan swoosh
      b: '#0284c7', // cerulean swoosh edge
      l: '#e0f2fe', // pale sky glint
    },
    rows: [
      '........................',
      '.............kkkkkk.....',
      '...........kkyaaaaykk...',
      '..........kyawwaaaaook..',
      '.........kyawwaaaaaoook.',
      '.........kyyaaaaaaooddk.',
      '........kyaaaaaaaoooddk.',
      '........kaaaaaaaooddddk.',
      '........kaaaaaaooodddsk.',
      '.........koooaooodddsk..',
      '......kk..kooooodddsk...',
      '.....kclk..kkddddskk....',
      '....kcbk..kk.kkkkkk.....',
      '...kcbk..kclk...........',
      '..kcbk..kcbk...kk.......',
      '.kcbk..kcbk...kclk......',
      '.kck..kcbk...kcbk.......',
      '..k..kcbk...kcbk........',
      '....kcbk...kcbk.........',
      '....kck...kcbk..........',
      '.....k...kcbk...........',
      '.........kck............',
      '..........k.............',
      '........................',
    ],
  },

  // Flaming multi-tone magma meteor streaking diagonally
  icon_meteor: {
    pal: {
      k: '#36160d',
      w: '#fffbeb',
      y: '#fde047',
      o: '#fb923c',
      r: '#ea580c',
      c: '#dc2626',
      l: '#b07b5c',
      m: '#7c4d36',
      d: '#4f2c1f',
      e: '#facc15',
    },
    rows: [
      '..................kk....',
      '................kkwyk...',
      '..............kkwyoyk...',
      '............kkwyoorck...',
      '..........kkwyoorcck....',
      '........kkwyoorcckk.....',
      '.......kwyoorcckk..y....',
      '......kyoorcckk...yo....',
      '.....kyorcckk....rc.....',
      '....krocKKKKkk..........'.toLowerCase(),
      '...krockdllllmk.........',
      '..krockdmlmlmdmk........',
      '..krrckdmmemdmdk........',
      '..kcckkdmlmddmdk........',
      '...kk.kdmddemddk........',
      '......kdmddddmdk........',
      '......kddddddddk........',
      '.......kddddddk.........',
      '........kkkkkk..........',
      '........................',
      '........................',
      '........................',
      '........................',
      '........................',
    ],
  },

  // Swirling sky-teal & silver tornado kicking up tiny voxel bricks & grass
  icon_tornado: {
    pal: {
      k: '#1e293b',
      w: '#f8fafc',
      l: '#cbd5e1',
      m: '#94a3b8',
      d: '#475569',
      c: '#38bdf8',
      b: '#0284c7',
      g: '#4ade80',
      e: '#15803d',
      t: '#ea580c',
    },
    rows: [
      '........................',
      '....kkkkkkkkkkkkkkkk....',
      '...klllwwwwwwwwllllk....',
      '..kmmmmllllllllllllmk...',
      '..kkddddddddmmmmmmmkk...',
      '....kccmmmmlllllllk.....',
      '...kdddmmmmmmllllk..kk..',
      '....kkddddmmmmllk..kgek.',
      '..kk..kccmmmmllk....kk..',
      '.ktk..kdddmmmddk........',
      '..kk...kkmmmmlk.........',
      '........kcmmdk...kk.....',
      '.......kddmmdk..kcbk....',
      '........kmmlk....kk.....',
      '........kdmmk...........',
      '.......kmmllk...........',
      '........kddmk...........',
      '.........kmlk...........',
      '........kddk............',
      '.........kmk............',
      '..........kk............',
      '...........k............',
      '........................',
      '........................',
    ],
  },

  // Luminous Hollow Purple singularity with cyan & crimson crescents
  icon_purple: {
    pal: {
      k: '#2e1065',
      d: '#581c87',
      v: '#7e22ce',
      m: '#a855f7',
      p: '#e879f9',
      h: '#fae8ff',
      w: '#ffffff',
      c: '#38bdf8',
      b: '#0284c7',
      r: '#fb7185',
      e: '#e11d48',
    },
    rows: [
      '........................',
      '.........kkkkkk.........',
      '.......kkvvvvvvkk.......',
      '......kvvppppppvvk......',
      '.....kvppphhhpppvk......',
      '..kk.kvpphwwwhppvk.kk...',
      '.kcckkphwwwwwwwhpkkrrk..',
      '.kcbkkphwwwwwwwhpkkrek..',
      '.kbbkkphwwwwwwwhpkkeek..',
      '..kk.kvpphwwwhppvk.kk...',
      '.....kvvppwwwppvvk......',
      '.....kvmmphwhpmmvk......',
      '.....kvmmphwhpmmvk......',
      '.....kvvppwwwppvvk......',
      '......kvppwwwppvk.......',
      '......kvpppppppvk.......',
      '.......kvvmmmmvvk.......',
      '......kkdvmmmmvdkk......',
      '.......kkddddddkk.......',
      '.........kkkkkk.........',
      '........................',
      '........................',
      '........................',
      '........................',
    ],
  },

  // Crisp cerulean orbital beam striking a golden-amber shockwave crater
  icon_laser: {
    pal: {
      k: '#0c4a6e',
      b: '#0284c7',
      c: '#38bdf8',
      l: '#bae6fd',
      w: '#ffffff',
      r: '#dc2626',
      o: '#f97316',
      y: '#facc15',
      h: '#fef9c3',
    },
    rows: [
      '........kblwwlbk........',
      '........kclwwlck........',
      '........kclwwlck........',
      '........kclwwlck........',
      '........kclwwlck........',
      '........kclwwlck........',
      '........kclwwlck........',
      '........kclwwlck........',
      '........kclwwlck........',
      '........kclwwlck........',
      '........kclwwlck........',
      '.......kbclwwlcbk.......',
      '......kbcllwwllcbk......',
      '.....kk.bclwwlcb.kk.....',
      '....krokoyhwwhyokork....',
      '...krooyyhwwwwhyyoork...',
      '..krooyyyhwwwwhyyyoork..',
      '..kroyyyyhhhhhhyyyyork..',
      '...krooyyyyyyyyyyoork...',
      '....kkrooooooooorrkk....',
      '......kkrrrrrrrrkk......',
      '........kkkkkkkk........',
      '........................',
      '........................',
    ],
  },

  // Iconic twin floating voxel islands colliding through a golden-orange rift
  icon_incursion: {
    pal: {
      k: '#2c1810',
      v: '#3b241d',
      d: '#9a3412',
      r: '#ea580c',
      o: '#f97316',
      y: '#facc15',
      w: '#fffbeb',
      s: '#78716c',
      m: '#a8a29e',
      l: '#d6d3d1',
      g: '#16a34a',
      e: '#4ade80',
      t: '#b45309',
    },
    rows: [
      '........................',
      '.....kkkoorrrrookkk.....',
      '...kkooyyywwwwyyyookk...',
      '..kooyvvkkkkkkkkvvyook..',
      '...koorvvkkkkkkvvrook...',
      '.....kkddrrrrrrddkk.....',
      '......kssssssssssk......',
      '.....kssmmllllmmssk.....',
      '.....kgeeeggggeeegk.....',
      '......kktmmttmmtkk......',
      '.......k..yyww..k.......',
      '......kr.ywwwwy.rk......',
      '......kr.yywwyy.rk......',
      '.......kktmmttmmk.......',
      '.....kgeeeggggeeegk.....',
      '.....kssmmllllmmssk.....',
      '......kssssssssssk......',
      '.......kksssssskk.......',
      '.........kksskk.........',
      '...........kk...........',
      '........................',
      '........................',
      '........................',
      '........................',
    ],
  },

  // Juicy isometric grass-and-terracotta voxel cube with a gleaming golden builder hammer
  icon_build: {
    pal: {
      k: '#332014',
      h: '#bbf7d0', // grass highlight
      g: '#4ade80', // grass top
      e: '#16a34a', // grass lip
      l: '#fb923c', // terracotta left light
      m: '#ea580c', // terracotta left mid
      r: '#c2410c', // terracotta right mid
      d: '#9a3412', // terracotta right shade
      y: '#fef08a', // gold hammer glint
      o: '#f59e0b', // gold hammer
      w: '#d97706', // wood handle
      s: '#78350f', // handle dark
    },
    rows: [
      '........................',
      '..........kkkk..........',
      '........kkhhhhkk........',
      '......kkhhgggghhkk......',
      '....kkhhgggggggghhkk....',
      '..kkhhgggggggggggghhkk..',
      '..keeggggggggggggggeek..',
      '..keekeeeggggggeeekeek..',
      '..klmkeekeeeeeekeekrdk..',
      '..kllmmmkeeeeeeekrrddk..',
      '..kllmmllkeeeeekrrdddk..',
      '..kllmmllkkeeekkrrdddk..',
      '..kllmmllmkeeekrrrdddk..',
      '...kllmmllkrrkrrrdddk...',
      '....kllmmllkrrrrrdkk....',
      '.....kllmmlkrrrkkoyk....',
      '......kllmlkrkkoyyok....',
      '.......kllmkkooyyok.....',
      '........kkk.kswoyk......',
      '...........kswwk........',
      '..........kswwk.........',
      '..........kssk..........',
      '...........kk...........',
      '........................',
    ],
  },

  // Charming WorldBox-style chibi HCMUE student mini-fig
  icon_npc: {
    pal: {
      k: '#2a1d17',
      h: '#3b2820', // hair dark
      a: '#5c4033', // hair highlight
      s: '#fde0b6', // skin light
      p: '#e8b684', // skin shade
      e: '#1e293b', // eyes
      w: '#ffffff', // crisp white shirt
      g: '#e2e8f0', // shirt shade
      c: '#38bdf8', // sky lanyard light
      b: '#0284c7', // sky lanyard mid
      n: '#1e3a5f', // navy trousers
      d: '#132640', // trousers shade
      f: '#78350f', // shoes
    },
    rows: [
      '........................',
      '........kkkkkkkk........',
      '.......khhhaaahhk.......',
      '......khhhhhhhhhhk......',
      '......khhsssssshhk......',
      '......khssessesshk......',
      '......kssssssssssk......',
      '......kpsssssssspk......',
      '.......kksssssskk.......',
      '......kkwwcbbcwwkk......',
      '.....kwwwwcbbwwwwwk.....',
      '....kskwwwcbbwwwwksk....',
      '....kskwwwgbbgwwwksk....',
      '....kskwwwgbbgwwwksk....',
      '....kpkwwwggggwwwkpk....',
      '.....kkwwwwwwwwwwkk.....',
      '......knnnnknnnnnk......',
      '......knnddknndddk......',
      '......knnddknndddk......',
      '......knnddknndddk......',
      '......kffffkkffffk......',
      '.......kkkk..kkkk.......',
      '........................',
      '........................',
    ],
  },
};

// ============================================================================
// 16x16 UTILITY, SUB-TOOL & WORLDBOX CATEGORY TAB ICONS (32x32 @ 2x)
// ============================================================================
const ICONS_16 = {
  icon_tab_all: {
    pal: { k: '#332014', g: '#4ade80', e: '#16a34a', d: '#b45309', s: '#78716c', y: '#fef08a' },
    rows: [
      '................',
      '.......yy.......',
      '.....kkggkk.....',
      '...kkggggggkk...',
      '..kggggeeggggk..',
      '.keeeeeeeeeeeek.',
      '.kddddddddddddk.',
      '..kddddddddddk..',
      '...kssssssssk...',
      '....kssssssk....',
      '.....kssssk.....',
      '......kssk......',
      '.......kk.......',
      '................',
      '................',
      '................',
    ],
  },
  icon_tab_powers: {
    pal: { k: '#431407', w: '#fffbeb', y: '#fde047', o: '#f97316', r: '#dc2626' },
    rows: [
      '................',
      '........kkk.....',
      '.......kywk.....',
      '......kywwk.....',
      '.....kywwk......',
      '....kywwkkkk....',
      '...koywwwwyk....',
      '...koorrwwyk....',
      '......krowk.....',
      '.....kroyk......',
      '....kroyk.......',
      '...krrrk........',
      '...krkk.........',
      '....kk..........',
      '................',
      '................',
    ],
  },
  icon_tab_create: {
    pal: { k: '#14532d', h: '#bbf7d0', g: '#4ade80', e: '#16a34a', y: '#fde047', d: '#9a3412', l: '#fb923c' },
    rows: [
      '...........y....',
      '.......kk.yhy...',
      '.....kkhhk.y....',
      '...kkhhgghkk....',
      '..khhgggggghk...',
      '..keeggggggek...',
      '..kllkeekdddk...',
      '..kllkllkdddk...',
      '..kllkllkdddk...',
      '...kllkkdddk....',
      '....kllkddk.....',
      '.....klkdk......',
      '......kkk.......',
      '................',
      '................',
      '................',
    ],
  },
  icon_place: {
    pal: { k: '#14532d', h: '#bbf7d0', g: '#4ade80', e: '#16a34a', w: '#ffffff' },
    rows: [
      '................',
      '......kkkk......',
      '......khhk......',
      '......kggk......',
      '......kggk......',
      '..kkkkkggkkkkk..',
      '..khhggwwgghhk..',
      '..kggggwwggggk..',
      '..keeeeeeeeeek..',
      '..kkkkkeekkkkk..',
      '......keek......',
      '......keek......',
      '......keek......',
      '......kkkk......',
      '................',
      '................',
    ],
  },
  icon_erase: {
    pal: { k: '#4c0519', w: '#fff1f2', l: '#fda4af', m: '#f43f5e', d: '#be123c', b: '#92400e', o: '#d97706' },
    rows: [
      '................',
      '....kkkkkkk.....',
      '..kkwllllmmkk...',
      '.kwllmddmmmmmk..',
      '.kllk.kkmmmdmk..',
      '..kk...kobkmmk..',
      '......kobk.kk...',
      '.....kobk.......',
      '....kobk........',
      '...kobk.........',
      '..kobk..........',
      '..kbbk..........',
      '...kk...........',
      '................',
      '................',
      '................',
    ],
  },
  icon_share: {
    pal: { k: '#0c4a6e', w: '#f0f9ff', c: '#38bdf8', b: '#0284c7' },
    rows: [
      '................',
      '.........kkkk...',
      '........kcwwck..',
      '.......kccbbcck.',
      '......kcbk..kck.',
      '.....kcbk..kcbk.',
      '....kcck..kcbk..',
      '...kcbk..kcbk...',
      '..kcbk..kcck....',
      '.kck..kcbk......',
      '.kccbbcck.......',
      '..kcwwck........',
      '...kkkk.........',
      '................',
      '................',
      '................',
    ],
  },
  icon_export: {
    pal: { k: '#4a2c18', y: '#fef08a', o: '#f59e0b', d: '#b45309', w: '#fffbeb' },
    rows: [
      '................',
      '......kkkk......',
      '......kwwk......',
      '......kyyk......',
      '......kyyk......',
      '...kkkkyykkkk...',
      '...koyyyyyyok...',
      '....koyyyyok....',
      '.....koyyok.....',
      '......kddk......',
      '..kk...kk...kk..',
      '..kdk......kdk..',
      '..kddddddddddk..',
      '..kkkkkkkkkkkk..',
      '................',
      '................',
    ],
  },
  icon_import: {
    pal: { k: '#14532d', h: '#bbf7d0', g: '#4ade80', e: '#16a34a', w: '#ffffff' },
    rows: [
      '................',
      '.......kk.......',
      '......kwwk......',
      '.....khgggk.....',
      '....khgggggk....',
      '...khgggggggk...',
      '...kkkkeekkkk...',
      '......keek......',
      '......keek......',
      '......kkkk......',
      '..kk........kk..',
      '..kek......kek..',
      '..keeeeeeeeeek..',
      '..kkkkkkkkkkkk..',
      '................',
      '................',
    ],
  },
  icon_crowd: {
    pal: { k: '#332014', s: '#fde0b6', e: '#1e293b', w: '#ffffff', b: '#0284c7', r: '#ef4444', g: '#22c55e' },
    rows: [
      '................',
      '......kkkk......',
      '.....kssssk.....',
      '..kkkksesskkkk..',
      '.kssskkkkkksssk.',
      '.kseskwwwwksesk.',
      '..kkkwwbbwwkkk..',
      '.krrkwwbbwwkggk.',
      '.krrkwwwwwwkggk.',
      '.krrk.kbbk.kggk.',
      '..kk..kbbk..kk..',
      '......kkkk......',
      '................',
      '................',
      '................',
      '................',
    ],
  },
  icon_update: {
    pal: { k: '#431407', w: '#ffffff', y: '#fef08a', o: '#f59e0b' },
    rows: [
      '................',
      '.......kk.......',
      '......kwwk......',
      '.....kkyykk.....',
      '..kkkyyyyyykkk..',
      '.kwwyyyyyyyywwk.',
      '..koyywwwwyyok..',
      '...koywwwwyok...',
      '....koyyyyok....',
      '...koyyokyyok...',
      '...koyk..kyok...',
      '..koyk....kyok..',
      '..kkk......kkk..',
      '................',
      '................',
      '................',
    ],
  },
  // Kinetic golden-core physics impulse orb with silver-sky rim (zero bomb/fuse look)
  icon_breacher: {
    pal: {
      k: '#1e293b',
      w: '#ffffff',
      y: '#fef08a',
      o: '#f59e0b',
      d: '#b45309',
      c: '#38bdf8',
      b: '#0284c7',
      l: '#cbd5e1',
    },
    rows: [
      '................',
      '......kkkk......',
      '....kkcllckk....',
      '...kclwwwwlck...',
      '..kclwyyyywlck..',
      '..kllwywwyoolk..',
      '.kclwywwwwyobck.',
      '.kclwywwwwyobck.',
      '..kllwyyyyoolk..',
      '..kcloyyyyodck..',
      '...kcbooddobk...',
      '....kkcbbckk....',
      '......kkkk......',
      '..kbc...........',
      '.kbc............',
      '................',
    ],
  },
  icon_boulder: {
    pal: { k: '#332014', d: '#6b5b4b', m: '#917d68', l: '#bda892', w: '#efe4d4' },
    rows: [
      '................',
      '................',
      '.....kkkkkk.....',
      '...kkwwllmmkk...',
      '..kwlllmmmmddk..',
      '..klllmmmmdddk..',
      '.kllmmmmmmddddk.',
      '.klmmmmmmmddddk.',
      '.kmmmmmmmdddddk.',
      '.kmmmmddddddddk.',
      '..kmmddddddddk..',
      '..kddddddddddk..',
      '...kkddddddkk...',
      '.....kkkkkk.....',
      '................',
      '................',
    ],
  },
  icon_wreckingball: {
    pal: { k: '#0f172a', d: '#1e3a5f', m: '#335c85', l: '#7dd3fc', w: '#f0f9ff', g: '#f59e0b', y: '#fef08a' },
    rows: [
      '.......kk.......',
      '......kygk......',
      '.......kk.......',
      '......kygk......',
      '.....kkkkkk.....',
      '...kkwllmmmkk...',
      '..kwwllmmmdddk..',
      '..kwllmmmddddk..',
      '..kllmmmmddddk..',
      '..kmmmmmmddddk..',
      '..kmmmmdddddk...',
      '...kddddddddk...',
      '....kkddddkk....',
      '......kkkk......',
      '................',
      '................',
    ],
  },
  icon_container: {
    pal: { k: '#36160d', d: '#991b1b', m: '#dc2626', l: '#fb7185', s: '#475569' },
    rows: [
      '................',
      '................',
      '................',
      '.kkkkkkkkkkkkkk.',
      '.kllkllkllkllkk.',
      '.kmmkmmkmmkmmkk.',
      '.kmmkmmkmmkmmkk.',
      '.kmmkmmkmmkmmkk.',
      '.kmmkmmkmmkmmkk.',
      '.kddkddkddkddkk.',
      '.kssssssssssssk.',
      '.kkkkkkkkkkkkkk.',
      '................',
      '................',
      '................',
      '................',
    ],
  },
  icon_bowling: {
    pal: { k: '#0f172a', d: '#1e293b', m: '#334155', l: '#94a3b8', w: '#f8fafc' },
    rows: [
      '................',
      '................',
      '.....kkkkkk.....',
      '...kkmmwlmmkk...',
      '..kmmlkllkmmmk..',
      '..kmmllmmllmmk..',
      '.kmmmmlkkmmmmmk.',
      '.kmmmmmmmmddddk.',
      '.kmmmmmmmdddddk.',
      '.kmmmmmmddddddk.',
      '..kmmmmddddddk..',
      '..kddddddddddk..',
      '...kkddddddkk...',
      '.....kkkkkk.....',
      '................',
      '................',
    ],
  },
  icon_shower: {
    pal: { k: '#431407', r: '#dc2626', o: '#f97316', y: '#fef08a', d: '#78350f' },
    rows: [
      '....k......k....',
      '...kyk....kyk...',
      '..kyok...kyok...',
      '.kyork..kyork...',
      '..kdk....kdk....',
      '........k....k..',
      '.......kyk..kyk.',
      '..k...kyok.kyok.',
      '.kyk.kyorkkyork.',
      'kyok..kdk..kdk..',
      'kyork...........',
      '.kdk....k.......',
      '.......kyk......',
      '......kyok......',
      '.....kyork......',
      '......kdk.......',
    ],
  },
  icon_orbit: {
    pal: { k: '#0c4a6e', c: '#0284c7', l: '#38bdf8', w: '#f0f9ff', g: '#4ade80' },
    rows: [
      '................',
      '.....kkkkkk.....',
      '...kkcccccckk...',
      '..kcc......cck..',
      '.kc...kkkk...ck.',
      '.kc..klwwlk..ck.',
      '.kc..klgglk..ck.',
      '.kc...kkkk...ck.',
      '..kcc......cck..',
      '...kkcccccckk...',
      '.....kkkkkk.....',
      '........kcck....',
      '.......kcccck...',
      '........kkkk....',
      '................',
      '................',
    ],
  },
  icon_drone: {
    pal: { k: '#1e293b', s: '#475569', l: '#94a3b8', c: '#0284c7', w: '#7dd3fc' },
    rows: [
      '................',
      '................',
      '.kkkk......kkkk.',
      '.kllk......kllk.',
      '..kkskkkkkkskk..',
      '....skcwwcks....',
      '.....kcccck.....',
      '.....kkkkkk.....',
      '....ss....ss....',
      '...ss......ss...',
      '.kkkk......kkkk.',
      '.kllk......kllk.',
      '.kkkk......kkkk.',
      '................',
      '................',
      '................',
    ],
  },
  icon_pause: {
    pal: { k: '#3b2214', m: '#78350f', l: '#d97706', h: '#fde68a' },
    rows: [
      '................',
      '................',
      '...kkkk..kkkk...',
      '...khhk..khhk...',
      '...kllk..kllk...',
      '...kllk..kllk...',
      '...kmmk..kmmk...',
      '...kmmk..kmmk...',
      '...kmmk..kmmk...',
      '...kmmk..kmmk...',
      '...kmmk..kmmk...',
      '...kkkk..kkkk...',
      '................',
      '................',
      '................',
      '................',
    ],
  },
  icon_play: {
    pal: { k: '#14532d', m: '#16a34a', l: '#4ade80', h: '#bbf7d0' },
    rows: [
      '................',
      '................',
      '....kk..........',
      '....khkk........',
      '....khlkk.......',
      '....khllmmkk....',
      '....klllmmmmkk..',
      '....klllmmmmkk..',
      '....kmmmmmmkk...',
      '....kmmmmkk.....',
      '....kmmkk.......',
      '....kk..........',
      '................',
      '................',
      '................',
      '................',
    ],
  },
  icon_day: {
    pal: { k: '#78350f', o: '#f59e0b', y: '#facc15', w: '#fffbeb' },
    rows: [
      '.......k........',
      '.......o........',
      '..o.........o...',
      '...k..kkk..k....',
      '....kkoookk.....',
      '...kowyyywok....',
      'ko.koywwwyok.ok.',
      '...koywwwyok....',
      '....kkoookk.....',
      '...k..kkk..k....',
      '..o.........o...',
      '.......o........',
      '.......k........',
      '................',
      '................',
      '................',
    ],
  },
  icon_sunset: {
    pal: { k: '#7c2d12', o: '#f97316', y: '#fde047', r: '#dc2626', d: '#3b2214' },
    rows: [
      '................',
      '................',
      '.......o........',
      '....o..o..o.....',
      '.....kkkkk......',
      '....koyyyok.....',
      '...koyyyyyok....',
      '...koooooook....',
      '..rrrrrrrrrrr...',
      '.ddddddddddddd..',
      '...ooooooooo....',
      '.....rrrrr......',
      '................',
      '................',
      '................',
      '................',
    ],
  },
  icon_night: {
    pal: { k: '#1e3a8a', b: '#2563eb', l: '#93c5fd', y: '#fde047' },
    rows: [
      '................',
      '......kkkk......',
      '....kkbbbkk.....',
      '...kbbllk.......',
      '..kbbll....y....',
      '..kbbl..........',
      '..kbbl...y......',
      '..kbbl..........',
      '..kbbll.........',
      '...kbbll...y....',
      '....kkbbbbkk....',
      '......kkkkkk....',
      '................',
      '................',
      '................',
      '................',
    ],
  },
  icon_reset: {
    pal: { k: '#4c0519', w: '#ffffff', r: '#fecdd3' },
    rows: [
      '................',
      '................',
      '.....kkkkkk.....',
      '...kkwwwwwwkk...',
      '..kwwk....kwwk..',
      '..kwk......kwk..',
      '.kwwwwk.....kk..',
      '..kwwk......kk..',
      '...kk.......kk..',
      '...........kwk..',
      '..krrk....kwwk..',
      '...kkwwwwwwkk...',
      '.....kkkkkk.....',
      '................',
      '................',
      '................',
    ],
  },
  icon_settings: {
    pal: { k: '#3b2214', d: '#78350f', m: '#b45309', l: '#fbbf24', w: '#fef3c7', c: '#0284c7' },
    rows: [
      '................',
      '......kkkk......',
      '......kwwk......',
      '..kk..kllk..kk..',
      '.kwwkkllllkkwwk.',
      '.klllmkllkmlllk.',
      '..kmmkcccckmmk..',
      'kkkmmkcwwckmmkkk',
      'kllmmkcwwckmmllk',
      'kkkmmkcccckmmkkk',
      '..kddmkcckmddk..',
      '.kddmmkddkmmddk.',
      '.kddkkddddkkddk.',
      '..kk..kddk..kk..',
      '......kddk......',
      '......kkkk......',
    ],
  },
  icon_gfx_low: {
    pal: { k: '#3b2214', g: '#16a34a', h: '#4ade80', d: '#d6c4a4', s: '#efe4cc' },
    rows: [
      '................',
      '................',
      '...........kkkk.',
      '...........kssk.',
      '...........kddk.',
      '...........kddk.',
      '......kkkk.kddk.',
      '......kssk.kddk.',
      '......kddk.kddk.',
      '.kkkk.kddk.kddk.',
      '.khhk.kddk.kddk.',
      '.kggk.kddk.kddk.',
      '.kggk.kddk.kddk.',
      '.kkkk.kkkk.kkkk.',
      '................',
      '................',
    ],
  },
  icon_gfx_med: {
    pal: { k: '#3b2214', y: '#d97706', h: '#fbbf24', d: '#d6c4a4', s: '#efe4cc' },
    rows: [
      '................',
      '................',
      '...........kkkk.',
      '...........kssk.',
      '...........kddk.',
      '...........kddk.',
      '......kkkk.kddk.',
      '......khhk.kddk.',
      '......kyyk.kddk.',
      '.kkkk.kyyk.kddk.',
      '.khhk.kyyk.kddk.',
      '.kyyk.kyyk.kddk.',
      '.kyyk.kyyk.kddk.',
      '.kkkk.kkkk.kkkk.',
      '................',
      '................',
    ],
  },
  icon_gfx_high: {
    pal: { k: '#0c4a6e', c: '#0284c7', h: '#38bdf8', w: '#ffffff', y: '#f59e0b' },
    rows: [
      '............y...',
      '...........ywy..',
      '...........kkkk.',
      '...........khhk.',
      '...........kcck.',
      '...........kcck.',
      '......kkkk.kcck.',
      '......khhk.kcck.',
      '......kcck.kcck.',
      '.kkkk.kcck.kcck.',
      '.khhk.kcck.kcck.',
      '.kcck.kcck.kcck.',
      '.kcck.kcck.kcck.',
      '.kkkk.kkkk.kkkk.',
      '................',
      '................',
    ],
  },
  icon_info: {
    pal: { k: '#0c4a6e', b: '#0284c7', l: '#38bdf8', w: '#ffffff' },
    rows: [
      '................',
      '.....kkkkkk.....',
      '...kkllllllkk...',
      '..kllbbbbbbllk..',
      '.klbbbbwwbbbblk.',
      '.kbbbbbwwbbbbbk.',
      '.kbbbbbbbbbbbbk.',
      '.kbbbbwwwbbbbbk.',
      '.kbbbbbwwbbbbbk.',
      '.kbbbbbwwbbbbbk.',
      '.kbbbbbwwbbbbbk.',
      '.klbbbwwwwbbblk.',
      '..kbbbbbbbbbbk..',
      '...kkbbbbbbkk...',
      '.....kkkkkk.....',
      '................',
    ],
  },
  icon_shield: {
    pal: { k: '#4a2c18', o: '#f59e0b', y: '#fde047', w: '#fffbeb', d: '#b45309' },
    rows: [
      '................',
      '......kkkk......',
      '...kkkyyyykkk...',
      '..kyywwwwwwyyk..',
      '..kywooooowyok..',
      '..kywoywwywoyk..',
      '..kywoywwywoyk..',
      '..kywoywwywoyk..',
      '...kwoooooowk...',
      '...kwoywwyowk...',
      '....kwoooowk....',
      '.....kddddk.....',
      '......kddk......',
      '.......kk.......',
      '................',
      '................',
    ],
  },
};

async function main() {
  console.log('Connecting to Pixelorama PixMcpBridge at', BRIDGE);
  const health = await fetch(`${BRIDGE}/health`).then((r) => r.json());
  console.log('Pixelorama Bridge:', health.pixelorama_version, health.status);

  // Clean up deprecated C4 icons if present
  for (const stale of ['icon_c4.png', 'icon_detonate.png']) {
    const p = path.join(OUT_DIR, stale);
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
      console.log('  Removed deprecated', stale);
    }
  }

  // ==========================================================================
  // WAVE 2: Sunlit WorldBox × Godus 9-Slice Frames, Decks, Tabs & Tactile Tiles
  // ==========================================================================

  // 1. Crafted Honey-Oak + Brass Top HUD Panel (32x32 -> 64x64 @ 2x)
  await drawAndExport(
    'ui_panel',
    32,
    32,
    makeWoodFramePixels(32, 32, {
      outline: '#3b2214',
      woodRail: 3,
      woodHi: '#ecc07d',
      woodMidHi: '#d89d56',
      woodMid: '#b57539',
      woodGrain: '#9d602b',
      woodLo: '#7e481f',
      woodDeep: '#5e3315',
      brassHi: '#fff3b0',
      brassMid: '#f5b82e',
      brassLo: '#b87314',
      innerOutline: '#6b3e1c',
      wellHi: '#fffaf0',
      wellLo: '#e4d3b0',
      fill: '#f8eed6',
      rivet: null,
    }),
    2
  );

  // 2. WorldBox Master Power Deck Base (deeper carved oak + recessed warm stone/parchment well)
  await drawAndExport(
    'ui_deck',
    32,
    32,
    makeWoodFramePixels(32, 32, {
      outline: '#341c10',
      woodRail: 4,
      woodHi: '#f0c580',
      woodMidHi: '#d6974f',
      woodMid: '#ad6b30',
      woodGrain: '#935624',
      woodLo: '#703d18',
      woodDeep: '#512a10',
      brassHi: '#fff6be',
      brassMid: '#f5b82e',
      brassLo: '#b06d11',
      innerOutline: '#5a3216',
      wellHi: '#d8c5a0',
      wellLo: '#fff8ea',
      fill: '#ead9b8',
      rivet: '#c7a97b',
    }),
    2
  );

  // 3. Connected Sunlit Parchment Sub-Drawer (lighter sandstone-brass trim, stacks cleanly over deck)
  await drawAndExport(
    'ui_drawer',
    32,
    32,
    makeWoodFramePixels(32, 32, {
      outline: '#4a2c18',
      woodRail: 2,
      woodHi: '#fae3a5',
      woodMidHi: '#e3b566',
      woodMid: '#c99344',
      woodGrain: '#b47d32',
      woodLo: '#8f5e21',
      woodDeep: '#6c4215',
      brassHi: '#fffbeb',
      brassMid: '#fbbf24',
      brassLo: '#b45309',
      innerOutline: '#8f6333',
      wellHi: '#ffffff',
      wellLo: '#ecdec0',
      fill: '#fffaf0',
      rivet: null,
    }),
    2
  );

  // 4. Illuminated Codex Modal Frame (Loading & Info Dialog)
  await drawAndExport(
    'ui_modal',
    36,
    36,
    makeWoodFramePixels(36, 36, {
      outline: '#341c10',
      woodRail: 4,
      woodHi: '#f5cc87',
      woodMidHi: '#dc9e54',
      woodMid: '#b57335',
      woodGrain: '#9c5f27',
      woodLo: '#78441b',
      woodDeep: '#572e11',
      brassHi: '#fff7c2',
      brassMid: '#f5b82e',
      brassLo: '#b46f12',
      innerOutline: '#6b3e1c',
      wellHi: '#ffffff',
      wellLo: '#e8d9b8',
      fill: '#fffdf5',
      rivet: '#e5b95c',
    }),
    2
  );

  // 5. Recessed Sunlit Vellum Inset
  await drawAndExport(
    'ui_inset',
    24,
    24,
    makeInsetPixels(24, 24, {
      outline: '#b59b72',
      innerShadow: '#dbcaa6',
      innerHighlight: '#fffdf8',
      fill: '#f4e9d0',
    }),
    2
  );

  // 6. Sunlit Gilded Ribbon Badge (Active tool tag / live counter / toast)
  await drawAndExport(
    'ui_badge',
    24,
    24,
    makeTactileTilePixels(24, 24, {
      outline: '#6b3811',
      corner: '#6b3811',
      hi: '#fffbeb',
      hi2: '#fef9c3',
      sideHi: '#fde68a',
      sideLo: '#d97706',
      ledge: '#f59e0b',
      ledgeDeep: '#b45309',
      fill: '#fef3c7',
      bottomLip: 2,
      sparkle: '#ffffff',
    }),
    2
  );

  // 7. Tactile 3D-Beveled Sandstone-Ivory Tool Slot / Button (32x32 -> 64x64 @ 2x)
  await drawAndExport(
    'ui_slot',
    32,
    32,
    makeTactileTilePixels(32, 32, {
      outline: '#4a2e1b',
      corner: '#4a2e1b',
      hi: '#ffffff',
      hi2: '#fffdf7',
      sideHi: '#fffaf0',
      sideLo: '#d4c19d',
      ledge: '#d6c39e',
      ledgeDeep: '#b59d74',
      innerShadow: '#ede0c6',
      fill: '#fbf4e4',
      bottomLip: 3,
      sparkle: null,
    }),
    2
  );

  // 8. Radiant Golden Sun-Crest Active Power Slot
  await drawAndExport(
    'ui_slot_active',
    32,
    32,
    makeTactileTilePixels(32, 32, {
      outline: '#6b2f0b',
      corner: '#6b2f0b',
      hi: '#fffef2',
      hi2: '#fef9c3',
      sideHi: '#fde68a',
      sideLo: '#f59e0b',
      ledge: '#f59e0b',
      ledgeDeep: '#c25e0a',
      innerShadow: '#fcd34d',
      fill: '#fef08a',
      centerGlow: '#fef9c3',
      bottomLip: 3,
      sparkle: '#ffffff',
    }),
    2
  );

  // 9. Godus Cerulean Sky-Gem Tile (Hand / Camera / Sky Controls)
  await drawAndExport(
    'ui_slot_sky',
    32,
    32,
    makeTactileTilePixels(32, 32, {
      outline: '#0c4a6e',
      corner: '#0c4a6e',
      hi: '#f0f9ff',
      hi2: '#e0f2fe',
      sideHi: '#bae6fd',
      sideLo: '#38bdf8',
      ledge: '#38bdf8',
      ledgeDeep: '#0284c7',
      innerShadow: '#7dd3fc',
      fill: '#bae6fd',
      centerGlow: '#e0f2fe',
      bottomLip: 3,
      sparkle: '#ffffff',
    }),
    2
  );

  // 10. Meadow-Emerald Creation Tile (Build / NPC / Create Controls)
  await drawAndExport(
    'ui_slot_emerald',
    32,
    32,
    makeTactileTilePixels(32, 32, {
      outline: '#14532d',
      corner: '#14532d',
      hi: '#f0fdf4',
      hi2: '#dcfce7',
      sideHi: '#bbf7d0',
      sideLo: '#4ade80',
      ledge: '#4ade80',
      ledgeDeep: '#16a34a',
      innerShadow: '#86efac',
      fill: '#bbf7d0',
      centerGlow: '#dcfce7',
      bottomLip: 3,
      sparkle: '#ffffff',
    }),
    2
  );

  // 11. WorldBox Category Bookmark Tabs (24x20 -> 48x40 @ 2x)
  await drawAndExport(
    'ui_tab_idle',
    24,
    20,
    makeBookmarkTabPixels(24, 20, {
      outline: '#4a2c18',
      hi: '#f7ecd4',
      hi2: '#efe0be',
      sideHi: '#ead8b2',
      sideLo: '#bda277',
      fill: '#e3cfa7',
      seam: '#b5996c',
    }),
    2
  );

  await drawAndExport(
    'ui_tab_all',
    24,
    20,
    makeBookmarkTabPixels(24, 20, {
      outline: '#5c2d0c',
      hi: '#fffbeb',
      hi2: '#fef3c7',
      sideHi: '#fde68a',
      sideLo: '#d97706',
      fill: '#fcd34d',
      seam: '#f5b82e',
    }),
    2
  );

  await drawAndExport(
    'ui_tab_powers',
    24,
    20,
    makeBookmarkTabPixels(24, 20, {
      outline: '#58121f',
      hi: '#ffe4e6',
      hi2: '#fecdd3',
      sideHi: '#fda4af',
      sideLo: '#e11d48',
      fill: '#fb7185',
      seam: '#e11d48',
    }),
    2
  );

  await drawAndExport(
    'ui_tab_create',
    24,
    20,
    makeBookmarkTabPixels(24, 20, {
      outline: '#14532d',
      hi: '#f0fdf4',
      hi2: '#dcfce7',
      sideHi: '#86efac',
      sideLo: '#16a34a',
      fill: '#4ade80',
      seam: '#22c55e',
    }),
    2
  );

  // 12. Tactile Enamel Action Buttons (24x24 -> 48x48 @ 2x)
  await drawAndExport(
    'ui_btn_mint',
    24,
    24,
    makeTactileTilePixels(24, 24, {
      outline: '#14532d',
      corner: '#14532d',
      hi: '#f0fdf4',
      hi2: '#dcfce7',
      sideHi: '#86efac',
      sideLo: '#22c55e',
      ledge: '#22c55e',
      ledgeDeep: '#15803d',
      fill: '#86efac',
      bottomLip: 3,
      sparkle: '#ffffff',
    }),
    2
  );

  await drawAndExport(
    'ui_btn_warm',
    24,
    24,
    makeTactileTilePixels(24, 24, {
      outline: '#4c1607',
      corner: '#4c1607',
      hi: '#ffedd5',
      hi2: '#fed7aa',
      sideHi: '#fb923c',
      sideLo: '#ea580c',
      ledge: '#ea580c',
      ledgeDeep: '#b43408',
      fill: '#f97316',
      bottomLip: 3,
      sparkle: '#fff7ed',
    }),
    2
  );

  await drawAndExport(
    'ui_btn_danger',
    24,
    24,
    makeTactileTilePixels(24, 24, {
      outline: '#4c0519',
      corner: '#4c0519',
      hi: '#ffe4e6',
      hi2: '#fda4af',
      sideHi: '#fb7185',
      sideLo: '#e11d48',
      ledge: '#e11d48',
      ledgeDeep: '#9f1239',
      fill: '#f43f5e',
      bottomLip: 3,
      sparkle: '#fff1f2',
    }),
    2
  );

  // Export all 24x24 Hero Tool Icons (48x48 @ 2x)
  for (const [name, spec] of Object.entries(ICONS_24)) {
    const sp = parseAsciiSprite(name, spec.rows, spec.pal, 24);
    await drawAndExport(name, sp.w, sp.h, sp.pixels, 2);
  }

  // Export all 16x16 Utility, Sub-Tool & Tab Icons (32x32 @ 2x)
  for (const [name, spec] of Object.entries(ICONS_16)) {
    const sp = parseAsciiSprite(name, spec.rows, spec.pal, 16);
    await drawAndExport(name, sp.w, sp.h, sp.pixels, 2);
  }

  console.log('ALL WAVE 2 WORLDBOX × GODUS PIXELORAMA UI ASSETS EXPORTED TO', OUT_DIR);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
