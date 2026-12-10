// Bounded Cache Storage manager wired to the real Service Worker Tier 1 cache
// (`arcward-immutable-v1`) for `?flags=offline-cache`:
// Strict same-origin static-asset allowlist (GLB models, KTX2/PNG surfaces, hashed JS/CSS/WASM
// chunks, surface/model manifests — never caching `/admin/`, `/_/w/`, `/api/`, `/mcp`, or `/obs`),
// 32 MiB LRU byte-budget eviction, graceful fallback when Cache Storage or quota fails, and
// `@arcward/obs` telemetry.
import { obs } from '@arcward/obs';
import { SW_IMMUTABLE_CACHE_NAME, SW_LEGACY_CACHE_NAMES, SW_MANIFEST_CACHE_NAME } from '../sw.ts';

/** Cache Storage bucket name shared with the COOP/COEP-safe Service Worker Tier 1 cache. */
export const OFFLINE_CACHE_NAME = SW_IMMUTABLE_CACHE_NAME;

/** Strict byte budget for `arcward-immutable-v1` managed pre-warm entries (32 MiB). */
export const OFFLINE_CACHE_BUDGET_BYTES = 32 * 1024 * 1024;

/** Local metadata key persisting LRU byte sizes & access timestamps across reloads. */
export const OFFLINE_CACHE_META_KEY = 'arcward.offline-cache.meta.v1';

/** Maximum number of assets auto-discovered in a single pre-warm pass. */
export const OFFLINE_CACHE_MAX_PREWARM = 24;

/** Maximum serialized `localStorage` ledger size accepted before `JSON.parse` (128 KiB). */
export const MAX_OFFLINE_CACHE_META_BYTES = 131_072;

/** Maximum LRU ledger entries restored from `localStorage`. */
export const MAX_OFFLINE_CACHE_META_ENTRIES = 512;

/** Maximum unique asset URLs processed in a single `prewarm()` batch. */
export const MAX_PREWARM_BATCH = 64;

const DENIED_PATH_PREFIXES = ['/admin', '/_/', '/api/', '/mcp', '/obs'] as const;

const ALLOWED_STATIC_PREFIXES = ['/assets/', '/models/', '/surfaces/'] as const;

const ALLOWED_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.css',
  '.wasm',
  '.glb',
  '.bin',
  '.json',
  '.woff2',
  '.ktx2',
  '.png',
  '.webp',
]);

export interface CacheEntryMeta {
  readonly url: string;
  readonly bytes: number;
  lastAccessMs: number;
}

export interface OfflineCacheStats {
  readonly available: boolean;
  readonly entryCount: number;
  readonly totalBytes: number;
  readonly budgetBytes: number;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly quotaErrors: number;
  readonly lastPrewarmCount: number;
}

export interface CacheFetchResult {
  readonly status: 'hit' | 'miss' | 'bypass' | 'disallowed' | 'error';
  readonly response: Response | null;
  readonly bytes: number;
}

export interface PrewarmResult {
  readonly attempted: number;
  readonly cached: number;
  readonly hits: number;
  readonly skipped: number;
}

export interface OfflineCacheManagerOptions {
  /** Cache bucket name (default `'arcward-assets-v1'`). */
  readonly cacheName?: string;
  /** Strict byte cap (default `32 MiB`). */
  readonly budgetBytes?: number;
  /** Current page origin for same-origin enforcement. */
  readonly origin?: string;
  /** Injectable `CacheStorage` (defaults to `globalThis.caches`). */
  readonly caches?: CacheStorage | null;
  /** Injectable `fetch` implementation (defaults to `globalThis.fetch`). */
  readonly fetchFn?: typeof fetch | null;
  /** Optional `localStorage` for persisting LRU byte metadata across reloads. */
  readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  /** Wall-clock millisecond provider (default `Date.now`). */
  readonly nowMs?: () => number;
}

