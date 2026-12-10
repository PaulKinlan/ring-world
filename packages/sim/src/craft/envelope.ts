// M2/M6 Atmospheric-to-Orbital Craft Flight Envelope & O'Neill Option B Safe Landing
// Advisor (#4849, Refs #331, #2219, #1411). Pure deterministic arithmetic, zero hot-path allocs.
import { deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { airDensityAt, craftAirThicknessM, safeGravityG } from './physics.ts';

/** Maximum safe O'Neill cylinder interior flight altitude fraction (`<= 0.85 * R`, #3270/#3279). */
export const CRAFT_ONEILL_INTERIOR_CEILING_FRAC = 0.85;

/** Default open-ring altitude ceiling bridging smoothly into M6 System Space handoff, metres. */
export const CRAFT_ORBITAL_HANDOFF_MAX_ALT_M = 50_000;

/** Smooth Personal Ship summon hover-settle clearance above ground/water when mounting from foot, metres. */
export const SHIP_SUMMON_CLEARANCE_M = 4.5;

/** Automatic atmospheric terrain-clearance floor for Personal Ship cruise (inactive when descending or in vacuum), metres. */
export const SHIP_CRUISE_CLEARANCE_FLOOR_M = 6.0;

/** Minimum safety clearance floor maintained over O'Neill Option B glass bays during non-descending cruise, metres. */
export const CRAFT_OPTION_B_WINDOW_FLOOR_FLYCYCLE_M = 3.5;
export const CRAFT_OPTION_B_WINDOW_FLOOR_SHIP_M = 12.0;

/** Gentle comfort-bounded lateral acceleration guiding hands-off craft off O'Neill Option B glass bays, m/s^2. */
export const CRAFT_OPTION_B_WINDOW_NUDGE_ACCEL_MPS2 = 14.0;

/** Valid ring-gravity clamp bounds for variable-G craft load scaling (`0.2g..2.5g`). */
export const CRAFT_MIN_GRAVITY_G = 0.2;
export const CRAFT_MAX_GRAVITY_G = 2.5;

export type CraftFlightRegime =
  | 'surface-aero'
  | 'stratosphere-blend'
  | 'exosphere-rcs'
  | 'orbital-handoff'
  | 'oneill-axial-lowg';

export interface CraftFlightEnvelopeSample {
  regime: CraftFlightRegime;
  airDensity: number;
  airTopM: number;
  /** Aerodynamic control/lift authority in `[0, 1]` (`0` in vacuum/exosphere). */
  aeroAuthority: number;
  /** Reaction-control thruster authority in `[0, 1]` (`1 - aeroAuthority`). */
  rcsAuthority: number;
  /** Effective local centrifugal gravity at `altitudeM` in `g`. */
  localGravityG: number;
  /** Normalized variable-G hover/climb thrust demand factor (`0.2..2.5`). */
  gravityLoadFactor: number;
  /** Normalized dynamic pressure indicator (`0` in vacuum, `1` around 300 m/s sea level). */
  dynamicPressureRatio: number;
  /** True when atmospheric climb has reached M6 System Space orbital handoff envelope. */
  orbitalHandoffReady: boolean;
  /** Hard interior ceiling on O'Neill cylinders (`0.85 * R`), or `Infinity` on open rings. */
  maxInteriorAltitudeM: number;
  /** True when `altitudeM` exceeds an O'Neill cylinder's safe `0.85 * R` interior ceiling. */
  ceilingExceeded: boolean;
  /** True when operating on a closed-endcap O'Neill cylinder habitat. */
  isOneillCylinder: boolean;
}

export type CraftLandingRejectReason =
  | 'ok'
  | 'invalid-ring'
  | 'option-b-glass-bay'
  | 'above-oneill-ceiling';

export interface CraftLandingZoneAdvice {
  readonly safe: boolean;
  readonly reason: CraftLandingRejectReason;
  readonly overOptionBWindow: boolean;
  /** Signed shortest circumferential nudge (metres, `+s` spinward / `-s` anti-spinward) to nearest Land Strip. */
  readonly lateralNudgeSM: number;
  /** Safe touchdown target position (same as input when already safe). */
  readonly safeTouchdownPos: RingPos;
}

/** Zero-allocation output for `evaluateCraftCruiseSafetyInto`. */
export interface CraftCruiseSafetySample {
  /** Active terrain/glass-bay clearance floor above support (metres), or `0` when inactive. */
  clearanceFloorM: number;
  /** Smooth upward terrain/glass-bay clearance assist acceleration (m/s^2, `>= 0`). */
  climbAssistMps2: number;
  /** Gentle circumferential avoidance acceleration toward nearest Option B Land Strip (m/s^2). */
  windowAvoidanceAccelS: number;
  /** Hard interior altitude clamp (`0.85 * R` on O'Neill cylinders, `Infinity` on open rings). */
  ceilingClampH: number;
  /** True when the craft currently sits over an O'Neill Option B transparent window bay. */
  overOptionBWindow: boolean;
}

const OPTION_B_WINDOW_MARGIN = 0.04;
const INV_TILE_BASE = 1 / TILE_BASE_M;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function isOneillBandedGenerator(generator: unknown): boolean {
  return typeof generator === 'string' && generator.trim().toLowerCase() === 'oneill-banded-v1';
}

function isPosObject(pos: Readonly<RingPos> | null | undefined): pos is Readonly<RingPos> {
  return pos != null && typeof pos === 'object' && !Array.isArray(pos);
}

/**
 * Overflow-safe circumferential arc position `[0, circumferenceM)` handling both canonical
 * tile-quantised positions and extreme `ts0` (e.g. `1e308`) or non-quantised cylinders.
 */
export function wrapCraftAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !isPosObject(pos) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return Number.NaN;
  }
  const direct = pos.ts0 * TILE_BASE_M + pos.s;
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circumferenceM);
    if (Number.isFinite(wrapped)) return wrapped;
  }
  const ts0Mod = floorMod(pos.ts0, circumferenceM);
  const sMod = floorMod(pos.s, circumferenceM);
  const tileTerm = floorMod(ts0Mod * TILE_BASE_M, circumferenceM);
  return floorMod(tileTerm + sMod, circumferenceM);
}

