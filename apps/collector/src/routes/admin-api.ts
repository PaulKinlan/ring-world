// `GET /admin/api/*`: read-only JSON over the telemetry tables, for the admin page and
// for agents (task admin-dashboard, docs/ops/admin.md). Rows have the same shapes as
// `pnpm logs --json` (tools/logs/src/queries.ts), so `pnpm logs --remote` can print them
// with the local formatters. Every value from the query string is a bound parameter;
// table and column names come only from the constants below.
import type { Env } from '../env.ts';
import {
  type AnalyticsBaseFilter,
  type AnalyticsEngineConfig,
  hasAnalyticsEngineConfig,
  queryAnalyticsCounts,
  queryAnalyticsFrames,
  queryAnalyticsPerf,
} from '../lib/analytics-sql.ts';
import { json, methodNotAllowed, parseRequestUrl } from '../lib/body.ts';
import { queryChromeCapabilities } from '../lib/chrome-caps.ts';
import { extractCrashReportTags, extractLoafDetails } from '../lib/crash-loaf.ts';
import { handleAdminPerfApi } from './admin-perf.ts';

export const API_PREFIX = '/admin/api';

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;
const MAX_FILTER_LEN = 256;
const MAX_CURSOR_LEN = 320;
/** One 60 Hz frame, as `pnpm logs` uses. */
const DEFAULT_BUDGET_MS = 16.6;
const DEFAULT_SESSIONS_WINDOW_MS = 24 * 3_600_000;
const SPANS_PER_FRAME = 12;
const LOAF_SLACK_MS = 100;
const SESSION_DETAIL_LIMIT = 2000;
/** Statements per D1 batch. */
const BATCH = 50;

export class BadRequest extends Error {}

type Param = string | number;
interface Where {
  sql: string;
  params: Param[];
}

/** Parsed common query parameters. */
export interface Query {
  db: 'prod' | 'preview';
  since?: number;
  /** Paging cursor: rows strictly older than this time, or same time and smaller key. */
  before?: { t: number; key?: string };
  /** `sessions/<id>` only: rows to skip per table. */
  offset: number;
  limit: number;
  session?: string;
  name?: string;
  type?: string;
  thread?: string;
  build?: string;
  q?: string;
  tag?: { key: string; value?: string };
  budget: number;
  minDur?: number;
  /** `players=1`: leave out automated and software-GPU sessions (#5921). */
  players?: boolean;
}

const REPORT_TAG_KEY_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const FORBIDDEN_TAG_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

function parseTagFilter(raw: string | undefined): { key: string; value?: string } | undefined {
  if (raw === undefined) return undefined;
  const colon = raw.indexOf(':');
  const key = (colon < 0 ? raw : raw.slice(0, colon)).trim();
  if (!key || FORBIDDEN_TAG_KEYS.has(key) || !REPORT_TAG_KEY_RE.test(key)) {
    throw new BadRequest('tag: invalid key');
  }
  if (colon < 0) return { key };
  const value = raw.slice(colon + 1);
  if (value.length > 128) throw new BadRequest('tag: value too long');
  return { key, value };
}

const UNITS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** `15m`, `24h`, `7d`, epoch ms, or an ISO time, to epoch ms. */
export function parseTime(text: string, now: number): number {
  if (typeof text !== 'string') {
    throw new BadRequest(
      `expected 30s, 10m, 2h, 1d, epoch ms or an ISO time, got "${String(text)}"`,
    );
  }
  const trimmed = text.trim();
  const m = /^(\d+(?:\.\d+)?)(s|m|h|d)$/.exec(trimmed);
  if (m) {
    if (!Number.isFinite(now)) {
      throw new BadRequest(`time out of range: "${text}"`);
    }
    const unitKey = m[2] as string;
    const unitMs = Object.hasOwn(UNITS, unitKey) ? (UNITS[unitKey] ?? 0) : 0;
    const delta = Number(m[1]) * unitMs;
    const t = now - delta;
    if (!Number.isFinite(delta) || !Number.isFinite(t)) {
      throw new BadRequest(`time out of range: "${text}"`);
    }
    return Math.max(0, t);
  }
  if (trimmed === 'all') return 0;
  if (/^\d{10,}$/.test(trimmed)) {
    const t = Number(trimmed);
    if (!Number.isSafeInteger(t)) {
      throw new BadRequest(`time out of range: "${text}"`);
    }
    return t;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const t = Date.parse(trimmed);
    if (Number.isFinite(t)) {
      if (t < 0) throw new BadRequest(`time out of range: "${text}"`);
      return t;
    }
  }
  throw new BadRequest(`expected 30s, 10m, 2h, 1d, epoch ms or an ISO time, got "${text}"`);
}

/** `before` is `<time>` or `<time>,<key>` (as `next.before` gives it). */
function parseCursor(text: string, now: number): { t: number; key?: string } {
  const comma = text.indexOf(',');
  if (comma < 0) return { t: parseTime(text, now) };
  const key = text.slice(comma + 1);
  if (!key || key.includes('\0') || key.length > MAX_FILTER_LEN) {
    throw new BadRequest(`before: invalid cursor key in "${text}"`);
  }
  return { t: parseTime(text.slice(0, comma), now), key };
}

function num(name: string, text: string | null): number | undefined {
  if (text === null || text === '') return undefined;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) throw new BadRequest(`${name}: expected a number`);
  return n;
}

