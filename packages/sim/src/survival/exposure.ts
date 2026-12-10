// M5 Survival Thermal Exposure, Shelter-Enclosure Warmth Coupling, O'Neill Option B
// Glass-Strip Exposure, Variable-Gravity Traversal Stamina & Foraging/Salvage Yield Tables
// (#4763, Refs #1329, #331, #2219). Pure deterministic arithmetic, zero hot-path allocations.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Valid ring-gravity clamp bounds for variable-G traversal stamina (`0.2g..2.5g`). */
export const SURVIVAL_MIN_GRAVITY_G = 0.2;
export const SURVIVAL_MAX_GRAVITY_G = 2.5;

/** Resource gathering & salvage node categories for M5 survival progression. */
export type SurvivalGatherNodeKind =
  | 'forage-flora'
  | 'freshwater-spring'
  | 'timber-deadfall'
  | 'mineral-vein'
  | 'builder-salvage';

export interface SurvivalGatherBaseYield {
  readonly organic: boolean;
  readonly nutrition: number;
  readonly hydration: number;
  readonly timber: number;
  readonly stone: number;
  readonly alloy: number;
  readonly salvage: number;
  readonly baseStaminaCost: number;
}

/** Deterministic base yield & stamina cost table per M5 gather node class. */
export const SURVIVAL_GATHER_YIELD_TABLE: Readonly<
  Record<SurvivalGatherNodeKind, SurvivalGatherBaseYield>
> = Object.freeze({
  'forage-flora': Object.freeze({
    organic: true,
    nutrition: 26,
    hydration: 8,
    timber: 0,
    stone: 0,
    alloy: 0,
    salvage: 0,
    baseStaminaCost: 6,
  }),
  'freshwater-spring': Object.freeze({
    organic: true,
    nutrition: 0,
    hydration: 42,
    timber: 0,
    stone: 0,
    alloy: 0,
    salvage: 0,
    baseStaminaCost: 4,
  }),
  'timber-deadfall': Object.freeze({
    organic: true,
    nutrition: 0,
    hydration: 0,
    timber: 3,
    stone: 0,
    alloy: 0,
    salvage: 0,
    baseStaminaCost: 11,
  }),
  'mineral-vein': Object.freeze({
    organic: false,
    nutrition: 0,
    hydration: 0,
    timber: 0,
    stone: 3,
    alloy: 1,
    salvage: 0,
    baseStaminaCost: 14,
  }),
  'builder-salvage': Object.freeze({
    organic: false,
    nutrition: 0,
    hydration: 0,
    timber: 0,
    stone: 1,
    alloy: 2,
    salvage: 3,
    baseStaminaCost: 12,
  }),
});

export interface SurvivalExposureInputs {
  /** Ambient outside temperature, °C (default `21`). */
  readonly ambientTempC?: number;
  /** Local wind speed, m/s (default `3`). */
  readonly windMps?: number;
  /** Player wetness `[0, 1]` (default `0`). */
  readonly wetness?: number;
  /** Direct sun exposure `[0, 1]` (default `1`). */
  readonly sunVisible?: number;
  /** Shelter enclosure factor `[0, 1]` from `evaluateShelterEnclosureInto` (default `0`). */
  readonly enclosureFactor?: number;
  /** Active shelter hearth warmth `[0, 1]` (default `0`). */
  readonly hearthWarmth?: number;
  /** True when wearing an Insulated Cloak (`+6.5 °C` warmth, `45%` wind-chill cut). */
  readonly insulatedCloak?: boolean;
  /** True when carrying an Ember Torch (`+4.0 °C` radiant warmth). */
  readonly emberTorch?: boolean;
  /** True while inside a pressurized craft cabin or habitat dome. */
  readonly pressurizedDome?: boolean;
  /** Optional explicit vacuum flag; otherwise inferred from `ring.atmosphere`. */
  readonly ringVacuum?: boolean;
}

export interface SurvivalExposureSample {
  effectiveTempC: number;
  thermalComfort: number;
  warmthDeltaPerS: number;
  hydrationMultiplier: number;
  effectiveAirDensity: number;
  windChillC: number;
  onOptionBWindow: boolean;
  forageAllowed: boolean;
  vacuumExposed: boolean;
  pressurizedSafe: boolean;
}

export interface GravityTraversalCost {
  readonly gravityG: number;
  readonly staminaDrainMultiplier: number;
  readonly jumpHeightFactor: number;
  readonly hydrationExertionMultiplier: number;
  readonly highGravityStrain: boolean;
}

export interface SurvivalGatherYieldResult {
  readonly allowed: boolean;
  readonly reason: 'ok' | 'option-b-window' | 'vacuum-unprotected';
  readonly nodeKind: SurvivalGatherNodeKind;
  readonly nutrition: number;
  readonly hydration: number;
  readonly timber: number;
  readonly stone: number;
  readonly alloy: number;
  readonly salvage: number;
  readonly staminaCost: number;
}