export interface OfflineCacheManager {
  /** Resolves the canonical URL if cacheable under the strict allowlist, else `null`. */
  resolveAllowedUrl(rawUrl: string): string | null;
  /** Returns cached Response on hit or fetches & caches under the 32 MiB LRU budget on miss. */
  getOrFetch(rawUrl: string): Promise<CacheFetchResult>;
  /** Pre-warms a list of same-origin static asset URLs without failing the page on errors. */
  prewarm(urls: readonly string[]): Promise<PrewarmResult>;
  /** Removes all cached entries and resets LRU metadata. */
  clear(): Promise<{ clearedEntries: number; clearedBytes: number }>;
  /** Synchronizes metadata with live Cache Storage keys if available. */
  sync(): Promise<OfflineCacheStats>;
  /** Returns a snapshot of current cache stats and budget utilization. */
  getStats(): OfflineCacheStats;
}

function safeObsCount(name: string, n = 1): void {
  try {
    obs.count(name, n);
  } catch {
    // Isolate telemetry errors.
  }
}

function safeObsEvent(name: string, fields: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, fields);
  } catch {
    // Isolate telemetry errors.
  }
}

function own(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true;
  }
  return false;
}

function parseHttpOrigin(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin;
    }
  } catch {
    // Fall through to null.
  }
  return null;
}

function normalizeOrigin(origin: string | undefined): string {
  const fromOpt = parseHttpOrigin(origin);
  if (fromOpt) return fromOpt;
  try {
    const loc = globalThis.location;
    const fromLoc = parseHttpOrigin(loc?.origin);
    if (fromLoc) return fromLoc;
  } catch {
    // Ignore restricted location access.
  }
  return 'https://arcward.app';
}

function hasAllowedExtension(pathname: string): boolean {
  const slash = pathname.lastIndexOf('/');
  const dot = pathname.lastIndexOf('.');
  if (dot <= slash || dot < 0) return false;
  const ext = pathname.slice(dot).toLowerCase();
  return ALLOWED_EXTENSIONS.has(ext);
}

/**
 * Validates that `rawUrl` is a safe, same-origin, read-only static asset eligible for
 * `arcward-assets-v1`. Explicitly blocks `/admin/`, `/_/w/`, `/api/`, `/mcp`, and `/obs`,
 * cross-origin URLs, non-http(s) schemes, and non-asset paths.
 */
export function resolveCacheableAssetUrl(rawUrl: string, origin: string): string | null {
  if (typeof rawUrl !== 'string' || typeof origin !== 'string') return null;
  if (hasControlChar(rawUrl) || hasControlChar(origin)) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1024) return null;

  let base: URL;
  let parsed: URL;
  try {
    base = new URL(origin);
    if (base.protocol !== 'https:' && base.protocol !== 'http:') return null;
    parsed = new URL(trimmed, base);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.origin !== base.origin) return null;
  if (parsed.username || parsed.password) return null;

  const pathname = parsed.pathname;
  const lowerPath = pathname.toLowerCase();
  // Reject percent-encoded traversal, backslashes, or null bytes that a reverse proxy may decode.
  if (
    lowerPath.includes('%2e') ||
    lowerPath.includes('%2f') ||
    lowerPath.includes('%5c') ||
    lowerPath.includes('%00')
  ) {
    return null;
  }
  for (const denied of DENIED_PATH_PREFIXES) {
    if (lowerPath === denied || lowerPath.startsWith(denied)) {
      return null;
    }
  }
  // Never cache dynamic query strings on non-static routes or URLs containing credential-like params.
  if (parsed.search.length > 0) return null;

  const inAllowedDir = ALLOWED_STATIC_PREFIXES.some((prefix) => lowerPath.startsWith(prefix));
  if (!inAllowedDir) return null;
  if (!hasAllowedExtension(lowerPath)) return null;

  parsed.hash = '';
  return parsed.href;
}

/** Convenience boolean predicate for `resolveCacheableAssetUrl`. */
export function isCacheableAssetUrl(rawUrl: string, origin: string): boolean {
  return resolveCacheableAssetUrl(rawUrl, origin) !== null;
}

/**
 * Discovers same-origin static module/asset URLs already referenced by the document DOM
 * (`modulepreload`, `preload`, `stylesheet`, `script[src]`), strictly filtered through
 * `resolveCacheableAssetUrl` and capped at `limit`.
 */
