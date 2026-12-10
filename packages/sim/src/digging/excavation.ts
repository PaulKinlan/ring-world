// M3/M5 Digging & Excavation Sim v2: O'Neill Option B Glass-Hull & Bedrock Guard,
// Deterministic Stratum/Salvage Yield Tables, and Zero-Alloc Overhang & Cave-Breach
// Stability Solver (#4793, Refs #1329, #331, #2219). Pure deterministic arithmetic.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Ring hull bedrock ceiling below datum where excavation is physically blocked, metres. */
export const DIG_BEDROCK_FLOOR_H_M = -32;

/** Minimum lateral clearance from ring rim walls / cylinder end-caps, metres. */
export const DIG_RIM_EDGE_CLEARANCE_M = 24;

/** Valid ring-gravity clamp bounds for variable-G overhang stability (`0.2g..2.5g`). */
export const DIG_MIN_GRAVITY_G = 0.2;
export const DIG_MAX_GRAVITY_G = 2.5;

/** Geological excavation strata ordered from surface down to Builders' undercroft hull. */
export type DigStratumKind =
  | 'topsoil'
  | 'clay-loam'
  | 'calcite-limestone'
  | 'basalt-bedrock'
  | 'builder-undercroft';

export interface DigStratumBaseYield {
  readonly hardness: number;
  readonly soilPerM3: number;
  readonly clayPerM3: number;
  readonly stonePerM3: number;
  readonly calcitePerM3: number;
  readonly alloyPerM3: number;
  readonly salvagePerM3: number;
}

/** Deterministic per-cubic-metre excavation material yields by geological stratum. */
export const DIG_STRATUM_YIELD_TABLE: Readonly<Record<DigStratumKind, DigStratumBaseYield>> =
  Object.freeze({
    topsoil: Object.freeze({
      hardness: 0.35,
      soilPerM3: 1.2,
      clayPerM3: 0.25,
      stonePerM3: 0.1,
      calcitePerM3: 0,
      alloyPerM3: 0,
      salvagePerM3: 0,
    }),
    'clay-loam': Object.freeze({
      hardness: 0.55,
      soilPerM3: 0.5,
      clayPerM3: 1.1,
      stonePerM3: 0.35,
      calcitePerM3: 0.1,
      alloyPerM3: 0,
      salvagePerM3: 0,
    }),
    'calcite-limestone': Object.freeze({
      hardness: 0.78,
      soilPerM3: 0,
      clayPerM3: 0.15,
      stonePerM3: 0.9,
      calcitePerM3: 0.85,
      alloyPerM3: 0.12,
      salvagePerM3: 0.05,
    }),
    'basalt-bedrock': Object.freeze({
      hardness: 0.95,
      soilPerM3: 0,
      clayPerM3: 0,
      stonePerM3: 1.35,
      calcitePerM3: 0.2,
      alloyPerM3: 0.3,
      salvagePerM3: 0.12,
    }),
    'builder-undercroft': Object.freeze({
      hardness: 1.0,
      soilPerM3: 0,
      clayPerM3: 0,
      stonePerM3: 0.5,
      calcitePerM3: 0.25,
      alloyPerM3: 0.85,
      salvagePerM3: 0.95,
    }),
  });

export type DigSiteRejectReason =
  | 'ok'
  | 'invalid-ring'
  | 'option-b-window'
  | 'hull-bedrock'
  | 'rim-wall-hull';

export interface DigSiteSafetyResult {
  readonly allowed: boolean;
  readonly reason: DigSiteRejectReason;
  readonly clearanceToBedrockM: number;
  readonly onOptionBWindow: boolean;
}

export interface DigExcavationYieldResult {
  readonly allowed: boolean;
  readonly reason: DigSiteRejectReason;
  readonly stratum: DigStratumKind;
  readonly hardness: number;
  readonly soil: number;
  readonly clay: number;
  readonly stone: number;
  readonly calcite: number;
  readonly alloy: number;
  readonly salvage: number;
}

export type DigStabilityRisk = 'stable' | 'caution' | 'collapse-risk';

export interface DigStabilitySample {
  stabilityFactor: number;
  risk: DigStabilityRisk;
  maxSafeSpanM: number;
  caveBreachImminent: boolean;
  braceRecommended: boolean;
  gravityG: number;
}

const OPTION_B_WINDOW_MARGIN = 0.04;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function safeGravityG(ring: Pick<RingSpec, 'gravityG'> | null | undefined): number {
  const g = ring?.gravityG;
  if (typeof g !== 'number' || !Number.isFinite(g) || g <= 0) return 1.0;
  return clamp(g, DIG_MIN_GRAVITY_G, DIG_MAX_GRAVITY_G);
}

