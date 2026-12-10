// Pure zero-allocation craft landing auto-leveling, curved boost regeneration, and
// transonic/supersonic slipstream solvers (packages/sim/src/craft, Refs #331).
import type { RingSpec } from '@arcward/core';
import { airDensityAt, craftAirThicknessM } from './physics.ts';
import type { CraftTier } from './types.ts';

/** Atmospheric touchdown flare & auto-leveling envelope altitude for Personal Ship, metres. */
export const CRAFT_LANDING_FLARE_ALT_SHIP_M = 12.0;
/** Hover / touchdown auto-leveling envelope altitude for Flycycle, metres. */
export const CRAFT_LANDING_FLARE_ALT_FLYCYCLE_M = 2.4;
/** Target maximum downward sink speed right at atmospheric ship touchdown clearance, m/s. */
export const CRAFT_SHIP_TOUCHDOWN_SINK_MPS = 1.8;
/** Target maximum downward sink speed at the top of the atmospheric ship flare band, m/s. */
export const CRAFT_SHIP_FLARE_ENTRY_SINK_MPS = 6.0;
/** Exponential roll auto-leveling rate when grounded or descending into flare, 1/s. */
export const CRAFT_LANDING_AUTO_LEVEL_RATE_PER_S = 14.0;

/** ISA sea-level speed of sound, m/s. */
export const CRAFT_SOUND_SPEED_SEA_LEVEL_MPS = 340.3;
/** ISA tropopause/stratosphere minimum speed of sound, m/s. */
export const CRAFT_SOUND_SPEED_MIN_MPS = 295.0;
/** Mach threshold where transonic compression & slipstream surge begin. */
export const CRAFT_TRANSONIC_MACH_START = 0.85;
/** Mach threshold where full supersonic regime begins. */
export const CRAFT_SUPERSONIC_MACH_FULL = 1.25;
/** Air density below which aerodynamic slipstream & sonic booms fade to exact zero. */
export const CRAFT_SLIPSTREAM_VACUUM_RHO = 0.005;

export type CraftSlipstreamRegime =
  | 'silent'
  | 'subsonic'
  | 'transonic'
  | 'supersonic'
  | 'exospheric-vacuum';

/** Zero-allocation output for `evaluateCraftLandingAutoLevelInto`. */
export interface CraftLandingLevelSample {
  /** True when grounded or inside the tier's touchdown flare envelope. */
  inFlareEnvelope: boolean;
  /** Roll auto-level authority in `[0, 1]` (`1` at touchdown, `0` well aloft). */
  levelAuthority: number;
  /** Auto-leveled first-person bank angle toward `0`, radians. */
  leveledRollRad: number;
  /** Smooth atmospheric flare climb-assist acceleration (m/s^2, `>= 0`). */
  flareClimbAssistMps2: number;
  /** Target sink-rate cap inside atmospheric flare (m/s, `Infinity` outside flare). */
  targetSinkCapMps: number;
}

