import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { applyLocalD1Migrations } from './local-migrations.ts';

it('names the failing D1 migration and commits only complete files in order', async () => {
  const root = mkdtempSync(join(tmpdir(), 'collector-migrations-'));
  try {
    writeFileSync(join(root, '03-broken.sql'), 'INSERT INTO t VALUES (2); SELECT * FROM missing;');
    writeFileSync(join(root, '01-create.sql'), 'CREATE TABLE t (id INTEGER);');
    writeFileSync(join(root, '02-seed.sql'), 'INSERT INTO t VALUES (1);');
    await expect(applyLocalD1Migrations(root, root)).rejects.toThrow(/03-broken.sql.*missing/);
    const dir = join(root, 'v3', 'd1', 'miniflare-D1DatabaseObject');
    const file = readdirSync(dir).find(
      (name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite',
    );
    if (!file) throw new Error('No persisted D1 database');
    const db = new DatabaseSync(join(dir, file), { readOnly: true });
    try {
      expect(db.prepare('SELECT id FROM t').all()).toEqual([{ id: 1 }]);
      expect(db.prepare('SELECT name FROM d1_migrations ORDER BY id').all()).toEqual([
        { name: '01-create.sql' },
        { name: '02-seed.sql' },
      ]);
    } finally {
      db.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