/**
 * Overflow-safe shortest signed circumferential delta `[-C/2, C/2)` from `from` to `to`,
 * preserving exact `deltaPosS` on canonical coordinates while avoiding `ts0 = 1e308` overflow.
 */
export function wrapCraftDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !isPosObject(from) ||
    !isPosObject(to) ||
    !Number.isFinite(from.ts0) ||
    !Number.isFinite(from.s) ||
    !Number.isFinite(to.ts0) ||
    !Number.isFinite(to.s) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return Number.NaN;
  }
  const direct = deltaPosS(from, to, circumferenceM);
  if (Number.isFinite(direct)) return direct;
  const a = wrapCraftAbsS(from, circumferenceM);
  const b = wrapCraftAbsS(to, circumferenceM);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  const halfC = circumferenceM * 0.5;
  return floorMod(b - a + halfC, circumferenceM) - halfC;
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for even `bands: 6`, odd `bands: 3`,
 * and defaulted/omitted/non-finite `bands` on `generator === 'oneill-banded-v1'`), returning `0`
 * on open Ringworlds and unbanded Option A cylinders.
 */
export function resolveCraftOptionBBandPairs(
  ring: (Pick<RingSpec, 'ends' | 'bands'> & { generator?: string }) | null | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (raw === undefined || raw === null || (typeof raw === 'number' && !Number.isFinite(raw))) {
    return isOneillBandedGenerator(ring.generator) ? 3 : 0;
  }
  if (typeof raw !== 'number' || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/**
 * True when `pos` sits over an O'Neill Option B transparent window bay (`p >= 0.46` or
 * `p < 0.04` retaining-wall seam margin). Strictly `false` on open rings and Option A cylinders.
 */
export function isCraftPosOverOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & { generator?: string })
    | null
    | undefined,
  pos: Readonly<RingPos>,
  margin = OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring || !isPosObject(pos)) return false;
  const pairs = resolveCraftOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const wrapped = wrapCraftAbsS(pos, C);
  if (!Number.isFinite(wrapped)) return false;
  const safeMargin = Number.isFinite(margin) ? clamp(margin, 0, 0.25) : OPTION_B_WINDOW_MARGIN;
  const f = wrapped / C;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - safeMargin || p < safeMargin;
}

/** Allocates one reusable `CraftFlightEnvelopeSample` struct for zero-alloc hot-path ticks. */
export function createCraftFlightEnvelopeSample(): CraftFlightEnvelopeSample {
  return {
    regime: 'surface-aero',
    airDensity: 1,
    airTopM: 30_000,
    aeroAuthority: 1,
    rcsAuthority: 0,
    localGravityG: 1,
    gravityLoadFactor: 1,
    dynamicPressureRatio: 0,
    orbitalHandoffReady: false,
    maxInteriorAltitudeM: Number.POSITIVE_INFINITY,
    ceilingExceeded: false,
    isOneillCylinder: false,
  };
}

