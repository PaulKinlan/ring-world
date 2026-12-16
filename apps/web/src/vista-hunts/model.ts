// Vista hunts on the page (idea G7, design 57, task `web-vista-hunts`): which hunts are open,
// which are solved, and whether a photo counts. Pure: no DOM, no workers, storage passed in.
import type { VistaCheck } from '@arcward/sim';
import type { VistaHunt } from '@arcward/worldgen';

export const VISTA_HUNTS_FLAG = 'vista-hunts';
/** One record per ring: `arcward.vista-hunts.v1.<ringKey>` (registered in the save registry). */
export const VISTA_HUNTS_STORAGE_PREFIX = 'arcward.vista-hunts.v1.';
/** Past hunts stay open for a week (choice VH2): today and the six days before it. */
export const VISTA_OPEN_DAYS = 7;
const DAY_MS = 86_400_000;
const MAX_BOOK_ENTRIES = 400;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface SolvedVista {
  readonly date: string;
  readonly template: string;
  /** Wall-clock time the photo was taken, ms since the epoch. */
  readonly solvedAtMs: number;
  /** Day index of the hunt minus the day it was solved: 0 on the day, up to 6 late. */
  readonly daysLate: number;
}

/** What a player has solved on one ring. */
export interface VistaBook {
  readonly ringKey: string;
  readonly solved: Readonly<Record<string, SolvedVista>>;
}

export type VistaStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function emptyVistaBook(ringKey: string): VistaBook {
  return { ringKey, solved: {} };
}

/** Reads a ring's book. Anything unreadable or malformed is an empty book, never a throw. */
export function loadVistaBook(
  storage: VistaStorage | null | undefined,
  ringKey: string,
): VistaBook {
  const solved: Record<string, SolvedVista> = {};
  try {
    const raw = storage?.getItem(VISTA_HUNTS_STORAGE_PREFIX + ringKey);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    const list =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as { solved?: unknown }).solved
        : null;
    if (list && typeof list === 'object' && !Array.isArray(list)) {
      for (const [date, value] of Object.entries(list as Record<string, unknown>)) {
        if (!DATE_RE.test(date) || !value || typeof value !== 'object') continue;
        const v = value as Record<string, unknown>;
        if (typeof v.template !== 'string' || v.template.length > 64) continue;
        if (typeof v.solvedAtMs !== 'number' || !Number.isFinite(v.solvedAtMs)) continue;
        const daysLate =
          typeof v.daysLate === 'number' && Number.isInteger(v.daysLate) && v.daysLate >= 0
            ? Math.min(v.daysLate, VISTA_OPEN_DAYS - 1)
            : 0;
        solved[date] = { date, template: v.template, solvedAtMs: v.solvedAtMs, daysLate };
      }
    }
  } catch {
    // Private mode, a full disk or someone else's JSON: start an empty book.
  }
  return { ringKey, solved };
}

/** Writes a ring's book, keeping the newest `MAX_BOOK_ENTRIES`. False when storage refused. */
export function saveVistaBook(storage: VistaStorage | null | undefined, book: VistaBook): boolean {
  if (!storage) return false;
  try {
    const dates = Object.keys(book.solved).sort().slice(-MAX_BOOK_ENTRIES);
    const solved: Record<string, SolvedVista> = {};
    for (const date of dates) solved[date] = book.solved[date] as SolvedVista;
    storage.setItem(VISTA_HUNTS_STORAGE_PREFIX + book.ringKey, JSON.stringify({ v: 1, solved }));
    return true;
  } catch {
    return false;
  }
}

/** The UTC day index (whole days since 1970-01-01) of a wall-clock time. */
export function vistaDayIndexOf(nowMs: number): number {
  return Math.floor((Number.isFinite(nowMs) ? nowMs : 0) / DAY_MS);
}

/** Day indices of the open hunts, today first. */
export function openVistaDays(todayIndex: number): number[] {
  return Array.from({ length: VISTA_OPEN_DAYS }, (_, k) => todayIndex - k);
}

/** Whether a hunt can still be solved today: set within the last week and not solved yet. */
export function isVistaOpen(hunt: VistaHunt, book: VistaBook, todayIndex: number): boolean {
  const age = todayIndex - hunt.dayIndex;
  return age >= 0 && age < VISTA_OPEN_DAYS && !Object.hasOwn(book.solved, hunt.date);
}

/**
 * Remembers when the game clock was last moved by hand, so a photo taken in a window the
 * player scrubbed or fast-forwarded into is a preview and does not count. The clock running by
 * itself into the window is the only way in.
 */
export class VistaClockGuard {
  #lastTimeS: number | null = null;
  #lastWallMs = 0;
  /** Sim time at which the last hand-moved clock landed (the page's first reading counts). */
  #movedToS: number | null = null;

