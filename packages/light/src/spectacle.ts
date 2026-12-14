// Analytical O(1) "next spectacle" almanac solver across all three light schemes (#176).
// Pure deterministic math using @arcward/detmath so every peer computes identical jump times.

import type { RingSpec } from '@arcward/core';
import { clamp, datan2, dcos, dsin, dsqrt, fract } from '@arcward/detmath';
import { AXIS_CYCLE_HI, AXIS_CYCLE_LO, TRACK_BEAM_HI, TRACK_BEAM_LO } from './artificial/index.ts';
import { HALF_PI, MIN_ALPHA_RAD, TWO_PI } from './constants.ts';
import { dayFractionAt, dayLengthS, duskDurationS } from './light.ts';
import { isPlainRecord } from './sanitize.ts';

/** Dramatic lighting transitions supported across every Arcward light scheme. */
export type SpectacleKind = 'dawn' | 'dusk' | 'eclipse';

/** Canonical display order of jumpable spectacles. */
export const SPECTACLE_KINDS: readonly SpectacleKind[] = ['dawn', 'dusk', 'eclipse'];

/** Default lead time (in game seconds) before optical contact so players watch the transition arrive. */
export const DEFAULT_SPECTACLE_LEAD_S = 20;

/** Scheme-resolved local-day bookmark for one dramatic lighting moment. */
export interface SpectacleDescriptor {
  readonly kind: SpectacleKind;
  readonly label: string;
  /** Target local day fraction in [0, 1), placed `leadS` game seconds before contact. */
  readonly dayFraction: number;
  /** Applied lead time before optical contact (game seconds, >= 0). */
  readonly leadS: number;
  /** Duration of the corresponding dawn/dusk transition (game seconds). */
  readonly durationS: number;
}

/** Next strictly upcoming spectacle occurrence at a specific ring coordinate and simulation clock. */
export interface SpectacleEvent extends SpectacleDescriptor {
  /** Absolute simulation time (`> timeS` when `dayLengthS > 0`) for the target arrival moment. */
  readonly timeS: number;
  /** Positive game seconds until `timeS`. */
  readonly waitS: number;
}

function dacos(x: number): number {
  const c = clamp(x, -1, 1);
  return datan2(dsqrt(Math.max(0, 1 - c * c)), c);
}

function sanitizeLeadS(leadS: number): number {
  return Number.isFinite(leadS) && leadS > 0 ? leadS : 0;
}

function unitFract(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const f = fract(x);
  return f >= 1 || f < 0 ? 0 : f;
}

/** Concise, physically accurate UI label for a spectacle under the given light scheme. */
export function spectacleLabel(kind: SpectacleKind, lightKind: RingSpec['light']['kind']): string {
  if (kind === 'dawn') return 'Dawn';
  if (kind === 'dusk') return 'Dusk';
  switch (lightKind) {
    case 'squares':
      return 'Eclipse';
    case 'orbital':
      return 'Archlight';
    case 'artificial':
      return 'Nightfall';
    default:
      return 'Nightfall';
  }
}

function isSpectacleKind(kind: unknown): kind is SpectacleKind {
  return kind === 'dawn' || kind === 'dusk' || kind === 'eclipse';
}

interface SpectacleInvariantCache {
  lightRef: RingSpec['light'];
  subRef: unknown;
  starRef: RingSpec['star'];
  rawRadiusM: number;
  rawAlpha: number | undefined;
  rawKind: string;
  rawA: number | string | undefined;
  rawB: number | undefined;
  rawC: number | undefined;
  rawD: number | undefined;
  lightKind: RingSpec['light']['kind'];
  dayS: number;
  durationS: number;
  dawnOnset: number;
  duskOnset: number;
  eclipseOnset: number;
  eclipseLabel: string;
}

const _spectacleCache = new WeakMap<RingSpec, SpectacleInvariantCache>();

