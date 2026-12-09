// Query builder and HTTP client for Cloudflare Workers Analytics Engine SQL API.
// Every user filter passes through strict finite checks or SQL literal escaping;
// dataset names must match a narrow identifier pattern.
import type { Env } from '../env.ts';

export const DEFAULT_AE_DATASET = 'arcward_obs';
export const DEFAULT_AE_TIMEOUT_MS = 8_000;
export const MAX_AE_TIMEOUT_MS = 60_000;
export const MAX_SQL_STRING_LEN = 1024;
export const AE_MAX_LIMIT = 1000;
/** ClickHouse `DateTime` (`UInt32`) upper bound in epoch seconds (`2106-02-07T06:28:15Z`). */
export const MAX_AE_DATETIME_S = 0xffff_ffff;

export class AnalyticsSqlError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AnalyticsSqlError';
    if (status !== undefined) this.status = status;
  }
}

export interface AnalyticsEngineConfig {
  accountId: string;
  apiToken: string;
  dataset?: string;
  timeoutMs?: number;
}

export interface AnalyticsBaseFilter {
  since?: number;
  beforeT?: number;
  thread?: string;
  build?: string;
  name?: string;
  limit: number;
  dataset?: string;
}

export interface AnalyticsFramesFilter extends AnalyticsBaseFilter {
  budget: number;
}

export interface AnalyticsFrameRow {
  thread: string;
  name: string;
  windows: number;
  samples: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  overBudget: number;
}

export interface AnalyticsPerfRow {
  thread: string;
  name: string;
  build: string;
  gpu: string;
  ring: string;
  t: number;
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface AnalyticsCountRow {
  thread: string;
  name: string;
  build: string;
  gpu: string;
  ring: string;
  t: number;
  value: number;
}

const DATASET_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;

/** True only in production when both Analytics Engine SQL API credentials are configured. */
export function hasAnalyticsEngineConfig(
  env: Pick<Env, 'ENV' | 'CF_ACCOUNT_ID' | 'AE_API_TOKEN'>,
): boolean {
  return (
    Boolean(env) &&
    env.ENV === 'prod' &&
    typeof env.CF_ACCOUNT_ID === 'string' &&
    Boolean(env.CF_ACCOUNT_ID.trim()) &&
    typeof env.AE_API_TOKEN === 'string' &&
    Boolean(env.AE_API_TOKEN.trim())
  );
}

/** Validates the Analytics Engine dataset identifier, falling back to `DEFAULT_AE_DATASET`. */
export function resolveDataset(raw?: string): string {
  if (raw !== undefined && typeof raw !== 'string') {
    throw new AnalyticsSqlError(`invalid Analytics Engine dataset identifier: "${String(raw)}"`);
  }
  const name = raw?.trim() || DEFAULT_AE_DATASET;
  if (!DATASET_RE.test(name)) {
    throw new AnalyticsSqlError(`invalid Analytics Engine dataset identifier: "${name}"`);
  }
  return name;
}

/** Validates and normalizes a positive row limit inside `1..AE_MAX_LIMIT`. */
export function clampLimit(limit: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    throw new AnalyticsSqlError(`invalid limit: ${String(limit)}`);
  }
  return Math.max(1, Math.min(AE_MAX_LIMIT, Math.floor(limit)));
}

/** Ensures numeric SQL inputs (`since`, `beforeT`, `budget`) are finite and non-negative. */
export function assertFiniteNonNegative(label: string, value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new AnalyticsSqlError(`invalid ${label}: ${String(value)}`);
  }
  return value;
}

/** Escapes a single-quoted string literal for ClickHouse-backed Analytics Engine SQL. */
export function escapeSqlString(value: string): string {
  if (typeof value !== 'string') {
    throw new AnalyticsSqlError('SQL string filter must be a string');
  }
  if (value.includes('\0')) {
    throw new AnalyticsSqlError('SQL string filter cannot contain NUL byte');
  }
  if (value.length > MAX_SQL_STRING_LEN) {
    throw new AnalyticsSqlError(`SQL string filter exceeds ${MAX_SQL_STRING_LEN} characters`);
  }
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
  return `'${escaped}'`;
}

