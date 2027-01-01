#!/usr/bin/env node
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const publicUiDir = path.join(rootDir, 'public', 'ui');
const publicAssetsDir = path.join(rootDir, 'public', 'assets');

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`FAIL: ${msg}`);
  }
}

function sha256File(absPath, len = 12) {
  return createHash('sha256').update(fs.readFileSync(absPath)).digest('hex').slice(0, len);
}

console.log('=== HCMUE in Voxels — Static Cache & Immutable Asset Proof ===');

// 1. Validate dist/version.json
const versionPath = path.join(distDir, 'version.json');
assert(fs.existsSync(versionPath), 'dist/version.json missing — run npm run build first');
const version = JSON.parse(fs.readFileSync(versionPath, 'utf8'));

for (const key of ['appVersion', 'manifestHash', 'binHash', 'hdrHash', 'uiHash', 'ogHash', 'codeHash']) {
  assert(
    typeof version[key] === 'string' && /^[0-9a-f]{12}$/.test(version[key]),
    `version.${key} must be a 12-char hex SHA-256 hash (got ${version[key]})`
  );
}
assert(version.uiAssets && typeof version.uiAssets === 'object', 'version.uiAssets map missing');
console.log('[PASS 1/6] dist/version.json contains all 7 SHA-256 hashes + uiAssets map');

// 2. Validate every public/ui file has a byte-verified immutable hashed copy
const publicUiFiles = fs
  .readdirSync(publicUiDir)
  .filter((f) => fs.statSync(path.join(publicUiDir, f)).isFile())
  .sort();
assert(publicUiFiles.length >= 40, `Expected >=40 UI assets, found ${publicUiFiles.length}`);

for (const file of publicUiFiles) {
  const mappedUrl = version.uiAssets[file];
  assert(
    typeof mappedUrl === 'string' && mappedUrl.startsWith('./ui/immutable/'),
    `uiAssets['${file}'] must point to ./ui/immutable/... (got ${mappedUrl})`
  );
  const srcPath = path.join(publicUiDir, file);
  const expectedHash = sha256File(srcPath, 8);
  const parsed = path.parse(file);
  const expectedFilename = `${parsed.name}.${expectedHash}${parsed.ext}`;
  assert(
    mappedUrl === `./ui/immutable/${expectedFilename}`,
    `uiAssets['${file}'] mismatch: expected ./ui/immutable/${expectedFilename}, got ${mappedUrl}`
  );
  const emittedPath = path.join(distDir, 'ui', 'immutable', expectedFilename);
  assert(fs.existsSync(emittedPath), `Missing emitted immutable UI file: ${emittedPath}`);
  assert(
    sha256File(emittedPath, 12) === sha256File(srcPath, 12),
    `Content hash mismatch for ${emittedPath}`
  );
}
console.log(`[PASS 2/6] All ${publicUiFiles.length} UI PNGs verified in dist/ui/immutable/ with exact SHA-256`);

// 3. Validate core binary/HDR/OG assets
const coreChecks = [
  ['voxel_manifest.json', `assets/voxel_manifest.${version.manifestHash}.json`, version.manifestHash, publicAssetsDir],
  ['hcmue_voxels.bin', `assets/hcmue_voxels.${version.binHash}.bin`, version.binHash, publicAssetsDir],
  ['saigon_sky.hdr', `assets/saigon_sky.${version.hdrHash}.hdr`, version.hdrHash, publicAssetsDir],
  ['og_preview.png', `assets/og_preview.${version.ogHash}.png`, version.ogHash, path.join(rootDir, 'public')],
];
for (const [srcName, distRel, expectedHash, srcDir] of coreChecks) {
  const srcPath = path.join(srcDir, srcName);
  const dstPath = path.join(distDir, distRel);
  assert(fs.existsSync(dstPath), `Missing hashed asset ${distRel}`);
  assert(sha256File(srcPath, 12) === expectedHash, `${srcName} hash mismatch vs version.json`);
  assert(sha256File(dstPath, 12) === expectedHash, `${distRel} content mismatch`);
}
console.log('[PASS 3/6] All 4 core assets (manifest, bin, hdr, og_preview) verified with exact SHA-256');

