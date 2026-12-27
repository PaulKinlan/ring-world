// Queries over the collector schema (apps/collector/migrations/). Every time is epoch ms:
// `received_at`, `first_seen` and `last_seen` are the collector's clock; `t` and `t0` are
// the browser's wall clock (obs `nowEpoch`), the same scale on every thread.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

export interface ClientFields {
  automation?: string | null;
  webdriver?: number | null;
  browser?: string | null;
  platform?: string | null;
  hardwareConcurrency?: number | null;
}
function clientFields({
  automation,
  webdriver,
  browser,
  platform,
  hardwareConcurrency,
}: ClientFields) {
  return { automation, webdriver, browser, platform, hardwareConcurrency };
}

export interface Filter {
  automation?: 'human' | 'agent' | 'all';
  since?: number;
  session?: string;
  limit: number;
}

export interface ErrorRow extends ClientFields {
  id: string;
  fingerprint: string;
  first_seen: number;
  last_seen: number;
  count: number;
  message: string;
  stack: string | null;
  resolved_stack?: string | null;
  data_json?: string | null;
  data?: unknown;
  build: string | null;
  gen: string | null;
  address: string | null;
  gpu: string | null;
  thread: string | null;
  session: string | null;
}

export interface ReportRow {
  id: string;
  received_at: number;
  type: string;
  url: string | null;
  user_agent_class: string | null;
  /** `body_json`, parsed. */
  body: unknown;
  build: string | null;
  session: string | null;
}

export interface EventRow extends ClientFields {
  id: string;
  received_at: number;
  session: string;
  thread: string;
  name: string;
  t: number;
  /** `data_json`, parsed. */
  data: unknown;
  build: string | null;
  address: string | null;
}

export interface SpanRow {
  id: string;
  received_at: number;
  session: string;
  thread: string;
  name: string;
  t0: number;
  dur: number;
  build: string | null;
  address: string | null;
}

export interface HistRow {
  id: string;
  received_at: number;
  session: string;
  thread: string;
  name: string;
  t: number;
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  build: string | null;
  gpu: string | null;
  address: string | null;
}

const DEFAULT_QUERY_LIMIT = 50;
const DEFAULT_FRAME_BUDGET_MS = 16.6;

function safeLimit(limit: number): number {
  return Number.isSafeInteger(limit) && limit >= 0 ? limit : DEFAULT_QUERY_LIMIT;
}

function safeBudget(budget: number): number {
  return Number.isFinite(budget) && budget > 0 ? budget : DEFAULT_FRAME_BUDGET_MS;
}

/** Builds `WHERE` clauses from the optional filters. */
function where(
  f: Partial<Filter>,
  timeCol: string,
  extra: ([string] | [string, SQLInputValue])[] = [],
): { sql: string; params: SQLInputValue[] } {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];
  if (f.since !== undefined) {
    if (!Number.isFinite(f.since)) {
      throw new RangeError(`since must be a finite epoch ms, got ${String(f.since)}`);
    }
    clauses.push(`${timeCol} >= ?`);
    params.push(f.since);
  }
  if (f.automation && f.automation !== 'all') {
    // Preserve the LEFT JOIN so SQLite can start with the time index.
    clauses.push('automation IS ?');
    params.push(f.automation);
  }
  if (f.session !== undefined) {
    clauses.push('session = ?');
    params.push(f.session);
  }
  for (const [clause, ...p] of extra) {
    clauses.push(clause);
    params.push(...p);
  }
  return { sql: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '', params };
}

