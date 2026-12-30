// Query builder and HTTP client for Cloudflare Workers Analytics Engine SQL API.
// Every user filter passes through strict finite checks or SQL literal escaping;
// dataset names must match a narrow identifier pattern.
import type { Env } from '../env.ts';

export const DEFAULT_AE_DATASET = 'arcward_obs';
export const DEFAULT_AE_TIMEOUT_MS = 8_000;
export const MAX_AE_TIMEOUT_MS = 60_000;
export const MAX_SQL_STRING_LEN = 1024;
export const AE_MAX_LIMIT = 1000;
/** Maximum Analytics Engine HTTP response payload size accepted (8 MiB). */
export const MAX_AE_RESPONSE_BYTES = 8 * 1024 * 1024;
/** ClickHouse `DateTime` (`UInt32`) upper bound in epoch seconds (`2106-02-07T06:28:15Z`). */
export const MAX_AE_DATETIME_S = 0xffff_ffff;

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

async function readResponseBounded(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers?.get('Content-Length') ?? 'NaN');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new AnalyticsSqlError(`Analytics Engine response exceeds ${maxBytes} bytes`, res.status);
  }
  if (!res.body) {
    const text = await res.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new AnalyticsSqlError(
        `Analytics Engine response exceeds ${maxBytes} bytes`,
        res.status,
      );
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let completed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new AnalyticsSqlError(
          `Analytics Engine response exceeds ${maxBytes} bytes`,
          res.status,
        );
      }
      chunks.push(value);
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(out);
}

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
  lowBudget?: number | undefined;
  highBudget?: number | undefined;
}