/** Builds exact or trailing-`*` prefix matching on an Analytics Engine string column. */
export function buildNameClause(column: string, name: string): string {
  if (typeof column !== 'string' || !DATASET_RE.test(column)) {
    throw new AnalyticsSqlError(`invalid SQL column identifier: "${String(column)}"`);
  }
  if (typeof name !== 'string') {
    throw new AnalyticsSqlError('SQL name filter must be a string');
  }
  if (name.endsWith('*')) {
    const rawPrefix = name.slice(0, -1);
    const likePrefix = rawPrefix.replace(/[\\_%]/g, (ch) => `\\${ch}`);
    return `${column} LIKE ${escapeSqlString(`${likePrefix}%`)}`;
  }
  return `${column} = ${escapeSqlString(name)}`;
}

function buildWhere(kind: 'hist' | 'count', filter: AnalyticsBaseFilter): string {
  const clauses: string[] = [`blob1 = '${kind}'`];
  if (filter.since !== undefined) {
    const sinceMs = assertFiniteNonNegative('since', filter.since);
    const sinceS = Math.floor(sinceMs / 1000);
    if (sinceS > MAX_AE_DATETIME_S) {
      clauses.push('1 = 0');
    } else if (sinceMs > 0) {
      clauses.push(`timestamp >= toDateTime(${sinceS})`);
    }
  }
  if (filter.beforeT !== undefined) {
    const beforeMs = assertFiniteNonNegative('beforeT', filter.beforeT);
    const beforeS = Math.ceil(beforeMs / 1000);
    // Advance strictly to an older integer second so pagination with 1s timestamps makes progress.
    // Timestamps above ClickHouse's UInt32 DateTime max match every AE row without an upper bound.
    if (beforeS <= MAX_AE_DATETIME_S) {
      clauses.push(`timestamp < toDateTime(${beforeS})`);
    }
  }
  if (filter.thread !== undefined) clauses.push(`blob3 = ${escapeSqlString(filter.thread)}`);
  if (filter.build !== undefined) clauses.push(`blob4 = ${escapeSqlString(filter.build)}`);
  if (filter.name !== undefined) clauses.push(buildNameClause('blob2', filter.name));
  return clauses.join(' AND ');
}

/** Builds sample-interval weighted summary SQL matching `/admin/api/frames`. */
export function buildFramesSql(filter: AnalyticsFramesFilter): string {
  if (!filter || typeof filter !== 'object') {
    throw new AnalyticsSqlError('missing query filter');
  }
  const dataset = resolveDataset(filter.dataset);
  const budget = assertFiniteNonNegative('budget', filter.budget);
  const limit = clampLimit(filter.limit);
  const where = buildWhere('hist', filter);
  return [
    'SELECT',
    '  blob3 AS thread,',
    '  blob2 AS name,',
    '  sum(_sample_interval) AS windows,',
    '  sum(double5 * _sample_interval) AS samples,',
    '  sum(double1 * double5 * _sample_interval) / if(sum(double5 * _sample_interval) > 1, sum(double5 * _sample_interval), 1) AS p50,',
    '  max(double2) AS p95,',
    '  max(double3) AS p99,',
    '  max(double4) AS max,',
    `  sum(if(double2 > ${budget}, _sample_interval, 0)) AS overBudget`,
    `FROM ${dataset}`,
    `WHERE ${where}`,
    'GROUP BY thread, name',
    'ORDER BY p95 DESC',
    `LIMIT ${limit}`,
    'FORMAT JSON',
  ].join('\n');
}

