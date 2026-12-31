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

function parseAsciiSprite(rows, palette) {
  const pixels = [];
  const h = rows.length;
  const w = rows[0].length;
  for (let y = 0; y < h; y++) {
    const row = rows[y];
    for (let x = 0; x < w; x++) {
      const ch = row[x];
      if (ch === '.' || ch === ' ') continue;
      const col = palette[ch];
      if (!col) continue;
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

function makeNineSlicePixels(w, h, pal) {
  const pixels = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const edgeL = x === 0;
      const edgeR = x === w - 1;
      const edgeT = y === 0;
      const edgeB = y === h - 1;
      const inL = x === 1;
      const inR = x === w - 2;
      const inT = y === 1;
      const inB = y === h - 2;
      const in2T = y === 2;
      const in2B = y === h - 3;

      if ((edgeL || edgeR) && (edgeT || edgeB)) continue;

      let col = pal.fill;
      if (edgeL || edgeR || edgeT || edgeB) {
        col = pal.outline;
      } else if ((inL && inT) || (inR && inT) || (inL && inB) || (inR && inB)) {
        col = pal.corner ?? pal.outline;
      } else if (inT || inL) {
        col = pal.hi;
      } else if (inB || inR) {
        col = pal.lo;
      } else if (pal.hi2 && in2T && x >= 2 && x <= w - 3) {
        col = pal.hi2;
      } else if (pal.lo2 && in2B && x >= 2 && x <= w - 3) {
        col = pal.lo2;
      } else if (pal.rivet && ((x === 3 || x === w - 4) && (y === 3 || y === h - 4))) {
        col = pal.rivet;
      }
      pixels.push([x, y, col]);
    }
  }
  return pixels;
}

const ICONS_20 = {
  icon_hand: {
    pal: {
      k: '#1e293b',
      d: '#b87444',
      m: '#e5a370',
      l: '#f9cca3',
      w: '#ffebd6',
      s: '#0284c7',
      c: '#38bdf8',
    },
    rows: [
      '....................',
      '........kk..........',
      '.....kkklmk.kk......',
      '....klmklmkklmk.....',
      '....klmklmkklmk.....',
      '....klmklmkklmkkk...',
      '....klmklmkklmklmk..',
      '..kkklmklmkklmklmk..',
      '.klmklmllmmllmmlmk..',
      '.klmkmlllwwllllmdk..',
      '..klmmllwwwwllmmk...',
      '..kdmlllwwwwllmdk...',
      '...kdmllllllllmdk...',
      '...kddmmmmmmmmddk...',
      '....kddmmmmmmddk....',
      '.....kkcccccckk.....',
      '.....kcssssssck.....',
      '.....kkkkkkkkkk.....',
      '....................',
      '....................',
    ],
  },
  icon_throw: {
    pal: {
      k: '#1e293b', d: '#334155', m: '#64748b', l: '#94a3b8', w: '#f1f5f9',
      o: '#ea580c', y: '#f59e0b', h: '#fef08a',
    },
    rows: [
      '....................',
      '.............kk.....',
      '............kyyk....',
      '...........kyhhyk...',
      '..........kkoyyokk..',
      '........kkddkoook...',
      '.......kdmllkdkk....',
      '......kdmlwwlmdk....',
      '.....kdmlmllmlmdk...',
      '....kdmlmmlllmmmdk..',
      '...kdmllmmllmmmdk...',
      '..kdmmlmmllmmmdk....',
      '..kddmmmmmmmmdk.....',
      '...kkdmmmmmmddk.....',
      '....kddmmmdkdk......',
      '...kdmkkddk.kk......',
      '..kdk..kkk..........',
      '..kk................',
      '....................',
      '....................',
    ],
  },
  icon_meteor: {
    pal: {
      k: '#271710', r: '#dc2626', o: '#f97316', y: '#f59e0b', h: '#fef08a',
      d: '#573b2e', m: '#855c48', l: '#b5846b',
    },
    rows: [
      '....................',
      '...............kkk..',
      '.............kkhhk..',
      '...........kkhyork..',
      '.........kkyhoork...',
      '.......kkyhoorrk....',
      '......kyhoorrrk.....',
      '.....kyoorrkkk......',
      '....krorrkkdmmk.....',
      '...kroorkdmllmmk....',
      '..krrorkdmlmddmk....',
      '..krrkkdmmddmddk....',
      '..kkk.kdmdmddmdk....',
      '......kdmddddmdk....',
      '.......kddddddk.....',
      '........kkkkkk......',
      '....................',
      '....................',
      '....................',
      '....................',
    ],
  },
  icon_tornado: {
    pal: {
      k: '#1e293b', d: '#475569', m: '#64748b', l: '#94a3b8', w: '#e2e8f0',
      c: '#0284c7', b: '#92400e',
    },
    rows: [
      '....................',
      '....kkkkkkkkkkkk....',
      '...kllllwwwwllllk...',
      '..kmmmmllllllllmmk..',
      '...kkddddddmmmmkk...',
      '.....kmmmmllllk.....',
      '....kdddmmmmddk.kb..',
      '.....kkmmmmllk......',
      '.kb...kddmmmddk.....',
      '.......kkmmllk......',
      '........kdmmddk.kc..',
      '........kmmllk......',
      '.......kddmddk......',
      '........kmmlk.......',
      '.........kdmk.......',
      '........kmmlk.......',
      '.........kdk........',
      '..........k.........',
      '....................',
      '....................',
    ],
  },
  icon_purple: {
    pal: {
      k: '#2e1065',
      d: '#5b21b6',
      v: '#7c3aed',
      m: '#a855f7',
      p: '#e879f9',
      w: '#ffffff',
      b: '#0284c7',
      c: '#38bdf8',
      r: '#e11d48',
      f: '#fb7185',
    },
    rows: [
      '....................',
      '........kkkk........',
      '......kkvvvvkk......',
      '.....kvvppppvvk.....',
      '..kk.kvppwwppvk.kk..',
      '.kcckkpwwwwwwpkkffk.',
      '.kcbkkpwwwwwwpkkfrk.',
      '..kk.kvppwwwpvk.kk..',
      '....kvvppwwwpvvvk...',
      '....kvmpwwwwpmvvk...',
      '....kvmpwwwwpmvvk...',
      '.....kvppwwwpvk.....',
      '.....kvppwwwpvk.....',
      '......kvppppvk......',
      '.....kkdvmmvdkk.....',
      '......kkddddkk......',
      '........kkkk........',
      '....................',
      '....................',
      '....................',
    ],
  },
  icon_laser: {
    pal: {
      k: '#0c4a6e', b: '#0284c7', c: '#38bdf8', w: '#f0f9ff',
      r: '#dc2626', o: '#f97316', y: '#facc15',
    },
    rows: [
      '.......kbwwbk.......',
      '.......kcwwck.......',
      '.......kcwwck.......',
      '.......kcwwck.......',
      '.......kcwwck.......',
      '.......kcwwck.......',
      '.......kcwwck.......',
      '.......kcwwck.......',
      '.......kcwwck.......',
      '.......kcwwck.......',
      '......kbcwwcbk......',
      '.....kbccwwccbk.....',
      '....kk.bcwwcb.kk....',
      '...krokoywwyokork...',
      '..krooyywwwwyyoork..',
      '..kroyyywwwwyyyork..',
      '...krooyyyyyyoork...',
      '....kkrrrrrrkk......',
      '......kkkkkk........',
      '....................',
    ],
  },
  icon_incursion: {
    pal: {
      k: '#1c1917',
      v: '#292524',
      d: '#9a3412',
      r: '#ea580c',
      o: '#f97316',
      y: '#facc15',
      w: '#fef9c3',
      s: '#57534e',
      m: '#a8a29e',
      g: '#15803d',
      e: '#22c55e',
    },
    rows: [
      '....................',
      '....kkoorrrrrokk....',
      '..kkooyywwwwyyookk..',
      '.kooyvvkkkkkkvvyook.',
      '..koorvvkkkkvvrook..',
      '....kkddrrrrddkk....',
      '.....kssssssssk.....',
      '....kssmmmmmmssk....',
      '....kgeeggggeegk....',
      '.....kkmkmmkmkk.....',
      '......k..yy..k......',
      '.....kr.ywwy.rk.....',
      '......kkmkmmkmk.....',
      '....kgeeggggeegk....',
      '....kssmmmmmmssk....',
      '.....kssssssssk.....',
      '......kksssskk......',
      '........kkkk........',
      '....................',
      '....................',
    ],
  },
  icon_build: {
    pal: {
      k: '#1e293b',
      t: '#f59e0b',
      h: '#fef08a',
      l: '#d97706',
      m: '#b45309',
      r: '#92400e',
      d: '#78350f',
      c: '#0284c7',
      w: '#ffffff',
    },
    rows: [
      '....................',
      '........kkkk........',
      '......kkhhhkk.......',
      '....kkhhtttthkk.....',
      '..kkhhtttttttthkk...',
      '.khttttttttttttttk..',
      '.kllkttttttttkrrrk..',
      '.kllllkkttkkrrrrrk..',
      '.kllmmllkkrrddrrrk..',
      '.kllllllkrrrrrrrk...',
      '.kllmmllkrrddrrrk...',
      '.kllllllkrrrrrrrk...',
      '..klllllkrkrrrk.....',
      '...kllllkrrkck......',
      '....klllkckcwck.....',
      '.....kllkccwwwck....',
      '......kkkccwcwk.....',
      '........kkccck......',
      '..........kkk.......',
      '....................',
    ],
  },
  icon_npc: {
    pal: {
      k: '#1e293b',
      h: '#2c221e',
      s: '#f5c79c',
      e: '#0f172a',
      w: '#ffffff',
      g: '#cbd5e1',
      b: '#0284c7',
      n: '#1e3a5f',
      d: '#152742',
      f: '#475569',
    },
    rows: [
      '....................',
      '.......kkkkkk.......',
      '......khhhhhhk......',
      '.....khhhhhhhhk.....',
      '.....khsssssshk.....',
      '.....kssessessk.....',
      '.....kssssssssk.....',
      '......kssssssk......',
      '.....kkwwbbwwkk.....',
      '....kwwwwwbwwwwk....',
      '...kskwwwwbwwwksk...',
      '...kskwwwgbgwwksk...',
      '...kskwwwggwwwksk...',
      '....kkwwwwwwwwkk....',
      '.....knnnknnnnk.....',
      '.....knndknnndk.....',
      '.....knndknnndk.....',
      '.....kfffkkfffk.....',
      '......kkk..kkk......',
      '....................',
    ],
  },
};

const ICONS_16 = {
  icon_breacher: {
    pal: { k: '#1e293b', d: '#334155', m: '#64748b', l: '#cbd5e1', o: '#ea580c', y: '#facc15' },
    rows: [
      '................',
      '.........kk.....',
      '........kyok....',
      '.......kkokk....',
      '......kdllk.....',
      '.....kdmllmk....',
      '....kdmllmdk....',
      '...kdmllmdk.....',
      '..kdmmlmdk......',
      '..kddmmdk.......',
      '...kkddk........',
      '....kkk.........',
      '................',
      '................',
      '................',
      '................',
    ],
  },
  icon_boulder: {
    pal: { k: '#1c1917', d: '#57534e', m: '#78716c', l: '#a8a29e' },
    rows: [
      '................',
      '................',
      '.....kkkkkk.....',
      '...kkllllmmkk...',
      '..kllllmmmmddk..',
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
    pal: { k: '#0f172a', d: '#334155', m: '#475569', l: '#94a3b8' },
    rows: [
      '.......kk.......',
      '......kllk......',
      '.......kk.......',
      '......kmmk......',
      '.....kkkkkk.....',
      '...kkllmmmmkk...',
      '..klllmmmmdddk..',
      '..kllmmmmddddk..',
      '..klmmmmmddddk..',
      '..kmmmmmdddddk..',
      '..kmmmmdddddk...',
      '...kddddddddk...',
      '....kkddddkk....',
      '......kkkk......',
      '................',
      '................',
    ],
  },
  icon_container: {
    pal: { k: '#1c1917', d: '#991b1b', m: '#dc2626', l: '#f87171', s: '#475569' },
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
    pal: { k: '#0f172a', d: '#1e293b', m: '#334155', l: '#94a3b8' },
    rows: [
      '................',
      '................',
      '.....kkkkkk.....',
      '...kkmmllmmkk...',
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
    pal: { k: '#0c4a6e', c: '#0284c7', l: '#38bdf8', w: '#e0f2fe' },
    rows: [
      '................',
      '.....kkkkkk.....',
      '...kkcccccckk...',
      '..kcc......cck..',
      '.kc...kkkk...ck.',
      '.kc..klwwlk..ck.',
      '.kc..klcclk..ck.',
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
    pal: { k: '#1e293b', s: '#475569', l: '#94a3b8', c: '#0284c7', w: '#38bdf8' },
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
    pal: { k: '#1e293b', m: '#334155', l: '#64748b' },
    rows: [
      '................',
      '................',
      '...kkkk..kkkk...',
      '...kllk..kllk...',
      '...kmmk..kmmk...',
      '...kmmk..kmmk...',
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
    pal: { k: '#1e293b', m: '#0284c7', l: '#38bdf8' },
    rows: [
      '................',
      '................',
      '....kk..........',
      '....klkk........',
      '....klllkk......',
      '....kllmmmkk....',
      '....kllmmmmmkk..',
      '....kllmmmmmkk..',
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
    pal: { k: '#92400e', o: '#f59e0b', y: '#facc15', w: '#fef9c3' },
    rows: [
      '.......k........',
      '.......o........',
      '..o.........o...',
      '...k..kkk..k....',
      '....kkoookk.....',
      '...kowyyywoK....'.toLowerCase(),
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
    pal: { k: '#7c2d12', o: '#f97316', y: '#facc15', r: '#dc2626', d: '#334155' },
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
    pal: { k: '#1e3a8a', b: '#2563eb', l: '#60a5fa', y: '#f59e0b' },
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
    pal: { k: '#1e293b', d: '#475569', m: '#64748b', l: '#cbd5e1', c: '#0284c7' },
    rows: [
      '................',
      '......kkkk......',
      '......kllk......',
      '..kk..kmmk..kk..',
      '.kllkkmmmmkkllk.',
      '.kmmmmlkkmmmmmk.',
      '..kmmkcccckmmk..',
      'kkkmmkcllckmmkkk',
      'kllmmkcllckmmllk',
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
    pal: { k: '#1e293b', g: '#16a34a', h: '#4ade80', d: '#cbd5e1', s: '#e2e8f0' },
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
    pal: { k: '#1e293b', y: '#d97706', h: '#fbbf24', d: '#cbd5e1', s: '#e2e8f0' },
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
    pal: { k: '#1e293b', c: '#0284c7', h: '#38bdf8', w: '#ffffff', y: '#f59e0b' },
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
    pal: { k: '#78350f', o: '#f59e0b', y: '#fde047', w: '#fffbeb', d: '#b45309' },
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

  // Bright Light-Mode 9-Slice UI Panels & Buttons (Sunny Ivory + Sky Blueprint)
  await drawAndExport(
    'ui_panel',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#2b394e',
      corner: '#2b394e',
      hi: '#ffffff',
      hi2: '#fffdf7',
      lo: '#d8ccb4',
      lo2: '#ede3cf',
      fill: '#fbf7ee',
      rivet: '#d9a441',
    }),
    2
  );

  await drawAndExport(
    'ui_modal',
    28,
    28,
    makeNineSlicePixels(28, 28, {
      outline: '#263248',
      corner: '#263248',
      hi: '#ffffff',
      hi2: '#fef3c7',
      lo: '#d8c9ac',
      lo2: '#f3ead8',
      fill: '#fffdf8',
      rivet: '#f59e0b',
    }),
    2
  );

  await drawAndExport(
    'ui_inset',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#c6b89e',
      corner: '#b5a689',
      hi: '#dfd4be',
      lo: '#ffffff',
      fill: '#f4ede0',
      rivet: null,
    }),
    2
  );

  await drawAndExport(
    'ui_slot',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#4b5b73',
      corner: '#4b5b73',
      hi: '#ffffff',
      lo: '#d9cfbc',
      fill: '#f5f0e4',
      rivet: null,
    }),
    2
  );

  await drawAndExport(
    'ui_slot_active',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#78350f',
      corner: '#78350f',
      hi: '#fefce8',
      hi2: '#fef9c3',
      lo: '#f59e0b',
      lo2: '#fcd34d',
      fill: '#fef08a',
      rivet: '#ffffff',
    }),
    2
  );

  await drawAndExport(
    'ui_slot_sky',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#0c4a6e',
      corner: '#0c4a6e',
      hi: '#f0f9ff',
      hi2: '#e0f2fe',
      lo: '#38bdf8',
      lo2: '#7dd3fc',
      fill: '#bae6fd',
      rivet: '#ffffff',
    }),
    2
  );

  await drawAndExport(
    'ui_btn_danger',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#4c0519',
      corner: '#4c0519',
      hi: '#fda4af',
      lo: '#be123c',
      fill: '#f43f5e',
      rivet: '#ffe4e6',
    }),
    2
  );

  await drawAndExport(
    'ui_btn_warm',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#431407',
      corner: '#431407',
      hi: '#fed7aa',
      lo: '#c2410c',
      fill: '#f97316',
      rivet: '#ffedd5',
    }),
    2
  );

  await drawAndExport(
    'ui_btn_mint',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#065f46',
      corner: '#065f46',
      hi: '#ecfdf5',
      lo: '#34d399',
      fill: '#a7f3d0',
      rivet: '#ffffff',
    }),
    2
  );

  for (const [name, spec] of Object.entries(ICONS_20)) {
    const sp = parseAsciiSprite(spec.rows, spec.pal);
    await drawAndExport(name, sp.w, sp.h, sp.pixels, 2);
  }

  for (const [name, spec] of Object.entries(ICONS_16)) {
    const sp = parseAsciiSprite(spec.rows, spec.pal);
    await drawAndExport(name, sp.w, sp.h, sp.pixels, 2);
  }

  console.log('ALL BRIGHT LIGHT-MODE PIXELORAMA UI ASSETS EXPORTED TO', OUT_DIR);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
