import { OBS_MAX_BATCH_BYTES, type ObsBatch } from '@arcward/core';
import type { Env } from '../env.ts';
import { hasOptedOut } from '../headers.ts';
import {
  json,
  methodNotAllowed,
  noContent,
  parseRequestUrl,
  readLimited,
  TooLarge,
} from '../lib/body.ts';
import { compactOversizedLoafEvent } from '../lib/crash-loaf.ts';
import { fingerprint } from '../lib/fingerprint.ts';
import { scrubAddress, scrubFreeText, scrubJsonValue, shortHash } from '../lib/privacy.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import { checkBatch, MAX_ANALYTICS_RECORDS } from '../lib/validate.ts';
import { createAssetsMapStore, resolveStack, type SourceMapStore } from '../sourcemaps/index.ts';

/** The hub flushes every 10 s plus a beacon on pagehide: 20 at once, then one per 5 s. */
const limiter = new RateLimiter(20, 0.2);
/** Per-IP cheap filter stopping rotated-session floods from one address across isolates. */
const ipLimiter = new RateLimiter(120, 2);

export interface ObsHandlerOptions {
  readonly idLimiter?: RateLimiter;
  readonly ipLimiter?: RateLimiter;
  readonly now?: () => number;
}

const MAX_MESSAGE = 1024;
const MAX_STACK = 8192;
const MAX_DATA = 4096;
const MAX_CACHED_ORIGINS = 4;
const UTF8_ENCODER = new TextEncoder();
const FORBIDDEN_COL_NAMES = new Set<string>(['__proto__', 'constructor', 'prototype']);

/** Isolate-scoped LRU source-map stores keyed by ASSETS binding and request origin. */
const mapStores = new WeakMap<Fetcher, Map<string, SourceMapStore>>();

function getMapStore(assets: Fetcher, origin: string): SourceMapStore {
  let byOrigin = mapStores.get(assets);
  if (!byOrigin) {
    byOrigin = new Map();
    mapStores.set(assets, byOrigin);
  }
  const existing = byOrigin.get(origin);
  if (existing) return existing;
  const created = createAssetsMapStore(assets, origin);
  byOrigin.set(origin, created);
  if (byOrigin.size > MAX_CACHED_ORIGINS) {
    const oldest = byOrigin.keys().next().value;
    if (oldest !== undefined) byOrigin.delete(oldest);
  }
  return created;
}

type Value = string | number | null;
export interface Row {
  table: 'errors' | 'events' | 'spans' | 'hists' | 'counts';
  values: Record<string, Value>;
}
export interface AnalyticsPoint {
  blobs: string[];
  doubles: number[];
  indexes: string[];
}
export interface BatchPlan {
  rows: Row[];
  analytics: AnalyticsPoint[];
}

/**
 * Decides where each record of a batch goes. In `prod`, `hist` and `count` go to
 * Analytics Engine (blobs: kind, name, thread, build, gpu class, ring class) up to its
 * 250 data points per invocation, and past that to D1; everything else, and everything
 * in dev and preview, goes to D1.
 */
