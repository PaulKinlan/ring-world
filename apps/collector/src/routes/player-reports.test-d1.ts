// Test support for the player-reports tests: the real migrations in in-memory SQLite.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const migrations = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');
const NEEDED = [
  '2026-12-09-shared-world.sql',
  '2026-12-09-shared-edits.sql',
  '2026-12-10-echo-stones.sql',
  '2026-12-13-player-reports.sql',
  '2026-12-14-world-tombstones.sql',
  '2026-12-14-echo-removals.sql',
  '2026-12-14-shared-traces.sql',
  '2026-12-14-trace-moderation.sql',
  '2026-12-16-echo-report-networks.sql',
  '2026-12-16-trace-report-networks.sql',
];

export interface ReportsTestD1 {
  readonly db: D1Database;
  readonly statements: string[];
  rows<T = Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T[];
  exec(sql: string): void;
  close(): void;
}

export function createReportsD1(): ReportsTestD1 {
  const sqlite = new DatabaseSync(':memory:');
  for (const m of NEEDED) sqlite.exec(readFileSync(join(migrations, m), 'utf8'));
  const statements: string[] = [];
  const wrap = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind(...values: unknown[]) {
        return wrap(sql, values as SQLInputValue[]);
      },
      async first<T>() {
        statements.push(sql);
        return (sqlite.prepare(sql).get(...params) as T | undefined) ?? null;
      },
      async all<T>() {
        statements.push(sql);
        const results = sqlite.prepare(sql).all(...params) as T[];
        return { results, success: true, meta: { changes: 0 } };
      },
      async run() {
        statements.push(sql);
        const info = sqlite.prepare(sql).run(...params);
        return { results: [], success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    }) as unknown as D1PreparedStatement;
  const db = {
    prepare: (sql: string) => wrap(sql),
    batch: (statements: D1PreparedStatement[]) => Promise.all(statements.map((s) => s.all())),
  } as unknown as D1Database;
  return {
    db,
    statements,
    rows: <T>(sql: string, ...params: SQLInputValue[]) => sqlite.prepare(sql).all(...params) as T[],
    exec: (sql: string) => sqlite.exec(sql),
    close: () => sqlite.close(),
  };
}

/** Inserts one shared-edit op row directly (the shared-edits route has its own tests). */
export function insertBuildOp(
  d1: ReportsTestD1,
  op: {
    ringKey?: string;
    entityId: string;
    authorId: string;
    action?: 'place' | 'remove';
    chunk?: [number, number, number];
    clientOpId?: string;
  },
): void {
  const [cx, cy, cz] = op.chunk ?? [1, 2, 0];
  d1.rows(
    `INSERT INTO shared_edit_ops (ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action,
       entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
     VALUES (?, ?, ?, ?, 0, 0, 'build', ?, ?, ?, ?, 'human', 1, 1000, 0, ?) RETURNING seq`,
    op.ringKey ?? 'amber-hollow',
    cx,
    cy,
    cz,
    op.action ?? 'place',
    op.entityId,
    op.clientOpId ?? `op-${op.entityId}-${op.action ?? 'place'}`,
    op.authorId,
    op.action === 'remove'
      ? '{}'
      : JSON.stringify({
          pos: { ts0: 6, s: 64, u: 96, h: 1 },
          partKind: 'wall',
          material: 'stone',
          yawDeg: 0,
        }),
  );
}

/** Inserts one shared-world expedition trace row (and its underlying cairn ops when needed). */
export function insertTrace(
  d1: ReportsTestD1,
  opts: {
    ringKey?: string;
    traceId: string;
    authorId: string;
    markers?: readonly string[];
    removed?: 0 | 1;
    hidden?: 0 | 1;
    rev?: number;
    expiresAt?: number;
  },
): void {
  const markers = opts.markers ?? [`${opts.traceId}-m1`, `${opts.traceId}-m2`];
  const ringKey = opts.ringKey ?? 'amber-hollow';
  d1.rows(
    `INSERT INTO shared_traces (
       ring_key, trace_id, rs, ru, author_id, author_kind, markers_json,
       objective_kind, objective_json, content_key, length_m, created_at, expires_at,
       removed, hidden, report_count, rev
     ) VALUES (?, ?, 0, 0, ?, 'human', ?, 'overlook', '{"ts0":6,"s":0,"u":0,"h":1}', ?, 420, 1000, ?, ?, ?, 0, ?)
     RETURNING seq`,
    ringKey,
    opts.traceId,
    opts.authorId,
    JSON.stringify(markers),
    `ck:${ringKey}:${opts.traceId}`,
    opts.expiresAt ?? 9_999_999_999_999,
    opts.removed ?? 0,
    opts.hidden ?? 0,
    opts.rev ?? 1,
  );
}
