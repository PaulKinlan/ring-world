// Finding and opening the local D1 database the dev collector writes. Wrangler and the
// Cloudflare Vite plugin keep each D1 database as one SQLite file under
// `<project>/.wrangler/state/v3/d1/miniflare-D1DatabaseObject/<hash>.sqlite`.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** The repository root (this file is tools/logs/src/db.ts). */
export const REPO_ROOT = resolve(import.meta.dirname, '../../..');

const D1_DIR = join('state', 'v3', 'd1', 'miniflare-D1DatabaseObject');

/** Where local Wrangler state can live: the game's dev server, the collector on its own, the root. */
export function stateDirs(root = REPO_ROOT): string[] {
  return [
    join(root, 'apps', 'web', '.wrangler'),
    join(root, 'apps', 'collector', '.wrangler'),
    join(root, '.wrangler'),
  ];
}

export class NoDatabase extends Error {}

/** Every candidate D1 file, newest first. */
export function candidateFiles(root = REPO_ROOT): string[] {
  const found: { file: string; mtime: number }[] = [];
  for (const dir of stateDirs(root)) {
    const d1 = join(dir, D1_DIR);
    if (!existsSync(d1)) continue;
    for (const f of readdirSync(d1)) {
      if (!f.endsWith('.sqlite') || f === 'metadata.sqlite') continue;
      const file = join(d1, f);
      found.push({ file, mtime: statSync(file).mtimeMs });
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime).map((c) => c.file);
}

/** True when `db` has the collector's tables (another D1 database would not). */
export function isTelemetryDb(db: DatabaseSync): boolean {
  const row = db
    .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN (?, ?, ?)")
    .get('errors', 'events', 'reports') as { n: number } | undefined;
  return row?.n === 3;
}

/** Opens `file` read-only, or the newest telemetry database under the repo. */
export function openDatabase(file?: string, root = REPO_ROOT): { db: DatabaseSync; file: string } {
  if (file) {
    if (!existsSync(file)) throw new NoDatabase(`no database at ${file}`);
    const db = new DatabaseSync(file, { readOnly: true });
    if (!isTelemetryDb(db)) {
      db.close();
      throw new NoDatabase(`${file} has no telemetry tables (errors, events, reports)`);
    }
    return { db, file };
  }
  for (const f of candidateFiles(root)) {
    const db = new DatabaseSync(f, { readOnly: true });
    if (isTelemetryDb(db)) return { db, file: f };
    db.close();
  }
  throw new NoDatabase(
    [
      'No local telemetry database yet. It appears once the dev collector has run:',
      '  pnpm dev                                         (the game, with the collector)',
      '  pnpm --filter @arcward/collector dev:fixture     (the collector on its own)',
      `Looked under: ${stateDirs(root).join(', ')}`,
      'Or pass --db <file> (or set ARCWARD_LOGS_DB).',
    ].join('\n'),
  );
}
