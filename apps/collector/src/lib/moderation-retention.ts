// Moderation log retention (#5928): docs/ops/moderation.md keeps resolved `player_reports` and
// `moderation_actions` for 365 days so repeat offenders stay recognisable, then purges them in
// bounded batches from the hourly Worker cron. Open reports and `moderation_hidden_names` are
// intentionally preserved.

/** Resolved moderation records are kept for 365 days (docs/ops/moderation.md). */
export const MODERATION_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;

const MODERATION_PURGE_BATCH = 5_000;
const MODERATION_PURGE_MAX_BATCHES = 20;

const MODERATION_RETENTION_TARGETS = [
  {
    table: 'player_reports',
    where: "status != 'open' AND resolved_at IS NOT NULL AND resolved_at < ?1",
  },
  {
    table: 'moderation_actions',
    where: 'created_at < ?1',
  },
] as const;

type ModerationRetentionTable = (typeof MODERATION_RETENTION_TARGETS)[number]['table'];

interface ModerationPurgeOptions {
  readonly batchSize?: number;
  readonly maxBatches?: number;
}

interface ModerationPurgeResult {
  readonly cutoffMs: number;
  readonly deleted: Readonly<Record<ModerationRetentionTable, number>>;
  readonly truncated: readonly ModerationRetentionTable[];
  readonly failed: ReadonlyArray<{
    readonly table: ModerationRetentionTable;
    readonly error: string;
  }>;
}

function positiveInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/**
 * Deletes resolved `player_reports` and `moderation_actions` strictly older than 365 days.
 * Keeps `open` reports, rows at/after `cutoffMs`, and all `moderation_hidden_names` rows intact.
 */
export async function purgeModerationHistory(
  db: D1Database | null | undefined,
  nowMs: number = Date.now(),
  opts: ModerationPurgeOptions = {},
): Promise<ModerationPurgeResult> {
  const cutoffMs = Math.floor(nowMs) - MODERATION_RETENTION_MS;
  const deleted: Record<ModerationRetentionTable, number> = {
    player_reports: 0,
    moderation_actions: 0,
  };
  const truncated: ModerationRetentionTable[] = [];
  const failed: Array<{ table: ModerationRetentionTable; error: string }> = [];

  if (!db) {
    return { cutoffMs, deleted, truncated, failed };
  }

  const batchSize = positiveInt(opts.batchSize, MODERATION_PURGE_BATCH);
  const maxBatches = positiveInt(opts.maxBatches, MODERATION_PURGE_MAX_BATCHES);

  for (const { table, where } of MODERATION_RETENTION_TARGETS) {
    const sql =
      `DELETE FROM ${table} WHERE rowid IN ` +
      `(SELECT rowid FROM ${table} WHERE ${where} LIMIT ?2)`;
    try {
      let batches = 0;
      for (;;) {
        const res = await db.prepare(sql).bind(cutoffMs, batchSize).run();
        const changes = Number(res.meta?.changes ?? 0);
        deleted[table] += changes;
        batches += 1;
        if (changes < batchSize) break;
        if (batches >= maxBatches) {
          truncated.push(table);
          break;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/no such table/i.test(msg)) {
        failed.push({ table, error: msg });
      }
    }
  }

  return { cutoffMs, deleted, truncated, failed };
}
