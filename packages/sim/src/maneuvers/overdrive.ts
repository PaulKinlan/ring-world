// Pure deterministic high-speed craft overdrive, thermal cooling, sonic-cone telemetry,
// aerobatic maneuvers (barrel-roll evade, high-G split-S, thermal slingshot), and
// boost-gate / canyon-skim chain combo physics.
// Zero Math.random, zero Date.now, zero wall-clock reads, zero per-tick allocations in `*Into`.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  type ActiveManeuverKind,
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
import {
  getManeuversWasmRuntime,
  MANEUVER_MAX_BATCH,
  MANEUVER_SLOT_BASE_BYTES,
  MANEUVER_SLOT_BASE_F64,
  MANEUVER_SLOT_STRIDE_F64,
} from './wasm/runtime.ts';

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
const SHOCK_PULSE_DECAY_PER_S = 3.2;
const VACUUM_AIR_THRESHOLD = 0.05;
const VACUUM_BOOST_DRAIN_SCALE = 0.65;
const GATE_RETRIGGER_LOCKOUT_S = 1.5;
const GATE_MAX_SEGMENT_M = 2_500;
const BARREL_ROLL_MIN_COMBO_SPEED_MPS = 20;

/** Retaining-wall seam margin on either edge of an Option B land strip. */
export const MANEUVER_OPTION_B_WINDOW_MARGIN = 0.04;

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for even `bands: 6`, odd `bands: 3`,
 * or defaulted `ends === 'caps'` + `generator === 'oneill-banded-v1'` with omitted/non-finite
 * `bands`), returning `0` on open Ringworlds and explicit Option A (`bands < 2`) cylinders.
 */
export function resolveManeuverOptionBBandPairs(
  ring: Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>> | null | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  return ring.generator === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Computes overflow-safe circumferential distance `absS` wrapped into `[0, circumferenceM)`.
 */
export function wrapManeuverAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (!pos || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return 0;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : pos.ts0;
  const wrappedS = floorMod(pos.s, circumferenceM);
  const wrapped = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
  return Number.isFinite(wrapped) ? wrapped : 0;
}

/**
 * Overflow-safe shortest signed circumferential delta from `a` to `b` in `[-C/2, C/2)`.
 */
export function wrapManeuverDeltaS(
  a: Readonly<RingPos>,
  b: Readonly<RingPos>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return Number.NaN;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const rawDTs0 = b.ts0 - a.ts0;
  const dTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(rawDTs0, tilesPerRing) : rawDTs0;
  const dS = floorMod(b.s - a.s, circumferenceM);
  const half = circumferenceM * 0.5;
  return floorMod(dTs0 * TILE_BASE_M + dS + half, circumferenceM) - half;
}

/**
 * True when `pos` sits inside an O'Neill Option B transparent window strip (`p >= 0.5 - margin`
 * or `p < margin` when `margin > 0`). Defaults to `margin = 0` for exact glass-bay gate checks.
 */
export function isManeuverPosOnOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = 0,
): boolean {
  if (!ring || !pos || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const pairs = resolveManeuverOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.24, margin)) : 0;
  const wrappedAbsS = wrapManeuverAbsS(pos, C);
  const p = floorMod((wrappedAbsS / C) * pairs, 1);
  return p >= 0.5 - safeMargin || (safeMargin > 0 && p < safeMargin);
}

function isValidManeuverState(
  state: CraftManeuverState | null | undefined,
): state is CraftManeuverState {
  return Boolean(
    state &&
      typeof state === 'object' &&
      state.overdrive &&
      state.aerobatic &&
      state.combo &&
      state.sonic,
  );
}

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

/** Deterministic IEEE-754 exp(x) for x <= 0 matching `maneuvers-kernel.wat` bit-for-bit (< 2e-13 vs Math.exp). */
export function detExpNeg(x: number): number {
  if (x <= -708) return 0;
  if (x >= 0) return 1;
  const kf = Math.floor(x * Math.LOG2E + 0.5);
  const k = kf | 0;
  const r = x - kf * 0.6931471803691238 - kf * 1.9082146973659064e-10;
  let p = 2.755731922398589e-7;
  p = 0.0000027557319223985893 + r * p;
  p = 0.0000248015873015873 + r * p;
  p = 0.0001984126984126984 + r * p;
  p = 0.001388888888888889 + r * p;
  p = 0.008333333333333333 + r * p;
  p = 0.041666666666666664 + r * p;
  p = 0.16666666666666666 + r * p;
  p = 0.5 + r * p;
  p = 1 + r * p;
  p = 1 + r * p;
  return p * 2 ** k;
}

