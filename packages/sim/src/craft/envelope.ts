// M2/M6 Atmospheric-to-Orbital Craft Flight Envelope & O'Neill Option B Safe Landing
// Advisor (#4849, Refs #331, #2219, #1411). Pure deterministic arithmetic, zero hot-path allocs.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { airDensityAt, craftAirThicknessM, safeGravityG } from './physics.ts';

/** Maximum safe O'Neill cylinder interior flight altitude fraction (`<= 0.85 * R`, #3270/#3279). */
export const CRAFT_ONEILL_INTERIOR_CEILING_FRAC = 0.85;

/** Default open-ring altitude ceiling bridging smoothly into M6 System Space handoff, metres. */
export const CRAFT_ORBITAL_HANDOFF_MAX_ALT_M = 50_000;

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

const OPTION_B_WINDOW_MARGIN = 0.04;
const INV_TILE_BASE = 1 / TILE_BASE_M;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for both even `bands: 6` and odd
 * `bands: 3`), returning `0` on open Ringworlds and unbanded Option A cylinders.
 */
export function resolveCraftOptionBBandPairs(
  ring: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/**
 * True when `pos` sits over an O'Neill Option B transparent window bay (`p >= 0.46` or
 * `p < 0.04` retaining-wall seam margin). Strictly `false` on open rings and Option A cylinders.
 */
export function isCraftPosOverOptionBWindow(
  ring: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> | null | undefined,
  pos: Readonly<RingPos>,
  margin = OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring) return false;
  const pairs = resolveCraftOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const rawAbsS = pos.ts0 * TILE_BASE_M + pos.s;
  const f = floorMod(rawAbsS, C) / C;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - margin || p < margin;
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
  ring: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'ends' | 'bands'> | null | undefined,
  pos: Readonly<RingPos>,
  outSafeTouchdownPos?: RingPos,
): CraftLandingZoneAdvice {
  const safeTarget: RingPos = outSafeTouchdownPos ?? {
    ts0: pos.ts0,
    s: pos.s,
    u: pos.u,
    h: pos.h,
  };
  safeTarget.ts0 = pos.ts0;
  safeTarget.s = pos.s;
  safeTarget.u = pos.u;
  safeTarget.h = pos.h;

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
  if (isOneill && pos.h > maxAltM) {
    safeTarget.h = maxAltM;
    return {
      safe: false,
      reason: 'above-oneill-ceiling',
      overOptionBWindow: isCraftPosOverOptionBWindow(ring, pos),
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
  const wrapped = floorMod(pos.ts0 * TILE_BASE_M + pos.s, C);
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
