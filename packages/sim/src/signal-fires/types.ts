// Types and limits for signal fires (docs/tasks/sim-signal-fires.md, design 52).
// A fire is a record. Whether it is alight is a function of time, so nothing ticks.
// All times here are real seconds since 1970 (the wall clock), not the game clock: a fire
// burns for twelve real hours whatever the ring's time scale is.
import type { RingKey, RingPos } from '@arcward/core';

/** Feature flag for signal fires (`?flags=signal-fires`). */
export const SIGNAL_FIRES_FLAG = 'signal-fires';
/** Snapshot format version for local saves. */
export const FIRE_SNAPSHOT_VERSION = 1;
/** Author label for fires lit in single-player. A label, not an identity: shared fires must use the server-issued one (#4859). */
export const FIRE_AUTHOR_LOCAL = 'local';

/** How long a new fire burns: 12 real hours (choice SF1). */
export const FIRE_BURN_S = 12 * 3600;
/** How much one feeding adds. */
export const FIRE_FEED_S = 12 * 3600;
/** A fire never has more than this left to burn: 24 real hours (choice SF1). */
export const FIRE_MAX_LEFT_S = 24 * 3600;
/** Fires alight per author at once. */
export const MAX_FIRES_ALIGHT_PER_AUTHOR = 3;
/** No fire within this distance of another that is alight, metres. */
export const FIRE_MIN_SPACING_M = 50;
/** Records one ring's log will hold (alight ones; burnt-out ones are dropped first). */
export const MAX_FIRES_PER_RING = 4096;
/** Longest author label accepted. */
export const FIRE_AUTHOR_MAX_LENGTH = 64;

/** One fire. No text of any kind, on purpose (design 52). */
export interface FireRecord {
  readonly id: string;
  /** Normalised ring position. */
  readonly pos: RingPos;
  readonly author: string;
  readonly litAtS: number;
  /** The fire is alight while `litAtS <= t < burnsOutAtS`. */
  readonly burnsOutAtS: number;
  readonly seq: number;
}

/** The ring measurements a fire log needs. A `RingSpec` fits. */
export interface FireRing {
  readonly circumferenceM: number;
  readonly widthM: number;
}

export interface FireSnapshot {
  readonly version: typeof FIRE_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  readonly nextSeq: number;
  readonly fires: readonly FireRecord[];
}

export type FireRejectReason =
  | 'invalid-pos'
  | 'invalid-time'
  | 'invalid-author'
  | 'out-of-bounds'
  /** The author already has three fires alight. */
  | 'limit'
  /** Another fire is alight within 50 m. */
  | 'too-close'
  | 'ring-full'
  | 'unknown-fire'
  | 'burnt-out';

export interface FireOutcome {
  readonly ok: boolean;
  readonly reason?: FireRejectReason;
  readonly fire: FireRecord | null;
}

export interface NearFire {
  readonly fire: FireRecord;
  readonly distanceM: number;
}
