// Deterministic Shadow-Square Eclipse & Solar-Day Predictor (issue #736).
// Uses @arcward/light and @arcward/detmath so every peer computes identical illumination
// phases, ingress/egress/noon countdowns, shadow-square geometry, and arch brightness.

import { absS, type LightSample, type RingPos, type RingSpec } from '@arcward/core';
import { clamp, datan2, dcos, dsin, dsqrt, floorMod, fract } from '@arcward/detmath';
import { createLightSample, dayFractionAt, dayLengthS, lightAtInto } from '@arcward/light';

const PI = Math.PI;
const TWO_PI = 2 * Math.PI;
const HALF_PI = 0.5 * Math.PI;
const DEG_PER_RAD = 180 / PI;
const MIN_ALPHA_RAD = 1e-4;
const AXIS_CYCLE_LO = 0.08;
const AXIS_CYCLE_HI = 0.25;
const TRACK_BEAM_LO = 0.12;
const TRACK_BEAM_HI = 0.35;
const NOON_HALF_WINDOW_FRAC = 0.04;
const FULL_SUN_EPS = 0.995;
const TOTALITY_SUN_EPS = 0.005;
const BOUNDARY_EPS = 1e-9;

/** Default lead time (game seconds) before ingress to raise the penumbra warning. */
export const PENUMBRA_WARNING_LEAD_S = 20;

/** Canonical solar illumination phases across all Arcward light schemes. */
export type SolarPhaseId =
  | 'noon'
  | 'sunlit'
  | 'penumbra-ingress'
  | 'eclipse'
  | 'penumbra-egress'
  | 'terminator';

/** Human-readable solar illumination phase labels displayed in the HUD. */
export type SolarPhaseLabel =
  | 'Noon'
  | 'Sunlit'
  | 'Penumbra Ingress'
  | 'Shadow-Square Eclipse'
  | 'Penumbra Egress'
  | 'Terminator';

export type LightSchemeKind = 'squares' | 'orbital' | 'artificial';

export interface EclipsePredictionOptions {
  /** Lead time in game seconds before ingress to raise `penumbraWarning`. */
  readonly warningLeadS?: number;
  /** Optional reused LightSample scratch buffer to avoid allocations on hot paths. */
  readonly scratch?: LightSample;
}

export interface EclipsePrediction {
  readonly scheme: LightSchemeKind;
  readonly phase: SolarPhaseId;
  readonly phaseLabel: SolarPhaseLabel;
  /** Local day fraction in [0, 1): 0 = midnight/deepest eclipse, 0.5 = solar noon. */
  readonly dayFraction: number;
  /** Duration of one local day-night / plate-passage cycle in game seconds. */
  readonly dayLengthS: number;
  /** Fractional visible star disc at the player's location in [0, 1]. */
  readonly sunVisible: number;
  /** Sky luminance factor at the player's location in [0, 1]. */
  readonly skyLight: number;
  /** Forecast brightness of the opposite overhead ring arch (s + C/2) in [0, 1]. */
  readonly archBrightness: number;
  /** Local day fraction at the opposite overhead ring arch in [0, 1). */
  readonly archDayFraction: number;
  /** Game seconds until next eclipse/terminator penumbra ingress onset (> 0 when cyclic). */
  readonly nextIngressS: number;
  /** Game seconds until full emergence into unobstructed sunlight (> 0 when cyclic). */
  readonly nextEgressS: number;
  /** Game seconds until local solar noon (dayFraction = 0.5). */
  readonly nextNoonS: number;
  /** Duration of a single penumbra/dusk transition in game seconds. */
  readonly transitionDurationS: number;
  /** Duration of totality (unobstructed star disc hidden) in game seconds. */
  readonly totalityDurationS: number;
  /** Angular span of a single shadow-square plate in radians (0 for non-squares). */
  readonly shadowSquareSpanRad: number;
  /** Angular span of a single shadow-square plate in degrees (0 for non-squares). */
  readonly shadowSquareSpanDeg: number;
  /** Number of orbiting shadow-square plates (0 for non-squares). */
  readonly shadowSquareCount: number;
  /** Dimensionless plate-ring radius ratio p/R (0 for non-squares). */
  readonly plateRadiusRatio: number;
  /** Fraction of the cycle spent in partial/total shadow in [0, 1]. */
  readonly shadowDutyCycle: number;
  /** Progress through the current ingress->totality->egress window in [0, 1]. */
  readonly eclipseProgress: number;
  /** True when penumbra ingress is active or arriving within `warningLeadS` seconds. */
  readonly penumbraWarning: boolean;
  /** Local wrapped ring coordinate in [0, circumferenceM). */
  readonly wrappedSM: number;
  /** Cross-ring offset clamped finite. */
  readonly safeUM: number;
  /** Evaluation simulation time clamped finite. */
  readonly safeTS: number;
}

