// Pure Option B banded O'Neill cylinder strip-phase & window-band math helpers (#2219, #4765).
// Leaf module kept separate from `oneill-banded-v1.ts` so callers checking strip bands never
// pull the full 25 kB generator implementation into worker or UI bundles.
import { floorMod, type RingSpec } from '@arcward/core';
import { smoothstep } from '@arcward/detmath';

/** Classic Island Three total strip count per `ring-spec.ts:126`: 6 alternating 60 deg strips (3 land + 3 window). */
export const DEFAULT_BANDED_STRIPS = 6;
/** Classic Island Three alternating land/window pair count (`DEFAULT_BANDED_STRIPS / 2 = 3`). */
export const DEFAULT_BANDED_PAIRS = 3;
/** Phase half-width of structural retaining-wall/mullion transition around p = 0.0 and p = 0.5. */
export const BAND_MULLION_HALF_PHASE = 0.025;

/** Shared Option B strip-phase & window-mask sample at circumferential coordinate `sAbsM`. */
export interface WindowBandSample {
  readonly active: boolean;
  /** Total alternating strips (`bandPairs * 2`, e.g. `6` for classic Island Three). */
  readonly bands: number;
  /** Alternating land/window pair count (`bands / 2`, e.g. `3` for classic Island Three). */
  readonly bandPairs: number;
  /** Periodic strip phase in `[0, 1)`: `< 0.5` land, `>= 0.5` window. */
  readonly phase: number;
  /** True when `active && phase >= 0.5`. */
  readonly isWindow: boolean;
  /** Zero-based strip pair index in `[0, bandPairs - 1]`. */
  readonly stripIndex: number;
  /** Phase distance to the nearest land/window boundary (`0.0`, `0.5`, `1.0`) in `[0, 0.25]`. */
  readonly edgeDistancePhase: number;
  /** Smooth `[0, 1]` mask: `0` interior land, `1` interior window glazing. */
  readonly windowMask: number;
}

/**
 * Resolves the active alternating land/window pair count for a `RingSpec`:
 * - Returns `0` for open rings (`ends !== 'caps'`).
 * - `bands <= 1` (or omitted): Option A continuous land (`0`), except when `generator === 'oneill-banded-v1'`
 *   where it defaults to `DEFAULT_BANDED_PAIRS` (`3`, i.e. 6 strips of 60 deg).
 * - Even `bands >= 2` (canonical `ring-spec.ts:126` contract, e.g. `bands: 6`): returns `bands / 2` pairs (`3`).
 * - Odd `bands >= 3` (defensive compatibility with pair counts): returns `bands` pairs (clamped to `<= 12`).
 */
export function resolveCylinderBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const raw = spec.bands;
  const isBandedGen = spec.generator === 'oneill-banded-v1';
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    if (n <= 1) return isBandedGen ? DEFAULT_BANDED_PAIRS : 0;
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(12, Math.max(1, pairs));
  }
  return isBandedGen ? DEFAULT_BANDED_PAIRS : 0;
}

/**
 * Exact Option B strip phase `p = floorMod((floorMod(s, C) / C) * bandPairs, 1)` in `[0, 1)`.
 * Shared bit-for-bit with the Option B renderer (`p < 0.5` land, `p >= 0.5` window).
 */
export function stripPhaseAt(circumferenceM: number, sAbsM: number, bandPairs: number): number {
  if (
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(bandPairs) ||
    bandPairs <= 0
  ) {
    return 0;
  }
  const safeS = Number.isFinite(sAbsM) ? sAbsM : 0;
  const f = floorMod(safeS, circumferenceM) / circumferenceM;
  return floorMod(f * bandPairs, 1);
}

/** True when circumferential coordinate `sAbsM` lies inside a transparent window strip (`p >= 0.5`). */
export function isWindowStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  sAbsM: number,
): boolean {
  if (!spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return false;
  const pairs = resolveCylinderBandPairs(spec);
  if (pairs <= 0) return false;
  return stripPhaseAt(spec.circumferenceM, sAbsM, pairs) >= 0.5;
}

/** Evaluates full Option B strip-phase, strip index, boundary distance, and smooth window mask. */
export function sampleWindowBand(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  sAbsM: number,
): WindowBandSample {
  if (!spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return {
      active: false,
      bands: 0,
      bandPairs: 0,
      phase: 0,
      isWindow: false,
      stripIndex: 0,
      edgeDistancePhase: 0.25,
      windowMask: 0,
    };
  }
  const bandPairs = resolveCylinderBandPairs(spec);
  if (bandPairs <= 0) {
    return {
      active: false,
      bands: 0,
      bandPairs: 0,
      phase: 0,
      isWindow: false,
      stripIndex: 0,
      edgeDistancePhase: 0.25,
      windowMask: 0,
    };
  }
  const safeS = Number.isFinite(sAbsM) ? sAbsM : 0;
  const f = floorMod(safeS, spec.circumferenceM) / spec.circumferenceM;
  const scaled = f * bandPairs;
  const stripIndex = Math.min(bandPairs - 1, Math.max(0, Math.floor(scaled)));
  const phase = floorMod(scaled, 1);
  const isWindow = phase >= 0.5;
  const distToZero = Math.min(phase, 1 - phase);
  const distToHalf = Math.abs(phase - 0.5);
  const edgeDistancePhase = Math.min(distToZero, distToHalf);
  const signedWin = isWindow ? edgeDistancePhase : -edgeDistancePhase;
  const windowMask = smoothstep(-BAND_MULLION_HALF_PHASE, BAND_MULLION_HALF_PHASE, signedWin);
  return {
    active: true,
    bands: bandPairs * 2,
    bandPairs,
    phase,
    isWindow,
    stripIndex,
    edgeDistancePhase,
    windowMask,
  };
}
