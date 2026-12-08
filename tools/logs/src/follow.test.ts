import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendLines, Follower, logFile, tablesFor } from './follow.ts';
import { type Fixture, fixture, T } from './test/fixture.ts';

let f: Fixture | undefined;
afterEach(() => {
  f?.dispose();
  f = undefined;
});

describe('Follower', () => {
  it('returns rows from the start time, then only new ones', () => {
    f = fixture();
    const fo = new Follower(f.db, tablesFor(undefined), T - 10_000);
    const first = fo.poll();
    expect(first.map((l) => `${l.table}:${l.id}`).sort()).toEqual(
      ['counts:c1', 'errors:e-new', 'events:ev-loaf', 'hists:h2', 'hists:h3'].sort(),
    );
    expect(fo.poll()).toEqual([]);

    // A new event at the same millisecond as the last one, and a later one.
    const ev = (id: string, at: number) =>
      f?.insert('events', { id, received_at: at, session: 's1', thread: 'main', name: 'x', t: at });
    ev('same-ms', T - 8_000 + 0);
    ev('later', T + 1);
    expect(fo.poll().map((l) => l.id)).toEqual(['same-ms', 'later']);
    expect(fo.poll()).toEqual([]);
  });

  it('reports an error again when it repeats', () => {
    f = fixture();
    const fo = new Follower(f.db, ['errors'], T);
    expect(fo.poll()).toEqual([]);
    f.db
      .prepare('UPDATE errors SET count = count + 1, last_seen = ? WHERE id = ?')
      .run(T + 5, 'e-new');
    expect(fo.poll()).toMatchObject([{ table: 'errors', id: 'e-new', count: 4 }]);
  });

  it('filters by session', () => {
    f = fixture();
    const fo = new Follower(f.db, ['errors'], 0, 's0');
    expect(fo.poll().map((l) => l.id)).toEqual(['e-old']);
  });

  it('follows the tables a command needs', () => {
    expect(tablesFor('errors')).toEqual(['errors']);
    expect(tablesFor('slow')).toEqual(['spans', 'events', 'hists']);
    expect(tablesFor(undefined)).toHaveLength(6);
  });
});

describe('appendLines', () => {
  it('appends JSON lines to the day file', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'arcward-logs-out-')), '.logs');
    try {
      const file = appendLines(dir, [{ table: 'events', id: 'a' }], T);
      appendLines(dir, [{ table: 'errors', id: 'b' }], T);
      expect(file).toBe(logFile(dir, T));
      expect(file.endsWith('2026-12-08.jsonl')).toBe(true);
      const lines = readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(lines).toEqual([
        { table: 'events', id: 'a' },
        { table: 'errors', id: 'b' },
      ]);
    } finally {
      rmSync(join(dir, '..'), { recursive: true, force: true });
    }
  });
});