function detSinOct(t: number): number {
  const s2 = t * t;
  let p = 1.6059043836821613e-10;
  p = -2.505210838544172e-8 + s2 * p;
  p = 0.0000027557319223985893 + s2 * p;
  p = -0.0001984126984126984 + s2 * p;
  p = 0.008333333333333333 + s2 * p;
  p = -0.16666666666666666 + s2 * p;
  return t + t * (s2 * p);
}

/** Deterministic IEEE-754 sin(t) for t in [0, pi/2] matching `maneuvers-kernel.wat` bit-for-bit. */
export function detSinQ1(t: number): number {
  if (t <= 0.7853981633974483) return detSinOct(t);
  const s = detSinOct(HALF_PI - t);
  return Math.sqrt(Math.max(0, 1 - s * s));
}

/** Deterministic sin(u * 2pi) for u in [0, 1] matching `maneuvers-kernel.wat` bit-for-bit. */
export function detSin2Pi(u: number): number {
  const neg = u > 0.5;
  const w0 = neg ? u - 0.5 : u;
  const w = w0 <= 0.25 ? w0 : 0.5 - w0;
  const s = detSinQ1(w * TWO_PI);
  return neg ? -s : s;
}

/** Deterministic cos(u * 2pi) for u in [0, 1] matching `maneuvers-kernel.wat` bit-for-bit. */
export function detCos2Pi(u: number): number {
  const v = u + 0.25;
  return detSin2Pi(v - Math.floor(v));
}