function parseJson(text: unknown): unknown {
  if (typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Errors seen in the window, newest first. One row per fingerprint, with its count. */
export function queryErrors(db: DatabaseSync, f: Filter): ErrorRow[] {
  const w = where(f, 'last_seen');
  const rows = db
    .prepare(
      `SELECT * FROM errors LEFT JOIN session_clients USING(session)${w.sql} ORDER BY last_seen DESC LIMIT ?`,
    )
    .all(...w.params, safeLimit(f.limit)) as unknown as Array<Record<string, unknown>>;
  return rows.map((r) => ({ ...r, data: parseJson(r.data_json) }) as ErrorRow);
}

export function queryReports(db: DatabaseSync, f: Filter & { type?: string }): ReportRow[] {
  const w = where(f, 'received_at', f.type ? [['type = ?', f.type]] : []);
  const rows = db
    .prepare(`SELECT * FROM reports${w.sql} ORDER BY received_at DESC LIMIT ?`)
    .all(...w.params, safeLimit(f.limit)) as Record<string, unknown>[];
  return rows.map(({ body_json, ...r }) => ({ ...r, body: parseJson(body_json) }) as ReportRow);
}

/** `frame.*` -> a LIKE prefix; anything else is an exact name. */
function nameClause(name: string): [string, SQLInputValue] {
  if (name.endsWith('*')) {
    const prefix = name.slice(0, -1).replace(/[\\%_]/g, (c) => `\\${c}`);
    return ["name LIKE ? ESCAPE '\\'", `${prefix}%`];
  }
  return ['name = ?', name];
}

export function queryEvents(db: DatabaseSync, f: Filter & { name?: string }): EventRow[] {
  const w = where(f, 'received_at', f.name ? [nameClause(f.name)] : []);
  const rows = db
    .prepare(
      `SELECT * FROM events LEFT JOIN session_clients USING(session)${w.sql} ORDER BY t DESC LIMIT ?`,
    )
    .all(...w.params, safeLimit(f.limit)) as Record<string, unknown>[];
  return rows.map(eventRow);
}

function eventRow({ data_json, ...r }: Record<string, unknown>): EventRow {
  return { ...r, data: parseJson(data_json) } as EventRow;
}

// --- slow -----------------------------------------------------------------------------

/** A span is a whole frame when it is named `frame` or `frame.<name>` (one dot). */
export function isFrameSpanName(name: string): boolean {
  return name === 'frame' || /^frame\.[^.]+$/.test(name);
}

/** `isFrameSpanName` in SQL, so it applies before LIMIT. */
const FRAME_NAME_SQL = "(name = 'frame' OR (name GLOB 'frame.?*' AND name NOT GLOB 'frame.*.*'))";

export interface SlowFrame extends ClientFields {
  /** The span's or event's row id. */
  id: string;
  /** `span`: a sampled frame span over budget. `loaf`: a long animation frame event. */
  kind: 'span' | 'loaf';
  session: string;
  thread: string;
  name: string;
  /** Start, epoch ms. For a `loaf` with no `start` in its data, estimated as `t - ms`. */
  t0: number;
  /** Measured duration. */
  ms: number;
  /** True when `t0` was estimated from the event time (see AGENTS.md). */
  approx: boolean;
  /**
   * The window its spans were matched in, epoch ms: `[t0, t0 + ms]`, widened by
   * `LOAF_SLACK_MS` at the start when `t0` is estimated.
   */
  window: [number, number];
  /** `loaf` only: the event data (blocking time, top scripts). */
  data?: unknown;
  /** Spans of the same session that overlap this frame, longest first. */
  spans: SpanRow[];
}

export interface SlowHist extends ClientFields {
  session: string;
  thread: string;
  name: string;
  t: number;
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface SlowReport {
  budget: number;
  frames: SlowFrame[];
  /** Histogram windows of frame times whose p95 is over budget. */
  hists: SlowHist[];
}

/** Spans listed under each slow frame. */
export const SPANS_PER_FRAME = 12;
/**
 * A long animation frame is reported by a PerformanceObserver callback after it ends, so
 * an event without `start` is placed at `[t - ms - LOAF_SLACK_MS, t]`.
 */
export const LOAF_SLACK_MS = 100;

/** Frames and long animation frames over `budget` ms, with the spans inside each. */
export function querySlow(db: DatabaseSync, f: Filter & { budget: number }): SlowReport {
  const limit = safeLimit(f.limit);
  const budget = safeBudget(f.budget);
  const frames: SlowFrame[] = [];

  // Both candidate lists are filtered fully in SQL and ordered newest first, so LIMIT
  // never hides a qualifying frame behind rows that would be dropped afterwards.
  const spanW = where(f, 'received_at', [['dur > ?', budget], [FRAME_NAME_SQL]]);
  const spanRows = db
    .prepare(
      `SELECT * FROM spans LEFT JOIN session_clients USING(session)${spanW.sql} ORDER BY t0 DESC LIMIT ?`,
    )
    .all(...spanW.params, limit) as unknown as (SpanRow & ClientFields)[];
  for (const s of spanRows) {
    frames.push({
      id: s.id,
      kind: 'span',
      ...clientFields(s),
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

  const loafW = where(f, 'received_at', [
    ["name = 'loaf'"],
    [
      "json_valid(data_json) AND typeof(json_extract(data_json, '$.ms')) IN ('integer', 'real')" +
        " AND json_extract(data_json, '$.ms') > ? AND json_extract(data_json, '$.ms') < 9e999",
      budget,
    ],
  ]);
  const loafs = db
    .prepare(
      `SELECT * FROM events LEFT JOIN session_clients USING(session)${loafW.sql} ORDER BY t DESC LIMIT ?`,
    )
    .all(...loafW.params, limit) as Record<string, unknown>[];
  for (const e of loafs.map(eventRow)) {
    const d =
      typeof e.data === 'object' && e.data !== null && !Array.isArray(e.data)
        ? (e.data as { ms?: unknown; start?: unknown })
        : {};
    const ms = typeof d.ms === 'number' && Number.isFinite(d.ms) ? d.ms : 0;
    const hasStart = typeof d.start === 'number' && Number.isFinite(d.start);
    const t0 = hasStart ? (d.start as number) : e.t - ms;
    frames.push({
      id: e.id,
      kind: 'loaf',
      ...clientFields(e),
      session: e.session,
      thread: e.thread,
      name: e.name,
      t0,
      ms,
      approx: !hasStart,
      window: [hasStart ? t0 : t0 - LOAF_SLACK_MS, t0 + ms],
      data: e.data,
      spans: [],
    });
  }

  frames.sort((a, b) => b.t0 - a.t0);
  frames.length = Math.min(frames.length, limit);

  // A span overlaps [t0, t0 + ms] when it starts before the end and ends after the start.
  // Bounding its start below by the session's longest span keeps this on the
  // (session, t0) index instead of scanning every earlier span.
  const longest = db.prepare('SELECT max(dur) AS d FROM spans WHERE session = ?');
  const inside = db.prepare(
    'SELECT * FROM spans WHERE session = ? AND t0 >= ? AND t0 < ? AND t0 + dur > ? AND id != ?' +
      ' ORDER BY dur DESC LIMIT ?',
  );
  const longestBySession = new Map<string, number>();
  for (const fr of frames) {
    let maxDur = longestBySession.get(fr.session);
    if (maxDur === undefined) {
      const rawMaxDur = (longest.get(fr.session) as { d: number | null } | undefined)?.d;
      maxDur = typeof rawMaxDur === 'number' && Number.isFinite(rawMaxDur) ? rawMaxDur : 0;
      longestBySession.set(fr.session, maxDur);
    }
    // `id != ?` leaves out the frame span itself, which overlaps its own window.
    fr.spans = inside.all(
      fr.session,
      fr.window[0] - maxDur,
      fr.window[1],
      fr.window[0],
      fr.id,
      SPANS_PER_FRAME,
    ) as unknown as SpanRow[];
  }

  const histW = where(f, 'received_at', [
    ['p95 > ?', budget],
    ["(name = 'frame' OR name LIKE 'frame.%')"],
  ]);
  const hists = (
    db
      .prepare(
        `SELECT * FROM hists LEFT JOIN session_clients USING(session)${histW.sql} ORDER BY t DESC LIMIT ?`,
      )
      .all(...histW.params, limit) as unknown as (HistRow & ClientFields)[]
  ).map(({ session, thread, name, t, count, p50, p95, p99, max, ...client }) => ({
    ...clientFields(client),
    session,
    thread,
    name,
    t,
    count,
    p50,
    p95,
    p99,
    max,
  }));

  return { budget, frames, hists };
}

// --- frames ---------------------------------------------------------------------------

export interface HistSummary {
  platform?: string | null;
  hardwareConcurrency?: number | null;
  quality?: string | null;
  budget?: number;
  thread: string;
  name: string;
  /** Histogram windows (one per 5 s per thread) in the range. */
  windows: number;
  /** Samples over all windows. */
  samples: number;
  /** Sample-weighted mean of the windows' p50. */
  p50: number;
  /** Worst window's p95 and p99, and the largest sample. */
  p95: number;
  p99: number;
  max: number;
  /** Windows whose p95 was over budget. */
  overBudget: number;
}

/** Keep the local grouping and thresholds aligned with the D1 /frames route. */
export function queryFrames(
  db: DatabaseSync,
  f: Filter & { budget: number; lowBudget?: number | undefined; highBudget?: number | undefined },
): HistSummary[] {
  const budget = safeBudget(f.budget);
  const limit = safeLimit(f.limit);
  const w = where(f, 'received_at');
  // Read-only snapshots can predate the nullable batch quality column.
  const source = db.prepare("SELECT 1 FROM pragma_table_info('hists') WHERE name = 'quality'").get()
    ? 'hists'
    : '(SELECT *, NULL AS quality FROM hists)';
  const rows = db
    .prepare(
      'SELECT thread, name, platform, hardwareConcurrency, quality, budget, count(*) AS windows, sum(count) AS samples,' +
        ' sum(p50 * count) / max(sum(count), 1) AS p50, max(p95) AS p95, max(p99) AS p99,' +
        ' max(max) AS max, sum(p95 > budget) AS overBudget' +
        ` FROM (SELECT *, CASE quality WHEN 'low' THEN ? WHEN 'high' THEN ? ELSE ? END AS budget FROM ${source})` +
        ` LEFT JOIN session_clients USING(session)${w.sql}` +
        ' GROUP BY thread, name, platform, hardwareConcurrency, quality ORDER BY p95 DESC LIMIT ?',
    )
    .all(
      safeBudget(f.lowBudget ?? budget),
      safeBudget(f.highBudget ?? budget),
      budget,
      ...w.params,
      limit,
    ) as unknown as HistSummary[];
  return rows;
}