const OPTION_B_WINDOW_MARGIN = 0.04;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function safeClamp01(v: number | undefined, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return clamp(v, 0, 1);
}

function isFiniteRingPos(pos: Readonly<RingPos> | null | undefined): pos is Readonly<RingPos> {
  return (
    pos != null &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeGravityG(ring: Pick<RingSpec, 'gravityG'> | null | undefined): number {
  const g = ring?.gravityG;
  if (typeof g !== 'number' || !Number.isFinite(g) || g <= 0) return 1.0;
  return clamp(g, SURVIVAL_MIN_GRAVITY_G, SURVIVAL_MAX_GRAVITY_G);
}

function safeAtmosphereDensity(ring: Pick<RingSpec, 'atmosphere'> | null | undefined): number {
  const d = ring?.atmosphere?.density;
  if (typeof d !== 'number' || !Number.isFinite(d)) return 1.0;
  return clamp(d, 0, 2.0);
}

export function isSurvivalVacuumRing(
  ring: Pick<RingSpec, 'atmosphere'> | null | undefined,
  explicit?: boolean,
): boolean {
  if (typeof explicit === 'boolean') return explicit;
  return safeAtmosphereDensity(ring) < 0.08;
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for even `bands: 6`, odd `bands: 3`,
 * or defaulted `generator: 'oneill-banded-v1'` with omitted `bands`), returning `0` on open
 * Ringworlds and unbanded Option A cylinders.
 */
export function resolveSurvivalOptionBBandPairs(
  ring:
    | (Pick<RingSpec, 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  return typeof ring.generator === 'string' &&
    ring.generator.trim().toLowerCase() === 'oneill-banded-v1'
    ? 3
    : 0;
}

/**
 * Computes overflow-safe circumferential distance `absS` wrapped into `[0, circumferenceM)`.
 * Uses modular `TILE_BASE_M` reduction so extreme `ts0`/`s` and non-quantised cylinders stay finite.
 */
export function wrapSurvivalAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return 0;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  if (Number.isInteger(tilesPerRing) && tilesPerRing > 0) {
    const wrappedTs0 = floorMod(pos.ts0, tilesPerRing);
    const wrappedS = floorMod(pos.s, circumferenceM);
    const wrapped = floorMod(wrappedTs0 * TILE_BASE_M + wrappedS, circumferenceM);
    if (Number.isFinite(wrapped)) return wrapped;
  }
  const ts0Mod = floorMod(pos.ts0, circumferenceM);
  const sMod = floorMod(pos.s, circumferenceM);
  const wrapped = floorMod(floorMod(ts0Mod * TILE_BASE_M, circumferenceM) + sMod, circumferenceM);
  return Number.isFinite(wrapped) ? wrapped : 0;
}

/**
 * True when `pos` sits inside an O'Neill Option B transparent window strip (`p >= 0.46` or
 * `p < 0.04` retaining-wall seam margin). Strictly `false` on open rings, Option A cylinders,
 * and non-finite positions.
 */
export function isSurvivalPosOnOptionBWindow(
  ring:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  margin = OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring || !isFiniteRingPos(pos)) return false;
  const pairs = resolveSurvivalOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin) ? clamp(margin, 0, 0.24) : OPTION_B_WINDOW_MARGIN;
  const wrappedAbsS = wrapSurvivalAbsS(pos, C);
  const f = wrappedAbsS / C;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - safeMargin || p < safeMargin;
}

/**
 * Zero-allocation O'Neill Option B land-strip safety snap: if `pos` sits on an Option B glass
 * window strip (or retaining-wall seam margin), writes the nearest safe Land Strip position into
 * `out` (preserving `u` and `h`) and returns `true`. Otherwise copies `pos` into `out` and
 * returns `false`.
 */
export function snapSurvivalPosToLandStripInto(
  ring:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> & Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos>,
  out: RingPos,
  margin = OPTION_B_WINDOW_MARGIN,
): boolean {
  out.ts0 = pos.ts0;
  out.s = pos.s;
  out.u = pos.u;
  out.h = pos.h;
  if (!ring || !isFiniteRingPos(pos)) return false;
  const pairs = resolveSurvivalOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeMargin = Number.isFinite(margin) ? clamp(margin, 0, 0.2) : OPTION_B_WINDOW_MARGIN;
  const landMin = safeMargin + 0.02;
  const landMax = 0.5 - safeMargin - 0.02;
  const wrappedAbsS = wrapSurvivalAbsS(pos, C);
  const f = wrappedAbsS / C;
  const phase = f * pairs;
  const pairIndex = Math.floor(phase);
  const p = phase - pairIndex;
  if (p >= safeMargin && p < 0.5 - safeMargin) return false;

  let targetP: number;
  let targetPair = pairIndex;
  if (p < safeMargin) {
    targetP = landMin;
  } else if (p < 0.75) {
    targetP = landMax;
  } else {
    targetPair = (pairIndex + 1) % pairs;
    targetP = landMin;
  }
  const targetAbsS = floorMod(((targetPair + targetP) / pairs) * C, C);
  const targetTs0 = Math.floor(targetAbsS / TILE_BASE_M);
  out.ts0 = targetTs0;
  out.s = targetAbsS - targetTs0 * TILE_BASE_M;
  return true;
}