/**
 * Zero-allocation atmospheric-to-orbital flight envelope solver bridging aerodynamic lift
 * (`0 m -> airThicknessM`) cleanly into RCS thruster control (`exosphere-rcs -> orbital-handoff`
 * at `<= 50 km`), variable ring gravity (`0.2g..2.5g`), vacuum rings, and O'Neill cylinder
 * `<= 0.85 * R` interior ceilings.
 */
export function evaluateCraftFlightEnvelopeInto(
  ring:
    | Pick<RingSpec, 'atmosphere' | 'gravityG' | 'rimWallHeightM' | 'radiusM' | 'ends'>
    | null
    | undefined,
  altitudeM: number,
  speedMps: number,
  out: CraftFlightEnvelopeSample,
): void {
  if (!out || typeof out !== 'object') return;
  const safeAlt = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const safeSpeed = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const baseG = clamp(safeGravityG(ring), CRAFT_MIN_GRAVITY_G, CRAFT_MAX_GRAVITY_G);
  const isOneill = ring?.ends === 'caps';
  const radiusM =
    ring && Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1_000_000;

  const airTopM = ring ? craftAirThicknessM(ring) : 30_000;
  const airDensity = ring ? airDensityAt(ring, safeAlt) : 0;
  const d0 = ring?.atmosphere?.density ?? 0;
  const isVacuum = !Number.isFinite(d0) || d0 <= 0.01;

  // Smooth aerodynamic-lift vs RCS authority blend across atmospheric density
  const aeroAuthority = isVacuum ? 0 : smoothstep01(airDensity / 0.35);
  const rcsAuthority = 1 - aeroAuthority;

  const maxInteriorAltitudeM = isOneill
    ? radiusM * CRAFT_ONEILL_INTERIOR_CEILING_FRAC
    : Number.POSITIVE_INFINITY;
  const ceilingExceeded = isOneill && safeAlt > maxInteriorAltitudeM;

  // Radial centrifugal gravity decreases linearly toward the spin axis (`1 - h / R`).
  const radialFrac = clamp(1 - safeAlt / radiusM, 0.02, 1);
  const localGravityG = baseG * radialFrac;
  const gravityLoadFactor = clamp(localGravityG, 0.05, CRAFT_MAX_GRAVITY_G);
  const dynamicPressureRatio = clamp((airDensity * safeSpeed * safeSpeed) / 90_000, 0, 2.5);

  const handoffAltM = isVacuum
    ? 8_000
    : Math.min(CRAFT_ORBITAL_HANDOFF_MAX_ALT_M, Math.max(airTopM * 1.15, 22_000));
  const orbitalHandoffReady = !isOneill && safeAlt >= handoffAltM;

  let regime: CraftFlightRegime;
  if (isOneill && safeAlt >= radiusM * 0.65) {
    regime = 'oneill-axial-lowg';
  } else if (orbitalHandoffReady) {
    regime = 'orbital-handoff';
  } else if (aeroAuthority >= 0.65) {
    regime = 'surface-aero';
  } else if (aeroAuthority >= 0.1) {
    regime = 'stratosphere-blend';
  } else {
    regime = 'exosphere-rcs';
  }

  out.regime = regime;
  out.airDensity = airDensity;
  out.airTopM = airTopM;
  out.aeroAuthority = aeroAuthority;
  out.rcsAuthority = rcsAuthority;
  out.localGravityG = localGravityG;
  out.gravityLoadFactor = gravityLoadFactor;
  out.dynamicPressureRatio = dynamicPressureRatio;
  out.orbitalHandoffReady = orbitalHandoffReady;
  out.maxInteriorAltitudeM = maxInteriorAltitudeM;
  out.ceilingExceeded = ceilingExceeded;
  out.isOneillCylinder = isOneill;
}

/**
 * Evaluates whether `pos` is a safe touchdown corridor, warning when descending toward an
 * O'Neill Option B (`bands: 6` or `bands: 3` -> `3L+3W`) glass strip and returning the
 * signed shortest circumferential nudge (`lateralNudgeSM`) + safe Land Strip touchdown `RingPos`.
 */
