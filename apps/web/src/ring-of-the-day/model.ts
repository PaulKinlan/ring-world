// Words, dates and the month grid for the ring of the day (design 51). Pure: no DOM.

import { dateOfDay, dayNumber } from '@arcward/address';

/**
 * The first day the calendar shows. Earlier days still have a ring (any date does, and
 * `/day/<date>` opens it), but nobody could have visited one, so the calendar starts here.
 */
export const FIRST_CALENDAR_DATE = '2026-12-11';

const KIND_LABELS: Readonly<Record<string, string>> = Object.freeze({
  small: 'Small ring',
  bishop: 'Bishop ring',
  tuned: 'Tuned ring',
  orbital: 'Orbital',
  cylinder: 'Closed cylinder',
});

/** What a pool entry is called on the page. An entry added later shows as plain "Ring". */
export function kindLabel(kind: string): string {
  return (
    (typeof kind === 'string' && Object.hasOwn(KIND_LABELS, kind) && KIND_LABELS[kind]) || 'Ring'
  );
}

/** `lokon-fintis` as a title: "Lokon Fintis". */
export function ringTitle(name: string): string {
  if (typeof name !== 'string') return '';
  return name
    .split('-')
    .filter((w) => w !== '')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** "6 h 42 min", "42 min", "under a minute": time left until the next ring. */
export function formatCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return 'under a minute';
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/**
 * The clock time, where the player is, at which the day turns (00:00 UTC): "16:00",
 * "5:30 am". `timeZone` and `locale` default to the browser's.
 */
export function localTurnTime(nowMs: number, locale?: string, timeZone?: string): string {
  const next = (Math.floor(nowMs / 86_400_000) + 1) * 86_400_000;
  try {
    return new Intl.DateTimeFormat(locale, {
      hour: 'numeric',
      minute: '2-digit',
      ...(timeZone ? { timeZone } : {}),
    }).format(new Date(next));
  } catch {
    return '00:00 UTC';
  }
}

/** "11 December 2026": a `yyyy-mm-dd` date in words. The date is a UTC day, so no zone shifts it. */
export function formatDayLong(date: string, locale?: string): string {
  const n = dayNumber(date);
  if (n === undefined) return '';
  try {
    return new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(n * 86_400_000));
  } catch {
    return date;
  }
}

export interface YearMonth {
  readonly year: number;
  /** 1 to 12. */
  readonly month: number;
}

export function monthOf(date: string): YearMonth {
  return { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) };
}

export function shiftMonth(ym: YearMonth, delta: number): YearMonth {
  const index = ym.year * 12 + (ym.month - 1) + delta;
  return { year: Math.floor(index / 12), month: (((index % 12) + 12) % 12) + 1 };
}

export function compareMonth(a: YearMonth, b: YearMonth): number {
  return a.year * 12 + a.month - (b.year * 12 + b.month);
}

/** "December 2026". */
export function formatMonth(ym: YearMonth, locale?: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(ym.year, ym.month - 1, 1)));
  } catch {
    return `${ym.year}-${String(ym.month).padStart(2, '0')}`;
  }
}

export type DayState =
  /** A day with a ring to open. */
  | 'past'
  | 'today'
  /** Not here yet: shown as an empty square, its ring is not named. */
  | 'future'
  /** Before the calendar's first day. */
  | 'before';

export interface DayCell {
  readonly date: string;
  readonly dayOfMonth: number;
  readonly state: DayState;
}

export interface MonthGrid {
  /** Empty squares before the 1st, for a week that starts on Monday. */
  readonly leading: number;
  readonly cells: readonly DayCell[];
}

/** The days of a month, each marked against today and the calendar's first day. */
export function monthGrid(ym: YearMonth, today: string, first = FIRST_CALENDAR_DATE): MonthGrid {
  const p2 = (n: number) => String(n).padStart(2, '0');
  const firstOfMonth = dayNumber(`${String(ym.year).padStart(4, '0')}-${p2(ym.month)}-01`);
  const todayN = dayNumber(today);
  const firstN = dayNumber(first);
  if (firstOfMonth === undefined || todayN === undefined || firstN === undefined) {
    return { leading: 0, cells: [] };
  }
  const next = shiftMonth(ym, 1);
  const firstOfNext = dayNumber(`${String(next.year).padStart(4, '0')}-${p2(next.month)}-01`);
  const length = (firstOfNext ?? firstOfMonth + 31) - firstOfMonth;
  // 1970-01-01 was a Thursday: day 0 is column 3 of a Monday-first week.
  const leading = (((firstOfMonth + 3) % 7) + 7) % 7;
  const cells: DayCell[] = [];
  for (let i = 0; i < length; i++) {
    const n = firstOfMonth + i;
    const state: DayState =
      n > todayN ? 'future' : n === todayN ? 'today' : n < firstN ? 'before' : 'past';
    cells.push({ date: dateOfDay(n), dayOfMonth: i + 1, state });
  }
  return { leading, cells };
}

/** "12 finds", "1 find", or the words for a ring with nothing in the atlas. */
export function progressText(entries: number | undefined): string {
  if (entries === undefined || !Number.isFinite(entries) || entries <= 0) return 'Not explored yet';
  const n = Math.floor(entries);
  return n === 1 ? '1 find in your atlas' : `${n} finds in your atlas`;
}
