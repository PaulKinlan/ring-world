// Types, constants, and fixed seed set for deterministic water-house solo site selection (#6497).
// Pure @arcward/core + @arcward/ringspec types/specs only.
import type {
  Condition,
  LightKind,
  RingClass,
  RingFaultKind,
  RingPos,
  RingSpec,
} from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import type { RingFaultDetail, RingFaultScale } from './types.ts';

/** Maximum terrain slope allowed across the 24 m x 24 m water-house foundation pad. */
export const WATER_HOUSE_MAX_PAD_SLOPE = 0.35;
/** Maximum terrain slope allowed along any walkable approach route (well below sim's 1.0 cap). */
export const WATER_HOUSE_MAX_ROUTE_SLOPE = 0.45;
/** Minimum elevation above sea level (metres) for foundation and approach terrain. */
export const WATER_HOUSE_MIN_WATER_CLEARANCE_M = 2.0;
/** Minimum horizontal clearance (metres) outside any sinkhole/cave collar along pad or route. */
export const WATER_HOUSE_MIN_CAVE_CLEARANCE_M = 36.0;
/** Default overlook approach distance (metres) from ridge start to repair site centre. */
export const WATER_HOUSE_APPROACH_DIST_M = 900;
/** Default ring time fraction (`?t=`) for crisp daylight/silhouette contrast on the primary site. */
export const WATER_HOUSE_DAY_FRACTION_T = 0.35;

/** Pronounceable sector name for `sill-weir` (`i=66, j=-1`) verified against `@arcward/address`. */
export const WATER_HOUSE_PRIMARY_SECTOR_NAME = 'fon-bol';
/**
 * Replay from the 900 m ridge looking at `ls-8`. The default web route enables
 * `classAtmosphere` (ring key `1-dev:d1257431e23b586d:31e89f3b6ec5d7af`).
 * The offline scan uses `buildWaterHouseSpec` without class atmosphere
 * (`1-dev:d1257431e23b586d:4905dbdbb0bf4874`). The site is identical, but
 * saved repairs are scoped to each ring key.
 */
export const WATER_HOUSE_PRIMARY_REPLAY_PATH =
  '/r/sill-weir/fon-bol/22.745,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2';

export type WaterHouseRejectReason =
  | 'pristine-ring'
  | 'unsupported-kind'
  | 'not-solo-scale'
  | 'unreachable-site'
  | 'window-excluded'
  | 'submerged-or-wet'
  | 'buried-or-elevated'
  | 'foundation-slope-exceeded'
  | 'no-clear-approach'
  | 'steep-route-slope'
  | 'cave-collision-hazard'
  | 'sightline-occluded';

/** Local right-handed surface frame `(tangentS, tangentU, normal)` and pad safety stats. */
export interface FootprintBasis {
  readonly normal: readonly [number, number, number];
  readonly tangentS: readonly [number, number, number];
  readonly tangentU: readonly [number, number, number];
  readonly centerH: number;
  readonly centerSlope: number;
  readonly maxPadSlope: number;
  readonly padReliefM: number;
  readonly minGroundH: number;
  readonly wetSampleCount: number;
}

/** One verified walkable approach from an overlook/ridge/basin start to the repair site. */
export interface WaterHouseApproach {
  readonly id: string;
  readonly label: string;
  readonly bearingDeg: number;
  readonly startOffsetM: number;
  readonly startPos: RingPos;
  readonly startH: number;
  readonly lookYawDeg: number;
  readonly lookPitchDeg: number;
  readonly minRouteH: number;
  readonly maxRouteH: number;
  readonly channelDipM: number;
  readonly maxRouteSlope: number;
  readonly minCaveClearanceM: number;
  readonly losClearAtStart: boolean;
  readonly losClearAtMid: boolean;
  readonly losClearAtClose: boolean;
}

/** Rejected bearing diagnostic recorded during site approach scanning. */
export interface WaterHouseBearingRejection {
  readonly bearingDeg: number;
  readonly reasons: readonly WaterHouseRejectReason[];
  readonly maxRouteSlope: number;
  readonly minCaveClearanceM: number;
}

/** Evaluation result for one generated fault candidate. */
export interface WaterHouseCandidateEvaluation {
  readonly ring: string;
  readonly ringClass: RingClass;
  readonly terrainVersion: 1 | 2;
  readonly condition: Condition;
  readonly lightKind: LightKind;
  readonly faultDetail: RingFaultDetail;
  readonly accepted: boolean;
  readonly reasons: readonly WaterHouseRejectReason[];
  readonly footprint: FootprintBasis | null;
  readonly primaryApproach: WaterHouseApproach | null;
  readonly alternateApproaches: readonly WaterHouseApproach[];
  readonly rejectedBearings: readonly WaterHouseBearingRejection[];
  readonly score: number;
}

