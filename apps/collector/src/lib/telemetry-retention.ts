// Raw telemetry retention (#5917): design 32 ("Retention") keeps raw records for 30 days, and the
// privacy page promises the same. This deletes rows older than that from the six raw telemetry
// tables in D1, in bounded batches so one scheduled run never holds a long write.
//
// Aggregates live in Analytics Engine and carry no session ids, so they are out of scope here.
// The collector stores no raw telemetry in R2 (wrangler.jsonc binds no R2 bucket).

/** Raw records are kept at most 30 days (docs/design/32, "Retention"). */
export const TELEMETRY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** High-volume raw spans are kept 7 days (aggregates live in Analytics Engine, #6166). */
export const SPAN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Rows deleted per statement. Small enough to stay well inside D1's per-query limits. */
const TELEMETRY_PURGE_BATCH = 5_000;

/** Statements per low-volume table per run, so backlogs drain across runs safely. */
const TELEMETRY_PURGE_MAX_BATCHES = 20;

/** Higher statement budget for `spans` (~300k rows/hr, >2x 100x traffic rate, #6166). */
export const SPAN_PURGE_MAX_BATCHES = 60;

/**
 * The raw telemetry tables and the indexed millisecond timestamp each is aged by. Fixed list:
 * table and column names are interpolated into SQL, so they must never come from input.
 * `errors` holds one row per fingerprint, aged by `last_seen`, so a group that is still
 * occurring is kept and one not seen for 30 days is removed with its stack and context.
 */
export const RAW_TELEMETRY_TABLES = [
  {
    table: 'reports',
    column: 'received_at',
    retentionMs: TELEMETRY_RETENTION_MS,
    maxBatches: TELEMETRY_PURGE_MAX_BATCHES,
  },
  {
    table: 'events',
    column: 'received_at',
    retentionMs: TELEMETRY_RETENTION_MS,
    maxBatches: TELEMETRY_PURGE_MAX_BATCHES,
  },
  {
    table: 'spans',
    column: 'received_at',
    retentionMs: SPAN_RETENTION_MS,
    maxBatches: SPAN_PURGE_MAX_BATCHES,
  },
  {
    table: 'hists',
    column: 'received_at',
    retentionMs: TELEMETRY_RETENTION_MS,
    maxBatches: TELEMETRY_PURGE_MAX_BATCHES,
  },
  {
    table: 'counts',
    column: 'received_at',
    retentionMs: TELEMETRY_RETENTION_MS,
    maxBatches: TELEMETRY_PURGE_MAX_BATCHES,
  },
  {
    table: 'errors',
    column: 'last_seen',
    retentionMs: TELEMETRY_RETENTION_MS,
    maxBatches: TELEMETRY_PURGE_MAX_BATCHES,
  },
] as const;

type RawTelemetryTable = (typeof RAW_TELEMETRY_TABLES)[number]['table'];

interface TelemetryPurgeOptions {
  /** Rows per DELETE statement (default `TELEMETRY_PURGE_BATCH`). */
  readonly batchSize?: number;
  /** DELETE statements per table per run (overrides table defaults when specified). */
  readonly maxBatches?: number;
  /** Override retention window for `spans` (default `SPAN_RETENTION_MS` = 7 days). */
  readonly spanRetentionMs?: number;
}

interface TelemetryPurgeResult {
  /** 30-day cutoff timestamp (`nowMs - TELEMETRY_RETENTION_MS`). */
  readonly cutoffMs: number;
  /** Per-table cutoff timestamp (`spans` uses 7 days; other tables use 30 days). */
  readonly cutoffs: Readonly<Record<RawTelemetryTable, number>>;
  /** Rows deleted per table this run. */
  readonly deleted: Readonly<Record<RawTelemetryTable, number>>;
  /** Tables that hit their max-batches cap and may still hold expired rows for the next run. */
  readonly truncated: readonly RawTelemetryTable[];
  /** Tables whose purge failed, with the error text. Other tables still run. */
  readonly failed: ReadonlyArray<{ readonly table: RawTelemetryTable; readonly error: string }>;
}

function positiveInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/**
 * Deletes expired raw telemetry rows from `db` (`7` days for `spans`, `30` days for `reports`,
 * `events`, `hists`, `counts`, `errors`). Each table is purged independently: a missing table
 * or a failed statement is reported in `failed` and does not stop the others.
 */
export async function purgeRawTelemetry(
  db: D1Database,
  nowMs: number = Date.now(),
  opts: TelemetryPurgeOptions = {},
): Promise<TelemetryPurgeResult> {
  const batchSize = positiveInt(opts.batchSize, TELEMETRY_PURGE_BATCH);
  const explicitMaxBatches =
    opts.maxBatches !== undefined
      ? positiveInt(opts.maxBatches, TELEMETRY_PURGE_MAX_BATCHES)
      : null;
  const spanRetentionMs = positiveInt(opts.spanRetentionMs, SPAN_RETENTION_MS);
  const safeNowMs = Math.floor(nowMs);
  const cutoffMs = safeNowMs - TELEMETRY_RETENTION_MS;

  const cutoffs = {} as Record<RawTelemetryTable, number>;
  const deleted = {} as Record<RawTelemetryTable, number>;
  const truncated: RawTelemetryTable[] = [];
  const failed: Array<{ table: RawTelemetryTable; error: string }> = [];

  for (const {
    table,
    column,
    retentionMs,
    maxBatches: defaultMaxBatches,
  } of RAW_TELEMETRY_TABLES) {
    const tableCutoffMs = safeNowMs - (table === 'spans' ? spanRetentionMs : retentionMs);
    const maxBatches = explicitMaxBatches ?? defaultMaxBatches;
    cutoffs[table] = tableCutoffMs;
    deleted[table] = 0;
    const sql =
      `DELETE FROM ${table} WHERE rowid IN ` +
      `(SELECT rowid FROM ${table} WHERE ${column} < ?1 LIMIT ?2)`;
    try {
      let batches = 0;
      for (;;) {
        const res = await db.prepare(sql).bind(tableCutoffMs, batchSize).run();
        const changes = Number(res.meta?.changes ?? 0);
        deleted[table] += changes;
        batches++;
        if (changes < batchSize) break;
        if (batches >= maxBatches) {
          truncated.push(table);
          break;
        }
      }
    } catch (e) {
      failed.push({ table, error: String(e) });
    }
  }

  return { cutoffMs, cutoffs, deleted, truncated, failed };
}