// 4. Audit dist/index.html for zero unhashed asset references
const html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
assert(!/(?:href|src)=["'](?:\.\/|\/)ui\/(?!immutable\/)/.test(html), 'dist/index.html still references unhashed /ui/!');
assert(!html.includes('./assets/voxel_manifest.json'), 'dist/index.html still references unhashed voxel_manifest.json!');
assert(!html.includes('./assets/hcmue_voxels.bin'), 'dist/index.html still references unhashed hcmue_voxels.bin!');
assert(!html.includes('/og_preview.png"'), 'dist/index.html still references unhashed og_preview.png!');
assert(html.includes(version.assets.voxelManifest), 'dist/index.html missing hashed voxelManifest preload');
assert(html.includes(version.assets.voxelBin), 'dist/index.html missing hashed voxelBin preload');
assert(html.includes(`/assets/og_preview.${version.ogHash}.png`), 'dist/index.html missing hashed og_preview URL');

for (const match of html.matchAll(/(?:href|src)=["'](\.\/ui\/immutable\/[^"']+)["']/g)) {
  const rel = match[1].replace(/^\.\//, '');
  assert(fs.existsSync(path.join(distDir, rel)), `dist/index.html points to missing file: ${rel}`);
}
console.log('[PASS 4/6] dist/index.html has zero unhashed UI/map/OG URLs and all links resolve on disk');

// 5. Audit all built CSS files for zero unhashed /ui/ URLs and valid immutable targets
const cssFiles = fs
  .readdirSync(path.join(distDir, 'assets'))
  .filter((f) => f.endsWith('.css'));
assert(cssFiles.length >= 1, 'No built CSS file found in dist/assets/');

let totalCssUiRefs = 0;
for (const cssFile of cssFiles) {
  const css = fs.readFileSync(path.join(distDir, 'assets', cssFile), 'utf8');
  assert(
    !/url\(\s*['"]?(?:\/|\.\.?\/)?ui\/(?!immutable\/)/.test(css),
    `${cssFile} still contains an unhashed /ui/ url()!`
  );
  assert(
    css.includes(`--hcmue-ui-rev:"${version.uiHash}"`),
    `${cssFile} missing --hcmue-ui-rev stamp tying CSS filename hash to uiHash`
  );
  for (const m of css.matchAll(/url\(\s*['"]?\.\.\/ui\/immutable\/([^'")\s]+)['"]?\s*\)/g)) {
    totalCssUiRefs++;
    const imgPath = path.join(distDir, 'ui', 'immutable', m[1]);
    assert(fs.existsSync(imgPath), `${cssFile} references missing immutable UI texture: ${m[1]}`);
  }
}
assert(totalCssUiRefs >= 15, `Expected >=15 hashed CSS UI url() refs, found ${totalCssUiRefs}`);
console.log(`[PASS 5/6] Built CSS (${cssFiles.join(', ')}) has ${totalCssUiRefs} immutable UI refs and 0 unhashed refs`);

// 6. Audit vercel.json cache directives & override ordering
const vercel = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
const rules = vercel.headers ?? [];
const findRuleIndex = (src) => rules.findIndex((r) => r.source === src);
const headerMap = (rule) =>
  Object.fromEntries((rule?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]));

for (const noStorePath of [
  '/',
  '/index.html',
  '/version.json',
  '/ui/(.*)',
  '/assets/voxel_manifest.json',
  '/assets/hcmue_voxels.bin',
  '/assets/saigon_sky.hdr',
  '/og_preview.png',
]) {
  const idx = findRuleIndex(noStorePath);
  assert(idx >= 0, `vercel.json missing header rule for ${noStorePath}`);
  const hm = headerMap(rules[idx]);
  assert(
    hm['cache-control']?.includes('no-store'),
    `vercel.json ${noStorePath} Cache-Control must include no-store (got ${hm['cache-control']})`
  );
  assert(
    hm['cdn-cache-control']?.includes('no-store'),
    `vercel.json ${noStorePath} missing CDN-Cache-Control: no-store`
  );
  assert(
    hm['vercel-cdn-cache-control']?.includes('no-store'),
    `vercel.json ${noStorePath} missing Vercel-CDN-Cache-Control: no-store`
  );
}

const uiWildcardIdx = findRuleIndex('/ui/(.*)');
const uiImmIdx = findRuleIndex('/ui/immutable/(.*)');
assert(uiImmIdx > uiWildcardIdx, 'vercel.json /ui/immutable/(.*) MUST come after /ui/(.*) to override headers');
const uiImmHeaders = headerMap(rules[uiImmIdx]);
assert(
  uiImmHeaders['cache-control']?.includes('immutable') &&
    uiImmHeaders['cdn-cache-control']?.includes('immutable') &&
    uiImmHeaders['vercel-cdn-cache-control']?.includes('immutable'),
  'vercel.json /ui/immutable/(.*) must set immutable on Cache-Control, CDN-Cache-Control, and Vercel-CDN-Cache-Control'
);

const assetsWildcardIdx = findRuleIndex('/assets/(.*)');
const legacyManifestIdx = findRuleIndex('/assets/voxel_manifest.json');
assert(
  legacyManifestIdx > assetsWildcardIdx,
  'vercel.json legacy /assets/voxel_manifest.json MUST come after /assets/(.*)'
);

console.log('[PASS 6/6] vercel.json cache directives & override precedence verified');
console.log('ALL 6 STATIC CACHE & ASSET PROOFS PASSED!');
