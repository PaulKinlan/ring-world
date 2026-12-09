// `pnpm logs --follow`: read new rows from the local database and append each as a JSON
// line to `.logs/YYYY-MM-DD.jsonl` (the collector Worker cannot write files, plan §10).
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Command } from './args.ts';
import { REPO_ROOT } from './db.ts';

export const TABLES = ['errors', 'reports', 'events', 'spans', 'hists', 'counts'] as const;
export type Table = (typeof TABLES)[number];
const TABLE_SET = new Set<string>(TABLES);

/** Which tables a command follows. */
export function tablesFor(command: Command | undefined): Table[] {
  switch (command) {
    case undefined:
      return [...TABLES];
    case 'errors':
    case 'reports':
    case 'events':
      return [command];
    case 'slow':
      return ['spans', 'events', 'hists'];
    case 'frames':
      return ['hists'];
    case 'phone-report':
      return ['events'];
    default:
      throw new RangeError(`tablesFor: unknown command "${String(command)}"`);
  }
}

export interface FollowLine {
  table: Table;
  [col: string]: unknown;
}

export const DEFAULT_LOG_DIR = join(REPO_ROOT, '.logs');

/** `.logs/2026-12-08.jsonl`, by the UTC date of `ms`. */
export function logFile(dir: string, ms: number): string {
  if (typeof dir !== 'string' || !dir) {
    throw new RangeError(`logFile: dir must be a non-empty string, got ${String(dir)}`);
  }
  const d = new Date(ms);
  if (typeof ms !== 'number' || !Number.isFinite(ms) || Number.isNaN(d.getTime())) {
    throw new RangeError(`logFile: ms must be a valid epoch ms, got ${String(ms)}`);
  }
  return join(dir, `${d.toISOString().slice(0, 10)}.jsonl`);
}

/** Rows read per table per poll; the rest are read on the next poll. */
export const BATCH = 5000;
/**
 * Errors are updated in place, and the collector takes `now` before its write commits, so
 * a slower request can commit an older `last_seen` after a newer one. Errors are re-read
 * this far behind the newest `last_seen` seen, and deduplicated by id and count.
 */
export const ERROR_LOOKBACK_MS = 60_000;

/**
 * Remembers how far each table has been read. Append-only tables are read by SQLite
 * `rowid`, which is insertion (commit) order, so a row is never skipped because its
 * timestamp is older than one already read, and rows sharing a millisecond are paged
 * through like any others. Errors are read by `last_seen` with a lookback window.
 */
export class Follower {
  private readonly tables: readonly Table[];
  private readonly session: string | undefined;
  private readonly from: number;
  private readonly rowCursor = new Map<Table, number>();
  private errorCursor: number;
  /** `id:count` of error rows already emitted, with their `last_seen`. */
  private readonly errorSeen = new Map<string, number>();
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync, tables: readonly Table[], from: number, session?: string) {
    if (!db || typeof db.prepare !== 'function') {
      throw new RangeError('Follower: db must be an open DatabaseSync instance');
    }
    if (!Array.isArray(tables)) {
      throw new RangeError('Follower: tables must be an array of known telemetry table names');
    }
    for (const t of tables) {
      if (typeof t !== 'string' || !TABLE_SET.has(t)) {
        throw new RangeError(`Follower: unknown table "${String(t)}"`);
      }
    }
    if (!Number.isFinite(from)) {
      throw new RangeError(`Follower: from must be a finite epoch ms, got ${String(from)}`);
    }
    this.db = db;
    this.tables = [...tables];
    this.session = session;
    this.from = from;
    this.errorCursor = from;
    for (const t of this.tables) {
      if (t === 'errors') continue;
      // Start just before the first row received since `from`, or after the last row.
      const first = db
        .prepare(`SELECT min(rowid) AS r FROM ${t} WHERE received_at >= ?`)
        .get(from) as { r: number | null } | undefined;
      const last = db.prepare(`SELECT max(rowid) AS r FROM ${t}`).get() as
        | { r: number | null }
        | undefined;
      this.rowCursor.set(t, first?.r != null ? first.r - 1 : (last?.r ?? 0));
    }
  }

  /** New rows since the last call, oldest first per table. */
  poll(): FollowLine[] {
    const out: FollowLine[] = [];
    const bySession = this.session === undefined ? '' : ' AND session = ?';
    const sessionParam = this.session === undefined ? [] : [this.session];
    for (const t of this.tables) {
      if (t === 'errors') {
        this.pollErrors(out, bySession, sessionParam);
        continue;
      }
      let cursor = this.rowCursor.get(t) ?? 0;
      const rows = this.db
        .prepare(
          `SELECT rowid AS _rowid, * FROM ${t} WHERE rowid > ? AND received_at >= ?${bySession}` +
            ' ORDER BY rowid LIMIT ?',
        )
        .all(cursor, this.from, ...sessionParam, BATCH) as Record<string, unknown>[];
      for (const { _rowid, ...row } of rows) {
        cursor = _rowid as number;
        out.push({ table: t, ...row });
      }
      this.rowCursor.set(t, cursor);
    }
    return out;
  }

  private pollErrors(out: FollowLine[], bySession: string, sessionParam: string[]): void {
    const rows = this.db
      .prepare(`SELECT * FROM errors WHERE last_seen >= ?${bySession} ORDER BY last_seen`)
      .all(this.errorCursor - ERROR_LOOKBACK_MS, ...sessionParam) as Record<string, unknown>[];
    let newest = this.errorCursor;
    for (const row of rows) {
      const at = row.last_seen as number;
      if (at < this.from) continue;
      // An error row keeps its id while its count grows: key by id and count.
      const key = `${row.id}:${row.count}`;
      if (this.errorSeen.has(key)) continue;
      this.errorSeen.set(key, at);
      newest = Math.max(newest, at);
      out.push({ table: 'errors', ...row });
    }
    this.errorCursor = newest;
    const forget = newest - 2 * ERROR_LOOKBACK_MS;
    for (const [k, at] of this.errorSeen) if (at < forget) this.errorSeen.delete(k);
  }
}

/** Appends lines to the day's file, creating `.logs/` if needed. */
export function appendLines(dir: string, lines: FollowLine[], now = Date.now()): string {
  const file = logFile(dir, now);
  if (!Array.isArray(lines) || lines.length === 0) return file;
  mkdirSync(dir, { recursive: true });
  appendFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return file;
}
