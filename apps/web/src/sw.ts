// COOP/COEP-safe Service Worker (`apps/web/src/sw.ts`, built to `/sw.js`).
//
// Zero runtime workspace imports so `vite.config.ts` emits a tiny, self-contained `/sw.js`
// bundle with `import.meta.env.ARCWARD_BUILD` baked in, while `sw.test.ts` & `offline-cache`
// import the pure policy/handler functions directly in Node and Chromium tests.
//
// Caching tiers:
// - Bypass (NEVER intercepted): non-GET, cross-origin, WebSocket upgrades, Range requests,
//   /_/, /api/, /admin/, /mcp, /health, /obs, /day/, /w/, /bench/, /sw.js, sourcemaps,
//   query-stringed static assets, and non-navigation document fetches.
// - Tier 1 (Cache-First bounded LRU `arcward-immutable-v1`): content-hashed Vite assets
//   (`/assets/*-<hash>.{js,css,wasm,png,webp,svg,woff2}`), content-hashed 3D models
//   (`/assets/models/*.<8hex>.glb`), and terrain surface textures
//   (`/assets/surfaces/{1k,2k}/*.{ktx2,png}`). Preserved across deploys!
// - Tier 2 (Network-First + Offline Fallback `arcward-manifests-v1`): `/assets/models/manifest.json`,
//   `/assets/surfaces/manifest.json`, `/assets/models/fauna/manifest.json`, and
//   `/assets/flora/fronds/manifest.json` revalidate via `{ cache: 'no-cache' }` first (#5759).
// - Tier 3 (Network-First + Offline Shell Fallback `arcward-build-<buildId>`): top-level
//   GET HTML navigations to `/` and solo `/r/*` routes use network first when online
//   (preserving fresh deploys, `/r/*` OG tags, COOP/COEP headers, and Vary / Sec-GPC)
//   and cache one bounded COOP/COEP-verified app-shell copy for offline navigation reload.
// - `activate` purges old build-keyed caches (`arcward-build-*`) and legacy dead buckets
//   (`arcward-assets-v1`) while preserving `arcward-immutable-v1` & `arcward-manifests-v1`.

/** Tier 1 persistent content-hashed immutable asset cache (survives code deploys). */
export const SW_IMMUTABLE_CACHE_NAME = 'arcward-immutable-v1';

/** Tier 2 Network-First manifest cache with offline fallback (`models`, `surfaces`, `fauna`, `fronds`). */
export const SW_MANIFEST_CACHE_NAME = 'arcward-manifests-v1';

/** Prefix for build-keyed caches purged on deploy activation (also stores bounded offline shell). */
export const SW_BUILD_CACHE_PREFIX = 'arcward-build-';

/** Legacy cache buckets superseded by the real Service Worker and purged on activate. */
export const SW_LEGACY_CACHE_NAMES = ['arcward-assets-v1'] as const;

/** Maximum entries retained in `arcward-immutable-v1` before LRU eviction. */
export const SW_IMMUTABLE_MAX_ENTRIES = 256;

/** Maximum byte budget for `arcward-immutable-v1` (160 MiB: GLBs + KTX2 surfaces + active chunks). */
export const SW_IMMUTABLE_MAX_BYTES = 160 * 1024 * 1024;

/** Maximum entries retained in `arcward-manifests-v1`. */
export const SW_MANIFEST_MAX_ENTRIES = 16;

/** Maximum size for the single cached offline HTML app-shell copy (256 KiB). */
export const SW_SHELL_MAX_BYTES = 256 * 1024;

export type SwRequestTier = 'bypass' | 'immutable' | 'manifest' | 'navigation';

export interface SwExtendableEvent {
  waitUntil(promise: Promise<unknown>): void;
}

export interface SwFetchEvent extends SwExtendableEvent {
  readonly request: Request;
  respondWith(response: Response | Promise<Response>): void;
}

export interface SwMessageEvent extends SwExtendableEvent {
  readonly data: unknown;
  readonly ports?: ReadonlyArray<{ postMessage(msg: unknown): void }>;
}

export interface SwGlobalScope {
  readonly location: { readonly origin: string };
  readonly caches: CacheStorage;
  readonly crossOriginIsolated?: boolean;
  readonly clients?: {
    claim?: () => Promise<void>;
    matchAll?: (options?: {
      type?: 'window';
      includeUncontrolled?: boolean;
    }) => Promise<ReadonlyArray<SwWindowClient>>;
    openWindow?: (url: string) => Promise<unknown>;
  };
  readonly registration?: {
    showNotification(title: string, options?: SwNotificationOptions): Promise<void>;
  };
  readonly navigator?: {
    setAppBadge?: (count?: number) => Promise<void>;
  };
  skipWaiting?: () => Promise<void>;
  fetch: typeof fetch;
  addEventListener(type: 'install', listener: (event: SwExtendableEvent) => void): void;
  addEventListener(type: 'activate', listener: (event: SwExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: SwFetchEvent) => void): void;
  addEventListener(type: 'message', listener: (event: SwMessageEvent) => void): void;
  addEventListener(type: 'push', listener: (event: SwPushEvent) => void): void;
  addEventListener(
    type: 'notificationclick',
    listener: (event: SwNotificationClickEvent) => void,
  ): void;
}

