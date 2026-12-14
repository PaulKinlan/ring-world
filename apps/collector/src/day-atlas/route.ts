// HTTP route handlers for Ring of the Day shared atlas (`apps/collector/src/day-atlas/route.ts`, #4922):
//   - `GET/HEAD /day/:date/atlas` -> `200` compact JSON (`immutable` forever when frozen; bounded short cache today; `404` future)
//   - `POST     /day/:date/survey` -> `201` (`200` duplicate, `400` unknown id / extra field, `401` tampered cookie, `404` future, `409` frozen, `429` rate limit)
//   - `POST     /day/:date/postcard` -> `201` (`200` duplicate, `400` bad image/sector, `401`, `404` future, `409` frozen/full, `413`, `415`, `429`)
//   - `GET/HEAD /day/:date/postcard/:postcardId` -> `200` immutable binary image (`nosniff`, `sandbox` CSP)
import { msUntilNextDay } from '@arcward/address';
import type { Env } from '../env.ts';
import {
  json,
  methodNotAllowed,
  parseRequestUrl,
  readLimited,
  readLimitedBytes,
  TooLarge,
} from '../lib/body.ts';
import { maskHiddenDayAtlas } from '../lib/hidden-names.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  HourlyQuotaLimiter,
  hourlyQuota,
} from '../lib/rate-limit.ts';
import { hashIdentityForDay, resolveServerIdentity } from './identity.ts';
import { parseDayAtlasPath } from './path.ts';
import {
  classifyDayDate,
  parseDayDate,
  resolveDailyRingRuntime,
  validateFeatureForRingSector,
  validateSectorForRing,
} from './ring.ts';
import { offerDayPostcard, readDayAtlas, readDayPostcard, recordDaySurvey } from './store.ts';
import {
  DAY_POSTCARD_MAX_BYTES,
  DAY_SURVEY_MAX_BODY_BYTES,
  parsePostcardContentType,
  parsePostcardId,
  parseSurveyEnvelope,
} from './validate.ts';

const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const LIVE_ATLAS_MAX_AGE_S = 15;

/** Isolate-scoped hourly survey quotas (`120/hr` per identity, `360/hr` per IP). */
const defaultSurveyLimiter = new HourlyQuotaLimiter(120, 60);
const defaultSurveyIpLimiter = new HourlyQuotaLimiter(360, 360);

/** Isolate-scoped hourly postcard upload quotas (`12/hr` per identity, `48/hr` per IP). */
const defaultPostcardLimiter = new HourlyQuotaLimiter(12, 6);
const defaultPostcardIpLimiter = new HourlyQuotaLimiter(48, 48);

export interface DayAtlasHandlerOptions {
  readonly now?: () => number;
  readonly surveyLimiter?: HourlyQuotaLimiter;
  readonly surveyIpLimiter?: HourlyQuotaLimiter;
  readonly postcardLimiter?: HourlyQuotaLimiter;
  readonly postcardIpLimiter?: HourlyQuotaLimiter;
}

function atlasDb(env: Env): D1Database {
  return env.WORLD_DB ?? env.OBS_DB;
}

function noStoreJson(body: unknown, status = 200, setCookie: string | null = null): Response {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  if (setCookie) res.headers.append('Set-Cookie', setCookie);
  return res;
}

function liveCacheControl(nowMs: number): string {
  const secsLeft = Math.max(1, Math.floor(msUntilNextDay(nowMs) / 1000));
  const maxAge = Math.min(LIVE_ATLAS_MAX_AGE_S, secsLeft);
  return `public, max-age=${maxAge}`;
}

function matchesEtag(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  for (const raw of ifNoneMatch.split(',')) {
    const token = raw.trim();
    if (token === '*' || token === etag || token === `W/${etag}`) return true;
  }
  return false;
}

