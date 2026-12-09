// Pure deterministic high-speed craft overdrive, thermal cooling, sonic-cone telemetry,
// aerobatic maneuvers (barrel-roll evade, high-G split-S, thermal slingshot), and
// boost-gate / canyon-skim chain combo physics.
// Zero Math.random, zero Date.now, zero wall-clock reads, zero per-tick allocations in `*Into`.
import { deltaPosS, type RingPos } from '@arcward/core';
import {
  type BoostGatePassCheck,
  type BoostGateTarget,
  CANYON_SKIM_MAX_AGL_M,
  CANYON_SKIM_MIN_SPEED_MPS,
  CRAFT_MANEUVER_PROFILES,
  type CraftManeuverInput,
  type CraftManeuverProfile,
  type CraftManeuverState,
  type CraftManeuverStepOutput,
  MANEUVER_COMBO_MAX_MULTIPLIER,
  MAX_MANEUVER_DT_S,
  type ManeuverComboEventKind,
  type ManeuverCraftTier,
  type OverdriveTier,
  REDUCED_MOTION_MANEUVER_ROLL_RAD,
  type ResetManeuverStateOptions,
  SEA_LEVEL_SPEED_OF_SOUND_MPS,
  SONIC_CONE_MAX_SIN_ALPHA,
  SONIC_CONE_MIN_AIR_DENSITY,
  SONIC_CONE_MIN_MACH,
  SONIC_CONE_MIN_SIN_ALPHA,
  type SonicConeTelemetry,
  type SplitSTurnOptions,
  TROPOPAUSE_SPEED_OF_SOUND_MPS,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
const SHOCK_PULSE_DECAY_PER_S = 3.2;
const VACUUM_AIR_THRESHOLD = 0.05;
const VACUUM_BOOST_DRAIN_SCALE = 0.65;
const GATE_RETRIGGER_LOCKOUT_S = 1.5;
const GATE_MAX_SEGMENT_M = 2_500;
const BARREL_ROLL_MIN_COMBO_SPEED_MPS = 20;

function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

function safeFinite(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return cleanZero(fallback);
  return cleanZero(value);
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return cleanZero(lo);
  return cleanZero(Math.min(Math.max(value, lo), hi));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!(edge1 > edge0)) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return cleanZero(t * t * (3 - 2 * t));
}

function sanitizeTier(tier: unknown): ManeuverCraftTier {
  return tier === 'flycycle' ? 'flycycle' : 'ship';
}

/** Returns the immutable tuning profile for `'flycycle'` or `'ship'`. */
export function getCraftManeuverProfile(tier: ManeuverCraftTier): CraftManeuverProfile {
  return CRAFT_MANEUVER_PROFILES[sanitizeTier(tier)];
}

/**
 * Local atmospheric speed of sound using an ISA tropospheric temperature lapse
 * (`288.15 K` at datum cooling `-6.5 K/km` down to `216.65 K` at `>= 11 km`).
 */
export function computeLocalSpeedOfSoundMps(altitudeM: number): number {
  const h = Math.max(0, safeFinite(altitudeM, 0));
  const tempK = Math.max(216.65, 288.15 - 0.0065 * h);
  const c = SEA_LEVEL_SPEED_OF_SOUND_MPS * Math.sqrt(tempK / 288.15);
  return cleanZero(Math.max(TROPOPAUSE_SPEED_OF_SOUND_MPS, c));
}

/**
 * Thermal cooling rate (1/s) accounting for altitude-dependent cool-air convection
 * (fastest in crisp upper-troposphere air), vacuum radiative dissipation floor, and
 * active thermal louver venting during overheat lockout.
 */
export function computeCoolingRatePerS(
  profile: CraftManeuverProfile,
  altitudeM: number,
  airDensity: number,
  overheated: boolean,
): number {
  const h = Math.max(0, safeFinite(altitudeM, 0));
  const rho = clamp(airDensity, 0, 2);
  const convectiveFactor = clamp(rho / 0.25, 0, 1);
  const coolAirFactor = clamp(h / 11_000, 0, 1);
  const ambient =
    profile.vacuumRadiativeCoolRatePerS +
    (profile.baseCoolRatePerS -
      profile.vacuumRadiativeCoolRatePerS +
      profile.highAltitudeCoolBonusPerS * coolAirFactor) *
      convectiveFactor;
  if (!overheated) return cleanZero(ambient);
  return cleanZero(
    Math.max(ambient, profile.overheatVentRatePerS) +
      0.35 * profile.highAltitudeCoolBonusPerS * coolAirFactor * convectiveFactor,
  );
}

function fillSonicConeTelemetry(
  safeSpeed: number,
  localC: number,
  safeRho: number,
  safeShock: number,
  overdriveTier: OverdriveTier,
  out: SonicConeTelemetry,
): SonicConeTelemetry {
  const machRatio = cleanZero(safeSpeed / localC);
  const inAtmosphere = safeRho > SONIC_CONE_MIN_AIR_DENSITY;

  let coneHalfAngleRad = 0;
  let condensationAlpha = 0;
  if (inAtmosphere && machRatio >= SONIC_CONE_MIN_MACH) {
    const sinAlpha = clamp(
      1 / Math.max(machRatio, 1e-6),
      SONIC_CONE_MIN_SIN_ALPHA,
      SONIC_CONE_MAX_SIN_ALPHA,
    );
    coneHalfAngleRad = cleanZero(Math.asin(sinAlpha));
    const transonicRamp = smoothstep(SONIC_CONE_MIN_MACH, 1.02, machRatio);
    const hypersonicThin = 1 - 0.55 * smoothstep(2.2, 4.5, machRatio);
    const atmoScale = clamp(safeRho, 0, 1);
    condensationAlpha = clamp(
      (transonicRamp * hypersonicThin * 0.85 + safeShock * 0.35) * atmoScale,
      0,
      1,
    );
  }

  out.machRatio = machRatio;
  out.coneHalfAngleRad = coneHalfAngleRad;
  out.shockPulse = safeShock;
  out.overdriveTier = overdriveTier;
  out.condensationAlpha = condensationAlpha;
  out.localSpeedOfSoundMps = localC;
  return out;
}

