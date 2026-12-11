// HTTP handler for `/r/:ring/fires` and `/r/:ring/fires/:id/feed` (design 52, #4927).
//   - `GET / HEAD /r/:ring/fires` -> `200` `{ ok, ringKey, serverTimeS, fires }` (`public, max-age=60`, zero player ids)
//   - `POST /r/:ring/fires` -> `201` `{ ok, fire }` (strict `{ pos }` only, S2 dual rate limits, `no-store`)
//   - `POST /r/:ring/fires/:id/feed` -> `200` `{ ok, fire }` (`no-store`, S2 dual rate limits)
import { ringKey as computeRingKey, presets, ringSpecFromName } from '@arcward/ringspec';
import type { Env } from '../env.ts';
import { json, methodNotAllowed, parseRequestUrl, readLimited, TooLarge } from '../lib/body.ts';
import { clientIpRateKey } from '../lib/rate-limit.ts';
import {
  feedSharedSignalFire,
  HourlyFireRateLimiter,
  lightSharedSignalFire,
  listAlightSharedSignalFires,
  type SignalFireAuthor,
} from './store.ts';
import {
  checkSignalFireFeedBody,
  parseSignalFireAuthorId,
  parseSignalFiresPath,
  SIGNAL_FIRES_LIST_CACHE_S,
  SIGNAL_FIRES_MAX_POST_BYTES,
  type SignalFireRingBounds,
} from './validate.ts';

const MAX_RING_BOUNDS_CACHE = 32;
const defaultFireLimiter = new HourlyFireRateLimiter();
const defaultFireIpLimiter = new HourlyFireRateLimiter(96, 96);
const ringBoundsCache = new Map<string, SignalFireRingBounds>();

export interface SignalFiresHandlerOptions {
  readonly ringBounds?: SignalFireRingBounds;
  readonly limiter?: HourlyFireRateLimiter;
  readonly ipLimiter?: HourlyFireRateLimiter;
  readonly nowMs?: () => number;
  readonly generateId?: () => string;
}

function worldDb(env: Env): D1Database {
  return env.WORLD_DB ?? env.OBS_DB;
}

