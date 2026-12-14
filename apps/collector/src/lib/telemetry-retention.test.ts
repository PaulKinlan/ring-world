// Raw telemetry 30-day retention (#5917): real SQLite (`node:sqlite`) with the real migrations.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import worker from '../worker.ts';
import {
  purgeRawTelemetry,
  RAW_TELEMETRY_TABLES,
  SPAN_PURGE_MAX_BATCHES,
  SPAN_RETENTION_MS,
  TELEMETRY_RETENTION_MS,
} from './telemetry-retention.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, '..', '..', 'migrations');
const TELEMETRY_MIGRATIONS = [
  '2026-12-08-initial.sql',
  '2026-12-08-resolved-stack.sql',
  '2026-12-12-error-data.sql',
].map((f) => readFileSync(join(migrationsDir, f), 'utf8'));

const NOW_MS = 1_797_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const CUTOFF_MS = NOW_MS - TELEMETRY_RETENTION_MS;
const SPAN_CUTOFF_MS = NOW_MS - SPAN_RETENTION_MS;

function createSqliteD1(migrations: readonly string[] = TELEMETRY_MIGRATIONS) {
  const sqlite = new DatabaseSync(':memory:');
  for (const sql of migrations) sqlite.exec(sql);
  let statements = 0;
  const wrap = (sql: string, params: unknown[]): D1PreparedStatement =>
    ({
      bind(...next: unknown[]) {
        return wrap(sql, next);
      },
      async run() {
        statements++;
        const info = sqlite.prepare(sql).run(...(params as never[]));
        return {
          results: [],
          success: true,
          meta: {
            changed_db: Number(info.changes) > 0,
            changes: Number(info.changes ?? 0),
            duration: 0,
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
        };
      },
    }) as unknown as D1PreparedStatement;
  return {
    db: { prepare: (sql: string) => wrap(sql, []) } as unknown as D1Database,
    raw: sqlite,
    statements: () => statements,
    close: () => sqlite.close(),
  };
}

let seq = 0;
function insertRow(raw: DatabaseSync, table: string, atMs: number): string {
  const id = `${table}-${seq++}`;
  switch (table) {
    case 'reports':
      raw
        .prepare('INSERT INTO reports (id, received_at, type, body_json) VALUES (?, ?, ?, ?)')
        .run(id, atMs, 'csp-violation', '{}');
      break;
    case 'errors':
      raw
        .prepare(
          'INSERT INTO errors (id, fingerprint, first_seen, last_seen, message) VALUES (?, ?, ?, ?, ?)',
        )
        .run(id, `fp-${id}`, atMs - DAY_MS, atMs, 'boom');
      break;
    case 'events':
      raw
        .prepare(
          'INSERT INTO events (id, received_at, session, thread, name, t) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(id, atMs, 's1', 'main', 'boot', 0);
      break;
    case 'spans':
      raw
        .prepare(
          'INSERT INTO spans (id, received_at, session, thread, name, t0, dur) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(id, atMs, 's1', 'main', 'frame', 0, 1);
      break;
    case 'hists':
      raw
        .prepare(
          'INSERT INTO hists (id, received_at, session, thread, name, t, count, p50, p95, p99, max)' +
            ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(id, atMs, 's1', 'main', 'frame', 0, 1, 1, 1, 1, 1);
      break;
    case 'counts':
      raw
        .prepare(
          'INSERT INTO counts (id, received_at, session, thread, name, t, value) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(id, atMs, 's1', 'main', 'draws', 0, 1);
      break;
    default:
      throw new Error(`unknown table ${table}`);
  }
  return id;
}

function ids(raw: DatabaseSync, table: string): string[] {
  return (raw.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as Array<{ id: string }>).map(
    (r) => r.id,
  );
}

describe('raw telemetry retention (#5917, #6166)', () => {
  it('deletes rows older than 7 days for spans and 30 days for the other five tables', async () => {
    const { db, raw, close } = createSqliteD1();
    try {
      const keep: Record<string, string[]> = {};
      for (const { table } of RAW_TELEMETRY_TABLES) {
        const tableCutoff = table === 'spans' ? SPAN_CUTOFF_MS : CUTOFF_MS;
        insertRow(raw, table, NOW_MS - 90 * DAY_MS);
        insertRow(raw, table, tableCutoff - 1);
        keep[table] = [
          insertRow(raw, table, tableCutoff), // exact retention boundary: kept
          insertRow(raw, table, tableCutoff + DAY_MS),
          insertRow(raw, table, NOW_MS),
        ].sort();
      }

      const res = await purgeRawTelemetry(db, NOW_MS);

      expect(res.cutoffMs).toBe(CUTOFF_MS);
      expect(res.cutoffs.spans).toBe(SPAN_CUTOFF_MS);
      expect(res.cutoffs.events).toBe(CUTOFF_MS);
      expect(res.failed).toEqual([]);
      expect(res.truncated).toEqual([]);
      for (const { table } of RAW_TELEMETRY_TABLES) {
        expect(res.deleted[table], table).toBe(2);
        expect(ids(raw, table), table).toEqual(keep[table]);
      }
      expect(SPAN_PURGE_MAX_BATCHES).toBeGreaterThanOrEqual(60);
    } finally {
      close();
    }
  });

  it('ages error groups by last_seen, so a group still occurring is kept', async () => {
    const { db, raw, close } = createSqliteD1();
    try {
      raw
        .prepare(
          'INSERT INTO errors (id, fingerprint, first_seen, last_seen, message) VALUES (?, ?, ?, ?, ?)',
        )
        .run('err-recurring', 'fp-recurring', NOW_MS - 120 * DAY_MS, NOW_MS - DAY_MS, 'still here');
      raw
        .prepare(
          'INSERT INTO errors (id, fingerprint, first_seen, last_seen, message) VALUES (?, ?, ?, ?, ?)',
        )
        .run('err-gone', 'fp-gone', NOW_MS - 120 * DAY_MS, NOW_MS - 45 * DAY_MS, 'fixed');

      const res = await purgeRawTelemetry(db, NOW_MS);

      expect(res.deleted.errors).toBe(1);
      expect(ids(raw, 'errors')).toEqual(['err-recurring']);
    } finally {
      close();
    }
  });

  it('deletes in bounded batches and leaves the rest of a large backlog for the next run', async () => {
    const { db, raw, statements, close } = createSqliteD1();
    try {
      for (let i = 0; i < 10; i++) insertRow(raw, 'events', NOW_MS - 40 * DAY_MS - i);
      const fresh = insertRow(raw, 'events', NOW_MS);

      const first = await purgeRawTelemetry(db, NOW_MS, { batchSize: 3, maxBatches: 2 });
      expect(first.deleted.events).toBe(6);
      expect(first.truncated).toEqual(['events']);
      expect(ids(raw, 'events')).toHaveLength(5);

      // 4 expired rows left: one full batch of 3, then a short batch of 1 ends the loop.
      const second = await purgeRawTelemetry(db, NOW_MS, { batchSize: 3, maxBatches: 2 });
      expect(second.deleted.events).toBe(4);
      expect(second.truncated).toEqual([]);
      expect(ids(raw, 'events')).toEqual([fresh]);

      // An empty table costs one statement per run, not a loop.
      const before = statements();
      await purgeRawTelemetry(db, NOW_MS, { batchSize: 3, maxBatches: 2 });
      expect(statements() - before).toBe(RAW_TELEMETRY_TABLES.length);
    } finally {
      close();
    }
  });

  it('reports a missing table and still purges the others', async () => {
    const { db, raw, close } = createSqliteD1();
    try {
      raw.exec('DROP TABLE hists');
      insertRow(raw, 'reports', NOW_MS - 60 * DAY_MS);
      const keep = insertRow(raw, 'reports', NOW_MS);

      const res = await purgeRawTelemetry(db, NOW_MS);

      expect(res.failed.map((f) => f.table)).toEqual(['hists']);
      expect(res.deleted.reports).toBe(1);
      expect(ids(raw, 'reports')).toEqual([keep]);
    } finally {
      close();
    }
  });

  it('runs from the hourly cron on the production and preview databases, never from the push cron', async () => {
    const obs = createSqliteD1();
    const preview = createSqliteD1();
    const world = createSqliteD1([
      readFileSync(join(migrationsDir, '2026-12-11-signal_fires.sql'), 'utf8'),
    ]);
    try {
      const obsKeep = insertRow(obs.raw, 'events', NOW_MS);
      insertRow(obs.raw, 'events', NOW_MS - 31 * DAY_MS);
      const previewKeep = insertRow(preview.raw, 'spans', NOW_MS);
      insertRow(preview.raw, 'spans', NOW_MS - 31 * DAY_MS);

      const env = {
        ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
        OBS_DB: obs.db,
        OBS_DB_PREVIEW: preview.db,
        WORLD_DB: world.db,
        ISOLATION_MODE: 'enforce',
        ENV: 'prod',
      } as unknown as Env;
      const run = async (cron: string) => {
        const pending: Promise<unknown>[] = [];
        await worker.scheduled?.({ scheduledTime: NOW_MS, cron }, env, {
          waitUntil: (p: Promise<unknown>) => void pending.push(p),
          passThroughOnException() {},
        });
        await Promise.all(pending);
      };

      // The 5-minute push cron must not touch telemetry. With no push tables it fails and logs,
      // which the handler already catches.
      await run('*/5 * * * *');
      expect(ids(obs.raw, 'events')).toHaveLength(2);
      expect(ids(preview.raw, 'spans')).toHaveLength(2);

      await run('0 * * * *');
      expect(ids(obs.raw, 'events')).toEqual([obsKeep]);
      expect(ids(preview.raw, 'spans')).toEqual([previewKeep]);
    } finally {
      obs.close();
      preview.close();
      world.close();
    }
  });
});