export function parseQuery(params: URLSearchParams, now: number): Query {
  if (!Number.isFinite(now) || now < 0) throw new BadRequest('invalid clock');
  const safeParams = params ?? new URLSearchParams();
  const str = (k: string, maxLen = MAX_FILTER_LEN) => {
    const v = safeParams.get(k);
    if (!v) return undefined;
    if (v.includes('\0') || v.length > maxLen) {
      throw new BadRequest(`${k}: invalid filter`);
    }
    return v;
  };
  const db = safeParams.get('db') ?? 'prod';
  if (db !== 'prod' && db !== 'preview') throw new BadRequest('db: prod or preview');
  const since = str('since', 64);
  const before = str('before', MAX_CURSOR_LEN);
  const limit = Math.floor(num('limit', safeParams.get('limit')) ?? DEFAULT_LIMIT);
  const rawOffset = Math.floor(num('offset', safeParams.get('offset')) ?? 0);
  if (!Number.isSafeInteger(rawOffset)) {
    throw new BadRequest('offset: out of range');
  }
  return {
    db,
    since: since === undefined ? undefined : parseTime(since, now),
    before: before === undefined ? undefined : parseCursor(before, now),
    offset: rawOffset,
    limit: Math.max(1, Math.min(MAX_LIMIT, limit)),
    session: str('session'),
    name: str('name'),
    type: str('type'),
    thread: str('thread'),
    build: str('build'),
    q: str('q'),
    tag: parseTagFilter(str('tag')),
    budget: num('budget', safeParams.get('budget')) ?? DEFAULT_BUDGET_MS,
    minDur: num('min_dur', safeParams.get('min_dur')),
    ...(parsePlayers(safeParams.get('players')) ? { players: true } : {}),
  };
}

function parsePlayers(v: string | null): boolean {
  if (v === null || v === '' || v === '0' || v === 'false') return false;
  if (v === '1' || v === 'true') return true;
  throw new BadRequest('players: 1 or 0');
}

/** How far before `since` a session's marker events are looked for. */
const PLAYERS_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const jsonAt = (path: string) =>
  `CASE WHEN json_valid(data_json) THEN json_extract(data_json, '${path}') END`;
/**
 * Sessions that are not real players: driven by automation (`obs.start` `automated`,
 * from `navigator.webdriver`) or drawn on a software GPU (SwiftShader, llvmpipe, a
 * fallback adapter), as agents' headless test runs are. One `?` bound to the lower
 * time bound. The software-GPU rule also covers sessions from before `automated` existed.
 */
const AUTOMATED_SESSIONS_SQL =
  'SELECT session FROM events WHERE received_at >= ? AND (' +
  `(name = 'obs.start' AND ${jsonAt('$.automated')} = 1)` +
  ` OR (name = 'perf.device' AND lower(${jsonAt('$.arch')}) IN ('swiftshader', 'llvmpipe'))` +
  ` OR (name = 'render.adapter' AND ${jsonAt('$.isFallbackAdapter')} = 1))`;

/** `[clause, param]` dropping automated sessions, or nothing without `players=1`. */
function playersClause(q: Query, since: number): [string, Param][] {
  if (!q.players) return [];
  return [
    [
      `(session IS NULL OR session NOT IN (${AUTOMATED_SESSIONS_SQL}))`,
      Math.max(0, since - PLAYERS_LOOKBACK_MS),
    ],
  ];
}

/** ` AND …` for hand-written queries, with its params. */
function playersAnd(q: Query, since: number): { sql: string; params: Param[] } {
  const c = playersClause(q, since);
  return c.length ? { sql: ` AND ${c[0]?.[0]}`, params: [c[0]?.[1] as Param] } : { sql: '', params: [] };
}

/** WHERE for the common filters on one table's time column. */
function where(
  q: Query,
  timeCol: string,
  opts: { name?: boolean; thread?: boolean; build?: boolean } = {},
  extra: [string, ...Param[]][] = [],
): Where {
  const clauses: string[] = [];
  const params: Param[] = [];
  const add = (clause: string, ...p: Param[]) => {
    clauses.push(clause);
    params.push(...p);
  };
  if (q.since !== undefined) add(`${timeCol} >= ?`, q.since);
  if (q.before !== undefined) {
    if (q.before.key === undefined) add(`${timeCol} < ?`, q.before.t);
    else
      add(`(${timeCol} < ? OR (${timeCol} = ? AND id < ?))`, q.before.t, q.before.t, q.before.key);
  }
  if (q.session !== undefined) add('session = ?', q.session);
  if (opts.thread && q.thread !== undefined) add('thread = ?', q.thread);
  if (opts.build && q.build !== undefined) add('build = ?', q.build);
  if (opts.name && q.name !== undefined) add(...nameClause(q.name));
  for (const [c, ...p] of extra) add(c, ...p);
  for (const [c, ...p] of playersClause(q, q.since ?? 0)) add(c, ...p);
  return { sql: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '', params };
}

/** `frame.*` is a prefix; anything else is an exact name (as `pnpm logs --name`). */
function nameClause(name: string): [string, string] {
  if (name.endsWith('*')) {
    const prefix = name.slice(0, -1).replace(/[\\%_]/g, (c) => `\\${c}`);
    return ["name LIKE ? ESCAPE '\\'", `${prefix}%`];
  }
  return ['name = ?', name];
}

