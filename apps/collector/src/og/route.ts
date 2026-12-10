// Worker route handler for deterministic public Open Graph preview cards (`/_/og/card.png`, #175).
import { parseCardParams, renderOgCardPng } from './render-png.ts';

export const OG_CARD_ENDPOINT = '/_/og/card.png';

const CARD_CACHE_CONTROL = 'public, max-age=86400, immutable';

function getEdgeCache(): Cache | null {
  try {
    const cacheStorage = (globalThis as { caches?: CacheStorage & { default?: Cache } }).caches;
    return cacheStorage?.default ?? null;
  } catch {
    return null;
  }
}

/** Handles `GET` and `HEAD` requests to `/_/og/card.png` with edge caching and strict 405 checks. */
export async function handleOgCard(request: Request): Promise<Response> {
  if (!request || typeof request.url !== 'string') {
    return new Response(JSON.stringify({ error: 'invalid request' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'method not allowed' }), {
      status: 405,
      headers: {
        Allow: 'GET, HEAD',
        'Content-Type': 'application/json; charset=utf-8',
      },
    });
  }

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return new Response(JSON.stringify({ error: 'invalid url' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  const cache = getEdgeCache();
  const cacheKey = request.method === 'GET' ? new Request(url.href, { method: 'GET' }) : null;
  if (cache && cacheKey) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    } catch {
      // Cache lookup failures must never break card generation.
    }
  }

  const params = parseCardParams(url.searchParams);
  const png = await renderOgCardPng(params);

  const headers = {
    'Content-Type': 'image/png',
    'Content-Length': String(png.byteLength),
    'Cache-Control': CARD_CACHE_CONTROL,
    'X-Content-Type-Options': 'nosniff',
  };

  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  const response = new Response(png as Uint8Array<ArrayBuffer>, { status: 200, headers });
  if (cache && cacheKey) {
    try {
      await cache.put(cacheKey, response.clone());
    } catch {
      // Ignore cache write errors in tests or quota-constrained environments.
    }
  }
  return response;
}
