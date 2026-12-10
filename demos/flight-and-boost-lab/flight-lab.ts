import { clamp, dcos, dexp, dsin, dsqrt } from '../../packages/detmath/src/index.ts';

export type LabProfileId = 'walk' | 'flycycle' | 'ship';
export type LabRingId = 'great' | 'small' | 'bishop';
export type LabDirection = 'spinward' | 'antispinward';
export type LabEnvelopeStatus = 'stall' | 'nominal' | 'boost' | 'overspeed';
export type TrialMedal = 'gold' | 'silver' | 'bronze' | 'none';

export interface FlightLabInput {
  readonly profileId: LabProfileId;
  readonly ringId: LabRingId;
  readonly direction: LabDirection;
  readonly boosting: boolean;
  readonly throttlePct: number;
  readonly altitudeM: number;
}

export interface FlightLabProfileData {
  readonly id: LabProfileId;
  readonly label: string;
  readonly stallMps: number;
  readonly cruiseMps: number;
  readonly boostPeakMps: number;
  readonly overspeedMps: number;
  readonly boostDrainPerS: number;
  readonly boostRechargePerS: number;
}

export interface FlightLabRingData {
  readonly id: LabRingId;
  readonly label: string;
  readonly radiusM: number;
  readonly gravityG: number;
  readonly courseTitle: string;
  readonly courseDistanceM: number;
  readonly goldS: number;
  readonly silverS: number;
  readonly bronzeS: number;
}

export interface FlightLabTracePoint {
  readonly altitudeM: number;
  readonly soundSpeedMps: number;
  readonly airDensity01: number;
  readonly effectiveG: number;
}

export interface FlightLabEvaluation {
  readonly profileId: LabProfileId;
  readonly profileLabel: string;
  readonly ringId: LabRingId;
  readonly ringLabel: string;
  readonly direction: LabDirection;
  readonly boosting: boolean;
  readonly altitudeM: number;
  readonly speedMps: number;
  readonly speedKph: number;
  readonly soundSpeedMps: number;
  readonly mach: number;
  readonly scaleHeightM: number;
  readonly airDensity01: number;
  readonly status: LabEnvelopeStatus;
  readonly spinVelocityMps: number;
  readonly omegaRadPerS: number;
  readonly effectiveG: number;
  readonly deltaCentrifugalG: number;
  readonly coriolisSpinwardMps2: number;
  readonly wingtipIntensity01: number;
  readonly machShockActive: boolean;
  readonly boostBurnDurationS: number;
  readonly boostRechargeS: number;
  readonly courseTitle: string;
  readonly courseDistanceM: number;
  readonly projectedSplitS: number;
  readonly projectedMedal: TrialMedal;
  readonly trace: readonly FlightLabTracePoint[];
}

const EARTH_G0_MPS2 = 9.80665;
const EARTH_SCALE_HEIGHT_M = 8500;
const SEA_LEVEL_SOUND_MPS = 340.3;
const STRATO_SOUND_MPS = 295.0;
const STRATO_ALT_M = 11_000;
const SLIPSTREAM_MIN_SPEED_MPS = 1.5;
const MACH_SHOCK_THRESHOLD = 0.88;
const TRACE_STEPS = 24;
const MAX_ALTITUDE_M = 18_000;

export const FLIGHT_LAB_PROFILES: Record<LabProfileId, FlightLabProfileData> = {
  walk: {
    id: 'walk',
    label: 'Foot / Suit',
    stallMps: 0,
    cruiseMps: 18,
    boostPeakMps: 52,
    overspeedMps: 85,
    boostDrainPerS: 0.35,
    boostRechargePerS: 0.22,
  },
  flycycle: {
    id: 'flycycle',
    label: 'Arcward Flycycle',
    stallMps: 18,
    cruiseMps: 145,
    boostPeakMps: 310,
    overspeedMps: 380,
    boostDrainPerS: 0.28,
    boostRechargePerS: 0.18,
  },
  ship: {
    id: 'ship',
    label: 'Pulse-Boost Ship',
    stallMps: 32,
    cruiseMps: 480,
    boostPeakMps: 1160,
    overspeedMps: 1400,
    boostDrainPerS: 0.22,
    boostRechargePerS: 0.2,
  },
};

