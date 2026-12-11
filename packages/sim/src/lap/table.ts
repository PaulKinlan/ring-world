// How long a lap takes, by each means of travel (#4928 step 1). Speeds come from the modules
// that own them, so the table follows any retuning.
import {
  DEFAULT_CRAFT_TUNING,
  SHIP_MIN_SPEED_CAP_MPS,
  SHIP_SPIN_SPEED_CAP_FACTOR,
} from '../craft/tuning.ts';
import { RUN_SPEED_MPS, WALK_SPEED_MPS } from '../player/capsule.ts';
import { DEFAULT_GLIDER_CRUISE_MPS } from '../soaring/computer.ts';
import type { LapMode } from './types.ts';

/** A lap is "one sitting" up to this long, seconds (2 hours). */
export const LAP_ONE_SITTING_S = 2 * 3600;
/** A lap is "a few sittings" up to this long, seconds (8 hours). */
export const LAP_FEW_SITTINGS_S = 8 * 3600;

export interface LapTimeEstimate {
  readonly circumferenceM: number;
  /** Seconds for one lap at each reference speed, with no stops and no detours. */
  readonly walkS: number;
  readonly runS: number;
  readonly gliderS: number;
  readonly flycycleS: number;
  readonly shipCruiseS: number;
  readonly shipMaxS: number;
  /**
   * The slowest honest means by which a lap fits in a few sittings, or `null` when even the
   * ship at its speed cap takes longer: the feature should not offer a lap on that ring.
   */
  readonly offer: Exclude<LapMode, 'other'> | null;
}

/**
 * Lap times for a ring of the given circumference. `spinMps` is the ring's rim speed; the
 * ship's speed cap is `max(2000, 1.05 x spin)` (craft/tuning.ts), so a fast ring has a fast ship.
 */
export function estimateLapTimes(circumferenceM: number, spinMps = 0): LapTimeEstimate {
  if (!Number.isFinite(circumferenceM) || !(circumferenceM > 0)) {
    throw new RangeError(`estimateLapTimes: circumference must be positive, got ${circumferenceM}`);
  }
  const C = circumferenceM;
  const walkS = C / WALK_SPEED_MPS;
  const runS = C / RUN_SPEED_MPS;
  const gliderS = C / DEFAULT_GLIDER_CRUISE_MPS;
  const flycycleS = C / DEFAULT_CRAFT_TUNING.flycycle.cruiseSpeedMps;
  const shipCruiseS = C / DEFAULT_CRAFT_TUNING.ship.cruiseSpeedMps;
  const spin = Number.isFinite(spinMps) && spinMps > 0 ? spinMps : 0;
  const shipMaxS = C / Math.max(SHIP_MIN_SPEED_CAP_MPS, SHIP_SPIN_SPEED_CAP_FACTOR * spin);
  let offer: LapTimeEstimate['offer'] = null;
  if (runS <= LAP_FEW_SITTINGS_S) offer = 'foot';
  else if (gliderS <= LAP_FEW_SITTINGS_S) offer = 'glider';
  else if (shipMaxS <= LAP_FEW_SITTINGS_S) offer = 'craft';
  return { circumferenceM: C, walkS, runS, gliderS, flycycleS, shipCruiseS, shipMaxS, offer };
}
