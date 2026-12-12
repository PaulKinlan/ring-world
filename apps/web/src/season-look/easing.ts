// Smooth temporal easing for live SeasonLook transitions (`#5211`, Design 62).
import { createSeasonLook, type SeasonLook, sanitizeSeasonLook } from '@arcward/core';
import { blendSeasonLook } from './channel-mirror.ts';

/** Default easing time constant (seconds) so gradual movement/time shifts fade smoothly. */
export const SEASON_LOOK_EASE_S = 3;

const EPS_UNIT = 1e-4;
const EPS_SNOW_LINE_M = 0.25;

/** True when two season looks are visually indistinguishable (suppresses redundant posts). */
export function seasonLookCloseEnough(a: Readonly<SeasonLook>, b: Readonly<SeasonLook>): boolean {
  return (
    Math.abs(a.leaf - b.leaf) <= EPS_UNIT &&
    Math.abs(a.turn - b.turn) <= EPS_UNIT &&
    Math.abs(a.snow - b.snow) <= EPS_UNIT &&
    Math.abs(a.dry - b.dry) <= EPS_UNIT &&
    Math.abs(a.bloom - b.bloom) <= EPS_UNIT &&
    Math.abs(a.phaseSin - b.phaseSin) <= EPS_UNIT &&
    Math.abs(a.phaseCos - b.phaseCos) <= EPS_UNIT &&
    Math.abs(a.snowLineShiftM - b.snowLineShiftM) <= EPS_SNOW_LINE_M
  );
}

export interface SeasonLookEaser {
  readonly current: Readonly<SeasonLook>;
  readonly settled: boolean;
  setTarget(next: Readonly<SeasonLook>, snap?: boolean): void;
  step(dtS: number): boolean;
  reset(): void;
}

/** Creates an allocation-free exponential easer between sampled `SeasonLook` targets. */
export function createSeasonLookEaser(easeSeconds = SEASON_LOOK_EASE_S): SeasonLookEaser {
  const safeEase =
    Number.isFinite(easeSeconds) && easeSeconds > 0 ? easeSeconds : SEASON_LOOK_EASE_S;
  const current = createSeasonLook();
  const target = createSeasonLook();
  const nextBuf = createSeasonLook();
  let initialized = false;
  let settled = true;

  return {
    get current() {
      return current;
    },
    get settled() {
      return settled;
    },
    setTarget(next: Readonly<SeasonLook>, snap = false): void {
      sanitizeSeasonLook(next, target);
      if (!initialized || snap) {
        sanitizeSeasonLook(target, current);
        initialized = true;
        settled = true;
        return;
      }
      settled = seasonLookCloseEnough(current, target);
    },
    step(dtS: number): boolean {
      if (!initialized || settled) return false;
      const safeDt = Number.isFinite(dtS) && dtS > 0 ? dtS : 0;
      if (safeDt <= 0) return false;
      // Exponential smoothing reaching ~95% in `easeSeconds`.
      const alpha = 1 - Math.exp((-3 * safeDt) / safeEase);
      blendSeasonLook(current, target, alpha, nextBuf);
      if (seasonLookCloseEnough(nextBuf, target)) {
        sanitizeSeasonLook(target, current);
        settled = true;
        return true;
      }
      const changed = !seasonLookCloseEnough(current, nextBuf);
      sanitizeSeasonLook(nextBuf, current);
      return changed;
    },
    reset(): void {
      initialized = false;
      settled = true;
      sanitizeSeasonLook(null, current);
      sanitizeSeasonLook(null, target);
    },
  };
}
