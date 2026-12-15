// Pure day-clock length, phase, and inverse time helpers for @arcward/light (plan section 9).
// Isolated from WASM evaluators and spatial fault tables so tree-shaking drops GPU/WASM/fault
// modules from callers that only convert between address day fraction `?t=` and ring timeS (#5374).

import {
  type ArtificialLight,
  type CylinderLightSource,
  floorMod,
  type OrbitalLight,
  type RingSpec,
  type ShadowPlates,
} from '@arcward/core';
import { fract } from '@arcward/detmath';
import { TWO_PI } from './constants.ts';
import {
  isPlainRecord,
  safeDayFrac,
  safeFinite,
  safeFract,
  safeNonNeg,
  safePositive,
  safeRatio,
} from './guard.ts';

export const CYLINDER_LIGHT_SOURCES_FLAG = 'cylinder-light-sources';

/** Only closed cylinders with listed sources can replace the scheme clock and light. */
export function hasCylinderLightSources(ring: Pick<RingSpec, 'ends' | 'lightSources'>): boolean {
  return ring.ends === 'caps' && (ring.lightSources?.length ?? 0) > 0;
}

/** A window or lamp peaks at noon (0.5); its phase is already in turns. */
export function cylinderSourceDayFraction(src: CylinderLightSource, timeS: number): number {
  return fract(src.phase + timeS / src.dayLengthS);
}

/** Match the packed frame light: first window, else first lamp, else scheme clock. */
function clockSource(ring: RingSpec, cylinderSources: boolean): CylinderLightSource | undefined {
  const sources = ring.lightSources;
  if (!cylinderSources || sources === undefined || !hasCylinderLightSources(ring)) return undefined;
  let lamp: CylinderLightSource | undefined;
  for (const s of sources) {
    if (s.kind === 'sun-through-windows') return s;
    lamp ??= s;
  }
  return lamp;
}

/** Local day fraction matching frameLightAtInto with the same flag. */
export function frameDayFractionAt(
  ring: RingSpec,
  absSM: number,
  timeS: number,
  cylinderSources: boolean,
): number {
  const clock = clockSource(ring, cylinderSources);
  return clock !== undefined
    ? cylinderSourceDayFraction(clock, timeS)
    : dayFractionAt(ring, absSM, timeS);
}

/** Inverse of frameDayFractionAt within the selected clock's first day. */
export function frameTimeForDayFraction(
  ring: RingSpec,
  absSM: number,
  fraction: number,
  cylinderSources: boolean,
): number {
  const clock = clockSource(ring, cylinderSources);
  return clock !== undefined
    ? floorMod(fraction - clock.phase, 1) * clock.dayLengthS
    : timeForDayFraction(ring, absSM, fraction);
}

/** Wraps `absS` along `[0, circumferenceM)` and normalizes to `[0, 1)`. */
export function normS(absS: number, circumferenceM: number): number {
  if (!Number.isFinite(absS) || !Number.isFinite(circumferenceM) || !(circumferenceM > 0)) {
    return 0;
  }
  const f = floorMod(absS, circumferenceM) / circumferenceM;
  return f >= 1 || f < 0 ? 0 : f;
}

/** Validates and returns `spec.light` when present on a plain RingSpec record. */
export function getLightScheme(spec: RingSpec): RingSpec['light'] | null {
  if (!isPlainRecord(spec) || !isPlainRecord(spec.light)) return null;
  return spec.light;
}

/** Length of one local day-night cycle in seconds for Scheme A shadow squares. */
export function squaresDayLengthS(plates: ShadowPlates): number {
  if (
    !Number.isFinite(plates.periodS) ||
    plates.periodS <= 0 ||
    !Number.isFinite(plates.count) ||
    plates.count <= 0
  ) {
    return 0;
  }
  return safeRatio(plates.periodS, plates.count, 0);
}

/** Local day fraction in [0, 1) for Scheme A shadow squares: 0 = midnight, 0.5 = noon. */
export function squaresDayFractionAt(plates: ShadowPlates, sNorm: number, timeS: number): number {
  const dayS = squaresDayLengthS(plates);
  const safeS = safeFinite(sNorm, 0);
  const safePhase = safeFinite(plates.phase, 0);
  if (dayS <= 0) {
    return safeFract(safePhase / TWO_PI);
  }
  const slotPhase0 = safeFract((plates.count * safePhase) / TWO_PI + safeFinite(timeS, 0) / dayS);
  return safeFract(slotPhase0 - plates.count * safeS);
}

/** Time in [0, dayLengthS) that puts the local clock at `fraction` for Scheme A shadow squares. */
export function squaresTimeForDayFraction(
  plates: ShadowPlates,
  sNorm: number,
  fraction: number,
): number {
  const dayS = squaresDayLengthS(plates);
  if (dayS <= 0) return 0;
  const count = safePositive(plates.count, 1);
  const cycleFrac = safeFract(
    safeFinite(fraction, 0) +
      count * safeFinite(sNorm, 0) -
      (count * safeFinite(plates.phase, 0)) / TWO_PI,
  );
  return cycleFrac * dayS;
}