export const FLIGHT_LAB_RINGS: Record<LabRingId, FlightLabRingData> = {
  great: {
    id: 'great',
    label: 'Great Ring (153M km)',
    radiusM: 153_000_000_000,
    gravityG: 1,
    courseTitle: 'Spill-Mountain Rim Run',
    courseDistanceM: 42_000,
    goldS: 42,
    silverS: 56,
    bronzeS: 75,
  },
  small: {
    id: 'small',
    label: 'Small Ring (5,000 km)',
    radiusM: 5_000_000,
    gravityG: 1,
    courseTitle: 'Arch-Shadow Canyon Slalom',
    courseDistanceM: 18_500,
    goldS: 34,
    silverS: 45,
    bronzeS: 62,
  },
  bishop: {
    id: 'bishop',
    label: 'Bishop Ring (1,000 km)',
    radiusM: 1_000_000,
    gravityG: 1,
    courseTitle: 'Supersonic Chord Sprint',
    courseDistanceM: 28_000,
    goldS: 28,
    silverS: 38,
    bronzeS: 52,
  },
};

export function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function resolveProfile(rawId: unknown): FlightLabProfileData {
  if (typeof rawId === 'string' && Object.hasOwn(FLIGHT_LAB_PROFILES, rawId)) {
    return FLIGHT_LAB_PROFILES[rawId as LabProfileId];
  }
  return FLIGHT_LAB_PROFILES.flycycle;
}

function resolveRing(rawId: unknown): FlightLabRingData {
  if (typeof rawId === 'string' && Object.hasOwn(FLIGHT_LAB_RINGS, rawId)) {
    return FLIGHT_LAB_RINGS[rawId as LabRingId];
  }
  return FLIGHT_LAB_RINGS.bishop;
}

/** Computes atmospheric scale height `H = 8500 / g`, local speed of sound, and density ratio. */
export function computeAtmosphereAt(
  altitudeM: number,
  gravityG: number,
): {
  readonly scaleHeightM: number;
  readonly soundSpeedMps: number;
  readonly airDensity01: number;
} {
  const safeAltM = clamp(finiteOr(altitudeM, 0), 0, MAX_ALTITUDE_M);
  const safeG = clamp(finiteOr(gravityG, 1), 0.05, 15);
  const scaleHeightM = normZero(EARTH_SCALE_HEIGHT_M / safeG);
  const tropoFrac = clamp(safeAltM / STRATO_ALT_M, 0, 1);
  const soundSpeedMps = normZero(
    SEA_LEVEL_SOUND_MPS + (STRATO_SOUND_MPS - SEA_LEVEL_SOUND_MPS) * tropoFrac,
  );
  const airDensity01 = normZero(clamp(dexp(-safeAltM / scaleHeightM), 0, 1));
  return { scaleHeightM, soundSpeedMps, airDensity01 };
}

/** Computes Rule-7 spin kinematics, effective gravity, and `2 * omega * v_spinward` Coriolis term. */
export function computeCoriolisGravity(
  radiusM: number,
  gravityG: number,
  spinwardVelMps: number,
): {
  readonly spinVelocityMps: number;
  readonly omegaRadPerS: number;
  readonly effectiveG: number;
  readonly deltaCentrifugalG: number;
  readonly coriolisSpinwardMps2: number;
} {
  const safeR = Math.max(1000, finiteOr(radiusM, 1_000_000));
  const safeG = clamp(finiteOr(gravityG, 1), 0.05, 15);
  const safeVel = finiteOr(spinwardVelMps, 0);
  const gMs2 = safeG * EARTH_G0_MPS2;
  const spinVelocityMps = normZero(dsqrt(gMs2 * safeR));
  const omegaRadPerS = normZero(spinVelocityMps / safeR);
  const vTotal = spinVelocityMps + safeVel;
  const effectiveG = normZero((vTotal * vTotal) / (safeR * EARTH_G0_MPS2));
  const deltaCentrifugalG = normZero(effectiveG - safeG);
  const coriolisSpinwardMps2 = normZero(2 * omegaRadPerS * safeVel);
  return {
    spinVelocityMps,
    omegaRadPerS,
    effectiveG,
    deltaCentrifugalG,
    coriolisSpinwardMps2,
  };
}

function gradeMedal(splitS: number, ring: FlightLabRingData): TrialMedal {
  if (!Number.isFinite(splitS) || splitS <= 0) return 'none';
  if (splitS <= ring.goldS) return 'gold';
  if (splitS <= ring.silverS) return 'silver';
  if (splitS <= ring.bronzeS) return 'bronze';
  return 'none';
}

