// Allowlist, URL sanitization, pre-warm URL discovery, stored ledger serialization, and
// response/quota helpers shared by the offline asset cache manager (`cache.ts`).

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
  /** True for prewarm/`offline-cache` managed entries; false for external SW Tier-1 entries. */
  readonly managed?: boolean;
}

function own(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

export function hasControlChar(value: string): boolean {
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

export function normalizeOrigin(origin: string | undefined): string {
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
 * `arcward-immutable-v1`. Explicitly blocks `/admin/`, `/_/w/`, `/api/`, `/mcp`, and `/obs`,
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

export function readStoredMeta(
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

export function writeStoredMeta(
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined,
  entries: Map<string, CacheEntryMeta>,
): void {
  if (!storage) return;
  try {
    const payload: Array<{ url: string; bytes: number; lastAccessMs: number }> = [];
    for (const e of entries.values()) {
      if (e.managed !== false) {
        payload.push({ url: e.url, bytes: e.bytes, lastAccessMs: e.lastAccessMs });
      }
    }
    if (payload.length === 0) {
      storage.removeItem(OFFLINE_CACHE_META_KEY);
      return;
    }
    storage.setItem(OFFLINE_CACHE_META_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota or private-mode storage write failures.
  }
}

export async function measureResponseBytes(res: Response): Promise<number> {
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

export function hasNoStoreDirective(res: Response): boolean {
  const cc = res.headers?.get?.('cache-control');
  if (!cc) return false;
  return cc
    .toLowerCase()
    .split(',')
    .some((part) => part.trim() === 'no-store');
}

export function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    (typeof (err as { message?: unknown }).message === 'string' &&
      /quota/i.test((err as { message: string }).message))
  );
}