function computeSpectacleOnsets(spec: RingSpec): { dawn: number; dusk: number; eclipse: number } {
  const rawAlpha = isPlainRecord(spec.star) ? spec.star.angularRadiusRad : undefined;
  const safeAlpha = Number.isFinite(rawAlpha)
    ? Math.max(rawAlpha as number, MIN_ALPHA_RAD)
    : MIN_ALPHA_RAD;
  switch (spec.light.kind) {
    case 'squares': {
      const plates = spec.light.plates;
      if (
        !isPlainRecord(plates) ||
        !Number.isFinite(plates.count) ||
        !(plates.count > 0) ||
        !Number.isFinite(spec.radiusM) ||
        !(spec.radiusM > 0)
      ) {
        return { dawn: 0, dusk: 0, eclipse: 0 };
      }
      const slotAngle = TWO_PI / plates.count;
      if (!Number.isFinite(slotAngle) || !(slotAngle > 0)) {
        return { dawn: 0, dusk: 0, eclipse: 0 };
      }
      const pOverR = Number.isFinite(plates.plateRadiusM) ? plates.plateRadiusM / spec.radiusM : 0;
      const halfLen = Number.isFinite(plates.angularLength)
        ? Math.max(0, 0.5 * plates.angularLength)
        : 0;
      const ratio = pOverR > 0 ? dsin(safeAlpha) / pOverR : 1;
      const phiEdge =
        ratio < 1
          ? datan2(ratio, dsqrt(Math.max(0, 1 - ratio * ratio))) - safeAlpha
          : HALF_PI - safeAlpha;
      const innerContact = Math.max(0, Math.min(0.5 * slotAngle, halfLen - phiEdge));
      const outerContact = Math.max(0, Math.min(0.5 * slotAngle, halfLen + phiEdge));
      return {
        dawn: unitFract(innerContact / slotAngle),
        dusk: unitFract(-outerContact / slotAngle),
        eclipse: unitFract(-innerContact / slotAngle),
      };
    }
    case 'orbital': {
      const orbit = spec.light.orbit;
      const tiltRad = isPlainRecord(orbit) && Number.isFinite(orbit.tiltRad) ? orbit.tiltRad : 0;
      const cosTilt = Math.max(0, dcos(tiltRad));
      const angleForZ = (z: number): number =>
        cosTilt > 1e-9 ? dacos(clamp(-z / cosTilt, -1, 1)) : HALF_PI;
      const dawnAngle = angleForZ(-safeAlpha);
      const duskAngle = angleForZ(safeAlpha);
      return {
        dawn: unitFract(dawnAngle / TWO_PI),
        dusk: unitFract(1 - duskAngle / TWO_PI),
        eclipse: unitFract(1 - dawnAngle / TWO_PI),
      };
    }
    case 'artificial': {
      const isAxis =
        isPlainRecord(spec.light.artificial) && spec.light.artificial.kind === 'axis-line';
      const lo = isAxis ? AXIS_CYCLE_LO : TRACK_BEAM_LO;
      const hi = isAxis ? AXIS_CYCLE_HI : TRACK_BEAM_HI;
      const thetaLo = dacos(-lo);
      const thetaHi = dacos(-hi);
      return {
        dawn: unitFract(thetaLo / TWO_PI),
        dusk: unitFract(1 - thetaHi / TWO_PI),
        eclipse: unitFract(1 - thetaLo / TWO_PI),
      };
    }
    default:
      return { dawn: 0, dusk: 0, eclipse: 0 };
  }
}

function getSpectacleInvariant(spec: RingSpec): SpectacleInvariantCache | null {
  if (!isPlainRecord(spec) || !isPlainRecord(spec.light)) return null;
  const light = spec.light;
  const star = spec.star;
  const rawAlpha = isPlainRecord(star) ? star.angularRadiusRad : undefined;
  const lightKind = light.kind;

  let subRef: unknown;
  let rawA: number | string | undefined;
  let rawB: number | undefined;
  let rawC: number | undefined;
  let rawD: number | undefined;
  if (lightKind === 'squares' && isPlainRecord(light.plates)) {
    subRef = light.plates;
    rawA = light.plates.count;
    rawB = light.plates.plateRadiusM;
    rawC = light.plates.angularLength;
    rawD = light.plates.periodS;
  } else if (lightKind === 'orbital' && isPlainRecord(light.orbit)) {
    subRef = light.orbit;
    rawA = light.orbit.tiltRad;
    rawB = light.orbit.dayLengthS;
  } else if (lightKind === 'artificial' && isPlainRecord(light.artificial)) {
    subRef = light.artificial;
    rawA = light.artificial.kind;
    rawB = light.artificial.dayLengthS;
  }

  const cached = _spectacleCache.get(spec);
  if (
    cached &&
    cached.lightRef === light &&
    cached.subRef === subRef &&
    cached.starRef === star &&
    cached.rawKind === lightKind &&
    Object.is(cached.rawRadiusM, spec.radiusM) &&
    Object.is(cached.rawAlpha, rawAlpha) &&
    Object.is(cached.rawA, rawA) &&
    Object.is(cached.rawB, rawB) &&
    Object.is(cached.rawC, rawC) &&
    Object.is(cached.rawD, rawD)
  ) {
    return cached;
  }

  const rawDayS = dayLengthS(spec);
  const dayS = Number.isFinite(rawDayS) && rawDayS > 0 ? rawDayS : 0;
  const rawDuration = duskDurationS(spec);
  const durationS = Number.isFinite(rawDuration) && rawDuration >= 0 ? rawDuration : 0;
  const onsets = computeSpectacleOnsets(spec);
  const entry: SpectacleInvariantCache = {
    lightRef: light,
    subRef,
    starRef: star,
    rawRadiusM: spec.radiusM,
    rawAlpha,
    rawKind: lightKind,
    rawA,
    rawB,
    rawC,
    rawD,
    lightKind,
    dayS,
    durationS,
    dawnOnset: onsets.dawn,
    duskOnset: onsets.dusk,
    eclipseOnset: onsets.eclipse,
    eclipseLabel: spectacleLabel('eclipse', lightKind),
  };
  _spectacleCache.set(spec, entry);
  return entry;
}

