// Pure float64 compressed-ride kinematics, anti-spinward rim-wall weightless lift timing,
// and `@arcward/light` shadow-square flicker band sampling (docs/design/01, 13, 30).
import { deltaPosS, floorMod, type RingPos, type RingSpec } from '@arcward/core';
import { createLightSample, dayFractionAt, dayLengthS, lightAtInto } from '@arcward/light';
import { clampPitch, wrapAngle } from '../core/look.ts';
import { wrapPos } from '../core/pos.ts';
import { MIN_AXIS_CLEARANCE_M } from '../craft/tuning.ts';
import { STANDARD_GRAVITY_MPS2 } from '../player/capsule.ts';
import {
  TRANSIT_DEFAULT_EYE_HEIGHT_M,
  TRANSIT_WCAG_MAX_FLICKER_HZ,
  type TransitFlickerSample,
  type TransitRideDirection,
} from './types.ts';

const TUBE_CLEARANCE_M = 2.5;
const RIM_CAR_EYE_M = 3.2;
const DESCENT_FRAC = 0.16;
const ASCENT_START_FRAC = 0.84;
const WEIGHTLESS_START_FRAC = 0.25;
const WEIGHTLESS_END_FRAC = 0.75;
const WEIGHTLESS_G_THRESHOLD = 0.05;
const DEFAULT_PROBE_PERIOD_S = 86_400;

const lightCenter = createLightSample();
const lightMinus = createLightSample();
const lightPlus = createLightSample();
const scratchFromPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchToPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function wrapPosSafe(pos: RingPos, circumferenceM: number, out: RingPos): void {
  out.ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  out.s = Number.isFinite(pos.s) ? pos.s : 0;
  out.u = Number.isFinite(pos.u) ? pos.u : 0;
  out.h = Number.isFinite(pos.h) ? pos.h : 0;
  wrapPos(out, circumferenceM);
}

function clampUnit(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  if (x >= 1) return 1;
  return x;
}

function smootherstep(t: number): number {
  const c = clampUnit(t);
  return c * c * c * (c * (c * 6 - 15) + 10);
}

function smootherstepDeriv(t: number): number {
  const c = clampUnit(t);
  const inv = 1 - c;
  return 30 * c * c * inv * inv;
}

function lerp(a: number, b: number, t: number): number {
  const diff = b - a;
  if (Number.isFinite(diff)) return a + diff * t;
  return a * (1 - t) + b * t;
}

/** Safe ring gravity in `g` units, defaulting cleanly to `1` on invalid specs. */
function safeGravityG(ring: Pick<RingSpec, 'gravityG'>): number {
  return Number.isFinite(ring.gravityG) && ring.gravityG > 0 ? ring.gravityG : 1;
}

/**
 * Angular spin rate `omega` of `ring`, rad/s (`spinMps / radiusM` if provided, else
 * `sqrt(g / R)` per `docs/design/01-physics-and-scale.md`).
 */
export function transitSpinOmegaRadS(
  ring: Pick<RingSpec, 'radiusM' | 'gravityG' | 'spinMps'>,
): number {
  if (!Number.isFinite(ring.radiusM) || ring.radiusM <= 0) return 0;
  if (Number.isFinite(ring.spinMps) && ring.spinMps > 0) {
    const omega = ring.spinMps / ring.radiusM;
    return Number.isFinite(omega) ? omega : 0;
  }
  const surfaceG = safeGravityG(ring) * STANDARD_GRAVITY_MPS2;
  const omega = Math.sqrt(surfaceG / ring.radiusM);
  return Number.isFinite(omega) ? omega : 0;
}

/**
 * Effective inward-normal gravity (`g` units) experienced by a carriage moving at signed
 * spinward velocity `velSpinwardMps` at radial height `heightM` above the ring floor.
 * Exact anti-spinward velocity `-(omega * r_eff)` yields `0` weightlessness (`effectiveG === 0`).
 */
export function effectiveGravityG(
  ring: Pick<RingSpec, 'radiusM' | 'gravityG' | 'spinMps'>,
  velSpinwardMps: number,
  heightM = 0,
): number {
  if (!Number.isFinite(ring.radiusM) || ring.radiusM <= 0) return 0;
  const omega = transitSpinOmegaRadS(ring);
  const safeH = Number.isFinite(heightM) ? heightM : 0;
  const rEff = Math.max(MIN_AXIS_CLEARANCE_M, ring.radiusM - safeH);
  if (!Number.isFinite(rEff)) return safeGravityG(ring);
  const safeVs = Number.isFinite(velSpinwardMps) ? velSpinwardMps : 0;
  const vTotal = omega * rEff + safeVs;
  if (!Number.isFinite(vTotal)) return safeGravityG(ring);
  const g = (vTotal * vTotal) / (rEff * STANDARD_GRAVITY_MPS2);
  return Number.isFinite(g) ? g : safeGravityG(ring);
}