export interface SwWindowClient {
  readonly url: string;
  focus?: () => Promise<unknown>;
  navigate?: (url: string) => Promise<unknown>;
}

export interface SwNotificationOptions {
  readonly body: string;
  readonly tag: string;
  readonly icon: string;
  readonly badge: string;
  readonly data: { readonly path: string };
}

export interface SwPushEvent extends SwExtendableEvent {
  readonly data?: { text(): string } | null;
}

export interface SwNotificationClickEvent extends SwExtendableEvent {
  readonly notification: { close(): void; readonly data?: unknown };
}

export interface SwHandlerOptions {
  readonly origin: string;
  readonly caches: CacheStorage;
  readonly fetchFn: typeof fetch;
  readonly isolated?: boolean;
  readonly maxImmutableEntries?: number;
  readonly maxImmutableBytes?: number;
  readonly maxShellBytes?: number;
  readonly buildId?: string;
}

export type SwFetchHandler = (event: SwFetchEvent) => boolean;

const MODELS_PREFIX = '/assets/models/';
const SURFACES_PREFIX = '/assets/surfaces/';
const HASHED_VITE_ASSET_RE =
  /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.(?:m?js|css|wasm|png|webp|svg|woff2)$/;
const HASHED_JS_ASSET_RE = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.m?js$/i;
const HASHED_GLB_RE = /^\/assets\/models\/.+\.[0-9a-f]{8}\.glb$/;
const SURFACE_TEXTURE_RE = /^\/assets\/surfaces\/(?:1k|2k)\/.+\.(?:ktx2|png)$/;
const MANIFEST_PATHS = new Set([
  '/assets/models/manifest.json',
  '/assets/surfaces/manifest.json',
  '/assets/models/fauna/manifest.json',
  '/assets/flora/fronds/manifest.json',
]);
const RING_API_SUBPATH_RE = /^\/r\/[^/]+\/(?:fires|repairs)(?:\/|$)/i;

const BYPASS_EXACT_OR_PREFIXES = ['/_', '/api', '/admin', '/mcp', '/health', '/obs'] as const;

function sanitizeBuildId(raw: unknown): string {
  if (typeof raw !== 'string') return 'dev';
  let out = '';
  for (let i = 0; i < raw.length && out.length < 64; i++) {
    const ch = raw[i] as string;
    if (/^[A-Za-z0-9._-]$/.test(ch)) out += ch;
  }
  return out.length > 0 ? out : 'dev';
}

/** Build ID baked at `vite build` time via `import.meta.env.ARCWARD_BUILD`. */
export const SW_BUILD_ID: string = sanitizeBuildId(
  (import.meta as { env?: { ARCWARD_BUILD?: string } }).env?.ARCWARD_BUILD,
);

/** Deterministic build-keyed cache bucket name for a given build SHA. */
export function buildCacheNameFor(buildId: string): string {
  return `${SW_BUILD_CACHE_PREFIX}${sanitizeBuildId(buildId)}`;
}

function safeDecodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function hasControlOrTraversal(pathname: string): boolean {
  let current = pathname;
  for (let pass = 0; pass <= 3; pass++) {
    if (current.includes('\\') || current.includes('\0')) return true;
    for (let i = 0; i < current.length; i++) {
      const code = current.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true;
    }
    for (const seg of current.split('/')) {
      if (seg === '.' || seg === '..') return true;
    }
    const next = current.split('/').map(safeDecodeSegment).join('/');
    if (next === current) break;
    current = next;
  }
  return false;
}

function matchesBypassPath(lowerPath: string): boolean {
  if (lowerPath === '/sw.js') return true;
  if (
    lowerPath.startsWith('/__sourcemaps__/') ||
    lowerPath === '/__build-meta.json' ||
    lowerPath.endsWith('.map')
  ) {
    return true;
  }
  for (const prefix of BYPASS_EXACT_OR_PREFIXES) {
    if (lowerPath === prefix || lowerPath.startsWith(`${prefix}/`)) return true;
  }
  return false;
}

/**
 * True when `pathname` is a solo game shell navigation route eligible for network-first
 * online fetches with bounded offline shell fallback (`/` or solo `/r/...`, excluding
 * `/r/:ring/fires*` & `/r/:ring/repairs*` API paths and all bypassed endpoints).
 */
