export interface AppAssetUrls {
  voxelManifest: string;
  voxelBin: string;
  skyHdr: string;
  ogPreview?: string;
}

export interface AppAssetManifest {
  appVersion: string;
  manifestHash: string;
  binHash: string;
  hdrHash: string;
  uiHash: string;
  ogHash: string;
  codeHash: string;
  totalSolidVoxels: number;
  shapeCount: number;
  assets: AppAssetUrls;
  uiAssets: Record<string, string>;
}

declare const __HCMUE_ASSET_MANIFEST__: AppAssetManifest | undefined;

const FALLBACK_MANIFEST: AppAssetManifest = {
  appVersion: 'dev',
  manifestHash: 'dev',
  binHash: 'dev',
  hdrHash: 'dev',
  uiHash: 'dev',
  ogHash: 'dev',
  codeHash: 'dev',
  totalSolidVoxels: 0,
  shapeCount: 0,
  assets: {
    voxelManifest: './assets/voxel_manifest.json',
    voxelBin: './assets/hcmue_voxels.bin',
    skyHdr: './assets/saigon_sky.hdr',
    ogPreview: './og_preview.png',
  },
  uiAssets: {},
};

export const ASSET_MANIFEST: AppAssetManifest =
  typeof __HCMUE_ASSET_MANIFEST__ !== 'undefined' ? __HCMUE_ASSET_MANIFEST__ : FALLBACK_MANIFEST;

export function uiIconUrl(filename: string): string {
  const hashed = ASSET_MANIFEST.uiAssets?.[filename];
  if (hashed) return hashed;
  return `./ui/${filename}?v=${ASSET_MANIFEST.uiHash}`;
}

export function withCacheBust(url: string, nonce: string): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}_cb=${encodeURIComponent(nonce)}`;
}
