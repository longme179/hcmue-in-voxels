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
    ogPreview: string;
  };
  uiAssets: Record<string, string>;
}

interface HashedUiEntry {
  filename: string;
  hashedName: string;
  publicRelUrl: string;
  cssRelUrl: string;
  devUrl: string;
  absPath: string;
}

function sha256File(absPath: string, length = 12): string {
  const buf = fs.readFileSync(absPath);
  return createHash('sha256').update(buf).digest('hex').slice(0, length);
}

function scanUiAssets(uiDir: string): { uiHash: string; entries: HashedUiEntry[]; uiAssets: Record<string, string> } {
  const hash = createHash('sha256');
  const entries: HashedUiEntry[] = [];
  const uiAssets: Record<string, string> = {};
  if (fs.existsSync(uiDir)) {
    const files = fs.readdirSync(uiDir).sort();
    for (const file of files) {
      const full = path.join(uiDir, file);
      if (!fs.statSync(full).isFile()) continue;
      const buf = fs.readFileSync(full);
      hash.update(file);
      hash.update(buf);
      const fileHash = createHash('sha256').update(buf).digest('hex').slice(0, 8);
      const parsed = path.parse(file);
      const hashedName = `${parsed.name}.${fileHash}${parsed.ext}`;
      const publicRelUrl = `./ui/immutable/${hashedName}`;
      const cssRelUrl = `../ui/immutable/${hashedName}`;
      const devUrl = `/ui/immutable/${hashedName}`;
      entries.push({
        filename: file,
        hashedName,
        publicRelUrl,
        cssRelUrl,
        devUrl,
        absPath: full,
      });
      uiAssets[file] = publicRelUrl;
    }
  }
  return {
    uiHash: hash.digest('hex').slice(0, 12),
    entries,
    uiAssets,
  };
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

function computeAssetManifest(rootDir: string): {
  manifest: BuildAssetManifest;
  uiEntries: HashedUiEntry[];
} {
  const assetsDir = path.join(rootDir, 'public', 'assets');
  const uiDir = path.join(rootDir, 'public', 'ui');
  const manifestPath = path.join(assetsDir, 'voxel_manifest.json');
  const binPath = path.join(assetsDir, 'hcmue_voxels.bin');
  const hdrPath = path.join(assetsDir, 'saigon_sky.hdr');

  const manifestHash = sha256File(manifestPath);
  const binHash = sha256File(binPath);
  const hdrHash = sha256File(hdrPath);
  const { uiHash, entries: uiEntries, uiAssets } = scanUiAssets(uiDir);
  const ogPath = path.join(rootDir, 'public', 'og_preview.png');
  const ogHash = fs.existsSync(ogPath) ? sha256File(ogPath) : 'none';
  const codeHash = sha256Tree([
    path.join(rootDir, 'index.html'),
    path.join(rootDir, 'src'),
    path.join(rootDir, 'vite.config.ts'),
  ]);
  const appVersion = createHash('sha256')
    .update(`${manifestHash}:${binHash}:${hdrHash}:${uiHash}:${ogHash}:${codeHash}`)
    .digest('hex')
    .slice(0, 12);

  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    totalSolidVoxels?: number;
    shapes?: unknown[];
  };

  return {
    manifest: {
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
        ogPreview: `./assets/og_preview.${ogHash}.png`,
      },
      uiAssets,
    },
    uiEntries,
  };
}