/**
 * Populates a reusable `SonicConeTelemetry` struct in place (zero allocations).
 * `coneHalfAngleRad` and `condensationAlpha` are strictly `0` in vacuum (`airDensity <= 0.02`)
 * or subsonic flight (`machRatio < 0.85`).
 */
export function computeSonicConeTelemetryInto(
  speedMps: number,
  altitudeM: number,
  airDensity: number,
  shockPulse: number,
  overdriveTier: OverdriveTier,
  out: SonicConeTelemetry,
): SonicConeTelemetry {
  return fillSonicConeTelemetry(
    Math.max(0, safeFinite(speedMps, 0)),
    computeLocalSpeedOfSoundMps(altitudeM),
    clamp(airDensity, 0, 2),
    clamp(shockPulse, 0, 1),
    overdriveTier,
    out,
  );
}

/** Allocates and returns a `SonicConeTelemetry` snapshot. */
export function computeSonicConeTelemetry(
  speedMps: number,
  altitudeM: number,
  airDensity: number,
  shockPulse = 0,
  overdriveTier: OverdriveTier = 0,
): SonicConeTelemetry {
  const out: SonicConeTelemetry = {
    machRatio: 0,
    coneHalfAngleRad: 0,
    shockPulse: 0,
    overdriveTier: 0,
    condensationAlpha: 0,
    localSpeedOfSoundMps: SEA_LEVEL_SPEED_OF_SOUND_MPS,
  };
  return computeSonicConeTelemetryInto(
    speedMps,
    altitudeM,
    airDensity,
    shockPulse,
    overdriveTier,
    out,
  );
}

/** Allocates a fresh `CraftManeuverState` initialised for `tier` (`'flycycle' | 'ship'`). */
export function createCraftManeuverState(tier: ManeuverCraftTier = 'ship'): CraftManeuverState {
  const safeT = sanitizeTier(tier);
  const profile = CRAFT_MANEUVER_PROFILES[safeT];
  return {
    tier: safeT,
    overdrive: {
      heat: 0,
      energy: 1,
      overheated: false,
      boostDepleted: false,
      ventProgress: 0,
      pulseRemainingS: 0,
      pulsePeakImpulseMps: 0,
      pulseTotalDurationS: 0,
      pulseCooldownS: 0,
      rechargeDelayS: 0,
      boostEffective: false,
      overdriveTier: 0,
      prevMachRatio: 0,
    },
    aerobatic: {
      activeKind: 'none',
      direction: 0,
      elapsedS: 0,
      durationS: 0,
      rollRateRadS: 0,
      rollAngleRad: 0,
      pitchPullRateRadS: 0,
      yawFlipProgress: 0,
      gLoad: 1,
      evadeActive: false,
      crosswindShed: 0,
      lateralDodgeMps: 0,
      slingshotActiveS: 0,
      slingshotTotalDurationS: 0,
      slingshotPeakBurstMps: 0,
      barrelCooldownS: 0,
      splitSCooldownS: 0,
      slingshotCooldownS: 0,
    },
    combo: {
      multiplier: 1,
      chainCount: 0,
      comboTimerS: 0,
      comboMaxDurationS: profile.comboDecayDurationS,
      score: 0,
      chainScore: 0,
      bestScore: 0,
      bestChainScore: 0,
      bestComboMultiplier: 1,
      canyonSkimTimeS: 0,
      canyonSkimAccumulatorS: 0,
      canyonSkimming: false,
      lastEventKind: null,
      lastGateId: -1,
      lastGatePassTimeS: Number.NEGATIVE_INFINITY,
      totalGatesCleared: 0,
      totalSlingshots: 0,
      totalBarrelEvades: 0,
      totalSplitSTurns: 0,
    },
    sonic: {
      machRatio: 0,
      coneHalfAngleRad: 0,
      shockPulse: 0,
      overdriveTier: 0,
      condensationAlpha: 0,
      localSpeedOfSoundMps: SEA_LEVEL_SPEED_OF_SOUND_MPS,
    },
    totalTimeS: 0,
  };
}

