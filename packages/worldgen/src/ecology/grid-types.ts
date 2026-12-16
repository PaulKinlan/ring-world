// Shared contracts, types, fixed-point helpers, and scale validation for coarse ring ecology grids.
import type { RingKey, RingSpec, Seed } from '@arcward/core';
import type { ProvinceStyleEntry } from '../context/ring-context.ts';
import type { ProvinceAssemblage, TreeOfLife } from '../life/tree-of-life/index.ts';
import type { EcologyFoodWeb } from './food-web.ts';
import { ECOLOGY_Q_MAX, type EcologyGridLayout } from './layout.ts';
import type { SeasonCycle, SeasonForcing } from './season.ts';

export const Q16_ONE = 65_536;

/** Default per-step environmental damage recovery rate in Q0.16 (~0.25% per step). */
export const DEFAULT_DAMAGE_RECOVERY_Q16 = 164;

export interface EcologyGrid {
  readonly ringKey: RingKey;
  readonly seed: Seed;
  readonly layout: EcologyGridLayout;
  readonly season: SeasonCycle;
  readonly stepGameS: number;
  readonly foodWeb: EcologyFoodWeb;
  /** Baseline cell temperature in tenths of °C (column-major: `col * rows + row`). */
  readonly baseTempC: Int16Array;
  /** Baseline cell wetness in Q0.16 (`0..65_535`). */
  readonly baseWetnessQ16: Uint16Array;
  /** Land fraction mask in Q0.16 (`0` open sea .. `65_535` dry land). */
  readonly landMaskQ16: Uint16Array;
  /** Static cell-by-species habitat suitability in Q0.16 (`cell * speciesCount + slot`). */
  readonly suitabilityQ16: Uint16Array;
  /** Precomputed species optimal temperatures in tenths of °C (length `speciesCount`). */
  readonly optTempTenths: Int16Array;
  /** Precomputed species inverse temperature tolerance slope in Q0.16 per tenth-°C. */
  readonly invTempTolQ16: Uint16Array;
  /** Double-buffered species abundances in Q0.16 (`cell * speciesCount + slot`). */
  current: Uint16Array;
  next: Uint16Array;
  /** Mutable per-cell environmental damage in Q0.16 (`0` healthy .. `65_535` devastated). */
  readonly damageQ16: Uint16Array;
  /** True between the first `stepEcologyCols` slice and `commitEcologyStep`. */
  inStep: boolean;
  /** Immutable 64-bit configuration fingerprint validated by the binary codec. */
  readonly configHash: bigint;
  /** Monotonic integer simulation step counter. */
  stepIndex: number;
}

export interface EcologyStepConfig {
  /** Q0.16 multiplier on producer/filter-feeder growth (`65_536` = 1.0×, `0` disables). */
  readonly growthScaleQ16?: number;
  /** Q0.16 multiplier on trophic consumption/conversion (`65_536` = 1.0×, `0` disables). */
  readonly intakeScaleQ16?: number;
  /** Q0.16 multiplier on mortality & scavenger/decomposer recycling (`65_536` = 1.0×, `0` disables). */
  readonly mortalityScaleQ16?: number;
  /** Q0.16 multiplier on spatial migration (`65_536` = 1.0×, `0` disables). */
  readonly migrationScaleQ16?: number;
  /** Q0.16 per-step environmental damage recovery rate (`0` disables recovery). */
  readonly damageRecoveryQ16?: number;
  /** Optional explicit seasonal forcing override (useful for deterministic forcing tests). */
  readonly seasonForcingOverride?: Readonly<SeasonForcing>;
}

export interface CreateEcologyGridOptions {
  readonly maxCells?: number;
  readonly targetCellSizeM?: number;
  readonly maxSpecies?: number;
  readonly stepGameS?: number;
  readonly warmupSteps?: number;
  readonly seasonOverride?: SeasonCycle;
  /** Optional custom province assemblage resolver (defaults to `provinceAssemblage`). */
  readonly assemblageFor?: (
    tree: TreeOfLife,
    style: ProvinceStyleEntry['data'],
    provinceSeed: Seed,
  ) => ProvinceAssemblage;
}

export interface SampleEcologyOptions {
  /** Interpolation mode (`'bilinear'` default, wrapping `s` and clamping `u`). */
  readonly mode?: 'bilinear' | 'nearest';
}

/** Unsigned Q0.16 × Q0.16 -> Q0.16 product; cannot overflow uint32 for inputs <= 65_535. */
export function mulQ16(a: number, b: number): number {
  return (Math.imul(a, b) >>> 0) >>> 16;
}

/** Scales an unsigned Q0.16 value `a` (`0..65_535`) by a wider Q16 multiplier `scale` (`0..131_072`). */
export function scaleQ16(a: number, scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 0;
  const clamped = scale > 131_072 ? 131_072 : Math.floor(scale);
  if (clamped <= 65_535) return (Math.imul(a, clamped) >>> 0) >>> 16;
  const half = clamped >>> 1;
  const prod = (Math.imul(a, half) >>> 0) >>> 15;
  return Math.min(prod, ECOLOGY_Q_MAX);
}

export function validateStepScale(
  name: string,
  val: number | undefined,
  fallback: number,
  max: number,
): number {
  if (val === undefined) return fallback;
  if (!Number.isFinite(val) || val < 0) {
    throw new RangeError(`stepEcologyCols: invalid ${name} ${val}`);
  }
  return Math.min(max, Math.floor(val));
}

/** Cell linear index in column-major order (`col * rows + row`). */
export function ecologyCellIndex(rows: number, col: number, row: number): number {
  return col * rows + row;
}

export type { RingSpec };