async function handleAtlasGet(
  request: Request,
  rawDate: string,
  env: Env,
  nowMs: number,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD');
  }
  const parsed = parseDayDate(rawDate);
  if (!parsed) {
    return noStoreJson(
      { ok: false, code: 'invalid_date', error: 'date must be a real yyyy-mm-dd UTC date' },
      400,
    );
  }

  const db = atlasDb(env);
  const res = await readDayAtlas(db, parsed.date, parsed.dayNum, nowMs);
  if (!res.ok) {
    return noStoreJson({ ok: false, code: res.code, error: res.error }, res.status);
  }
  const { masked, document } = await maskHiddenDayAtlas(db, parsed.date, res.document);

  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });

  if (masked) {
    headers.set('Cache-Control', 'no-store');
  } else if (res.frozen) {
    const etag = `"day-atlas-${parsed.date}-v1"`;
    headers.set('Cache-Control', IMMUTABLE_CACHE_CONTROL);
    headers.set('ETag', etag);
    if (matchesEtag(request.headers.get('If-None-Match'), etag)) {
      return new Response(null, { status: 304, headers });
    }
  } else {
    headers.set('Cache-Control', liveCacheControl(nowMs));
  }

  const body = request.method === 'HEAD' ? null : JSON.stringify(document);
  return new Response(body, { status: 200, headers });
}

async function handleSurveyPost(
  request: Request,
  rawDate: string,
  env: Env,
  opts: DayAtlasHandlerOptions,
  nowMs: number,
): Promise<Response> {
  if (request.method !== 'POST') {
    return methodNotAllowed('POST');
  }
  const parsed = parseDayDate(rawDate);
  if (!parsed) {
    return noStoreJson(
      { ok: false, code: 'invalid_date', error: 'date must be a real yyyy-mm-dd UTC date' },
      400,
    );
  }

  const rel = classifyDayDate(parsed.dayNum, nowMs);
  if (rel === 'future') {
    return noStoreJson({ ok: false, code: 'future_day', error: 'day is not here yet' }, 404);
  }
  if (rel === 'past') {
    return noStoreJson({ ok: false, code: 'day_frozen', error: 'day atlas is frozen' }, 409);
  }

  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') {
    return noStoreJson(
      { ok: false, code: 'unsupported_media_type', error: 'Content-Type must be application/json' },
      415,
    );
  }

  let text: string;
  try {
    text = await readLimited(request, DAY_SURVEY_MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) {
      return noStoreJson(
        { ok: false, code: 'payload_too_large', error: 'survey body exceeds 4 KiB' },
        413,
      );
    }
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid body' }, 400);
  }

  let rawBody: unknown;
  try {
    rawBody = JSON.parse(text);
  } catch {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'body is not valid JSON' }, 400);
  }

  const envelope = parseSurveyEnvelope(rawBody);
  if (!envelope.ok) {
    return noStoreJson({ ok: false, code: envelope.code, error: envelope.error }, 400);
  }

  const identity = await resolveServerIdentity(request, env);
  if (!identity.ok) {
    return noStoreJson({ ok: false, code: identity.code, error: identity.error }, identity.status);
  }

  const idLimiter = opts.surveyLimiter ?? defaultSurveyLimiter;
  const ipLimiter = opts.surveyIpLimiter ?? defaultSurveyIpLimiter;
  const ipKey = clientIpRateKey(request);
  const rl = await checkDualRateLimit({
    identityMemory: hourlyQuota(idLimiter, identity.playerId, 'human', nowMs),
    ipMemory: hourlyQuota(ipLimiter, ipKey, 'human', nowMs),
    identityBinding: { binding: env.RL_WORLD_WRITE_ID, key: `day-survey:id:${identity.playerId}` },
    ipBinding: { binding: env.RL_WORLD_WRITE_IP, key: `day-survey:ip:${ipKey}` },
  });
  if (!rl.allowed) {
    return noStoreJson(
      { ok: false, code: 'rate_limited', error: 'survey rate limit exceeded' },
      429,
    );
  }

  const runtime = resolveDailyRingRuntime(parsed.date);
  const sectorCheck = validateSectorForRing(runtime.spec, envelope.value.sectorId);
  if (!sectorCheck.ok) {
    return noStoreJson({ ok: false, code: sectorCheck.code, error: sectorCheck.error }, 400);
  }

  const featureCheck = validateFeatureForRingSector(
    runtime,
    sectorCheck.sector,
    envelope.value.featureId,
  );
  if (!featureCheck.ok) {
    return noStoreJson({ ok: false, code: featureCheck.code, error: featureCheck.error }, 400);
  }

  const identityHash = await hashIdentityForDay(parsed.date, identity.playerId);
  const storedFeatureId = featureCheck.feature ? featureCheck.feature.id : 0;
  const stored = await recordDaySurvey(
    atlasDb(env),
    parsed.date,
    identityHash,
    sectorCheck.sector.sectorId,
    storedFeatureId,
    nowMs,
  );

  return noStoreJson(
    {
      ok: true,
      duplicate: stored.duplicate,
      date: parsed.date,
      sectorId: sectorCheck.sector.sectorId,
      sectorWord: sectorCheck.sector.sectorWord,
      featureId: featureCheck.feature ? featureCheck.feature.id : null,
      featureKey: featureCheck.feature ? featureCheck.feature.featureKey : null,
    },
    stored.duplicate ? 200 : 201,
    identity.setCookie,
  );
}

