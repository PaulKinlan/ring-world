// M4 shared-world Echo-Stones HTTP routes (`apps/collector/src/routes/echo-stones.ts`, Refs #193):
//   - `PUT  /_/w/:ringKey/echo-stones/audio` -> `201` `{ ok, audioKey, byteLength, contentType, storage, duplicate }`
//   - `GET  /_/w/:ringKey/echo-stones/audio/:audioKey` -> `200` binary audio (`nosniff`, `immutable`)
//   - `POST /_/w/:ringKey/echo-stones` -> `201` (`200` idempotent replay, `409` conflict, `403` protected_zone, `400`, `429`)
//   - `GET  /_/w/:ringKey/echo-stones/:rs/:ru?since=&limit=&viewerId=&hideAgents=1` -> `200` `no-store`
//   - `POST /_/w/:ringKey/echo-stones/:objectId/report` -> `200` `{ ok, reported, duplicate, reportCount, hiddenForReporter, hiddenGlobally }`
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  HourlyEchoRateLimiter,
  placeEchoStone,
  queryRegionEchoStones,
  readEchoAudio,
  reportEchoStone,
  storeEchoAudio,
} from '../echo-stones/store.ts';
import {
  ECHO_STONE_MAX_AUDIO_BYTES,
  ECHO_STONE_MAX_BODY_BYTES,
  ECHO_STONE_PROTECTED_ZONE_M,
  type ProtectedZoneAnchor,
  parseAuthorId,
  parseEchoAudioKey,
  parseEchoObjectId,
  parseRegionCoord,
  parseRingKey,
} from '../echo-stones/validate.ts';
import type { Env } from '../env.ts';
import {
  json,
  methodNotAllowed,
  parseRequestUrl,
  readLimited,
  readLimitedBytes,
  TooLarge,
} from '../lib/body.ts';
import { checkDualRateLimit, clientIpRateKey, hourlyQuota } from '../lib/rate-limit.ts';
import { WORLD_ENDPOINT_PREFIX } from './world.ts';
import type { WorldAuthorKind } from './world-validate.ts';

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;
const MAX_RING_CIRCUMFERENCE_CACHE = 32;
const IMMUTABLE_AUDIO_CACHE = 'public, max-age=31536000, immutable';

/** Isolate-scoped hourly Echo-Stone placement quota (`12/hr` human, `4/hr` agent) + IP cap (`48/hr`). */
const defaultPlaceLimiter = new HourlyEchoRateLimiter();
const defaultPlaceIpLimiter = new HourlyEchoRateLimiter(48, 48);

/** Isolate-scoped hourly Echo-Stone audio upload quota (`12/hr` human, `4/hr` agent) + IP cap (`48/hr`). */
const defaultAudioLimiter = new HourlyEchoRateLimiter();
const defaultAudioIpLimiter = new HourlyEchoRateLimiter(48, 48);

/** Isolate-scoped hourly Echo-Stone moderation report quota (`24/hr` human, `8/hr` agent) + IP cap (`48/hr`). */
const defaultReportLimiter = new HourlyEchoRateLimiter(24, 8);
const defaultReportIpLimiter = new HourlyEchoRateLimiter(48, 48);

/** Default 35 m protected spawn anchor at ring origin `(ts0: 0, s: 0, u: 0)`. */
export const DEFAULT_ECHO_SPAWN_ZONE: ProtectedZoneAnchor = Object.freeze({
  id: 'spawn-origin',
  kind: 'spawn',
  pos: Object.freeze({ ts0: 0, s: 0, u: 0, h: 0 }),
  radiusM: ECHO_STONE_PROTECTED_ZONE_M,
});

const DEFAULT_PROTECTED_ZONES: readonly ProtectedZoneAnchor[] = Object.freeze([
  DEFAULT_ECHO_SPAWN_ZONE,
]);

const ringCircumferenceCache = new Map<string, number>();

export interface EchoStonesHandlerOptions {
  readonly circumferenceM?: number;
  readonly protectedZones?: readonly ProtectedZoneAnchor[];
  readonly limiter?: HourlyEchoRateLimiter;
  readonly ipLimiter?: HourlyEchoRateLimiter;
  readonly audioLimiter?: HourlyEchoRateLimiter;
  readonly audioIpLimiter?: HourlyEchoRateLimiter;
  readonly reportLimiter?: HourlyEchoRateLimiter;
  readonly reportIpLimiter?: HourlyEchoRateLimiter;
  readonly now?: () => number;
}

function worldDb(env: Env): D1Database {
  return env.WORLD_DB ?? env.OBS_DB;
}