/** Seed entry in the bounded offline candidate scan. */
export interface WaterHouseSeedInput {
  readonly label: string;
  readonly ring: string;
  readonly ringClass: RingClass;
  readonly terrainVersion: 1 | 2;
  readonly light?: LightKind;
  readonly condition?: Condition;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly generator?: 'oneill-banded-v1';
}

/** Ring-level evaluation result including rejected rings (`pristine`, `orbital`, etc.). */
export interface WaterHouseRingScan {
  readonly input: WaterHouseSeedInput;
  readonly spec: RingSpec;
  readonly acceptedCount: number;
  readonly ringRejectReasons: readonly WaterHouseRejectReason[];
  readonly evaluations: readonly WaterHouseCandidateEvaluation[];
}

/** Full offline scan summary across the bounded fixed seed set. */
export interface WaterHouseScanResult {
  readonly rings: readonly WaterHouseRingScan[];
  readonly accepted: readonly WaterHouseCandidateEvaluation[];
  readonly selected: WaterHouseCandidateEvaluation | null;
}

/** Complete published fixture entry for the primary water-house site. */
export interface WaterHouseFixtureEntry {
  readonly ring: string;
  readonly ringClass: RingClass;
  readonly terrainVersion: 1 | 2;
  readonly condition: Condition;
  readonly lightKind: LightKind;
  readonly faultId: string;
  readonly faultKind: RingFaultKind;
  readonly scale: RingFaultScale;
  readonly workNeeded: number;
  readonly segmentIndex: number | null;
  readonly sitePos: RingPos;
  readonly sectorI: number;
  readonly sectorJ: number;
  readonly sectorName: string;
  readonly sectorXKm: number;
  readonly sectorYKm: number;
  readonly footprint: FootprintBasis;
  readonly primaryApproach: WaterHouseApproach;
  readonly alternateApproaches: readonly [WaterHouseApproach, WaterHouseApproach];
  readonly dayFractionT: number;
  readonly replayPath: string;
}

/**
 * Bounded fixed seed set scanned offline to select the primary solo repair site while
 * explicitly exercising pristine, unsupported orbital, buried, steep, and dry-surface cases.
 */
export const WATER_HOUSE_FIXED_SEED_SET: readonly WaterHouseSeedInput[] = Object.freeze([
  {
    label: 'pristine-control',
    ring: 'amber-hollow',
    ringClass: 'small',
    terrainVersion: 2,
    condition: 'pristine',
  },
  { label: 'orbital-unsupported', ring: 'amber-hollow', ringClass: 'small', terrainVersion: 2 },
  {
    label: 'basne-gen-artificial',
    ring: 'basne-gen',
    ringClass: 'small',
    terrainVersion: 2,
    light: 'artificial',
  },
  {
    label: 'ash-weir-artificial',
    ring: 'ash-weir',
    ringClass: 'small',
    terrainVersion: 2,
    light: 'artificial',
  },
  {
    label: 'clear-runnel-artificial',
    ring: 'clear-runnel',
    ringClass: 'small',
    terrainVersion: 2,
    light: 'artificial',
  },
  { label: 'ridge-flume-natural', ring: 'ridge-flume', ringClass: 'small', terrainVersion: 2 },
  { label: 'sill-weir-natural', ring: 'sill-weir', ringClass: 'small', terrainVersion: 2 },
  { label: 'copper-flume-natural', ring: 'copper-flume', ringClass: 'small', terrainVersion: 2 },
]);

/**
 * Builds the `RingSpec` for a `WaterHouseSeedInput` without altering bare startup or golden presets.
 */
export function buildWaterHouseSpec(input: WaterHouseSeedInput): RingSpec {
  const overrides = {
    ringClass: input.ringClass,
    ...(input.light !== undefined ? { light: input.light } : {}),
    ...(input.ends !== undefined ? { ends: input.ends } : {}),
    ...(input.bands !== undefined ? { bands: input.bands } : {}),
    ...(input.generator !== undefined ? { generator: input.generator } : {}),
  };
  const base = ringSpecFromName(input.ring, overrides).spec;
  return {
    ...base,
    terrainVersion: input.terrainVersion,
    ...(input.condition !== undefined ? { condition: input.condition } : {}),
  };
}
