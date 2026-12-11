// The note for a photo, and the record of which photos have one (#4916, design 49).
// A record keeps where the camera stood and when, never the words: the note is written again
// from the facts each time, so a record loaded from someone else's world file cannot carry
// their text into a note, a postcard or, later, a model's brief.
import type { RingPos } from '@arcward/core';
import {
  type FieldNoteFacts,
  type FieldNoteOptions,
  type FieldNotePose,
  fieldNoteFacts,
} from '@arcward/sim';
import type { RingContext } from '@arcward/worldgen';
import { photoNoteSeed, templateNote } from './note.ts';

export const FIELD_NOTES_FLAG = 'field-notes';
export const FIELD_NOTES_STORAGE_KEY = 'arcward.field-notes.v1';
/** The newest this many photos are kept, across rings. */
export const FIELD_NOTES_MAX_RECORDS = 100;
/** The game camera's vertical field of view (`ViewSnapshot.fovRad` default, 1.2 rad). */
export const FIELD_NOTE_FOV_DEG = (1.2 * 180) / Math.PI;

export interface FieldNoteView {
  readonly pose: FieldNotePose;
  readonly timeS: number;
}

export interface PhotoNote {
  readonly seed: number;
  readonly facts: FieldNoteFacts;
  readonly note: string;
}

/** The note for a photo taken from `view` on the ring of `ctx`. The same photo, the same note. */
export function noteForPhoto(
  ctx: RingContext,
  view: FieldNoteView,
  options?: FieldNoteOptions,
): PhotoNote {
  const facts = fieldNoteFacts(ctx, view.pose, FIELD_NOTE_FOV_DEG, view.timeS, options);
  const seed = photoNoteSeed(ctx.spec.seed, view.pose, view.timeS);
  return { seed, facts, note: templateNote(facts, seed) };
}

/** One photo that has a note: enough to write the note again, and nothing else. */
export interface FieldNoteRecord {
  /** The ring's name (its address), not its seed. */
  readonly ring: string;
  readonly pos: RingPos;
  readonly yaw: number;
  readonly pitch: number;
  readonly timeS: number;
}

export interface FieldNoteStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function cleanRecord(raw: unknown): FieldNoteRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const pos = r.pos as Record<string, unknown> | null;
  if (typeof r.ring !== 'string' || r.ring.length === 0 || r.ring.length > 64) return null;
  if (!/^[a-z0-9-]+$/.test(r.ring)) return null;
  if (!pos || typeof pos !== 'object') return null;
  if (!finite(pos.ts0) || !finite(pos.s) || !finite(pos.u) || !finite(pos.h)) return null;
  if (!finite(r.yaw) || !finite(r.pitch) || !finite(r.timeS)) return null;
  return {
    ring: r.ring,
    pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
    yaw: r.yaw,
    pitch: r.pitch,
    timeS: r.timeS,
  };
}

/** The saved records, newest first. Anything malformed is dropped, never thrown on. */
export function loadFieldNoteRecords(storage: FieldNoteStorage | null): FieldNoteRecord[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(FIELD_NOTES_STORAGE_KEY) ?? 'null');
    const list = (parsed as { photos?: unknown } | null)?.photos;
    if (!Array.isArray(list)) return [];
    const out: FieldNoteRecord[] = [];
    for (const raw of list) {
      const record = cleanRecord(raw);
      if (record) out.push(record);
      if (out.length >= FIELD_NOTES_MAX_RECORDS) break;
    }
    return out;
  } catch {
    return [];
  }
}

function sameRecord(a: FieldNoteRecord, b: FieldNoteRecord): boolean {
  return (
    a.ring === b.ring &&
    a.pos.ts0 === b.pos.ts0 &&
    a.pos.s === b.pos.s &&
    a.pos.u === b.pos.u &&
    a.pos.h === b.pos.h &&
    a.yaw === b.yaw &&
    a.pitch === b.pitch &&
    a.timeS === b.timeS
  );
}

/** Saves a photo's record at the front of the list. Returns false when storage refuses. */
export function saveFieldNoteRecord(
  storage: FieldNoteStorage | null,
  record: FieldNoteRecord,
): boolean {
  const clean = cleanRecord(record);
  if (!storage || !clean) return false;
  const rest = loadFieldNoteRecords(storage).filter((r) => !sameRecord(r, clean));
  const photos = [clean, ...rest].slice(0, FIELD_NOTES_MAX_RECORDS);
  try {
    storage.setItem(FIELD_NOTES_STORAGE_KEY, JSON.stringify({ v: 1, photos }));
    return true;
  } catch {
    return false;
  }
}

export function recordOf(ring: string, view: FieldNoteView): FieldNoteRecord {
  return {
    ring,
    pos: { ...view.pose.pos },
    yaw: view.pose.look.yaw,
    pitch: view.pose.look.pitch,
    timeS: view.timeS,
  };
}

export function viewOf(record: FieldNoteRecord): FieldNoteView {
  return {
    pose: { pos: record.pos, look: { yaw: record.yaw, pitch: record.pitch } },
    timeS: record.timeS,
  };
}