/** One full rotation is one day for Scheme B orbital lighting. */
export function orbitalDayLengthS(orbit: OrbitalLight): number {
  return safeNonNeg(orbit.dayLengthS);
}

/** Local day fraction in [0, 1) for Scheme B orbital lighting: 0 = midnight, 0.5 = noon. */
export function orbitalDayFractionAt(orbit: OrbitalLight, sNorm: number, timeS: number): number {
  const spinFrac = safeDayFrac(timeS, orbit.dayLengthS, orbit.phase);
  return safeFract(safeFinite(sNorm, 0) + spinFrac + 0.5);
}

/** Time in [0, dayLengthS) that puts the local clock at `fraction` for Scheme B orbital lighting. */
export function orbitalTimeForDayFraction(
  orbit: OrbitalLight,
  sNorm: number,
  fraction: number,
): number {
  const dayS = orbitalDayLengthS(orbit);
  if (dayS <= 0) return 0;
  const cycleFrac = safeFract(
    safeFinite(fraction, 0) - safeFinite(sNorm, 0) - safeFinite(orbit.phase, 0) / TWO_PI - 0.5,
  );
  return cycleFrac * dayS;
}

/** Day length in seconds for Scheme C artificial lighting. */
export function artificialDayLengthS(art: ArtificialLight): number {
  return safeNonNeg(art.dayLengthS);
}

/** Local day fraction in [0, 1) for Scheme C artificial lighting: 0 = midnight, 0.5 = noon. */
export function artificialDayFractionAt(
  art: ArtificialLight,
  sNorm: number,
  timeS: number,
): number {
  const dayPhase = safeDayFrac(timeS, art.dayLengthS, art.phase);
  return art.kind === 'track-sun' ? safeFract(dayPhase - safeFinite(sNorm, 0)) : dayPhase;
}

/** Time in [0, dayLengthS) that puts the local clock at `sNorm` to `fraction` for Scheme C. */
export function artificialTimeForDayFraction(
  art: ArtificialLight,
  sNorm: number,
  fraction: number,
): number {
  const dayS = artificialDayLengthS(art);
  if (dayS <= 0) return 0;
  const offset = art.kind === 'track-sun' ? safeFinite(sNorm, 0) : 0;
  return safeFract(safeFinite(fraction, 0) + offset - safeFinite(art.phase, 0) / TWO_PI) * dayS;
}

/** Length of one local day in seconds for any light scheme. */
export function dayLengthS(spec: RingSpec): number {
  const light = getLightScheme(spec);
  if (!light) return 0;
  switch (light.kind) {
    case 'squares':
      return isPlainRecord(light.plates) ? squaresDayLengthS(light.plates) : 0;
    case 'orbital':
      return isPlainRecord(light.orbit) ? orbitalDayLengthS(light.orbit) : 0;
    case 'artificial':
      return isPlainRecord(light.artificial) ? artificialDayLengthS(light.artificial) : 0;
    default:
      return 0;
  }
}

/** Local day fraction in [0, 1) at (absS, timeS): 0 = midnight, 0.5 = noon. */
export function dayFractionAt(spec: RingSpec, absS: number, timeS: number): number {
  const light = getLightScheme(spec);
  if (!light) return 0;
  const sNorm = normS(absS, spec.circumferenceM);
  switch (light.kind) {
    case 'squares':
      return isPlainRecord(light.plates) ? squaresDayFractionAt(light.plates, sNorm, timeS) : 0;
    case 'orbital':
      return isPlainRecord(light.orbit) ? orbitalDayFractionAt(light.orbit, sNorm, timeS) : 0;
    case 'artificial':
      return isPlainRecord(light.artificial)
        ? artificialDayFractionAt(light.artificial, sNorm, timeS)
        : 0;
    default:
      return 0;
  }
}

/** Time in [0, dayLengthS) that puts the local clock at `absS` to `fraction` (for `?t=`). */
export function timeForDayFraction(spec: RingSpec, absS: number, fraction: number): number {
  const light = getLightScheme(spec);
  if (!light) return 0;
  const sNorm = normS(absS, spec.circumferenceM);
  switch (light.kind) {
    case 'squares':
      return isPlainRecord(light.plates)
        ? squaresTimeForDayFraction(light.plates, sNorm, fraction)
        : 0;
    case 'orbital':
      return isPlainRecord(light.orbit)
        ? orbitalTimeForDayFraction(light.orbit, sNorm, fraction)
        : 0;
    case 'artificial':
      return isPlainRecord(light.artificial)
        ? artificialTimeForDayFraction(light.artificial, sNorm, fraction)
        : 0;
    default:
      return 0;
  }
}