/** Resets runtime overdrive, maneuver, and active combo state in place. */
export function resetCraftManeuverState(
  state: CraftManeuverState,
  options?: ResetManeuverStateOptions,
): void {
  const preserveBest = options?.preserveBest !== false;
  const profile = getCraftManeuverProfile(state.tier);
  state.tier = profile.tier;
  state.totalTimeS = 0;

  const od = state.overdrive;
  od.heat = 0;
  od.energy = 1;
  od.overheated = false;
  od.boostDepleted = false;
  od.ventProgress = 0;
  od.pulseRemainingS = 0;
  od.pulsePeakImpulseMps = 0;
  od.pulseTotalDurationS = 0;
  od.pulseCooldownS = 0;
  od.rechargeDelayS = 0;
  od.boostEffective = false;
  od.overdriveTier = 0;
  od.prevMachRatio = 0;

  const ab = state.aerobatic;
  ab.activeKind = 'none';
  ab.direction = 0;
  ab.elapsedS = 0;
  ab.durationS = 0;
  ab.rollRateRadS = 0;
  ab.rollAngleRad = 0;
  ab.pitchPullRateRadS = 0;
  ab.yawFlipProgress = 0;
  ab.gLoad = 1;
  ab.evadeActive = false;
  ab.crosswindShed = 0;
  ab.lateralDodgeMps = 0;
  ab.slingshotActiveS = 0;
  ab.slingshotTotalDurationS = 0;
  ab.slingshotPeakBurstMps = 0;
  ab.barrelCooldownS = 0;
  ab.splitSCooldownS = 0;
  ab.slingshotCooldownS = 0;

  const cb = state.combo;
  cb.multiplier = 1;
  cb.chainCount = 0;
  cb.comboTimerS = 0;
  cb.comboMaxDurationS = profile.comboDecayDurationS;
  cb.score = 0;
  cb.chainScore = 0;
  if (!preserveBest) {
    cb.bestScore = 0;
    cb.bestChainScore = 0;
    cb.bestComboMultiplier = 1;
  }
  cb.canyonSkimTimeS = 0;
  cb.canyonSkimAccumulatorS = 0;
  cb.canyonSkimming = false;
  cb.lastEventKind = null;
  cb.lastGateId = -1;
  cb.lastGatePassTimeS = Number.NEGATIVE_INFINITY;
  cb.totalGatesCleared = 0;
  cb.totalSlingshots = 0;
  cb.totalBarrelEvades = 0;
  cb.totalSplitSTurns = 0;

  const sn = state.sonic;
  sn.machRatio = 0;
  sn.coneHalfAngleRad = 0;
  sn.shockPulse = 0;
  sn.overdriveTier = 0;
  sn.condensationAlpha = 0;
  sn.localSpeedOfSoundMps = SEA_LEVEL_SPEED_OF_SOUND_MPS;
}

/** Allocates a reusable `CraftManeuverStepOutput` scratch struct for zero-alloc stepping. */
export function createManeuverStepOutput(): CraftManeuverStepOutput {
  return {
    overdriveTier: 0,
    overheated: false,
    boostEffective: false,
    speedMultiplier: 1,
    bonusForwardSpeedMps: 0,
    lateralDodgeMps: 0,
    rollRateRadS: 0,
    rollAngleRad: 0,
    pitchPullRateRadS: 0,
    yawFlipProgress: 0,
    gLoad: 1,
    evadeActive: false,
    crosswindShed: 0,
    slingshotTriggered: false,
    sonicBoomTriggered: false,
    comboEvent: null,
    comboMultiplier: 1,
    comboScore: 0,
    machRatio: 0,
    coneHalfAngleRad: 0,
    shockPulse: 0,
    condensationAlpha: 0,
  };
}

function basePointsForComboEvent(kind: ManeuverComboEventKind, accuracy: number): number {
  switch (kind) {
    case 'boost-gate':
      return 250 + Math.round(100 * clamp(accuracy, 0, 1));
    case 'thermal-slingshot':
      return 200;
    case 'split-s-turn':
      return 180;
    case 'barrel-evade':
      return 150;
    case 'canyon-skim':
      return 120;
  }
}

function awardComboEvent(
  state: CraftManeuverState,
  profile: CraftManeuverProfile,
  kind: ManeuverComboEventKind,
  accuracy: number,
): void {
  const cb = state.combo;
  cb.chainCount += 1;
  cb.multiplier = Math.min(MANEUVER_COMBO_MAX_MULTIPLIER, Math.max(1, cb.chainCount));
  cb.comboTimerS = profile.comboDecayDurationS;
  cb.comboMaxDurationS = profile.comboDecayDurationS;

  const awarded = Math.round(basePointsForComboEvent(kind, accuracy) * cb.multiplier);
  cb.score += awarded;
  cb.chainScore += awarded;
  if (cb.score > cb.bestScore) cb.bestScore = cb.score;
  if (cb.chainScore > cb.bestChainScore) cb.bestChainScore = cb.chainScore;
  if (cb.multiplier > cb.bestComboMultiplier) cb.bestComboMultiplier = cb.multiplier;
  cb.lastEventKind = kind;

  switch (kind) {
    case 'boost-gate':
      cb.totalGatesCleared += 1;
      break;
    case 'thermal-slingshot':
      cb.totalSlingshots += 1;
      break;
    case 'barrel-evade':
      cb.totalBarrelEvades += 1;
      break;
    case 'split-s-turn':
      cb.totalSplitSTurns += 1;
      break;
    case 'canyon-skim':
      break;
  }
}

/**
 * Fires an overdrive burst impulse consuming capacitor energy and adding a controlled thermal spike.
 * Returns `false` if overheated, cooling down, or insufficient capacitor energy.
 */
export function triggerBoostPulse(state: CraftManeuverState): boolean {
  const profile = getCraftManeuverProfile(state.tier);
  const od = state.overdrive;
  if (od.overheated || od.pulseCooldownS > 0) return false;
  const safeEnergy = clamp(od.energy, 0, 1);
  if (safeEnergy < profile.pulseEnergyCost) return false;

  od.energy = clamp(safeEnergy - profile.pulseEnergyCost, 0, 1);
  if (od.energy <= 0) {
    od.energy = 0;
    od.boostDepleted = true;
  }
  // Cap the instant pulse spike at 0.99 so a valid pulse delivers its burst without
  // immediately self-cancelling before a single tick integrates.
  od.heat = clamp(Math.min(0.99, clamp(od.heat, 0, 1) + profile.pulseHeatSpike), 0, 1);
  od.pulseRemainingS = profile.pulseDurationS;
  od.pulseTotalDurationS = profile.pulseDurationS;
  od.pulsePeakImpulseMps = profile.pulseImpulseMps;
  od.pulseCooldownS = profile.pulseCooldownS;
  od.rechargeDelayS = Math.max(safeFinite(od.rechargeDelayS, 0), profile.energyRechargeDelayS);
  od.overdriveTier = 3;
  state.sonic.shockPulse = 1;
  state.sonic.overdriveTier = 3;
  return true;
}

