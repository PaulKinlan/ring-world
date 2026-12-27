import { OBS_MAX_BATCH_BYTES, type ObsBatch } from '@arcward/core';
import type { Env } from '../env.ts';
import { hasOptedOut } from '../headers.ts';
import { hasAnalyticsEngineConfig } from '../lib/analytics-sql.ts';
import {
  json,
  methodNotAllowed,
  noContent,
  parseRequestUrl,
  readLimited,
  TooLarge,
} from '../lib/body.ts';
import { compactOversizedLoafEvent } from '../lib/crash-loaf.ts';
import { telemetryDb } from '../lib/d1.ts';
import { fingerprint } from '../lib/fingerprint.ts';
import {
  isCleanScrubbedJson,
  scrubAddress,
  scrubFreeTextSync,
  scrubJsonValueSync,
  shortHash,
} from '../lib/privacy.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import { checkBatch, MAX_ANALYTICS_RECORDS } from '../lib/validate.ts';
import { createAssetsMapStore, resolveStack, type SourceMapStore } from '../sourcemaps/index.ts';
import { insertStatement, type ObsSqlRow } from './obs-sql.ts';

export { insertStatement };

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
const MAX_AUTOMATED_SESSIONS = 2048;
/** Minimum span duration (ms) kept individually in D1 `spans` outside slow frames / sampled sessions (#6165). */
export const SLOW_SPAN_D1_MS = 8;
/** Frame/LoAF duration threshold (ms) whose overlapping child spans stay in D1 for `/admin/api/slow`. */
const SLOW_FRAME_WINDOW_MS = 16;
const LOAF_SLACK_MS = 16;
/** Deterministic 1-in-N real-player session sample rate for full baseline span drill-down. */
export const D1_SPAN_SESSION_SAMPLE_RATE = 20;
/** Hard cap on D1 `spans` rows inserted by any single `/_/obs` batch. */
export const MAX_D1_SPANS_PER_BATCH = 200;
const UTF8_ENCODER = new TextEncoder();
const SOFTWARE_GPU_RE =
  /\b(?:swiftshader|llvmpipe|lavapipe|software)\b|microsoft basic render driver/i;
const AUTOMATED_UA_RE = /\b(?:HeadlessChrome|Playwright|PhantomJS)\b/i;

/** Isolate-scoped LRU source-map stores keyed by ASSETS binding and request origin. */
const mapStores = new WeakMap<Fetcher, Map<string, SourceMapStore>>();
/** Isolate-scoped bounded set of sessions flagged as automated or software-GPU (#5921, #6165). */
const automatedSessions = new Set<string>();

function rememberAutomatedSession(session: string): void {
  const key = session.trim();
  if (!key) return;
  if (automatedSessions.has(key)) {
    automatedSessions.delete(key);
  } else if (automatedSessions.size >= MAX_AUTOMATED_SESSIONS) {
    const oldest = automatedSessions.values().next().value;
    if (oldest !== undefined) automatedSessions.delete(oldest);
  }
  automatedSessions.add(key);
}

