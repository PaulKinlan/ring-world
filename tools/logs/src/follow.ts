// `pnpm logs --follow`: read new rows from the local database and append each as a JSON
// line to `.logs/YYYY-MM-DD.jsonl` (the collector Worker cannot write files, plan §10).
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Command } from './args.ts';
import { REPO_ROOT } from './db.ts';

export const TABLES = ['errors', 'reports', 'events', 'spans', 'hists', 'counts'] as const;
export type Table = (typeof TABLES)[number];

/** Which tables a command follows. */
export function tablesFor(command: Command | undefined): Table[] {
  switch (command) {
    case undefined:
      return [...TABLES];
    case 'slow':
      return ['spans', 'events', 'hists'];
    case 'frames':
      return ['hists'];
    default:
      return [command];
  }
}

/** The column a table's new rows are found by. Errors update in place, so `last_seen`. */
const TIME_COL: Record<Table, string> = {
  errors: 'last_seen',
  reports: 'received_at',
  events: 'received_at',
  spans: 'received_at',
  hists: 'received_at',
  counts: 'received_at',
};

export interface FollowLine {
  table: Table;
  [col: string]: unknown;
}

export const DEFAULT_LOG_DIR = join(REPO_ROOT, '.logs');

/** `.logs/2026-12-08.jsonl`, by the UTC date of `ms`. */
export function logFile(dir: string, ms: number): string {
  return join(dir, `${new Date(ms).toISOString().slice(0, 10)}.jsonl`);
}

/**
 * Remembers how far each table has been read. A row is new when its time is later than
 * the cursor, or equal to it and not seen yet (rows can share a millisecond).
 */
export class Follower {
  private readonly cursor = new Map<Table, number>();
  private readonly seenAtCursor = new Map<Table, Set<string>>();
  private readonly stmts = new Map<Table, ReturnType<DatabaseSync['prepare']>>();

  private readonly tables: readonly Table[];
  private readonly session: string | undefined;

  constructor(db: DatabaseSync, tables: readonly Table[], from: number, session?: string) {
    this.tables = tables;
    this.session = session;
    for (const t of tables) {
      this.cursor.set(t, from);
      this.seenAtCursor.set(t, new Set());
      const col = TIME_COL[t];
      const bySession = session === undefined ? '' : ' AND session = ?';
      this.stmts.set(
        t,
        db.prepare(`SELECT * FROM ${t} WHERE ${col} >= ?${bySession} ORDER BY ${col} LIMIT 5000`),
      );
    }
  }

  /** New rows since the last call, oldest first per table. */
  poll(): FollowLine[] {
    const out: FollowLine[] = [];
    for (const t of this.tables) {
      const col = TIME_COL[t];
      const from = this.cursor.get(t) ?? 0;
      const seen = this.seenAtCursor.get(t) ?? new Set<string>();
      const stmt = this.stmts.get(t);
      if (!stmt) continue;
      const params = this.session === undefined ? [from] : [from, this.session];
      const rows = stmt.all(...params) as Record<string, unknown>[];
      let max = from;
      let atMax = new Set<string>(seen);
      for (const row of rows) {
        const at = row[col] as number;
        // An error row keeps its id while its count grows: key by id and count.
        const key = t === 'errors' ? `${row.id}:${row.count}` : String(row.id);
        if (at === from && seen.has(key)) continue;
        if (at > max) {
          max = at;
          atMax = new Set();
        }
        if (at === max) atMax.add(key);
        out.push({ table: t, ...row });
      }
      this.cursor.set(t, max);
      this.seenAtCursor.set(t, atMax);
    }
    return out;
  }
}

/** Appends lines to the day's file, creating `.logs/` if needed. */
export function appendLines(dir: string, lines: FollowLine[], now = Date.now()): string {
  const file = logFile(dir, now);
  if (lines.length === 0) return file;
  mkdirSync(dir, { recursive: true });
  appendFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return file;
}