function likeText(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function parseJson(text: unknown): unknown {
  if (typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function all<T = Record<string, unknown>>(
  db: D1Database,
  sql: string,
  params: Param[],
): Promise<T[]> {
  return (
    await db
      .prepare(sql)
      .bind(...params)
      .all<T>()
  ).results;
}

/**
 * A page of rows, with the `before` cursor that fetches the next one. Rows are ordered
 * by (time, key) descending, and many rows share a time (a batch is stored with one
 * receive time), so the cursor carries both.
 */
function page(q: Query, rows: Record<string, unknown>[], timeCol: string, keyCol = 'id') {
  const last = rows.at(-1);
  const next =
    rows.length === q.limit && last && typeof last[timeCol] === 'number'
      ? { before: `${last[timeCol]},${String(last[keyCol])}` }
      : null;
  return { db: q.db, count: rows.length, rows, next };
}

// --- endpoints ------------------------------------------------------------------------

const withErrorData = (r: Record<string, unknown>) => ({ ...r, data: parseJson(r.data_json) });
const ERR_Q =
  "(message LIKE ? ESCAPE '\\' OR stack LIKE ? ESCAPE '\\' OR resolved_stack LIKE ? ESCAPE '\\' OR data_json LIKE ? ESCAPE '\\')";

async function errors(db: D1Database, q: Query) {
  const like = q.q ? likeText(q.q) : '';
  const extra: [string, ...Param[]][] = q.q ? [[ERR_Q, like, like, like, like]] : [];
  const w = where(q, 'last_seen', { thread: true, build: true }, extra);
  const sql = `SELECT * FROM errors${w.sql} ORDER BY last_seen DESC, id DESC LIMIT ?`;
  const rows = (await all(db, sql, [...w.params, q.limit])).map(withErrorData);
  return page(q, rows, 'last_seen');
}

async function reports(db: D1Database, q: Query) {
  const extra: [string, ...Param[]][] = [];
  if (q.type) extra.push(['type = ?', q.type]);
  if (q.q) extra.push(["body_json LIKE ? ESCAPE '\\'", likeText(q.q)]);
  if (q.tag) {
    const apiPath = `$."crash_report_api"."${q.tag.key}"`;
    const altPath = `$."crash_report"."${q.tag.key}"`;
    if (q.tag.value !== undefined) {
      extra.push([
        'json_valid(body_json) AND (' +
          'CAST(json_extract(body_json, ?) AS TEXT) = ? OR ' +
          'CAST(json_extract(body_json, ?) AS TEXT) = ?)',
        apiPath,
        q.tag.value,
        altPath,
        q.tag.value,
      ]);
    } else {
      extra.push([
        'json_valid(body_json) AND (' +
          'json_extract(body_json, ?) IS NOT NULL OR ' +
          'json_extract(body_json, ?) IS NOT NULL)',
        apiPath,
        altPath,
      ]);
    }
  }
  const w = where(q, 'received_at', { build: true }, extra);
  const rows = (
    await all(db, `SELECT * FROM reports${w.sql} ORDER BY received_at DESC, id DESC LIMIT ?`, [
      ...w.params,
      q.limit,
    ])
  ).map(({ body_json, ...r }) => {
    const body = parseJson(body_json);
    const crashReport = extractCrashReportTags(body);
    return crashReport ? { ...r, body, crashReport } : { ...r, body };
  });
  return page(q, rows, 'received_at');
}

async function events(db: D1Database, q: Query) {
  const w = where(q, 'received_at', { name: true, thread: true, build: true });
  const rows = (
    await all(db, `SELECT * FROM events${w.sql} ORDER BY received_at DESC, id DESC LIMIT ?`, [
      ...w.params,
      q.limit,
    ])
  ).map(({ data_json, ...r }) => ({ ...r, data: parseJson(data_json) }));
  return page(q, rows, 'received_at');
}

async function spans(db: D1Database, q: Query) {
  const extra: [string, ...Param[]][] = q.minDur !== undefined ? [['dur > ?', q.minDur]] : [];
  const w = where(q, 'received_at', { name: true, thread: true, build: true }, extra);
  const rows = await all(
    db,
    `SELECT * FROM spans${w.sql} ORDER BY received_at DESC, id DESC LIMIT ?`,
    [...w.params, q.limit],
  );
  return page(q, rows, 'received_at');
}

function aeConfig(env: Env): AnalyticsEngineConfig | undefined {
  if (!hasAnalyticsEngineConfig(env)) return undefined;
  return {
    accountId: env.CF_ACCOUNT_ID as string,
    apiToken: env.AE_API_TOKEN as string,
    ...(env.AE_DATASET ? { dataset: env.AE_DATASET } : {}),
  };
}

function aeFilter(q: Query): AnalyticsBaseFilter {
  const filter: AnalyticsBaseFilter = { limit: q.limit };
  if (q.since !== undefined) filter.since = q.since;
  if (q.before !== undefined) filter.beforeT = q.before.t;
  if (q.thread !== undefined) filter.thread = q.thread;
  if (q.build !== undefined) filter.build = q.build;
  if (q.name !== undefined) filter.name = q.name;
  return filter;
}

function aePage<T extends { t: number }>(q: Query, rows: T[]) {
  const last = rows.at(-1);
  const next =
    rows.length === q.limit && last && typeof last.t === 'number'
      ? { before: String(last.t) }
      : null;
  return { db: q.db, source: 'analytics-engine' as const, count: rows.length, rows, next };
}

async function queryWithAnalyticsFallback<TAe, TD1>(
  endpoint: 'perf' | 'counts' | 'frames',
  env: Env,
  q: Query,
  runAe: (cfg: AnalyticsEngineConfig) => Promise<TAe>,
  runD1: () => Promise<TD1>,
): Promise<TAe | TD1> {
  // Analytics Engine holds production metrics without session IDs; preview, session-scoped
  // and `players=1` queries read D1 directly, and AE errors fall back cleanly.
  const cfg =
    q.db === 'prod' && q.session === undefined && !q.players ? aeConfig(env) : undefined;
  if (cfg) {
    try {
      return await runAe(cfg);
    } catch (err) {
      console.error(
        JSON.stringify({
          arcward: 'analytics-engine-fallback',
          endpoint,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }
  return runD1();
}

async function perf(db: D1Database, q: Query, env: Env, fetchFn: typeof fetch) {
  return queryWithAnalyticsFallback(
    'perf',
    env,
    q,
    async (cfg) => aePage(q, await queryAnalyticsPerf(cfg, aeFilter(q), fetchFn)),
    async () => {
      const w = where(q, 'received_at', { name: true, thread: true, build: true });
      const rows = await all(
        db,
        `SELECT * FROM hists${w.sql} ORDER BY received_at DESC, id DESC LIMIT ?`,
        [...w.params, q.limit],
      );
      return { ...page(q, rows, 'received_at'), source: 'd1' as const };
    },
  );
}

async function counts(db: D1Database, q: Query, env: Env, fetchFn: typeof fetch) {
  return queryWithAnalyticsFallback(
    'counts',
    env,
    q,
    async (cfg) => aePage(q, await queryAnalyticsCounts(cfg, aeFilter(q), fetchFn)),
    async () => {
      const w = where(q, 'received_at', { name: true, thread: true, build: true });
      const rows = await all(
        db,
        `SELECT * FROM counts${w.sql} ORDER BY received_at DESC, id DESC LIMIT ?`,
        [...w.params, q.limit],
      );
      return { ...page(q, rows, 'received_at'), source: 'd1' as const };
    },
  );
}

/** Histograms summarised per thread and name, slowest p95 first (`pnpm logs frames`). */
async function frames(db: D1Database, q: Query, env: Env, fetchFn: typeof fetch) {
  return queryWithAnalyticsFallback(
    'frames',
    env,
    q,
    async (cfg) => {
      const rows = await queryAnalyticsFrames(
        cfg,
        {
          ...(q.since !== undefined ? { since: q.since } : {}),
          ...(q.before !== undefined ? { beforeT: q.before.t } : {}),
          ...(q.build !== undefined ? { build: q.build } : {}),
          budget: q.budget,
          limit: q.limit,
        },
        fetchFn,
      );
      return {
        db: q.db,
        source: 'analytics-engine' as const,
        budget: q.budget,
        count: rows.length,
        rows,
      };
    },
    async () => {
      const w = where(q, 'received_at', { build: true });
      const rows = await all(
        db,
        'SELECT thread, name, count(*) AS windows, sum(count) AS samples,' +
          ' sum(p50 * count) / max(sum(count), 1) AS p50, max(p95) AS p95, max(p99) AS p99,' +
          ` max(max) AS max, sum(p95 > ?) AS overBudget FROM hists${w.sql}` +
          ' GROUP BY thread, name ORDER BY p95 DESC LIMIT ?',
        [q.budget, ...w.params, q.limit],
      );
      return { db: q.db, source: 'd1' as const, budget: q.budget, count: rows.length, rows };
    },
  );
}

const FRAME_NAME_SQL = "(name = 'frame' OR (name GLOB 'frame.?*' AND name NOT GLOB 'frame.*.*'))";

interface SlowFrame {
  id: string;
  kind: 'span' | 'loaf';
  session: string;
  thread: string;
  name: string;
  t0: number;
  ms: number;
  approx: boolean;
  window: [number, number];
  data?: unknown;
  styleDuration?: number | null;
  forcedStyleDuration?: number | null;
  blockingDuration?: number | null;
  scriptSource?: string | null;
  invoker?: string | null;
  scripts?: ReturnType<typeof extractLoafDetails>['scripts'];
  spans: Record<string, unknown>[];
}

/** Frames and long animation frames over budget, with their spans (`pnpm logs slow`). */
async function slow(db: D1Database, q: Query) {
  const frames: SlowFrame[] = [];
  const spanW = where(q, 'received_at', {}, [['dur > ?', q.budget], [FRAME_NAME_SQL]]);
  for (const s of await all<{
    id: string;
    session: string;
    thread: string;
    name: string;
    t0: number;
    dur: number;
  }>(db, `SELECT * FROM spans${spanW.sql} ORDER BY t0 DESC LIMIT ?`, [...spanW.params, q.limit])) {
    frames.push({
      id: s.id,
      kind: 'span',
      session: s.session,
      thread: s.thread,
      name: s.name,
      t0: s.t0,
      ms: s.dur,
      approx: false,
      window: [s.t0, s.t0 + s.dur],
      spans: [],
    });
  }
  const loafW = where(q, 'received_at', {}, [
    ["name = 'loaf'"],
    [
      "json_valid(data_json) AND typeof(json_extract(data_json, '$.ms')) IN ('integer', 'real')" +
        " AND json_extract(data_json, '$.ms') > ? AND json_extract(data_json, '$.ms') < 9e999",
      q.budget,
    ],
  ]);
  for (const e of await all<{
    id: string;
    session: string;
    thread: string;
    name: string;
    t: number;
    data_json: string;
  }>(db, `SELECT * FROM events${loafW.sql} ORDER BY t DESC LIMIT ?`, [...loafW.params, q.limit])) {
    const parsed = parseJson(e.data_json);
    const d =
      typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as { ms?: unknown; start?: unknown })
        : {};
    const ms = typeof d.ms === 'number' && Number.isFinite(d.ms) && d.ms >= 0 ? d.ms : 0;
    const hasStart = typeof d.start === 'number' && Number.isFinite(d.start);
    const baseT = typeof e.t === 'number' && Number.isFinite(e.t) ? e.t : 0;
    const t0 = hasStart ? (d.start as number) : baseT - ms;
    const details = extractLoafDetails(d);
    frames.push({
      id: e.id,
      kind: 'loaf',
      session: e.session,
      thread: e.thread,
      name: e.name,
      t0,
      ms,
      approx: !hasStart,
      window: [hasStart ? t0 : t0 - LOAF_SLACK_MS, t0 + ms],
      data: d,
      ...(details.styleDuration !== null ? { styleDuration: details.styleDuration } : {}),
      ...(details.forcedStyleDuration !== null
        ? { forcedStyleDuration: details.forcedStyleDuration }
        : {}),
      ...(details.blockingDuration !== null ? { blockingDuration: details.blockingDuration } : {}),
      ...(details.scriptSource !== null ? { scriptSource: details.scriptSource } : {}),
      ...(details.invoker !== null ? { invoker: details.invoker } : {}),
      ...(details.scripts.length > 0 ? { scripts: details.scripts } : {}),
      spans: [],
    });
  }
  frames.sort((a, b) => b.t0 - a.t0);
  frames.length = Math.min(frames.length, q.limit);

  // The longest span of each session bounds the overlap search below (see
  // tools/logs queries.ts). D1 takes at most 100 bound values a query and runs a batch
  // in one round trip, so both steps go in chunks.
  const longest = new Map<string, number>();
  const sessionIds = [...new Set(frames.map((f) => f.session))];
  for (let i = 0; i < sessionIds.length; i += 90) {
    const ids = sessionIds.slice(i, i + 90);
    for (const r of await all<{ session: string; d: number | null }>(
      db,
      `SELECT session, max(dur) AS d FROM spans WHERE session IN (${ids.map(() => '?').join(', ')}) GROUP BY session`,
      ids,
    )) {
      longest.set(r.session, r.d ?? 0);
    }
  }
  const inside = db.prepare(
    'SELECT * FROM spans WHERE session = ? AND t0 >= ? AND t0 < ? AND t0 + dur > ? AND id != ?' +
      ' ORDER BY dur DESC LIMIT ?',
  );
  for (let i = 0; i < frames.length; i += BATCH) {
    const chunk = frames.slice(i, i + BATCH);
    const results = await db.batch<Record<string, unknown>>(
      chunk.map((fr) =>
        inside.bind(
          fr.session,
          fr.window[0] - (longest.get(fr.session) ?? 0),
          fr.window[1],
          fr.window[0],
          fr.id,
          SPANS_PER_FRAME,
        ),
      ),
    );
    chunk.forEach((fr, j) => {
      fr.spans = results[j]?.results ?? [];
    });
  }

  const histW = where(q, 'received_at', {}, [
    ['p95 > ?', q.budget],
    ["(name = 'frame' OR name LIKE 'frame.%')"],
  ]);
  const hists = await all(
    db,
    `SELECT session, thread, name, t, count, p50, p95, p99, max FROM hists${histW.sql} ORDER BY t DESC LIMIT ?`,
    [...histW.params, q.limit],
  );
  return { db: q.db, budget: q.budget, frames, hists };
}

/** One row per browser session (visit) seen in the window, newest first. */
async function sessions(db: D1Database, q: Query, now: number) {
  const since = Math.max(0, q.since ?? now - DEFAULT_SESSIONS_WINDOW_MS);
  const before = q.before ?? { t: Number.MAX_SAFE_INTEGER };
  // D1 allows few terms in a compound SELECT, so each table is grouped on its own and
  // the groups are merged here.
  const tables = [
    ['events', 'received_at'],
    ['spans', 'received_at'],
    ['hists', 'received_at'],
    ['counts', 'received_at'],
    ['reports', 'received_at'],
    ['errors', 'last_seen'],
  ] as const;
  interface Group {
    session: string;
    first_seen: number;
    last_seen: number;
    n: number;
    build: string | null;
    address: string | null;
  }
  const players = playersAnd(q, since);
  const groups = await Promise.all(
    tables.map(([t, time]) =>
      all<Group>(
        db,
        `SELECT session, min(${time}) AS first_seen, max(${time}) AS last_seen, count(*) AS n,` +
          ` max(build) AS build, ${t === 'reports' ? 'NULL' : 'max(address)'} AS address` +
          ` FROM ${t} WHERE ${time} >= ? AND session IS NOT NULL${players.sql} GROUP BY session`,
        [since, ...players.params],
      ),
    ),
  );
  const bySession = new Map<
    string,
    Record<string, unknown> & { last_seen: number; first_seen: number }
  >();
  groups.forEach((rows, i) => {
    const table = tables[i]?.[0] as string;
    for (const g of rows) {
      const firstSeen = Number.isFinite(g.first_seen) ? g.first_seen : 0;
      const lastSeen = Number.isFinite(g.last_seen) ? g.last_seen : 0;
      const n = Number.isFinite(g.n) ? g.n : 0;
      let s = bySession.get(g.session);
      if (!s) {
        s = {
          session: g.session,
          first_seen: firstSeen,
          last_seen: lastSeen,
          records: 0,
          events: 0,
          spans: 0,
          hists: 0,
          counts: 0,
          reports: 0,
          errors: 0,
          build: null,
          address: null,
        };
        bySession.set(g.session, s);
      }
      s.first_seen = Math.min(s.first_seen, firstSeen);
      s.last_seen = Math.max(s.last_seen, lastSeen);
      s.records = (s.records as number) + n;
      s[table] = n;
      s.build ??= g.build;
      s.address ??= g.address;
    }
  });
  const rows = [...bySession.values()]
    .filter(
      (s) =>
        s.last_seen < before.t ||
        (s.last_seen === before.t &&
          before.key !== undefined &&
          (s.session as string) < before.key),
    )
    .sort((a, b) => {
      if (b.last_seen !== a.last_seen) return b.last_seen - a.last_seen;
      const bs = String(b.session ?? '');
      const as = String(a.session ?? '');
      return bs < as ? -1 : bs > as ? 1 : 0;
    })
    .slice(0, q.limit);
  return { ...page(q, rows, 'last_seen', 'session'), since };
}

/**
 * Everything one session sent, by table, oldest first: at most `limit` rows per table
 * (default and max `SESSION_DETAIL_LIMIT`) from `offset`. `truncated` names the tables
 * with more rows; `next.offset` fetches them.
 */
async function sessionDetail(db: D1Database, q: Query, id: string, params: URLSearchParams) {
  const rawLimit = num('limit', params.get('limit'));
  const limit =
    rawLimit === undefined
      ? SESSION_DETAIL_LIMIT
      : Math.max(1, Math.min(SESSION_DETAIL_LIMIT, Math.floor(rawLimit)));
  const get = (table: string, order: string) =>
    all(db, `SELECT * FROM ${table} WHERE session = ? ORDER BY ${order}, id LIMIT ? OFFSET ?`, [
      id,
      limit + 1,
      q.offset,
    ]);
  const names = ['events', 'spans', 'hists', 'counts', 'errors', 'reports'] as const;
  const order = {
    events: 't',
    spans: 't0',
    hists: 't',
    counts: 't',
    errors: 'last_seen',
    reports: 'received_at',
  };
  const results = await Promise.all(names.map((n) => get(n, order[n])));
  const out: Record<string, Record<string, unknown>[]> = {};
  const truncated: string[] = [];
  names.forEach((n, i) => {
    const r = results[i] ?? [];
    if (r.length > limit) truncated.push(n);
    out[n] = r.slice(0, limit);
  });
  const nextOffset = q.offset + limit;
  return {
    db: q.db,
    session: id,
    offset: q.offset,
    limit,
    truncated,
    next: truncated.length && Number.isSafeInteger(nextOffset) ? { offset: nextOffset } : null,
    events: (out.events ?? []).map(({ data_json, ...r }) => ({ ...r, data: parseJson(data_json) })),
    spans: out.spans,
    hists: out.hists,
    counts: out.counts,
    errors: (out.errors ?? []).map(withErrorData),
    reports: (out.reports ?? []).map(({ body_json, ...r }) => ({
      ...r,
      body: parseJson(body_json),
    })),
  };
}

/** Totals for the window and the noisiest errors: the dashboard's first screen. */
async function capabilities(
  db: D1Database,
  q: Query,
  now: number,
  env: Env,
  includeRecent: boolean,
  fetchFn: typeof fetch = fetch,
) {
  const since = Math.max(0, q.since ?? now - DEFAULT_SESSIONS_WINDOW_MS);
  return queryChromeCapabilities(db, {
    dbName: q.db,
    env,
    since,
    build: q.build,
    session: q.session,
    includeRecent,
    limit: q.limit,
    fetchFn,
  });
}

/** Totals for the window and the noisiest errors: the dashboard's first screen. */
async function summary(
  db: D1Database,
  q: Query,
  now: number,
  env: Env,
  fetchFn: typeof fetch = fetch,
) {
  const since = Math.max(0, q.since ?? now - DEFAULT_SESSIONS_WINDOW_MS);
  // `players=1` adds one clause (and one bound value) after each time bound.
  const pl = playersAnd(q, since);
  const P = pl.sql;
  const PP = pl.params;
  const one = async (sql: string, ...p: Param[]) =>
    (
      await db
        .prepare(sql)
        .bind(...p)
        .first<{ n: number }>()
    )?.n ?? 0;
  const [
    errorsSeen,
    errorHits,
    reportsN,
    eventsN,
    spansN,
    histsN,
    sessionsN,
    byType,
    topErrors,
    builds,
    crashTagRows,
    loafEventRows,
    loafHistRows,
    capabilitiesReport,
  ] = await Promise.all([
    one(`SELECT count(*) AS n FROM errors WHERE last_seen >= ?${P}`, since, ...PP),
    one(`SELECT coalesce(sum(count), 0) AS n FROM errors WHERE last_seen >= ?${P}`, since, ...PP),
    one(`SELECT count(*) AS n FROM reports WHERE received_at >= ?${P}`, since, ...PP),
    one(`SELECT count(*) AS n FROM events WHERE received_at >= ?${P}`, since, ...PP),
    one(`SELECT count(*) AS n FROM spans WHERE received_at >= ?${P}`, since, ...PP),
    one(`SELECT count(*) AS n FROM hists WHERE received_at >= ?${P}`, since, ...PP),
    one(
      // Every table a session can appear in, as /sessions counts them. D1 limits the
      // terms of one compound SELECT, so the union is split in two.
      'SELECT count(DISTINCT session) AS n FROM (' +
        'SELECT session FROM (SELECT session FROM events WHERE received_at >= ?1' +
        ' UNION ALL SELECT session FROM spans WHERE received_at >= ?1' +
        ' UNION ALL SELECT session FROM hists WHERE received_at >= ?1)' +
        ' UNION ALL SELECT session FROM (SELECT session FROM counts WHERE received_at >= ?1' +
        ' UNION ALL SELECT session FROM reports WHERE received_at >= ?1' +
        ` UNION ALL SELECT session FROM errors WHERE last_seen >= ?1))${P ? ` WHERE 1${P.replace('?', '?2')}` : ''}`,
      since,
      ...PP,
    ),
    all(
      db,
      `SELECT type, count(*) AS n FROM reports WHERE received_at >= ?${P} GROUP BY type ORDER BY n DESC`,
      [since, ...PP],
    ),
    all(
      db,
      'SELECT fingerprint, message, count, first_seen, last_seen, thread, build FROM errors' +
        ` WHERE last_seen >= ?${P} ORDER BY count DESC LIMIT 10`,
      [since, ...PP],
    ),
    all(
      db,
      'SELECT build, count(DISTINCT session) AS sessions, max(received_at) AS last_seen FROM events' +
        ` WHERE received_at >= ?${P} AND build IS NOT NULL GROUP BY build ORDER BY last_seen DESC LIMIT 10`,
      [since, ...PP],
    ),
    all<{ body_json: string }>(
      db,
      `SELECT body_json FROM reports WHERE received_at >= ?${P} AND type = 'crash'` +
        ' ORDER BY received_at DESC LIMIT 500',
      [since, ...PP],
    ),
    all<{ data_json: string | null }>(
      db,
      `SELECT data_json FROM events WHERE received_at >= ?${P} AND name = 'loaf'` +
        ' ORDER BY received_at DESC LIMIT 500',
      [since, ...PP],
    ),
    all<{
      name: string;
      windows: number;
      samples: number;
      p50: number;
      p95: number;
      p99: number;
      max: number;
    }>(
      db,
      'SELECT name, count(*) AS windows, sum(count) AS samples,' +
        ' sum(p50 * count) / max(sum(count), 1) AS p50, max(p95) AS p95, max(p99) AS p99,' +
        ` max(max) AS max FROM hists WHERE received_at >= ?${P} AND name IN ('main.loaf', 'main.loaf.style', 'main.loaf.forcedStyle')` +
        ' GROUP BY name',
      [since, ...PP],
    ),
    capabilities(db, q, now, env, false, fetchFn),
  ]);

  const crashTags: Record<string, Record<string, number>> = {};
  let crashReportsWithTags = 0;
  for (const row of crashTagRows) {
    const tags = extractCrashReportTags(parseJson(row.body_json));
    if (!tags) continue;
    crashReportsWithTags++;
    for (const [k, v] of Object.entries(tags)) {
      const valStr = String(v);
      let bucket = Object.hasOwn(crashTags, k) ? crashTags[k] : undefined;
      if (!bucket) {
        bucket = Object.create(null) as Record<string, number>;
        crashTags[k] = bucket;
      }
      bucket[valStr] = (Object.hasOwn(bucket, valStr) ? (bucket[valStr] ?? 0) : 0) + 1;
    }
  }

  let loafCount = 0;
  let maxMs = 0;
  let styleSum = 0;
  let styleCount = 0;
  let maxStyleDuration = 0;
  let forcedStyleSum = 0;
  let forcedStyleCount = 0;
  let maxForcedStyleDuration = 0;
  const scriptStats = new Map<
    string,
    { src: string | null; invoker: string | null; count: number; totalMs: number; maxMs: number }
  >();
  for (const row of loafEventRows) {
    loafCount++;
    const details = extractLoafDetails(parseJson(row.data_json));
    if (details.ms > maxMs) maxMs = details.ms;
    if (details.styleDuration !== null) {
      styleSum += details.styleDuration;
      styleCount++;
      if (details.styleDuration > maxStyleDuration) maxStyleDuration = details.styleDuration;
    }
    if (details.forcedStyleDuration !== null) {
      forcedStyleSum += details.forcedStyleDuration;
      forcedStyleCount++;
      if (details.forcedStyleDuration > maxForcedStyleDuration) {
        maxForcedStyleDuration = details.forcedStyleDuration;
      }
    }
    for (const s of details.scripts) {
      if (!s.src && !s.invoker) continue;
      const key = `${s.src ?? ''}\0${s.invoker ?? ''}`;
      const existing = scriptStats.get(key);
      if (existing) {
        existing.count++;
        existing.totalMs += s.ms;
        if (s.ms > existing.maxMs) existing.maxMs = s.ms;
      } else {
        scriptStats.set(key, {
          src: s.src,
          invoker: s.invoker,
          count: 1,
          totalMs: s.ms,
          maxMs: s.ms,
        });
      }
    }
  }
  const topScripts = [...scriptStats.values()]
    .sort((a, b) => b.totalMs - a.totalMs || b.count - a.count)
    .slice(0, 10);
  const loafHistograms: Record<
    string,
    { windows: number; samples: number; p50: number; p95: number; p99: number; max: number }
  > = {};
  for (const h of loafHistRows) {
    loafHistograms[h.name] = {
      windows: h.windows,
      samples: h.samples,
      p50: h.p50,
      p95: h.p95,
      p99: h.p99,
      max: h.max,
    };
  }

  return {
    db: q.db,
    analyticsEngine: q.db === 'prod' && hasAnalyticsEngineConfig(env),
    since,
    now,
    totals: {
      errors: errorsSeen,
      errorHits,
      reports: reportsN,
      events: eventsN,
      spans: spansN,
      hists: histsN,
      sessions: sessionsN,
    },
    reportsByType: byType,
    crashReportsWithTags,
    crashTags,
    loafSummary: {
      count: loafCount,
      maxMs,
      avgStyleDuration: styleCount > 0 ? styleSum / styleCount : null,
      maxStyleDuration: styleCount > 0 ? maxStyleDuration : null,
      avgForcedStyleDuration: forcedStyleCount > 0 ? forcedStyleSum / forcedStyleCount : null,
      maxForcedStyleDuration: forcedStyleCount > 0 ? maxForcedStyleDuration : null,
      histograms: loafHistograms,
      topScripts,
    },
    topErrors,
    builds,
    capabilities: capabilitiesReport,
  };
}

// --- index ----------------------------------------------------------------------------

const COMMON = {
  db: 'prod (default) or preview: which database to read (preview only in production)',
  since: 'only rows at or after: 30s, 15m, 24h, 7d, epoch ms, ISO time, or all',
  before: 'paging cursor: pass next.before from a page to get the next one (or epoch ms)',
  limit: `at most this many rows (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT})`,
  session: 'only this session id (one browser visit)',
  players:
    '1: leave out automated sessions (navigator.webdriver) and sessions on a software GPU (SwiftShader, llvmpipe, fallback adapter), i.e. agents\' test runs; perf/counts/frames then read D1 (not perf groupBy, perf/center or capabilities)',
};

export const API_INDEX = {
  about:
    'Arcward telemetry, read-only. Times are epoch ms. Lists are newest first and page with next.before. See docs/ops/admin.md.',
  auth: 'Cloudflare Access: a browser signed in as Paul, or headers CF-Access-Client-Id and CF-Access-Client-Secret of an Access service token.',
  common: COMMON,
  endpoints: {
    [`${API_PREFIX}/summary`]: {
      about:
        'totals, report types, Chrome capabilities summary, top errors and builds (default since 24h)',
      params: ['db', 'since', 'build', 'session', 'players'],
    },
    [`${API_PREFIX}/capabilities`]: {
      about:
        'Chrome Capabilities telemetry: storage.persist() grant rates, navigator.cpuPerformance tiers, Compute Pressure states, and WebGPU compatibility-mode probes (default since 24h)',
      params: ['db', 'since', 'build', 'session', 'limit'],
    },
    [`${API_PREFIX}/errors`]: {
      about: 'errors grouped by fingerprint, by last_seen',
      params: ['...common', 'thread', 'build', 'q (text in message or stack)'],
    },
    [`${API_PREFIX}/reports`]: {
      about:
        'browser reports: crash (incl. window.crashReport tags), deprecation, intervention, coop, coep...',
      params: ['...common', 'type', 'build', 'tag (key or key:value)', 'q (text in body)'],
    },
    [`${API_PREFIX}/events`]: {
      about: 'obs events (loaf, navigation, ...)',
      params: ['...common', 'name (or prefix*)', 'thread', 'build'],
    },
    [`${API_PREFIX}/spans`]: {
      about: 'sampled spans',
      params: ['...common', 'name', 'thread', 'build', 'min_dur (ms)'],
    },
    [`${API_PREFIX}/perf`]: {
      about: 'histogram windows (or grouped command center when groupBy=build|gpu|device).',
      params: ['...common', 'name', 'thread', 'build', 'groupBy (build | gpu | device)'],
    },
    [`${API_PREFIX}/perf/center`]: {
      about: 'commit-correlated Cold-Boot Waterfall, FPS, GPU passes, downshifts, and /_/perf-run.',
      params: ['db', 'since', 'build', 'gpu', 'deviceClass', 'groupBy', 'limit'],
    },
    [`${API_PREFIX}/counts`]: {
      about: 'counters (AE on db=prod when configured, else D1).',
      params: ['...common', 'name', 'thread', 'build'],
    },
    [`${API_PREFIX}/frames`]: {
      about: 'histograms per thread and name (AE on db=prod when configured).',
      params: ['db', 'since', 'session', 'build', 'budget (ms)', 'limit', 'players'],
    },
    [`${API_PREFIX}/slow`]: {
      about: 'frames and LoAFs over budget with spans (pnpm logs slow)',
      params: ['db', 'since', 'session', 'budget (ms)', 'limit', 'players'],
    },
    [`${API_PREFIX}/sessions`]: {
      about: 'one row per session with record counts (default since 24h)',
      params: ['db', 'since', 'before', 'limit', 'players'],
    },
    [`${API_PREFIX}/sessions/<id>`]: {
      about: 'everything one session sent, oldest first; next.offset paginates',
      params: ['db', 'limit (per table, max 2000)', 'offset'],
    },
    [`${API_PREFIX}/activity`]: {
      about: 'live Human vs AI Agent shared-world activity',
      params: ['db', 'ring', 'author (all | agent | human)', 'limit (1..100)'],
    },
  },
};

/** Answers one `/admin/api/...` request. */
export async function handleAdminApi(
  request: Request,
  env: Env,
  now = Date.now(),
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed();
  }
  const url = parseRequestUrl(request);
  if (!url) return json({ error: 'invalid url' }, 400);
  const path = url.pathname.slice(API_PREFIX.length).replace(/\/+$/, '');
  if (path === '') return json(API_INDEX);
  let q: Query;
  try {
    q = parseQuery(url.searchParams, now);
  } catch (e) {
    if (e instanceof BadRequest) return json({ error: e.message }, 400);
    throw e;
  }
  const db = databaseFor(env, q.db);
  if (!db) return json({ error: 'the preview database is readable only from production' }, 400);
  switch (path) {
    case '/summary':
      return json(await summary(db, q, now, env, fetchFn));
    case '/capabilities':
      return json(await capabilities(db, q, now, env, true, fetchFn));
    case '/errors':
      return json(await errors(db, q));
    case '/reports':
      return json(await reports(db, q));
    case '/events':
      return json(await events(db, q));
    case '/spans':
      return json(await spans(db, q));
    case '/perf':
      if (url.searchParams.has('groupBy')) return handleAdminPerfApi(request, env, now, fetchFn);
      return json(await perf(db, q, env, fetchFn));
    case '/perf/center':
      return handleAdminPerfApi(request, env, now, fetchFn);
    case '/counts':
      return json(await counts(db, q, env, fetchFn));
    case '/frames':
      return json(await frames(db, q, env, fetchFn));
    case '/slow':
      return json(await slow(db, q));
    case '/sessions':
      return json(await sessions(db, q, now));
  }
  const m = /^\/sessions\/([^/]{1,200})$/.exec(path);
  if (m) {
    let id: string;
    try {
      id = decodeURIComponent(m[1] as string);
    } catch {
      return json({ error: 'invalid session id encoding' }, 400);
    }
    if (!id || id.includes('\0')) return json({ error: 'invalid session id' }, 400);
    return json(await sessionDetail(db, q, id, url.searchParams));
  }
  return json({ error: 'not found', see: API_PREFIX }, 404);
}

function databaseFor(env: Env, which: Query['db']): D1Database | undefined {
  return which === 'prod' ? env.OBS_DB : env.ENV === 'prod' ? env.OBS_DB_PREVIEW : undefined;
}
