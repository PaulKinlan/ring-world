// Craft maneuver profiles, atmospheric speed of sound, cooling, sonic cones, and state constructors.

import {
  clamp,
  cleanZero,
  detAsinUnit,
  isValidManeuverState,
  safeFinite,
  smoothstep,
} from './overdrive-math.ts';
import {
  CRAFT_MANEUVER_PROFILES,
  type CraftManeuverProfile,
  type CraftManeuverState,
  type CraftManeuverStepOutput,
  type ManeuverCraftTier,
  type OverdriveTier,
  type ResetManeuverStateOptions,
  SEA_LEVEL_SPEED_OF_SOUND_MPS,
  SONIC_CONE_MAX_SIN_ALPHA,
  SONIC_CONE_MIN_AIR_DENSITY,
  SONIC_CONE_MIN_MACH,
  SONIC_CONE_MIN_SIN_ALPHA,
  type SonicConeTelemetry,
  TROPOPAUSE_SPEED_OF_SOUND_MPS,
} from './types.ts';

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
  const safeProfile = profile ?? CRAFT_MANEUVER_PROFILES.ship;
  const h = Math.max(0, safeFinite(altitudeM, 0));
  const rho = clamp(airDensity, 0, 2);
  const convectiveFactor = clamp(rho / 0.25, 0, 1);
  const coolAirFactor = clamp(h / 11_000, 0, 1);
  const ambient =
    safeProfile.vacuumRadiativeCoolRatePerS +
    (safeProfile.baseCoolRatePerS -
      safeProfile.vacuumRadiativeCoolRatePerS +
      safeProfile.highAltitudeCoolBonusPerS * coolAirFactor) *
      convectiveFactor;
  if (!overheated) return cleanZero(ambient);
  return cleanZero(
    Math.max(ambient, safeProfile.overheatVentRatePerS) +
      0.35 * safeProfile.highAltitudeCoolBonusPerS * coolAirFactor * convectiveFactor,
  );
}

export function fillSonicConeTelemetry(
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
    coneHalfAngleRad = cleanZero(detAsinUnit(sinAlpha));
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
  if (!out || typeof out !== 'object') return out;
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
  if (!isValidManeuverState(state)) return;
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