export async function planBatch(
  batch: ObsBatch,
  env: Env['ENV'],
  now: number,
  mapStore?: SourceMapStore,
): Promise<BatchPlan> {
  const { ctx } = batch;
  const address = await scrubAddress(ctx.address);
  const ring = ringClass(ctx.address);
  const base = { session: ctx.session, build: ctx.build, address };
  const rows: Row[] = [];
  const analytics: AnalyticsPoint[] = [];
  const toAnalytics = () => env === 'prod' && analytics.length < MAX_ANALYTICS_RECORDS;
  for (const r of batch.records) {
    const id = crypto.randomUUID();
    switch (r.k) {
      case 'span':
        rows.push({
          table: 'spans',
          values: { id, received_at: now, ...base, thread: r.th, name: r.n, t0: r.t0, dur: r.d },
        });
        break;
      case 'hist':
        if (toAnalytics()) {
          analytics.push({
            blobs: ['hist', r.n, r.th, ctx.build, gpuClass(ctx.gpu), ring],
            doubles: [r.p50, r.p95, r.p99, r.max, r.count],
            indexes: [await analyticsIndex(r.n)],
          });
        } else {
          rows.push({
            table: 'hists',
            values: {
              id,
              received_at: now,
              ...base,
              gpu: ctx.gpu,
              thread: r.th,
              name: r.n,
              t: r.t,
              count: r.count,
              p50: r.p50,
              p95: r.p95,
              p99: r.p99,
              max: r.max,
            },
          });
        }
        break;
      case 'count':
        if (toAnalytics()) {
          analytics.push({
            blobs: ['count', r.n, r.th, ctx.build, gpuClass(ctx.gpu), ring],
            doubles: [r.v],
            indexes: [await analyticsIndex(r.n)],
          });
        } else {
          rows.push({
            table: 'counts',
            values: { id, received_at: now, ...base, thread: r.th, name: r.n, t: r.t, value: r.v },
          });
        }
        break;
      case 'event': {
        rows.push({
          table: 'events',
          values: {
            id,
            received_at: now,
            ...base,
            thread: r.th,
            name: r.n,
            t: r.t,
            data_json: await scrubBoundedDataJson(r.d, MAX_DATA, r.n === 'loaf'),
          },
        });
        break;
      }
      case 'error': {
        const message = await scrubFreeText(r.msg, MAX_MESSAGE);
        const stack = r.stack === undefined ? null : await scrubFreeText(r.stack, MAX_STACK);
        const dataJson = await scrubBoundedDataJson(r.d, MAX_DATA);
        let resolvedStack: string | null = null;
        let fingerprintStack = r.stack;
        if (r.stack !== undefined && mapStore) {
          try {
            const resolved = await resolveStack(r.stack, mapStore);
            if (resolved.resolvedCount > 0) {
              resolvedStack = await scrubFreeText(resolved.resolved, MAX_STACK);
              fingerprintStack = resolved.fingerprintStack;
            }
          } catch {
            // Source-map resolution is best-effort and must never drop an error telemetry batch.
          }
        }
        rows.push({
          table: 'errors',
          values: {
            id,
            fingerprint: await fingerprint(r.msg, fingerprintStack),
            first_seen: now,
            last_seen: now,
            count: 1,
            message,
            stack,
            resolved_stack: resolvedStack,
            data_json: dataJson,
            build: ctx.build,
            gen: ctx.gen,
            address,
            gpu: ctx.gpu,
            thread: r.th,
            session: ctx.session,
          },
        });
        break;
      }
    }
  }
  return { rows, analytics };
}

/** JSON of `value`, or a valid marker object when its UTF-8 encoding exceeds `max` bytes. */
function tryBoundedJson(value: unknown, max: number): { json: string; overflow: boolean } {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return { json: JSON.stringify({ truncated: true, unserializable: true }), overflow: true };
  }
  if (text === undefined) return { json: 'null', overflow: false };
  const byteLength = UTF8_ENCODER.encode(text).byteLength;
  if (byteLength > max) {
    return { json: JSON.stringify({ truncated: true, length: byteLength }), overflow: true };
  }
  return { json: text, overflow: false };
}

function boundedJson(value: unknown, max: number): string {
  return tryBoundedJson(value, max).json;
}

/** Analytics Engine indexes are at most 96 bytes: long names are replaced by a hash. */
const MAX_INDEX_BYTES = 96;
export async function analyticsIndex(name: string): Promise<string> {
  const safe = typeof name === 'string' ? name : '';
  if (UTF8_ENCODER.encode(safe).byteLength <= MAX_INDEX_BYTES) return safe;
  return `#${await shortHash(safe, 32)}`;
}

/** GPU description reduced to vendor-level class for Analytics Engine blobs. */
export function gpuClass(gpu: string): string {
  if (typeof gpu !== 'string') return 'unknown';
  return (
    gpu
      .split(/[\s/:]/)[0]
      ?.toLowerCase()
      .slice(0, 32) || 'unknown'
  );
}

/**
 * Ring class for Analytics Engine. The obs context does not carry it yet (core
 * `ObsContext` has no ring class), so this reads a `class=` parameter from the address
 * if present and is otherwise empty.
 */
export function ringClass(address: string): string {
  if (typeof address !== 'string') return '';
  const m = /[?&;]class=([a-z0-9-]{1,32})/i.exec(address);
  return m?.[1] ?? '';
}

const ALLOWED_TABLES = new Set<string>(['errors', 'events', 'spans', 'hists', 'counts']);
const ACCEPTED_OBS_TYPES = new Set<string>(['', 'application/json', 'text/plain']);
const IDENTIFIER_RE = /^[a-z_][a-z0-9_]*$/;