  /** Feed every view reading: sim time and the wall clock it was read at. */
  observe(timeS: number, wallMs: number): void {
    if (!Number.isFinite(timeS) || !Number.isFinite(wallMs)) return;
    if (this.#lastTimeS === null) {
      this.#movedToS = timeS;
    } else {
      const wallS = Math.max(0, (wallMs - this.#lastWallMs) / 1000);
      const simS = timeS - this.#lastTimeS;
      // The clock runs at one game second a second. Readings are up to half a second apart and
      // a busy page can stall, so allow double speed plus two seconds before calling it moved.
      if (simS < -0.5 || simS > wallS * 2 + 2) this.#movedToS = timeS;
    }
    this.#lastTimeS = timeS;
    this.#lastWallMs = wallMs;
  }

  /** Forget everything (a new ring has its own clock). */
  reset(): void {
    this.#lastTimeS = null;
    this.#movedToS = null;
  }

  /**
   * True when the clock was moved into the window occurrence that `timeS` is in: the photo is a
   * preview. `dayFraction` is the local day fraction at the hunt's place at `timeS`.
   */
  movedIntoWindow(hunt: VistaHunt, timeS: number, dayFraction: number): boolean {
    if (this.#movedToS === null) return false;
    const { startFraction, dayLengthS } = hunt.window;
    if (!(dayLengthS > 0)) return false;
    const sinceStart = (((dayFraction - startFraction) % 1) + 1) % 1;
    const occurrenceStartS = timeS - sinceStart * dayLengthS;
    return this.#movedToS >= occurrenceStartS - 1e-6;
  }
}

export type VistaOutcome =
  | 'solved'
  | 'already-solved'
  | 'closed'
  | 'preview'
  | 'place'
  | 'time'
  | 'framing'
  | 'blocked';

export interface VistaAttempt {
  readonly outcome: VistaOutcome;
  readonly message: string;
  /** The book after the attempt: a new object when `outcome` is `solved`, else the same one. */
  readonly book: VistaBook;
}

const SUBJECT_WORDS = { star: 'the star', arch: 'the arch' } as const;

/** The gentle hint for a photo that does not (yet) solve the hunt. */
export function vistaHint(hunt: VistaHunt, check: VistaCheck): string {
  const { place, time } = check.facts;
  if (!place && !time) return 'Not the place, and not the hour.';
  if (!place) return 'Right time, wrong place.';
  if (!time) return 'Right place, wrong time.';
  if (check.missing === 'framing') {
    return `Right place, right time. Turn the camera to ${SUBJECT_WORDS[hunt.subject]}.`;
  }
  if (check.missing === 'blocked') return 'The land is in the way. Find a clear view close by.';
  return 'Everything lines up. Take the photo.';
}

/**
 * Judges one photo against one hunt. A solved hunt cannot be solved twice, a hunt more than a
 * week old is closed, and a photo taken in a window the clock was moved into is a preview.
 */
export function judgeVistaPhoto(input: {
  readonly hunt: VistaHunt;
  readonly book: VistaBook;
  readonly check: VistaCheck;
  readonly clockMoved: boolean;
  readonly nowMs: number;
}): VistaAttempt {
  const { hunt, book, check } = input;
  const today = vistaDayIndexOf(input.nowMs);
  if (Object.hasOwn(book.solved, hunt.date)) {
    return {
      outcome: 'already-solved',
      message: 'Already solved. The stamp is on your postcard.',
      book,
    };
  }
  if (!isVistaOpen(hunt, book, today)) {
    return {
      outcome: 'closed',
      message: 'This hunt has closed. Hunts stay open for a week.',
      book,
    };
  }
  if (!check.solved) {
    return { outcome: check.missing ?? 'framing', message: vistaHint(hunt, check), book };
  }
  if (input.clockMoved) {
    return {
      outcome: 'preview',
      message:
        'A good preview, but the clock was moved to get here. Let the hour come round by itself.',
      book,
    };
  }
  const record: SolvedVista = {
    date: hunt.date,
    template: hunt.template,
    solvedAtMs: input.nowMs,
    daysLate: Math.max(0, today - hunt.dayIndex),
  };
  return {
    outcome: 'solved',
    message: 'That is the one. Your postcard is stamped.',
    book: { ringKey: book.ringKey, solved: { ...book.solved, [hunt.date]: record } },
  };
}

export interface VistaListRow {
  readonly date: string;
  readonly dayIndex: number;
  readonly clue: string;
  readonly today: boolean;
  readonly solved: boolean;
}

/** The last week's hunts for the list, today first. */
export function vistaListRows(
  hunts: readonly VistaHunt[],
  book: VistaBook,
  todayIndex: number,
): VistaListRow[] {
  return hunts
    .filter((h) => todayIndex - h.dayIndex >= 0 && todayIndex - h.dayIndex < VISTA_OPEN_DAYS)
    .sort((a, b) => b.dayIndex - a.dayIndex)
    .map((h) => ({
      date: h.date,
      dayIndex: h.dayIndex,
      clue: h.clue,
      today: h.dayIndex === todayIndex,
      solved: Object.hasOwn(book.solved, h.date),
    }));
}

/** File name of a stamped postcard. */
export function vistaPostcardFilename(ringName: string, date: string): string {
  const safe = (ringName || 'ring')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `arcward-vista-${safe || 'ring'}-${date}.png`;
}
