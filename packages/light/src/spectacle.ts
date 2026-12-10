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

function spectacleOnsetFraction(spec: RingSpec, kind: SpectacleKind): number {
  if (!isPlainRecord(spec) || !isPlainRecord(spec.light)) return 0;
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
        return 0;
      }
      const slotAngle = TWO_PI / plates.count;
      if (!Number.isFinite(slotAngle) || !(slotAngle > 0)) return 0;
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
      if (kind === 'dawn') return unitFract(innerContact / slotAngle);
      if (kind === 'dusk') return unitFract(-outerContact / slotAngle);
      // Diamond-ring totality contact: trailing side of dusk where the star disc vanishes.
      return unitFract(-innerContact / slotAngle);
    }
    case 'orbital': {
      const orbit = spec.light.orbit;
      const tiltRad = isPlainRecord(orbit) && Number.isFinite(orbit.tiltRad) ? orbit.tiltRad : 0;
      const cosTilt = Math.max(0, dcos(tiltRad));
      const angleForZ = (z: number): number =>
        cosTilt > 1e-9 ? dacos(clamp(-z / cosTilt, -1, 1)) : HALF_PI;
      if (kind === 'dawn') return unitFract(angleForZ(-safeAlpha) / TWO_PI);
      if (kind === 'dusk') return unitFract(1 - angleForZ(safeAlpha) / TWO_PI);
      // Archlight twilight: moment the descending star limb clears below the local horizon.
      return unitFract(1 - angleForZ(-safeAlpha) / TWO_PI);
    }
    case 'artificial': {
      const isAxis =
        isPlainRecord(spec.light.artificial) && spec.light.artificial.kind === 'axis-line';
      const lo = isAxis ? AXIS_CYCLE_LO : TRACK_BEAM_LO;
      const hi = isAxis ? AXIS_CYCLE_HI : TRACK_BEAM_HI;
      const thetaLo = dacos(-lo);
      const thetaHi = dacos(-hi);
      if (kind === 'dawn') return unitFract(thetaLo / TWO_PI);
      if (kind === 'dusk') return unitFract(1 - thetaHi / TWO_PI);
      return unitFract(1 - thetaLo / TWO_PI);
    }
    default:
      return 0;
  }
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
  const dayS = dayLengthS(spec);
  const safeLead = sanitizeLeadS(leadS);
  const leadFrac = Number.isFinite(dayS) && dayS > 0 ? safeLead / dayS : 0;
  return unitFract(spectacleOnsetFraction(spec, kind) - leadFrac);
}

/** Lists all jumpable spectacles for `spec` with exact local day fractions and scheme-native labels. */
export function ringSpectacles(
  spec: RingSpec,
  leadS = DEFAULT_SPECTACLE_LEAD_S,
): readonly SpectacleDescriptor[] {
  const safeLead = sanitizeLeadS(leadS);
  const rawDuration = duskDurationS(spec);
  const durationS = Number.isFinite(rawDuration) && rawDuration >= 0 ? rawDuration : 0;
  const lightKind =
    isPlainRecord(spec) && isPlainRecord(spec.light) ? spec.light.kind : 'artificial';
  return SPECTACLE_KINDS.map((kind) => ({
    kind,
    label: spectacleLabel(kind, lightKind),
    dayFraction: spectacleDayFraction(spec, kind, safeLead),
    leadS: safeLead,
    durationS,
  }));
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
  const rawDayS = dayLengthS(spec);
  const dayS = Number.isFinite(rawDayS) && rawDayS > 0 ? rawDayS : 0;
  const safeLead = sanitizeLeadS(leadS);
  const rawDuration = duskDurationS(spec);
  const durationS = Number.isFinite(rawDuration) && rawDuration >= 0 ? rawDuration : 0;
  const rawCurFrac = dayS > 0 ? dayFractionAt(spec, safeAbsS, baseTime) : 0;
  const curFrac = unitFract(rawCurFrac);
  const candidates = isSpectacleKind(kind) ? [kind] : SPECTACLE_KINDS;

  const lightKind =
    isPlainRecord(spec) && isPlainRecord(spec.light) ? spec.light.kind : 'artificial';
  let best: SpectacleEvent | null = null;
  for (const candidate of candidates) {
    const targetFrac = spectacleDayFraction(spec, candidate, safeLead);
    const rawDelta = unitFract(targetFrac - curFrac);
    const deltaFrac = dayS > 0 && rawDelta <= 1e-12 ? 1 : rawDelta;
    const waitS = dayS > 0 ? deltaFrac * dayS : 0;
    const rawTargetTime = baseTime + waitS;
    const targetTime = Number.isFinite(rawTargetTime) ? rawTargetTime : baseTime;
    if (best === null || waitS < best.waitS) {
      best = {
        kind: candidate,
        label: spectacleLabel(candidate, lightKind),
        dayFraction: targetFrac,
        leadS: safeLead,
        durationS,
        timeS: targetTime,
        waitS,
      };
    }
  }
  return best as SpectacleEvent;
}