/**
 * Normalizes O'Neill Option B land/window pair count (`3` for both even `bands: 6` and odd
 * `bands: 3`), returning `0` on open Ringworlds and unbanded Option A cylinders.
 */
export function resolveDigOptionBBandPairs(
  ring: Pick<RingSpec, 'ends' | 'bands'> | null | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 2) return 0;
  const n = Math.floor(raw);
  return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
}

/**
 * True when an excavation sphere `(pos, brushRadiusM)` intersects an O'Neill Option B
 * transparent window strip (`p >= 0.46` or `p < 0.04` plus brush angular clearance).
 * Strictly `false` on open Ringworlds and unbanded Option A cylinders.
 */
export function isDigPosOnOptionBWindow(
  ring: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands'> | null | undefined,
  pos: Readonly<RingPos>,
  brushRadiusM = 0,
  margin = OPTION_B_WINDOW_MARGIN,
): boolean {
  if (!ring) return false;
  const pairs = resolveDigOptionBBandPairs(ring);
  const C = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(C) || C <= 0) return false;
  const safeRadius = Number.isFinite(brushRadiusM) && brushRadiusM > 0 ? brushRadiusM : 0;
  const padPhase = clamp((safeRadius / C) * pairs, 0, 0.2);
  const effMargin = margin + padPhase;
  const rawAbsS = pos.ts0 * TILE_BASE_M + pos.s;
  const f = floorMod(rawAbsS, C) / C;
  const p = floorMod(f * pairs, 1);
  return p >= 0.5 - effMargin || p < effMargin;
}

/**
 * Validates whether excavation at `(pos, brushRadiusM)` is physically safe against O'Neill
 * Option B glass-hull bays, ring foundation bedrock floor (`-32 m`), and rim-wall boundaries.
 */
export function evaluateDigSiteSafety(
  ring: Pick<RingSpec, 'circumferenceM' | 'widthM' | 'ends' | 'bands'> | null | undefined,
  pos: Readonly<RingPos>,
  brushRadiusM = 2.0,
): DigSiteSafetyResult {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return {
      allowed: false,
      reason: 'invalid-ring',
      clearanceToBedrockM: 0,
      onOptionBWindow: false,
    };
  }
  const safeR = Number.isFinite(brushRadiusM) && brushRadiusM > 0 ? brushRadiusM : 0;
  const clearanceToBedrockM = pos.h - safeR - DIG_BEDROCK_FLOOR_H_M;
  const onOptionBWindow = isDigPosOnOptionBWindow(ring, pos, safeR);
  if (onOptionBWindow) {
    return {
      allowed: false,
      reason: 'option-b-window',
      clearanceToBedrockM,
      onOptionBWindow: true,
    };
  }
  if (clearanceToBedrockM < 0) {
    return {
      allowed: false,
      reason: 'hull-bedrock',
      clearanceToBedrockM,
      onOptionBWindow: false,
    };
  }
  const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM * 0.5 : Infinity;
  if (Math.abs(pos.u) + safeR > halfW - DIG_RIM_EDGE_CLEARANCE_M) {
    return {
      allowed: false,
      reason: 'rim-wall-hull',
      clearanceToBedrockM,
      onOptionBWindow: false,
    };
  }
  return {
    allowed: true,
    reason: 'ok',
    clearanceToBedrockM,
    onOptionBWindow: false,
  };
}

/** Classifies geological stratum from depth below local terrain surface and ring generator. */
export function classifyDigStratum(
  ring: Pick<RingSpec, 'generator'> | null | undefined,
  depthBelowSurfaceM: number,
): DigStratumKind {
  const depth = Number.isFinite(depthBelowSurfaceM) ? Math.max(0, depthBelowSurfaceM) : 0;
  if (depth >= 18) return 'builder-undercroft';
  const gen = ring?.generator ?? 'ring-v1';
  const isKarst =
    gen === 'limestone-cenotes-v1' ||
    gen === 'karst-towers-v1' ||
    gen === 'sea-stacks-v1' ||
    gen === 'chalk-downs-v1';
  const isVolcanic =
    gen === 'basalt-columns-v1' || gen === 'volcanic-caldera-v1' || gen === 'badlands-hoodoos-v1';

  if (depth < 2.0) return 'topsoil';
  if (depth < 6.0) {
    if (isKarst) return 'calcite-limestone';
    if (isVolcanic) return 'basalt-bedrock';
    return 'clay-loam';
  }
  if (isKarst) return 'calcite-limestone';
  return 'basalt-bedrock';
}

/**
 * Evaluates deterministic M5 excavation & salvage yields for a brush volume `excavatedVolumeM3`,
 * respecting O'Neill Option B glass-hull exclusion, bedrock floor, and `ring.condition`.
 */