async function handlePostcardPost(
  request: Request,
  url: URL,
  rawDate: string,
  env: Env,
  opts: DayAtlasHandlerOptions,
  nowMs: number,
): Promise<Response> {
  if (request.method !== 'POST') {
    return methodNotAllowed('POST');
  }
  const parsed = parseDayDate(rawDate);
  if (!parsed) {
    return noStoreJson(
      { ok: false, code: 'invalid_date', error: 'date must be a real yyyy-mm-dd UTC date' },
      400,
    );
  }

  const rel = classifyDayDate(parsed.dayNum, nowMs);
  if (rel === 'future') {
    return noStoreJson({ ok: false, code: 'future_day', error: 'day is not here yet' }, 404);
  }
  if (rel === 'past') {
    return noStoreJson({ ok: false, code: 'day_frozen', error: 'day atlas is frozen' }, 409);
  }

  if (!parsePostcardContentType(request.headers.get('Content-Type'))) {
    return noStoreJson(
      {
        ok: false,
        code: 'unsupported_media_type',
        error: 'Content-Type must be image/webp, image/jpeg, or image/png',
      },
      415,
    );
  }

  // Resolve identity and rate limits before reading up to 256 KiB of request body (#5277).
  const identity = await resolveServerIdentity(request, env);
  if (!identity.ok) {
    return noStoreJson({ ok: false, code: identity.code, error: identity.error }, identity.status);
  }

  const idLimiter = opts.postcardLimiter ?? defaultPostcardLimiter;
  const ipLimiter = opts.postcardIpLimiter ?? defaultPostcardIpLimiter;
  const ipKey = clientIpRateKey(request);
  const rl = await checkDualRateLimit({
    identityMemory: hourlyQuota(idLimiter, identity.playerId, 'human', nowMs),
    ipMemory: hourlyQuota(ipLimiter, ipKey, 'human', nowMs),
    identityBinding: {
      binding: env.RL_WORLD_WRITE_ID,
      key: `day-postcard:id:${identity.playerId}`,
    },
    ipBinding: { binding: env.RL_WORLD_WRITE_IP, key: `day-postcard:ip:${ipKey}` },
  });
  if (!rl.allowed) {
    return noStoreJson(
      { ok: false, code: 'rate_limited', error: 'postcard upload rate limit exceeded' },
      429,
    );
  }

  const rawSector = url.searchParams.get('sector');
  let sectorId: string | null = null;
  if (rawSector !== null && rawSector.trim() !== '') {
    const runtime = resolveDailyRingRuntime(parsed.date);
    const sectorCheck = validateSectorForRing(runtime.spec, rawSector);
    if (!sectorCheck.ok) {
      return noStoreJson({ ok: false, code: sectorCheck.code, error: sectorCheck.error }, 400);
    }
    sectorId = sectorCheck.sector.sectorId;
  }

  let bytes: Uint8Array;
  try {
    bytes = await readLimitedBytes(request, DAY_POSTCARD_MAX_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) {
      return noStoreJson(
        {
          ok: false,
          code: 'payload_too_large',
          error: `postcard image exceeds ${DAY_POSTCARD_MAX_BYTES} bytes (256 KiB)`,
        },
        413,
      );
    }
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid body' }, 400);
  }

  const identityHash = await hashIdentityForDay(parsed.date, identity.playerId);
  const result = await offerDayPostcard(
    atlasDb(env),
    env.DAY_POSTCARDS_BUCKET,
    parsed.date,
    identityHash,
    request.headers.get('Content-Type'),
    bytes,
    sectorId,
    nowMs,
  );

  if (!result.ok) {
    return noStoreJson({ ok: false, code: result.code, error: result.error }, result.status);
  }

  return noStoreJson(
    {
      ok: true,
      duplicate: result.duplicate,
      storage: result.storage,
      postcard: result.postcard,
    },
    result.duplicate ? 200 : 201,
    identity.setCookie,
  );
}

