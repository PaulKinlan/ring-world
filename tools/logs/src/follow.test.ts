import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appendLines, BATCH, Follower, logFile, tablesFor } from './follow.ts';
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

  it('pages through rows that share a millisecond, past one batch', () => {
    f = fixture();
    const fo = new Follower(f.db, ['events'], T + 1);
    f.db.exec('BEGIN');
    for (let i = 0; i < BATCH + 10; i++) {
      f.insert('events', {
        id: `tie${i}`,
        received_at: T + 5,
        session: 's1',
        thread: 'main',
        name: 'x',
        t: T,
      });
    }
    f.db.exec('COMMIT');
    expect(fo.poll()).toHaveLength(BATCH);
    expect(fo.poll()).toHaveLength(10);
    expect(fo.poll()).toEqual([]);
  });

  it('does not skip a row that commits after a newer one', () => {
    f = fixture();
    const fo = new Follower(f.db, ['events', 'errors'], T + 1);
    f.insert('events', {
      id: 'newer',
      received_at: T + 50,
      session: 's1',
      thread: 'main',
      name: 'x',
      t: T,
    });
    expect(fo.poll().map((l) => l.id)).toEqual(['newer']);
    f.insert('events', {
      id: 'older',
      received_at: T + 20,
      session: 's1',
      thread: 'main',
      name: 'x',
      t: T,
    });
    expect(fo.poll().map((l) => l.id)).toEqual(['older']);
    // The same for errors, which are upserted with their receive time.
    f.insert('errors', {
      id: 'en',
      fingerprint: 'n',
      first_seen: T + 50,
      last_seen: T + 50,
      message: 'n',
    });
    expect(fo.poll().map((l) => l.id)).toEqual(['en']);
    f.insert('errors', {
      id: 'eo',
      fingerprint: 'o',
      first_seen: T + 20,
      last_seen: T + 20,
      message: 'o',
    });
    expect(fo.poll().map((l) => l.id)).toEqual(['eo']);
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

  it('rejects non-finite start timestamps (#708)', () => {
    const fix = fixture();
    f = fix;
    expect(() => new Follower(fix.db, ['errors'], Number.NaN)).toThrow(RangeError);
    expect(() => new Follower(fix.db, ['errors'], Number.POSITIVE_INFINITY)).toThrow(RangeError);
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

  it('rejects invalid table names and out-of-range timestamps, and ignores NaN error last_seen', () => {
    const fix = fixture();
    f = fix;
    expect(() => new Follower(fix.db, ['users' as unknown as 'errors'], T)).toThrow(RangeError);
    expect(() => logFile('/tmp', Number.NaN)).toThrow(RangeError);
    expect(() => logFile('/tmp', 1e18)).toThrow(RangeError);
    expect(() => appendLines('/tmp', [], Number.POSITIVE_INFINITY)).toThrow(RangeError);

    // Non-numeric last_seen row does not poison Follower errorCursor to NaN.
    fix.insert('errors', {
      id: 'e-nan',
      fingerprint: 'fp-nan',
      first_seen: T + 1,
      last_seen: 'not-a-number' as unknown as number,
      message: 'weird',
    });
    fix.insert('errors', {
      id: 'e-ok',
      fingerprint: 'fp-ok',
      first_seen: T + 10,
      last_seen: T + 10,
      message: 'valid',
    });
    const fo = new Follower(fix.db, ['errors'], T);
    expect(fo.poll().map((l) => l.id)).toEqual(['e-ok']);
  });
});
