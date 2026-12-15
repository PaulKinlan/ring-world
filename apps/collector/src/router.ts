// Request routing for the collector Worker (plan section 10).
import { OBS_ENDPOINT, REPORTS_ENDPOINT } from '@arcward/core';
import { isDayAtlasPath } from './day-atlas/path.ts';
import {
  appendEarlyHintLinks,
  EARLY_HINTS_ASSET_PATH,
  resolveEarlyHintLinkValues,
} from './early-hints.ts';
import type { Env } from './env.ts';
import { scriptNonce } from './headers.ts';
import { json, methodNotAllowed } from './lib/body.ts';
import { isHiddenRingName, maskHiddenOgMeta, moderationDb } from './lib/hidden-names.ts';
import { MCP_ENDPOINT } from './mcp/types.ts';
import { type DayPrebootRewrite, injectOgMeta } from './og/html.ts';
import {
  buildDayOgMeta,
  buildHomeOgMeta,
  buildOgMeta,
  isDayPath,
  type OgCardMeta,
} from './og/moderate.ts';
import { handleOgCard, OG_CARD_ENDPOINT } from './og/route.ts';
import { handlePresenceDo, isPresenceDoPath } from './presence-do/route.ts';
import { handlePush, isPushPath } from './push/route.ts';
import { isRingRepairsPath } from './ring-repairs/path.ts';
import {
  BENCHMARKS_SUMMARY_ENDPOINT,
  handleBenchmarksSummary,
} from './routes/benchmarks-summary.ts';
import { handleDevRecent } from './routes/dev-recent.ts';
import { handleEchoStones, isEchoStonesPath } from './routes/echo-stones.ts';
import { BUILD_META_ASSET_PATH, handleHealth, PUBLIC_HEALTH_ENDPOINT } from './routes/health.ts';
import { handleObs } from './routes/obs.ts';
import { handlePerfRun, PERF_RUN_ENDPOINT } from './routes/perf-run.ts';
import { handlePlayerReport, PLAYER_REPORT_ENDPOINT } from './routes/player-reports.ts';
import { handleReports } from './routes/reports.ts';
import { handleSharedEdits, isSharedEditsPath } from './routes/shared-edits.ts';
import { handleSharedTraces, isSharedTracesPath } from './routes/shared-traces.ts';
import { handleWorld, WORLD_ENDPOINT_PREFIX } from './routes/world.ts';
import { isSignalFiresPath } from './signal-fires/validate.ts';
import { isBlockedSourceMapPath } from './sourcemaps/index.ts';

export const HEALTH_ENDPOINT = '/_/health';
export const DEV_RECENT_ENDPOINT = '/_/dev/recent';
const SHARED_DIRECTORY_ENDPOINT = '/_/w/directory';
const ADMIN_PREFIX = '/admin';

export { BENCHMARKS_SUMMARY_ENDPOINT, MCP_ENDPOINT, PUBLIC_HEALTH_ENDPOINT, WORLD_ENDPOINT_PREFIX };

function isAdminPath(pathname: string): boolean {
  return pathname === ADMIN_PREFIX || pathname.startsWith(`${ADMIN_PREFIX}/`);
}

const SURFACES_PREFIX = '/assets/surfaces/';
const MODELS_PREFIX = '/assets/models/';
const OG_STATIC_PREFIX = '/og/';
const PUBLIC_PNG_ICON_PATHS = new Set([
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/favicon-32.png',
]);
const PUBLIC_OG_IMAGE_RE = /^\/og\/[a-z0-9][a-z0-9._-]*\.(?:jpg|jpeg|png|webp)$/i;
const HASHED_GLB_RE = /\.[0-9a-f]{8}\.glb$/;
const HASHED_VITE_ASSET_RE = /^\/assets\/.*-[A-Za-z0-9_-]{8,}\.(?:js|css|wasm|png|webp|svg|woff2)$/;
const SW_PATH = '/sw.js';
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const PUBLIC_FEED_CACHE_CONTROL = 'public, max-age=300';
// Each page answers with and without a trailing slash; /legal/* is #5899.
// Fetch `${p}/` first to hit Wrangler Static Assets directly in 1 round-trip without 307 redirects.
const PUBLIC_HTML_PAGES = new Map<string, readonly [primary: string, fallback: string]>(
  ['/changelog', '/benchmarks', '/legal/privacy', '/legal/terms'].flatMap((p) => {
    const pair = [`${p}/`, `${p}/index.html`] as const;
    return [
      [p, pair],
      [`${p}/`, pair],
    ];
  }),
);
const ogStaticExistsCache = new WeakMap<Fetcher, Map<string, boolean>>();
const PUBLIC_STATIC_DATA = new Map<string, string>([
  ['/changelog.xml', 'application/rss+xml; charset=utf-8'],
  ['/changelog.json', 'application/json; charset=utf-8'],
  ['/benchmarks/data.json', 'application/json; charset=utf-8'],
]);