async function handlePostcardGet(
  request: Request,
  rawDate: string,
  rawPostcardId: string,
  env: Env,
  nowMs: number,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD');
  }
  const parsed = parseDayDate(rawDate);
  if (!parsed) {
    return noStoreJson({ ok: false, code: 'invalid_date', error: 'invalid date' }, 400);
  }
  if (classifyDayDate(parsed.dayNum, nowMs) === 'future') {
    return noStoreJson({ ok: false, code: 'future_day', error: 'day is not here yet' }, 404);
  }
  const postcardId = parsePostcardId(rawPostcardId);
  if (!postcardId) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid postcardId' }, 400);
  }

  const found = await readDayPostcard(
    atlasDb(env),
    env.DAY_POSTCARDS_BUCKET,
    parsed.date,
    postcardId,
  );
  if (!found) {
    return noStoreJson({ ok: false, code: 'not_found', error: 'postcard not found' }, 404);
  }

  const bodyBytes = new Uint8Array(found.bytes.byteLength);
  bodyBytes.set(found.bytes);
  return new Response(request.method === 'HEAD' ? null : bodyBytes, {
    status: 200,
    headers: {
      'Content-Type': found.contentType,
      'Content-Length': String(found.byteLength),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': IMMUTABLE_CACHE_CONTROL,
    },
  });
}

/**
 * Handles Ring of the Day shared atlas HTTP routes:
 * - `GET/HEAD /day/:date/atlas`
 * - `POST     /day/:date/survey`
 * - `POST     /day/:date/postcard`
 * - `GET/HEAD /day/:date/postcard/:postcardId`
 */
export async function handleDayAtlas(
  request: Request,
  env: Env,
  opts: DayAtlasHandlerOptions = {},
): Promise<Response> {
  if (!request || !env) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid request' }, 400);
  }
  const url = parseRequestUrl(request);
  if (!url) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid url' }, 400);
  }

  const action = parseDayAtlasPath(url.pathname);
  if (!action) {
    return noStoreJson({ ok: false, code: 'not_found', error: 'not found' }, 404);
  }

  const nowMs = Math.floor((opts.now ?? Date.now)());
  switch (action.kind) {
    case 'atlas':
      return handleAtlasGet(request, action.rawDate, env, nowMs);
    case 'survey':
      return handleSurveyPost(request, action.rawDate, env, opts, nowMs);
    case 'postcard-create':
      return handlePostcardPost(request, url, action.rawDate, env, opts, nowMs);
    case 'postcard-get':
      return handlePostcardGet(request, action.rawDate, action.rawPostcardId, env, nowMs);
  }
}
