// Public static asset helpers for HTML pages, data feeds, and OG image probes in `router.ts`.
import type { Env } from './env.ts';
import { json, methodNotAllowed } from './lib/body.ts';

const PUBLIC_FEED_CACHE_CONTROL = 'public, max-age=300';

// Each page answers with and without a trailing slash; /legal/* is #5899.
// Fetch `${p}/` first to hit Wrangler Static Assets directly in 1 round-trip without 307 redirects.
export const PUBLIC_HTML_PAGES = new Map<string, readonly [primary: string, fallback: string]>(
  ['/changelog', '/benchmarks', '/legal/privacy', '/legal/terms'].flatMap((p) => {
    const pair = [`${p}/`, `${p}/index.html`] as const;
    return [
      [p, pair],
      [`${p}/`, pair],
    ];
  }),
);

export const PUBLIC_STATIC_DATA = new Map<string, string>([
  ['/changelog.xml', 'application/rss+xml; charset=utf-8'],
  ['/changelog.json', 'application/json; charset=utf-8'],
  ['/benchmarks/data.json', 'application/json; charset=utf-8'],
]);

const ogStaticExistsCache = new WeakMap<Fetcher, Map<string, boolean>>();

/** Checks once per `env.ASSETS` Fetcher whether a static `/og/*.jpg` asset exists. */
export async function probeStaticOgAsset(
  imagePath: string,
  origin: string,
  env: Env,
): Promise<boolean> {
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

/** Serves standalone static public HTML pages (`/benchmarks`, `/changelog`, `/legal/*`). */
export async function handlePublicHtmlPage(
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
    if (!out.headers.has('Content-Type')) {
      out.headers.set('Content-Type', 'text/html; charset=utf-8');
    }
    out.headers.set('Cache-Control', 'no-cache, no-transform');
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

/** Serves public static XML/JSON feeds (`/changelog.xml`, `/changelog.json`, `/benchmarks/data.json`). */
export async function handlePublicStaticData(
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
