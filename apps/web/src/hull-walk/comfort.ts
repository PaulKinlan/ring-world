// Comfort settings for the hull walk: how far you fall, and whether the camera rolls
// (task web-hull-walk, design 60 "Limits and risks").
import type { HullWalkComfortSettings, HullWalkViewState } from './types.ts';

/** Tether limits; numerically identical to `@arcward/sim` hull-walk tether configs (#4952). */
export interface HullFallLimits {
  readonly maxDriftDistanceM: number;
  readonly maxDriftDurationS: number;
  readonly returnDurationS: number;
}

export const HULL_FALL_LIMITS: {
  readonly standard: HullFallLimits;
  readonly reduced: HullFallLimits;
} = {
  standard: { maxDriftDistanceM: 120, maxDriftDurationS: 8, returnDurationS: 2.8 },
  reduced: { maxDriftDistanceM: 32, maxDriftDurationS: 2.5, returnDurationS: 1.2 },
};

/** Camera roll rate while tumbling away from the hull, radians per second. */
export const HULL_DRIFT_ROLL_RATE_RAD_S = 0.35;
const MAX_ROLL_RAD = Math.PI;

/** The fall limits the comfort settings ask for. */
export function hullFallLimits(comfort: HullWalkComfortSettings): HullFallLimits {
  return comfort.reducedMotion ? HULL_FALL_LIMITS.reduced : HULL_FALL_LIMITS.standard;
}

/**
 * Camera roll (radians) for the current hull-walk state. Walking holds the horizon to the hull;
 * drifting tumbles slowly; the tether return unwinds the roll to zero on arrival. Reduced
 * motion or a fixed horizon always returns 0.
 */
export function hullCameraRollRad(
  state: Pick<HullWalkViewState, 'phase' | 'driftElapsedS' | 'tetherProgress'> | null,
  comfort: HullWalkComfortSettings,
): number {
  if (!state || comfort.reducedMotion || comfort.fixedHorizon) return 0;
  const elapsed = Number.isFinite(state.driftElapsedS) ? Math.max(0, state.driftElapsedS) : 0;
  const tumble = Math.min(MAX_ROLL_RAD, elapsed * HULL_DRIFT_ROLL_RATE_RAD_S);
  if (state.phase === 'drifting') return tumble;
  if (state.phase === 'tether-returning') {
    const p = Number.isFinite(state.tetherProgress)
      ? Math.max(0, Math.min(1, state.tetherProgress))
      : 1;
    const unwind = tumble * (1 - p);
    return unwind === 0 ? 0 : unwind;
  }
  return 0;
}

export interface ComfortInputs {
  readonly prefersReducedMotion?: boolean;
  /** `data-aw-reduced-motion="true"` set by the a11y settings flag on `<html>`. */
  readonly documentReducedMotion?: boolean;
  readonly stored?: Partial<HullWalkComfortSettings>;
}

/**
 * Resolves comfort settings. Reduced motion follows an explicit stored choice, else the page's
 * a11y setting or the OS preference; when on, the floor grid and fixed horizon default on too.
 */
export function resolveHullWalkComfort(inputs: ComfortInputs): HullWalkComfortSettings {
  const stored = inputs.stored ?? {};
  const reducedMotion =
    typeof stored.reducedMotion === 'boolean'
      ? stored.reducedMotion
      : Boolean(inputs.documentReducedMotion || inputs.prefersReducedMotion);
  return {
    reducedMotion,
    showFloorGrid: typeof stored.showFloorGrid === 'boolean' ? stored.showFloorGrid : reducedMotion,
    fixedHorizon: typeof stored.fixedHorizon === 'boolean' ? stored.fixedHorizon : reducedMotion,
  };
}

interface ReducedMotionEnv {
  readonly documentElement?: { getAttribute(name: string): string | null } | null;
  readonly defaultView?: {
    matchMedia?: (query: string) => { readonly matches: boolean } | null;
  } | null;
}

/** Reads the page's reduced-motion attribute and the OS preference, tolerating missing APIs. */
export function readReducedMotionPreference(
  doc: ReducedMotionEnv | null | undefined,
): Required<Pick<ComfortInputs, 'documentReducedMotion' | 'prefersReducedMotion'>> {
  let documentReducedMotion = false;
  let prefersReducedMotion = false;
  try {
    documentReducedMotion = doc?.documentElement?.getAttribute('data-aw-reduced-motion') === 'true';
  } catch {
    documentReducedMotion = false;
  }
  try {
    const mm = doc?.defaultView?.matchMedia;
    if (typeof mm === 'function') {
      prefersReducedMotion = Boolean(
        mm.call(doc?.defaultView, '(prefers-reduced-motion: reduce)')?.matches,
      );
    }
  } catch {
    prefersReducedMotion = false;
  }
  return { documentReducedMotion, prefersReducedMotion };
}

export function sameComfort(a: HullWalkComfortSettings, b: HullWalkComfortSettings): boolean {
  return (
    a.reducedMotion === b.reducedMotion &&
    a.showFloorGrid === b.showFloorGrid &&
    a.fixedHorizon === b.fixedHorizon
  );
}
