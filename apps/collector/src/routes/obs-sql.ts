// Parameterized D1 statement builder for `/_/obs` with pre-validated canonical table specs (#6654).
type ObsSqlValue = string | number | null;
export interface ObsSqlRow {
  table: 'errors' | 'events' | 'spans' | 'hists' | 'counts';
  values: Record<string, ObsSqlValue>;
}

const ALLOWED_TABLES = new Set<string>(['errors', 'events', 'spans', 'hists', 'counts']);
const FORBIDDEN_COL_NAMES = new Set<string>(['__proto__', 'constructor', 'prototype']);
const IDENTIFIER_RE = /^[a-z_][a-z0-9_]*$/;
const ERROR_ON_CONFLICT_SQL =
  ' ON CONFLICT(fingerprint) DO UPDATE SET last_seen = excluded.last_seen,' +
  ' count = errors.count + 1, build = excluded.build, gen = excluded.gen,' +
  ' address = excluded.address, gpu = excluded.gpu, stack = excluded.stack,' +
  ' resolved_stack = COALESCE(excluded.resolved_stack, errors.resolved_stack),' +
  ' data_json = COALESCE(excluded.data_json, errors.data_json),' +
  ' session = excluded.session, thread = excluded.thread';

interface CanonicalInsertSpec {
  readonly cols: readonly string[];
  readonly sql: string;
}

function canonicalSpec(table: ObsSqlRow['table'], cols: readonly string[]): CanonicalInsertSpec {
  const marks = cols.map(() => '?').join(', ');
  const suffix = table === 'errors' ? ERROR_ON_CONFLICT_SQL : '';
  return { cols, sql: `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${marks})${suffix}` };
}

const CANONICAL_INSERTS: Readonly<Record<ObsSqlRow['table'], CanonicalInsertSpec>> = {
  events: canonicalSpec('events', [
    'id',
    'received_at',
    'session',
    'build',
    'address',
    'thread',
    'name',
    't',
    'data_json',
  ]),
  spans: canonicalSpec('spans', [
    'id',
    'received_at',
    'session',
    'build',
    'address',
    'thread',
    'name',
    't0',
    'dur',
  ]),
  counts: canonicalSpec('counts', [
    'id',
    'received_at',
    'session',
    'build',
    'address',
    'thread',
    'name',
    't',
    'value',
  ]),
  hists: canonicalSpec('hists', [
    'id',
    'received_at',
    'session',
    'build',
    'address',
    'gpu',
    'thread',
    'name',
    't',
    'count',
    'p50',
    'p95',
    'p99',
    'max',
    'quality',
  ]),
  errors: canonicalSpec('errors', [
    'id',
    'fingerprint',
    'first_seen',
    'last_seen',
    'count',
    'message',
    'stack',
    'resolved_stack',
    'data_json',
    'build',
    'gen',
    'address',
    'gpu',
    'thread',
    'session',
  ]),
};

function matchesCanonicalCols(cols: readonly string[], expected: readonly string[]): boolean {
  if (cols.length !== expected.length) return false;
  for (let i = 0; i < cols.length; i++) {
    if (cols[i] !== expected[i]) return false;
  }
  return true;
}

/** Builds a strictly validated parameterized D1 INSERT statement for one obs telemetry row. */
export function insertStatement(db: D1Database, row: ObsSqlRow): D1PreparedStatement {
  if (!row || typeof row !== 'object' || !ALLOWED_TABLES.has(row.table)) {
    throw new RangeError(`insertStatement: unknown table "${String(row?.table)}"`);
  }
  const values = row.values;
  const cols =
    values && typeof values === 'object' && !Array.isArray(values) ? Object.keys(values) : [];
  if (cols.length === 0) {
    throw new RangeError(`insertStatement: row for "${row.table}" has no columns`);
  }
  const canonical = CANONICAL_INSERTS[row.table];
  if (matchesCanonicalCols(cols, canonical.cols)) {
    const params = new Array<ObsSqlValue>(cols.length);
    for (let i = 0; i < cols.length; i++) {
      params[i] = values[cols[i] as string] ?? null;
    }
    return db.prepare(canonical.sql).bind(...params);
  }
  for (let i = 0; i < cols.length; i++) {
    const col = cols[i] as string;
    if (!IDENTIFIER_RE.test(col) || FORBIDDEN_COL_NAMES.has(col)) {
      throw new RangeError(`insertStatement: invalid column "${col}"`);
    }
  }
  const marks = cols.map(() => '?').join(', ');
  let sql = `INSERT INTO ${row.table} (${cols.join(', ')}) VALUES (${marks})`;
  if (row.table === 'errors') sql += ERROR_ON_CONFLICT_SQL;
  const params = new Array<ObsSqlValue>(cols.length);
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i] as string;
    params[i] = Object.hasOwn(values, c) ? (values[c] ?? null) : null;
  }
  return db.prepare(sql).bind(...params);
}
