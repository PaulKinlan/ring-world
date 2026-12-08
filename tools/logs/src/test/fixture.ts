// A fixture telemetry database: the collector's real migrations plus known rows, in a
// temp folder laid out the way Wrangler lays out local D1 state.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

const MIGRATIONS = resolve(import.meta.dirname, '../../../../apps/collector/migrations');

/** 2026-12-08 12:00:00 UTC. Fixture rows are placed relative to this. */
export const T = Date.UTC(2026, 11, 8, 12, 0, 0);

export interface Fixture {
  root: string;
  file: string;
  /** A writable handle, for adding rows during a test. */
  db: DatabaseSync;
  insert(table: string, row: Record<string, SQLInputValue>): void;
  dispose(): void;
}

/** An empty migrated database at `<root>/apps/collector/.wrangler/state/v3/d1/...`. */
export function emptyFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'arcward-logs-'));
  const dir = join(
    root,
    'apps',
    'collector',
    '.wrangler',
    'state',
    'v3',
    'd1',
    'miniflare-D1DatabaseObject',
  );
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'abc123.sqlite');
  const db = new DatabaseSync(file);
  // Throwaway temp-dir test fixtures do not need crash-recovery fsyncs per DDL/INSERT;
  // skipping fsync prevents 5-10 s ext4 stalls under concurrent CI load (#626) while still
  // writing a normal on-disk SQLite file readable by separate read-only connections.
  db.exec('PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY;');
  db.exec('BEGIN');
  try {
    for (const m of readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql'))
      .sort()) {
      db.exec(readFileSync(join(MIGRATIONS, m), 'utf8'));
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    db.close();
    rmSync(root, { recursive: true, force: true });
    throw e;
  }
  return {
    root,
    file,
    db,
    insert(table, row) {
      const cols = Object.keys(row);
      db.prepare(
        `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      ).run(...cols.map((c) => row[c] ?? null));
    },
    dispose() {
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const ctx = { session: 's1', build: 'dev', address: '/r/amber-hollow' };

/** The standard fixture: one session with errors, reports, events, frames and spans. */
export function fixture(): Fixture {
  const f = emptyFixture();
  f.db.exec('BEGIN');
  try {
    // Errors: an old one (20 min ago) and a recent repeated one.
    f.insert('errors', {
      id: 'e-old',
      fingerprint: 'fp-old',
      first_seen: T - 20 * 60_000,
      last_seen: T - 20 * 60_000,
      count: 1,
      message: 'Old failure',
      stack: null,
      build: 'dev',
      thread: 'main',
      session: 's0',
    });
    f.insert('errors', {
      id: 'e-new',
      fingerprint: 'fp-new',
      first_seen: T - 60_000,
      last_seen: T - 5_000,
      count: 3,
      message: 'TypeError: x is undefined',
      stack: 'at step (sim.ts:10:5)\nat tick (sim.ts:40:3)',
      build: 'dev',
      gen: '1-dev',
      gpu: 'swiftshader',
      thread: 'sim',
      session: 's1',
    });
    // Reports.
    f.insert('reports', {
      id: 'r1',
      received_at: T - 30_000,
      type: 'crash',
      url: 'https://localhost:8787/',
      user_agent_class: 'chrome-150',
      body_json: JSON.stringify({ reason: 'oom' }),
      build: 'dev',
      session: 's1',
    });
    f.insert('reports', {
      id: 'r2',
      received_at: T - 20_000,
      type: 'deprecation',
      url: 'https://localhost:8787/',
      body_json: JSON.stringify({ id: 'SomeApi' }),
      session: 's1',
    });
    // Events: a navigation and a long animation frame (ms 80) ending at T - 10 s.
    f.insert('events', {
      id: 'ev-nav',
      received_at: T - 50_000,
      ...ctx,
      thread: 'main',
      name: 'navigation',
      t: T - 55_000,
      data_json: JSON.stringify({ type: 'navigate', ttfbMs: 12 }),
    });
    f.insert('events', {
      id: 'ev-loaf',
      received_at: T - 9_000,
      ...ctx,
      thread: 'main',
      name: 'loaf',
      t: T - 10_000,
      data_json: JSON.stringify({ ms: 80, blockingMs: 30, scripts: [] }),
    });
    // A slow sampled frame at T - 20 s (25 ms) with two phase spans inside, one span outside.
    const s = (id: string, name: string, t0: number, dur: number, thread = 'render') =>
      f.insert('spans', { id, received_at: T - 15_000, ...ctx, thread, name, t0, dur });
    s('sp-frame', 'frame.render', T - 20_000, 25);
    s('sp-terrain', 'render.terrain', T - 20_000 + 2, 14);
    s('sp-sky', 'render.sky', T - 20_000 + 17, 6);
    s('sp-elsewhere', 'render.sky', T - 30_000, 3);
    s('sp-fast', 'frame.render', T - 25_000, 8);
    // Inside the long animation frame's estimated window.
    s('sp-in-loaf', 'ui.layout', T - 10_000 - 60, 40, 'main');
    // Histograms: frame.ms over budget in one window, under in another; one non-frame hist.
    const h = (id: string, name: string, t: number, count: number, p50: number, p95: number) =>
      f.insert('hists', {
        id,
        received_at: t + 100,
        ...ctx,
        thread: 'main',
        name,
        t,
        count,
        p50,
        p95,
        p99: p95 + 2,
        max: p95 + 10,
        gpu: 'swiftshader',
      });
    h('h1', 'frame.ms', T - 15_000, 300, 9, 22);
    h('h2', 'frame.ms', T - 10_000, 300, 7, 12);
    h('h3', 'resource.ms', T - 10_000, 10, 30, 90);
    f.insert('counts', {
      id: 'c1',
      received_at: T - 8_000,
      ...ctx,
      thread: 'main',
      name: 'resource.bytes',
      t: T - 8_100,
      value: 1024,
    });
    f.db.exec('COMMIT');
  } catch (e) {
    f.db.exec('ROLLBACK');
    f.dispose();
    throw e;
  }
  return f;
}
