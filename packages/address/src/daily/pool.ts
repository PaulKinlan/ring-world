// The pool the ring of the day is dealt from (design 51, choice RD2), as data.
//
// RD2's default: small and medium rings mostly, a cylinder about one day in ten, never a
// great ring on arrival. A "deck" of DAILY_DECK_SIZE days holds each entry exactly
// `perDeck` times, so the shares below are exact over every deck, not just on average.
// Every entry names its ring class: a bare name would draw its class from the seed and
// could come up as a great ring.

import type { RingOverrides } from '@arcward/core';

export interface DailyPoolEntry {
  /** Stable id of the entry. Not a display name. */
  readonly kind: string;
  /** How many days in every deck are dealt from this entry. */
  readonly perDeck: number;
  /** What the day's address carries besides the ring name. Only URL-expressible fields. */
  readonly overrides: Readonly<RingOverrides>;
}

/** Days in one deck. The shares are `perDeck / DAILY_DECK_SIZE`. */
export const DAILY_DECK_SIZE = 10;

export const DAILY_POOL: readonly DailyPoolEntry[] = Object.freeze(
  [
    // Smaller rings, whose arch closes overhead: six days in ten.
    { kind: 'small', perDeck: 4, overrides: { ringClass: 'small' } },
    { kind: 'bishop', perDeck: 2, overrides: { ringClass: 'bishop' } },
    // Medium rings: three days in ten.
    { kind: 'tuned', perDeck: 2, overrides: { ringClass: 'tuned' } },
    { kind: 'orbital', perDeck: 1, overrides: { ringClass: 'orbital' } },
    // A closed cylinder: one day in ten.
    { kind: 'cylinder', perDeck: 1, overrides: { ringClass: 'bishop', ends: 'caps' } },
  ].map((e) => Object.freeze({ ...e, overrides: Object.freeze(e.overrides) }) as DailyPoolEntry),
);

/**
 * The first word of the day's name walks through every two-syllable word once before it
 * repeats, so no ring name can come round again for this many days (about 385 years).
 * 375 syllables, squared.
 */
export const DAILY_NAME_CYCLE_DAYS = 140_625;