interface CycleBoundaries {
  readonly ingressStartFrac: number;
  readonly totalityStartFrac: number;
  readonly totalityEndFrac: number;
  readonly egressEndFrac: number;
  readonly shadowSquareSpanRad: number;
  readonly shadowSquareSpanDeg: number;
  readonly shadowSquareCount: number;
  readonly plateRadiusRatio: number;
}

const SHARED_SCRATCH = createLightSample();

function absVal(x: number): number {
  return x < 0 ? -x : x;
}

function maxVal(a: number, b: number): number {
  return Math.max(a, b);
}

function minVal(a: number, b: number): number {
  return Math.min(a, b);
}

function unitFract(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const f = fract(x);
  return f >= 1 || f < 0 ? 0 : f;
}

function dacos(x: number): number {
  const c = clamp(x, -1, 1);
  return datan2(dsqrt(maxVal(0, 1 - c * c)), c);
}

function phaseLabelFor(phase: SolarPhaseId): SolarPhaseLabel {
  switch (phase) {
    case 'noon':
      return 'Noon';
    case 'sunlit':
      return 'Sunlit';
    case 'penumbra-ingress':
      return 'Penumbra Ingress';
    case 'eclipse':
      return 'Shadow-Square Eclipse';
    case 'penumbra-egress':
      return 'Penumbra Egress';
    case 'terminator':
      return 'Terminator';
  }
}

function computeCycleBoundaries(spec: RingSpec): CycleBoundaries {
  const light = spec.light;
  const rawAlpha = spec.star?.angularRadiusRad;
  const safeAlpha = Number.isFinite(rawAlpha)
    ? maxVal(rawAlpha as number, MIN_ALPHA_RAD)
    : MIN_ALPHA_RAD;

  if (light.kind === 'squares') {
    const plates = light.plates;
    const count = plates && Number.isFinite(plates.count) && plates.count > 0 ? plates.count : 0;
    const radiusM = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 0;
    const spanRad =
      plates && Number.isFinite(plates.angularLength) && plates.angularLength > 0
        ? plates.angularLength
        : 0;
    const plateRadiusM =
      plates && Number.isFinite(plates.plateRadiusM) && plates.plateRadiusM > 0
        ? plates.plateRadiusM
        : 0;
    const pOverR = radiusM > 0 ? plateRadiusM / radiusM : 0;

    if (count <= 0 || radiusM <= 0) {
      return {
        ingressStartFrac: 0,
        totalityStartFrac: 0,
        totalityEndFrac: 0,
        egressEndFrac: 0,
        shadowSquareSpanRad: spanRad,
        shadowSquareSpanDeg: spanRad * DEG_PER_RAD,
        shadowSquareCount: count,
        plateRadiusRatio: pOverR,
      };
    }

    const slotAngle = TWO_PI / count;
    const halfLen = 0.5 * spanRad;
    const ratio = pOverR > 0 ? dsin(safeAlpha) / pOverR : 1;
    const phiEdge =
      ratio < 1
        ? datan2(ratio, dsqrt(maxVal(0, 1 - ratio * ratio))) - safeAlpha
        : HALF_PI - safeAlpha;
    const innerContact = maxVal(0, minVal(0.5 * slotAngle, halfLen - phiEdge));
    const outerContact = maxVal(0, minVal(0.5 * slotAngle, halfLen + phiEdge));

    return {
      ingressStartFrac: unitFract(-outerContact / slotAngle),
      totalityStartFrac: unitFract(-innerContact / slotAngle),
      totalityEndFrac: unitFract(innerContact / slotAngle),
      egressEndFrac: unitFract(outerContact / slotAngle),
      shadowSquareSpanRad: spanRad,
      shadowSquareSpanDeg: spanRad * DEG_PER_RAD,
      shadowSquareCount: count,
      plateRadiusRatio: pOverR,
    };
  }

  if (light.kind === 'orbital') {
    const tiltRad = light.orbit && Number.isFinite(light.orbit.tiltRad) ? light.orbit.tiltRad : 0;
    const cosTilt = maxVal(0, dcos(tiltRad));
    const angleForZ = (z: number): number =>
      cosTilt > 1e-9 ? dacos(clamp(-z / cosTilt, -1, 1)) : HALF_PI;
    const duskStartAngle = angleForZ(safeAlpha);
    const duskEndAngle = angleForZ(-safeAlpha);
    return {
      ingressStartFrac: unitFract(1 - duskStartAngle / TWO_PI),
      totalityStartFrac: unitFract(1 - duskEndAngle / TWO_PI),
      totalityEndFrac: unitFract(duskEndAngle / TWO_PI),
      egressEndFrac: unitFract(duskStartAngle / TWO_PI),
      shadowSquareSpanRad: 0,
      shadowSquareSpanDeg: 0,
      shadowSquareCount: 0,
      plateRadiusRatio: 0,
    };
  }

  // Scheme C: artificial axis-line or track-beam cycling
  const isAxis = light.kind === 'artificial' && light.artificial?.kind === 'axis-line';
  const lo = isAxis ? AXIS_CYCLE_LO : TRACK_BEAM_LO;
  const hi = isAxis ? AXIS_CYCLE_HI : TRACK_BEAM_HI;
  const thetaLo = dacos(-lo);
  const thetaHi = dacos(-hi);
  return {
    ingressStartFrac: unitFract(1 - thetaHi / TWO_PI),
    totalityStartFrac: unitFract(1 - thetaLo / TWO_PI),
    totalityEndFrac: unitFract(thetaLo / TWO_PI),
    egressEndFrac: unitFract(thetaHi / TWO_PI),
    shadowSquareSpanRad: 0,
    shadowSquareSpanDeg: 0,
    shadowSquareCount: 0,
    plateRadiusRatio: 0,
  };
}

