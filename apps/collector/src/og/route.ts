// Worker route handler for deterministic public Open Graph preview cards (`/_/og/card.png`, #175).
import type { Env } from '../env.ts';
import { getEdgeCache, matchEdgeCacheResponse, putEdgeCacheResponse } from '../lib/edge-cache.ts';
import { isHiddenRingName, moderationDb } from '../lib/hidden-names.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import { type OgRenderParams, parseCardParams, renderOgCardPng } from './render-png.ts';

export const OG_CARD_ENDPOINT = '/_/og/card.png';

const cardRenders = new RateLimiter(60, 1);
const CARD_CACHE_CONTROL = 'public, max-age=86400, immutable';

/** Canonical cache-key URL built strictly from sanitized `OgRenderParams` (ignores tracking params & query order). */
export function canonicalOgCardUrl(origin: string, params: OgRenderParams): string {
  const starHex = params.starRgb.map((c) => c.toString(16).padStart(2, '0')).join('');
  const sp = new URLSearchParams({
    c: params.ringClass,
    t: String(params.t),
    rad: String(params.radiusKm),
    w: String(params.widthKm),
    star: starHex,
    atmo: String(params.atmosphereDensity),
    ocean: String(params.oceanFraction),
    seed: (params.seed >>> 0).toString(16).padStart(8, '0'),
  });
  if (params.verifiedTitle) {
    sp.set('v', params.verifiedTitle);
  }
  return new URL(`${OG_CARD_ENDPOINT}?${sp.toString()}`, origin).href;
}

/** Handles `GET` and `HEAD` requests to `/_/og/card.png` with canonical edge caching and strict 405 checks. */
export async function handleOgCard(
  request: Request,
  env?: Partial<Pick<Env, 'WORLD_DB' | 'OBS_DB' | 'RL_MCP_READ_IP'>> | null,
): Promise<Response> {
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

  let params = parseCardParams(url.searchParams);
  const nameMasked =
    params.verifiedTitle !== null &&
    (await isHiddenRingName(moderationDb(env), params.verifiedTitle));
  if (nameMasked) {
    params = { ...params, verifiedTitle: null };
  }

  const cache = nameMasked ? null : getEdgeCache();
  const cacheKey = cache
    ? new Request(canonicalOgCardUrl(url.origin, params), { method: 'GET' })
    : null;
  const cached = await matchEdgeCacheResponse(cache, cacheKey, request);
  if (cached) return cached;

  const ip = clientIpRateKey(request);
  const quota = await checkDualRateLimit({
    ipMemory: tokenBucketQuota(cardRenders, ip, Date.now()),
    ipBinding: { binding: env?.RL_MCP_READ_IP, key: `og-card:${ip}` },
  });
  if (!quota.allowed) {
    return new Response(null, {
      status: 429,
      headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' },
    });
  }
  const png = await renderOgCardPng(params);

  const headers = {
    'Content-Type': 'image/png',
    'Content-Length': String(png.byteLength),
    'Cache-Control': nameMasked ? 'no-store' : CARD_CACHE_CONTROL,
    'X-Content-Type-Options': 'nosniff',
  };

  if (request.method === 'HEAD') {
    await putEdgeCacheResponse(
      cache,
      cacheKey,
      new Response(png as Uint8Array<ArrayBuffer>, { status: 200, headers }),
    );
    return new Response(null, { status: 200, headers });
  }

  const response = new Response(png as Uint8Array<ArrayBuffer>, { status: 200, headers });
  await putEdgeCacheResponse(cache, cacheKey, response.clone());
  return response;
}