/** Zero-allocation output for `evaluateCraftSlipstreamInto`. */
export interface CraftSlipstreamSample {
  regime: CraftSlipstreamRegime;
  /** Local speed of sound at altitude, m/s (`0` in vacuum). */
  speedOfSoundMps: number;
  /** Local Mach number (`0` in vacuum). */
  mach: number;
  /** Normalized aerodynamic slipstream intensity in `[0, 1]`. */
  intensity: number;
  /** Transonic ramp in `[0, 1]` across `Mach 0.85..1.05`. */
  transonicFactor: number;
  /** Supersonic ramp in `[0, 1]` across `Mach 0.95..1.25`. */
  supersonicFactor: number;
  /** Prandtl-Glauert transonic vapor-cone bell peaking around `Mach 1.0`, `[0, 1]`. */
  vaporConeIntensity: number;
  /** Normalized air fade in `[0, 1]` (`0` strictly below `CRAFT_SLIPSTREAM_VACUUM_RHO`). */
  airFade: number;
  /** True on the rising edge crossing `Mach 1.0` inside air (`prevMach < 1 <= mach`). */
  sonicBoomTriggered: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function smoothRange(x: number, edge0: number, edge1: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  return smoothstep01((x - edge0) / (edge1 - edge0));
}

/** Allocates one reusable `CraftLandingLevelSample` for zero-alloc hot-path ticks. */
export function createCraftLandingLevelSample(): CraftLandingLevelSample {
  return {
    inFlareEnvelope: false,
    levelAuthority: 0,
    leveledRollRad: 0,
    flareClimbAssistMps2: 0,
    targetSinkCapMps: Number.POSITIVE_INFINITY,
  };
}

/** Allocates one reusable `CraftSlipstreamSample` for zero-alloc hot-path ticks. */
export function createCraftSlipstreamSample(): CraftSlipstreamSample {
  return {
    regime: 'silent',
    speedOfSoundMps: CRAFT_SOUND_SPEED_SEA_LEVEL_MPS,
    mach: 0,
    intensity: 0,
    transonicFactor: 0,
    supersonicFactor: 0,
    vaporConeIntensity: 0,
    airFade: 0,
    sonicBoomTriggered: false,
  };
}

/**
 * Evaluates craft landing auto-leveling and atmospheric touchdown flare cushion without
 * heap allocations. Keeps vacuum landings and non-descending cruise untouched.
 */
export function evaluateCraftLandingAutoLevelInto(
  tier: CraftTier,
  altAglM: number,
  velH: number,
  airDensity: number,
  gravityLoadFactor: number,
  grounded: boolean,
  descending: boolean,
  rollRad: number,
  dtS: number,
  out: CraftLandingLevelSample,
): void {
  const safeRoll = Number.isFinite(rollRad) ? rollRad : 0;
  const safeAlt = Number.isFinite(altAglM) ? Math.max(0, altAglM) : 0;
  const safeVelH = Number.isFinite(velH) ? velH : 0;
  const safeRho = Number.isFinite(airDensity) ? Math.max(0, airDensity) : 0;
  const safeGrav = clamp(Number.isFinite(gravityLoadFactor) ? gravityLoadFactor : 1, 0.2, 2.5);
  const safeDt = Number.isFinite(dtS) && dtS > 0 ? dtS : 0;

  out.inFlareEnvelope = false;
  out.levelAuthority = 0;
  out.leveledRollRad = safeRoll;
  out.flareClimbAssistMps2 = 0;
  out.targetSinkCapMps = Number.POSITIVE_INFINITY;

  if (tier !== 'flycycle' && tier !== 'ship') {
    out.leveledRollRad = 0;
    return;
  }

  const flareTopM =
    tier === 'ship' ? CRAFT_LANDING_FLARE_ALT_SHIP_M : CRAFT_LANDING_FLARE_ALT_FLYCYCLE_M;
  const inFlare = grounded || safeAlt <= flareTopM;
  out.inFlareEnvelope = inFlare;
  if (!inFlare) return;

  const proximity = grounded ? 1 : 1 - smoothRange(safeAlt, 0.6, flareTopM);
  const modeWeight = grounded ? 1 : descending ? 1 : 0.65;
  const authority = clamp(proximity * modeWeight, 0, 1);
  out.levelAuthority = authority;

  if (safeDt > 0 && authority > 0) {
    const decay = Math.exp(-CRAFT_LANDING_AUTO_LEVEL_RATE_PER_S * authority * safeDt);
    let leveled = safeRoll * decay;
    if (Math.abs(leveled) < 1e-4) leveled = 0;
    out.leveledRollRad = leveled;
  }

  // Smooth ground-effect sink flare for Personal Ship descending through atmosphere.
  if (
    tier === 'ship' &&
    descending &&
    safeRho > 0.05 &&
    safeAlt <= CRAFT_LANDING_FLARE_ALT_SHIP_M
  ) {
    const altFrac = smoothRange(safeAlt, 1.2, CRAFT_LANDING_FLARE_ALT_SHIP_M);
    const baseCap =
      CRAFT_SHIP_TOUCHDOWN_SINK_MPS +
      (CRAFT_SHIP_FLARE_ENTRY_SINK_MPS - CRAFT_SHIP_TOUCHDOWN_SINK_MPS) * altFrac;
    const targetCap = baseCap * Math.sqrt(safeGrav);
    out.targetSinkCapMps = targetCap;

    const sinkMps = -safeVelH;
    if (sinkMps > targetCap) {
      const airScale = clamp(safeRho / 0.2, 0.25, 1);
      const excessSink = sinkMps - targetCap;
      out.flareClimbAssistMps2 = clamp(excessSink * 9.0 * airScale, 0, 48 * safeGrav);
    }
  }
}

/**
 * Evaluates smooth boost capacitor regeneration multiplier (`>= 0.90`):
 * - Deep-reserve bottom-end recovery surge (`energy < 0.35`, up to `1.45x` at `0`) so empty
 *   boost reserves recover responsively.
 * - Exospheric trickle bonus (`+0.12x`) when `ship` coasts above dense atmosphere (`rho < 0.25`).
 * - Gentle top-off taper (`0.90x` above `0.85`) preserving smooth saturation.
 */
export function evaluateCraftBoostRegenMultiplier(
  energy: number,
  grounded: boolean,
  airDensity: number,
  speedMps: number,
  tier: CraftTier,
): number {
  if (tier === 'none') return 1;
  const e = clamp(Number.isFinite(energy) ? energy : 1, 0, 1);
  const rho = Number.isFinite(airDensity) ? Math.max(0, airDensity) : 0;
  const spd = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;

  // Deep-reserve recovery kick below 35% charge (up to +0.45x at 0).
  const lowReserveSurge = 0.45 * (1 - smoothRange(e, 0, 0.35));
  // Grounded cooling/alternator bonus on mounted craft when stationary/slow.
  const groundCooling =
    grounded && (tier === 'flycycle' || tier === 'ship') ? 0.1 * (1 - smoothRange(spd, 5, 30)) : 0;
  // High-altitude solar/exospheric trickle bonus for personal ships coasting above dense air.
  const exosphereTrickle =
    tier === 'ship' && !grounded && e < 0.75 ? 0.12 * (1 - smoothRange(rho, 0.02, 0.25)) : 0;
  // Gentle top-off taper above 85% charge while remaining strictly positive and smooth.
  const topTaper = 0.1 * smoothRange(e, 0.85, 1);

  return clamp(1 + lowReserveSurge + groundCooling + exosphereTrickle - topTaper, 0.9, 1.55);
}

/**
 * Computes ISA-scaled local speed of sound at `altitudeM` relative to the ring's atmosphere slab,
 * returning `0` in vacuum (`airDensity <= CRAFT_SLIPSTREAM_VACUUM_RHO`).
 */
export function craftSpeedOfSoundMps(
  altitudeM: number,
  airDensity: number,
  airTopM = 30_000,
): number {
  const rho = Number.isFinite(airDensity) ? Math.max(0, airDensity) : 0;
  if (rho <= CRAFT_SLIPSTREAM_VACUUM_RHO) return 0;
  const safeAlt = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const tropopauseM = Math.max(2_000, (Number.isFinite(airTopM) ? airTopM : 30_000) * 0.37);
  const coolFrac = clamp(safeAlt / tropopauseM, 0, 1);
  return (
    CRAFT_SOUND_SPEED_SEA_LEVEL_MPS -
    (CRAFT_SOUND_SPEED_SEA_LEVEL_MPS - CRAFT_SOUND_SPEED_MIN_MPS) * coolFrac
  );
}

/**
 * Zero-allocation transonic-to-supersonic aerodynamic slipstream transition solver.
 * Smoothly models Mach `0.85..1.25` wave-compression surge, Prandtl-Glauert vapor-cone peak
 * around `Mach 1.0`, rising-edge sonic boom trigger, and smooth vacuum taper to exact `0`.
 */
export function evaluateCraftSlipstreamInto(
  ring: Pick<RingSpec, 'atmosphere' | 'gravityG' | 'rimWallHeightM'> | null | undefined,
  altitudeM: number,
  speedMps: number,
  boostActive: boolean,
  prevMach: number,
  out: CraftSlipstreamSample,
): void {
  const safeAlt = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const safeSpeed = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const safePrevMach = Number.isFinite(prevMach) ? Math.max(0, prevMach) : 0;
  const airTopM = ring ? craftAirThicknessM(ring) : 30_000;
  const rho = ring ? airDensityAt(ring, safeAlt) : 0;

  if (rho <= CRAFT_SLIPSTREAM_VACUUM_RHO) {
    out.regime = 'exospheric-vacuum';
    out.speedOfSoundMps = 0;
    out.mach = 0;
    out.intensity = 0;
    out.transonicFactor = 0;
    out.supersonicFactor = 0;
    out.vaporConeIntensity = 0;
    out.airFade = 0;
    out.sonicBoomTriggered = false;
    return;
  }

  const sos = craftSpeedOfSoundMps(safeAlt, rho, airTopM);
  const mach = sos > 0 ? safeSpeed / sos : 0;
  const airFade = smoothRange(rho, CRAFT_SLIPSTREAM_VACUUM_RHO, 0.08);
  const transonicFactor = smoothRange(mach, CRAFT_TRANSONIC_MACH_START, 1.05);
  const supersonicFactor = smoothRange(mach, 0.95, CRAFT_SUPERSONIC_MACH_FULL);

  // Smooth Gaussian-like bell peaking sharply near Mach 1.0 for vapor cone transition.
  const machDelta = (mach - 1.0) / 0.14;
  const vaporConeIntensity =
    mach >= 0.8 && mach <= 1.25 ? clamp(Math.exp(-machDelta * machDelta) * airFade, 0, 1) : 0;

  const baseAero = smoothRange(safeSpeed, 12, 260) * 0.55;
  const transonicSurge = transonicFactor * 0.25 + supersonicFactor * 0.2;
  const boostLift = boostActive ? 0.18 : 0;
  const intensity =
    safeSpeed < 1.5 ? 0 : clamp((baseAero + transonicSurge + boostLift) * airFade, 0, 1);

  let regime: CraftSlipstreamRegime;
  if (safeSpeed < 1.5) {
    regime = 'silent';
  } else if (mach >= CRAFT_SUPERSONIC_MACH_FULL) {
    regime = 'supersonic';
  } else if (mach >= CRAFT_TRANSONIC_MACH_START) {
    regime = 'transonic';
  } else {
    regime = 'subsonic';
  }

  out.regime = regime;
  out.speedOfSoundMps = sos;
  out.mach = mach;
  out.intensity = intensity;
  out.transonicFactor = transonicFactor;
  out.supersonicFactor = supersonicFactor;
  out.vaporConeIntensity = vaporConeIntensity;
  out.airFade = airFade;
  out.sonicBoomTriggered = safePrevMach < 1.0 && mach >= 1.0 && rho > 0.02 && safeSpeed >= sos;
}