function contentTypeForSocialImage(pathname: string): string {
  const lower = pathname.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/png';
}

async function handlePublicSocialAsset(
  request: Request,
  pathname: string,
  env: Env,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed();
  }
  if (
    hasPathTraversal(pathname) ||
    (!PUBLIC_PNG_ICON_PATHS.has(pathname) && !PUBLIC_OG_IMAGE_RE.test(pathname))
  ) {
    return json({ error: 'not found' }, 404);
  }
  const res = await env.ASSETS.fetch(request);
  if (res.status === 304) {
    await res.body?.cancel().catch(() => {});
    const out = new Response(null, res);
    out.headers.set('Cache-Control', IMMUTABLE_CACHE_CONTROL);
    return out;
  }
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  // Never serve Wrangler's SPA index.html fallback for missing /og/* cards or PNG icons.
  if (!res.ok || ct.startsWith('text/html')) {
    await res.body?.cancel().catch(() => {});
    return json({ error: 'not found' }, 404);
  }
  const out = new Response(res.body, res);
  out.headers.set('Content-Type', contentTypeForSocialImage(pathname));
  out.headers.set('Cache-Control', IMMUTABLE_CACHE_CONTROL);
  return out;
}

async function probeStaticOgAsset(imagePath: string, origin: string, env: Env): Promise<boolean> {
  const assets = env.ASSETS;
  const cachedMap = assets ? ogStaticExistsCache.get(assets) : undefined;
  const cached = cachedMap?.get(imagePath);
  if (cached !== undefined) return cached;
  try {
    const probe = await assets.fetch(new Request(new URL(imagePath, origin), { method: 'HEAD' }));
    await probe.body?.cancel().catch(() => {});
    const probeCt = (probe.headers.get('content-type') ?? '').toLowerCase();
    const ok = probe.ok && !probeCt.startsWith('text/html');
    if (assets) {
      let map = cachedMap;
      if (!map) {
        map = new Map<string, boolean>();
        ogStaticExistsCache.set(assets, map);
      }
      map.set(imagePath, ok);
    }
    return ok;
  } catch {
    return false;
  }
}

async function resolveLiveOgMeta(meta: OgCardMeta, origin: string, env: Env): Promise<OgCardMeta> {
  let effectiveMeta = meta;
  if (meta.verifiedName && (await isHiddenRingName(moderationDb(env), meta.verifiedName))) {
    effectiveMeta = maskHiddenOgMeta(meta);
  }
  if (await probeStaticOgAsset(effectiveMeta.imagePath, origin, env)) {
    return effectiveMeta;
  }
  // Fall back to deterministic /_/og/card.png if static /og/*.jpg is not in ASSETS yet.
  return {
    ...effectiveMeta,
    imageUrl: effectiveMeta.fallbackImageUrl,
    imageType: effectiveMeta.fallbackImageType,
  };
}

interface ServeOgHtmlOptions {
  readonly cacheControl?: string;
  readonly dayPreboot?: DayPrebootRewrite;
}

async function serveHtmlWithOgMeta(
  request: Request,
  meta: OgCardMeta,
  origin: string,
  env: Env,
  opts: ServeOgHtmlOptions = {},
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed();
  }
  const cacheControl = opts.cacheControl ?? 'no-cache';
  const [res, hints] = await Promise.all([
    env.ASSETS.fetch(new Request(new URL('/', request.url), request)),
    resolveEarlyHintLinkValues(request, env),
  ]);
  if (request.method === 'HEAD') {
    await res.body?.cancel().catch(() => {});
    const headers = new Headers(res.headers);
    headers.delete('content-length');
    headers.delete('etag');
    headers.set('Cache-Control', cacheControl);
    return appendEarlyHintLinks(
      new Response(null, { status: res.status, statusText: res.statusText, headers }),
      hints,
    );
  }
  const liveMeta = await resolveLiveOgMeta(meta, origin, env);
  const effectiveCacheControl =
    liveMeta.verifiedName !== meta.verifiedName ? 'no-store' : cacheControl;
  return appendEarlyHintLinks(
    withNoCacheHtml(await injectOgMeta(res, liveMeta, opts.dayPreboot), effectiveCacheControl),
    hints,
  );
}

function safeDecodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function hasPathTraversal(pathname: string): boolean {
  let current = pathname;
  for (let pass = 0; pass <= 3; pass++) {
    if (current.includes('\\') || current.includes('\0')) return true;
    for (let i = 0; i < current.length; i++) {
      const c = current.charCodeAt(i);
      if (c < 0x20 || c === 0x7f) return true;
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

async function handleModelAsset(request: Request, pathname: string, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed();
  }
  if (hasPathTraversal(pathname)) {
    return json({ error: 'not found' }, 404);
  }
  const isManifest = pathname === `${MODELS_PREFIX}manifest.json`;
  const isGlb = pathname.endsWith('.glb');
  if (!isManifest && !isGlb) {
    return json({ error: 'not found' }, 404);
  }
  const res = await env.ASSETS.fetch(request);
  if (res.status === 304) {
    await res.body?.cancel().catch(() => {});
    const out = new Response(null, res);
    if (isGlb) {
      out.headers.set(
        'Cache-Control',
        HASHED_GLB_RE.test(pathname)
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=300',
      );
    } else {
      out.headers.set('Cache-Control', 'public, max-age=300');
    }
    return out;
  }
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  // Turn Wrangler's SPA index.html fallback (and any non-ok response) back into 404 JSON
  // so missing models never return HTML (#1416).
  if (!res.ok || ct.startsWith('text/html')) {
    await res.body?.cancel().catch(() => {});
    return json({ error: 'not found' }, 404);
  }
  const out = new Response(res.body, res);
  if (isGlb) {
    out.headers.set('Content-Type', 'model/gltf-binary');
    out.headers.set(
      'Cache-Control',
      HASHED_GLB_RE.test(pathname) ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
    );
  } else {
    out.headers.set('Content-Type', 'application/json; charset=utf-8');
    out.headers.set('Cache-Control', 'public, max-age=300');
  }
  return out;
}

async function handleSurfaceAsset(request: Request, pathname: string, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed();
  }
  if (hasPathTraversal(pathname)) {
    return json({ error: 'not found' }, 404);
  }
  const res = await env.ASSETS.fetch(request);
  if (res.status === 304) {
    await res.body?.cancel().catch(() => {});
    const out = new Response(null, res);
    if (pathname.endsWith('.ktx2') || pathname.endsWith('.png')) {
      out.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (pathname.endsWith('.json')) {
      out.headers.set('Cache-Control', 'public, max-age=300');
    }
    return out;
  }
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  // Wrangler's single-page-application fallback serves index.html (text/html) for missing
  // files; turn that (and any 3xx/4xx/5xx non-304) back into 404 so missing textures never
  // return HTML (#569).
  if (!res.ok || ct.startsWith('text/html')) {
    await res.body?.cancel().catch(() => {});
    return json({ error: 'not found' }, 404);
  }
  const out = new Response(res.body, res);
  if (pathname.endsWith('.ktx2')) {
    out.headers.set('Content-Type', 'image/ktx2');
    out.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (pathname.endsWith('.png')) {
    out.headers.set('Content-Type', 'image/png');
    out.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (pathname.endsWith('.json')) {
    out.headers.set('Content-Type', 'application/json; charset=utf-8');
    out.headers.set('Cache-Control', 'public, max-age=300');
  }
  return out;
}

async function handleHashedViteAsset(
  request: Request,
  pathname: string,
  env: Env,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed();
  }
  if (hasPathTraversal(pathname)) {
    return json({ error: 'not found' }, 404);
  }
  const res = await env.ASSETS.fetch(request);
  if (res.status === 304) {
    await res.body?.cancel().catch(() => {});
    const out = new Response(null, res);
    out.headers.set('Cache-Control', IMMUTABLE_CACHE_CONTROL);
    return out;
  }
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  // Missing hashed build chunks must return 404 JSON rather than SPA index.html.
  if (!res.ok || ct.startsWith('text/html')) {
    await res.body?.cancel().catch(() => {});
    return json({ error: 'not found' }, 404);
  }
  const out = new Response(res.body, res);
  out.headers.set('Cache-Control', IMMUTABLE_CACHE_CONTROL);
  return out;
}

async function handleServiceWorkerAsset(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed();
  }
  const res = await env.ASSETS.fetch(request);
  if (res.status === 304) {
    await res.body?.cancel().catch(() => {});
    const out = new Response(null, res);
    out.headers.set('Cache-Control', 'no-cache');
    return out;
  }
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  // Never serve SPA index.html fallback as a Service Worker script.
  if (!res.ok || ct.startsWith('text/html')) {
    await res.body?.cancel().catch(() => {});
    return json({ error: 'not found' }, 404);
  }
  const out = new Response(res.body, res);
  if (!ct) out.headers.set('Content-Type', 'application/javascript; charset=utf-8');
  out.headers.set('Cache-Control', 'no-cache');
  return out;
}

function withNoCacheHtml(res: Response, cacheControl = 'no-cache'): Response {
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!ct.startsWith('text/html')) return res;
  if (!res.ok && res.status !== 304) return res;
  const out = new Response(res.status === 304 ? null : res.body, res);
  out.headers.set('Cache-Control', cacheControl);
  return out;
}

async function handlePublicHtmlPage(
  request: Request,
  targets: readonly [primary: string, fallback: string],
  env: Env,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed();
  }
  const [primary, fallback] = targets;
  let res = await env.ASSETS.fetch(new Request(new URL(primary, request.url), request));
  let ct = (res.headers.get('content-type') ?? '').toLowerCase();
  if (res.status !== 304 && (!res.ok || !ct.startsWith('text/html'))) {
    await res.body?.cancel().catch(() => {});
    res = await env.ASSETS.fetch(new Request(new URL(fallback, request.url), request));
    ct = (res.headers.get('content-type') ?? '').toLowerCase();
  }
  if (res.status === 304) {
    await res.body?.cancel().catch(() => {});
    const out = new Response(null, res);
    out.headers.set('Cache-Control', 'no-cache');
    return out;
  }
  if (!res.ok || !ct.startsWith('text/html')) {
    await res.body?.cancel().catch(() => {});
    return json({ error: 'not found' }, 404);
  }
  const body = request.method === 'HEAD' ? null : res.body;
  if (request.method === 'HEAD') await res.body?.cancel().catch(() => {});
  const out = new Response(body, res);
  out.headers.set('Content-Type', 'text/html; charset=utf-8');
  out.headers.set('Cache-Control', 'no-cache');
  return out;
}