export function evaluateCraftLandingZone(
  ring:
    | (Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'ends' | 'bands'> & { generator?: string })
    | null
    | undefined,
  pos: Readonly<RingPos>,
  outSafeTouchdownPos?: RingPos,
): CraftLandingZoneAdvice {
  const safeTs0 = isPosObject(pos) && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = isPosObject(pos) && Number.isFinite(pos.s) ? pos.s : 0;
  const safeU = isPosObject(pos) && Number.isFinite(pos.u) ? pos.u : 0;
  const safeH = isPosObject(pos) && Number.isFinite(pos.h) ? pos.h : 0;
  const safeTarget: RingPos = outSafeTouchdownPos ?? {
    ts0: safeTs0,
    s: safeS,
    u: safeU,
    h: safeH,
  };
  safeTarget.ts0 = safeTs0;
  safeTarget.s = safeS;
  safeTarget.u = safeU;
  safeTarget.h = safeH;

  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return {
      safe: false,
      reason: 'invalid-ring',
      overOptionBWindow: false,
      lateralNudgeSM: 0,
      safeTouchdownPos: safeTarget,
    };
  }

  const isOneill = ring.ends === 'caps';
  const maxAltM =
    isOneill && Number.isFinite(ring.radiusM) && ring.radiusM > 0
      ? ring.radiusM * CRAFT_ONEILL_INTERIOR_CEILING_FRAC
      : Number.POSITIVE_INFINITY;
  if (isOneill && safeH > maxAltM) {
    safeTarget.h = maxAltM;
    return {
      safe: false,
      reason: 'above-oneill-ceiling',
      overOptionBWindow: isCraftPosOverOptionBWindow(ring, safeTarget),
      lateralNudgeSM: 0,
      safeTouchdownPos: safeTarget,
    };
  }

  const pairs = resolveCraftOptionBBandPairs(ring);
  if (pairs <= 0) {
    return {
      safe: true,
      reason: 'ok',
      overOptionBWindow: false,
      lateralNudgeSM: 0,
      safeTouchdownPos: safeTarget,
    };
  }

  const C = ring.circumferenceM;
  const wrapped = wrapCraftAbsS(safeTarget, C);
  if (!Number.isFinite(wrapped)) {
    return {
      safe: false,
      reason: 'invalid-ring',
      overOptionBWindow: false,
      lateralNudgeSM: 0,
      safeTouchdownPos: safeTarget,
    };
  }
  const scaled = (wrapped / C) * pairs;
  const pairIdx = Math.floor(scaled);
  const phase = scaled - pairIdx;

  if (phase >= 0.06 && phase <= 0.44) {
    return {
      safe: true,
      reason: 'ok',
      overOptionBWindow: false,
      lateralNudgeSM: 0,
      safeTouchdownPos: safeTarget,
    };
  }

  const targetPair = phase > 0.75 ? (pairIdx + 1) % pairs : pairIdx;
  const safeAbsS = floorMod(((targetPair + 0.25) / pairs) * C, C);
  const halfC = C * 0.5;
  const lateralNudgeSM = floorMod(safeAbsS - wrapped + halfC, C) - halfC;
  const ts0 = Math.floor(safeAbsS * INV_TILE_BASE);
  safeTarget.ts0 = ts0;
  safeTarget.s = safeAbsS - ts0 * TILE_BASE_M;

  return {
    safe: false,
    reason: 'option-b-glass-bay',
    overOptionBWindow: true,
    lateralNudgeSM,
    safeTouchdownPos: safeTarget,
  };
}

/** Allocates one reusable `CraftCruiseSafetySample` struct for zero-alloc hot-path ticks. */
export function createCraftCruiseSafetySample(): CraftCruiseSafetySample {
  return {
    clearanceFloorM: 0,
    climbAssistMps2: 0,
    windowAvoidanceAccelS: 0,
    ceilingClampH: Number.POSITIVE_INFINITY,
    overOptionBWindow: false,
  };
}

/**
 * Zero-allocation mounted craft cruise safety solver:
 * - Computes automatic atmospheric terrain-clearance lift for `ship` over rising hills/ridges
 *   (strictly skipped when `descending` is true or in vacuum `rho <= 0.05` so landings and
 *   ballistic arcs stay 100% pure).
 * - Enforces O'Neill Option B (`3L+3W`) glass-bay safety floor & gentle hands-off Land Strip
 *   guidance, plus closed-cylinder `<= 0.85 * R` interior ceiling.
 */