function cachedOnsetFor(inv: SpectacleInvariantCache | null, kind: SpectacleKind): number {
  if (!inv) return 0;
  if (kind === 'dawn') return inv.dawnOnset;
  if (kind === 'dusk') return inv.duskOnset;
  return inv.eclipseOnset;
}

function cachedLabelFor(inv: SpectacleInvariantCache | null, kind: SpectacleKind): string {
  if (kind === 'dawn') return 'Dawn';
  if (kind === 'dusk') return 'Dusk';
  return inv ? inv.eclipseLabel : 'Nightfall';
}

/**
 * Returns the local day fraction in `[0, 1)` landing `leadS` game seconds before the requested
 * spectacle's optical onset (`Dawn`, `Dusk`, or `Eclipse` / `Archlight` / `Nightfall`).
 */
export function spectacleDayFraction(
  spec: RingSpec,
  kind: SpectacleKind,
  leadS = DEFAULT_SPECTACLE_LEAD_S,
): number {
  const inv = getSpectacleInvariant(spec);
  if (!inv) return 0;
  const safeLead = sanitizeLeadS(leadS);
  const leadFrac = inv.dayS > 0 ? safeLead / inv.dayS : 0;
  return unitFract(cachedOnsetFor(inv, kind) - leadFrac);
}

/** Lists all jumpable spectacles for `spec` with exact local day fractions and scheme-native labels. */
export function ringSpectacles(
  spec: RingSpec,
  leadS = DEFAULT_SPECTACLE_LEAD_S,
): readonly SpectacleDescriptor[] {
  const inv = getSpectacleInvariant(spec);
  const safeLead = sanitizeLeadS(leadS);
  const durationS = inv ? inv.durationS : 0;
  const leadFrac = inv && inv.dayS > 0 ? safeLead / inv.dayS : 0;
  return [
    {
      kind: 'dawn',
      label: 'Dawn',
      dayFraction: unitFract(cachedOnsetFor(inv, 'dawn') - leadFrac),
      leadS: safeLead,
      durationS,
    },
    {
      kind: 'dusk',
      label: 'Dusk',
      dayFraction: unitFract(cachedOnsetFor(inv, 'dusk') - leadFrac),
      leadS: safeLead,
      durationS,
    },
    {
      kind: 'eclipse',
      label: cachedLabelFor(inv, 'eclipse'),
      dayFraction: unitFract(cachedOnsetFor(inv, 'eclipse') - leadFrac),
      leadS: safeLead,
      durationS,
    },
  ];
}

/**
 * Computes the next strictly upcoming spectacle at `(absS, timeS)` in O(1) time.
 * Pass `kind` to jump to a specific event, or omit it to pick whichever transition arrives soonest.
 */
export function nextSpectacle(
  spec: RingSpec,
  absS: number,
  timeS: number,
  kind?: SpectacleKind,
  leadS = DEFAULT_SPECTACLE_LEAD_S,
): SpectacleEvent {
  const baseTime = Number.isFinite(timeS) ? timeS : 0;
  const safeAbsS = Number.isFinite(absS) ? absS : 0;
  const inv = getSpectacleInvariant(spec);
  const dayS = inv ? inv.dayS : 0;
  const safeLead = sanitizeLeadS(leadS);
  const durationS = inv ? inv.durationS : 0;
  const leadFrac = dayS > 0 ? safeLead / dayS : 0;
  const curFrac = dayS > 0 ? unitFract(dayFractionAt(spec, safeAbsS, baseTime)) : 0;

  let bestKind: SpectacleKind = 'dawn';
  let bestTargetFrac = 0;
  let bestWaitS = Number.POSITIVE_INFINITY;

  if (isSpectacleKind(kind)) {
    bestKind = kind;
    bestTargetFrac = unitFract(cachedOnsetFor(inv, kind) - leadFrac);
    const rawDelta = unitFract(bestTargetFrac - curFrac);
    const deltaFrac = dayS > 0 && rawDelta <= 1e-12 ? 1 : rawDelta;
    bestWaitS = dayS > 0 ? deltaFrac * dayS : 0;
  } else {
    for (const candidate of SPECTACLE_KINDS) {
      const targetFrac = unitFract(cachedOnsetFor(inv, candidate) - leadFrac);
      const rawDelta = unitFract(targetFrac - curFrac);
      const deltaFrac = dayS > 0 && rawDelta <= 1e-12 ? 1 : rawDelta;
      const waitS = dayS > 0 ? deltaFrac * dayS : 0;
      if (waitS < bestWaitS) {
        bestKind = candidate;
        bestTargetFrac = targetFrac;
        bestWaitS = waitS;
      }
    }
  }

  const rawTargetTime = baseTime + bestWaitS;
  const targetTime = Number.isFinite(rawTargetTime) ? rawTargetTime : baseTime;
  return {
    kind: bestKind,
    label: cachedLabelFor(inv, bestKind),
    dayFraction: bestTargetFrac,
    leadS: safeLead,
    durationS,
    timeS: targetTime,
    waitS: bestWaitS,
  };
}