export interface AnalyticsFrameRow {
  quality: string;
  platform: string;
  budget: number;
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

export interface AnalyticsPerfByBuildRow {
  build: string;
  gpu: string;
  thread: string;
  name: string;
  windows: number;
  samples: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface AnalyticsCapabilityCountsFilter extends AnalyticsBaseFilter {
  names: readonly string[];
}

export interface AnalyticsCapabilityCountRow {
  name: string;
  bucketValue: number;
  samples: number;
  total: number;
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
  if (!isRecordRow(filter)) throw new AnalyticsSqlError('missing query filter');
  const dataset = resolveDataset(filter.dataset);
  const base = assertFiniteNonNegative('budget', filter.budget);
  const low = assertFiniteNonNegative('lowBudget', filter.lowBudget ?? base);
  const high = assertFiniteNonNegative('highBudget', filter.highBudget ?? base);
  const budget =
    low === base && high === base
      ? base
      : `if(blob7 = 'low', ${low}, if(blob7 = 'high', ${high}, ${base}))`;
  const limit = clampLimit(filter.limit);
  const where = buildWhere('hist', filter);
  return [
    'SELECT',
    '  blob3 AS thread, blob2 AS name, blob7 AS quality, blob8 AS platform,',
    `  ${budget} AS budget,`,
    '  sum(_sample_interval) AS windows, sum(double5 * _sample_interval) AS samples,',
    '  sum(double1 * double5 * _sample_interval) / if(sum(double5 * _sample_interval) > 1, sum(double5 * _sample_interval), 1) AS p50,',
    '  max(double2) AS p95, max(double3) AS p99, max(double4) AS max,',
    `  sum(if(double2 > ${budget}, _sample_interval, 0)) AS overBudget`,
    `FROM ${dataset}`,
    `WHERE ${where}`,
    'GROUP BY thread, name, quality, platform ORDER BY p95 DESC',
    `LIMIT ${limit}`,
    'FORMAT JSON',
  ].join('\n');
}

/** Builds raw histogram-window SQL matching `/admin/api/perf`. */
export function buildPerfSql(filter: AnalyticsBaseFilter): string {
  if (!isRecordRow(filter)) throw new AnalyticsSqlError('missing query filter');
  const dataset = resolveDataset(filter.dataset);
  const limit = clampLimit(filter.limit);
  const where = buildWhere('hist', filter);
  return [
    'SELECT',
    '  blob3 AS thread, blob2 AS name, blob4 AS build, blob5 AS gpu, blob6 AS ring,',
    '  toUnixTimestamp(timestamp) * 1000 AS t,',
    '  double5 AS count, double1 AS p50, double2 AS p95, double3 AS p99, double4 AS max',
    `FROM ${dataset}`,
    `WHERE ${where}`,
    'ORDER BY timestamp DESC',
    `LIMIT ${limit}`,
    'FORMAT JSON',
  ].join('\n');
}

/** Builds raw counter SQL matching `/admin/api/counts`. */
export function buildCountsSql(filter: AnalyticsBaseFilter): string {
  if (!isRecordRow(filter)) throw new AnalyticsSqlError('missing query filter');
  const dataset = resolveDataset(filter.dataset);
  const limit = clampLimit(filter.limit);
  const where = buildWhere('count', filter);
  return [
    'SELECT',
    '  blob3 AS thread, blob2 AS name, blob4 AS build, blob5 AS gpu, blob6 AS ring,',
    '  toUnixTimestamp(timestamp) * 1000 AS t, double1 AS value',
    `FROM ${dataset}`,
    `WHERE ${where}`,
    'ORDER BY timestamp DESC',
    `LIMIT ${limit}`,
    'FORMAT JSON',
  ].join('\n');
}

/** Builds `_sample_interval` weighted perf SQL grouped by commit `build`, `gpu`, `thread`, and `name`. */
export function buildPerfByBuildSql(filter: AnalyticsBaseFilter): string {
  if (!isRecordRow(filter)) throw new AnalyticsSqlError('missing query filter');
  const dataset = resolveDataset(filter.dataset);
  const limit = clampLimit(filter.limit);
  const where = buildWhere('hist', filter);
  return [
    'SELECT',
    '  blob4 AS build, blob5 AS gpu, blob3 AS thread, blob2 AS name,',
    '  sum(_sample_interval) AS windows, sum(double5 * _sample_interval) AS samples,',
    '  sum(double1 * double5 * _sample_interval) / if(sum(double5 * _sample_interval) > 1, sum(double5 * _sample_interval), 1) AS p50,',
    '  max(double2) AS p95, max(double3) AS p99, max(double4) AS max',
    `FROM ${dataset}`,
    `WHERE ${where}`,
    'GROUP BY build, gpu, thread, name ORDER BY samples DESC',
    `LIMIT ${limit}`,
    'FORMAT JSON',
  ].join('\n');
}

/** Builds grouped capability counter SQL for Chrome capability metrics. */
export function buildCapabilityCountsSql(filter: AnalyticsCapabilityCountsFilter): string {
  if (!isRecordRow(filter)) throw new AnalyticsSqlError('missing query filter');
  const dataset = resolveDataset(filter.dataset);
  const limit = clampLimit(filter.limit);
  const baseWhere =
    Array.isArray(filter.names) && filter.names.length > 0
      ? buildWhere('count', { ...filter, name: undefined })
      : '1 = 0';
  const where =
    baseWhere === '1 = 0'
      ? '1 = 0'
      : `${baseWhere} AND blob2 IN (${filter.names.map((n) => escapeSqlString(n)).join(', ')})`;
  return [
    'SELECT',
    '  blob2 AS name, double1 AS bucketValue,',
    '  sum(_sample_interval) AS samples, sum(double1 * _sample_interval) AS total',
    `FROM ${dataset}`,
    `WHERE ${where}`,
    'GROUP BY name, bucketValue',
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
  if (!isRecordRow(config)) {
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
      headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'text/plain; charset=utf-8' },
      body: sql,
      signal: controller.signal,
    });
    const text = await readResponseBounded(res, MAX_AE_RESPONSE_BYTES);
    if (!res.ok)
      throw new AnalyticsSqlError(
        `Analytics Engine HTTP ${res.status}: ${text.slice(0, 200)}`,
        res.status,
      );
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
    const obj = isRecordRow(parsed) ? parsed : null;
    if (!obj) throw new AnalyticsSqlError('Analytics Engine returned non-object JSON response');
    const objErrors = own(obj, 'errors');
    if (Array.isArray(objErrors) && objErrors.length > 0) {
      let errText: string;
      try {
        errText = JSON.stringify(objErrors[0]) ?? String(objErrors[0]);
      } catch {
        errText = String(objErrors[0]);
      }
      throw new AnalyticsSqlError(`Analytics Engine error: ${errText.slice(0, 200)}`);
    }
    const objData = own(obj, 'data');
    if (!Array.isArray(objData))
      throw new AnalyticsSqlError('Analytics Engine JSON response missing "data" array');
    return objData as Record<string, unknown>[];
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

async function runAnalyticsQuery<TFilter extends AnalyticsBaseFilter, TRow>(
  config: AnalyticsEngineConfig,
  filter: TFilter,
  buildSql: (f: TFilter) => string,
  strKeys: readonly string[],
  numKeys: readonly string[],
  fetchFn: typeof fetch = fetch,
): Promise<TRow[]> {
  if (!isRecordRow(config)) throw new AnalyticsSqlError('missing Analytics Engine config');
  if (!isRecordRow(filter)) throw new AnalyticsSqlError('missing query filter');
  const sql = buildSql({ ...filter, dataset: filter.dataset ?? config.dataset });
  const rows = await executeAnalyticsSql(config, sql, fetchFn);
  return rows.filter(isRecordRow).map((r) => {
    const out: Record<string, string | number> = {};
    for (const k of strKeys) out[k] = strField(own(r, k));
    for (const k of numKeys) out[k] = numField(own(r, k));
    return out as unknown as TRow;
  });
}

/** Queries `/admin/api/frames` aggregates from Workers Analytics Engine. */
export function queryAnalyticsFrames(
  config: AnalyticsEngineConfig,
  filter: AnalyticsFramesFilter,
  fetchFn: typeof fetch = fetch,
): Promise<AnalyticsFrameRow[]> {
  return runAnalyticsQuery(
    config,
    filter,
    buildFramesSql,
    ['thread', 'name', 'quality', 'platform'],
    ['budget', 'windows', 'samples', 'p50', 'p95', 'p99', 'max', 'overBudget'],
    fetchFn,
  );
}

/** Queries `/admin/api/perf` histogram windows from Workers Analytics Engine. */
export function queryAnalyticsPerf(
  config: AnalyticsEngineConfig,
  filter: AnalyticsBaseFilter,
  fetchFn: typeof fetch = fetch,
): Promise<AnalyticsPerfRow[]> {
  return runAnalyticsQuery(
    config,
    filter,
    buildPerfSql,
    ['thread', 'name', 'build', 'gpu', 'ring'],
    ['t', 'count', 'p50', 'p95', 'p99', 'max'],
    fetchFn,
  );
}

/** Queries commit/GPU/metric aggregates from Workers Analytics Engine with `_sample_interval` weighting. */
export function queryAnalyticsPerfByBuild(
  config: AnalyticsEngineConfig,
  filter: AnalyticsBaseFilter,
  fetchFn: typeof fetch = fetch,
): Promise<AnalyticsPerfByBuildRow[]> {
  return runAnalyticsQuery(
    config,
    filter,
    buildPerfByBuildSql,
    ['build', 'gpu', 'thread', 'name'],
    ['windows', 'samples', 'p50', 'p95', 'p99', 'max'],
    fetchFn,
  );
}

/** Queries `/admin/api/counts` counter points from Workers Analytics Engine. */
export function queryAnalyticsCounts(
  config: AnalyticsEngineConfig,
  filter: AnalyticsBaseFilter,
  fetchFn: typeof fetch = fetch,
): Promise<AnalyticsCountRow[]> {
  return runAnalyticsQuery(
    config,
    filter,
    buildCountsSql,
    ['thread', 'name', 'build', 'gpu', 'ring'],
    ['t', 'value'],
    fetchFn,
  );
}

/** Queries aggregated Chrome capability counters and state gauges from Workers Analytics Engine. */
export function queryAnalyticsCapabilityCounts(
  config: AnalyticsEngineConfig,
  filter: AnalyticsCapabilityCountsFilter,
  fetchFn: typeof fetch = fetch,
): Promise<AnalyticsCapabilityCountRow[]> {
  return runAnalyticsQuery(
    config,
    filter,
    buildCapabilityCountsSql,
    ['name'],
    ['bucketValue', 'samples', 'total'],
    fetchFn,
  );
}
