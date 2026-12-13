// Bounded Cache Storage manager wired to the real Service Worker Tier 1 cache
// (`arcward-immutable-v1`) for `?flags=offline-cache`:
// Strict same-origin static-asset allowlist (GLB models, KTX2/PNG surfaces, hashed JS/CSS/WASM
// chunks, surface/model manifests — never caching `/admin/`, `/_/w/`, `/api/`, `/mcp`, or `/obs`),
// 32 MiB LRU byte-budget eviction, graceful fallback when Cache Storage or quota fails, and
// `@arcward/obs` telemetry.
import { obs } from '@arcward/obs';
import {
  SW_IMMUTABLE_CACHE_NAME,
  SW_IMMUTABLE_MAX_BYTES,
  SW_LEGACY_CACHE_NAMES,
  SW_MANIFEST_CACHE_NAME,
} from '../sw.ts';
import {
  type CacheEntryMeta,
  discoverPrewarmUrls,
  hasControlChar,
  hasNoStoreDirective,
  isCacheableAssetUrl,
  isQuotaError,
  MAX_OFFLINE_CACHE_META_BYTES,
  MAX_OFFLINE_CACHE_META_ENTRIES,
  MAX_PREWARM_BATCH,
  measureResponseBytes,
  normalizeOrigin,
  OFFLINE_CACHE_MAX_PREWARM,
  OFFLINE_CACHE_META_KEY,
  readStoredMeta,
  resolveCacheableAssetUrl,
  writeStoredMeta,
} from './allowlist.ts';

export {
  type CacheEntryMeta,
  discoverPrewarmUrls,
  isCacheableAssetUrl,
  MAX_OFFLINE_CACHE_META_BYTES,
  MAX_OFFLINE_CACHE_META_ENTRIES,
  MAX_PREWARM_BATCH,
  OFFLINE_CACHE_MAX_PREWARM,
  OFFLINE_CACHE_META_KEY,
  resolveCacheableAssetUrl,
};

/** Cache Storage bucket name shared with the COOP/COEP-safe Service Worker Tier 1 cache. */
export const OFFLINE_CACHE_NAME = SW_IMMUTABLE_CACHE_NAME;

/** Strict byte budget for `arcward-immutable-v1` managed pre-warm entries (32 MiB). */
export const OFFLINE_CACHE_BUDGET_BYTES = 32 * 1024 * 1024;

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

/**
 * Creates a bounded LRU Cache Storage manager (`arcward-immutable-v1`, default `32 MiB`)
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
  const requestedBudget =
    typeof safeOpts.budgetBytes === 'number' &&
    Number.isFinite(safeOpts.budgetBytes) &&
    safeOpts.budgetBytes > 0
      ? Math.floor(safeOpts.budgetBytes)
      : OFFLINE_CACHE_BUDGET_BYTES;
  // Reconcile the 32 MiB pre-warm slice strictly within SW's 160 MiB immutable ceiling.
  const budgetBytes = Math.min(SW_IMMUTABLE_MAX_BYTES, requestedBudget);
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

  const managedTotals = (): { bytes: number; count: number } => {
    let bytes = 0;
    let count = 0;
    for (const e of entries.values()) {
      if (e.managed !== false) {
        bytes += e.bytes;
        count++;
      }
    }
    return { bytes, count };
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
    const ordered = Array.from(entries.values())
      .filter((e) => e.managed !== false)
      .sort((a, b) => a.lastAccessMs - b.lastAccessMs);
    let current = 0;
    for (const e of ordered) current += e.bytes;
    let remaining = ordered.length;
    for (const victim of ordered) {
      if (current <= targetBytes && remaining <= maxEntries) break;
      try {
        await cache.delete(victim.url);
      } catch {
        // Continue pruning local ledger even if delete throws.
      }
      entries.delete(victim.url);
      current -= victim.bytes;
      remaining--;
      evicted++;
      evictions++;
      safeObsCount('offline_cache.evict');
    }
    if (evicted > 0) writeStoredMeta(storage, entries);
    return evicted;
  };

  const getStats = (): OfflineCacheStats => ({
    available,
    entryCount: entries.size,
    totalBytes: managedTotals().bytes,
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
          entries.set(canonical, { url: canonical, bytes, lastAccessMs: nowMs(), managed: false });
        }
      }
      for (const knownUrl of Array.from(entries.keys())) {
        if (!liveUrls.has(knownUrl)) entries.delete(knownUrl);
      }
      const { bytes, count } = managedTotals();
      if (bytes > budgetBytes || count > MAX_OFFLINE_CACHE_META_ENTRIES) {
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
            const isManaged = existing ? existing.managed !== false : false;
            entries.set(canonical, {
              url: canonical,
              bytes,
              lastAccessMs: nowMs(),
              managed: isManaged,
            });
            if (isManaged) writeStoredMeta(storage, entries);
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

    const prev = entries.get(canonical);
    const prevManaged = Boolean(prev && prev.managed !== false);
    const managedNow = managedTotals();
    const projected = managedNow.bytes - (prevManaged ? (prev?.bytes ?? 0) : 0) + bytes;
    const projectedCount = managedNow.count + (prevManaged ? 0 : 1);
    if (projected > budgetBytes || projectedCount > MAX_OFFLINE_CACHE_META_ENTRIES) {
      // Remove current entry before eviction if replacing an existing managed URL.
      if (prevManaged) entries.delete(canonical);
      await evictOldest(
        cache,
        Math.max(0, budgetBytes - bytes),
        Math.max(0, MAX_OFFLINE_CACHE_META_ENTRIES - 1),
      );
      if (gen !== generation) return { status: 'bypass', response: netRes, bytes };
    }

    const commitPut = async (): Promise<boolean> => {
      await cache.put(canonical, netRes.clone());
      if (gen !== generation) return false;
      entries.set(canonical, { url: canonical, bytes, lastAccessMs: nowMs(), managed: true });
      writeStoredMeta(storage, entries);
      return true;
    };
    const attemptPut = async (): Promise<boolean> => {
      if (gen !== generation) return false;
      try {
        return await commitPut();
      } catch (err) {
        if (gen !== generation || !isQuotaError(err)) return false;
        quotaErrors++;
        safeObsCount('offline_cache.quota_error');
        // Shed half the managed prewarm cache and retry once.
        const halfBudget = Math.floor(Math.max(0, managedTotals().bytes - bytes) * 0.5);
        await evictOldest(cache, halfBudget);
        if (gen !== generation) return false;
        try {
          return await commitPut();
        } catch {
          return false;
        }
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
      totalBytes: managedTotals().bytes,
    });
    return { attempted: allowed.length, cached, hits: hitCount, skipped };
  };

  const clear = async (): Promise<{ clearedEntries: number; clearedBytes: number }> => {
    generation++;
    const clearedEntries = entries.size;
    let clearedBytes = 0;
    for (const e of entries.values()) clearedBytes += e.bytes;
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