function hcmueAssetVersioningPlugin(
  rootDir: string,
  manifest: BuildAssetManifest,
  uiEntries: HashedUiEntry[]
): Plugin {
  const hashedRoutes = new Map<string, string>([
    [`/assets/voxel_manifest.${manifest.manifestHash}.json`, '/assets/voxel_manifest.json'],
    [`/assets/hcmue_voxels.${manifest.binHash}.bin`, '/assets/hcmue_voxels.bin'],
    [`/assets/saigon_sky.${manifest.hdrHash}.hdr`, '/assets/saigon_sky.hdr'],
    [`/assets/og_preview.${manifest.ogHash}.png`, '/og_preview.png'],
  ]);
  const uiByName = new Map<string, HashedUiEntry>();
  for (const entry of uiEntries) {
    uiByName.set(entry.filename, entry);
    hashedRoutes.set(`/ui/immutable/${entry.hashedName}`, `/ui/${entry.filename}`);
  }

  let isBuild = false;

  const rewriteCssUiUrls = (css: string, targetMode: 'dev' | 'build'): string => {
    const cssUrlPattern =
      /url\(\s*(['"]?)(?:\/|\.\.?\/)?ui\/(?!immutable\/)([A-Za-z0-9_.-]+\.(?:png|webp|svg|jpg|gif))(?:\?[^'")\s]*)?\1\s*\)/g;
    return css.replace(cssUrlPattern, (_match, _quote: string, file: string) => {
      const entry = uiByName.get(file);
      if (!entry) {
        throw new Error(
          `[hcmue-asset-versioning] CSS references missing public/ui asset: ${file}`
        );
      }
      return `url(${targetMode === 'build' ? entry.cssRelUrl : entry.devUrl})`;
    });
  };

  const normalizeBuiltCssImmutableUrls = (css: string): string =>
    css.replace(
      /url\(\s*(['"]?)\/ui\/immutable\/([A-Za-z0-9_.-]+)\1\s*\)/g,
      'url(../ui/immutable/$2)'
    );

  const rewriteHtmlAssetUrls = (html: string): string => {
    const withAssets = html
      .replaceAll('./assets/voxel_manifest.json', manifest.assets.voxelManifest)
      .replaceAll('./assets/hcmue_voxels.bin', manifest.assets.voxelBin)
      .replaceAll('./assets/saigon_sky.hdr', manifest.assets.skyHdr)
      .replaceAll(
        'https://hcmue-in-voxels.vercel.app/og_preview.png',
        `https://hcmue-in-voxels.vercel.app/assets/og_preview.${manifest.ogHash}.png`
      );

    return withAssets.replace(
      /(href|src)=(["'])(?:\.\/|\/)ui\/(?!immutable\/)([A-Za-z0-9_.-]+\.(?:png|webp|svg|jpg|gif))(?:\?[^"']*)?\2/g,
      (_match, attr: string, quote: string, file: string) => {
        const entry = uiByName.get(file);
        if (!entry) {
          throw new Error(
            `[hcmue-asset-versioning] index.html references missing public/ui asset: ${file}`
          );
        }
        return `${attr}=${quote}${entry.publicRelUrl}${quote}`;
      }
    );
  };

  const attachRouteMiddleware = (
    middlewares: {
      use: (
        fn: (
          req: { url?: string },
          res: {
            statusCode: number;
            setHeader: (k: string, v: string) => void;
            end: (body: string) => void;
          },
          next: () => void
        ) => void
      ) => void;
    }
  ): void => {
    middlewares.use((req, res, next) => {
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
  };

  return {
    name: 'hcmue-asset-versioning',
    enforce: 'pre',
    configResolved(config) {
      isBuild = config.command === 'build';
    },
    transform(code, id) {
      const cleanId = id.split('?')[0];
      if (!cleanId.endsWith('.css')) return null;
      if (!isBuild) {
        const rewritten = rewriteCssUiUrls(code, 'dev');
        return rewritten === code ? null : { code: rewritten, map: null };
      }
      if (!/url\(\s*['"]?(?:\/|\.\.?\/)?ui\//.test(code)) return null;
      // Stamp the UI asset manifest hash into CSS before Rollup computes the chunk hash,
      // guaranteeing a new immutable index-<hash>.css filename whenever any UI PNG changes.
      return {
        code: `:root{--hcmue-ui-rev:"${manifest.uiHash}";}\n${code}`,
        map: null,
      };
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const rewritten = rewriteHtmlAssetUrls(html);
        if (/(?:href|src)=["'](?:\.\/|\/)ui\/(?!immutable\/)/.test(rewritten)) {
          throw new Error(
            '[hcmue-asset-versioning] Unhashed /ui/ asset reference remained in transformed index.html'
          );
        }
        return rewritten;
      },
    },
    configureServer(server) {
      attachRouteMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachRouteMiddleware(server.middlewares);
    },
    generateBundle(_options, bundle) {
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
      const ogPath = path.join(rootDir, 'public', 'og_preview.png');
      if (fs.existsSync(ogPath)) {
        this.emitFile({
          type: 'asset',
          fileName: `assets/og_preview.${manifest.ogHash}.png`,
          source: fs.readFileSync(ogPath),
        });
      }
      for (const entry of uiEntries) {
        this.emitFile({
          type: 'asset',
          fileName: `ui/immutable/${entry.hashedName}`,
          source: fs.readFileSync(entry.absPath),
        });
      }
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify(manifest, null, 2),
      });

      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type !== 'asset' || !fileName.endsWith('.css')) continue;
        const rawCss =
          typeof output.source === 'string'
            ? output.source
            : Buffer.from(output.source).toString('utf8');
        const hashedCss = normalizeBuiltCssImmutableUrls(rewriteCssUiUrls(rawCss, 'build'));
        if (/url\(\s*['"]?(?:\/|\.\.?\/)?ui\/(?!immutable\/)/.test(hashedCss)) {
          throw new Error(
            `[hcmue-asset-versioning] Unhashed /ui/ URL remained in emitted CSS ${fileName}`
          );
        }
        output.source = hashedCss;
      }
    },
  };
}

const rootDir = __dirname;
const { manifest: assetManifest, uiEntries } = computeAssetManifest(rootDir);

export default defineConfig({
  base: './',
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  define: {
    __HCMUE_ASSET_MANIFEST__: JSON.stringify(assetManifest),
  },
  plugins: [hcmueAssetVersioningPlugin(rootDir, assetManifest, uiEntries)],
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