/** Builds raw histogram-window SQL matching `/admin/api/perf`. */
export function buildPerfSql(filter: AnalyticsBaseFilter): string {
  if (!filter || typeof filter !== 'object') {
    throw new AnalyticsSqlError('missing query filter');
  }
  const dataset = resolveDataset(filter.dataset);
  const limit = clampLimit(filter.limit);
  const where = buildWhere('hist', filter);
  return [
    'SELECT',
    '  blob3 AS thread,',
    '  blob2 AS name,',
    '  blob4 AS build,',
    '  blob5 AS gpu,',
    '  blob6 AS ring,',
    '  toUnixTimestamp(timestamp) * 1000 AS t,',
    '  double5 AS count,',
    '  double1 AS p50,',
    '  double2 AS p95,',
    '  double3 AS p99,',
    '  double4 AS max',
    `FROM ${dataset}`,
    `WHERE ${where}`,
    'ORDER BY timestamp DESC',
    `LIMIT ${limit}`,
    'FORMAT JSON',
  ].join('\n');
}

/** Builds raw counter SQL matching `/admin/api/counts`. */
export function buildCountsSql(filter: AnalyticsBaseFilter): string {
  if (!filter || typeof filter !== 'object') {
    throw new AnalyticsSqlError('missing query filter');
  }
  const dataset = resolveDataset(filter.dataset);
  const limit = clampLimit(filter.limit);
  const where = buildWhere('count', filter);
  return [
    'SELECT',
    '  blob3 AS thread,',
    '  blob2 AS name,',
    '  blob4 AS build,',
    '  blob5 AS gpu,',
    '  blob6 AS ring,',
    '  toUnixTimestamp(timestamp) * 1000 AS t,',
    '  double1 AS value',
    `FROM ${dataset}`,
    `WHERE ${where}`,
    'ORDER BY timestamp DESC',
    `LIMIT ${limit}`,
    'FORMAT JSON',
  ].join('\n');
}

