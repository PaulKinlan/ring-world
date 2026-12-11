// Remembers which saved records came out of someone else's world file, so text in them
// (cairn notes, names, journal lines) can be shown and handled as another person's words
// and is never passed to an AI sidekick as instructions (design 48, design 40, issue #4860).
//
// The stores keep their own record shapes, so the marks live beside them in one small
// list: store name + record id. `isForeignRecord` is the question a reader asks.
import {
  type RestoreMode,
  recordId,
  type SaveRecord,
  type SaveRegistry,
} from '../../save-registry/index.ts';
import type { WorldFileContents } from '../format/index.ts';

/** localStorage key of the list. Registered in the save registry as `foreign-text`. */
export const FOREIGN_MARKS_STORAGE_KEY = 'arcward.world-file.foreign.v1';
/** Most marks kept. The oldest go first. */
export const MAX_FOREIGN_MARKS = 4096;
const MAX_FOREIGN_BYTES = 1024 * 1024;

export interface ForeignMark {
  /** Save registry name of the store. */
  readonly save: string;
  /** `recordId` of the record. */
  readonly id: string;
  /** When it was loaded, ms since 1970. */
  readonly at: number;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The marks stored now. Anything unreadable reads as none. */
export function loadForeignMarks(storage?: StorageLike | null): ForeignMark[] {
  try {
    const raw = resolveStorage(storage)?.getItem(FOREIGN_MARKS_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length > MAX_FOREIGN_BYTES) return [];
    const parsed: unknown = JSON.parse(raw);
    const list = (parsed as { marks?: unknown } | null)?.marks;
    if (!Array.isArray(list)) return [];
    const out: ForeignMark[] = [];
    for (const m of list.slice(-MAX_FOREIGN_MARKS)) {
      if (
        m !== null &&
        typeof m === 'object' &&
        typeof m.save === 'string' &&
        m.save.length <= 64 &&
        typeof m.id === 'string' &&
        m.id.length <= 2048 &&
        typeof m.at === 'number' &&
        Number.isFinite(m.at)
      ) {
        out.push({ save: m.save, id: m.id, at: m.at });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Writes the marks. Returns false when storage refused. */
export function saveForeignMarks(
  marks: readonly ForeignMark[],
  storage?: StorageLike | null,
): boolean {
  try {
    const target = resolveStorage(storage);
    if (!target) return false;
    target.setItem(
      FOREIGN_MARKS_STORAGE_KEY,
      JSON.stringify({ v: 1, marks: marks.slice(-MAX_FOREIGN_MARKS) }),
    );
    return true;
  } catch {
    return false;
  }
}

/** True when this record of this store was loaded from someone else's file. */
export function isForeignRecord(
  save: string,
  record: SaveRecord,
  marks: readonly ForeignMark[] = loadForeignMarks(),
): boolean {
  const id = recordId(record);
  return marks.some((m) => m.save === save && m.id === id);
}

export interface ForeignPlan {
  /** Stores whose earlier marks no longer apply (their records are being replaced). */
  readonly reset: string[];
  /** Marks to add once the load has succeeded. */
  readonly add: { save: string; id: string }[];
}

/**
 * Works out, before a load, which records will arrive from the file in the stores that
 * can hold text. Mirrors `importWorld`: a merge only adds records the player lacks; a
 * ring-only file is always merged.
 */
export async function planForeignMarks(
  contents: WorldFileContents,
  registry: SaveRegistry,
  mode: RestoreMode,
  include: (save: { kind: string }) => boolean = () => true,
): Promise<ForeignPlan> {
  const reset: string[] = [];
  const add: { save: string; id: string }[] = [];
  const exported = registry.listSaves({ exportedOnly: true });
  for (const section of contents.sections) {
    const save = registry.getSave(section.name);
    if (!save || !exported.includes(save) || !include(save)) continue;
    const merging = save.canMerge && (mode === 'merge' || contents.header.rings !== undefined);
    if (!merging) reset.push(save.name);
    if (!save.holdsText) continue;
    const have = merging ? new Set((await save.dump()).map(recordId)) : new Set<string>();
    for (const rec of section.records) {
      const id = recordId(rec);
      if (!have.has(id)) add.push({ save: save.name, id });
    }
  }
  return { reset, add };
}

/**
 * Applies a plan after a successful load. `foreign: false` (the player said the file is
 * their own) still clears the marks of replaced stores, and adds none.
 */
export function applyForeignPlan(
  plan: ForeignPlan,
  options: { foreign: boolean; now?: number; storage?: StorageLike | null },
): ForeignMark[] {
  const at = options.now ?? Date.now();
  const kept = loadForeignMarks(options.storage).filter((m) => !plan.reset.includes(m.save));
  // A record the player's own file brings back is theirs again.
  const incoming = new Set(plan.add.map((a) => `${a.save}\n${a.id}`));
  const others = kept.filter((m) => !incoming.has(`${m.save}\n${m.id}`));
  const next = options.foreign ? [...others, ...plan.add.map((a) => ({ ...a, at }))] : others;
  saveForeignMarks(next, options.storage);
  return next.slice(-MAX_FOREIGN_MARKS);
}
