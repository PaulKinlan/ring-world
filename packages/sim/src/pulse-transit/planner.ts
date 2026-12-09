// Deterministic No Man's Sky Pulse-Drive & Great-Ring Orbital Chord-Jump Trajectory
// Planner (`packages/sim/src/pulse-transit/`): exact brachistochrone accel/cruise/flip/brake
// planning with Option B land-strip guard, Coriolis apparent-weight preview, thermal capacitor
// load modeling, and zero-allocation in-place stepping.
import { deltaPosS, floorMod } from '@arcward/core';
import { CYLINDER_G0_MPS2, cylinderRimSpeedMps } from '../cylinder-physics/physics.ts';
import {
  PULSE_TRANSIT_CYLINDER_CAP_MARGIN_FRAC,
  PULSE_TRANSIT_CYLINDER_CEILING_FRAC,
  PULSE_TRANSIT_DEFAULT_ACCEL_MPS2,
  PULSE_TRANSIT_DEFAULT_CRUISE_MPS,
  PULSE_TRANSIT_FLIP_DURATION_S,
  PULSE_TRANSIT_SOUND_SPEED_MPS,
  PULSE_TRANSIT_VACUUM_AIR_DENSITY,
  type PulseTransitMode,
  type PulseTransitPhase,
  type PulseTransitPlan,
  type PulseTransitRequest,
  type PulseTransitSpec,
  type PulseTransitState,
  type PulseTransitStepInput,
  type PulseTransitStepResult,
} from './types.ts';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function resolveBandPairCount(spec: PulseTransitSpec): number {
  if (spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/**
 * Checks whether `absSM` falls outside Option B interior land bands (`[0.12, 0.38]`) and snaps
 * cleanly onto the nearest interior land center/edge so starship landing stays clear of glass strips.
 */
function guardTargetAbsS(
  absSM: number,
  circumferenceM: number,
  bandPairs: number,
  enforce: boolean,
): { readonly snappedAbsSM: number; readonly guardApplied: boolean } {
  const wrapped = floorMod(absSM, circumferenceM);
  if (!enforce || bandPairs <= 0) {
    return { snappedAbsSM: wrapped, guardApplied: false };
  }
  const periodM = circumferenceM / bandPairs;
  const bandIdx = Math.floor(wrapped / periodM);
  const localPhase = floorMod(wrapped / periodM, 1);
  if (localPhase >= 0.12 && localPhase <= 0.38) {
    return { snappedAbsSM: wrapped, guardApplied: false };
  }
  const safePhase = localPhase < 0.12 ? 0.14 : localPhase <= 0.65 ? 0.36 : 0.14;
  const targetBand = localPhase > 0.65 ? bandIdx + 1 : bandIdx;
  return {
    snappedAbsSM: floorMod((targetBand + safePhase) * periodM, circumferenceM),
    guardApplied: true,
  };
}

/** Computes apparent radial gravity in `g` including spinward/antispinward motion. */
export function computeSpinApparentWeightG(
  radiusM: number,
  spinMps: number,
  signedSpinSpeedMps: number,
  isCylinder: boolean,
  altitudeM: number,
): number {
  if (!(radiusM > 0) || !(spinMps > 0)) return 1;
  const rRatio = isCylinder ? clamp(1 - altitudeM / radiusM, 0, 1) : 1;
  const localSpin = spinMps * (isCylinder ? rRatio : 1);
  const netTan = localSpin + signedSpinSpeedMps;
  const invR = 1 / radiusM;
  return Math.max(0, (netTan * netTan * invR) / CYLINDER_G0_MPS2);
}

/**
 * Plans a full brachistochrone Pulse-Drive or Great-Ring Orbital Chord-Jump trajectory across
 * Open Ringworlds, Great Ringworlds, or closed O'Neill Option B cylinders.
 */
export function planPulseTransit(
  spec: PulseTransitSpec,
  req: PulseTransitRequest,
): PulseTransitPlan {
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 128_000;
  const W = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM : 16_000;
  const R = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 20_371.8;
  const isCylinder = spec.ends === 'caps';
  const bandPairs = resolveBandPairCount(spec);
  const maxCeilingM = isCylinder ? R * PULSE_TRANSIT_CYLINDER_CEILING_FRAC : R * 0.6;
  const maxCapU = isCylinder ? W * PULSE_TRANSIT_CYLINDER_CAP_MARGIN_FRAC : W * 0.45;

  const startAbsSM = floorMod(finiteOr(req.startAbsSM, 0), C);
  const startUM = clamp(finiteOr(req.startUM, 0), -maxCapU, maxCapU);
  const startAltM = clamp(finiteOr(req.startAltM, 0), 0, maxCeilingM);

  const guarded = guardTargetAbsS(
    finiteOr(req.targetAbsSM, 0),
    C,
    bandPairs,
    req.enforceLandStripGuard !== false,
  );
  const targetAbsSM = guarded.snappedAbsSM;
  const targetUM = clamp(finiteOr(req.targetUM, 0), -maxCapU, maxCapU);
  const targetAltM = clamp(finiteOr(req.targetAltM, 0), 0, maxCeilingM);

  const deltaAbsSM = deltaPosS(
    { ts0: 0, s: startAbsSM, u: 0, h: 0 },
    { ts0: 0, s: targetAbsSM, u: 0, h: 0 },
    C,
  );
  const duM = targetUM - startUM;
  const dhM = targetAltM - startAltM;
  const surfaceDistanceM = Math.hypot(deltaAbsSM, duM, dhM);

  const arcAngleRad = clamp(Math.abs(deltaAbsSM) / R, 0, Math.PI);
  const allowChord = req.allowOrbitalChord !== false && !isCylinder && arcAngleRad > 0.08;
  const chordSpanS = allowChord ? 2 * R * Math.sin(arcAngleRad * 0.5) : Math.abs(deltaAbsSM);
  const transitDistanceM = allowChord ? Math.hypot(chordSpanS, duM, dhM) : surfaceDistanceM;
  const mode: PulseTransitMode = allowChord ? 'orbital-chord' : 'atmospheric-arc';
  const peakChordDipM = allowChord ? R * (1 - Math.cos(arcAngleRad * 0.5)) : 0;

  const maxAccelMps2 = Math.max(10, finiteOr(req.maxAccelMps2, PULSE_TRANSIT_DEFAULT_ACCEL_MPS2));
  const maxCruiseMps = Math.max(50, finiteOr(req.maxCruiseMps, PULSE_TRANSIT_DEFAULT_CRUISE_MPS));
  const airDensity = clamp(finiteOr(req.airDensity, 1), 0, 4);
  const speedOfSound = Math.max(60, finiteOr(req.speedOfSoundMps, PULSE_TRANSIT_SOUND_SPEED_MPS));

  let tAccelEndS = 0;
  let tCruiseEndS = 0;
  let tFlipStartS = 0;
  let tFlipEndS = 0;
  let totalDurationS = 0;
  let peakSpeedMps = 0;

  if (transitDistanceM > 1e-3) {
    const accelDistToMax = (maxCruiseMps * maxCruiseMps) / maxAccelMps2;
    if (transitDistanceM <= accelDistToMax) {
      // Triangle brachistochrone profile (continuous burn to midpoint, quick flip, symmetric brake).
      const halfBurnS = Math.sqrt(transitDistanceM / maxAccelMps2);
      const flipS = Math.min(PULSE_TRANSIT_FLIP_DURATION_S, halfBurnS * 0.25);
      peakSpeedMps = maxAccelMps2 * halfBurnS;
      tAccelEndS = halfBurnS;
      tCruiseEndS = halfBurnS;
      tFlipStartS = halfBurnS;
      tFlipEndS = halfBurnS + flipS;
      totalDurationS = halfBurnS * 2 + flipS;
    } else {
      // Trapezoidal accel -> cruise -> flip -> brake profile.
      const tAccelS = maxCruiseMps / maxAccelMps2;
      const dAccel = 0.5 * maxAccelMps2 * tAccelS * tAccelS;
      const dCruise = Math.max(0, transitDistanceM - 2 * dAccel);
      const tCruiseS = dCruise / maxCruiseMps;
      const flipS = PULSE_TRANSIT_FLIP_DURATION_S;
      peakSpeedMps = maxCruiseMps;
      tAccelEndS = tAccelS;
      tCruiseEndS = tAccelS + tCruiseS;
      tFlipStartS = tCruiseEndS;
      tFlipEndS = tFlipStartS + flipS;
      totalDurationS = tFlipEndS + tAccelS;
    }
  }

  const cruiseAltM = allowChord
    ? Math.max(startAltM, targetAltM) + Math.min(25_000, peakChordDipM * 0.05)
    : clamp(
        Math.max(startAltM, targetAltM) +
          Math.min(isCylinder ? R * 0.2 : 3_500, surfaceDistanceM * 0.06),
        0,
        maxCeilingM,
      );

  const spinVelocityMps = cylinderRimSpeedMps({
    radiusM: R,
    gravityG: finiteOr(spec.gravityG, 1),
    ...(spec.ends !== undefined ? { ends: spec.ends } : {}),
    ...(spec.spinMps !== undefined ? { spinMps: spec.spinMps } : {}),
    ...(spec.rotationS !== undefined ? { rotationS: spec.rotationS } : {}),
  });
  const signedSpinSpeedMps = deltaAbsSM >= 0 ? peakSpeedMps : -peakSpeedMps;
  const apparentWeightPeakG = computeSpinApparentWeightG(
    R,
    spinVelocityMps,
    signedSpinSpeedMps,
    isCylinder,
    (startAltM + targetAltM) * 0.5,
  );
  const omega = spinVelocityMps > 0 && R > 0 ? spinVelocityMps / R : 0;
  const coriolisDriftEstimateM =
    omega * Math.max(0, cruiseAltM - startAltM) * (tAccelEndS + (totalDurationS - tFlipEndS));

  const aeroHeatFactor =
    airDensity > PULSE_TRANSIT_VACUUM_AIR_DENSITY && !allowChord
      ? clamp(airDensity * (peakSpeedMps / (speedOfSound * 6)), 0, 1)
      : 0.12;
  const burnHeat = clamp((tAccelEndS / 12) * (0.25 + 0.75 * aeroHeatFactor), 0, 1);
  const peakMach = airDensity > PULSE_TRANSIT_VACUUM_AIR_DENSITY ? peakSpeedMps / speedOfSound : 0;

  return {
    mode,
    isCylinder,
    bandPairs,
    landStripGuardApplied: guarded.guardApplied,
    startAbsSM,
    startUM,
    startAltM,
    targetAbsSM,
    targetUM,
    targetAltM,
    deltaAbsSM,
    surfaceDistanceM,
    transitDistanceM,
    arcAngleRad,
    peakChordDipM,
    cruiseAltM,
    maxAccelMps2,
    peakSpeedMps,
    peakMach,
    tAccelEndS,
    tCruiseEndS,
    tFlipStartS,
    tFlipEndS,
    totalDurationS,
    spinVelocityMps,
    apparentWeightPeakG,
    coriolisDriftEstimateM,
    capacitorPeakLoad01: burnHeat,
    thermalWarning: burnHeat >= 0.85,
    circumferenceM: C,
    widthM: W,
    radiusM: R,
    maxCeilingM,
  };
}

/** Allocates initial mutable `PulseTransitState` once before running `stepPulseTransitInto`. */
export function createPulseTransitState(plan?: PulseTransitPlan): PulseTransitState {
  return {
    elapsedS: 0,
    phase: plan && plan.totalDurationS <= 0 ? 'arrived' : 'idle',
    absSM: plan ? plan.startAbsSM : 0,
    uM: plan ? plan.startUM : 0,
    altM: plan ? plan.startAltM : 0,
    speedMps: 0,
    capacitorLoad01: 0,
    progress01: plan && plan.totalDurationS <= 0 ? 1 : 0,
  };
}

/** Allocates reusable `PulseTransitStepResult` once for zero-allocation hot stepping. */
export function createPulseTransitStepResult(): PulseTransitStepResult {
  return {
    phase: 'idle',
    progress01: 0,
    absSM: 0,
    uM: 0,
    altM: 0,
    speedMps: 0,
    machNumber: 0,
    etaRemainingS: 0,
    apparentWeightG: 1,
    coriolisDriftM: 0,
    capacitorLoad01: 0,
    shakeScale: 0,
    arrived: false,
  };
}

function evalPhaseAndKinematics(
  plan: PulseTransitPlan,
  elapsedS: number,
): { readonly phase: PulseTransitPhase; readonly speedMps: number; readonly progress01: number } {
  const totalS = plan.totalDurationS;
  if (!(totalS > 0) || elapsedS >= totalS) {
    return { phase: 'arrived', speedMps: 0, progress01: 1 };
  }
  if (elapsedS <= 0) {
    return { phase: 'idle', speedMps: 0, progress01: 0 };
  }

  const a = plan.maxAccelMps2;
  const tAcc = plan.tAccelEndS;
  const tCrEnd = plan.tCruiseEndS;
  const tFlEnd = plan.tFlipEndS;

  const dAcc = 0.5 * a * tAcc * tAcc;
  const dCruise = Math.max(0, (tCrEnd - tAcc) * plan.peakSpeedMps);
  const totalMove = Math.max(1e-6, dAcc * 2 + dCruise);

  if (elapsedS < tAcc) {
    const d = 0.5 * a * elapsedS * elapsedS;
    return {
      phase: 'accel',
      speedMps: Math.min(plan.peakSpeedMps, a * elapsedS),
      progress01: clamp(d / totalMove, 0, 1),
    };
  }
  if (elapsedS < tCrEnd) {
    const d = dAcc + (elapsedS - tAcc) * plan.peakSpeedMps;
    return {
      phase: 'cruise',
      speedMps: plan.peakSpeedMps,
      progress01: clamp(d / totalMove, 0, 1),
    };
  }
  if (elapsedS < tFlEnd) {
    const d = dAcc + dCruise;
    return {
      phase: 'flip',
      speedMps: plan.peakSpeedMps * 0.92,
      progress01: clamp(d / totalMove, 0, 1),
    };
  }

  const brakeElapsed = Math.max(0, elapsedS - tFlEnd);
  const brakeRemain = Math.max(0, totalS - elapsedS);
  const dBraked = plan.peakSpeedMps * brakeElapsed - 0.5 * a * brakeElapsed * brakeElapsed;
  const d = dAcc + dCruise + Math.max(0, dBraked);
  return {
    phase: 'brake',
    speedMps: Math.max(0, a * brakeRemain),
    progress01: clamp(d / totalMove, 0, 1),
  };
}

/**
 * Advances `state` along `plan` by `dtS` seconds and writes telemetry in-place into `out` with
 * zero heap allocations.
 */
export function stepPulseTransitInto(
  plan: PulseTransitPlan,
  state: PulseTransitState,
  dtS: number,
  input: Readonly<PulseTransitStepInput>,
  out: PulseTransitStepResult,
): PulseTransitStepResult {
  const safeDt = clamp(finiteOr(dtS, 0), 0, 5);
  const airDensity = clamp(finiteOr(input.airDensity, 1), 0, 4);
  const soundSpeed = Math.max(60, finiteOr(input.speedOfSoundMps, PULSE_TRANSIT_SOUND_SPEED_MPS));
  const reducedMotion = Boolean(input.reducedMotion);

  state.elapsedS = Math.max(0, finiteOr(state.elapsedS, 0) + safeDt);
  const { phase, speedMps, progress01 } = evalPhaseAndKinematics(plan, state.elapsedS);

  const absSM = floorMod(plan.startAbsSM + plan.deltaAbsSM * progress01, plan.circumferenceM);
  const uM = plan.startUM + (plan.targetUM - plan.startUM) * progress01;
  const baseAlt = plan.startAltM + (plan.targetAltM - plan.startAltM) * progress01;
  const arcBell = Math.sin(Math.PI * progress01);
  const altM = clamp(
    baseAlt + Math.max(0, plan.cruiseAltM - Math.max(plan.startAltM, plan.targetAltM)) * arcBell,
    0,
    plan.maxCeilingM,
  );

  const signedSpeed = plan.deltaAbsSM >= 0 ? speedMps : -speedMps;
  const apparentWeightG = computeSpinApparentWeightG(
    plan.radiusM,
    plan.spinVelocityMps,
    signedSpeed,
    plan.isCylinder,
    altM,
  );
  const coriolisDriftM = plan.coriolisDriftEstimateM * arcBell;
  const targetLoad =
    phase === 'accel' || phase === 'brake'
      ? plan.capacitorPeakLoad01
      : phase === 'cruise' || phase === 'flip'
        ? plan.capacitorPeakLoad01 * 0.45
        : 0;
  const loadAlpha = clamp(safeDt * 2.5, 0, 1);
  state.capacitorLoad01 = clamp(
    state.capacitorLoad01 + (targetLoad - state.capacitorLoad01) * loadAlpha,
    0,
    1,
  );

  const machNumber = airDensity > PULSE_TRANSIT_VACUUM_AIR_DENSITY ? speedMps / soundSpeed : 0;
  const etaRemainingS = Math.max(0, plan.totalDurationS - state.elapsedS);
  const arrived = phase === 'arrived';

  state.phase = phase;
  state.absSM = absSM;
  state.uM = uM;
  state.altM = altM;
  state.speedMps = speedMps;
  state.progress01 = progress01;

  out.phase = phase;
  out.progress01 = progress01;
  out.absSM = absSM;
  out.uM = uM;
  out.altM = altM;
  out.speedMps = speedMps;
  out.machNumber = machNumber;
  out.etaRemainingS = etaRemainingS;
  out.apparentWeightG = apparentWeightG;
  out.coriolisDriftM = coriolisDriftM;
  out.capacitorLoad01 = state.capacitorLoad01;
  out.shakeScale = reducedMotion
    ? 0
    : phase === 'flip'
      ? 0.45
      : phase === 'accel' || phase === 'brake'
        ? clamp(machNumber * 0.15, 0, 1)
        : 0;
  out.arrived = arrived;
  return out;
}
