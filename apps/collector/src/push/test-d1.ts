// A D1 stand-in for the push tests: the real migration in an in-memory SQLite database.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-11-push-schedule.sql'),
  'utf8',
);

export interface TestD1 {
  readonly db: D1Database;
  /** Statements run so far, to show a refused request never reached the database. */
  readonly statements: string[];
  rows<T = Record<string, unknown>>(sql: string, ...params: SQLInputValue[]): T[];
  close(): void;
}

export function createPushD1(): TestD1 {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migrationSql);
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
    async batch(stmts: { run: () => Promise<unknown> }[]) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;
  return {
    db,
    statements,
    rows: <T>(sql: string, ...params: SQLInputValue[]) => sqlite.prepare(sql).all(...params) as T[],
    close: () => sqlite.close(),
  };
}
