import { ASSET_MANIFEST, type AppAssetManifest } from '../assetManifest';

const RELOAD_GUARD_KEY = 'hcmue_reloaded_version';
const VERSION_QUERY_PARAM = '_v';
const BOOT_CHECK_TIMEOUT_MS = 4000;
const BOOT_RETRY_DELAY_MS = 8000;
const VISIBILITY_THROTTLE_MS = 30_000;
const PERIODIC_POLL_MS = 3 * 60_000;

let bootVersionCheckCompleted = false;

export interface ServerVersionPayload {
  appVersion: string;
  manifestHash: string;
  binHash: string;
  hdrHash?: string;
  uiHash?: string;
  ogHash?: string;
  codeHash?: string;
  totalSolidVoxels?: number;
  shapeCount?: number;
}

export function isVersionStale(
  local: Pick<
    AppAssetManifest,
    'appVersion' | 'manifestHash' | 'binHash' | 'hdrHash' | 'uiHash' | 'ogHash' | 'codeHash'
  >,
  server: ServerVersionPayload
): boolean {
  if (!server.appVersion || local.appVersion === 'dev') return false;
  if (
    server.appVersion !== local.appVersion ||
    server.binHash !== local.binHash ||
    server.manifestHash !== local.manifestHash
  ) {
    return true;
  }
  if (server.uiHash && local.uiHash && server.uiHash !== local.uiHash) return true;
  if (server.codeHash && local.codeHash && server.codeHash !== local.codeHash) return true;
  if (server.hdrHash && local.hdrHash && server.hdrHash !== local.hdrHash) return true;
  if (server.ogHash && local.ogHash && server.ogHash !== local.ogHash) return true;
  return false;
}

export async function fetchServerVersion(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<ServerVersionPayload | null> {
  try {
    const resp = await fetchImpl(`./version.json?_t=${Date.now()}`, {
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache, no-store, max-age=0',
        Pragma: 'no-cache',
      },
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
  if (typeof window === 'undefined') return;
  if ('caches' in window) {
    try {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k)));
    } catch {
      // Ignore restricted storage contexts
    }
  }
  if ('serviceWorker' in navigator) {
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    } catch {
      // Ignore restricted service worker contexts
    }
  }
}

function getReloadedVersionGuard(): string | null {
  try {
    return window.sessionStorage.getItem(RELOAD_GUARD_KEY);
  } catch {
    return null;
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
    bootVersionCheckCompleted = true;
    return false;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), BOOT_CHECK_TIMEOUT_MS);
  try {
    const server = await fetchServerVersion(fetch, controller.signal);
    if (!server) {
      bootVersionCheckCompleted = false;
      return false;
    }
    bootVersionCheckCompleted = true;
    if (!isVersionStale(ASSET_MANIFEST, server)) {
      return false;
    }

    if (getReloadedVersionGuard() === server.appVersion) {
      return false;
    }

    await triggerCleanReload(server.appVersion);
    return true;
  } finally {
    window.clearTimeout(timer);
  }
}

export function installStaleAssetRecovery(): () => void {
  if (typeof window === 'undefined' || ASSET_MANIFEST.appVersion === 'dev') {
    return () => {};
  }

  let recovering = false;
  const onPreloadError = (event: Event): void => {
    event.preventDefault();
    if (recovering) return;
    recovering = true;
    void (async () => {
      const server = await fetchServerVersion();
      const target = server?.appVersion ?? `recover-${Date.now()}`;
      if (getReloadedVersionGuard() === target) {
        recovering = false;
        return;
      }
      await triggerCleanReload(target);
    })();
  };

  window.addEventListener('vite:preloadError', onPreloadError);
  return () => {
    window.removeEventListener('vite:preloadError', onPreloadError);
  };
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

  const runCheck = async (autoReloadIfStale = false): Promise<void> => {
    if (disposed) return;
    lastCheckAt = Date.now();
    const server = await fetchServerVersion();
    if (disposed || !server) return;
    if (!isVersionStale(ASSET_MANIFEST, server)) return;

    if (autoReloadIfStale && getReloadedVersionGuard() !== server.appVersion) {
      await triggerCleanReload(server.appVersion);
      return;
    }
    if (notifiedVersion !== server.appVersion) {
      notifiedVersion = server.appVersion;
      onUpdateAvailable(server);
    }
  };

  const onVisibilityChange = (): void => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - lastCheckAt < VISIBILITY_THROTTLE_MS) return;
    void runCheck(false);
  };

  const onPageShow = (event: PageTransitionEvent): void => {
    if (event.persisted) {
      void runCheck(true);
    }
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pageshow', onPageShow);

  let bootRetryTimer: number | null = null;
  if (!bootVersionCheckCompleted) {
    bootRetryTimer = window.setTimeout(() => {
      bootRetryTimer = null;
      void runCheck(false);
    }, BOOT_RETRY_DELAY_MS);
  }

  const intervalId = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      void runCheck(false);
    }
  }, PERIODIC_POLL_MS);

  return () => {
    disposed = true;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pageshow', onPageShow);
    if (bootRetryTimer !== null) {
      window.clearTimeout(bootRetryTimer);
    }
    window.clearInterval(intervalId);
  };
}
