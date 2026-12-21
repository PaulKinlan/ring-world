// Regression tests for #5928: 1-year retention purge of resolved `player_reports` and
// `moderation_actions`, bounded batching, missing-table tolerance, and hourly cron wiring.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import worker from '../worker.ts';
import { MODERATION_RETENTION_MS, purgeModerationHistory } from './moderation-retention.ts';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW_MS = Date.UTC(2027, 11, 20, 12, 0, 0);

function createModerationD1(includeTelemetry = false) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(join(migrationsDir, '2026-12-13-player-reports.sql'), 'utf8'));
  if (includeTelemetry) {
    sqlite.exec(readFileSync(join(migrationsDir, '2026-12-08-initial.sql'), 'utf8'));
    sqlite.exec(readFileSync(join(migrationsDir, '2026-12-11-signal_fires.sql'), 'utf8'));
  }

  const wrap = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind(...values: unknown[]) {
        return wrap(sql, values as SQLInputValue[]);
      },
      async first<T>() {
        return (sqlite.prepare(sql).get(...params) as T | undefined) ?? null;
      },
      async all<T>() {
        const results = sqlite.prepare(sql).all(...params) as T[];
        return { results, success: true, meta: {} };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...params);
        return { success: true, meta: { changes: Number(info.changes) } };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare: (sql: string) => wrap(sql),
  } as unknown as D1Database;

  return { db, raw: sqlite, close: () => sqlite.close() };
}