/** Classifies a transit leg as spinward, anti-spinward, or cross-ring from shortest arc. */
export function computeTransitDirection(
  ring: Pick<RingSpec, 'circumferenceM'>,
  fromPos: RingPos,
  toPos: RingPos,
): TransitRideDirection {
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return 'cross-ring';
  if (
    !Number.isFinite(fromPos.ts0) ||
    !Number.isFinite(fromPos.s) ||
    !Number.isFinite(toPos.ts0) ||
    !Number.isFinite(toPos.s)
  ) {
    return 'cross-ring';
  }
  wrapPosSafe(fromPos, C, scratchFromPos);
  wrapPosSafe(toPos, C, scratchToPos);
  const ds = deltaPosS(scratchFromPos, scratchToPos, C);
  const du = scratchToPos.u - scratchFromPos.u;
  if (!Number.isFinite(ds) || !Number.isFinite(du)) return 'cross-ring';
  if (Math.abs(ds) < Math.abs(du) * 0.25) return 'cross-ring';
  return ds >= 0 ? 'spinward' : 'anti-spinward';
}

/**
 * Physical carriage speed along the track for rotating-frame gravity/weightless sensation.
 * On `'anti-spinward'` rim express segments, cruises smoothly on exact spin-cancellation
 * `-omega * r_eff` across `[0.25, 0.75]` for genuine weightlessness (`effectiveG === 0`).
 */
export function computePhysicalCarriageSpeedMps(
  ring: Pick<RingSpec, 'radiusM' | 'gravityG' | 'spinMps'>,
  direction: TransitRideDirection,
  isRimExpress: boolean,
  heightM: number,
  frac: number,
): number {
  if (!Number.isFinite(ring.radiusM) || ring.radiusM <= 0) return 0;
  const omega = transitSpinOmegaRadS(ring);
  const safeH = Number.isFinite(heightM) ? heightM : 0;
  const rEff = Math.max(MIN_AXIS_CLEARANCE_M, ring.radiusM - safeH);
  const spinSpeed = omega * rEff;
  if (!Number.isFinite(spinSpeed)) return 0;
  const f = clampUnit(frac);

  if (isRimExpress) {
    // Bell plateau: [0..0.25] smooth ramp, [0.25..0.75] exact cruise, [0.75..1] smooth brake.
    let ramp = 1;
    if (f < WEIGHTLESS_START_FRAC) {
      ramp = smootherstep(f / WEIGHTLESS_START_FRAC);
    } else if (f > WEIGHTLESS_END_FRAC) {
      ramp = smootherstep((1 - f) / (1 - WEIGHTLESS_END_FRAC));
    }
    if (direction === 'anti-spinward') return -spinSpeed * ramp;
    if (direction === 'spinward') return spinSpeed * 0.5 * ramp;
    return 0;
  }

  // Under-floor evacuated tube cruise: crisp regional physical velocity scaled gently by bell envelope.
  const bell = smootherstep(f < 0.5 ? f * 2 : (1 - f) * 2);
  if (direction === 'anti-spinward') return -Math.min(10_000, spinSpeed * 0.35) * bell;
  if (direction === 'spinward') return Math.min(10_000, spinSpeed * 0.35) * bell;
  return 0;
}

/** True when instantaneous effective gravity is in free-fall weightless regime (`<= 0.05 g`). */
export function isWeightlessRegime(effectiveG: number): boolean {
  return Number.isFinite(effectiveG) && effectiveG <= WEIGHTLESS_G_THRESHOLD;
}

/**
 * Samples seamless float64 position and camera look orientation along a compressed transit hop.
 * Handles `s = 0` seam wrap via `deltaPosS` + `wrapPos` and guarantees finite outputs.
 */