function noStoreJson(body: unknown, status = 200): Response {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

function resolveRingBounds(key: string): SignalFireRingBounds {
  const cached = ringBoundsCache.get(key);
  if (cached) {
    ringBoundsCache.delete(key);
    ringBoundsCache.set(key, cached);
    return cached;
  }
  let matchedPreset = Object.hasOwn(presets, key) ? presets[key] : undefined;
  let spec = ringSpecFromName(key, matchedPreset).spec;
  if (!matchedPreset) {
    for (const [name, preset] of Object.entries(presets)) {
      const candidate = ringSpecFromName(name, preset).spec;
      if (computeRingKey(candidate).toLowerCase() === key) {
        matchedPreset = preset;
        spec = candidate;
        break;
      }
    }
  }
  const bounds: SignalFireRingBounds = {
    circumferenceM:
      Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
        ? spec.circumferenceM
        : 262_144,
    widthM: Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM : 16_000,
  };
  if (ringBoundsCache.size >= MAX_RING_BOUNDS_CACHE) {
    const oldest = ringBoundsCache.keys().next().value;
    if (oldest !== undefined) ringBoundsCache.delete(oldest);
  }
  ringBoundsCache.set(key, bounds);
  return bounds;
}

function resolveRequestAuthor(
  request: Request,
  ipKey: string,
): { ok: true; author: SignalFireAuthor } | { ok: false; error: string } {
  const headerRaw =
    request.headers.get('X-Arcward-Player-Id') ?? request.headers.get('X-Arcward-Author-Id');
  if (headerRaw === null) {
    return { ok: true, author: { id: `anon:${ipKey}`, kind: 'human' } };
  }
  const parsed = parseSignalFireAuthorId(headerRaw);
  if (!parsed) {
    return { ok: false, error: 'invalid author header' };
  }
  return { ok: true, author: { id: `author:${parsed.id}`, kind: parsed.kind } };
}

export async function handleSignalFires(
  request: Request,
  env: Env,
  opts: SignalFiresHandlerOptions = {},
): Promise<Response> {
  const parsedUrl = parseRequestUrl(request);
  if (!parsedUrl) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid url' }, 400);
  }

  const target = parseSignalFiresPath(parsedUrl.pathname);
  if (!target) {
    return noStoreJson({ ok: false, code: 'not_found', error: 'not found' }, 404);
  }

  const db = worldDb(env);
  const limiter = opts.limiter ?? defaultFireLimiter;
  const ipLimiter = opts.ipLimiter ?? defaultFireIpLimiter;
  const nowMs = opts.nowMs ?? Date.now;

  if (target.kind === 'collection') {
    if (request.method === 'GET' || request.method === 'HEAD') {
      const nowS = Math.floor(nowMs() / 1000);
      const fires = await listAlightSharedSignalFires(db, target.ringKey, nowS);
      const cacheControl = `public, max-age=${SIGNAL_FIRES_LIST_CACHE_S}`;
      if (request.method === 'HEAD') {
        const res = new Response(null, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': cacheControl,
          },
        });
        return res;
      }
      const res = json({ ok: true, ringKey: target.ringKey, serverTimeS: nowS, fires }, 200);
      res.headers.set('Cache-Control', cacheControl);
      return res;
    }

    if (request.method !== 'POST') {
      return methodNotAllowed('GET, HEAD, POST');
    }

    const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
    if (ct !== 'application/json') {
      return noStoreJson(
        {
          ok: false,
          code: 'unsupported_media_type',
          error: 'Content-Type must be application/json',
        },
        415,
      );
    }

    const ipKey = clientIpRateKey(request);
    const resolvedAuthor = resolveRequestAuthor(request, ipKey);
    if (!resolvedAuthor.ok) {
      return noStoreJson({ ok: false, code: 'invalid_input', error: resolvedAuthor.error }, 400);
    }

    let text: string;
    try {
      text = await readLimited(request, SIGNAL_FIRES_MAX_POST_BYTES);
    } catch (err) {
      if (err instanceof TooLarge) {
        return noStoreJson(
          { ok: false, code: 'payload_too_large', error: 'signal fire body exceeds 4 KiB' },
          413,
        );
      }
      return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid body' }, 400);
    }

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return noStoreJson({ ok: false, code: 'invalid_input', error: 'body is not JSON' }, 400);
    }

    const result = await lightSharedSignalFire(db, target.ringKey, resolvedAuthor.author, raw, {
      ring: opts.ringBounds ?? resolveRingBounds(target.ringKey),
      limiter,
      ipLimiter,
      identityBinding: env.RL_WORLD_WRITE_ID,
      ipBinding: env.RL_WORLD_WRITE_IP,
      ipKey,
      nowMs,
      ...(opts.generateId ? { generateId: opts.generateId } : {}),
    });

    if (!result.ok) {
      return noStoreJson({ ok: false, code: result.code, error: result.error }, result.status);
    }
    return noStoreJson({ ok: true, fire: result.fire }, 201);
  }

  // `POST /r/:ring/fires/:id/feed`
  if (request.method !== 'POST') {
    return methodNotAllowed('POST');
  }

  const ipKey = clientIpRateKey(request);
  const resolvedAuthor = resolveRequestAuthor(request, ipKey);
  if (!resolvedAuthor.ok) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: resolvedAuthor.error }, 400);
  }

  let feedText: string;
  try {
    feedText = await readLimited(request, SIGNAL_FIRES_MAX_POST_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) {
      return noStoreJson(
        { ok: false, code: 'payload_too_large', error: 'feed body exceeds 4 KiB' },
        413,
      );
    }
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid body' }, 400);
  }

  if (feedText.trim() !== '') {
    const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
    if (ct !== 'application/json') {
      return noStoreJson(
        {
          ok: false,
          code: 'unsupported_media_type',
          error: 'Content-Type must be application/json',
        },
        415,
      );
    }
  }

  const feedCheck = checkSignalFireFeedBody(feedText);
  if (!feedCheck.ok) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: feedCheck.error }, 400);
  }

  const feedResult = await feedSharedSignalFire(
    db,
    target.ringKey,
    target.fireId,
    resolvedAuthor.author,
    {
      limiter,
      ipLimiter,
      identityBinding: env.RL_WORLD_WRITE_ID,
      ipBinding: env.RL_WORLD_WRITE_IP,
      ipKey,
      nowMs,
    },
  );
  if (!feedResult.ok) {
    return noStoreJson(
      { ok: false, code: feedResult.code, error: feedResult.error },
      feedResult.status,
    );
  }
  return noStoreJson({ ok: true, fire: feedResult.fire }, 200);
}
