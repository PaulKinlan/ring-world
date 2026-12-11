// The list of records loaded from someone else's file (Node).
import { describe, expect, it } from 'vitest';
import { formatBytes, worldFileName } from './files.ts';
import {
  applyForeignPlan,
  FOREIGN_MARKS_STORAGE_KEY,
  isForeignRecord,
  loadForeignMarks,
  MAX_FOREIGN_MARKS,
  saveForeignMarks,
} from './foreign.ts';

function fakeStorage(): Pick<Storage, 'getItem' | 'setItem'> & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
  return { raw, getItem: (k) => raw.get(k) ?? null, setItem: (k, v) => void raw.set(k, v) };
}

describe('foreign marks', () => {
  it('adds marks for someone else’s file and answers isForeignRecord', () => {
    const storage = fakeStorage();
    const plan = { reset: [], add: [{ save: 'cairns', id: 'local\nk1' }] };
    applyForeignPlan(plan, { foreign: true, now: 5, storage });
    const marks = loadForeignMarks(storage);
    expect(marks).toEqual([{ save: 'cairns', id: 'local\nk1', at: 5 }]);
    expect(isForeignRecord('cairns', { area: 'local', key: 'k1', value: '' }, marks)).toBe(true);
    expect(isForeignRecord('journal', { area: 'local', key: 'k1', value: '' }, marks)).toBe(false);
  });

  it('a replaced store loses its old marks; the player’s own file clears marks it brings back', () => {
    const storage = fakeStorage();
    saveForeignMarks(
      [
        { save: 'cairns', id: 'a', at: 1 },
        { save: 'cairns', id: 'b', at: 1 },
        { save: 'journal', id: 'c', at: 1 },
      ],
      storage,
    );
    applyForeignPlan(
      { reset: ['cairns'], add: [{ save: 'cairns', id: 'z' }] },
      { foreign: true, now: 2, storage },
    );
    expect(loadForeignMarks(storage).map((m) => `${m.save}:${m.id}`)).toEqual([
      'journal:c',
      'cairns:z',
    ]);
    applyForeignPlan(
      { reset: [], add: [{ save: 'journal', id: 'c' }] },
      { foreign: false, storage },
    );
    expect(loadForeignMarks(storage).map((m) => `${m.save}:${m.id}`)).toEqual(['cairns:z']);
  });

  it('reads damaged or hostile storage as no marks, and keeps the list bounded', () => {
    const storage = fakeStorage();
    for (const raw of [
      '{oops',
      '[]',
      '{"marks":5}',
      '{"marks":[{"save":1},null,{"save":"a","id":"b","at":"x"}]}',
    ]) {
      storage.raw.set(FOREIGN_MARKS_STORAGE_KEY, raw);
      expect(loadForeignMarks(storage)).toEqual([]);
    }
    expect(loadForeignMarks(null)).toEqual([]);
    expect(saveForeignMarks([], null)).toBe(false);
    const many = Array.from({ length: MAX_FOREIGN_MARKS + 10 }, (_, i) => ({
      save: 's',
      id: String(i),
      at: i,
    }));
    saveForeignMarks(many, storage);
    const kept = loadForeignMarks(storage);
    expect(kept).toHaveLength(MAX_FOREIGN_MARKS);
    expect(kept[0]?.id).toBe('10');
  });
});

describe('file helpers', () => {
  it('names and sizes', () => {
    expect(worldFileName(new Date('2026-12-11T23:59:00Z'))).toBe(
      'arcward-world-2026-12-11.arcward',
    );
    expect(worldFileName(new Date(Number.NaN))).toBe('arcward-world-save.arcward');
    expect(formatBytes(512)).toBe('512 bytes');
    expect(formatBytes(340 * 1024)).toBe('340 KB');
    expect(formatBytes(1.25 * 1024 * 1024)).toBe('1.3 MB');
    expect(formatBytes(-1)).toBe('');
  });
});