export function sampleCompressedRidePose(
  ring: Pick<RingSpec, 'circumferenceM' | 'widthM'>,
  fromPos: RingPos,
  toPos: RingPos,
  hopFrac: number,
  fromSurfaceH: number,
  toSurfaceH: number,
  fromVaultH: number,
  toVaultH: number,
  isRimHop: boolean,
  outPos: RingPos,
  outLook: { yaw: number; pitch: number },
  eyeHeightM = TRANSIT_DEFAULT_EYE_HEIGHT_M,
  outDeriv?: { dsDerivScale: number; duDerivScale: number },
): { dsDerivScale: number; duDerivScale: number } {
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 1e9;
  const f = clampUnit(hopFrac);
  const ease = smootherstep(f);
  const dEase = smootherstepDeriv(f);

  const safeFromU = Number.isFinite(fromPos.u) ? Math.max(-halfW, Math.min(halfW, fromPos.u)) : 0;
  const safeToU = Number.isFinite(toPos.u) ? Math.max(-halfW, Math.min(halfW, toPos.u)) : safeFromU;

  wrapPosSafe(fromPos, C, scratchFromPos);
  scratchFromPos.u = safeFromU;
  scratchFromPos.h = 0;

  let safeDs = 0;
  if (
    Number.isFinite(fromPos.ts0) &&
    Number.isFinite(fromPos.s) &&
    Number.isFinite(toPos.ts0) &&
    Number.isFinite(toPos.s)
  ) {
    wrapPosSafe(toPos, C, scratchToPos);
    const ds = deltaPosS(scratchFromPos, scratchToPos, C);
    safeDs = Number.isFinite(ds) ? ds : 0;
  }
  const rawDu = safeToU - safeFromU;
  const du = Number.isFinite(rawDu) ? rawDu : 0;

  const safeEye =
    Number.isFinite(eyeHeightM) && eyeHeightM >= 0 ? eyeHeightM : TRANSIT_DEFAULT_EYE_HEIGHT_M;
  const baseStartH = Number.isFinite(fromSurfaceH) ? fromSurfaceH : 0;
  const baseEndH = Number.isFinite(toSurfaceH) ? toSurfaceH : 0;
  const startH = Number.isFinite(baseStartH + safeEye) ? baseStartH + safeEye : baseStartH;
  const endH = Number.isFinite(baseEndH + safeEye) ? baseEndH + safeEye : baseEndH;
  const clearance = isRimHop ? RIM_CAR_EYE_M : TUBE_CLEARANCE_M;
  const rawCruiseFrom = (Number.isFinite(fromVaultH) ? fromVaultH : startH - 20) + clearance;
  const rawCruiseTo = (Number.isFinite(toVaultH) ? toVaultH : endH - 20) + clearance;
  const cruiseFromH = Number.isFinite(rawCruiseFrom) ? rawCruiseFrom : startH;
  const cruiseToH = Number.isFinite(rawCruiseTo) ? rawCruiseTo : endH;

  let curH: number;
  let rawDhDeriv = 0;
  if (f < DESCENT_FRAC) {
    const k = f / DESCENT_FRAC;
    curH = lerp(startH, cruiseFromH, smootherstep(k));
    rawDhDeriv = ((cruiseFromH - startH) * smootherstepDeriv(k)) / DESCENT_FRAC;
  } else if (f > ASCENT_START_FRAC) {
    const k = (f - ASCENT_START_FRAC) / (1 - ASCENT_START_FRAC);
    curH = lerp(cruiseToH, endH, smootherstep(k));
    rawDhDeriv = ((endH - cruiseToH) * smootherstepDeriv(k)) / (1 - ASCENT_START_FRAC);
  } else {
    const k = (f - DESCENT_FRAC) / (ASCENT_START_FRAC - DESCENT_FRAC);
    curH = lerp(cruiseFromH, cruiseToH, k);
    rawDhDeriv = (cruiseToH - cruiseFromH) / (ASCENT_START_FRAC - DESCENT_FRAC);
  }
  const dhDeriv = Number.isFinite(rawDhDeriv) ? rawDhDeriv : 0;

  const dsOffset = Number.isFinite(safeDs * ease) ? safeDs * ease : 0;
  outPos.ts0 = scratchFromPos.ts0;
  outPos.s = scratchFromPos.s + dsOffset;
  const rawU = safeFromU + du * ease;
  outPos.u = Number.isFinite(rawU) ? Math.max(-halfW, Math.min(halfW, rawU)) : safeFromU;
  outPos.h = Number.isFinite(curH) ? curH : 0;
  wrapPos(outPos, C);

  const vS = safeDs * dEase;
  const vU = du * dEase;
  const horiz = Math.hypot(vS, vU);
  if (horiz > 1e-4) {
    outLook.yaw = wrapAngle(Math.atan2(vU, vS));
    outLook.pitch = clampPitch(Math.atan2(dhDeriv, horiz) * 0.65);
  } else {
    outLook.yaw = safeDs === 0 && du === 0 ? 0 : wrapAngle(Math.atan2(du, safeDs));
    outLook.pitch = clampPitch(0);
  }

  if (outDeriv) {
    outDeriv.dsDerivScale = dEase;
    outDeriv.duDerivScale = dEase;
    return outDeriv;
  }
  return { dsDerivScale: dEase, duDerivScale: dEase };
}