export function evaluateDigExcavationYield(
  ring:
    | Pick<RingSpec, 'circumferenceM' | 'widthM' | 'ends' | 'bands' | 'generator' | 'condition'>
    | null
    | undefined,
  pos: Readonly<RingPos>,
  surfaceHeightM: number,
  excavatedVolumeM3: number,
  brushRadiusM = 2.0,
): DigExcavationYieldResult {
  const depthM = Math.max(0, (Number.isFinite(surfaceHeightM) ? surfaceHeightM : pos.h) - pos.h);
  const stratum = classifyDigStratum(ring, depthM);
  const base = DIG_STRATUM_YIELD_TABLE[stratum];
  const safety = evaluateDigSiteSafety(ring, pos, brushRadiusM);
  const vol = Number.isFinite(excavatedVolumeM3) && excavatedVolumeM3 > 0 ? excavatedVolumeM3 : 0;

  if (!safety.allowed || vol <= 0) {
    return {
      allowed: safety.allowed,
      reason: safety.reason,
      stratum,
      hardness: base.hardness,
      soil: 0,
      clay: 0,
      stone: 0,
      calcite: 0,
      alloy: 0,
      salvage: 0,
    };
  }

  const salvageScale =
    ring?.condition === 'failing' ? 1.5 : ring?.condition === 'weathered' ? 1.2 : 0.85;
  const round1 = (v: number) => Math.round(v * 10) / 10;

  return {
    allowed: true,
    reason: 'ok',
    stratum,
    hardness: base.hardness,
    soil: round1(base.soilPerM3 * vol),
    clay: round1(base.clayPerM3 * vol),
    stone: round1(base.stonePerM3 * vol),
    calcite: round1(base.calcitePerM3 * vol),
    alloy: round1(base.alloyPerM3 * vol * salvageScale),
    salvage: round1(base.salvagePerM3 * vol * salvageScale),
  };
}

/** Allocates one reusable `DigStabilitySample` struct for zero-alloc hot-path checks. */
export function createDigStabilitySample(): DigStabilitySample {
  return {
    stabilityFactor: 1,
    risk: 'stable',
    maxSafeSpanM: 8,
    caveBreachImminent: false,
    braceRecommended: false,
    gravityG: 1,
  };
}

/**
 * Zero-allocation overhang & cave-breach structural stability check accounting for variable
 * ring gravity (`0.2g..2.5g`), roof rock thickness, horizontal span width, and cave distance.
 */
export function evaluateDigStabilityInto(
  ring: Pick<RingSpec, 'gravityG' | 'generator'> | null | undefined,
  depthBelowSurfaceM: number,
  roofThicknessM: number,
  spanWidthM: number,
  caveProximityM: number,
  out: DigStabilitySample,
): void {
  const gravityG = safeGravityG(ring);
  const safeDepth = Number.isFinite(depthBelowSurfaceM) ? Math.max(0, depthBelowSurfaceM) : 0;
  const safeRoof = Number.isFinite(roofThicknessM) ? Math.max(0.25, roofThicknessM) : 0.25;
  const safeSpan = Number.isFinite(spanWidthM) ? Math.max(0, spanWidthM) : 0;
  const safeCaveDist = Number.isFinite(caveProximityM) ? Math.max(0, caveProximityM) : 100;

  const stratum = classifyDigStratum(ring, safeDepth);
  const rockStrength = 0.55 + DIG_STRATUM_YIELD_TABLE[stratum].hardness * 0.75;
  const maxSafeSpanM = clamp((safeRoof * 2.4 * rockStrength) / gravityG, 1.8, 18.0);
  const spanRatio = safeSpan / maxSafeSpanM;
  const cavePenalty = safeCaveDist < 3.5 ? (3.5 - safeCaveDist) * 0.14 : 0;
  const stabilityFactor = clamp(1.0 - spanRatio * 0.65 - cavePenalty, 0, 1);

  let risk: DigStabilityRisk = 'stable';
  if (stabilityFactor < 0.35) risk = 'collapse-risk';
  else if (stabilityFactor < 0.65) risk = 'caution';

  const caveBreachImminent = safeCaveDist <= 2.5 || (safeRoof < 1.2 && safeDepth >= 4.0);
  const braceRecommended = stabilityFactor < 0.6 || (gravityG > 1.35 && safeSpan > 4.5);

  out.stabilityFactor = stabilityFactor;
  out.risk = risk;
  out.maxSafeSpanM = maxSafeSpanM;
  out.caveBreachImminent = caveBreachImminent;
  out.braceRecommended = braceRecommended;
  out.gravityG = gravityG;
}