async function handlePublicStaticData(
  request: Request,
  contentType: string,
  env: Env,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed();
  }
  const res = await env.ASSETS.fetch(request);
  if (res.status === 304) {
    await res.body?.cancel().catch(() => {});
    const out = new Response(null, res);
    out.headers.set('Cache-Control', PUBLIC_FEED_CACHE_CONTROL);
    return out;
  }
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  // Never serve Wrangler's SPA index.html fallback for missing feeds or benchmark snapshots.
  if (!res.ok || ct.startsWith('text/html')) {
    await res.body?.cancel().catch(() => {});
    return json({ error: 'not found' }, 404);
  }
  const body = request.method === 'HEAD' ? null : res.body;
  if (request.method === 'HEAD') await res.body?.cancel().catch(() => {});
  const out = new Response(body, res);
  out.headers.set('Content-Type', contentType);
  out.headers.set('Cache-Control', PUBLIC_FEED_CACHE_CONTROL);
  return out;
}

/** Routes a request; the caller adds the headers. */
export async function route(request: Request, env: Env): Promise<Response> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    return json({ error: 'invalid url' }, 400);
  }
  const { pathname } = parsedUrl;
  // Source maps, private /__sourcemaps__, /__build-meta.json, and /__early-hints.json are internal.
  if (
    isBlockedSourceMapPath(pathname) ||
    pathname === BUILD_META_ASSET_PATH ||
    pathname === EARLY_HINTS_ASSET_PATH
  ) {
    return json({ error: 'not found' }, 404);
  }
  // Public liveness + deployed commit SHA endpoint (`GET /health`, `HEAD /health`).
  if (pathname === PUBLIC_HEALTH_ENDPOINT) {
    return handleHealth(request, env);
  }
  // Streamable HTTP Remote Headless MCP endpoint (`POST /mcp` JSON-RPC 2.0, `GET /mcp` discovery).
  // Lazily loaded so normal page/API requests and Vite dev-server startup don't pull @arcward/worldgen + @arcward/sim.
  if (pathname === '/_/mcp/token') {
    const { issueAgentToken } = await import('./identity/agent.ts');
    return issueAgentToken(request, env);
  }
  if (pathname === MCP_ENDPOINT) {
    const { handleMcp } = await import('./mcp/handler.ts');
    return handleMcp(request, env);
  }
  if (pathname.startsWith('/_/')) {
    if (pathname === SHARED_DIRECTORY_ENDPOINT) {
      const { handleSharedDirectory } = await import('./routes/shared-directory.ts');
      return handleSharedDirectory(request, env);
    }
    if (isSharedEditsPath(pathname)) {
      return handleSharedEdits(request, env);
    }
    if (isEchoStonesPath(pathname)) {
      return handleEchoStones(request, env);
    }
    if (isSharedTracesPath(pathname)) {
      return handleSharedTraces(request, env);
    }
    if (isPresenceDoPath(pathname)) {
      return handlePresenceDo(request, env);
    }
    if (pathname.startsWith(WORLD_ENDPOINT_PREFIX)) {
      return handleWorld(request, env);
    }
    if (isPushPath(pathname)) {
      return handlePush(request, env);
    }
    switch (pathname) {
      case OBS_ENDPOINT:
        return handleObs(request, env);
      case PERF_RUN_ENDPOINT:
        return handlePerfRun(request, env);
      case REPORTS_ENDPOINT:
        return handleReports(request, env);
      case PLAYER_REPORT_ENDPOINT:
        return handlePlayerReport(request, env);
      case HEALTH_ENDPOINT:
        return handleHealth(request, env);
      case OG_CARD_ENDPOINT:
        return handleOgCard(request, env);
      case BENCHMARKS_SUMMARY_ENDPOINT:
        return handleBenchmarksSummary(request, env);
      case DEV_RECENT_ENDPOINT:
        if (env.ENV === 'dev') {
          if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed();
          return handleDevRecent(env);
        }
        break;
    }
    return json({ error: 'not found' }, 404);
  }
  // The admin dashboard and its JSON API (task admin-dashboard, docs/ops/admin.md).
  if (isAdminPath(pathname)) {
    const { handleAdmin } = await import('./routes/admin.ts');
    return handleAdmin(request, env);
  }
  // Static terrain surface library (manifest.json, 1k/ & 2k/ KTX2/PNG textures, #569).
  if (pathname.startsWith(SURFACES_PREFIX)) return handleSurfaceAsset(request, pathname, env);
  // Static 3D model library (manifest.json and content-hashed *.glb meshes, #1416).
  if (pathname.startsWith(MODELS_PREFIX)) return handleModelAsset(request, pathname, env);
  // Public static Open Graph social cards (/og/*) and PNG app icons (#4823).
  if (pathname.startsWith(OG_STATIC_PREFIX) || PUBLIC_PNG_ICON_PATHS.has(pathname)) {
    return handlePublicSocialAsset(request, pathname, env);
  }
  // Content-hashed Vite build assets (/assets/*-<hash>.{js,css,wasm,...}) get immutable caching.
  if (HASHED_VITE_ASSET_RE.test(pathname)) return handleHashedViteAsset(request, pathname, env);
  // Service Worker script always revalidates so deploys propagate immediately.
  if (pathname === SW_PATH) return handleServiceWorkerAsset(request, env);
  // Public standalone pages (`/changelog`, `/benchmarks`, `/legal/privacy`, `/legal/terms`) and feeds (`/changelog.xml`, `/changelog.json`, `/benchmarks/data.json`, #5630).
  const publicHtmlTarget = PUBLIC_HTML_PAGES.get(pathname);
  if (publicHtmlTarget) return handlePublicHtmlPage(request, publicHtmlTarget, env);
  const publicDataCt = PUBLIC_STATIC_DATA.get(pathname);
  if (publicDataCt) return handlePublicStaticData(request, publicDataCt, env);
  // Root `/` serves index.html with origin-resolved Open Graph & Twitter Card tags (#4823).
  if (pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) {
    return serveHtmlWithOgMeta(request, buildHomeOgMeta(parsedUrl), parsedUrl.origin, env);
  }
  // Shared Signal Fires API (`/r/:ring/fires`, `/r/:ring/fires/:id/feed`, #4927)
  // lazily loaded before SPA `/r/<address>` HTML rewrites.
  if (isSignalFiresPath(pathname)) {
    const { handleSignalFires } = await import('./signal-fires/route.ts');
    return handleSignalFires(request, env);
  }
  // Shared ring repairs API (`/r/:ring/repairs`, `/r/:ring/repairs/events`, `/r/:ring/repairs/:fault/work`, #4937).
  // Lazily loaded before SPA `/r/*` fallback so normal page requests never pull `@arcward/worldgen`.
  if (isRingRepairsPath(pathname)) {
    const { handleRingRepairs } = await import('./ring-repairs/route.ts');
    return handleRingRepairs(request, env);
  }
  // World links (/r/<address>, /w/<ring>) fetch the SPA entry directly so the
  // static-assets layer never redirects characters like commas (1,2 -> 1%2C2),
  // and inject verified Open Graph / Twitter Card metadata (#175, #4823).
  if (pathname.startsWith('/r/') || pathname.startsWith('/w/')) {
    const page = await serveHtmlWithOgMeta(request, buildOgMeta(parsedUrl), parsedUrl.origin, env);
    if (
      pathname.startsWith('/w/') &&
      // Cross-site navigations omit Strict cookies; never overwrite a returning owner.
      request.headers.get('Sec-Fetch-Site') !== 'cross-site' &&
      (env.ENV === 'dev' || parsedUrl.protocol === 'https:') &&
      request.method === 'GET' &&
      page.ok &&
      !request.headers.get('Cookie')?.includes('arcward_id=')
    ) {
      const { resolveServerIdentity } = await import('./day-atlas/identity.ts');
      const owner = await resolveServerIdentity(request, env);
      if (owner.ok && owner.setCookie) {
        const headers = new Headers(page.headers);
        headers.set('Cache-Control', 'private, no-store');
        headers.append('Set-Cookie', owner.setCookie);
        return new Response(page.body, { status: page.status, headers });
      }
    }
    return page;
  }
  // Ring of the Day shared atlas API (`/day/:date/atlas`, `/day/:date/survey`, `/day/:date/postcard*`, #4922).
  // Lazily loaded so normal page/API requests don't pull @arcward/worldgen.
  if (isDayAtlasPath(pathname)) {
    const { handleDayAtlas } = await import('./day-atlas/route.ts');
    return handleDayAtlas(request, env);
  }
  // Ring-of-the-day links (/day/<date>, /day/today, /day) inject verified OG meta for that
  // day's ring (clamping future dates to UTC today, never caching /day/today past 00:00 UTC)
  // plus a synchronous pre-boot address rewrite so links work without ?flags=ring-of-the-day (#4979).
  if (isDayPath(pathname)) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return methodNotAllowed();
    }
    const day = buildDayOgMeta(parsedUrl);
    return serveHtmlWithOgMeta(request, day.meta, parsedUrl.origin, env, {
      cacheControl: day.dependsOnToday ? 'no-store' : 'no-cache',
      dayPreboot: {
        targetPathAndSearch: day.targetPathAndSearch,
        date: day.date,
        nonce: scriptNonce(request),
      },
    });
  }
  // Everything else: serve matching static asset if present, or index.html on clean non-asset
  // SPA navigation routes (`not_found_handling: "none"` keeps missing asset files as 404).
  const assetRes = await env.ASSETS.fetch(request);
  if (assetRes.status === 404 && (request.method === 'GET' || request.method === 'HEAD')) {
    const lastSeg = pathname.slice(pathname.lastIndexOf('/') + 1);
    const looksLikeFile = lastSeg.includes('.') || pathname.startsWith('/assets/');
    if (!looksLikeFile && !hasPathTraversal(pathname)) {
      await assetRes.body?.cancel().catch(() => {});
      const spaRes = await env.ASSETS.fetch(new Request(new URL('/', request.url), request));
      return withNoCacheHtml(spaRes);
    }
  }
  return withNoCacheHtml(assetRes);
}