/**
 * Initiates a timed 360-degree barrel-roll evade (`direction`: `-1` left, `+1` right) with
 * raised-cosine angular velocity, evade/invulnerability window, and crosswind shedding.
 */
export function triggerBarrelRoll(state: CraftManeuverState, direction: -1 | 1 = 1): boolean {
  const profile = getCraftManeuverProfile(state.tier);
  const ab = state.aerobatic;
  const od = state.overdrive;
  if (ab.activeKind === 'barrel-roll' || ab.activeKind === 'split-s') return false;
  if (ab.barrelCooldownS > 0) return false;
  const safeEnergy = clamp(od.energy, 0, 1);
  if (safeEnergy < profile.barrelRollEnergyCost) return false;

  od.energy = clamp(safeEnergy - profile.barrelRollEnergyCost, 0, 1);
  if (od.energy <= 0) {
    od.energy = 0;
    od.boostDepleted = true;
  }
  od.rechargeDelayS = Math.max(
    safeFinite(od.rechargeDelayS, 0),
    profile.energyRechargeDelayS * 0.5,
  );

  const dir: -1 | 1 = typeof direction === 'number' && direction < 0 ? -1 : 1;
  ab.activeKind = 'barrel-roll';
  ab.direction = dir;
  ab.elapsedS = 0;
  ab.durationS = profile.barrelRollDurationS;
  ab.barrelCooldownS = profile.barrelRollCooldownS;
  ab.pitchPullRateRadS = 0;
  ab.yawFlipProgress = 0;
  return true;
}

/**
 * Initiates a high-G split-S pitch-pull snap reversal. Rejects safely when below
 * `profile.splitSMinAglM` (if `options.altAglM` is provided), cooling down, or low on energy.
 */
export function triggerSplitSTurn(state: CraftManeuverState, options?: SplitSTurnOptions): boolean {
  const profile = getCraftManeuverProfile(state.tier);
  const ab = state.aerobatic;
  const od = state.overdrive;
  if (ab.activeKind === 'barrel-roll' || ab.activeKind === 'split-s') return false;
  if (ab.splitSCooldownS > 0) return false;
  if (options?.altAglM !== undefined) {
    if (!Number.isFinite(options.altAglM) || options.altAglM < profile.splitSMinAglM) {
      return false;
    }
  }
  const safeEnergy = clamp(od.energy, 0, 1);
  if (safeEnergy < profile.splitSEnergyCost) return false;

  od.energy = clamp(safeEnergy - profile.splitSEnergyCost, 0, 1);
  if (od.energy <= 0) {
    od.energy = 0;
    od.boostDepleted = true;
  }
  od.rechargeDelayS = Math.max(
    safeFinite(od.rechargeDelayS, 0),
    profile.energyRechargeDelayS * 0.65,
  );

  ab.activeKind = 'split-s';
  ab.direction = 1;
  ab.elapsedS = 0;
  ab.durationS = profile.splitSDurationS;
  ab.splitSCooldownS = profile.splitSCooldownS;
  ab.yawFlipProgress = 0;
  ab.evadeActive = false;
  ab.crosswindShed = 0;
  ab.lateralDodgeMps = 0;
  return true;
}

/**
 * Wrap-safe check testing whether the craft's segment `prevPos -> currPos` crossed through
 * an airborne boost gate (`deltaPosS` handles `s = 0 / C` ring wrap seams seamlessly).
 */
export function checkBoostGatePass(
  prevPos: Readonly<RingPos>,
  currPos: Readonly<RingPos>,
  gate: BoostGateTarget,
  circumferenceM: number,
): BoostGatePassCheck {
  if (
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(gate.radiusM) ||
    !(gate.radiusM > 0) ||
    !Number.isFinite(prevPos.ts0) ||
    !Number.isFinite(prevPos.s) ||
    !Number.isFinite(prevPos.u) ||
    !Number.isFinite(prevPos.h) ||
    !Number.isFinite(currPos.ts0) ||
    !Number.isFinite(currPos.s) ||
    !Number.isFinite(currPos.u) ||
    !Number.isFinite(currPos.h) ||
    !Number.isFinite(gate.pos.ts0) ||
    !Number.isFinite(gate.pos.s) ||
    !Number.isFinite(gate.pos.u) ||
    !Number.isFinite(gate.pos.h)
  ) {
    return { passed: false, centerAccuracy: 0, radialErrorM: Number.POSITIVE_INFINITY };
  }

  let fwdS = safeFinite(gate.fwdS, 1);
  let fwdU = safeFinite(gate.fwdU, 0);
  const fwdLenSq = fwdS * fwdS + fwdU * fwdU;
  if (!(fwdLenSq > 1e-10)) {
    fwdS = 1;
    fwdU = 0;
  } else {
    const inv = 1 / Math.sqrt(fwdLenSq);
    fwdS *= inv;
    fwdU *= inv;
  }
  const rightS = -fwdU;
  const rightU = fwdS;

  const pDs = deltaPosS(gate.pos, prevPos, circumferenceM);
  const pDu = prevPos.u - gate.pos.u;
  const pDh = prevPos.h - gate.pos.h;
  const cDs = deltaPosS(gate.pos, currPos, circumferenceM);
  const cDu = currPos.u - gate.pos.u;
  const cDh = currPos.h - gate.pos.h;

  const antipodeLimit = circumferenceM * 0.4;
  if (
    !Number.isFinite(pDs) ||
    !Number.isFinite(cDs) ||
    Math.abs(pDs) >= antipodeLimit ||
    Math.abs(cDs) >= antipodeLimit
  ) {
    return { passed: false, centerAccuracy: 0, radialErrorM: Number.POSITIVE_INFINITY };
  }

  const segDs = cDs - pDs;
  const segDu = cDu - pDu;
  const maxStep = Math.min(GATE_MAX_SEGMENT_M, circumferenceM * 0.25);
  if (Math.hypot(segDs, segDu) > maxStep) {
    return { passed: false, centerAccuracy: 0, radialErrorM: Number.POSITIVE_INFINITY };
  }

  const dotPrev = pDs * fwdS + pDu * fwdU;
  const dotCurr = cDs * fwdS + cDu * fwdU;
  const crossed = (dotPrev < 0 && dotCurr >= 0) || (dotPrev > 0 && dotCurr <= 0);
  if (!crossed) {
    return { passed: false, centerAccuracy: 0, radialErrorM: Number.POSITIVE_INFINITY };
  }

  const denom = dotCurr - dotPrev;
  if (!(Math.abs(denom) > 1e-9)) {
    return { passed: false, centerAccuracy: 0, radialErrorM: Number.POSITIVE_INFINITY };
  }
  const t = clamp(-dotPrev / denom, 0, 1);
  const crossDs = pDs + t * segDs;
  const crossDu = pDu + t * segDu;
  const crossDh = pDh + t * (cDh - pDh);
  const lateral = crossDs * rightS + crossDu * rightU;
  const radialErrorM = Math.hypot(lateral, crossDh);

  if (radialErrorM > gate.radiusM) {
    return { passed: false, centerAccuracy: 0, radialErrorM: cleanZero(radialErrorM) };
  }

  const centerAccuracy = clamp(1 - radialErrorM / gate.radiusM, 0, 1);
  return {
    passed: true,
    centerAccuracy,
    radialErrorM: cleanZero(radialErrorM),
  };
}

