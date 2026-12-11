// The ring for a date (task address-ring-of-the-day, design 51, idea G1).
//
// Everything here is a pure function of the date: no clock, no storage, no server. Anyone
// can work out any day's ring, so links to past days need nothing hosted to keep working
// (decision 0008).

import type { WorldAddress } from '@arcward/core';
import { deriveSeed, Pcg32, seedFromName } from '@arcward/rng';
import { numberToWord, SYLLABLE_COUNT } from '../syllables.ts';
import { DAILY_DECK_SIZE, DAILY_NAME_CYCLE_DAYS, DAILY_POOL, type DailyPoolEntry } from './pool.ts';

const MS_PER_DAY = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The root of every draw. Changing this string, the pool, or the draw below changes every
 * day's ring, past ones included: the pinned test in `daily.test.ts` is there to say so.
 */
const ROOT = seedFromName('arcward:ring-of-the-day:1');

/** Odd and not a multiple of 3 or 5, so `day * STRIDE` visits every residue of the cycle. */
const NAME_STRIDE = 86_243;
const NAME_OFFSET = 51_977;

/** The day's ring: its name, which pool entry it was dealt from, and its normal address. */
export interface DailyRing {
  /** The UTC date, `yyyy-mm-dd`. */
  date: string;
  /** Whole days since 1970-01-01 UTC. */
  day: number;
  /** Normalised ring name, two words. */
  ring: string;
  /** `kind` of the pool entry (`pool.ts`). */
  kind: string;
  /**
   * The ring's ordinary address (`/r/<ring>?class=...`), ready for `formatAddress`. A fresh
   * object on every call. The ring key comes from it the usual way:
   * `ringKey(ringSpecFromName(address.ring, address.overrides).spec)` in `@arcward/ringspec`.
   */
  address: WorldAddress;
}

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function isLeap(y: number): boolean {
  return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Whole days from 1970-01-01 UTC to a `yyyy-mm-dd` date (years 0001 to 9999), or
 * `undefined` when the string is not a real calendar date in exactly that form.
 */
export function dayNumber(dateUTC: string): number | undefined {
  const m = typeof dateUTC === 'string' ? DATE.exec(dateUTC) : null;
  if (!m) return undefined;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return undefined;
  const monthDays = mo === 2 && isLeap(y) ? 29 : (MONTH_DAYS[mo - 1] as number);
  if (d > monthDays) return undefined;
  // Days from civil date (proleptic Gregorian), counting years from March.
  const yy = mo <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

/** The `yyyy-mm-dd` date of a day number (the inverse of `dayNumber`). Years 0001 to 9999. */
export function dateOfDay(day: number): string {
  if (!Number.isSafeInteger(day)) {
    throw new RangeError(`dateOfDay: day must be a whole number, got ${day}`);
  }
  const z = day + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const mo = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (mo <= 2 ? 1 : 0);
  if (y < 1 || y > 9999) {
    throw new RangeError(`dateOfDay: day ${day} is outside years 0001 to 9999`);
  }
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${String(y).padStart(4, '0')}-${p2(mo)}-${p2(d)}`;
}

function instantMs(now: Date | number, who: string): number {
  const ms = now instanceof Date ? now.getTime() : now;
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    throw new RangeError(`${who}: not a valid time`);
  }
  return ms;
}

/**
 * The UTC date (`yyyy-mm-dd`) of an instant: the day turns at 00:00 UTC for everyone, so
 * "today's ring" is one ring worldwide. Defaults to now.
 */
export function dayOf(now: Date | number = Date.now()): string {
  return dateOfDay(Math.floor(instantMs(now, 'dayOf') / MS_PER_DAY));
}

/** Milliseconds from an instant to the next 00:00 UTC, in (0, 86,400,000]. For the countdown. */
export function msUntilNextDay(now: Date | number = Date.now()): number {
  const ms = instantMs(now, 'msUntilNextDay');
  return MS_PER_DAY - (ms - Math.floor(ms / MS_PER_DAY) * MS_PER_DAY);
}

/** The pool entry for a day: each deck of days is the pool's entries, shuffled by the deck's seed. */
function dealt(day: number): DailyPoolEntry {
  const deckIndex = Math.floor(day / DAILY_DECK_SIZE);
  const deck: DailyPoolEntry[] = [];
  for (const e of DAILY_POOL) for (let k = 0; k < e.perDeck; k++) deck.push(e);
  const rng = new Pcg32(deriveSeed(ROOT, 'deck', deckIndex));
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng.nextFloat() * (i + 1));
    const t = deck[i] as DailyPoolEntry;
    deck[i] = deck[j] as DailyPoolEntry;
    deck[j] = t;
  }
  return deck[mod(day, DAILY_DECK_SIZE)] as DailyPoolEntry;
}

/**
 * Two pronounceable words from the same syllable table as sector words and "New world"
 * names, so the names are Arcward's own (issue #4855). The first word steps through all
 * two-syllable words without repeating; the second is drawn from the day's seed.
 */
function nameFor(day: number): string {
  // Two-syllable words follow the one-syllable ones in the word numbering.
  const firstIndex =
    (mod(day, DAILY_NAME_CYCLE_DAYS) * NAME_STRIDE + NAME_OFFSET) % DAILY_NAME_CYCLE_DAYS;
  const rng = new Pcg32(deriveSeed(ROOT, 'name', day));
  const secondIndex = Math.floor(rng.nextFloat() * DAILY_NAME_CYCLE_DAYS);
  return `${numberToWord(SYLLABLE_COUNT + firstIndex)}-${numberToWord(SYLLABLE_COUNT + secondIndex)}`;
}

/**
 * The ring of the day for a UTC date (`yyyy-mm-dd`): the same answer everywhere, for any
 * date from 0001-01-01 to 9999-12-31. Throws a RangeError for anything that is not a real
 * date in that form; check with `dayNumber` first when the date comes from a link.
 */
export function ringOfTheDay(dateUTC: string): DailyRing {
  const day = dayNumber(dateUTC);
  if (day === undefined) {
    throw new RangeError('ringOfTheDay: date must be a real calendar date written yyyy-mm-dd');
  }
  const entry = dealt(day);
  const ring = nameFor(day);
  return {
    date: dateUTC,
    day,
    ring,
    kind: entry.kind,
    address: { ring, overrides: { ...entry.overrides }, flags: [] },
  };
}