/** Allocates one reusable `SurvivalExposureSample` struct for zero-alloc hot-path ticks. */
export function createSurvivalExposureSample(): SurvivalExposureSample {
  return {
    effectiveTempC: 21,
    thermalComfort: 1,
    warmthDeltaPerS: 0,
    hydrationMultiplier: 1,
    effectiveAirDensity: 1,
    windChillC: 0,
    onOptionBWindow: false,
    forageAllowed: true,
    vacuumExposed: false,
    pressurizedSafe: false,
  };
}

/**
 * Zero-allocation thermal exposure, shelter-enclosure warmth coupling, Option B glass-bay
 * radiation, and vacuum/pressurized-dome honesty evaluator.
 */
export function evaluateSurvivalExposureInto(
  ring:
    | (Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'atmosphere'> &
        Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos>,
  inputs: SurvivalExposureInputs | undefined,
  out: SurvivalExposureSample,
): void {
  const onOptionBWindow = isSurvivalPosOnOptionBWindow(ring, pos);
  const vacuum = isSurvivalVacuumRing(ring, inputs?.ringVacuum);
  const pressurized = Boolean(inputs?.pressurizedDome);

  out.onOptionBWindow = onOptionBWindow;
  out.forageAllowed = !onOptionBWindow && !vacuum;

  if (pressurized) {
    out.effectiveTempC = 20;
    out.thermalComfort = 1;
    out.warmthDeltaPerS = 12;
    out.hydrationMultiplier = 1;
    out.effectiveAirDensity = 1;
    out.windChillC = 0;
    out.vacuumExposed = false;
    out.pressurizedSafe = true;
    return;
  }

  if (vacuum) {
    const sunVis = safeClamp01(inputs?.sunVisible, 1);
    const cloakBonus = inputs?.insulatedCloak ? 1.5 : 0;
    out.effectiveTempC = sunVis > 0.5 ? 65 : -90;
    out.thermalComfort = 0;
    out.warmthDeltaPerS = clamp(-6.0 + cloakBonus, -6.0, -1.5);
    out.hydrationMultiplier = 2.0;
    out.effectiveAirDensity = 0;
    out.windChillC = 0;
    out.vacuumExposed = true;
    out.pressurizedSafe = false;
    return;
  }

  const ambientTempC = Number.isFinite(inputs?.ambientTempC)
    ? (inputs?.ambientTempC as number)
    : 21;
  const windMps = Math.max(0, Number.isFinite(inputs?.windMps) ? (inputs?.windMps as number) : 3);
  const wetness = safeClamp01(inputs?.wetness, 0);
  const sunVis = safeClamp01(inputs?.sunVisible, 1);
  const enclosure = safeClamp01(inputs?.enclosureFactor, 0);
  const hearth = safeClamp01(inputs?.hearthWarmth, 0);
  const cloak = Boolean(inputs?.insulatedCloak);
  const torch = Boolean(inputs?.emberTorch);

  // Option B glass bays have unshaded radiant exposure in daylight and radiative cooling in night.
  const glassRadiantShiftC = onOptionBWindow ? sunVis * 5.5 - (1 - sunVis) * 4.0 : 0;

  // Wind-chill reduced cleanly by shelter enclosure & insulated cloak.
  const windShelterFactor = (1 - enclosure * 0.85) * (cloak ? 0.55 : 1.0);
  const effectiveWind = windMps * windShelterFactor;
  const coldness = Math.max(0, 20 - ambientTempC) / 20;
  const windChillC = clamp(effectiveWind * (0.35 + wetness * 0.45) * (0.4 + coldness), 0, 18);

  const shelterWarmthC = enclosure * 6.0 + hearth * 12.0;
  const gearWarmthC = (cloak ? 6.5 : 0) + (torch ? 4.0 : 0);
  const wetDropC = wetness * 5.5 * (1 - enclosure * 0.5) * (torch ? 0.65 : 1.0);

  const effectiveTempC =
    ambientTempC + glassRadiantShiftC + shelterWarmthC + gearWarmthC - windChillC - wetDropC;

  // Comfort peaks in [14 °C, 26 °C]
  const coldDev = Math.max(0, 14 - effectiveTempC);
  const hotDev = Math.max(0, effectiveTempC - 26);
  const thermalComfort = clamp(1 - (coldDev + hotDev) / 28, 0, 1);

  let warmthDeltaPerS = 0;
  if (effectiveTempC < 10) {
    warmthDeltaPerS = -clamp((10 - effectiveTempC) * 0.14, 0.05, 3.5);
  } else if (enclosure >= 0.5 || hearth > 0.25 || torch) {
    warmthDeltaPerS = clamp(2.0 + enclosure * 4.5 + hearth * 6.5 + (torch ? 1.5 : 0), 0.5, 14);
  } else if (effectiveTempC >= 16 && effectiveTempC <= 30) {
    warmthDeltaPerS = 1.2;
  }

  const heatExcess = Math.max(0, effectiveTempC - 30);
  const hydrationMultiplier = clamp(
    1 + heatExcess * 0.06 + (onOptionBWindow ? 0.15 * sunVis : 0),
    1.0,
    2.5,
  );

  out.effectiveTempC = effectiveTempC;
  out.thermalComfort = thermalComfort;
  out.warmthDeltaPerS = warmthDeltaPerS;
  out.hydrationMultiplier = hydrationMultiplier;
  out.effectiveAirDensity = clamp(safeAtmosphereDensity(ring), 0, 1);
  out.windChillC = windChillC;
  out.vacuumExposed = false;
  out.pressurizedSafe = false;
}

/**
 * Computes variable-gravity (`0.2g..2.5g`) traversal stamina & exertion multipliers.
 */
export function computeGravityTraversalCost(
  ring: Pick<RingSpec, 'gravityG'> | null | undefined,
  exerting = false,
): GravityTraversalCost {
  const gravityG = safeGravityG(ring);
  const baseDrain = clamp(0.45 + gravityG * 0.55, 0.5, 2.2);
  const staminaDrainMultiplier = exerting ? baseDrain * 1.45 : baseDrain;
  const jumpHeightFactor = clamp(1.0 / gravityG, 0.4, 5.0);
  const hydrationExertionMultiplier = clamp(
    0.85 + gravityG * 0.15 + (exerting ? 0.35 : 0),
    0.85,
    2.0,
  );
  return {
    gravityG,
    staminaDrainMultiplier,
    jumpHeightFactor,
    hydrationExertionMultiplier,
    highGravityStrain: gravityG > 1.35,
  };
}

/**
 * Evaluates deterministic M5 foraging / salvage resource yield & gravity-scaled stamina cost.
 * Organic foraging/water/timber is strictly disallowed on O'Neill Option B glass strips & vacuum rings.
 */
export function evaluateSurvivalGatherYield(
  ring:
    | (Pick<
        RingSpec,
        'circumferenceM' | 'ends' | 'bands' | 'gravityG' | 'condition' | 'atmosphere'
      > &
        Partial<Pick<RingSpec, 'generator'>>)
    | null
    | undefined,
  pos: Readonly<RingPos>,
  nodeKind: SurvivalGatherNodeKind,
  pressurizedSuit = false,
): SurvivalGatherYieldResult {
  const base = SURVIVAL_GATHER_YIELD_TABLE[nodeKind];
  const onGlass = isSurvivalPosOnOptionBWindow(ring, pos);
  const vacuum = isSurvivalVacuumRing(ring);
  const grav = computeGravityTraversalCost(ring, true);

  if (base.organic && onGlass) {
    return {
      allowed: false,
      reason: 'option-b-window',
      nodeKind,
      nutrition: 0,
      hydration: 0,
      timber: 0,
      stone: 0,
      alloy: 0,
      salvage: 0,
      staminaCost: 0,
    };
  }

  if (vacuum && (base.organic || !pressurizedSuit)) {
    return {
      allowed: false,
      reason: 'vacuum-unprotected',
      nodeKind,
      nutrition: 0,
      hydration: 0,
      timber: 0,
      stone: 0,
      alloy: 0,
      salvage: 0,
      staminaCost: 0,
    };
  }

  const salvageScale =
    ring?.condition === 'failing' ? 1.5 : ring?.condition === 'weathered' ? 1.2 : 0.85;
  const applySalvage = nodeKind === 'builder-salvage';

  return {
    allowed: true,
    reason: 'ok',
    nodeKind,
    nutrition: base.nutrition,
    hydration: base.hydration,
    timber: base.timber,
    stone: base.stone,
    alloy: applySalvage ? Math.max(1, Math.round(base.alloy * salvageScale)) : base.alloy,
    salvage: applySalvage ? Math.max(1, Math.round(base.salvage * salvageScale)) : base.salvage,
    staminaCost: Math.round(base.baseStaminaCost * grav.staminaDrainMultiplier * 10) / 10,
  };
}
