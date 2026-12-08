// Analytical O(1) "next spectacle" almanac solver across all three light schemes (#176).
// Pure deterministic math using @arcward/detmath so every peer computes identical jump times.

import type { RingSpec } from '@arcward/core';
import { clamp, datan2, dcos, dsin, dsqrt, fract } from '@arcward/detmath';
import { AXIS_CYCLE_HI, AXIS_CYCLE_LO, TRACK_BEAM_HI, TRACK_BEAM_LO } from './artificial/index.ts';
import { HALF_PI, MIN_ALPHA_RAD, TWO_PI } from './constants.ts';
import { dayFractionAt, dayLengthS, duskDurationS } from './light.ts';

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
  }
}

function spectacleOnsetFraction(spec: RingSpec, kind: SpectacleKind): number {
  switch (spec.light.kind) {
    case 'squares': {
      const plates = spec.light.plates;
      const alpha = Math.max(spec.star.angularRadiusRad, MIN_ALPHA_RAD);
      const pOverR = plates.plateRadiusM / spec.radiusM;
      const halfLen = 0.5 * plates.angularLength;
      const slotAngle = TWO_PI / plates.count;
      const ratio = pOverR > 0 ? dsin(alpha) / pOverR : 1;
      const phiEdge =
        ratio < 1 ? datan2(ratio, dsqrt(Math.max(0, 1 - ratio * ratio))) - alpha : HALF_PI - alpha;
      const innerContact = Math.max(0, Math.min(0.5 * slotAngle, halfLen - phiEdge));
      const outerContact = Math.max(0, Math.min(0.5 * slotAngle, halfLen + phiEdge));
      if (kind === 'dawn') return fract(innerContact / slotAngle);
      if (kind === 'dusk') return fract(-outerContact / slotAngle);
      // Diamond-ring totality contact: trailing side of dusk where the star disc vanishes.
      return fract(-innerContact / slotAngle);
    }
    case 'orbital': {
      const orbit = spec.light.orbit;
      const alpha = Math.max(spec.star.angularRadiusRad, MIN_ALPHA_RAD);
      const cosTilt = Math.max(0, dcos(orbit.tiltRad));
      const angleForZ = (z: number): number =>
        cosTilt > 1e-9 ? dacos(clamp(-z / cosTilt, -1, 1)) : HALF_PI;
      if (kind === 'dawn') return fract(angleForZ(-alpha) / TWO_PI);
      if (kind === 'dusk') return fract(1 - angleForZ(alpha) / TWO_PI);
      // Archlight twilight: moment the descending star limb clears below the local horizon.
      return fract(1 - angleForZ(-alpha) / TWO_PI);
    }
    case 'artificial': {
      const isAxis = spec.light.artificial.kind === 'axis-line';
      const lo = isAxis ? AXIS_CYCLE_LO : TRACK_BEAM_LO;
      const hi = isAxis ? AXIS_CYCLE_HI : TRACK_BEAM_HI;
      const thetaLo = dacos(-lo);
      const thetaHi = dacos(-hi);
      if (kind === 'dawn') return fract(thetaLo / TWO_PI);
      if (kind === 'dusk') return fract(1 - thetaHi / TWO_PI);
      return fract(1 - thetaLo / TWO_PI);
    }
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
  const leadFrac = dayS > 0 ? safeLead / dayS : 0;
  return fract(spectacleOnsetFraction(spec, kind) - leadFrac);
}

/** Lists all jumpable spectacles for `spec` with exact local day fractions and scheme-native labels. */
export function ringSpectacles(
  spec: RingSpec,
  leadS = DEFAULT_SPECTACLE_LEAD_S,
): readonly SpectacleDescriptor[] {
  const safeLead = sanitizeLeadS(leadS);
  const durationS = duskDurationS(spec);
  return SPECTACLE_KINDS.map((kind) => ({
    kind,
    label: spectacleLabel(kind, spec.light.kind),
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
  const dayS = dayLengthS(spec);
  const safeLead = sanitizeLeadS(leadS);
  const durationS = duskDurationS(spec);
  const curFrac = dayS > 0 ? dayFractionAt(spec, absS, baseTime) : 0;
  const candidates = kind === undefined ? SPECTACLE_KINDS : [kind];

  let best: SpectacleEvent | null = null;
  for (const candidate of candidates) {
    const targetFrac = spectacleDayFraction(spec, candidate, safeLead);
    const rawDelta = fract(targetFrac - curFrac);
    const deltaFrac = dayS > 0 && rawDelta <= 1e-12 ? 1 : rawDelta;
    const waitS = dayS > 0 ? deltaFrac * dayS : 0;
    if (best === null || waitS < best.waitS) {
      best = {
        kind: candidate,
        label: spectacleLabel(candidate, spec.light.kind),
        dayFraction: targetFrac,
        leadS: safeLead,
        durationS,
        timeS: baseTime + waitS,
        waitS,
      };
    }
  }
  return best as SpectacleEvent;
}