function noStoreJson(body: unknown, status = 200): Response {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

function parseNonNegSafeInt(raw: string | null, fallback: number): number | null {
  if (raw === null || raw.trim() === '') return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function resolveRingCircumferenceM(ringKey: string): number {
  const cached = ringCircumferenceCache.get(ringKey);
  if (cached !== undefined) {
    ringCircumferenceCache.delete(ringKey);
    ringCircumferenceCache.set(ringKey, cached);
    return cached;
  }
  const preset = Object.hasOwn(presets, ringKey) ? presets[ringKey] : undefined;
  const { spec } = ringSpecFromName(ringKey, preset);
  const c =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 262_144;
  if (ringCircumferenceCache.size >= MAX_RING_CIRCUMFERENCE_CACHE) {
    const oldest = ringCircumferenceCache.keys().next().value;
    if (oldest !== undefined) ringCircumferenceCache.delete(oldest);
  }
  ringCircumferenceCache.set(ringKey, c);
  return c;
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed/i.test(msg);
}

/** True when `pathname` targets `/_/w/:ringKey/echo-stones` or a subpath beneath it. */
export function isEchoStonesPath(pathname: string): boolean {
  if (typeof pathname !== 'string' || !pathname.startsWith(WORLD_ENDPOINT_PREFIX)) {
    return false;
  }
  const rest = pathname.slice(WORLD_ENDPOINT_PREFIX.length);
  const segs = rest.split('/');
  return segs.length >= 2 && segs[0] !== '' && segs[1] === 'echo-stones';
}

function resolveAudioUploader(
  request: Request,
  ipKey: string,
): { id: string; kind: WorldAuthorKind } {
  const headerAuthor = parseAuthorId(request.headers.get('X-Arcward-Author-Id'));
  const rawKind = (request.headers.get('X-Arcward-Author-Kind') ?? '').trim().toLowerCase();
  const kind: WorldAuthorKind =
    rawKind === 'agent' || headerAuthor?.toLowerCase().startsWith('agent:') ? 'agent' : 'human';
  if (headerAuthor) return { id: `author:${headerAuthor}`, kind };
  return { id: `anon:${ipKey}`, kind };
}

async function handleAudioPut(
  request: Request,
  env: Env,
  opts: EchoStonesHandlerOptions,
): Promise<Response> {
  // Check Content-Type up front so non-audio uploads get 415 without consuming rate limits.
  const baseCt = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (baseCt !== 'audio/ogg' && baseCt !== 'audio/webm') {
    return noStoreJson(
      {
        ok: false,
        code: 'unsupported_media_type',
        error: 'Content-Type must be audio/ogg or audio/webm',
      },
      415,
    );
  }

  let bytes: Uint8Array;
  try {
    bytes = await readLimitedBytes(request, ECHO_STONE_MAX_AUDIO_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) {
      return noStoreJson(
        {
          ok: false,
          code: 'payload_too_large',
          error: `audio clip exceeds ${ECHO_STONE_MAX_AUDIO_BYTES} bytes (128 KiB)`,
        },
        413,
      );
    }
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid body' }, 400);
  }

  const idLimiter = opts.audioLimiter ?? defaultAudioLimiter;
  const ipLimiter = opts.audioIpLimiter ?? defaultAudioIpLimiter;
  const nowMs = Math.floor((opts.now ?? Date.now)());
  const ipKey = clientIpRateKey(request);
  const uploader = resolveAudioUploader(request, ipKey);
  const rl = await checkDualRateLimit({
    identityMemory: hourlyQuota(idLimiter, uploader.id, uploader.kind, nowMs),
    ipMemory: hourlyQuota(ipLimiter, ipKey, uploader.kind, nowMs),
    identityBinding: { binding: env.RL_WORLD_WRITE_ID, key: `echo-audio:id:${uploader.id}` },
    ipBinding: { binding: env.RL_WORLD_WRITE_IP, key: `echo-audio:ip:${ipKey}` },
  });
  if (!rl.allowed) {
    const usedLimiter = rl.scope === 'ip' ? ipLimiter : idLimiter;
    return noStoreJson(
      {
        ok: false,
        code: 'rate_limited',
        error: `hourly audio upload limit (${usedLimiter.limitFor(uploader.kind)}/hr) exceeded`,
      },
      429,
    );
  }

  const result = await storeEchoAudio(
    worldDb(env),
    env.ECHO_AUDIO_BUCKET,
    request.headers.get('Content-Type'),
    bytes,
    opts.now ? { now: opts.now } : {},
  );

  if (!result.ok) {
    return noStoreJson({ ok: false, code: result.code, error: result.error }, result.status);
  }

  return noStoreJson(
    {
      ok: true,
      audioKey: result.audioKey,
      byteLength: result.byteLength,
      contentType: result.contentType,
      storage: result.storage,
      duplicate: result.duplicate,
    },
    201,
  );
}

async function handleAudioGet(request: Request, rawAudioKey: string, env: Env): Promise<Response> {
  const audioKey = parseEchoAudioKey(rawAudioKey);
  if (!audioKey) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid audioKey' }, 400);
  }
  const found = await readEchoAudio(worldDb(env), env.ECHO_AUDIO_BUCKET, audioKey);
  if (!found) {
    return noStoreJson({ ok: false, code: 'not_found', error: 'audio clip not found' }, 404);
  }
  const bodyBytes = new Uint8Array(found.bytes.byteLength);
  bodyBytes.set(found.bytes);
  return new Response(request.method === 'HEAD' ? null : bodyBytes, {
    status: 200,
    headers: {
      'Content-Type': found.contentType,
      'Content-Length': String(found.byteLength),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': IMMUTABLE_AUDIO_CACHE,
    },
  });
}

async function handleStonePost(
  request: Request,
  ringKey: string,
  env: Env,
  opts: EchoStonesHandlerOptions,
): Promise<Response> {
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') {
    return noStoreJson(
      { ok: false, code: 'unsupported_media_type', error: 'unsupported content type' },
      415,
    );
  }

  let text: string;
  try {
    text = await readLimited(request, ECHO_STONE_MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) {
      return noStoreJson(
        { ok: false, code: 'payload_too_large', error: 'echo-stone body over 16 KB' },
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

  const circumferenceM = opts.circumferenceM ?? resolveRingCircumferenceM(ringKey);
  const protectedZones = opts.protectedZones ?? DEFAULT_PROTECTED_ZONES;
  const limiter = opts.limiter ?? defaultPlaceLimiter;
  const ipLimiter = opts.ipLimiter ?? defaultPlaceIpLimiter;

  let result: Awaited<ReturnType<typeof placeEchoStone>>;
  try {
    result = await placeEchoStone(worldDb(env), ringKey, raw, {
      circumferenceM,
      protectedZones,
      limiter,
      ipLimiter,
      identityBinding: env.RL_WORLD_WRITE_ID,
      ipBinding: env.RL_WORLD_WRITE_IP,
      ipKey: clientIpRateKey(request),
      ...(opts.now ? { now: opts.now } : {}),
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return noStoreJson(
        { ok: false, code: 'conflict', error: 'concurrent objectId conflict' },
        409,
      );
    }
    throw err;
  }

  if (!result.ok) {
    return noStoreJson({ ok: false, code: result.code, error: result.error }, result.status);
  }

  return noStoreJson(
    {
      ok: true,
      duplicate: result.duplicate,
      seq: result.seq,
      stone: result.stone,
    },
    result.duplicate ? 200 : 201,
  );
}

async function handleRegionGet(
  url: URL,
  ringKey: string,
  rs: number,
  ru: number,
  env: Env,
): Promise<Response> {
  const since = parseNonNegSafeInt(url.searchParams.get('since'), 0);
  if (since === null) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid since parameter' }, 400);
  }
  const rawLimit = parseNonNegSafeInt(url.searchParams.get('limit'), DEFAULT_LIMIT);
  if (rawLimit === null) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid limit parameter' }, 400);
  }
  const limit = Math.max(1, Math.min(MAX_LIMIT, rawLimit));

  const rawViewerId = url.searchParams.get('viewerId');
  let viewerId: string | null = null;
  if (rawViewerId !== null && rawViewerId.trim() !== '') {
    viewerId = parseAuthorId(rawViewerId);
    if (!viewerId) {
      return noStoreJson(
        { ok: false, code: 'invalid_input', error: 'invalid viewerId parameter' },
        400,
      );
    }
  }

  const hideAgentsParam = (url.searchParams.get('hideAgents') ?? '').trim().toLowerCase();
  const hideAgents = hideAgentsParam === '1' || hideAgentsParam === 'true';

  const result = await queryRegionEchoStones(worldDb(env), ringKey, rs, ru, {
    since,
    limit,
    viewerId,
    hideAgents,
  });

  return noStoreJson({
    ringKey,
    rs,
    ru,
    since,
    nextSeq: result.nextSeq,
    stones: result.stones,
  });
}

async function handleReportPost(
  request: Request,
  ringKey: string,
  rawObjectId: string,
  env: Env,
  opts: EchoStonesHandlerOptions,
): Promise<Response> {
  const objectId = parseEchoObjectId(rawObjectId);
  if (!objectId) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid objectId' }, 400);
  }
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') {
    return noStoreJson(
      { ok: false, code: 'unsupported_media_type', error: 'unsupported content type' },
      415,
    );
  }

  let text: string;
  try {
    text = await readLimited(request, ECHO_STONE_MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) {
      return noStoreJson(
        { ok: false, code: 'payload_too_large', error: 'report body over 16 KB' },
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

  const result = await reportEchoStone(worldDb(env), ringKey, objectId, raw, {
    limiter: opts.reportLimiter ?? defaultReportLimiter,
    ipLimiter: opts.reportIpLimiter ?? defaultReportIpLimiter,
    identityBinding: env.RL_WORLD_WRITE_ID,
    ipBinding: env.RL_WORLD_WRITE_IP,
    ipKey: clientIpRateKey(request),
    ...(opts.now ? { now: opts.now } : {}),
  });
  if (!result.ok) {
    return noStoreJson({ ok: false, code: result.code, error: result.error }, result.status);
  }

  return noStoreJson({
    ok: true,
    reported: result.reported,
    duplicate: result.duplicate,
    reportCount: result.reportCount,
    hiddenForReporter: result.hiddenForReporter,
    hiddenGlobally: result.hiddenGlobally,
  });
}

/**
 * Routes M4 shared-world Echo-Stones endpoints under `/_/w/:ringKey/echo-stones`:
 * - `PUT  /_/w/:ringKey/echo-stones/audio`
 * - `GET  /_/w/:ringKey/echo-stones/audio/:audioKey`
 * - `POST /_/w/:ringKey/echo-stones`
 * - `GET  /_/w/:ringKey/echo-stones/:rs/:ru`
 * - `POST /_/w/:ringKey/echo-stones/:objectId/report`
 */
export async function handleEchoStones(
  request: Request,
  env: Env,
  opts: EchoStonesHandlerOptions = {},
): Promise<Response> {
  if (!request || !env) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid request' }, 400);
  }

  const url = parseRequestUrl(request);
  if (!url) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid url' }, 400);
  }

  const rest = url.pathname.slice(WORLD_ENDPOINT_PREFIX.length);
  const segs = rest.split('/');
  if (segs.length < 2 || segs[1] !== 'echo-stones') {
    return noStoreJson({ ok: false, code: 'not_found', error: 'not found' }, 404);
  }

  const ringKey = parseRingKey(segs[0]);
  if (!ringKey) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid ringKey' }, 400);
  }

  // `POST /_/w/:ringKey/echo-stones`
  if (segs.length === 2) {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    return handleStonePost(request, ringKey, env, opts);
  }

  // `PUT /_/w/:ringKey/echo-stones/audio`
  if (segs.length === 3 && segs[2] === 'audio') {
    if (request.method !== 'PUT') return methodNotAllowed('PUT');
    return handleAudioPut(request, env, opts);
  }

  // `GET /_/w/:ringKey/echo-stones/audio/:audioKey`
  if (segs.length === 4 && segs[2] === 'audio') {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return methodNotAllowed('GET, HEAD');
    }
    let decodedKey: string;
    try {
      decodedKey = decodeURIComponent(segs[3] ?? '');
    } catch {
      return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid audioKey' }, 400);
    }
    return handleAudioGet(request, decodedKey, env);
  }

  // `POST /_/w/:ringKey/echo-stones/:objectId/report`
  if (segs.length === 4 && segs[3] === 'report') {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    let decodedId: string;
    try {
      decodedId = decodeURIComponent(segs[2] ?? '');
    } catch {
      return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid objectId' }, 400);
    }
    return handleReportPost(request, ringKey, decodedId, env, opts);
  }

  // `GET /_/w/:ringKey/echo-stones/:rs/:ru`
  if (segs.length === 4) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return methodNotAllowed('GET, HEAD');
    }
    const rs = parseRegionCoord(segs[2]);
    const ru = parseRegionCoord(segs[3]);
    if (rs === null || ru === null) {
      return noStoreJson(
        { ok: false, code: 'invalid_input', error: 'invalid region coordinates' },
        400,
      );
    }
    const res = await handleRegionGet(url, ringKey, rs, ru, env);
    if (request.method === 'HEAD') {
      return new Response(null, { status: res.status, headers: res.headers });
    }
    return res;
  }

  return noStoreJson({ ok: false, code: 'not_found', error: 'not found' }, 404);
}