/** Deterministic asin(x) for x in [0, 1] matching `maneuvers-kernel.wat` bit-for-bit (< 1e-13 vs Math.asin). */
export function detAsinUnit(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return HALF_PI;
  const adj = Math.sqrt(Math.max(0, 1 - x * x));
  const swap = x > adj;
  const t = swap ? adj / x : x / adj;
  let u: number;
  let off: number;
  if (t > 0.2679491924311227) {
    u = (t * 1.7320508075688772 - 1) / (t + 1.7320508075688772);
    off = 0.5235987755982989;
  } else {
    u = t;
    off = 0;
  }
  const u2 = u * u;
  let p = 0.058823529411764705;
  p = -0.06666666666666667 + u2 * p;
  p = 0.07692307692307693 + u2 * p;
  p = -0.09090909090909091 + u2 * p;
  p = 0.1111111111111111 + u2 * p;
  p = -0.14285714285714285 + u2 * p;
  p = 0.2 + u2 * p;
  p = -0.3333333333333333 + u2 * p;
  const ang = off + (u + u * (u2 * p));
  return swap ? HALF_PI - ang : ang;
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
  if (!isValidManeuverState(state)) return false;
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
  if (!isValidManeuverState(state)) return false;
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
  if (!isValidManeuverState(state)) return false;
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
  ring?:
    | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
    | null,
): BoostGatePassCheck {
  if (
    !prevPos ||
    !currPos ||
    !gate?.pos ||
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
  if (ring && isManeuverPosOnOptionBWindow(ring, gate.pos)) {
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

  const pDs = wrapManeuverDeltaS(gate.pos, prevPos, circumferenceM);
  const pDu = prevPos.u - gate.pos.u;
  const pDh = prevPos.h - gate.pos.h;
  const cDs = wrapManeuverDeltaS(gate.pos, currPos, circumferenceM);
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
  if (!isValidManeuverState(state)) return false;
  const profile = getCraftManeuverProfile(state.tier);
  const cb = state.combo;
  const safeGateId = Number.isFinite(gateId) ? Math.trunc(gateId) : -1;
  const safeTime = safeFinite(state.totalTimeS, 0);
  const lastPassTime = Number.isFinite(cb.lastGatePassTimeS)
    ? cb.lastGatePassTimeS
    : Number.NEGATIVE_INFINITY;
  if (
    safeGateId >= 0 &&
    cb.lastGateId === safeGateId &&
    safeTime >= lastPassTime &&
    safeTime - lastPassTime < GATE_RETRIGGER_LOCKOUT_S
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
  cb.lastGatePassTimeS = safeTime;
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
 * Pure-TS fallback for `stepCraftManeuversInto` (0-ULP bit-identical to `maneuvers-kernel.wat`).
 */
function stepCraftManeuversIntoTs(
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
      const decayed = state.sonic.shockPulse * detExpNeg(-SHOCK_PULSE_DECAY_PER_S * dt);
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
        ab.rollAngleRad = cleanZero(dir * TWO_PI * (u - detSin2Pi(u) / TWO_PI));
        ab.rollRateRadS = cleanZero(dir * (TWO_PI / dur) * (1 - detCos2Pi(u)));
        ab.evadeActive =
          u >= profile.barrelRollEvadeStartFrac && u <= profile.barrelRollEvadeEndFrac;
        const sinEnv = detSin2Pi(u * 0.5);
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
        ab.gLoad = cleanZero(1 + (profile.splitSMaxGLoad - 1) * detSin2Pi(u * 0.5));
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
  const pulseBonusMps = od.pulsePeakImpulseMps * detSinQ1(pulseFrac * HALF_PI);
  const slingFrac =
    ab.slingshotTotalDurationS > 0
      ? clamp(ab.slingshotActiveS / ab.slingshotTotalDurationS, 0, 1)
      : 0;
  const slingBonusMps = ab.slingshotPeakBurstMps * detSinQ1(slingFrac * HALF_PI);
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

const AB_KIND_LIST: readonly ActiveManeuverKind[] = [
  'none',
  'barrel-roll',
  'split-s',
  'thermal-slingshot',
];

const COMBO_KIND_LIST: readonly ManeuverComboEventKind[] = [
  'boost-gate',
  'canyon-skim',
  'thermal-slingshot',
  'barrel-evade',
  'split-s-turn',
];

function abKindToCode(kind: ActiveManeuverKind): number {
  if (kind === 'barrel-roll') return 1;
  if (kind === 'split-s') return 2;
  if (kind === 'thermal-slingshot') return 3;
  return 0;
}

function comboKindToCode(kind: ManeuverComboEventKind | null): number {
  if (kind === 'boost-gate') return 0;
  if (kind === 'canyon-skim') return 1;
  if (kind === 'thermal-slingshot') return 2;
  if (kind === 'barrel-evade') return 3;
  if (kind === 'split-s-turn') return 4;
  return -1;
}

function packManeuverSlot(
  f64: Float64Array,
  base: number,
  state: CraftManeuverState,
  input: CraftManeuverInput,
  dtS: number,
): void {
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

  const hasRisingTrigger =
    dt > 0 &&
    (Boolean(input.boostPulsePressed) ||
      input.barrelRollDir === -1 ||
      input.barrelRollDir === 1 ||
      Boolean(input.splitSPressed));

  if (hasRisingTrigger) {
    state.totalTimeS = cleanZero(state.totalTimeS + dt);
    od.pulseCooldownS = cleanZero(Math.max(0, od.pulseCooldownS - dt));
    od.rechargeDelayS = cleanZero(Math.max(0, od.rechargeDelayS - dt));
    ab.barrelCooldownS = cleanZero(Math.max(0, ab.barrelCooldownS - dt));
    ab.splitSCooldownS = cleanZero(Math.max(0, ab.splitSCooldownS - dt));
    ab.slingshotCooldownS = cleanZero(Math.max(0, ab.slingshotCooldownS - dt));
    if (state.sonic.shockPulse > 0) {
      const decayed = state.sonic.shockPulse * detExpNeg(-SHOCK_PULSE_DECAY_PER_S * dt);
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
    if (input.boostPulsePressed) triggerBoostPulse(state);
    if (input.barrelRollDir === -1 || input.barrelRollDir === 1) {
      triggerBarrelRoll(state, input.barrelRollDir);
    }
    if (input.splitSPressed) triggerSplitSTurn(state, { altAglM });
  }

  let inFlags = 0;
  if (input.boostHeld) inFlags |= 1;
  if (input.reducedMotion) inFlags |= 2;
  if (hasRisingTrigger) inFlags |= 4;
  if (profile.tier === 'ship') inFlags |= 16;

  let stFlags = 0;
  if (od.overheated) stFlags |= 1;
  if (od.boostDepleted) stFlags |= 2;
  if (od.boostEffective) stFlags |= 4;
  if (ab.evadeActive) stFlags |= 8;
  if (cb.canyonSkimming) stFlags |= 16;

  f64[base + 0] = dt;
  f64[base + 1] = speedMps;
  f64[base + 2] = altitudeM;
  f64[base + 3] = altAglM;
  f64[base + 4] = airDensity;
  f64[base + 5] = thermalUpdraftMps;
  f64[base + 6] = inFlags;
  f64[base + 7] = 0;
  f64[base + 8] = state.totalTimeS;
  f64[base + 9] = od.heat;
  f64[base + 10] = od.energy;
  f64[base + 11] = od.ventProgress;
  f64[base + 12] = od.pulseRemainingS;
  f64[base + 13] = od.pulsePeakImpulseMps;
  f64[base + 14] = od.pulseTotalDurationS;
  f64[base + 15] = od.pulseCooldownS;
  f64[base + 16] = od.rechargeDelayS;
  f64[base + 17] = od.overdriveTier;
  f64[base + 18] = od.prevMachRatio;
  f64[base + 19] = abKindToCode(ab.activeKind);
  f64[base + 20] = ab.direction;
  f64[base + 21] = ab.elapsedS;
  f64[base + 22] = ab.durationS;
  f64[base + 23] = ab.rollRateRadS;
  f64[base + 24] = ab.rollAngleRad;
  f64[base + 25] = ab.pitchPullRateRadS;
  f64[base + 26] = ab.yawFlipProgress;
  f64[base + 27] = ab.gLoad;
  f64[base + 28] = ab.crosswindShed;
  f64[base + 29] = ab.lateralDodgeMps;
  f64[base + 30] = ab.slingshotActiveS;
  f64[base + 31] = ab.slingshotTotalDurationS;
  f64[base + 32] = ab.slingshotPeakBurstMps;
  f64[base + 33] = ab.barrelCooldownS;
  f64[base + 34] = ab.splitSCooldownS;
  f64[base + 35] = ab.slingshotCooldownS;
  f64[base + 36] = cb.multiplier;
  f64[base + 37] = cb.chainCount;
  f64[base + 38] = cb.comboTimerS;
  f64[base + 39] = cb.comboMaxDurationS;
  f64[base + 40] = cb.score;
  f64[base + 41] = cb.chainScore;
  f64[base + 42] = cb.bestScore;
  f64[base + 43] = cb.bestChainScore;
  f64[base + 44] = cb.bestComboMultiplier;
  f64[base + 45] = cb.canyonSkimTimeS;
  f64[base + 46] = cb.canyonSkimAccumulatorS;
  f64[base + 47] = comboKindToCode(cb.lastEventKind);
  f64[base + 48] = cb.totalSlingshots;
  f64[base + 49] = cb.totalBarrelEvades;
  f64[base + 50] = cb.totalSplitSTurns;
  f64[base + 51] = state.sonic.shockPulse;
  f64[base + 52] = stFlags;
}

function unpackManeuverSlot(
  f64: Float64Array,
  base: number,
  state: CraftManeuverState,
  out: CraftManeuverStepOutput,
): CraftManeuverStepOutput {
  const od = state.overdrive;
  const ab = state.aerobatic;
  const cb = state.combo;
  const sn = state.sonic;

  state.totalTimeS = f64[base + 8] ?? 0;
  od.heat = f64[base + 9] ?? 0;
  od.energy = f64[base + 10] ?? 0;
  od.ventProgress = f64[base + 11] ?? 0;
  od.pulseRemainingS = f64[base + 12] ?? 0;
  od.pulsePeakImpulseMps = f64[base + 13] ?? 0;
  od.pulseTotalDurationS = f64[base + 14] ?? 0;
  od.pulseCooldownS = f64[base + 15] ?? 0;
  od.rechargeDelayS = f64[base + 16] ?? 0;
  const odTier = ((f64[base + 17] ?? 0) | 0) as OverdriveTier;
  od.overdriveTier = odTier;
  od.prevMachRatio = f64[base + 18] ?? 0;

  ab.activeKind = AB_KIND_LIST[(f64[base + 19] ?? 0) | 0] ?? 'none';
  const dirRaw = (f64[base + 20] ?? 0) | 0;
  ab.direction = dirRaw < 0 ? -1 : dirRaw > 0 ? 1 : 0;
  ab.elapsedS = f64[base + 21] ?? 0;
  ab.durationS = f64[base + 22] ?? 0;
  ab.rollRateRadS = f64[base + 23] ?? 0;
  ab.rollAngleRad = f64[base + 24] ?? 0;
  ab.pitchPullRateRadS = f64[base + 25] ?? 0;
  ab.yawFlipProgress = f64[base + 26] ?? 0;
  ab.gLoad = f64[base + 27] ?? 1;
  ab.crosswindShed = f64[base + 28] ?? 0;
  ab.lateralDodgeMps = f64[base + 29] ?? 0;
  ab.slingshotActiveS = f64[base + 30] ?? 0;
  ab.slingshotTotalDurationS = f64[base + 31] ?? 0;
  ab.slingshotPeakBurstMps = f64[base + 32] ?? 0;
  ab.barrelCooldownS = f64[base + 33] ?? 0;
  ab.splitSCooldownS = f64[base + 34] ?? 0;
  ab.slingshotCooldownS = f64[base + 35] ?? 0;

  cb.multiplier = f64[base + 36] ?? 1;
  cb.chainCount = f64[base + 37] ?? 0;
  cb.comboTimerS = f64[base + 38] ?? 0;
  cb.comboMaxDurationS = f64[base + 39] ?? 0;
  cb.score = f64[base + 40] ?? 0;
  cb.chainScore = f64[base + 41] ?? 0;
  cb.bestScore = f64[base + 42] ?? 0;
  cb.bestChainScore = f64[base + 43] ?? 0;
  cb.bestComboMultiplier = f64[base + 44] ?? 1;
  cb.canyonSkimTimeS = f64[base + 45] ?? 0;
  cb.canyonSkimAccumulatorS = f64[base + 46] ?? 0;
  const lastEvIdx = (f64[base + 47] ?? -1) | 0;
  cb.lastEventKind = lastEvIdx >= 0 ? (COMBO_KIND_LIST[lastEvIdx] ?? null) : null;
  cb.totalSlingshots = f64[base + 48] ?? 0;
  cb.totalBarrelEvades = f64[base + 49] ?? 0;
  cb.totalSplitSTurns = f64[base + 50] ?? 0;

  const stFlags = (f64[base + 52] ?? 0) | 0;
  od.overheated = (stFlags & 1) !== 0;
  od.boostDepleted = (stFlags & 2) !== 0;
  od.boostEffective = (stFlags & 4) !== 0;
  ab.evadeActive = (stFlags & 8) !== 0;
  cb.canyonSkimming = (stFlags & 16) !== 0;

  sn.shockPulse = f64[base + 51] ?? 0;
  sn.overdriveTier = odTier;
  sn.machRatio = f64[base + 58] ?? 0;
  sn.coneHalfAngleRad = f64[base + 59] ?? 0;
  sn.condensationAlpha = f64[base + 60] ?? 0;
  sn.localSpeedOfSoundMps = f64[base + 61] ?? SEA_LEVEL_SPEED_OF_SOUND_MPS;

  const outEvIdx = (f64[base + 62] ?? -1) | 0;
  const evFlags = (f64[base + 63] ?? 0) | 0;

  out.overdriveTier = odTier;
  out.overheated = od.overheated;
  out.boostEffective = od.boostEffective;
  out.speedMultiplier = f64[base + 53] ?? 1;
  out.bonusForwardSpeedMps = f64[base + 54] ?? 0;
  out.lateralDodgeMps = cleanZero(ab.lateralDodgeMps);
  out.rollRateRadS = f64[base + 55] ?? 0;
  out.rollAngleRad = f64[base + 56] ?? 0;
  out.pitchPullRateRadS = cleanZero(ab.pitchPullRateRadS);
  out.yawFlipProgress = f64[base + 57] ?? 0;
  out.gLoad = cleanZero(ab.gLoad);
  out.evadeActive = ab.evadeActive;
  out.crosswindShed = cleanZero(ab.crosswindShed);
  out.slingshotTriggered = (evFlags & 1) !== 0;
  out.sonicBoomTriggered = (evFlags & 2) !== 0;
  out.comboEvent = outEvIdx >= 0 ? (COMBO_KIND_LIST[outEvIdx] ?? null) : null;
  out.comboMultiplier = cb.multiplier;
  out.comboScore = cb.score;
  out.machRatio = sn.machRatio;
  out.coneHalfAngleRad = sn.coneHalfAngleRad;
  out.shockPulse = sn.shockPulse;
  out.condensationAlpha = sn.condensationAlpha;
  return out;
}

/**
 * Advances overdrive thermal/capacitor physics, aerobatic maneuvers, thermal slingshots,
 * canyon-skim/chain combos, and Mach sonic-cone telemetry in place into `out` (zero allocations).
 * Uses the zero-import WAT/WASM kernel when available and falls back transparently to pure TS.
 */
const maneuverBatchValidIndices = new Int32Array(MANEUVER_MAX_BATCH);

export function stepCraftManeuversInto(
  state: CraftManeuverState,
  input: CraftManeuverInput,
  dtS: number,
  out: CraftManeuverStepOutput,
): CraftManeuverStepOutput {
  if (!isValidManeuverState(state) || !input || typeof input !== 'object' || !out) {
    return out;
  }
  const rt = getManeuversWasmRuntime();
  if (rt !== null) {
    packManeuverSlot(rt.f64, MANEUVER_SLOT_BASE_F64, state, input, dtS);
    rt.exports.stepSlot(MANEUVER_SLOT_BASE_BYTES);
    return unpackManeuverSlot(rt.f64, MANEUVER_SLOT_BASE_F64, state, out);
  }
  return stepCraftManeuversIntoTs(state, input, dtS, out);
}

/**
 * Advances a batch of craft maneuver states in place, chunking up to `126` craft per WASM
 * `stepBatch` invocation (falling back transparently to bit-identical pure TS when unavailable).
 */
export function stepCraftManeuversBatch(
  states: readonly CraftManeuverState[],
  inputs: readonly CraftManeuverInput[],
  dtS: number,
  outs: readonly CraftManeuverStepOutput[],
): void {
  if (!Array.isArray(states) || !Array.isArray(inputs) || !Array.isArray(outs)) return;
  const count = Math.min(states.length, Math.min(inputs.length, outs.length));
  if (count <= 0) return;
  const rt = getManeuversWasmRuntime();
  if (rt === null) {
    for (let i = 0; i < count; i++) {
      const st = states[i];
      const inp = inputs[i];
      const o = outs[i];
      if (!isValidManeuverState(st) || !inp || typeof inp !== 'object' || !o) continue;
      stepCraftManeuversIntoTs(st, inp, dtS, o);
    }
    return;
  }
  const f64 = rt.f64;
  let packed = 0;
  for (let i = 0; i < count; i++) {
    const st = states[i];
    const inp = inputs[i];
    const o = outs[i];
    if (!isValidManeuverState(st) || !inp || typeof inp !== 'object' || !o) continue;
    packManeuverSlot(f64, MANEUVER_SLOT_BASE_F64 + packed * MANEUVER_SLOT_STRIDE_F64, st, inp, dtS);
    maneuverBatchValidIndices[packed] = i;
    packed++;
    if (packed === MANEUVER_MAX_BATCH) {
      rt.exports.stepBatch(packed);
      for (let j = 0; j < packed; j++) {
        const idx = maneuverBatchValidIndices[j] as number;
        unpackManeuverSlot(
          f64,
          MANEUVER_SLOT_BASE_F64 + j * MANEUVER_SLOT_STRIDE_F64,
          states[idx] as CraftManeuverState,
          outs[idx] as CraftManeuverStepOutput,
        );
      }
      packed = 0;
    }
  }
  if (packed > 0) {
    rt.exports.stepBatch(packed);
    for (let j = 0; j < packed; j++) {
      const idx = maneuverBatchValidIndices[j] as number;
      unpackManeuverSlot(
        f64,
        MANEUVER_SLOT_BASE_F64 + j * MANEUVER_SLOT_STRIDE_F64,
        states[idx] as CraftManeuverState,
        outs[idx] as CraftManeuverStepOutput,
      );
    }
  }
}

/** Convenience wrapper allocating a fresh `CraftManeuverStepOutput`. */
export function stepCraftManeuvers(
  state: CraftManeuverState,
  input: CraftManeuverInput,
  dtS: number,
): CraftManeuverStepOutput {
  return stepCraftManeuversInto(state, input, dtS, createManeuverStepOutput());
}