/**
 * Records a boost-gate pass, granting capacitor recharge, heat vent, overdrive surge,
 * shockwave pulse, and chain combo escalation (deduplicating rapid double-triggers).
 */
export function recordBoostGatePass(
  state: CraftManeuverState,
  gateId: number,
  centerAccuracy = 0.5,
): boolean {
  const profile = getCraftManeuverProfile(state.tier);
  const cb = state.combo;
  const safeGateId = Number.isFinite(gateId) ? Math.trunc(gateId) : -1;
  if (
    safeGateId >= 0 &&
    cb.lastGateId === safeGateId &&
    state.totalTimeS - cb.lastGatePassTimeS < GATE_RETRIGGER_LOCKOUT_S
  ) {
    return false;
  }

  const od = state.overdrive;
  od.energy = clamp(od.energy + 0.25, 0, 1);
  if (od.energy >= profile.boostMinEnergy) {
    od.boostDepleted = false;
  }
  od.heat = clamp(od.heat - 0.18, 0, 1);
  if (od.overheated && od.heat <= profile.overheatRecoveryThreshold) {
    od.overheated = false;
  }
  od.ventProgress = od.overheated
    ? clamp((1 - od.heat) / Math.max(1e-6, 1 - profile.overheatRecoveryThreshold), 0, 1)
    : 0;
  if (!od.overheated) {
    const gateDuration = 0.65;
    od.pulseRemainingS = Math.max(od.pulseRemainingS, gateDuration);
    od.pulseTotalDurationS = Math.max(od.pulseTotalDurationS, gateDuration);
    od.pulsePeakImpulseMps = Math.max(od.pulsePeakImpulseMps, profile.pulseImpulseMps * 0.75);
  }
  state.sonic.shockPulse = Math.max(clamp(state.sonic.shockPulse, 0, 1), 0.8);

  cb.lastGateId = safeGateId;
  cb.lastGatePassTimeS = state.totalTimeS;
  awardComboEvent(state, profile, 'boost-gate', clamp(centerAccuracy, 0, 1));
  return true;
}

function resetNeutralAerobaticOutputs(ab: CraftManeuverState['aerobatic']): void {
  ab.rollRateRadS = 0;
  ab.rollAngleRad = 0;
  ab.pitchPullRateRadS = 0;
  ab.yawFlipProgress = 0;
  ab.gLoad = 1;
  ab.evadeActive = false;
  ab.crosswindShed = 0;
  ab.lateralDodgeMps = 0;
}

/**
 * Advances overdrive thermal/capacitor physics, aerobatic maneuvers, thermal slingshots,
 * canyon-skim/chain combos, and Mach sonic-cone telemetry in place into `out` (zero allocations).
 */