/** Evaluates full Walk/Flycycle/Ship telemetry, Mach slipstream shock, and trial split projection. */
export function evaluateFlightLab(input: FlightLabInput): FlightLabEvaluation {
  const safeInput = isPlainRecord(input) ? input : {};
  const profile = resolveProfile(ownProp(safeInput, 'profileId'));
  const ring = resolveRing(ownProp(safeInput, 'ringId'));
  const rawDir = ownProp(safeInput, 'direction');
  const direction: LabDirection = rawDir === 'antispinward' ? 'antispinward' : 'spinward';
  const sign = direction === 'spinward' ? 1 : -1;
  const boosting = ownProp(safeInput, 'boosting') === true;

  const throttlePct = clamp(finiteOr(ownProp(safeInput, 'throttlePct'), 100), 10, 125);
  const throttleFrac = throttlePct / 100;
  const altitudeM = clamp(finiteOr(ownProp(safeInput, 'altitudeM'), 1200), 0, MAX_ALTITUDE_M);

  // Subtle deterministic trim coupling via detmath trig so speed & attitude stay monotonic.
  const trimAngle = throttleFrac * 0.2;
  const trimGain = clamp(dcos(trimAngle) + 0.04 * dsin(trimAngle), 0.92, 1.05);
  const basePeak = boosting ? profile.boostPeakMps : profile.cruiseMps;
  const speedMps = normZero(basePeak * throttleFrac * trimGain);
  const speedKph = normZero(speedMps * 3.6);

  const atmo = computeAtmosphereAt(altitudeM, ring.gravityG);
  const mach = normZero(speedMps / Math.max(1, atmo.soundSpeedMps));

  let status: LabEnvelopeStatus = 'nominal';
  if (speedMps < profile.stallMps) status = 'stall';
  else if (speedMps >= profile.overspeedMps) status = 'overspeed';
  else if (boosting || speedMps > profile.cruiseMps * 1.05) status = 'boost';

  const coriolis = computeCoriolisGravity(ring.radiusM, ring.gravityG, sign * speedMps);
  const wingtipIntensity01 =
    speedMps <= SLIPSTREAM_MIN_SPEED_MPS
      ? 0
      : normZero(clamp((speedMps - SLIPSTREAM_MIN_SPEED_MPS) / 220, 0, 1) * atmo.airDensity01);
  const machShockActive = mach >= MACH_SHOCK_THRESHOLD && atmo.airDensity01 >= 0.05;

  const boostBurnDurationS = normZero(1 / Math.max(0.05, profile.boostDrainPerS));
  const boostRechargeS = normZero(1 / Math.max(0.05, profile.boostRechargePerS));

  // Course split mixes cruise & boost-duty effective average speed across the stage.
  const boostDuty = boosting ? boostBurnDurationS / (boostBurnDurationS + boostRechargeS) : 0;
  const stageCruiseSpeed = Math.max(5, profile.cruiseMps * throttleFrac);
  const stageAvgSpeed = stageCruiseSpeed + (speedMps - stageCruiseSpeed) * boostDuty;
  const projectedSplitS = normZero(ring.courseDistanceM / Math.max(1, stageAvgSpeed));
  const projectedMedal = gradeMedal(projectedSplitS, ring);

  const trace: FlightLabTracePoint[] = [];
  for (let i = 0; i < TRACE_STEPS; i += 1) {
    const alt = normZero((i / (TRACE_STEPS - 1)) * MAX_ALTITUDE_M);
    const ptAtmo = computeAtmosphereAt(alt, ring.gravityG);
    const effectiveR = Math.max(1000, ring.radiusM - alt);
    const ptGrav = computeCoriolisGravity(effectiveR, ring.gravityG, sign * speedMps);
    trace.push({
      altitudeM: alt,
      soundSpeedMps: ptAtmo.soundSpeedMps,
      airDensity01: ptAtmo.airDensity01,
      effectiveG: ptGrav.effectiveG,
    });
  }

  return {
    profileId: profile.id,
    profileLabel: profile.label,
    ringId: ring.id,
    ringLabel: ring.label,
    direction,
    boosting,
    altitudeM,
    speedMps,
    speedKph,
    soundSpeedMps: atmo.soundSpeedMps,
    mach,
    scaleHeightM: atmo.scaleHeightM,
    airDensity01: atmo.airDensity01,
    status,
    spinVelocityMps: coriolis.spinVelocityMps,
    omegaRadPerS: coriolis.omegaRadPerS,
    effectiveG: coriolis.effectiveG,
    deltaCentrifugalG: coriolis.deltaCentrifugalG,
    coriolisSpinwardMps2: coriolis.coriolisSpinwardMps2,
    wingtipIntensity01,
    machShockActive,
    boostBurnDurationS,
    boostRechargeS,
    courseTitle: ring.courseTitle,
    courseDistanceM: ring.courseDistanceM,
    projectedSplitS,
    projectedMedal,
    trace,
  };
}
