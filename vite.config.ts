import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

interface BuildAssetManifest {
  appVersion: string;
  manifestHash: string;
  binHash: string;
  hdrHash: string;
  uiHash: string;
  ogHash: string;
  codeHash: string;
  totalSolidVoxels: number;
  shapeCount: number;
  assets: {
    voxelManifest: string;
    voxelBin: string;
    skyHdr: string;
  };
}

function sha256File(absPath: string): string {
  const buf = fs.readFileSync(absPath);
  return createHash('sha256').update(buf).digest('hex').slice(0, 12);
}

function sha256Directory(dirPath: string): string {
  const hash = createHash('sha256');
  if (fs.existsSync(dirPath)) {
    const files = fs.readdirSync(dirPath).sort();
    for (const file of files) {
      const full = path.join(dirPath, file);
      if (fs.statSync(full).isFile()) {
        hash.update(file);
        hash.update(fs.readFileSync(full));
      }
    }
  }
  return hash.digest('hex').slice(0, 12);
}

function sha256Tree(pathsToHash: string[]): string {
  const hash = createHash('sha256');
  const walk = (target: string): void => {
    if (!fs.existsSync(target)) return;
    const stat = fs.statSync(target);
    if (stat.isFile()) {
      hash.update(path.basename(target));
      hash.update(fs.readFileSync(target));
      return;
    }
    if (stat.isDirectory()) {
      const entries = fs.readdirSync(target).sort();
      for (const entry of entries) {
        walk(path.join(target, entry));
      }
    }
  };
  for (const p of pathsToHash) {
    walk(p);
  }
  return hash.digest('hex').slice(0, 12);
}

function computeAssetManifest(rootDir: string): BuildAssetManifest {
  const assetsDir = path.join(rootDir, 'public', 'assets');
  const uiDir = path.join(rootDir, 'public', 'ui');
  const manifestPath = path.join(assetsDir, 'voxel_manifest.json');
  const binPath = path.join(assetsDir, 'hcmue_voxels.bin');
  const hdrPath = path.join(assetsDir, 'saigon_sky.hdr');

  const manifestHash = sha256File(manifestPath);
  const binHash = sha256File(binPath);
  const hdrHash = sha256File(hdrPath);
  const uiHash = sha256Directory(uiDir);
  const ogPath = path.join(rootDir, 'public', 'og_preview.jpg');
  const ogHash = fs.existsSync(ogPath) ? sha256File(ogPath) : 'none';
  const codeHash = sha256Tree([path.join(rootDir, 'index.html'), path.join(rootDir, 'src')]);
  const appVersion = createHash('sha256')
    .update(`${manifestHash}:${binHash}:${hdrHash}:${uiHash}:${ogHash}:${codeHash}`)
    .digest('hex')
    .slice(0, 12);

  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    totalSolidVoxels?: number;
    shapes?: unknown[];
  };

  return {
    appVersion,
    manifestHash,
    binHash,
    hdrHash,
    uiHash,
    ogHash,
    codeHash,
    totalSolidVoxels: Number(parsed.totalSolidVoxels ?? 0),
    shapeCount: Array.isArray(parsed.shapes) ? parsed.shapes.length : 0,
    assets: {
      voxelManifest: `./assets/voxel_manifest.${manifestHash}.json`,
      voxelBin: `./assets/hcmue_voxels.${binHash}.bin`,
      skyHdr: `./assets/saigon_sky.${hdrHash}.hdr`,
    },
  };
}

function hcmueAssetVersioningPlugin(rootDir: string, manifest: BuildAssetManifest): Plugin {
  const hashedRoutes = new Map<string, string>([
    [`/assets/voxel_manifest.${manifest.manifestHash}.json`, '/assets/voxel_manifest.json'],
    [`/assets/hcmue_voxels.${manifest.binHash}.bin`, '/assets/hcmue_voxels.bin'],
    [`/assets/saigon_sky.${manifest.hdrHash}.hdr`, '/assets/saigon_sky.hdr'],
  ]);

  return {
    name: 'hcmue-asset-versioning',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html
          .replace('./assets/voxel_manifest.json', manifest.assets.voxelManifest)
          .replace('./assets/hcmue_voxels.bin', manifest.assets.voxelBin)
          .replace('./ui/icon_incursion.png', `./ui/icon_incursion.png?v=${manifest.uiHash}`)
          .replace('./ui/icon_build.png', `./ui/icon_build.png?v=${manifest.uiHash}`)
          .replace('./ui/icon_shield.png', `./ui/icon_shield.png?v=${manifest.uiHash}`)
          .replaceAll(
            'https://hcmue-in-voxels.vercel.app/og_preview.jpg',
            `https://hcmue-in-voxels.vercel.app/og_preview.jpg?v=${manifest.ogHash}`
          );
      },
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url) return next();
        const urlObj = new URL(req.url, 'http://localhost');
        if (urlObj.pathname === '/version.json') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
          res.end(JSON.stringify(manifest));
          return;
        }
        const mapped = hashedRoutes.get(urlObj.pathname);
        if (mapped) {
          req.url = mapped;
        }
        next();
      });
    },
    generateBundle() {
      const assetsDir = path.join(rootDir, 'public', 'assets');
      this.emitFile({
        type: 'asset',
        fileName: `assets/voxel_manifest.${manifest.manifestHash}.json`,
        source: fs.readFileSync(path.join(assetsDir, 'voxel_manifest.json')),
      });
      this.emitFile({
        type: 'asset',
        fileName: `assets/hcmue_voxels.${manifest.binHash}.bin`,
        source: fs.readFileSync(path.join(assetsDir, 'hcmue_voxels.bin')),
      });
      this.emitFile({
        type: 'asset',
        fileName: `assets/saigon_sky.${manifest.hdrHash}.hdr`,
        source: fs.readFileSync(path.join(assetsDir, 'saigon_sky.hdr')),
      });
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify(manifest, null, 2),
      });
    },
  };
}

const rootDir = __dirname;
const assetManifest = computeAssetManifest(rootDir);

export default defineConfig({
  base: './',
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  define: {
    __HCMUE_ASSET_MANIFEST__: JSON.stringify(assetManifest),
  },
  plugins: [hcmueAssetVersioningPlugin(rootDir, assetManifest)],
  optimizeDeps: {
    esbuildOptions: {
      target: 'es2022',
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@dimforge/rapier3d-compat')) {
            return 'rapier';
          }
          if (id.includes('node_modules/three')) {
            return 'three';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    host: true,
  },
});