export function stepCraftManeuversInto(
  state: CraftManeuverState,
  input: CraftManeuverInput,
  dtS: number,
  out: CraftManeuverStepOutput,
): CraftManeuverStepOutput {
  const profile = getCraftManeuverProfile(state.tier);
  state.tier = profile.tier;
  const od = state.overdrive;
  const ab = state.aerobatic;
  const cb = state.combo;

  const dt = clamp(safeFinite(dtS, 0), 0, MAX_MANEUVER_DT_S);
  const speedMps = Math.max(0, safeFinite(input.speedMps, 0));
  const altitudeM = Math.max(0, safeFinite(input.altitudeM, 0));
  const altAglM = Math.max(0, safeFinite(input.altAglM, 0));
  const airDensity = clamp(input.airDensity, 0, 2);
  const thermalUpdraftMps = safeFinite(input.thermalUpdraftMps, 0);
  const boostHeld = Boolean(input.boostHeld);
  const reducedMotion = Boolean(input.reducedMotion);

  // Sanitize any externally mutated non-finite state fields before integrating.
  od.heat = clamp(od.heat, 0, 1);
  od.energy = clamp(od.energy, 0, 1);
  od.pulseRemainingS = Math.max(0, safeFinite(od.pulseRemainingS, 0));
  od.pulseTotalDurationS = Math.max(0, safeFinite(od.pulseTotalDurationS, 0));
  od.pulsePeakImpulseMps = Math.max(0, safeFinite(od.pulsePeakImpulseMps, 0));
  od.pulseCooldownS = Math.max(0, safeFinite(od.pulseCooldownS, 0));
  od.rechargeDelayS = Math.max(0, safeFinite(od.rechargeDelayS, 0));
  ab.barrelCooldownS = Math.max(0, safeFinite(ab.barrelCooldownS, 0));
  ab.splitSCooldownS = Math.max(0, safeFinite(ab.splitSCooldownS, 0));
  ab.slingshotCooldownS = Math.max(0, safeFinite(ab.slingshotCooldownS, 0));
  ab.slingshotActiveS = Math.max(0, safeFinite(ab.slingshotActiveS, 0));
  state.sonic.shockPulse = clamp(state.sonic.shockPulse, 0, 1);

  let slingshotTriggered = false;
  let sonicBoomTriggered = false;
  let comboEvent: ManeuverComboEventKind | null = null;
  let splitSExitKickMps = 0;
  let completedSplitSYawFlip = false;

  if (dt > 0) {
    state.totalTimeS = cleanZero(state.totalTimeS + dt);

    // 1. Decay timers, cooldowns, shockwave pulse, and combo expiry window.
    od.pulseCooldownS = cleanZero(Math.max(0, od.pulseCooldownS - dt));
    od.rechargeDelayS = cleanZero(Math.max(0, od.rechargeDelayS - dt));
    ab.barrelCooldownS = cleanZero(Math.max(0, ab.barrelCooldownS - dt));
    ab.splitSCooldownS = cleanZero(Math.max(0, ab.splitSCooldownS - dt));
    ab.slingshotCooldownS = cleanZero(Math.max(0, ab.slingshotCooldownS - dt));

    if (state.sonic.shockPulse > 0) {
      const decayed = state.sonic.shockPulse * Math.exp(-SHOCK_PULSE_DECAY_PER_S * dt);
      state.sonic.shockPulse = decayed < 1e-4 ? 0 : cleanZero(decayed);
    }

    if (cb.comboTimerS > 0) {
      cb.comboTimerS = cleanZero(Math.max(0, cb.comboTimerS - dt));
      if (cb.comboTimerS === 0) {
        cb.chainCount = 0;
        cb.multiplier = 1;
        cb.chainScore = 0;
      }
    }

    // 2. Process optional rising-edge maneuver triggers embedded in input.
    if (input.boostPulsePressed) {
      triggerBoostPulse(state);
    }
    if (input.barrelRollDir === -1 || input.barrelRollDir === 1) {
      triggerBarrelRoll(state, input.barrelRollDir);
    }
    if (input.splitSPressed) {
      triggerSplitSTurn(state, { altAglM });
    }

    // 3. Sustained boost capacitor drain & altitude-aware thermal load / overheat vent.
    if (od.energy >= profile.boostMinEnergy) {
      od.boostDepleted = false;
    }
    let boostEffective = boostHeld && !od.overheated && !od.boostDepleted && od.energy > 0;

    if (boostEffective) {
      const drainScale = airDensity < VACUUM_AIR_THRESHOLD ? VACUUM_BOOST_DRAIN_SCALE : 1;
      od.energy = clamp(od.energy - profile.boostEnergyDrainPerS * drainScale * dt, 0, 1);
      od.rechargeDelayS = profile.energyRechargeDelayS;
      if (od.energy <= 0) {
        od.energy = 0;
        od.boostDepleted = true;
      }

      const altCoolMitigation =
        clamp(altitudeM / 11_000, 0, 1) * clamp(airDensity / 0.25, 0, 1) * 0.22;
      od.heat = clamp(od.heat + profile.boostHeatRatePerS * (1 - altCoolMitigation) * dt, 0, 1);
      if (od.heat >= 1) {
        od.heat = 1;
        od.overheated = true;
        od.pulseRemainingS = 0;
        od.pulsePeakImpulseMps = 0;
        boostEffective = false;
      }
    } else {
      const coolRate = computeCoolingRatePerS(profile, altitudeM, airDensity, od.overheated);
      od.heat = clamp(od.heat - coolRate * dt, 0, 1);
      if (od.overheated && od.heat <= profile.overheatRecoveryThreshold) {
        od.overheated = false;
      }
      if (od.rechargeDelayS <= 0 && od.pulseRemainingS <= 0) {
        od.energy = clamp(od.energy + profile.energyRechargeRatePerS * dt, 0, 1);
        if (od.energy >= profile.boostMinEnergy) {
          od.boostDepleted = false;
        }
      }
    }

    od.boostEffective = boostEffective;
    od.ventProgress = od.overheated
      ? clamp((1 - od.heat) / Math.max(1e-6, 1 - profile.overheatRecoveryThreshold), 0, 1)
      : 0;

    // 4. Advance boost-pulse surge window.
    if (od.pulseRemainingS > 0) {
      od.pulseRemainingS = cleanZero(Math.max(0, od.pulseRemainingS - dt));
      if (od.pulseRemainingS === 0) {
        od.pulsePeakImpulseMps = 0;
        od.pulseTotalDurationS = 0;
      }
    }

    // 5. Thermal Slingshot: entering a rising thermal column during boost/pulse converts
    //    updraft energy into free capacitor recharge, heat vent, and a speed burst.
    if (
      (boostEffective || od.pulseRemainingS > 0) &&
      airDensity > VACUUM_AIR_THRESHOLD &&
      thermalUpdraftMps >= profile.slingshotMinUpdraftMps &&
      ab.slingshotCooldownS <= 0
    ) {
      const updraftScale = clamp(
        thermalUpdraftMps / (profile.slingshotMinUpdraftMps * 2),
        0.75,
        1.5,
      );
      od.energy = clamp(od.energy + profile.slingshotEnergyGain * updraftScale, 0, 1);
      od.boostDepleted = false;
      od.heat = clamp(od.heat - profile.slingshotHeatVent, 0, 1);
      if (od.overheated && od.heat <= profile.overheatRecoveryThreshold) {
        od.overheated = false;
      }
      ab.slingshotActiveS = profile.slingshotDurationS;
      ab.slingshotTotalDurationS = profile.slingshotDurationS;
      ab.slingshotPeakBurstMps = cleanZero(profile.slingshotSpeedBurstMps * updraftScale);
      ab.slingshotCooldownS = profile.slingshotCooldownS;
      state.sonic.shockPulse = Math.max(state.sonic.shockPulse, 0.85);
      if (ab.activeKind === 'none') {
        ab.activeKind = 'thermal-slingshot';
        ab.elapsedS = 0;
        ab.durationS = profile.slingshotDurationS;
      }
      slingshotTriggered = true;
      awardComboEvent(state, profile, 'thermal-slingshot', 1);
      comboEvent = 'thermal-slingshot';
    }

    // 6. Advance active Thermal Slingshot burst timer.
    if (ab.slingshotActiveS > 0) {
      ab.slingshotActiveS = cleanZero(Math.max(0, ab.slingshotActiveS - dt));
      if (ab.slingshotActiveS === 0) {
        ab.slingshotPeakBurstMps = 0;
        ab.slingshotTotalDurationS = 0;
        if (ab.activeKind === 'thermal-slingshot') {
          ab.activeKind = 'none';
          ab.elapsedS = 0;
          ab.durationS = 0;
        }
      }
    }

    // 7. Advance active aerobatic maneuver (barrel-roll evade or high-G split-S).
    if (ab.activeKind === 'barrel-roll') {
      ab.elapsedS = cleanZero(ab.elapsedS + dt);
      const dur = Math.max(1e-6, ab.durationS);
      if (ab.elapsedS >= dur) {
        ab.activeKind = ab.slingshotActiveS > 0 ? 'thermal-slingshot' : 'none';
        ab.direction = 0;
        ab.elapsedS = 0;
        ab.durationS = ab.slingshotActiveS > 0 ? ab.slingshotTotalDurationS : 0;
        resetNeutralAerobaticOutputs(ab);
        if (speedMps >= BARREL_ROLL_MIN_COMBO_SPEED_MPS) {
          awardComboEvent(state, profile, 'barrel-evade', 1);
          comboEvent = 'barrel-evade';
        }
      } else {
        const u = clamp(ab.elapsedS / dur, 0, 1);
        const dir = ab.direction < 0 ? -1 : 1;
        ab.rollAngleRad = cleanZero(dir * TWO_PI * (u - Math.sin(TWO_PI * u) / TWO_PI));
        ab.rollRateRadS = cleanZero(dir * (TWO_PI / dur) * (1 - Math.cos(TWO_PI * u)));
        ab.evadeActive =
          u >= profile.barrelRollEvadeStartFrac && u <= profile.barrelRollEvadeEndFrac;
        const sinEnv = Math.sin(u * Math.PI);
        ab.crosswindShed = cleanZero(profile.barrelRollCrosswindShed * sinEnv);
        ab.lateralDodgeMps = cleanZero(dir * profile.barrelRollLateralDodgeMps * sinEnv);
        ab.gLoad = cleanZero(1 + 1.4 * sinEnv);
        ab.pitchPullRateRadS = 0;
        ab.yawFlipProgress = 0;
      }
    } else if (ab.activeKind === 'split-s') {
      ab.elapsedS = cleanZero(ab.elapsedS + dt);
      const dur = Math.max(1e-6, ab.durationS);
      if (ab.elapsedS >= dur) {
        ab.activeKind = ab.slingshotActiveS > 0 ? 'thermal-slingshot' : 'none';
        ab.direction = 0;
        ab.elapsedS = 0;
        ab.durationS = ab.slingshotActiveS > 0 ? ab.slingshotTotalDurationS : 0;
        resetNeutralAerobaticOutputs(ab);
        splitSExitKickMps = profile.splitSExitBurstMps;
        completedSplitSYawFlip = true;
        awardComboEvent(state, profile, 'split-s-turn', 1);
        comboEvent = 'split-s-turn';
      } else {
        const u = clamp(ab.elapsedS / dur, 0, 1);
        const rollInEnd = 0.22;
        const rollFrac = smoothstep(0, rollInEnd, u);
        ab.rollAngleRad = cleanZero(Math.PI * rollFrac);
        if (u < rollInEnd) {
          const rU = u / rollInEnd;
          ab.rollRateRadS = cleanZero((Math.PI / (rollInEnd * dur)) * 6 * rU * (1 - rU));
        } else {
          ab.rollRateRadS = 0;
        }
        const pullStart = 0.15;
        const pullEnd = 0.95;
        const pullSpan = (pullEnd - pullStart) * dur;
        const pU = clamp((u - pullStart) / (pullEnd - pullStart), 0, 1);
        ab.yawFlipProgress = smoothstep(0, 1, pU);
        ab.pitchPullRateRadS =
          u >= pullStart && u <= pullEnd ? cleanZero((Math.PI / pullSpan) * 6 * pU * (1 - pU)) : 0;
        ab.gLoad = cleanZero(1 + (profile.splitSMaxGLoad - 1) * Math.sin(u * Math.PI));
        ab.evadeActive = false;
        ab.crosswindShed = 0;
        ab.lateralDodgeMps = 0;
      }
    } else {
      resetNeutralAerobaticOutputs(ab);
    }

    // 8. Low-altitude high-speed canyon-skim combo progression (`agl < 35 m`, `speed > 90 m/s`).
    const skimming =
      altAglM > 0 && altAglM < CANYON_SKIM_MAX_AGL_M && speedMps > CANYON_SKIM_MIN_SPEED_MPS;
    cb.canyonSkimming = skimming;
    if (skimming) {
      cb.canyonSkimTimeS = cleanZero(cb.canyonSkimTimeS + dt);
      cb.canyonSkimAccumulatorS = cleanZero(cb.canyonSkimAccumulatorS + dt);
      while (cb.canyonSkimAccumulatorS >= profile.skimTickIntervalS) {
        cb.canyonSkimAccumulatorS = cleanZero(
          cb.canyonSkimAccumulatorS - profile.skimTickIntervalS,
        );
        awardComboEvent(state, profile, 'canyon-skim', 1);
        comboEvent = 'canyon-skim';
      }
    } else {
      cb.canyonSkimTimeS = 0;
      cb.canyonSkimAccumulatorS = 0;
    }
  }

  // 9. Combine overdrive surge speed, Mach crossing, overdrive tier, and sonic-cone telemetry.
  const pulseFrac =
    od.pulseTotalDurationS > 0 ? clamp(od.pulseRemainingS / od.pulseTotalDurationS, 0, 1) : 0;
  const pulseBonusMps = od.pulsePeakImpulseMps * Math.sin(pulseFrac * HALF_PI);
  const slingFrac =
    ab.slingshotTotalDurationS > 0
      ? clamp(ab.slingshotActiveS / ab.slingshotTotalDurationS, 0, 1)
      : 0;
  const slingBonusMps = ab.slingshotPeakBurstMps * Math.sin(slingFrac * HALF_PI);
  const bonusForwardSpeedMps = cleanZero(pulseBonusMps + slingBonusMps + splitSExitKickMps);

  const highEnergyDrive = od.boostEffective || od.pulseRemainingS > 0 || ab.slingshotActiveS > 0;
  const baseMult = highEnergyDrive ? profile.overdriveSpeedMultiplier : 1;
  const comboMomentum = highEnergyDrive || cb.canyonSkimming ? (cb.multiplier - 1) * 0.02 : 0;
  const speedMultiplier = cleanZero(baseMult + comboMomentum);

  const localC = computeLocalSpeedOfSoundMps(altitudeM);
  const machRatio = cleanZero(speedMps / localC);
  if (dt > 0 && airDensity > SONIC_CONE_MIN_AIR_DENSITY && od.prevMachRatio < 1 && machRatio >= 1) {
    sonicBoomTriggered = true;
    state.sonic.shockPulse = Math.max(state.sonic.shockPulse, 0.95);
  }
  if (dt > 0) {
    od.prevMachRatio = machRatio;
  }

  let overdriveTier: OverdriveTier = 0;
  if (
    od.pulseRemainingS > 0 ||
    ab.slingshotActiveS > 0 ||
    (od.boostEffective && machRatio >= 1.8)
  ) {
    overdriveTier = 3;
  } else if (
    (od.boostEffective &&
      (machRatio >= 0.95 || speedMps >= profile.baseBoostSpeedMps * 1.05 || cb.multiplier >= 4)) ||
    machRatio >= 1
  ) {
    overdriveTier = 2;
  } else if (od.boostEffective || speedMps >= profile.baseBoostSpeedMps * 0.7) {
    overdriveTier = 1;
  }
  od.overdriveTier = overdriveTier;
  od.ventProgress = od.overheated
    ? clamp((1 - od.heat) / Math.max(1e-6, 1 - profile.overheatRecoveryThreshold), 0, 1)
    : 0;

  fillSonicConeTelemetry(
    speedMps,
    localC,
    airDensity,
    state.sonic.shockPulse,
    overdriveTier,
    state.sonic,
  );

  // 10. Write step output with comfort clamping for `reducedMotion`.
  out.overdriveTier = overdriveTier;
  out.overheated = od.overheated;
  out.boostEffective = od.boostEffective;
  out.speedMultiplier = speedMultiplier;
  out.bonusForwardSpeedMps = bonusForwardSpeedMps;
  out.lateralDodgeMps = cleanZero(ab.lateralDodgeMps);
  if (reducedMotion) {
    out.rollAngleRad = clamp(
      ab.rollAngleRad * 0.02,
      -REDUCED_MOTION_MANEUVER_ROLL_RAD,
      REDUCED_MOTION_MANEUVER_ROLL_RAD,
    );
    out.rollRateRadS = clamp(ab.rollRateRadS * 0.02, -0.35, 0.35);
  } else {
    out.rollAngleRad = cleanZero(ab.rollAngleRad);
    out.rollRateRadS = cleanZero(ab.rollRateRadS);
  }
  out.pitchPullRateRadS = cleanZero(ab.pitchPullRateRadS);
  out.yawFlipProgress = completedSplitSYawFlip ? 1 : cleanZero(ab.yawFlipProgress);
  out.gLoad = cleanZero(ab.gLoad);
  out.evadeActive = ab.evadeActive;
  out.crosswindShed = cleanZero(ab.crosswindShed);
  out.slingshotTriggered = slingshotTriggered;
  out.sonicBoomTriggered = sonicBoomTriggered;
  out.comboEvent = comboEvent;
  out.comboMultiplier = cb.multiplier;
  out.comboScore = cb.score;
  out.machRatio = state.sonic.machRatio;
  out.coneHalfAngleRad = state.sonic.coneHalfAngleRad;
  out.shockPulse = state.sonic.shockPulse;
  out.condensationAlpha = state.sonic.condensationAlpha;
  return out;
}

/** Convenience wrapper allocating a fresh `CraftManeuverStepOutput`. */
export function stepCraftManeuvers(
  state: CraftManeuverState,
  input: CraftManeuverInput,
  dtS: number,
): CraftManeuverStepOutput {
  return stepCraftManeuversInto(state, input, dtS, createManeuverStepOutput());
}