export function evaluateCraftCruiseSafetyInto(
  ring:
    | (Pick<
        RingSpec,
        | 'atmosphere'
        | 'gravityG'
        | 'rimWallHeightM'
        | 'radiusM'
        | 'circumferenceM'
        | 'ends'
        | 'bands'
      > & { generator?: string })
    | null
    | undefined,
  pos: Readonly<RingPos>,
  velS: number,
  velU: number,
  velH: number,
  tier: 'flycycle' | 'ship',
  supportH: number,
  aheadSupportH: number,
  descending: boolean,
  hasManualHoriz: boolean,
  out: CraftCruiseSafetySample,
): void {
  if (!out || typeof out !== 'object') return;
  out.clearanceFloorM = 0;
  out.climbAssistMps2 = 0;
  out.windowAvoidanceAccelS = 0;
  out.ceilingClampH = Number.POSITIVE_INFINITY;
  out.overOptionBWindow = false;
  if (!ring || !isPosObject(pos)) return;

  const safeH = Number.isFinite(pos.h) ? pos.h : 0;
  const safeSupH = Number.isFinite(supportH) ? supportH : 0;
  const safeAheadH = Number.isFinite(aheadSupportH) ? Math.max(safeSupH, aheadSupportH) : safeSupH;
  const safeVelH = Number.isFinite(velH) ? velH : 0;

  const isOneill = ring.ends === 'caps';
  if (isOneill && Number.isFinite(ring.radiusM) && ring.radiusM > 0) {
    out.ceilingClampH = ring.radiusM * CRAFT_ONEILL_INTERIOR_CEILING_FRAC;
  }

  const pairs = resolveCraftOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  const overWindow =
    pairs > 0 && Number.isFinite(C) && C > 0 && isCraftPosOverOptionBWindow(ring, pos);
  out.overOptionBWindow = overWindow;

  const rho = airDensityAt(ring, safeH);
  let floorM = 0;
  if (!descending) {
    if (tier === 'ship' && rho > 0.05) {
      floorM = SHIP_CRUISE_CLEARANCE_FLOOR_M;
    }
    if (overWindow) {
      const winFloor =
        tier === 'ship'
          ? CRAFT_OPTION_B_WINDOW_FLOOR_SHIP_M
          : CRAFT_OPTION_B_WINDOW_FLOOR_FLYCYCLE_M;
      if (winFloor > floorM) floorM = winFloor;
    }
  }
  out.clearanceFloorM = floorM;

  if (floorM > 0) {
    const targetH = Math.min(out.ceilingClampH, safeAheadH + floorM);
    const deficitM = targetH - safeH;
    if (deficitM > 0) {
      // Smooth critically damped spring-damper lift: crisp clearance without launching skyward.
      const omega = tier === 'ship' ? 3.2 : 4.5;
      const rawAssist = omega * omega * deficitM - 2 * omega * Math.min(safeVelH, 12);
      const maxAssist = tier === 'ship' ? 42 : 28;
      out.climbAssistMps2 = clamp(rawAssist, 0, maxAssist);
    }
  }

  // Gentle hands-off lateral guidance back toward the nearest Land Strip over Option B glass bays.
  if (overWindow && !hasManualHoriz && pairs > 0 && Number.isFinite(C) && C > 0) {
    const wrapped = wrapCraftAbsS(pos, C);
    if (!Number.isFinite(wrapped)) return;
    const scaled = (wrapped / C) * pairs;
    const pairIdx = Math.floor(scaled);
    const phase = scaled - pairIdx;
    const targetPair = phase > 0.75 ? (pairIdx + 1) % pairs : pairIdx;
    const safeAbsS = floorMod(((targetPair + 0.25) / pairs) * C, C);
    const halfC = C * 0.5;
    const nudgeS = floorMod(safeAbsS - wrapped + halfC, C) - halfC;
    const hSpd = Math.hypot(Number.isFinite(velS) ? velS : 0, Number.isFinite(velU) ? velU : 0);
    if (Math.abs(nudgeS) > 1 && hSpd < 45) {
      const desiredVelS = Math.sign(nudgeS) * Math.min(18, Math.abs(nudgeS) * 0.25);
      const safeVelS = Number.isFinite(velS) ? velS : 0;
      out.windowAvoidanceAccelS = clamp(
        (desiredVelS - safeVelS) * 1.4,
        -CRAFT_OPTION_B_WINDOW_NUDGE_ACCEL_MPS2,
        CRAFT_OPTION_B_WINDOW_NUDGE_ACCEL_MPS2,
      );
    }
  }
}
