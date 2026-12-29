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
      let col = pal.fill;
      const edgeL = x === 0;
      const edgeR = x === w - 1;
      const edgeT = y === 0;
      const edgeB = y === h - 1;
      const inL = x === 1;
      const inR = x === w - 2;
      const inT = y === 1;
      const inB = y === h - 2;

      if ((edgeL || edgeR) && (edgeT || edgeB)) {
        continue;
      }
      if (edgeL || edgeR || edgeT || edgeB) {
        col = pal.outline;
      } else if ((inL && inT) || (inR && inT) || (inL && inB) || (inR && inB)) {
        col = pal.outline;
      } else if (inT || inL) {
        col = pal.hi;
      } else if (inB || inR) {
        col = pal.lo;
      } else if (pal.rivet && ((x === 3 || x === w - 4) && (y === 3 || y === h - 4))) {
        col = pal.rivet;
      }
      pixels.push([x, y, col]);
    }
  }
  return pixels;
}

const ICONS_20 = {
  icon_throw: {
    pal: {
      k: '#11151d', d: '#353e4e', m: '#5d6b82', l: '#9aa8bf', w: '#e2e8f0',
      o: '#ea580c', y: '#facc15', r: '#dc2626', c: '#38bdf8',
    },
    rows: [
      '....................',
      '.............kk.....',
      '............kyyk....',
      '...........kywwyk...',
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
      k: '#140f12', r: '#dc2626', o: '#f97316', y: '#facc15', w: '#fef9c3',
      d: '#44352f', m: '#6e574d', l: '#9c8073',
    },
    rows: [
      '....................',
      '................yy..',
      '..............yyo...',
      '............yyor....',
      '..........yyoory....',
      '.........yooryo.....',
      '.......yyooroy......',
      '......yooorooy......',
      '.....yooorkkk.......',
      '....yorrkkdmmk......',
      '...yoorkdmllmmk.....',
      '..yooorkdmlmddmk....',
      '..yoookdmmddmddk....',
      '..yk..kdmdmddmdk....',
      '......kdmddddmdk....',
      '.......kddddddk.....',
      '........kkkkkk......',
      '....................',
      '....................',
      '....................',
    ],
  },
  icon_tornado: {
    pal: {
      k: '#121824', d: '#475569', m: '#94a3b8', l: '#cbd5e1', w: '#f1f5f9',
      c: '#38bdf8', b: '#78573e',
    },
    rows: [
      '....................',
      '....kkkkkkkkkkkk....',
      '...kllllwwwwllllk...',
      '..kmmmmllllllllmmk..',
      '...kkddddddmmmmkk...',
      '.....kmmmmllllk.....',
      '....kdddmmmmddk..b..',
      '.....kkmmmmllk......',
      '..b...kddmmmddk.....',
      '.......kkmmllk......',
      '........kdmmddk..b..',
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
  icon_hand: {
    pal: {
      k: '#11151d',
      d: '#b47448',
      m: '#e2a16f',
      l: '#f6c89f',
      w: '#fde8d0',
      s: '#334155',
      c: '#64748b',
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
  icon_purple: {
    pal: {
      k: '#120824',
      d: '#4c1d95',
      v: '#7c3aed',
      m: '#c084fc',
      p: '#f0abfc',
      w: '#ffffff',
      b: '#38bdf8',
      B: '#0284c7',
      r: '#fb7185',
      R: '#dc2626',
    },
    rows: [
      '....................',
      '........d..m........',
      '.......dvmmvd.......',
      '......dvppppvd......',
      '..BB.dvppwwppvd.RR..',
      '.BbbBvpwwwwwppvRrrR.',
      '.BbwbvpwwwwwppvRwrR.',
      '..BB.dvppwwwppvdRR..',
      '.....dvppwwwppvd....',
      '....dvmpwwwwpmvd....',
      '....dvmpwwwwpmvd....',
      '.....dvppwwwppvd....',
      '.....dvppwwwppvd....',
      '......dvppppvd......',
      '.....m.dvmmvd.p.....',
      '....v...dddd...v....',
      '........v..m........',
      '....................',
      '....................',
      '....................',
    ],
  },
  icon_laser: {
    pal: {
      k: '#0b1220', b: '#0284c7', c: '#38bdf8', w: '#e0f2fe',
      o: '#f97316', y: '#fde047',
    },
    rows: [
      '........bwwb........',
      '........cwwc........',
      '........cwwc........',
      '........cwwc........',
      '........cwwc........',
      '........cwwc........',
      '........cwwc........',
      '........cwwc........',
      '........cwwc........',
      '........cwwc........',
      '.......bcwwcb.......',
      '......bccwwccb......',
      '....y..bcwwcb..y....',
      '.....y.oywwyo.y.....',
      '....ooyywwwwyyoo....',
      '...ooyyywwwwyyyoo...',
      '....oooyyyyyyooo....',
      '......oooooooo......',
      '....................',
      '....................',
    ],
  },
  icon_incursion: {
    pal: {
      k: '#120814',
      d: '#7f1d1d',
      r: '#dc2626',
      o: '#fb7185',
      p: '#581c87',
      g: '#10b981',
      l: '#6ee7b7',
      w: '#f8fafc',
      b: '#2563eb',
      c: '#38bdf8',
      e: '#22c55e',
    },
    rows: [
      '....................',
      '......kkkkkkkk......',
      '....kkddrrrrddkk....',
      '...kdrrroorrrddpk...',
      '..kdrroorrrrrdpppk..',
      '..kdrddrrrrddppppk..',
      '...kddddddddddppk...',
      '..g..kkkddddkkk..g..',
      '.glg..rggwwggr..glg.',
      '.ggllggwwwwwggllgg..',
      '..rrggwwwwwwwggrr...',
      '...g..rggwwggr..g...',
      '...kbbbbbbbbcccck...',
      '..kbbbeeebbcccccek..',
      '..kbbeeeebbccceeek..',
      '...kbbebbbbccccck...',
      '....kkbbbbbbcckk....',
      '......kkkkkkkk......',
      '....................',
      '....................',
    ],
  },
};

const ICONS_16 = {
  icon_breacher: {
    pal: { k: '#11151d', d: '#334155', m: '#64748b', l: '#cbd5e1', o: '#f97316', y: '#fde047' },
    rows: [
      '................',
      '.........yy.....',
      '........yoo.....',
      '.......kkok.....',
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
    pal: { k: '#141312', d: '#57534e', m: '#78716c', l: '#a8a29e' },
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
    pal: { k: '#0d1017', d: '#272c38', m: '#475266', l: '#94a3b8' },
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
    pal: { k: '#141013', d: '#991b1b', m: '#dc2626', l: '#f87171', s: '#475569' },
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
    pal: { k: '#05060a', d: '#1e293b', m: '#334155', l: '#94a3b8' },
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
  icon_c4: {
    pal: { k: '#11151d', g: '#3f6212', m: '#65a30d', l: '#a3e635', r: '#ef4444', y: '#fde047', s: '#64748b' },
    rows: [
      '................',
      '................',
      '......kk........',
      '.....krrk.......',
      '.....kryk.......',
      '..kkkkkkkkkkkk..',
      '.kssllllllllssk.',
      '.kssmmmmmmmmssk.',
      '.kssmmggggmmssk.',
      '.kssmmggggmmssk.',
      '.kssggggggggssk.',
      '..kkkkkkkkkkkk..',
      '................',
      '................',
      '................',
      '................',
    ],
  },
  icon_detonate: {
    pal: { k: '#140c0c', r: '#ef4444', o: '#f97316', y: '#fde047', w: '#ffffff' },
    rows: [
      '.......y........',
      '..y....y....y...',
      '...y..yoy..y....',
      '....yrooyry.....',
      '..yyrowwworyy...',
      '...rowwwwwor....',
      '.yyowwwwwwwoyy..',
      '...rowwwwwor....',
      '..yyrowwworyy...',
      '....yrooyry.....',
      '...y..yoy..y....',
      '..y....y....y...',
      '.......y........',
      '................',
      '................',
      '................',
    ],
  },
  icon_shower: {
    pal: { r: '#ef4444', o: '#f97316', y: '#fde047', d: '#6e574d' },
    rows: [
      '....y......y....',
      '...yo.....yo....',
      '..yor....yor....',
      '.yord...yord....',
      '..dd.....dd.....',
      '........y....y..',
      '.......yo...yo..',
      '..y...yor..yor..',
      '.yo..yord.yord..',
      'yor...dd...dd...',
      'yord............',
      '.dd.....y.......',
      '.......yo.......',
      '......yor.......',
      '.....yord.......',
      '......dd........',
    ],
  },
  icon_orbit: {
    pal: { k: '#0f172a', c: '#38bdf8', w: '#e0f2fe', d: '#64748b' },
    rows: [
      '................',
      '.....cccccc.....',
      '...cc......cc...',
      '..c..........c..',
      '.c....wwww....c.',
      '.c...wccccw...c.',
      '.c...wccccw...c.',
      '.c....wwww....c.',
      '..c..........c..',
      '...cc......cc...',
      '.....cccccc.....',
      '.........cc.....',
      '........cccc....',
      '.........cc.....',
      '................',
      '................',
    ],
  },
  icon_drone: {
    pal: { k: '#0f172a', s: '#94a3b8', w: '#f8fafc', c: '#38bdf8' },
    rows: [
      '................',
      '................',
      '.wwww......wwww.',
      '..ss........ss..',
      '...ss.kkkk.ss...',
      '....sskcckss....',
      '.....kcccck.....',
      '.....kkkkkk.....',
      '....ss....ss....',
      '...ss......ss...',
      '..ss........ss..',
      '.wwww......wwww.',
      '................',
      '................',
      '................',
      '................',
    ],
  },
  icon_pause: {
    pal: { k: '#0f172a', w: '#f8fafc', s: '#94a3b8' },
    rows: [
      '................',
      '................',
      '...kkkk..kkkk...',
      '...kwwk..kwwk...',
      '...kwwk..kwwk...',
      '...kwwk..kwwk...',
      '...kwwk..kwwk...',
      '...kwwk..kwwk...',
      '...kwwk..kwwk...',
      '...kwwk..kwwk...',
      '...kssk..kssk...',
      '...kkkk..kkkk...',
      '................',
      '................',
      '................',
      '................',
    ],
  },
  icon_play: {
    pal: { k: '#0f172a', w: '#f8fafc', s: '#94a3b8' },
    rows: [
      '................',
      '................',
      '....kk..........',
      '....kwkk........',
      '....kwwwkk......',
      '....kwwwwwkk....',
      '....kwwwwwwwk...',
      '....kwwwwwwwk...',
      '....ksssssskk...',
      '....ksssskk.....',
      '....ksskk.......',
      '....kk..........',
      '................',
      '................',
      '................',
      '................',
    ],
  },
  icon_day: {
    pal: { y: '#fde047', o: '#f59e0b', w: '#fef9c3' },
    rows: [
      '.......y........',
      '.......y........',
      '..y.........y...',
      '...y..ooo..y....',
      '.....owwwo......',
      '....owyyywo.....',
      'yy..owyyywo..yy.',
      '....owyyywo.....',
      '.....owwwo......',
      '...y..ooo..y....',
      '..y.........y...',
      '.......y........',
      '.......y........',
      '................',
      '................',
      '................',
    ],
  },
  icon_sunset: {
    pal: { o: '#f97316', y: '#fde047', r: '#dc2626', d: '#475569' },
    rows: [
      '................',
      '................',
      '.......y........',
      '....y..y..y.....',
      '.....ooooo......',
      '....oyyyyyo.....',
      '...oyyyyyyyo....',
      '...ooooooooo....',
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
    pal: { y: '#fde047', w: '#f8fafc', b: '#93c5fd' },
    rows: [
      '................',
      '......yyyy......',
      '....yyybbb......',
      '...yyy..........',
      '..yyy......w....',
      '..yy............',
      '..yy.....w......',
      '..yy............',
      '..yyy...........',
      '...yyy.....w....',
      '....yyyyyyy.....',
      '......yyyy......',
      '................',
      '................',
      '................',
      '................',
    ],
  },
  icon_reset: {
    pal: { k: '#11151d', r: '#f87171', w: '#fee2e2' },
    rows: [
      '................',
      '................',
      '.....rrrrrr.....',
      '...rrwwwwwwrr...',
      '..rrw......wrr..',
      '..rw........wr..',
      '.rrrrr.......r..',
      '..rrr........r..',
      '...r.........r..',
      '............wr..',
      '..rrw......wrr..',
      '...rrwwwwwwrr...',
      '.....rrrrrr.....',
      '................',
      '................',
      '................',
    ],
  },
  icon_settings: {
    pal: { k: '#0f172a', d: '#475569', m: '#94a3b8', l: '#e2e8f0', c: '#38bdf8' },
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
    pal: { k: '#0f172a', g: '#22c55e', h: '#86efac', d: '#334155', s: '#475569' },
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
    pal: { k: '#0f172a', y: '#f59e0b', h: '#fde047', d: '#334155', s: '#475569' },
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
    pal: { k: '#0f172a', c: '#38bdf8', h: '#bae6fd', w: '#ffffff', y: '#fde047' },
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
};

async function main() {
  console.log('Connecting to Pixelorama PixMcpBridge at', BRIDGE);
  const health = await fetch(`${BRIDGE}/health`).then((r) => r.json());
  console.log('Pixelorama Bridge:', health.pixelorama_version, health.status);

  await drawAndExport(
    'ui_panel',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#0c0f15',
      hi: '#455064',
      lo: '#161b24',
      fill: '#222834',
      rivet: '#63718a',
    }),
    2
  );
  await drawAndExport(
    'ui_slot',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#0b0e14',
      hi: '#171c26',
      lo: '#384357',
      fill: '#1d232f',
      rivet: null,
    }),
    2
  );
  await drawAndExport(
    'ui_slot_active',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#1a1106',
      hi: '#fde047',
      lo: '#b45309',
      fill: '#3c2a12',
      rivet: '#fbbf24',
    }),
    2
  );
  await drawAndExport(
    'ui_btn_danger',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#1a0909',
      hi: '#ef4444',
      lo: '#450a0a',
      fill: '#7f1d1d',
      rivet: '#fca5a5',
    }),
    2
  );
  await drawAndExport(
    'ui_btn_warm',
    24,
    24,
    makeNineSlicePixels(24, 24, {
      outline: '#1c0f06',
      hi: '#fb923c',
      lo: '#5c2108',
      fill: '#9a3412',
      rivet: '#fed7aa',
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

  console.log('ALL PIXELORAMA UI ASSETS EXPORTED TO', OUT_DIR);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
