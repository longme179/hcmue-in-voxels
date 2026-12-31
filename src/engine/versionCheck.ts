import { ASSET_MANIFEST, type AppAssetManifest } from '../assetManifest';

const RELOAD_GUARD_KEY = 'hcmue_reloaded_version';
const VERSION_QUERY_PARAM = '_v';
const BOOT_CHECK_TIMEOUT_MS = 1500;
const VISIBILITY_THROTTLE_MS = 60_000;
const PERIODIC_POLL_MS = 5 * 60_000;

export interface ServerVersionPayload {
  appVersion: string;
  manifestHash: string;
  binHash: string;
  hdrHash?: string;
  uiHash?: string;
  codeHash?: string;
  totalSolidVoxels?: number;
  shapeCount?: number;
}

export function isVersionStale(
  local: Pick<AppAssetManifest, 'appVersion' | 'manifestHash' | 'binHash'>,
  server: ServerVersionPayload
): boolean {
  if (!server.appVersion || local.appVersion === 'dev') return false;
  return (
    server.appVersion !== local.appVersion ||
    server.binHash !== local.binHash ||
    server.manifestHash !== local.manifestHash
  );
}

export async function fetchServerVersion(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<ServerVersionPayload | null> {
  try {
    const resp = await fetchImpl(`./version.json?_t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
      signal,
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as Partial<ServerVersionPayload>;
    if (
      typeof data.appVersion !== 'string' ||
      typeof data.manifestHash !== 'string' ||
      typeof data.binHash !== 'string'
    ) {
      return null;
    }
    return data as ServerVersionPayload;
  } catch {
    return null;
  }
}

export function cleanupVersionQueryParam(): void {
  if (typeof window === 'undefined' || !window.location.search) return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has(VERSION_QUERY_PARAM)) return;
  url.searchParams.delete(VERSION_QUERY_PARAM);
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
}

async function purgeLegacyBrowserCaches(): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const keys = await window.caches.keys();
    await Promise.all(keys.map((k) => window.caches.delete(k)));
  } catch {
    // Ignore restricted storage contexts
  }
}

export async function triggerCleanReload(targetVersion: string): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(RELOAD_GUARD_KEY, targetVersion);
  } catch {
    // Private browsing or blocked sessionStorage
  }
  await purgeLegacyBrowserCaches();
  const url = new URL(window.location.href);
  url.searchParams.set(VERSION_QUERY_PARAM, targetVersion);
  window.location.replace(url.toString());
}

export async function ensureFreshVersionOnBoot(): Promise<boolean> {
  cleanupVersionQueryParam();
  if (typeof window === 'undefined' || ASSET_MANIFEST.appVersion === 'dev') {
    return false;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), BOOT_CHECK_TIMEOUT_MS);
  try {
    const server = await fetchServerVersion(fetch, controller.signal);
    if (!server || !isVersionStale(ASSET_MANIFEST, server)) {
      return false;
    }

    let alreadyReloadedFor: string | null = null;
    try {
      alreadyReloadedFor = window.sessionStorage.getItem(RELOAD_GUARD_KEY);
    } catch {
      alreadyReloadedFor = null;
    }

    if (alreadyReloadedFor === server.appVersion) {
      return false;
    }

    await triggerCleanReload(server.appVersion);
    return true;
  } finally {
    window.clearTimeout(timer);
  }
}

export function startUpdateWatcher(
  onUpdateAvailable: (server: ServerVersionPayload) => void
): () => void {
  if (typeof window === 'undefined' || ASSET_MANIFEST.appVersion === 'dev') {
    return () => {};
  }

  let lastCheckAt = Date.now();
  let notifiedVersion: string | null = null;
  let disposed = false;

  const runCheck = async (): Promise<void> => {
    if (disposed) return;
    lastCheckAt = Date.now();
    const server = await fetchServerVersion();
    if (disposed || !server) return;
    if (isVersionStale(ASSET_MANIFEST, server) && notifiedVersion !== server.appVersion) {
      notifiedVersion = server.appVersion;
      onUpdateAvailable(server);
    }
  };

  const onVisibilityChange = (): void => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - lastCheckAt < VISIBILITY_THROTTLE_MS) return;
    void runCheck();
  };

  const onPageShow = (event: PageTransitionEvent): void => {
    if (event.persisted) {
      void runCheck();
    }
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pageshow', onPageShow);
  const intervalId = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      void runCheck();
    }
  }, PERIODIC_POLL_MS);

  return () => {
    disposed = true;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pageshow', onPageShow);
    window.clearInterval(intervalId);
  };
}