function forwardFracDelta(fromFrac: number, toFrac: number): number {
  const delta = unitFract(toFrac - fromFrac);
  return delta <= BOUNDARY_EPS ? 1 : delta;
}

function classifyPhase(scheme: LightSchemeKind, dayFrac: number, sunVisible: number): SolarPhaseId {
  if (sunVisible >= FULL_SUN_EPS) {
    return absVal(dayFrac - 0.5) <= NOON_HALF_WINDOW_FRAC ? 'noon' : 'sunlit';
  }
  if (sunVisible <= TOTALITY_SUN_EPS) {
    return scheme === 'squares' ? 'eclipse' : 'terminator';
  }
  const signedSlot = dayFrac >= 0.5 ? dayFrac - 1 : dayFrac;
  return signedSlot < 0 ? 'penumbra-ingress' : 'penumbra-egress';
}

function neutralPrediction(safeUM: number, safeTS: number): EclipsePrediction {
  return {
    scheme: 'squares',
    phase: 'sunlit',
    phaseLabel: 'Sunlit',
    dayFraction: 0.5,
    dayLengthS: 0,
    sunVisible: 1,
    skyLight: 1,
    archBrightness: 1,
    archDayFraction: 0.5,
    nextIngressS: 0,
    nextEgressS: 0,
    nextNoonS: 0,
    transitionDurationS: 0,
    totalityDurationS: 0,
    shadowSquareSpanRad: 0,
    shadowSquareSpanDeg: 0,
    shadowSquareCount: 0,
    plateRadiusRatio: 0,
    shadowDutyCycle: 0,
    eclipseProgress: 0,
    penumbraWarning: false,
    wrappedSM: 0,
    safeUM,
    safeTS,
  };
}

/**
 * Computes a deterministic Shadow-Square Eclipse & Solar-Day prediction at `(sM, uM, tS)`.
 * Wraps `sM` cleanly across the ring seam `[0, circumferenceM)` and guards non-finite inputs.
 */