async function scrubBoundedDataJson(
  data: unknown,
  maxBytes: number,
  isLoaf = false,
): Promise<string | null> {
  if (data === undefined) return null;
  const scrubbed = await scrubJsonValue(data, '', 0, maxBytes);
  const candidate = tryBoundedJson(scrubbed, maxBytes);
  return candidate.overflow && isLoaf
    ? boundedJson(compactOversizedLoafEvent(scrubbed, maxBytes), maxBytes)
    : candidate.json;
}

export function insertStatement(db: D1Database, row: Row): D1PreparedStatement {
  if (!row || typeof row !== 'object' || !ALLOWED_TABLES.has(row.table)) {
    throw new RangeError(`insertStatement: unknown table "${String(row?.table)}"`);
  }
  const cols =
    row.values && typeof row.values === 'object' && !Array.isArray(row.values)
      ? Object.keys(row.values)
      : [];
  if (cols.length === 0) {
    throw new RangeError(`insertStatement: row for "${row.table}" has no columns`);
  }
  for (const col of cols) {
    if (!IDENTIFIER_RE.test(col) || FORBIDDEN_COL_NAMES.has(col)) {
      throw new RangeError(`insertStatement: invalid column "${col}"`);
    }
  }
  const marks = cols.map(() => '?').join(', ');
  let sql = `INSERT INTO ${row.table} (${cols.join(', ')}) VALUES (${marks})`;
  if (row.table === 'errors') {
    sql +=
      ' ON CONFLICT(fingerprint) DO UPDATE SET last_seen = excluded.last_seen,' +
      ' count = errors.count + 1, build = excluded.build, gen = excluded.gen,' +
      ' address = excluded.address, gpu = excluded.gpu, stack = excluded.stack,' +
      ' resolved_stack = COALESCE(excluded.resolved_stack, errors.resolved_stack),' +
      ' data_json = COALESCE(excluded.data_json, errors.data_json),' +
      ' session = excluded.session, thread = excluded.thread';
  }
  return db
    .prepare(sql)
    .bind(...cols.map((c) => (Object.hasOwn(row.values, c) ? (row.values[c] ?? null) : null)));
}

/** Rows that agents watch in `wrangler dev` output, printed as one JSON line each. */
export function devLog(rows: Row[]): void {
  for (const row of rows) {
    if (row.table === 'errors' || row.table === 'events') {
      console.log(JSON.stringify({ arcward: row.table, ...row.values }));
    }
  }
}

export async function handleObs(
  request: Request,
  env: Env,
  opts: ObsHandlerOptions = {},
): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  if (hasOptedOut(request)) return noContent();
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ACCEPTED_OBS_TYPES.has(ct)) {
    return json({ error: 'unsupported content type' }, 415);
  }
  let text: string;
  try {
    text = await readLimited(request, OBS_MAX_BATCH_BYTES);
  } catch (e) {
    if (e instanceof TooLarge) return json({ error: 'batch over 64 KB' }, 413);
    return json({ error: 'invalid body' }, 400);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return json({ error: 'body is not JSON' }, 400);
  }
  const check = checkBatch(data);
  if (!check.ok) return json({ error: check.error }, 400);
  const batch = check.value;
  const now = (opts.now ?? Date.now)();
  const sessionKey = batch.ctx.session.trim();
  const ipKey = clientIpRateKey(request);
  const rl = await checkDualRateLimit({
    identityMemory: tokenBucketQuota(opts.idLimiter ?? limiter, sessionKey, now),
    ipMemory: tokenBucketQuota(opts.ipLimiter ?? ipLimiter, ipKey, now),
    identityBinding: { binding: env.RL_TELEMETRY_ID, key: `obs:id:${sessionKey}` },
    ipBinding: { binding: env.RL_TELEMETRY_IP, key: `obs:ip:${ipKey}` },
  });
  if (!rl.allowed) return json({ error: 'rate limited' }, 429);

  const hasStackError = batch.records.some((r) => r.k === 'error' && r.stack !== undefined);
  const reqOrigin = parseRequestUrl(request)?.origin;
  const mapStore =
    hasStackError && env.ASSETS && reqOrigin ? getMapStore(env.ASSETS, reqOrigin) : undefined;
  const plan = await planBatch(batch, env.ENV, now, mapStore);
  if (plan.rows.length > 0) {
    await env.OBS_DB.batch(plan.rows.map((row) => insertStatement(env.OBS_DB, row)));
  }
  for (const point of plan.analytics) {
    try {
      env.OBS_AE?.writeDataPoint(point);
    } catch {
      // Analytics Engine writes are best-effort once the batch has been validated/persisted.
    }
  }
  if (env.ENV === 'dev') devLog(plan.rows);
  return noContent();
}