export function isShellNavigationPathname(pathname: string): boolean {
  if (typeof pathname !== 'string' || pathname.length === 0 || pathname.length > 1024) {
    return false;
  }
  if (!pathname.startsWith('/') || hasControlOrTraversal(pathname)) return false;
  if (matchesBypassPath(pathname.toLowerCase())) return false;
  if (pathname === '/' || pathname === '/r') return true;
  return pathname.startsWith('/r/') && !RING_API_SUBPATH_RE.test(pathname);
}

/**
 * Classifies a same-origin URL pathname (without query string) into `'immutable'`, `'manifest'`,
 * or `'bypass'`.
 */
export function classifySwPathname(pathname: string): SwRequestTier {
  if (typeof pathname !== 'string' || pathname.length === 0 || pathname.length > 1024) {
    return 'bypass';
  }
  if (!pathname.startsWith('/') || hasControlOrTraversal(pathname)) return 'bypass';

  const lower = pathname.toLowerCase();
  if (matchesBypassPath(lower)) return 'bypass';

  if (MANIFEST_PATHS.has(pathname)) return 'manifest';

  if (HASHED_GLB_RE.test(pathname)) return 'immutable';
  if (SURFACE_TEXTURE_RE.test(pathname)) return 'immutable';
  if (
    !pathname.startsWith(MODELS_PREFIX) &&
    !pathname.startsWith(SURFACES_PREFIX) &&
    HASHED_VITE_ASSET_RE.test(pathname)
  ) {
    return 'immutable';
  }
  return 'bypass';
}

/**
 * Classifies an incoming FetchEvent `Request` against the strict bypass list and 3-tier policy:
 * - `'navigation'`: top-level GET navigations (`mode === 'navigate'`) to `/` or solo `/r/*`.
 * - `'immutable'` / `'manifest'`: query-free same-origin static bundles, GLBs, surfaces, manifests.
 * - `'bypass'`: non-GET, cross-origin, WebSockets, Range requests, `/_/`, `/api/`, `/admin/`,
 *   `/mcp`, `/health`, `/obs`, `/day/`, `/w/`, `/bench/`, `/sw.js`, sourcemaps, and asset queries.
 */
