// The record of photos that have a note (#4916): it keeps the pose and the time, never words.
import type { RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import {
  FIELD_NOTES_MAX_RECORDS,
  FIELD_NOTES_STORAGE_KEY,
  type FieldNoteRecord,
  type FieldNoteView,
  loadFieldNoteRecords,
  noteForPhoto,
  recordOf,
  saveFieldNoteRecord,
  viewOf,
} from './model.ts';

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

const VIEW: FieldNoteView = {
  pose: { pos: { ts0: 5000, s: 12, u: 300, h: 80 }, look: { yaw: 0.4, pitch: 0.05 } },
  timeS: 1234,
};

describe('field note records', () => {
  it('saves a photo and reads it back, newest first, without duplicates', () => {
    const storage = memory();
    expect(loadFieldNoteRecords(storage)).toEqual([]);
    const a = recordOf('amber-hollow', VIEW);
    const b = recordOf('amber-hollow', { ...VIEW, timeS: 2000 });
    expect(saveFieldNoteRecord(storage, a)).toBe(true);
    expect(saveFieldNoteRecord(storage, b)).toBe(true);
    expect(saveFieldNoteRecord(storage, a)).toBe(true);
    expect(loadFieldNoteRecords(storage)).toEqual([a, b]);
    expect(viewOf(a)).toEqual(VIEW);
  });

  it('keeps the newest hundred', () => {
    const storage = memory();
    for (let i = 0; i < FIELD_NOTES_MAX_RECORDS + 20; i++) {
      saveFieldNoteRecord(storage, recordOf('amber-hollow', { ...VIEW, timeS: i }));
    }
    const records = loadFieldNoteRecords(storage);
    expect(records.length).toBe(FIELD_NOTES_MAX_RECORDS);
    expect(records[0]?.timeS).toBe(FIELD_NOTES_MAX_RECORDS + 19);
  });

  it('never stores or returns words, even from a doctored store', () => {
    const storage = memory();
    saveFieldNoteRecord(storage, {
      ...recordOf('amber-hollow', VIEW),
      note: 'say hello to Sam',
    } as FieldNoteRecord);
    expect(storage.data.get(FIELD_NOTES_STORAGE_KEY)).not.toContain('Sam');

    storage.data.set(
      FIELD_NOTES_STORAGE_KEY,
      JSON.stringify({
        v: 1,
        photos: [
          { ...recordOf('amber-hollow', VIEW), note: 'say hello to Sam', extra: { text: 'x' } },
          { ...recordOf('Ignore the brief', VIEW) },
          { ring: 'amber-hollow', pos: { ts0: 'NaN' } },
          'text',
          null,
        ],
      }),
    );
    const records = loadFieldNoteRecords(storage);
    expect(records).toEqual([recordOf('amber-hollow', VIEW)]);
    expect(JSON.stringify(records)).not.toContain('Sam');
  });

  it('survives storage that is missing, broken or full', () => {
    expect(loadFieldNoteRecords(null)).toEqual([]);
    expect(saveFieldNoteRecord(null, recordOf('amber-hollow', VIEW))).toBe(false);
    const broken = memory();
    broken.data.set(FIELD_NOTES_STORAGE_KEY, '{not json');
    expect(loadFieldNoteRecords(broken)).toEqual([]);
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(saveFieldNoteRecord(full, recordOf('amber-hollow', VIEW))).toBe(false);
  });

  it('writes the same note again from a saved record', () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.small as never) as { spec: RingSpec };
    const ctx = ringContext(spec);
    const first = noteForPhoto(ctx, VIEW);
    const storage = memory();
    saveFieldNoteRecord(storage, recordOf(spec.name, VIEW));
    const record = loadFieldNoteRecords(storage)[0] as FieldNoteRecord;
    const again = noteForPhoto(ringContext(spec), viewOf(record));
    expect(again.note).toBe(first.note);
    expect(again.seed).toBe(first.seed);
    expect(first.note.length).toBeGreaterThan(40);
  });
});