export function discoverPrewarmUrls(
  doc: Pick<Document, 'querySelectorAll'> | null | undefined,
  origin: string,
  extraUrls: readonly string[] = [],
  limit = OFFLINE_CACHE_MAX_PREWARM,
): string[] {
  const max =
    typeof limit === 'number' && Number.isFinite(limit)
      ? Math.max(0, Math.min(MAX_PREWARM_BATCH, Math.floor(limit)))
      : OFFLINE_CACHE_MAX_PREWARM;
  if (max === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];

  const pushIfAllowed = (candidate: string | null | undefined): void => {
    if (!candidate || out.length >= max) return;
    const resolved = resolveCacheableAssetUrl(candidate, origin);
    if (!resolved || seen.has(resolved)) return;
    seen.add(resolved);
    out.push(resolved);
  };

  if (Array.isArray(extraUrls)) {
    for (const u of extraUrls) {
      pushIfAllowed(u);
    }
  }

  if (doc && typeof doc.querySelectorAll === 'function') {
    try {
      const links = doc.querySelectorAll(
        'link[rel="modulepreload"][href], link[rel="preload"][href], link[rel="stylesheet"][href]',
      );
      for (const el of Array.from(links)) {
        pushIfAllowed(el.getAttribute?.('href'));
      }
      const scripts = doc.querySelectorAll('script[src]');
      for (const el of Array.from(scripts)) {
        pushIfAllowed(el.getAttribute?.('src'));
      }
    } catch {
      // Ignore synthetic/partial DOM querySelectorAll errors.
    }
  }

  return out;
}

function readStoredMeta(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  origin: string,
): Map<string, CacheEntryMeta> {
  const map = new Map<string, CacheEntryMeta>();
  if (!storage) return map;
  try {
    const raw = storage.getItem(OFFLINE_CACHE_META_KEY);
    if (!raw || raw.length > MAX_OFFLINE_CACHE_META_BYTES) return map;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return map;
    for (const item of parsed) {
      if (map.size >= MAX_OFFLINE_CACHE_META_ENTRIES) break;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const rawUrl = own(rec, 'url');
      if (typeof rawUrl !== 'string') continue;
      const canonical = resolveCacheableAssetUrl(rawUrl, origin);
      if (!canonical) continue;
      const rawBytes = own(rec, 'bytes');
      const bytes =
        typeof rawBytes === 'number' && Number.isFinite(rawBytes) && rawBytes >= 0
          ? Math.floor(rawBytes)
          : 0;
      const rawAccess = own(rec, 'lastAccessMs');
      const lastAccessMs =
        typeof rawAccess === 'number' && Number.isFinite(rawAccess) && rawAccess >= 0
          ? Math.floor(rawAccess)
          : 0;
      map.set(canonical, { url: canonical, bytes, lastAccessMs });
    }
  } catch {
    // Ignore corrupted or blocked localStorage.
  }
  return map;
}

