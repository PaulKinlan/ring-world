import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { candidateFiles, NoDatabase, openDatabase } from './db.ts';
import { type Fixture, fixture } from './test/fixture.ts';

let f: Fixture | undefined;
afterEach(() => {
  f?.dispose();
  f = undefined;
});

describe('openDatabase', () => {
  it('finds the D1 file under apps/collector/.wrangler', () => {
    f = fixture();
    const { db, file } = openDatabase(undefined, f.root);
    expect(file).toBe(f.file);
    db.close();
  });

  it('skips metadata.sqlite and D1 files without the telemetry tables', () => {
    f = fixture();
    const dir = join(
      f.root,
      'apps',
      'web',
      '.wrangler',
      'state',
      'v3',
      'd1',
      'miniflare-D1DatabaseObject',
    );
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'metadata.sqlite'), '');
    const other = new DatabaseSync(join(dir, 'other.sqlite'));
    other.exec('CREATE TABLE things (id TEXT)');
    other.close();
    // The other database is newer, so it is tried first.
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(dir, 'other.sqlite'), later, later);
    expect(candidateFiles(f.root)[0]).toBe(join(dir, 'other.sqlite'));
    const { db, file } = openDatabase(undefined, f.root);
    expect(file).toBe(f.file);
    db.close();
  });

  it('says how to make a database when there is none', () => {
    f = fixture();
    expect(() => openDatabase(undefined, join(f?.root ?? '', 'nowhere'))).toThrow(NoDatabase);
    expect(() => openDatabase(undefined, join(f?.root ?? '', 'nowhere'))).toThrow(/dev:fixture/);
    expect(() => openDatabase(join(f?.root ?? '', 'missing.sqlite'))).toThrow(/no database at/);
  });

  it('opens read-only', () => {
    f = fixture();
    const { db } = openDatabase(f.file);
    expect(() => db.exec('DELETE FROM errors')).toThrow();
    db.close();
  });

  it('skips corrupt candidates and broken symlinks, and rejects corrupt explicit paths cleanly (#521)', () => {
    f = fixture();
    const dir = join(
      f.root,
      'apps',
      'web',
      '.wrangler',
      'state',
      'v3',
      'd1',
      'miniflare-D1DatabaseObject',
    );
    mkdirSync(dir, { recursive: true });
    const corrupt = join(dir, 'corrupt.sqlite');
    writeFileSync(corrupt, 'not a sqlite file');
    const later = new Date(Date.now() + 60_000);
    utimesSync(corrupt, later, later);
    symlinkSync(join(dir, 'vanished.sqlite'), join(dir, 'dangling.sqlite'));

    const files = candidateFiles(f.root);
    expect(files).toContain(corrupt);
    expect(files).not.toContain(join(dir, 'dangling.sqlite'));

    const { db, file } = openDatabase(undefined, f.root);
    expect(file).toBe(f.file);
    db.close();

    expect(() => openDatabase(corrupt)).toThrow(NoDatabase);
  });

  it('guards nullish db in isTelemetryDb and non-string root in stateDirs', async () => {
    const { isTelemetryDb, stateDirs } = await import('./db.ts');
    expect(isTelemetryDb(null as never)).toBe(false);
    expect(stateDirs(null as never)).toHaveLength(3);
  });
});