function isAutomatedRequest(request: Request): boolean {
  const ua = request.headers.get('User-Agent') ?? '';
  return AUTOMATED_UA_RE.test(ua);
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAutomatedEventRecord(r: Extract<ObsBatch['records'][number], { k: 'event' }>): boolean {
  if (!isObjectRecord(r.d)) return false;
  if (r.n === 'obs.start' && (r.d.automated === true || r.d.automated === 1)) return true;
  if ((r.n === 'gpu' || r.n === 'perf.device') && r.d.isSoftware === true) return true;
  if (
    r.n === 'perf.device' &&
    typeof r.d.arch === 'string' &&
    /^(?:swiftshader|llvmpipe)$/i.test(r.d.arch.trim())
  ) {
    return true;
  }
  return (
    r.n === 'render.adapter' && (r.d.isFallbackAdapter === true || r.d.isFallbackAdapter === 1)
  );
}

/** True when batch context or `#5921` marker events identify an automated or software-GPU session. */
export function isAutomatedOrSoftwareGpuBatch(batch: ObsBatch, userAgent = ''): boolean {
  if (SOFTWARE_GPU_RE.test(batch.ctx.gpu)) return true;
  if (userAgent && AUTOMATED_UA_RE.test(userAgent)) return true;
  for (let i = 0; i < batch.records.length; i++) {
    const r = batch.records[i];
    if (r && r.k === 'event' && isAutomatedEventRecord(r)) return true;
  }
  return false;
}

/** Deterministic 32-bit FNV-1a session sample check (`1 in D1_SPAN_SESSION_SAMPLE_RATE`). */
export function isSampledD1SpanSession(session: string): boolean {
  const trimmed = session.trim();
  if (!trimmed) return false;
  let h = 0x811c9dc5;
  for (let i = 0; i < trimmed.length; i++) {
    h ^= trimmed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % D1_SPAN_SESSION_SAMPLE_RATE === 0;
}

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

export type Row = ObsSqlRow;
export interface AnalyticsPoint {
  blobs: string[];
  doubles: number[];
  indexes: string[];
}
export interface BatchPlan {
  rows: Row[];
  analytics: AnalyticsPoint[];
}

export interface PlanBatchOptions {
  readonly automated?: boolean;
  readonly userAgent?: string;
  /** Index of the histogram to retain for tokenless production reads (#7119). */
  readonly d1HistIndex?: number;
}

type SpanRecord = Extract<ObsBatch['records'][number], { k: 'span' }>;

function extractSlowWindow(record: ObsBatch['records'][number]): [number, number] | null {
  if (record.k === 'span') {
    if (
      (record.n === 'frame' || record.n.startsWith('frame.')) &&
      record.d >= SLOW_FRAME_WINDOW_MS
    ) {
      return [record.t0, record.t0 + record.d];
    }
    return null;
  }
  if (record.k === 'event' && record.n === 'loaf' && isObjectRecord(record.d)) {
    const ms = record.d.ms;
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < SLOW_FRAME_WINDOW_MS) return null;
    const start = record.d.start;
    if (typeof start === 'number' && Number.isFinite(start)) {
      return [start, start + ms];
    }
    const baseT = Number.isFinite(record.t) ? record.t : 0;
    return [baseT - ms - LOAF_SLACK_MS, baseT];
  }
  return null;
}

function makeSpanRow(
  r: SpanRecord,
  now: number,
  session: string,
  build: string,
  address: string,
): Row {
  return {
    table: 'spans',
    values: {
      id: crypto.randomUUID(),
      received_at: now,
      session,
      build,
      address,
      thread: r.th,
      name: r.n,
      t0: r.t0,
      dur: r.d,
    },
  };
}

function overlapsSlowWindow(t0: number, t1: number, windows: readonly [number, number][]): boolean {
  for (let i = 0; i < windows.length; i++) {
    const w = windows[i];
    if (w && t0 < w[1] && t1 > w[0]) return true;
  }
  return false;
}

/**
 * Decides where each record of a batch goes. In `prod`, `hist`, `count`, and `span` go to
 * Analytics Engine (histograms append quality and coarse platform after ring class) up to its
 * 250 data points per invocation (`hist`/`count` prioritized first); past 250, `hist`/`count`
 * spill to D1 while `span` rows only write to D1 for non-automated sessions on slow spans,
 * slow-frame overlap windows, or 1-in-20 sampled sessions (#6165).
 */
export async function planBatch(
  batch: ObsBatch,
  env: Env['ENV'],
  now: number,
  mapStore?: SourceMapStore,
  opts: PlanBatchOptions = {},
): Promise<BatchPlan> {
  const { ctx } = batch;
  const address = await scrubAddress(ctx.address);
  const ring = ringClass(ctx.address);
  const gpuBucket = gpuClass(ctx.gpu);
  const session = ctx.session;
  // Match obs.start's coarse buckets without storing a user agent or session in AE.
  const ua = opts.userAgent ?? '';
  const platform = ua.includes('Android')
    ? 'Android'
    : (/iPhone|iPad|Windows|CrOS|Macintosh|Linux/.exec(ua)?.[0] ?? '');
  const build = ctx.build;
  const rows: Row[] = [];
  const analytics: AnalyticsPoint[] = [];
  const isProd = env === 'prod';
  const automatedKnown = opts.automated !== undefined;
  let isAutomated = automatedKnown
    ? Boolean(opts.automated)
    : isProd
      ? SOFTWARE_GPU_RE.test(ctx.gpu)
      : env === 'preview' && isAutomatedOrSoftwareGpuBatch(batch);
  const deferredSpans: SpanRecord[] = [];
  const slowWindows: [number, number][] = [];

  for (let i = 0; i < batch.records.length; i++) {
    const r = batch.records[i];
    if (!r) continue;
    switch (r.k) {
      case 'span': {
        if (isProd) {
          deferredSpans.push(r);
          const win = extractSlowWindow(r);
          if (win) slowWindows.push(win);
        } else if (!(env === 'preview' && isAutomated)) {
          rows.push(makeSpanRow(r, now, session, build, address));
        }
        break;
      }
      case 'hist':
        if (isProd && analytics.length < MAX_ANALYTICS_RECORDS) {
          analytics.push({
            blobs: ['hist', r.n, r.th, build, gpuBucket, ring, ctx.quality, platform],
            doubles: [r.p50, r.p95, r.p99, r.max, r.count],
            indexes: [isShortAsciiIndex(r.n) ? r.n : await analyticsIndex(r.n)],
          });
          if (i !== opts.d1HistIndex) break;
        }
        rows.push({
          table: 'hists',
          values: {
            id: crypto.randomUUID(),
            received_at: now,
            session,
            build,
            address,
            gpu: ctx.gpu,
            thread: r.th,
            name: r.n,
            t: r.t,
            count: r.count,
            p50: r.p50,
            p95: r.p95,
            p99: r.p99,
            max: r.max,
            quality: ctx.quality,
          },
        });
        break;
      case 'count':
        if (isProd && analytics.length < MAX_ANALYTICS_RECORDS) {
          analytics.push({
            blobs: ['count', r.n, r.th, build, gpuBucket, ring],
            doubles: [r.v],
            indexes: [isShortAsciiIndex(r.n) ? r.n : await analyticsIndex(r.n)],
          });
        } else {
          rows.push({
            table: 'counts',
            values: {
              id: crypto.randomUUID(),
              received_at: now,
              session,
              build,
              address,
              thread: r.th,
              name: r.n,
              t: r.t,
              value: r.v,
            },
          });
        }
        break;
      case 'event': {
        if (!automatedKnown && isProd && !isAutomated && isAutomatedEventRecord(r)) {
          isAutomated = true;
        }
        const win = extractSlowWindow(r);
        if (win) slowWindows.push(win);
        rows.push({
          table: 'events',
          values: {
            id: crypto.randomUUID(),
            received_at: now,
            session,
            build,
            address,
            thread: r.th,
            name: r.n,
            t: r.t,
            data_json: scrubBoundedDataJsonSync(r.d, MAX_DATA, r.n === 'loaf'),
          },
        });
        break;
      }
      case 'error': {
        const message = scrubFreeTextSync(r.msg, MAX_MESSAGE);
        const stack = r.stack === undefined ? null : scrubFreeTextSync(r.stack, MAX_STACK);
        const dataJson = scrubBoundedDataJsonSync(r.d, MAX_DATA);
        let resolvedStack: string | null = null;
        let fingerprintStack = r.stack;
        if (r.stack !== undefined && mapStore) {
          try {
            const resolved = await resolveStack(r.stack, mapStore);
            if (resolved.resolvedCount > 0) {
              resolvedStack = scrubFreeTextSync(resolved.resolved, MAX_STACK);
              fingerprintStack = resolved.fingerprintStack;
            }
          } catch {
            // Source-map resolution is best-effort and must never drop an error telemetry batch.
          }
        }
        rows.push({
          table: 'errors',
          values: {
            id: crypto.randomUUID(),
            fingerprint: await fingerprint(
              r.msg,
              fingerprintStack,
              typeof r.d?.automated === 'boolean' ? r.d.automated : undefined,
            ),
            first_seen: now,
            last_seen: now,
            count: 1,
            message,
            stack,
            resolved_stack: resolvedStack,
            data_json: dataJson,
            build,
            gen: ctx.gen,
            address,
            gpu: ctx.gpu,
            thread: r.th,
            session,
          },
        });
        break;
      }
    }
  }

  if (deferredSpans.length > 0 && isProd) {
    for (let i = 0; i < deferredSpans.length; i++) {
      if (analytics.length >= MAX_ANALYTICS_RECORDS) break;
      const r = deferredSpans[i] as SpanRecord;
      analytics.push({
        blobs: ['span', r.n, r.th, build, gpuBucket, ring],
        doubles: [r.d, r.t0],
        indexes: [isShortAsciiIndex(r.n) ? r.n : await analyticsIndex(r.n)],
      });
    }
    if (!isAutomated) {
      const sampledSession = isSampledD1SpanSession(session);
      let d1SpanCount = 0;
      const slowOrWindow: SpanRecord[] = [];
      const sampledExtras: SpanRecord[] = [];
      for (let i = 0; i < deferredSpans.length; i++) {
        const r = deferredSpans[i] as SpanRecord;
        if (r.d >= SLOW_SPAN_D1_MS || overlapsSlowWindow(r.t0, r.t0 + r.d, slowWindows)) {
          slowOrWindow.push(r);
        } else if (sampledSession) {
          sampledExtras.push(r);
        }
      }
      for (const r of slowOrWindow) {
        if (d1SpanCount >= MAX_D1_SPANS_PER_BATCH) break;
        d1SpanCount++;
        rows.push(makeSpanRow(r, now, session, build, address));
      }
      for (const r of sampledExtras) {
        if (d1SpanCount >= MAX_D1_SPANS_PER_BATCH) break;
        d1SpanCount++;
        rows.push(makeSpanRow(r, now, session, build, address));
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
  // Every UTF-16 code unit encodes to at most 3 UTF-8 bytes (surrogate pairs: 2 units -> 4 bytes).
  if (text.length * 3 <= max) return { json: text, overflow: false };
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
function isShortAsciiIndex(safe: string): boolean {
  if (safe.length <= 32) return true;
  if (safe.length > MAX_INDEX_BYTES) return false;
  for (let i = 0; i < safe.length; i++) {
    if (safe.charCodeAt(i) >= 0x80) return false;
  }
  return true;
}

export async function analyticsIndex(name: string): Promise<string> {
  const safe = typeof name === 'string' ? name : '';
  if (isShortAsciiIndex(safe)) return safe;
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

const ACCEPTED_OBS_TYPES = new Set<string>(['', 'application/json', 'text/plain']);

function scrubBoundedDataJsonSync(data: unknown, maxBytes: number, isLoaf = false): string | null {
  if (data === undefined) return null;
  const scrubbed = isCleanScrubbedJson(data, '', 0, maxBytes)
    ? data
    : scrubJsonValueSync(data, '', 0, maxBytes);
  const candidate = tryBoundedJson(scrubbed, maxBytes);
  return candidate.overflow && isLoaf
    ? boundedJson(compactOversizedLoafEvent(scrubbed, maxBytes), maxBytes)
    : candidate.json;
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

  // Without AE read credentials, overflow alone can leave /frames empty for days.
  // Reservoir-sample one histogram in the existing scan, so stable record order
  // doesn't starve later GPU passes. Overflow rows are still inserted only once.
  const sampleHist = env.ENV === 'prod' && !hasAnalyticsEngineConfig(env);
  let histCount = 0;
  let d1HistIndex = -1;
  let hasStackError = false;
  let automated =
    automatedSessions.has(sessionKey) ||
    isAutomatedRequest(request) ||
    SOFTWARE_GPU_RE.test(batch.ctx.gpu);
  for (let i = 0; i < batch.records.length; i++) {
    const r = batch.records[i];
    if (!r) continue;
    if (!hasStackError && r.k === 'error' && r.stack !== undefined) hasStackError = true;
    if (!automated && r.k === 'event' && isAutomatedEventRecord(r)) automated = true;
    if (sampleHist && r.k === 'hist') {
      histCount++;
      if (histCount === 1 || Math.random() < 1 / histCount) d1HistIndex = i;
    }
    if (!sampleHist && hasStackError && automated) break;
  }
  const reqOrigin = hasStackError && env.ASSETS ? parseRequestUrl(request)?.origin : undefined;
  const mapStore =
    hasStackError && env.ASSETS && reqOrigin ? getMapStore(env.ASSETS, reqOrigin) : undefined;
  if (automated) {
    rememberAutomatedSession(sessionKey);
  }
  const plan = await planBatch(batch, env.ENV, now, mapStore, {
    automated,
    d1HistIndex,
    userAgent: request.headers.get('user-agent') ?? '',
  });
  if (plan.rows.length > 0) {
    const db = telemetryDb(env);
    const stmts = new Array<D1PreparedStatement>(plan.rows.length);
    for (let i = 0; i < plan.rows.length; i++) {
      stmts[i] = insertStatement(db, plan.rows[i] as Row);
    }
    await db.batch(stmts);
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