describe('moderation-retention (#5928)', () => {
  it('deletes resolved reports and moderation actions older than 365 days while keeping open reports, boundary rows, and hidden names', async () => {
    const { db, raw, close } = createModerationD1();
    try {
      const cutoff = NOW_MS - MODERATION_RETENTION_MS;
      const insertReport = raw.prepare(
        `INSERT INTO player_reports
           (target_kind, ring_key, target_id, reporter_id, reason, note, created_at, status, resolved_at, resolved_by)
         VALUES ('build', 'amber-hollow', ?, ?, 'griefing', '', ?, ?, ?, ?)`,
      );
      // Expired resolved rows across all resolved statuses.
      insertReport.run('b-old-1', 'p_r1', cutoff - 10 * DAY_MS, 'dismissed', cutoff - 1, 'mod');
      insertReport.run(
        'b-old-2',
        'p_r2',
        cutoff - 10 * DAY_MS,
        'removed',
        cutoff - 5 * DAY_MS,
        'mod',
      );
      insertReport.run(
        'b-old-3',
        'p_r3',
        cutoff - 10 * DAY_MS,
        'rolled-back',
        cutoff - DAY_MS,
        'mod',
      );
      // Open report older than 1 year -> must be kept.
      insertReport.run('b-open-old', 'p_r4', cutoff - 400 * DAY_MS, 'open', null, null);
      // Resolved report at exact boundary and newer -> must be kept.
      insertReport.run('b-boundary', 'p_r5', cutoff - 5 * DAY_MS, 'removed', cutoff, 'mod');
      insertReport.run('b-fresh', 'p_r6', NOW_MS - DAY_MS, 'dismissed', NOW_MS - 1_000, 'mod');

      const insertAction = raw.prepare(
        `INSERT INTO moderation_actions
           (action, target_kind, ring_key, target_id, author_id, actor, detail_json, created_at)
         VALUES ('remove', 'build', 'amber-hollow', ?, 'a1', 'mod', '{}', ?)`,
      );
      insertAction.run('b-old-1', cutoff - 1);
      insertAction.run('b-old-2', cutoff - 30 * DAY_MS);
      insertAction.run('b-boundary', cutoff);
      insertAction.run('b-fresh', NOW_MS - DAY_MS);

      raw
        .prepare(
          `INSERT INTO moderation_hidden_names (ring_key, name, hidden_at, hidden_by)
           VALUES ('bad-ring', 'bad-ring', ?, 'mod')`,
        )
        .run(cutoff - 90 * DAY_MS);

      const res = await purgeModerationHistory(db, NOW_MS);
      expect(res.cutoffMs).toBe(cutoff);
      expect(res.deleted).toEqual({ player_reports: 3, moderation_actions: 2 });
      expect(res.truncated).toEqual([]);
      expect(res.failed).toEqual([]);

      const remainingReports = raw
        .prepare('SELECT target_id FROM player_reports ORDER BY target_id')
        .all() as { target_id: string }[];
      expect(remainingReports.map((r) => r.target_id)).toEqual([
        'b-boundary',
        'b-fresh',
        'b-open-old',
      ]);

      const remainingActions = raw
        .prepare('SELECT target_id FROM moderation_actions ORDER BY target_id')
        .all() as { target_id: string }[];
      expect(remainingActions.map((r) => r.target_id)).toEqual(['b-boundary', 'b-fresh']);

      const hiddenNames = raw.prepare('SELECT ring_key FROM moderation_hidden_names').all() as {
        ring_key: string;
      }[];
      expect(hiddenNames.map((r) => r.ring_key)).toEqual(['bad-ring']);

      // Re-running at the same timestamp is an idempotent no-op.
      const second = await purgeModerationHistory(db, NOW_MS);
      expect(second.deleted).toEqual({ player_reports: 0, moderation_actions: 0 });
    } finally {
      close();
    }
  });

  it('bounds deletions per run and drains cleanly across batches', async () => {
    const { db, raw, close } = createModerationD1();
    try {
      const cutoff = NOW_MS - MODERATION_RETENTION_MS;
      const stmt = raw.prepare(
        `INSERT INTO moderation_actions
           (action, target_kind, ring_key, target_id, author_id, actor, detail_json, created_at)
         VALUES ('dismiss', 'build', 'amber-hollow', ?, 'a1', 'mod', '{}', ?)`,
      );
      for (let i = 0; i < 7; i++) {
        stmt.run(`target-${i}`, cutoff - DAY_MS);
      }

      const first = await purgeModerationHistory(db, NOW_MS, { batchSize: 2, maxBatches: 2 });
      expect(first.deleted.moderation_actions).toBe(4);
      expect(first.truncated).toEqual(['moderation_actions']);

      const second = await purgeModerationHistory(db, NOW_MS, { batchSize: 2, maxBatches: 2 });
      expect(second.deleted.moderation_actions).toBe(3);
      expect(second.truncated).toEqual([]);
    } finally {
      close();
    }
  });

  it('handles missing moderation tables gracefully without blocking other tables or failing cron', async () => {
    const { db, raw, close } = createModerationD1();
    try {
      raw.exec('DROP TABLE player_reports');
      raw
        .prepare(
          `INSERT INTO moderation_actions
             (action, target_kind, ring_key, target_id, author_id, actor, detail_json, created_at)
           VALUES ('remove', 'name', 'bad-ring', 'bad-ring', null, 'mod', '{}', ?)`,
        )
        .run(NOW_MS - MODERATION_RETENTION_MS - 10_000);

      const res = await purgeModerationHistory(db, NOW_MS);
      expect(res.deleted).toEqual({ player_reports: 0, moderation_actions: 1 });
      expect(res.failed).toEqual([]);
    } finally {
      close();
    }
  });

  it('runs from the hourly scheduled cron and not the 5-minute push cron', async () => {
    const world = createModerationD1(true);
    try {
      world.raw.exec(readFileSync(join(migrationsDir, '2026-12-21-sidekick-build.sql'), 'utf8'));
      world.raw.exec(`INSERT INTO sidekick_build_daily(day, player, jobs, micros) VALUES
        ('2027-12-19', 'old', 1, 200), ('2027-12-20', 'today', 2, 300)`);
      const ledger = world.raw.prepare('SELECT day FROM sidekick_build_daily');
      const cutoff = NOW_MS - MODERATION_RETENTION_MS;
      world.raw
        .prepare(
          `INSERT INTO player_reports
             (target_kind, ring_key, target_id, reporter_id, reason, note, created_at, status, resolved_at, resolved_by)
           VALUES ('name', 'bad-ring', 'bad-ring', 'p_r1', 'offensive', '', ?, 'removed', ?, 'mod')`,
        )
        .run(cutoff - 10 * DAY_MS, cutoff - DAY_MS);
      world.raw
        .prepare(
          `INSERT INTO player_reports
             (target_kind, ring_key, target_id, reporter_id, reason, note, created_at, status, resolved_at, resolved_by)
           VALUES ('name', 'good-ring', 'good-ring', 'p_r2', 'spam', '', ?, 'open', null, null)`,
        )
        .run(cutoff - 400 * DAY_MS);

      const env = {
        ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
        OBS_DB: world.db,
        WORLD_DB: world.db,
        ISOLATION_MODE: 'enforce',
        ENV: 'prod',
      } as unknown as Env;

      const runCron = async (cron: string, scheduledTime = NOW_MS) => {
        const pending: Promise<unknown>[] = [];
        await worker.scheduled?.({ scheduledTime, cron }, env, {
          waitUntil: (p: Promise<unknown>) => void pending.push(p),
          passThroughOnException() {},
        });
        await Promise.all(pending);
      };

      await runCron('*/5 * * * *');
      expect(world.raw.prepare('SELECT id FROM player_reports').all()).toHaveLength(2);

      expect(ledger.all()).toHaveLength(2);
      // A request reserved just before midnight may still be settling.
      await runCron('0 * * * *', Date.UTC(2027, 11, 20));
      expect(ledger.all()).toHaveLength(2);
      await runCron('0 * * * *');
      expect(ledger.all()).toEqual([{ day: '2027-12-20' }]);
      const remaining = world.raw.prepare('SELECT target_id FROM player_reports').all() as {
        target_id: string;
      }[];
      expect(remaining.map((r) => r.target_id)).toEqual(['good-ring']);
    } finally {
      world.close();
    }
  });
});