/** Executes a SQL statement against Cloudflare Workers Analytics Engine `FORMAT JSON` endpoint. */
export async function executeAnalyticsSql(
  config: AnalyticsEngineConfig,
  sql: string,
  fetchFn: typeof fetch = fetch,
): Promise<Record<string, unknown>[]> {
  if (!config || typeof config !== 'object') {
    throw new AnalyticsSqlError('missing Analytics Engine config');
  }
  const accountId = typeof config.accountId === 'string' ? config.accountId.trim() : '';
  const apiToken = typeof config.apiToken === 'string' ? config.apiToken.trim() : '';
  if (!accountId || !apiToken) {
    throw new AnalyticsSqlError('missing Cloudflare account id or Analytics Engine API token');
  }
  if (typeof sql !== 'string' || !sql.trim()) {
    throw new AnalyticsSqlError('missing Analytics Engine SQL query');
  }
  const timeoutMs =
    typeof config.timeoutMs === 'number' &&
    Number.isFinite(config.timeoutMs) &&
    config.timeoutMs > 0
      ? Math.min(MAX_AE_TIMEOUT_MS, Math.max(1, Math.floor(config.timeoutMs)))
      : DEFAULT_AE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(new AnalyticsSqlError(`Analytics Engine timed out after ${timeoutMs} ms`)),
    timeoutMs,
  );
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/analytics_engine/sql`;
  try {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'text/plain; charset=utf-8',
      },
      body: sql,
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new AnalyticsSqlError(
        `Analytics Engine HTTP ${res.status}: ${text.slice(0, 200)}`,
        res.status,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new AnalyticsSqlError(
        `Analytics Engine returned invalid JSON: ${text.slice(0, 120)}`,
        undefined,
        { cause: err },
      );
    }
    const obj =
      typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as { data?: unknown; errors?: unknown })
        : null;
    if (!obj) {
      throw new AnalyticsSqlError('Analytics Engine returned non-object JSON response');
    }
    if (Array.isArray(obj.errors) && obj.errors.length > 0) {
      let errText: string;
      try {
        errText = JSON.stringify(obj.errors[0]) ?? String(obj.errors[0]);
      } catch {
        errText = String(obj.errors[0]);
      }
      throw new AnalyticsSqlError(`Analytics Engine error: ${errText.slice(0, 200)}`);
    }
    if (!Array.isArray(obj.data)) {
      throw new AnalyticsSqlError('Analytics Engine JSON response missing "data" array');
    }
    return obj.data as Record<string, unknown>[];
  } catch (err) {
    if (err instanceof AnalyticsSqlError) throw err;
    if (controller.signal.aborted) {
      const reason = controller.signal.reason;
      if (reason instanceof AnalyticsSqlError) throw reason;
      throw new AnalyticsSqlError(`Analytics Engine timed out after ${timeoutMs} ms`, undefined, {
        cause: err,
      });
    }
    throw new AnalyticsSqlError(
      `Analytics Engine request failed: ${err instanceof Error ? err.message : String(err)}`,
      undefined,
      { cause: err },
    );
  } finally {
    clearTimeout(timer);
  }
}

function numField(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function strField(value: unknown): string {
  if (typeof value === 'string') return value;
  return value == null ? '' : String(value);
}

function isRecordRow(row: unknown): row is Record<string, unknown> {
  return typeof row === 'object' && row !== null && !Array.isArray(row);
}

/** Queries `/admin/api/frames` aggregates from Workers Analytics Engine. */
export async function queryAnalyticsFrames(
  config: AnalyticsEngineConfig,
  filter: AnalyticsFramesFilter,
  fetchFn: typeof fetch = fetch,
): Promise<AnalyticsFrameRow[]> {
  if (!config || typeof config !== 'object') {
    throw new AnalyticsSqlError('missing Analytics Engine config');
  }
  if (!filter || typeof filter !== 'object') {
    throw new AnalyticsSqlError('missing query filter');
  }
  const sql = buildFramesSql({ ...filter, dataset: filter.dataset ?? config.dataset });
  const rows = await executeAnalyticsSql(config, sql, fetchFn);
  return rows.filter(isRecordRow).map((r) => ({
    thread: strField(r.thread),
    name: strField(r.name),
    windows: numField(r.windows),
    samples: numField(r.samples),
    p50: numField(r.p50),
    p95: numField(r.p95),
    p99: numField(r.p99),
    max: numField(r.max),
    overBudget: numField(r.overBudget),
  }));
}

/** Queries `/admin/api/perf` histogram windows from Workers Analytics Engine. */
export async function queryAnalyticsPerf(
  config: AnalyticsEngineConfig,
  filter: AnalyticsBaseFilter,
  fetchFn: typeof fetch = fetch,
): Promise<AnalyticsPerfRow[]> {
  if (!config || typeof config !== 'object') {
    throw new AnalyticsSqlError('missing Analytics Engine config');
  }
  if (!filter || typeof filter !== 'object') {
    throw new AnalyticsSqlError('missing query filter');
  }
  const sql = buildPerfSql({ ...filter, dataset: filter.dataset ?? config.dataset });
  const rows = await executeAnalyticsSql(config, sql, fetchFn);
  return rows.filter(isRecordRow).map((r) => ({
    thread: strField(r.thread),
    name: strField(r.name),
    build: strField(r.build),
    gpu: strField(r.gpu),
    ring: strField(r.ring),
    t: numField(r.t),
    count: numField(r.count),
    p50: numField(r.p50),
    p95: numField(r.p95),
    p99: numField(r.p99),
    max: numField(r.max),
  }));
}

/** Queries `/admin/api/counts` counter points from Workers Analytics Engine. */
export async function queryAnalyticsCounts(
  config: AnalyticsEngineConfig,
  filter: AnalyticsBaseFilter,
  fetchFn: typeof fetch = fetch,
): Promise<AnalyticsCountRow[]> {
  if (!config || typeof config !== 'object') {
    throw new AnalyticsSqlError('missing Analytics Engine config');
  }
  if (!filter || typeof filter !== 'object') {
    throw new AnalyticsSqlError('missing query filter');
  }
  const sql = buildCountsSql({ ...filter, dataset: filter.dataset ?? config.dataset });
  const rows = await executeAnalyticsSql(config, sql, fetchFn);
  return rows.filter(isRecordRow).map((r) => ({
    thread: strField(r.thread),
    name: strField(r.name),
    build: strField(r.build),
    gpu: strField(r.gpu),
    ring: strField(r.ring),
    t: numField(r.t),
    value: numField(r.value),
  }));
}