function lightPeriodS(spec: RingSpec): number {
  const p = dayLengthS(spec);
  return Number.isFinite(p) && p > 0 ? p : DEFAULT_PROBE_PERIOD_S;
}

/**
 * Evaluates live shadow-square / orbital / artificial flicker band phase and crossing
 * frequency at `(absS, u, timeS)` using `@arcward/light`, clamping visual pulse amplitude
 * to WCAG 2.3.1 limits (`<= 3 Hz`, or `<= 1.5 Hz` under reduced motion). Zero allocations.
 */
export function sampleShadowFlickerInto(
  ring: RingSpec,
  absS_m: number,
  u: number,
  timeS: number,
  speedS_Mps: number,
  speedU_Mps: number,
  reducedMotion: boolean,
  out: TransitFlickerSample,
): TransitFlickerSample {
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const safeS = Number.isFinite(absS_m) ? floorMod(absS_m, C) : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const safeT = Number.isFinite(timeS) ? timeS : 0;

  lightAtInto(ring, safeS, safeU, safeT, lightCenter);
  const sunVisible = clampUnit(lightCenter.sunVisible);

  // Spatial derivative probe scaled to ring shadow geometry (`squares` count or continuous sweep).
  let probeSpanM = Math.max(1000, Math.min(250_000, C / 512));
  const bandPhase = clampUnit(dayFractionAt(ring, safeS, safeT)) % 1;
  const squareCount =
    ring.light.kind === 'squares' &&
    Number.isFinite(ring.light.plates.count) &&
    ring.light.plates.count > 0
      ? Math.max(1, ring.light.plates.count)
      : 0;
  if (squareCount > 0) {
    const cellM = C / squareCount;
    probeSpanM = Math.max(500, cellM * 0.08);
  } else {
    // Keep dayLengthS warm so probe periodicity aligns cleanly across orbital/artificial schemes.
    lightPeriodS(ring);
  }

  lightAtInto(ring, floorMod(safeS - probeSpanM, C), safeU, safeT, lightMinus);
  lightAtInto(ring, floorMod(safeS + probeSpanM, C), safeU, safeT, lightPlus);
  const dSunDs =
    Math.abs(clampUnit(lightPlus.sunVisible) - clampUnit(lightMinus.sunVisible)) / (2 * probeSpanM);

  const safeVs = Number.isFinite(speedS_Mps) ? Math.abs(speedS_Mps) : 0;
  const safeVu = Number.isFinite(speedU_Mps) ? Math.abs(speedU_Mps) : 0;
  const totalVisualSpeed = Math.hypot(safeVs, safeVu);

  // Include shadow-square spatial cadence estimate when traveling across ringed square belts.
  let nominalSquareHz = 0;
  if (squareCount > 0) {
    const platePitchM = C / squareCount;
    // Full dark-light-dark cycle every `platePitchM`; two transitions per cycle.
    nominalSquareHz = safeVs / platePitchM;
  }

  const gradTransitionsPerS =
    dSunDs > 0 && Number.isFinite(totalVisualSpeed)
      ? dSunDs * totalVisualSpeed * 2
      : dSunDs > 0
        ? Number.POSITIVE_INFINITY
        : 0;
  const squareTransitionsPerS = Number.isFinite(nominalSquareHz)
    ? nominalSquareHz * 2
    : Number.POSITIVE_INFINITY;
  const rawTransitionsPerS = Math.max(gradTransitionsPerS, squareTransitionsPerS);
  const finiteTransitionsPerS = Number.isFinite(rawTransitionsPerS)
    ? rawTransitionsPerS
    : Number.MAX_VALUE;
  const flickerHz = Number.isFinite(rawTransitionsPerS * 0.5)
    ? rawTransitionsPerS * 0.5
    : Number.MAX_VALUE;
  const maxSafeHz = reducedMotion ? TRANSIT_WCAG_MAX_FLICKER_HZ * 0.5 : TRANSIT_WCAG_MAX_FLICKER_HZ;
  const clamped = flickerHz > maxSafeHz && flickerHz > 0;

  out.sunVisible = sunVisible;
  out.dayNightTransitionsPerS = finiteTransitionsPerS;
  out.flickerHz = flickerHz;
  out.bandPhase = Number.isFinite(bandPhase) ? bandPhase : 0;
  out.safePulseGain = clamped ? maxSafeHz / flickerHz : 1;
  out.epilepsySafeClamped = clamped;
  return out;
}
