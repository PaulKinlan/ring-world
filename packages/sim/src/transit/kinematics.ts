// Pure float64 compressed-ride kinematics, anti-spinward rim-wall weightless lift timing,
// and `@arcward/light` shadow-square flicker band sampling (docs/design/01, 13, 30).
import { absS, deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  createLightSample,
  dayLengthS,
  frameDayFractionAt,
  frameLightAtInto,
  hasCylinderLightSources,
} from '@arcward/light';
import { clampPitch, wrapAngle } from '../core/look.ts';
import { wrapPos } from '../core/pos.ts';
import {
  computePhysicalCarriageSpeedMps,
  computeTransitDirection,
  effectiveGravityG,
  isWeightlessRegime,
  transitSpinOmegaRadS,
} from './physics.ts';
import {
  TRANSIT_DEFAULT_EYE_HEIGHT_M,
  TRANSIT_WCAG_MAX_FLICKER_HZ,
  type TransitFlickerSample,
} from './types.ts';
import {
  evalRideStepWasmInto,
  evalRideTrajectoryBatchWasmInto,
  type TransitTrajectoryBuffers,
} from './wasm/index.ts';

export {
  computePhysicalCarriageSpeedMps,
  computeTransitDirection,
  effectiveGravityG,
  isWeightlessRegime,
  transitSpinOmegaRadS,
};

const TUBE_CLEARANCE_M = 2.5;
const RIM_CAR_EYE_M = 3.2;
const DESCENT_FRAC = 0.16;
const ASCENT_START_FRAC = 0.84;
const DEFAULT_PROBE_PERIOD_S = 86_400;

const lightCenter = createLightSample();
const lightMinus = createLightSample();
const lightPlus = createLightSample();
const scratchFromPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchPoseTelemetry = {
  dsDerivScale: 0,
  duDerivScale: 0,
  physSpeedS: 0,
  effectiveG: 0,
  visualSpeed: 0,
  dsHop: 0,
  duHop: 0,
};
const batchTempPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const batchTempLook = { yaw: 0, pitch: 0 };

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
  return a + (b - a) * t;
}

function safeAbsSOnRing(pos: RingPos, circumferenceM: number): number {
  const direct = absS(pos);
  if (Number.isFinite(direct)) return floorMod(direct, circumferenceM);
  const tiles = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return 0;
  const modTs0 = floorMod(pos.ts0, tiles);
  const modS = floorMod(pos.s, circumferenceM);
  const wrapped = floorMod(modTs0 * TILE_BASE_M + modS, circumferenceM);
  return Number.isFinite(wrapped) ? wrapped : 0;
}

/**
 * Samples seamless float64 position and camera look orientation along a compressed transit hop.
 * Handles `s = 0` seam wrap via `deltaPosS` + `wrapPos` and guarantees finite outputs.
 */
export function sampleCompressedRidePose(
  ring: Pick<RingSpec, 'circumferenceM' | 'widthM'> &
    Partial<Pick<RingSpec, 'radiusM' | 'gravityG' | 'spinMps'>>,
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
  if (
    evalRideStepWasmInto(
      ring as Pick<RingSpec, 'circumferenceM' | 'widthM' | 'radiusM' | 'gravityG' | 'spinMps'>,
      fromPos,
      toPos,
      hopFrac,
      fromSurfaceH,
      toSurfaceH,
      fromVaultH,
      toVaultH,
      isRimHop,
      eyeHeightM,
      1,
      outPos,
      outLook,
      scratchPoseTelemetry,
    )
  ) {
    if (outDeriv) {
      outDeriv.dsDerivScale = scratchPoseTelemetry.dsDerivScale;
      outDeriv.duDerivScale = scratchPoseTelemetry.duDerivScale;
      return outDeriv;
    }
    return {
      dsDerivScale: scratchPoseTelemetry.dsDerivScale,
      duDerivScale: scratchPoseTelemetry.duDerivScale,
    };
  }
  return sampleCompressedRidePoseTs(
    ring,
    fromPos,
    toPos,
    hopFrac,
    fromSurfaceH,
    toSurfaceH,
    fromVaultH,
    toVaultH,
    isRimHop,
    outPos,
    outLook,
    eyeHeightM,
    outDeriv,
  );
}