function writeStoredMeta(
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined,
  entries: Map<string, CacheEntryMeta>,
): void {
  if (!storage) return;
  try {
    if (entries.size === 0) {
      storage.removeItem(OFFLINE_CACHE_META_KEY);
      return;
    }
    const payload = Array.from(entries.values()).map((e) => ({
      url: e.url,
      bytes: e.bytes,
      lastAccessMs: e.lastAccessMs,
    }));
    storage.setItem(OFFLINE_CACHE_META_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota or private-mode storage write failures.
  }
}

async function measureResponseBytes(res: Response): Promise<number> {
  const header = res.headers?.get?.('content-length')?.trim();
  if (header && /^\d+$/.test(header)) {
    const parsed = Number(header);
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  try {
    const buf = await res.clone().arrayBuffer();
    return buf.byteLength;
  } catch {
    return 0;
  }
}

function hasNoStoreDirective(res: Response): boolean {
  const cc = res.headers?.get?.('cache-control');
  if (!cc) return false;
  return cc
    .toLowerCase()
    .split(',')
    .some((part) => part.trim() === 'no-store');
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    (typeof (err as { message?: unknown }).message === 'string' &&
      /quota/i.test((err as { message: string }).message))
  );
}

/**
 * Creates a bounded LRU Cache Storage manager (`arcward-assets-v1`, default `32 MiB`)
 * with strict same-origin allowlisting, `QuotaExceededError` & incognito fallback, and
 * `@arcward/obs` hit/miss/evict telemetry.
 */
export function createOfflineCacheManager(
  opts: OfflineCacheManagerOptions = {},
): OfflineCacheManager {
  const safeOpts: OfflineCacheManagerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const rawName = typeof safeOpts.cacheName === 'string' ? safeOpts.cacheName.trim() : '';
  const cacheName =
    rawName.length > 0 && rawName.length <= 128 && !hasControlChar(rawName)
      ? rawName
      : OFFLINE_CACHE_NAME;
  const budgetBytes =
    typeof safeOpts.budgetBytes === 'number' &&
    Number.isFinite(safeOpts.budgetBytes) &&
    safeOpts.budgetBytes > 0
      ? Math.floor(safeOpts.budgetBytes)
      : OFFLINE_CACHE_BUDGET_BYTES;
  const origin = normalizeOrigin(safeOpts.origin);
  const rawCaches =
    safeOpts.caches !== undefined
      ? safeOpts.caches
      : typeof globalThis.caches !== 'undefined'
        ? globalThis.caches
        : null;
  const cachesApi =
    rawCaches && typeof rawCaches === 'object' && typeof rawCaches.open === 'function'
      ? rawCaches
      : null;
  const fetchFn =
    safeOpts.fetchFn !== undefined
      ? typeof safeOpts.fetchFn === 'function'
        ? safeOpts.fetchFn
        : null
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null;
  const storage =
    safeOpts.storage !== undefined
      ? safeOpts.storage
      : (() => {
          try {
            return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
          } catch {
            return null;
          }
        })();
  const rawNowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
  const nowMs = (): number => {
    try {
      const t = rawNowMs();
      if (typeof t === 'number' && Number.isFinite(t) && t >= 0) return Math.floor(t);
    } catch {
      // Fall back to wall clock if custom clock throws.
    }
    return Date.now();
  };

  const entries = readStoredMeta(storage, origin);
  let available = cachesApi !== null;
  let openPromise: Promise<Cache | null> | null = null;
  let generation = 0;
  let hits = 0;
  let misses = 0;
  let evictions = 0;
  let quotaErrors = 0;
  let lastPrewarmCount = 0;

  const totalBytesOf = (): number => {
    let sum = 0;
    for (const e of entries.values()) sum += e.bytes;
    return sum;
  };

  const openCache = async (): Promise<Cache | null> => {
    if (!cachesApi) {
      available = false;
      return null;
    }
    if (!openPromise) {
      openPromise = Promise.resolve()
        .then(() => cachesApi.open(cacheName))
        .then((cache) => {
          available = true;
          return cache;
        })
        .catch(() => {
          available = false;
          openPromise = null;
          safeObsCount('offline_cache.unavailable');
          return null;
        });
    }
    return openPromise;
  };

  const evictOldest = async (
    cache: Cache,
    targetBytes: number,
    maxEntries = MAX_OFFLINE_CACHE_META_ENTRIES,
  ): Promise<number> => {
    let evicted = 0;
    const ordered = Array.from(entries.values()).sort((a, b) => a.lastAccessMs - b.lastAccessMs);
    let current = totalBytesOf();
    for (const victim of ordered) {
      if (current <= targetBytes && entries.size <= maxEntries) break;
      try {
        await cache.delete(victim.url);
      } catch {
        // Continue pruning local ledger even if delete throws.
      }
      entries.delete(victim.url);
      current -= victim.bytes;
      evicted++;
      evictions++;
      safeObsCount('offline_cache.evict');
    }
    if (evicted > 0) {
      writeStoredMeta(storage, entries);
    }
    return evicted;
  };

  const getStats = (): OfflineCacheStats => ({
    available,
    entryCount: entries.size,
    totalBytes: totalBytesOf(),
    budgetBytes,
    hits,
    misses,
    evictions,
    quotaErrors,
    lastPrewarmCount,
  });

  const sync = async (): Promise<OfflineCacheStats> => {
    const gen = generation;
    const cache = await openCache();
    if (!cache || gen !== generation) return getStats();
    try {
      const keys = await cache.keys();
      if (gen !== generation) return getStats();
      const liveUrls = new Set<string>();
      for (const req of keys) {
        if (gen !== generation) return getStats();
        const canonical = resolveCacheableAssetUrl(req.url, origin);
        if (!canonical) {
          // Prune any unexpected entry that violates the allowlist.
          try {
            await cache.delete(req);
          } catch {
            // Ignore cleanup failure.
          }
          continue;
        }
        liveUrls.add(canonical);
        if (!entries.has(canonical)) {
          let bytes = 0;
          try {
            const matched = await cache.match(req);
            if (matched) bytes = await measureResponseBytes(matched);
          } catch {
            bytes = 0;
          }
          if (gen !== generation) return getStats();
          entries.set(canonical, { url: canonical, bytes, lastAccessMs: nowMs() });
        }
      }
      for (const knownUrl of Array.from(entries.keys())) {
        if (!liveUrls.has(knownUrl)) {
          entries.delete(knownUrl);
        }
      }
      if (totalBytesOf() > budgetBytes || entries.size > MAX_OFFLINE_CACHE_META_ENTRIES) {
        await evictOldest(cache, budgetBytes, MAX_OFFLINE_CACHE_META_ENTRIES);
      } else {
        writeStoredMeta(storage, entries);
      }
    } catch {
      available = false;
    }
    return getStats();
  };

  const getOrFetch = async (rawUrl: string): Promise<CacheFetchResult> => {
    const gen = generation;
    const canonical = resolveCacheableAssetUrl(rawUrl, origin);
    if (!canonical) {
      safeObsCount('offline_cache.disallowed');
      return { status: 'disallowed', response: null, bytes: 0 };
    }

    const cache = await openCache();
    if (cache && gen === generation) {
      try {
        const cached = await cache.match(canonical);
        if (cached && gen === generation) {
          const existing = entries.get(canonical);
          const bytes = existing ? existing.bytes : await measureResponseBytes(cached);
          if (gen === generation) {
            entries.set(canonical, { url: canonical, bytes, lastAccessMs: nowMs() });
            writeStoredMeta(storage, entries);
            hits++;
            safeObsCount('offline_cache.hit');
          }
          return { status: 'hit', response: cached.clone(), bytes };
        }
      } catch {
        // Fall through to network fetch.
      }
    }

    misses++;
    safeObsCount('offline_cache.miss');
    if (!fetchFn) {
      return { status: 'error', response: null, bytes: 0 };
    }

    let netRes: Response;
    try {
      netRes = await fetchFn(canonical, { method: 'GET', credentials: 'same-origin' });
    } catch {
      return { status: 'error', response: null, bytes: 0 };
    }

    if (!netRes?.ok || netRes.status !== 200 || netRes.type === 'opaque') {
      return { status: 'bypass', response: netRes ?? null, bytes: 0 };
    }
    const contentType = (netRes.headers?.get?.('content-type') ?? '').trim().toLowerCase();
    if (contentType.startsWith('text/html')) {
      return { status: 'bypass', response: netRes, bytes: 0 };
    }

    // Never cache a response redirected to a cross-origin or disallowed path.
    if (typeof netRes.url === 'string' && netRes.url.length > 0) {
      if (!resolveCacheableAssetUrl(netRes.url, origin)) {
        return { status: 'bypass', response: netRes, bytes: 0 };
      }
    }

    const bytes = await measureResponseBytes(netRes);
    if (!cache || gen !== generation || hasNoStoreDirective(netRes)) {
      return { status: 'bypass', response: netRes, bytes };
    }

    if (bytes > budgetBytes) {
      safeObsCount('offline_cache.skip_oversize');
      return { status: 'bypass', response: netRes, bytes };
    }

    const existingBytes = entries.get(canonical)?.bytes ?? 0;
    const projected = totalBytesOf() - existingBytes + bytes;
    const projectedCount = entries.size + (entries.has(canonical) ? 0 : 1);
    if (projected > budgetBytes || projectedCount > MAX_OFFLINE_CACHE_META_ENTRIES) {
      // Remove current entry before eviction if replacing an existing URL.
      if (entries.has(canonical)) {
        entries.delete(canonical);
      }
      await evictOldest(
        cache,
        Math.max(0, budgetBytes - bytes),
        Math.max(0, MAX_OFFLINE_CACHE_META_ENTRIES - 1),
      );
      if (gen !== generation) {
        return { status: 'bypass', response: netRes, bytes };
      }
    }

    const attemptPut = async (): Promise<boolean> => {
      if (gen !== generation) return false;
      try {
        await cache.put(canonical, netRes.clone());
        if (gen !== generation) return false;
        entries.set(canonical, { url: canonical, bytes, lastAccessMs: nowMs() });
        writeStoredMeta(storage, entries);
        return true;
      } catch (err) {
        if (gen !== generation) return false;
        if (isQuotaError(err)) {
          quotaErrors++;
          safeObsCount('offline_cache.quota_error');
          // Shed half the current cache and retry once.
          const halfBudget = Math.floor(Math.max(0, totalBytesOf() - bytes) * 0.5);
          await evictOldest(cache, halfBudget);
          if (gen !== generation) return false;
          try {
            await cache.put(canonical, netRes.clone());
            if (gen !== generation) return false;
            entries.set(canonical, { url: canonical, bytes, lastAccessMs: nowMs() });
            writeStoredMeta(storage, entries);
            return true;
          } catch {
            return false;
          }
        }
        return false;
      }
    };

    const stored = await attemptPut();
    return { status: stored ? 'miss' : 'bypass', response: netRes, bytes };
  };

  const prewarm = async (urls: readonly string[]): Promise<PrewarmResult> => {
    if (!Array.isArray(urls)) {
      return { attempted: 0, cached: 0, hits: 0, skipped: 0 };
    }
    const dedup = new Set<string>();
    const allowed: string[] = [];
    let skipped = 0;
    for (const raw of urls) {
      const canonical = resolveCacheableAssetUrl(raw, origin);
      if (!canonical) {
        skipped++;
        continue;
      }
      if (dedup.has(canonical)) continue;
      if (allowed.length >= MAX_PREWARM_BATCH) {
        skipped++;
        continue;
      }
      dedup.add(canonical);
      allowed.push(canonical);
    }

    let cached = 0;
    let hitCount = 0;
    for (const url of allowed) {
      const res = await getOrFetch(url);
      // Release unconsumed Response stream handles so pre-warm never leaks connections/buffers.
      try {
        void res.response?.body?.cancel?.().catch(() => {});
      } catch {
        // Ignore already-locked or non-cancellable bodies.
      }
      if (res.status === 'hit') hitCount++;
      else if (res.status === 'miss') cached++;
      else skipped++;
    }

    lastPrewarmCount = cached + hitCount;
    safeObsEvent('offline_cache.prewarm', {
      attempted: allowed.length,
      cached,
      hits: hitCount,
      skipped,
      totalBytes: totalBytesOf(),
    });
    return { attempted: allowed.length, cached, hits: hitCount, skipped };
  };

  const clear = async (): Promise<{ clearedEntries: number; clearedBytes: number }> => {
    generation++;
    const clearedEntries = entries.size;
    const clearedBytes = totalBytesOf();
    entries.clear();
    writeStoredMeta(storage, entries);
    if (cachesApi) {
      try {
        await cachesApi.delete(cacheName);
        if (cacheName === OFFLINE_CACHE_NAME) {
          await cachesApi.delete(SW_MANIFEST_CACHE_NAME).catch(() => {});
          for (const legacy of SW_LEGACY_CACHE_NAMES) {
            await cachesApi.delete(legacy).catch(() => {});
          }
        }
        openPromise = null;
      } catch {
        // Ignore deletion failure in restricted environments.
      }
    }
    safeObsEvent('offline_cache.cleared', { clearedEntries, clearedBytes });
    return { clearedEntries, clearedBytes };
  };

  return {
    resolveAllowedUrl: (rawUrl) => resolveCacheableAssetUrl(rawUrl, origin),
    getOrFetch,
    prewarm,
    clear,
    sync,
    getStats,
  };
}