export function classifySwRequest(
  request: Pick<Request, 'method' | 'url' | 'headers' | 'mode' | 'destination'> | null | undefined,
  swOrigin: string,
): SwRequestTier {
  if (!request || typeof request.url !== 'string' || typeof swOrigin !== 'string') {
    return 'bypass';
  }
  if (request.method !== 'GET') return 'bypass';

  try {
    const headers = request.headers;
    if (headers && typeof headers.get === 'function') {
      const upgrade = headers.get('upgrade');
      if (upgrade && upgrade.trim().toLowerCase() === 'websocket') return 'bypass';
      if (headers.get('range') !== null) return 'bypass';
    }
  } catch {
    return 'bypass';
  }

  let base: URL;
  let url: URL;
  try {
    base = new URL(swOrigin);
    if (base.protocol !== 'http:' && base.protocol !== 'https:') return 'bypass';
    url = new URL(request.url, base);
  } catch {
    return 'bypass';
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'bypass';
  if (url.origin !== base.origin) return 'bypass';
  if (url.username || url.password) return 'bypass';

  if (request.mode === 'navigate') {
    return isShellNavigationPathname(url.pathname) ? 'navigation' : 'bypass';
  }

  if (request.destination === 'document') return 'bypass';
  if (url.search.length > 0) return 'bypass';

  return classifySwPathname(url.pathname);
}

function hasNoStoreDirective(headers: Headers | null | undefined): boolean {
  const cc = headers?.get?.('cache-control');
  if (!cc) return false;
  return cc
    .toLowerCase()
    .split(',')
    .some((part) => part.trim() === 'no-store');
}

function headerPrimaryDirective(
  headers: Headers | null | undefined,
  name: string,
): string | undefined {
  const raw = headers?.get?.(name);
  if (typeof raw !== 'string') return undefined;
  return raw.split(';', 1)[0]?.trim().toLowerCase();
}

/**
 * Validates that an HTML app-shell `Response` is safe to store for offline navigation fallback:
 * strictly requires `200 OK`, non-opaque/error type, `text/html` content-type, verified
 * `Cross-Origin-Opener-Policy: same-origin` & `Cross-Origin-Embedder-Policy: require-corp|credentialless`
 * headers, valid CORP, no `no-store`, no `Set-Cookie`, and same-origin eligible final URL.
 */
export function isCoopCoepSafeShellResponse(
  response: Response | null | undefined,
  expectedOrigin: string,
): boolean {
  if (response?.status !== 200) return false;
  if (
    response.type === 'opaque' ||
    response.type === 'opaqueredirect' ||
    response.type === 'error'
  ) {
    return false;
  }

  const headers = response.headers;
  if (hasNoStoreDirective(headers)) return false;
  if (headers?.get?.('set-cookie')) return false;

  const ct = (headers?.get?.('content-type') ?? '').trim().toLowerCase();
  if (!ct.startsWith('text/html')) return false;

  const coop = headerPrimaryDirective(headers, 'cross-origin-opener-policy');
  if (coop !== 'same-origin') return false;

  const coep = headerPrimaryDirective(headers, 'cross-origin-embedder-policy');
  if (coep !== 'require-corp' && coep !== 'credentialless') return false;

  const corp = headerPrimaryDirective(headers, 'cross-origin-resource-policy');
  if (corp !== undefined && corp !== 'same-origin' && corp !== 'cross-origin') {
    return false;
  }

  if (typeof response.url === 'string' && response.url.length > 0) {
    try {
      const base = new URL(expectedOrigin);
      const finalUrl = new URL(response.url, base);
      if (finalUrl.origin !== base.origin) return false;
      if (!isShellNavigationPathname(finalUrl.pathname)) return false;
    } catch {
      return false;
    }
  }

  return true;
}

/**
 * Validates that a static asset or manifest `Response` is safe to cache and serve under
 * `COOP: same-origin` / `COEP: require-corp` isolation. Strictly rejects opaque/error/non-200
 * responses, `no-store`, SPA `text/html` fallbacks, cross-origin or disallowed redirects, and
 * invalid CORP/COEP values.
 */
export function isCoopCoepSafeResponse(
  response: Response | null | undefined,
  expectedOrigin: string,
  tier: 'immutable' | 'manifest',
): boolean {
  if (response?.status !== 200) return false;
  if (
    response.type === 'opaque' ||
    response.type === 'opaqueredirect' ||
    response.type === 'error'
  ) {
    return false;
  }

  const headers = response.headers;
  if (hasNoStoreDirective(headers)) return false;

  const ct = (headers?.get?.('content-type') ?? '').trim().toLowerCase();
  if (ct.startsWith('text/html')) return false;
  if (tier === 'manifest' && ct.length > 0 && !ct.includes('json')) return false;

  const corp = headerPrimaryDirective(headers, 'cross-origin-resource-policy');
  if (corp !== undefined && corp !== 'same-origin' && corp !== 'cross-origin') {
    return false;
  }

  const coep = headerPrimaryDirective(headers, 'cross-origin-embedder-policy');
  if (coep !== undefined && coep !== 'require-corp' && coep !== 'credentialless') {
    return false;
  }

  // Never cache a response redirected to another origin or outside its allowed tier.
  if (typeof response.url === 'string' && response.url.length > 0) {
    try {
      const base = new URL(expectedOrigin);
      const finalUrl = new URL(response.url, base);
      if (finalUrl.origin !== base.origin || finalUrl.search.length > 0) return false;
      if (classifySwPathname(finalUrl.pathname) !== tier) return false;
    } catch {
      return false;
    }
  }

  return true;
}

/**
 * Preserves all isolation headers (`COOP`, `COEP`, `CORP`) on cached/served responses and
 * fills in missing `Cross-Origin-Resource-Policy: same-origin` (plus `COEP: require-corp` when
 * running in a cross-origin-isolated context) without ever stripping existing headers.
 */
export function ensureIsolationHeaders(response: Response, isolated: boolean): Response {
  const hasCorp = Boolean(response.headers.get('cross-origin-resource-policy'));
  const hasCoep = Boolean(response.headers.get('cross-origin-embedder-policy'));
  if (hasCorp && (!isolated || hasCoep)) {
    return response;
  }
  const headers = new Headers(response.headers);
  if (!hasCorp) {
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  }
  if (isolated && !hasCoep) {
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function buildStoredShellResponse(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.delete('set-cookie');
  headers.set('Cache-Control', 'no-cache');
  if (!headers.has('cross-origin-resource-policy')) {
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function measureResponseBytes(res: Response): Promise<number> {
  const header = res.headers?.get?.('content-length')?.trim();
  if (header && /^\d+$/.test(header)) {
    const parsed = Number(header);
    if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
  }
  try {
    const buf = await res.clone().arrayBuffer();
    return buf.byteLength;
  } catch {
    return 0;
  }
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
 * Purges old build-keyed caches (`arcward-build-*` other than the active build) and legacy
 * superseded buckets (`arcward-assets-v1`) while strictly preserving persistent content-hashed
 * caches (`arcward-immutable-v1`, `arcward-manifests-v1`) across deploys.
 */
export async function purgeOldCaches(
  cachesApi: Pick<CacheStorage, 'keys' | 'delete'>,
  currentBuildId: string = SW_BUILD_ID,
): Promise<{ deleted: string[]; preserved: string[] }> {
  const activeBuildCache = buildCacheNameFor(currentBuildId);
  const legacySet = new Set<string>(SW_LEGACY_CACHE_NAMES);
  const deleted: string[] = [];
  const preserved: string[] = [];

  let names: string[];
  try {
    names = await cachesApi.keys();
  } catch {
    return { deleted, preserved };
  }

  for (const name of names) {
    const isOldBuildCache = name.startsWith(SW_BUILD_CACHE_PREFIX) && name !== activeBuildCache;
    const isLegacyCache = legacySet.has(name);
    if (isOldBuildCache || isLegacyCache) {
      try {
        await cachesApi.delete(name);
        deleted.push(name);
      } catch {
        // Ignore cache deletion failures during activation.
      }
    } else {
      preserved.push(name);
    }
  }
  return { deleted, preserved };
}

/**
 * Enforces bounded entry-count and byte-budget LRU eviction on a Cache Storage bucket using
 * `cache.keys()` insertion order (oldest entries evicted first), preserving `keepUrl`.
 */
export async function enforceCacheBudget(
  cache: Cache,
  sizeLedger: Map<string, number>,
  maxEntries: number,
  maxBytes: number,
  keepUrl?: string,
): Promise<number> {
  let keys: readonly Request[];
  try {
    keys = await cache.keys();
  } catch {
    return 0;
  }

  const liveUrls = new Set<string>();
  let totalBytes = 0;
  for (const req of keys) {
    liveUrls.add(req.url);
    let bytes = sizeLedger.get(req.url);
    if (bytes === undefined) {
      try {
        const res = await cache.match(req);
        bytes = res ? await measureResponseBytes(res) : 0;
      } catch {
        bytes = 0;
      }
      sizeLedger.set(req.url, bytes);
    }
    totalBytes += bytes;
  }
  for (const known of Array.from(sizeLedger.keys())) {
    if (!liveUrls.has(known)) sizeLedger.delete(known);
  }

  let remainingCount = keys.length;
  let evicted = 0;
  for (const req of keys) {
    if (remainingCount <= maxEntries && totalBytes <= maxBytes) break;
    if (keepUrl && req.url === keepUrl) continue;
    try {
      await cache.delete(req);
    } catch {
      // Continue pruning ledger even if delete throws.
    }
    const bytes = sizeLedger.get(req.url) ?? 0;
    sizeLedger.delete(req.url);
    totalBytes = Math.max(0, totalBytes - bytes);
    remainingCount--;
    evicted++;
  }
  return evicted;
}

function isStaleHashedJsAssetResponse(
  canonicalUrl: string,
  origin: string,
  response: Response,
): boolean {
  let pathname = '';
  try {
    pathname = new URL(canonicalUrl, origin).pathname;
  } catch {
    return false;
  }
  if (!HASHED_JS_ASSET_RE.test(pathname)) return false;
  if (response.status === 404 || response.status === 410) return true;
  const ct = (response.headers.get('content-type') ?? '').trim().toLowerCase();
  return ct === 'text/html' || ct.startsWith('text/html;');
}

/**
 * Creates the Service Worker `fetch` event handler implementing strict bypasses, Tier 1
 * Cache-First bounded LRU (`arcward-immutable-v1`), Tier 2 Stale-While-Revalidate
 * (`arcward-manifests-v1`), and Tier 3 Network-First HTML navigation (`/` and solo `/r/*`)
 * with bounded offline shell fallback (`arcward-build-<buildId>`) and COOP/COEP/CORP preservation.
 *
 * Returns `true` if `event.respondWith(...)` was called, `false` if bypassed to network.
 */
export function createSwFetchHandler(opts: SwHandlerOptions): SwFetchHandler {
  const origin = opts.origin;
  const cachesApi = opts.caches;
  const fetchFn = opts.fetchFn;
  const isolated = Boolean(opts.isolated);
  const maxImmutableEntries = Math.max(
    1,
    Math.floor(opts.maxImmutableEntries ?? SW_IMMUTABLE_MAX_ENTRIES),
  );
  const maxImmutableBytes = Math.max(
    1024,
    Math.floor(opts.maxImmutableBytes ?? SW_IMMUTABLE_MAX_BYTES),
  );
  const maxShellBytes = Math.max(1024, Math.floor(opts.maxShellBytes ?? SW_SHELL_MAX_BYTES));
  const shellCacheName = buildCacheNameFor(opts.buildId ?? SW_BUILD_ID);
  const shellCacheUrl = new URL('/', origin).href;
  const immutableSizes = new Map<string, number>();

  const storeShell = async (response: Response): Promise<void> => {
    const bytes = await measureResponseBytes(response);
    if (bytes <= 0 || bytes > maxShellBytes) return;
    try {
      const cache = await cachesApi.open(shellCacheName);
      await cache.put(shellCacheUrl, response);
      const keys = await cache.keys();
      for (const existing of keys) {
        if (existing.url !== shellCacheUrl) {
          await cache.delete(existing).catch(() => {});
        }
      }
    } catch {
      // Ignore quota or storage errors; online response already succeeded.
    }
  };

  const readSafeCachedShell = async (): Promise<Response | null> => {
    try {
      const cache = await cachesApi.open(shellCacheName);
      const match = await cache.match(shellCacheUrl);
      if (!match) return null;
      if (isCoopCoepSafeShellResponse(match, origin)) {
        return buildStoredShellResponse(match);
      }
      await cache.delete(shellCacheUrl).catch(() => {});
      return null;
    } catch {
      return null;
    }
  };

  const handleNavigation = async (
    request: Request,
    waitUntil: (p: Promise<unknown>) => void,
  ): Promise<Response> => {
    try {
      const netRes = await fetchFn(request);
      if (isCoopCoepSafeShellResponse(netRes, origin)) {
        const safeForCache = buildStoredShellResponse(netRes.clone());
        waitUntil(storeShell(safeForCache).catch(() => {}));
      }
      return netRes;
    } catch (err) {
      const cached = await readSafeCachedShell();
      if (cached) return cached;
      throw err;
    }
  };

  const storeImmutable = async (
    cache: Cache,
    canonicalUrl: string,
    response: Response,
  ): Promise<void> => {
    const bytes = await measureResponseBytes(response);
    if (bytes > maxImmutableBytes) return;

    const writeEntry = async (): Promise<boolean> => {
      try {
        await cache.put(canonicalUrl, response.clone());
        immutableSizes.set(canonicalUrl, bytes);
        return true;
      } catch (err) {
        if (!isQuotaError(err)) return false;
        // Shed half the cache on quota errors and retry once.
        await enforceCacheBudget(
          cache,
          immutableSizes,
          Math.max(1, Math.floor(maxImmutableEntries * 0.5)),
          Math.max(1024, Math.floor(maxImmutableBytes * 0.5)),
          canonicalUrl,
        );
        try {
          await cache.put(canonicalUrl, response.clone());
          immutableSizes.set(canonicalUrl, bytes);
          return true;
        } catch {
          return false;
        }
      }
    };

    const stored = await writeEntry();
    if (stored) {
      await enforceCacheBudget(
        cache,
        immutableSizes,
        maxImmutableEntries,
        maxImmutableBytes,
        canonicalUrl,
      );
    }
  };

  const evictStaleNavigationShells = async (): Promise<void> => {
    try {
      const names = await cachesApi.keys();
      for (const name of names) {
        if (!name.startsWith(SW_BUILD_CACHE_PREFIX)) continue;
        if (name === shellCacheName) {
          const buildCache = await cachesApi.open(name).catch(() => null);
          if (buildCache) {
            await buildCache.delete(shellCacheUrl).catch(() => {});
          }
        } else {
          await cachesApi.delete(name).catch(() => {});
        }
      }
      const currentShell = await cachesApi.open(shellCacheName).catch(() => null);
      if (currentShell) {
        const keys = await currentShell.keys();
        for (const key of keys) {
          await currentShell.delete(key).catch(() => {});
        }
      }
    } catch {
      // Ignore storage errors so stale-asset responses still propagate cleanly.
    }
  };

  const handleImmutable = async (
    request: Request,
    canonicalUrl: string,
    waitUntil: (p: Promise<unknown>) => void,
  ): Promise<Response> => {
    let cache: Cache | null = null;
    try {
      cache = await cachesApi.open(SW_IMMUTABLE_CACHE_NAME);
      const cached = await cache.match(canonicalUrl);
      if (cached) {
        if (isCoopCoepSafeResponse(cached, origin, 'immutable')) {
          return ensureIsolationHeaders(cached, isolated);
        }
        // Purge any invalid/opaque entry instead of serving it.
        await cache.delete(canonicalUrl).catch(() => {});
        immutableSizes.delete(canonicalUrl);
      }
    } catch {
      cache = null;
    }

    const netRes = await fetchFn(request);
    if (cache && isCoopCoepSafeResponse(netRes, origin, 'immutable')) {
      const safeForCache = ensureIsolationHeaders(netRes.clone(), isolated);
      waitUntil(storeImmutable(cache, canonicalUrl, safeForCache).catch(() => {}));
      return ensureIsolationHeaders(netRes, isolated);
    }
    if (isStaleHashedJsAssetResponse(canonicalUrl, origin, netRes)) {
      if (cache) {
        await cache.delete(canonicalUrl).catch(() => {});
        immutableSizes.delete(canonicalUrl);
      }
      await evictStaleNavigationShells();
    }
    return netRes;
  };

  const readCachedManifest = async (cache: Cache | null, url: string): Promise<Response | null> => {
    const match = await cache?.match(url).catch(() => undefined);
    if (!match) return null;
    if (isCoopCoepSafeResponse(match, origin, 'manifest')) {
      return ensureIsolationHeaders(match, isolated);
    }
    await cache?.delete(url).catch(() => {});
    return null;
  };

  const handleManifestNetworkFirst = async (
    request: Request,
    canonicalUrl: string,
    waitUntil: (p: Promise<unknown>) => void,
  ): Promise<Response> => {
    const cache = await cachesApi.open(SW_MANIFEST_CACHE_NAME).catch(() => null);
    try {
      const netRes = await fetchFn(request, { cache: 'no-cache' });
      if (isCoopCoepSafeResponse(netRes, origin, 'manifest')) {
        if (cache) {
          const safe = ensureIsolationHeaders(netRes.clone(), isolated);
          waitUntil(
            cache
              .put(canonicalUrl, safe)
              .then(async () => {
                const keys = await cache.keys();
                const drop = Math.max(0, keys.length - SW_MANIFEST_MAX_ENTRIES);
                for (const key of keys.slice(0, drop)) {
                  if (key.url !== canonicalUrl) await cache.delete(key).catch(() => {});
                }
              })
              .catch(() => {}),
          );
        }
        return ensureIsolationHeaders(netRes, isolated);
      }
      return netRes.ok ? netRes : ((await readCachedManifest(cache, canonicalUrl)) ?? netRes);
    } catch (err) {
      const cached = await readCachedManifest(cache, canonicalUrl);
      if (cached) return cached;
      throw err;
    }
  };

  return (event: SwFetchEvent): boolean => {
    const tier = classifySwRequest(event.request, origin);
    if (tier === 'bypass') return false;

    const canonicalUrl = new URL(event.request.url, origin).href;
    const waitUntil = (p: Promise<unknown>): void => {
      try {
        event.waitUntil(p);
      } catch {
        // Ignore waitUntil outside active event lifetime.
      }
    };

    if (tier === 'navigation') {
      event.respondWith(handleNavigation(event.request, waitUntil));
      return true;
    }

    if (tier === 'immutable') {
      event.respondWith(handleImmutable(event.request, canonicalUrl, waitUntil));
      return true;
    }

    event.respondWith(handleManifestNetworkFirst(event.request, canonicalUrl, waitUntil));
    return true;
  };
}

/** Handles control/inspection messages (`ARCWARD_SW_STATS`, `ARCWARD_SW_CLEAR`, `ARCWARD_SW_SKIP_WAITING`). */
export function handleSwMessage(
  scope: Pick<SwGlobalScope, 'caches' | 'skipWaiting'>,
  event: SwMessageEvent,
  buildId: string = SW_BUILD_ID,
): void {
  const data = event.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;
  const type = (data as { type?: unknown }).type;
  const replyPort = event.ports?.[0];

  if (type === 'ARCWARD_SW_SKIP_WAITING') {
    if (typeof scope.skipWaiting === 'function') {
      event.waitUntil(scope.skipWaiting().catch(() => {}));
    }
    return;
  }

  if (type === 'ARCWARD_SW_STATS') {
    event.waitUntil(
      (async () => {
        let immutableEntries = 0;
        let manifestEntries = 0;
        try {
          const imm = await scope.caches.open(SW_IMMUTABLE_CACHE_NAME);
          immutableEntries = (await imm.keys()).length;
        } catch {
          // Ignore unavailable cache storage.
        }
        try {
          const man = await scope.caches.open(SW_MANIFEST_CACHE_NAME);
          manifestEntries = (await man.keys()).length;
        } catch {
          // Ignore unavailable cache storage.
        }
        replyPort?.postMessage({
          ok: true,
          buildId,
          immutableEntries,
          manifestEntries,
          cacheNames: [SW_IMMUTABLE_CACHE_NAME, SW_MANIFEST_CACHE_NAME],
        });
      })(),
    );
    return;
  }

  if (type === 'ARCWARD_SW_CLEAR') {
    event.waitUntil(
      (async () => {
        const targets = [
          SW_IMMUTABLE_CACHE_NAME,
          SW_MANIFEST_CACHE_NAME,
          buildCacheNameFor(buildId),
          ...SW_LEGACY_CACHE_NAMES,
        ];
        for (const name of targets) {
          try {
            await scope.caches.delete(name);
          } catch {
            // Ignore deletion failures.
          }
        }
        replyPort?.postMessage({ ok: true, cleared: true, buildId });
      })(),
    );
  }
}

/** A timed notification as the server sends it (apps/collector/src/push, task #4906). */
export interface SwPushLine {
  readonly title: string;
  readonly body: string;
  /** Where a tap goes: a ring's page on this site, `/r/<ring>`. */
  readonly path: string;
  readonly tag: string;
}

const SW_PUSH_PATH_RE = /^\/r\/[^/?#\\\s]{1,200}$/;

function swPushText(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) return null;
  // One line of plain text: no control characters.
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return null;
  }
  return value;
}

/**
 * Reads a push message. Anything that is not exactly the server's shape is refused, so a
 * push can only ever show a short line of text and open a ring's page on this site.
 */
export function parseSwPush(text: string | null | undefined): SwPushLine | null {
  if (typeof text !== 'string' || text.length > 2048) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.v !== 1) return null;
  const title = swPushText(rec.title, 80);
  const body = swPushText(rec.body, 120);
  const tag = swPushText(rec.tag, 120);
  const path = swPushText(rec.path, 204);
  if (title === null || body === null || tag === null || path === null) return null;
  if (!SW_PUSH_PATH_RE.test(path)) return null;
  return { title, body, path, tag };
}

/** `push`: show the line and put a badge on the installed app's icon (task web-ring-alerts, #4907). */
export function handleSwPush(scope: SwGlobalScope, event: SwPushEvent): void {
  let text: string | null = null;
  try {
    text = event.data?.text() ?? null;
  } catch {
    text = null;
  }
  const line = parseSwPush(text);
  // A push must show something or the browser shows its own "updated in the background".
  const shown: SwPushLine = line ?? {
    title: 'Arcward',
    body: 'Something is about to happen on your ring.',
    path: '/',
    tag: 'arcward',
  };
  event.waitUntil(
    (async () => {
      await scope.registration?.showNotification(shown.title, {
        body: shown.body,
        tag: shown.tag,
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        data: { path: shown.path },
      });
      try {
        // No count: a dot. The page clears it when the game is opened.
        await scope.navigator?.setAppBadge?.();
      } catch {
        // No badge on this platform.
      }
    })(),
  );
}

/** `notificationclick`: close it and bring the game to that ring. */
export function handleSwNotificationClick(
  scope: SwGlobalScope,
  event: SwNotificationClickEvent,
): void {
  event.notification.close();
  const data = event.notification.data as { path?: unknown } | null | undefined;
  const path =
    typeof data?.path === 'string' && (data.path === '/' || SW_PUSH_PATH_RE.test(data.path))
      ? data.path
      : '/';
  event.waitUntil(
    (async () => {
      const target = new URL(path, scope.location.origin);
      const windows = (await scope.clients?.matchAll?.({ type: 'window' })) ?? [];
      for (const client of windows) {
        let url: URL;
        try {
          url = new URL(client.url);
        } catch {
          continue;
        }
        // The game is already open on that ring: show it rather than load it again.
        if (url.origin === target.origin && (path === '/' || url.pathname === target.pathname)) {
          await client.focus?.();
          return;
        }
      }
      await scope.clients?.openWindow?.(target.href);
    })().catch(() => {}),
  );
}

/** Wires `install`, `activate`, `fetch`, `message`, `push` and `notificationclick` listeners onto a Service Worker global scope. */
export function installSwListeners(scope: SwGlobalScope, buildId: string = SW_BUILD_ID): void {
  const onFetch = createSwFetchHandler({
    origin: scope.location.origin,
    caches: scope.caches,
    fetchFn: scope.fetch.bind(scope),
    isolated: Boolean(scope.crossOriginIsolated),
    buildId,
  });

  scope.addEventListener('install', (event) => {
    if (typeof scope.skipWaiting === 'function') {
      event.waitUntil(scope.skipWaiting().catch(() => {}));
    }
  });

  scope.addEventListener('activate', (event) => {
    event.waitUntil(
      purgeOldCaches(scope.caches, buildId).then(() => scope.clients?.claim?.().catch(() => {})),
    );
  });

  scope.addEventListener('fetch', (event) => {
    onFetch(event);
  });

  scope.addEventListener('message', (event) => {
    handleSwMessage(scope, event, buildId);
  });

  scope.addEventListener('push', (event) => {
    handleSwPush(scope, event);
  });

  scope.addEventListener('notificationclick', (event) => {
    handleSwNotificationClick(scope, event);
  });
}

function isServiceWorkerGlobalScope(candidate: unknown): candidate is SwGlobalScope {
  if (!candidate || typeof candidate !== 'object') return false;
  const g = candidate as Record<string, unknown>;
  return (
    typeof g.skipWaiting === 'function' &&
    typeof g.clients === 'object' &&
    g.clients !== null &&
    typeof g.addEventListener === 'function' &&
    typeof g.caches === 'object' &&
    g.caches !== null &&
    typeof g.fetch === 'function' &&
    typeof (g.location as { origin?: unknown } | undefined)?.origin === 'string'
  );
}

if (isServiceWorkerGlobalScope(globalThis)) {
  installSwListeners(globalThis, SW_BUILD_ID);
}