export function predictEclipse(
  spec: RingSpec | undefined | null,
  sM: number,
  uM: number,
  tS: number,
  opts: EclipsePredictionOptions = {},
): EclipsePrediction {
  const safeUM = Number.isFinite(uM) ? uM : 0;
  const safeTS = Number.isFinite(tS) ? tS : 0;
  if (!spec?.light || !Number.isFinite(spec.circumferenceM) || !(spec.circumferenceM > 0)) {
    return neutralPrediction(safeUM, safeTS);
  }

  const circumferenceM = spec.circumferenceM;
  const wrappedSM = Number.isFinite(sM) ? floorMod(sM, circumferenceM) : 0;
  const scheme: LightSchemeKind =
    spec.light.kind === 'squares' ||
    spec.light.kind === 'orbital' ||
    spec.light.kind === 'artificial'
      ? spec.light.kind
      : 'artificial';

  const warningLeadS =
    opts.warningLeadS !== undefined && Number.isFinite(opts.warningLeadS) && opts.warningLeadS > 0
      ? opts.warningLeadS
      : PENUMBRA_WARNING_LEAD_S;
  const scratch = opts.scratch ?? SHARED_SCRATCH;

  const rawDayS = dayLengthS(spec);
  const safeDayS = Number.isFinite(rawDayS) && rawDayS > 0 ? rawDayS : 0;
  const dayFrac = unitFract(dayFractionAt(spec, wrappedSM, safeTS));

  lightAtInto(spec, wrappedSM, safeUM, safeTS, scratch);
  const sunVisible = Number.isFinite(scratch.sunVisible) ? clamp(scratch.sunVisible, 0, 1) : 1;
  const skyLight = Number.isFinite(scratch.skyLight) ? clamp(scratch.skyLight, 0, 1) : 1;

  // Evaluate overhead opposite ring arch illumination at (s + C/2) mod C.
  const oppositeSM = floorMod(wrappedSM + 0.5 * circumferenceM, circumferenceM);
  const archDayFraction = unitFract(dayFractionAt(spec, oppositeSM, safeTS));
  lightAtInto(spec, oppositeSM, safeUM, safeTS, scratch);
  const archSun = Number.isFinite(scratch.sunVisible) ? clamp(scratch.sunVisible, 0, 1) : 1;
  const archSky = Number.isFinite(scratch.skyLight) ? clamp(scratch.skyLight, 0, 1) : 1;
  const archBrightness = clamp(0.65 * archSun + 0.35 * archSky, 0, 1);

  const bounds = computeCycleBoundaries(spec);
  const shadowDutyCycle = clamp(unitFract(bounds.egressEndFrac - bounds.ingressStartFrac), 0, 1);
  const transitionFrac = unitFract(bounds.totalityStartFrac - bounds.ingressStartFrac);
  const totalityFrac = unitFract(bounds.totalityEndFrac - bounds.totalityStartFrac);
  const transitionDurationS = safeDayS > 0 ? transitionFrac * safeDayS : 0;
  const totalityDurationS = safeDayS > 0 ? totalityFrac * safeDayS : 0;

  const phase = classifyPhase(scheme, dayFrac, sunVisible);
  const phaseLabel = phaseLabelFor(phase);

  const nextIngressS =
    safeDayS > 0 ? forwardFracDelta(dayFrac, bounds.ingressStartFrac) * safeDayS : 0;
  const nextEgressS = safeDayS > 0 ? forwardFracDelta(dayFrac, bounds.egressEndFrac) * safeDayS : 0;
  const noonDelta = unitFract(0.5 - dayFrac);
  const nextNoonS = safeDayS > 0 ? (noonDelta <= BOUNDARY_EPS ? 0 : noonDelta * safeDayS) : 0;

  let eclipseProgress = 0;
  if (shadowDutyCycle > BOUNDARY_EPS) {
    const intoWindow = unitFract(dayFrac - bounds.ingressStartFrac);
    if (intoWindow <= shadowDutyCycle + BOUNDARY_EPS) {
      eclipseProgress = clamp(intoWindow / shadowDutyCycle, 0, 1);
    }
  }

  const penumbraWarning =
    phase === 'penumbra-ingress' ||
    ((phase === 'sunlit' || phase === 'noon') &&
      safeDayS > 0 &&
      nextIngressS > 0 &&
      nextIngressS <= warningLeadS);

  return {
    scheme,
    phase,
    phaseLabel,
    dayFraction: dayFrac,
    dayLengthS: safeDayS,
    sunVisible,
    skyLight,
    archBrightness,
    archDayFraction,
    nextIngressS,
    nextEgressS,
    nextNoonS,
    transitionDurationS,
    totalityDurationS,
    shadowSquareSpanRad: bounds.shadowSquareSpanRad,
    shadowSquareSpanDeg: bounds.shadowSquareSpanDeg,
    shadowSquareCount: bounds.shadowSquareCount,
    plateRadiusRatio: bounds.plateRadiusRatio,
    shadowDutyCycle,
    eclipseProgress,
    penumbraWarning,
    wrappedSM,
    safeUM,
    safeTS,
  };
}

/** Convenience wrapper accepting a `RingPos` and using `@arcward/core` `absS(pos)`. */
export function predictEclipseAtPos(
  spec: RingSpec | undefined | null,
  pos: RingPos | undefined | null,
  tS: number,
  opts: EclipsePredictionOptions = {},
): EclipsePrediction {
  const safePos: RingPos =
    pos && Number.isFinite(pos.ts0) && Number.isFinite(pos.s) && Number.isFinite(pos.u)
      ? pos
      : { ts0: 0, s: 0, u: 0, h: 0 };
  return predictEclipse(spec, absS(safePos), safePos.u, tS, opts);
}