/** Pure TypeScript fallback for `sampleCompressedRidePose`. */
export function sampleCompressedRidePoseTs(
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
    ring && Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
      ? ring.circumferenceM
      : 1;
  const halfW = ring && Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : 1e9;
  const f = clampUnit(hopFrac);
  const ease = smootherstep(f);
  const dEase = smootherstepDeriv(f);

  const safeFromTs0 = fromPos && Number.isFinite(fromPos.ts0) ? fromPos.ts0 : 0;
  const safeFromLocalS = fromPos && Number.isFinite(fromPos.s) ? fromPos.s : 0;
  const safeFromU =
    fromPos && Number.isFinite(fromPos.u) ? Math.max(-halfW, Math.min(halfW, fromPos.u)) : 0;
  const safeToU =
    toPos && Number.isFinite(toPos.u) ? Math.max(-halfW, Math.min(halfW, toPos.u)) : safeFromU;

  scratchFromPos.ts0 = safeFromTs0;
  scratchFromPos.s = safeFromLocalS;
  scratchFromPos.u = safeFromU;
  scratchFromPos.h = 0;

  const safeFromS =
    fromPos && Number.isFinite(fromPos.ts0) && Number.isFinite(fromPos.s)
      ? safeAbsSOnRing(scratchFromPos, C)
      : 0;
  const ds =
    toPos && Number.isFinite(toPos.ts0) && Number.isFinite(toPos.s)
      ? deltaPosS(scratchFromPos, toPos, C)
      : 0;
  const safeDs = Number.isFinite(ds) ? ds : 0;
  const du = Number.isFinite(safeToU - safeFromU) ? safeToU - safeFromU : 0;

  const curAbsS = floorMod(safeFromS + safeDs * ease, C);
  const safeEye = Number.isFinite(eyeHeightM) ? eyeHeightM : TRANSIT_DEFAULT_EYE_HEIGHT_M;
  const startH = (Number.isFinite(fromSurfaceH) ? fromSurfaceH : 0) + safeEye;
  const endH = (Number.isFinite(toSurfaceH) ? toSurfaceH : 0) + safeEye;
  const clearance = isRimHop ? RIM_CAR_EYE_M : TUBE_CLEARANCE_M;
  const cruiseFromH = (Number.isFinite(fromVaultH) ? fromVaultH : startH - 20) + clearance;
  const cruiseToH = (Number.isFinite(toVaultH) ? toVaultH : endH - 20) + clearance;

  let curH: number;
  let dhDeriv = 0;
  if (f < DESCENT_FRAC) {
    const k = f / DESCENT_FRAC;
    curH = lerp(startH, cruiseFromH, smootherstep(k));
    dhDeriv = ((cruiseFromH - startH) * smootherstepDeriv(k)) / DESCENT_FRAC;
  } else if (f > ASCENT_START_FRAC) {
    const k = (f - ASCENT_START_FRAC) / (1 - ASCENT_START_FRAC);
    curH = lerp(cruiseToH, endH, smootherstep(k));
    dhDeriv = ((endH - cruiseToH) * smootherstepDeriv(k)) / (1 - ASCENT_START_FRAC);
  } else {
    const k = (f - DESCENT_FRAC) / (ASCENT_START_FRAC - DESCENT_FRAC);
    curH = lerp(cruiseFromH, cruiseToH, k);
    dhDeriv = (cruiseToH - cruiseFromH) / (ASCENT_START_FRAC - DESCENT_FRAC);
  }

  if (outPos && typeof outPos === 'object') {
    outPos.ts0 = 0;
    outPos.s = Number.isFinite(curAbsS) ? curAbsS : 0;
    outPos.u = Math.max(-halfW, Math.min(halfW, safeFromU + du * ease));
    outPos.h = Number.isFinite(curH) ? curH : 0;
    wrapPos(outPos, C);
  }

  const vS = safeDs * dEase;
  const vU = du * dEase;
  const horiz = Math.hypot(vS, vU);
  if (outLook && typeof outLook === 'object') {
    if (horiz > 1e-4) {
      outLook.yaw = wrapAngle(Math.atan2(vU, vS));
      outLook.pitch = clampPitch(Math.atan2(dhDeriv, horiz) * 0.65);
    } else {
      outLook.yaw = safeDs === 0 && du === 0 ? 0 : wrapAngle(Math.atan2(du, safeDs));
      outLook.pitch = clampPitch(0);
    }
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
 *
 * The light is the frame light (`frameLightAtInto`, `frameDayFractionAt`): with `cylinderSources`
 * (`?flags=cylinder-light-sources`) a closed cylinder that lists light sources is sampled from
 * its sources, so the brightness, band phase and crossing rate the transit-ride pass draws follow
 * the same light as the frame; every other ring, and every ring with the flag off, reads its scheme.
 */
export function sampleShadowFlickerInto(
  ring: RingSpec,
  absS_m: number,
  u: number,
  timeS: number,
  speedS_Mps: number,
  speedU_Mps: number,
  reducedMotion: boolean,
  cylinderSources: boolean,
  out: TransitFlickerSample,
): TransitFlickerSample {
  const target: TransitFlickerSample =
    out && typeof out === 'object'
      ? out
      : {
          sunVisible: 1,
          dayNightTransitionsPerS: 0,
          flickerHz: 0,
          bandPhase: 0,
          safePulseGain: 1,
          epilepsySafeClamped: false,
        };
  if (!ring || typeof ring !== 'object' || !ring.light || typeof ring.light !== 'object') {
    target.sunVisible = 1;
    target.dayNightTransitionsPerS = 0;
    target.flickerHz = 0;
    target.bandPhase = 0;
    target.safePulseGain = 1;
    target.epilepsySafeClamped = false;
    return target;
  }
  const C =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const safeS = Number.isFinite(absS_m) ? floorMod(absS_m, C) : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const safeT = Number.isFinite(timeS) ? timeS : 0;

  let sunVisible = 1;
  let bandPhase = 0;
  let probeSpanM = Math.max(1000, Math.min(250_000, C / 512));
  // Under a closed cylinder's own sources the scheme's shadow plates are not drawn, so their count sets neither the probe span nor the crossing cadence: the probes of the sources' light carry it.
  const platesCount =
    !(cylinderSources && hasCylinderLightSources(ring)) &&
    ring.light.kind === 'squares' &&
    ring.light.plates &&
    Number.isFinite(ring.light.plates.count) &&
    ring.light.plates.count > 0
      ? ring.light.plates.count
      : 0;
  if (platesCount > 0) {
    const cellM = C / platesCount;
    if (Number.isFinite(cellM) && cellM > 0) {
      probeSpanM = Math.max(500, cellM * 0.08);
    }
  } else {
    // Keep dayLengthS warm so probe periodicity aligns cleanly across orbital/artificial schemes.
    try {
      lightPeriodS(ring);
    } catch {
      // Ignore malformed lighting definitions.
    }
  }

  let dSunDs = 0;
  try {
    frameLightAtInto(ring, safeS, safeU, safeT, lightCenter, cylinderSources);
    sunVisible = clampUnit(lightCenter.sunVisible);
    bandPhase = clampUnit(frameDayFractionAt(ring, safeS, safeT, cylinderSources)) % 1;
    frameLightAtInto(
      ring,
      floorMod(safeS - probeSpanM, C),
      safeU,
      safeT,
      lightMinus,
      cylinderSources,
    );
    frameLightAtInto(
      ring,
      floorMod(safeS + probeSpanM, C),
      safeU,
      safeT,
      lightPlus,
      cylinderSources,
    );
    dSunDs =
      Math.abs(clampUnit(lightPlus.sunVisible) - clampUnit(lightMinus.sunVisible)) /
      (2 * probeSpanM);
  } catch {
    sunVisible = 1;
    bandPhase = 0;
    dSunDs = 0;
  }

  const safeVs = Number.isFinite(speedS_Mps) ? Math.abs(speedS_Mps) : 0;
  const safeVu = Number.isFinite(speedU_Mps) ? Math.abs(speedU_Mps) : 0;
  const totalVisualSpeed = Math.hypot(safeVs, safeVu);

  // Include shadow-square spatial cadence estimate when traveling across ringed square belts.
  let nominalSquareHz = 0;
  if (platesCount > 0) {
    const platePitchM = C / platesCount;
    // Full dark-light-dark cycle every `platePitchM`; two transitions per cycle.
    if (Number.isFinite(platePitchM) && platePitchM > 0) {
      nominalSquareHz = safeVs / platePitchM;
    }
  }

  const gradTransitionsPerS = dSunDs * totalVisualSpeed * 2;
  const dayNightTransitionsPerS = Math.max(gradTransitionsPerS, nominalSquareHz * 2);
  const flickerHz = dayNightTransitionsPerS * 0.5;
  const maxSafeHz = reducedMotion ? TRANSIT_WCAG_MAX_FLICKER_HZ * 0.5 : TRANSIT_WCAG_MAX_FLICKER_HZ;
  const clamped = Number.isFinite(flickerHz) && flickerHz > maxSafeHz && flickerHz > 0;

  target.sunVisible = sunVisible;
  target.dayNightTransitionsPerS = Number.isFinite(dayNightTransitionsPerS)
    ? dayNightTransitionsPerS
    : 0;
  target.flickerHz = Number.isFinite(flickerHz) ? flickerHz : 0;
  target.bandPhase = Number.isFinite(bandPhase) ? bandPhase : 0;
  target.safePulseGain = clamped ? maxSafeHz / flickerHz : 1;
  target.epilepsySafeClamped = clamped;
  return target;
}

/** Pure TypeScript batch trajectory evaluator matching `evalRideTrajectoryBatchWasmInto`. */
export function sampleCompressedRideTrajectoryTs(
  ring: Pick<RingSpec, 'circumferenceM' | 'widthM' | 'radiusM' | 'gravityG' | 'spinMps'>,
  fromPos: RingPos,
  toPos: RingPos,
  hopFracs: Float64Array,
  count: number,
  fromSurfaceH: number,
  toSurfaceH: number,
  fromVaultH: number,
  toVaultH: number,
  isRimHop: boolean,
  eyeHeightM: number,
  _hopDurS: number,
  out: TransitTrajectoryBuffers,
): void {
  const n = Math.min(count, hopFracs.length, out.ts0.length);
  const dir = computeTransitDirection(ring, fromPos, toPos);
  for (let i = 0; i < n; i++) {
    const f = hopFracs[i] ?? 0;
    sampleCompressedRidePoseTs(
      ring,
      fromPos,
      toPos,
      f,
      fromSurfaceH,
      toSurfaceH,
      fromVaultH,
      toVaultH,
      isRimHop,
      batchTempPos,
      batchTempLook,
      eyeHeightM,
    );
    const clampedF = clampUnit(f);
    const physSpeed = computePhysicalCarriageSpeedMps(
      ring,
      dir,
      isRimHop,
      batchTempPos.h,
      clampedF,
    );
    const effG = effectiveGravityG(ring, physSpeed, batchTempPos.h);
    out.ts0[i] = batchTempPos.ts0;
    out.s[i] = batchTempPos.s;
    out.u[i] = batchTempPos.u;
    out.h[i] = batchTempPos.h;
    out.yaw[i] = batchTempLook.yaw;
    out.pitch[i] = batchTempLook.pitch;
    out.physSpeedMps[i] = Number.isFinite(physSpeed) ? physSpeed : 0;
    out.effectiveG[i] = Number.isFinite(effG) ? effG : 0;
  }
}

/**
 * Evaluates a batch of compressed-ride trajectory samples (`<= 1024`) via WAT/WASM when active,
 * falling back seamlessly to `sampleCompressedRideTrajectoryTs`. Zero allocations.
 */
export function sampleCompressedRideTrajectory(
  ring: Pick<RingSpec, 'circumferenceM' | 'widthM' | 'radiusM' | 'gravityG' | 'spinMps'>,
  fromPos: RingPos,
  toPos: RingPos,
  hopFracs: Float64Array,
  count: number,
  fromSurfaceH: number,
  toSurfaceH: number,
  fromVaultH: number,
  toVaultH: number,
  isRimHop: boolean,
  eyeHeightM: number,
  hopDurS: number,
  out: TransitTrajectoryBuffers,
): void {
  if (
    evalRideTrajectoryBatchWasmInto(
      ring,
      fromPos,
      toPos,
      hopFracs,
      count,
      fromSurfaceH,
      toSurfaceH,
      fromVaultH,
      toVaultH,
      isRimHop,
      eyeHeightM,
      hopDurS,
      out,
    )
  ) {
    return;
  }
  sampleCompressedRideTrajectoryTs(
    ring,
    fromPos,
    toPos,
    hopFracs,
    count,
    fromSurfaceH,
    toSurfaceH,
    fromVaultH,
    toVaultH,
    isRimHop,
    eyeHeightM,
    hopDurS,
    out,
  );
}
