// Coarse ring-wide fixed-point ecology grid kernel (task worldgen-ecology-grid, design 12).
// Pure integer arithmetic inside `stepEcologyCols` with zero heap allocations and bit-for-bit
// column-slice equivalence across the `s = 0` toroidal wrap seam.
import { floorMod, type RingKey, type RingSpec, type Seed } from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import { ringKey } from '@arcward/ringspec';
import { deriveSeed } from '@arcward/rng';
import { climateInto, createClimateSample, ringClimate } from '../climate/climate.ts';
import {
  createProvinceBlend,
  type ProvinceStyleEntry,
  type RingContext,
  sampleProvinceBatch,
  sampleProvinceInto,
} from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import {
  type ProvinceAssemblage,
  provinceAssemblage,
  type TreeOfLife,
} from '../life/tree-of-life/index.ts';
import { sampleCoarse } from '../terrain/layers.ts';
import { computeEcologyConfigHash } from './codec.ts';
import {
  buildFoodWeb,
  ECOLOGY_ROLE_ID,
  type EcologyFoodWeb,
  type EcologySpeciesEntry,
} from './food-web.ts';
import { fillEcologyGridCellsWasm } from './init-wasm/runtime.ts';
import {
  computeEcologyLayout,
  ECOLOGY_DEFAULT_MAX_CELLS,
  ECOLOGY_DEFAULT_STEP_GAME_S,
  ECOLOGY_DEFAULT_WARMUP_STEPS,
  ECOLOGY_MAX_SPECIES,
  ECOLOGY_Q_MAX,
  type EcologyGridLayout,
} from './layout.ts';
import {
  isOneillOptionBWindowAtS,
  oneillEcologyBandPairCount,
  resolveEcologyProfileForSpec,
} from './profiles.ts';
import {
  createSeasonForcing,
  deriveSeasonCycle,
  evalSeasonForcing,
  type SeasonCycle,
  type SeasonForcing,
} from './season.ts';
import { stepEcologyColsWasm } from './wasm/runtime.ts';

const Q16_ONE = 65_536;
const ROLE_PRODUCER = ECOLOGY_ROLE_ID.producer;
const ROLE_FILTER_FEEDER = ECOLOGY_ROLE_ID['filter-feeder'];
const ROLE_SCAVENGER = ECOLOGY_ROLE_ID.scavenger;
const ROLE_DECOMPOSER = ECOLOGY_ROLE_ID.decomposer;

/** Default per-step environmental damage recovery rate in Q0.16 (~0.25% per step). */
const DEFAULT_DAMAGE_RECOVERY_Q16 = 164;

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

// Reusable module-level scratch buffers for zero-allocation synchronous stepping.
const scratchSeason = createSeasonForcing();
const scratchMigrated = new Int32Array(ECOLOGY_MAX_SPECIES);
const scratchDynSuit = new Int32Array(ECOLOGY_MAX_SPECIES);
const scratchGain = new Int32Array(ECOLOGY_MAX_SPECIES);
const scratchLoss = new Int32Array(ECOLOGY_MAX_SPECIES);
const scratchMigRate = new Uint16Array(ECOLOGY_MAX_SPECIES);
const scratchEffGrowth = new Uint16Array(ECOLOGY_MAX_SPECIES);
const scratchBaseMort = new Uint16Array(ECOLOGY_MAX_SPECIES);
let scratchLinkIntake = new Uint16Array(ECOLOGY_MAX_SPECIES * 4);
let scratchColW = new Uint16Array(0);
let scratchColC = new Uint16Array(0);
let scratchColE = new Uint16Array(0);

function ensureColScratch(len: number): void {
  if (scratchColC.length < len) {
    scratchColW = new Uint16Array(len);
    scratchColC = new Uint16Array(len);
    scratchColE = new Uint16Array(len);
  }
}

function fillColDynSuit(
  col: number,
  rows: number,
  speciesCount: number,
  suitArr: Uint16Array,
  tempArr: Int16Array,
  optTemp: Int16Array,
  invTol: Uint16Array,
  seasonTempDelta: number,
  wetBlend: number,
  hasTempShift: boolean,
  hasWetShift: boolean,
  out: Uint16Array,
): void {
  const colOff = col * rows;
  if (!hasTempShift && !hasWetShift) {
    const start = colOff * speciesCount;
    const len = rows * speciesCount;
    for (let i = 0; i < len; i++) {
      out[i] = suitArr[start + i] as number;
    }
    return;
  }
  const wetHalf = wetBlend >>> 1;
  const wetWide = wetBlend > 65_535;
  for (let row = 0; row < rows; row++) {
    const cell = colOff + row;
    const tC = tempArr[cell] as number;
    const srcBase = cell * speciesCount;
    const dstBase = row * speciesCount;
    for (let sp = 0; sp < speciesCount; sp++) {
      let suit = suitArr[srcBase + sp] as number;
      if (suit === 0) {
        out[dstBase + sp] = 0;
        continue;
      }
      if (hasTempShift) {
        const optT = optTemp[sp] as number;
        const dBaseRaw = tC - optT;
        const dBase = dBaseRaw < 0 ? -dBaseRaw : dBaseRaw;
        const dNowRaw = tC + seasonTempDelta - optT;
        const dNow = dNowRaw < 0 ? -dNowRaw : dNowRaw;
        const delta = dBase - dNow;
        if (delta !== 0) {
          const mag = delta < 0 ? -delta : delta;
          const tol = invTol[sp] as number;
          // Saturate cleanly before Math.imul wraps uint32 modulo 2^32 for huge finite temp deltas.
          const shift =
            mag >= 131_072 || mag * tol >= 131_072
              ? ECOLOGY_Q_MAX
              : (Math.imul(mag, tol) >>> 0) >>> 1;
          suit = delta > 0 ? suit + shift : suit - shift;
        }
      }
      if (suit <= 0) {
        out[dstBase + sp] = 0;
        continue;
      }
      if (suit > ECOLOGY_Q_MAX) suit = ECOLOGY_Q_MAX;
      if (hasWetShift) {
        suit = wetWide
          ? (Math.imul(suit, wetHalf) >>> 0) >>> 15
          : (Math.imul(suit, wetBlend) >>> 0) >>> 16;
        if (suit > ECOLOGY_Q_MAX) suit = ECOLOGY_Q_MAX;
      }
      out[dstBase + sp] = suit;
    }
  }
}

/** Unsigned Q0.16 × Q0.16 -> Q0.16 product; cannot overflow uint32 for inputs <= 65_535. */
function mulQ16(a: number, b: number): number {
  return (Math.imul(a, b) >>> 0) >>> 16;
}

/** Scales an unsigned Q0.16 value `a` (`0..65_535`) by a wider Q16 multiplier `scale` (`0..131_072`). */
function scaleQ16(a: number, scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 0;
  const clamped = scale > 131_072 ? 131_072 : Math.floor(scale);
  if (clamped <= 65_535) return (Math.imul(a, clamped) >>> 0) >>> 16;
  const half = clamped >>> 1;
  const prod = (Math.imul(a, half) >>> 0) >>> 15;
  return Math.min(prod, ECOLOGY_Q_MAX);
}

function validateStepScale(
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

function computeStaticSuitability(
  tempC: number,
  wetnessQ16: number,
  landMaskQ16: number,
  sp: EcologySpeciesEntry,
): number {
  const dt = Math.abs(tempC - sp.optimalTempC);
  const tempFit = clamp(1 - dt / Math.max(4, sp.tempToleranceC * 1.5), 0.05, 1);

  const wetDiff = Math.abs(wetnessQ16 - sp.optimalWetnessQ16) / Q16_ONE;
  const wetFit = clamp(1 - wetDiff * 0.9, 0.15, 1);

  const land = landMaskQ16 / ECOLOGY_Q_MAX;
  let habFit: number;
  if (sp.habitat === 'sea') {
    habFit = 1 - land;
  } else if (sp.habitat === 'air') {
    habFit = 0.45 + 0.55 * land;
  } else {
    habFit = land;
  }
  return Math.max(
    0,
    Math.min(ECOLOGY_Q_MAX, Math.round(tempFit * wetFit * habFit * ECOLOGY_Q_MAX)),
  );
}

const SEED_BATCH_CELLS = 2048;
const seedSNormScratch = new Float64Array(SEED_BATCH_CELLS);
const seedUNormScratch = new Float64Array(SEED_BATCH_CELLS);
const seedDomScratch = new Int32Array(SEED_BATCH_CELLS);
const seedCellSScratch = new Int32Array(SEED_BATCH_CELLS);
const seedCellUScratch = new Int32Array(SEED_BATCH_CELLS);
const seedAmpScratch = new Float64Array(SEED_BATCH_CELLS);
const seedRidgeScratch = new Float64Array(SEED_BATCH_CELLS);

interface CompiledAssemblage {
  readonly slots: Uint8Array;
  readonly weightsQ16: Uint16Array;
}

function compileAssemblage(assem: ProvinceAssemblage, foodWeb: EcologyFoodWeb): CompiledAssemblage {
  const members = assem.members;
  const maxLen = members.length;
  const slotsTmp = new Uint8Array(maxLen);
  const weightsTmp = new Uint16Array(maxLen);
  let count = 0;
  for (let m = 0; m < maxLen; m++) {
    const mem = members[m];
    if (!mem) continue;
    const slot = foodWeb.slotById.get(mem.speciesId);
    if (slot === undefined) continue;
    slotsTmp[count] = slot;
    weightsTmp[count] = Math.min(
      ECOLOGY_Q_MAX,
      Math.round(clamp(mem.abundance * 2.2, 0.04, 0.85) * ECOLOGY_Q_MAX),
    );
    count++;
  }
  return {
    slots: slotsTmp.subarray(0, count),
    weightsQ16: weightsTmp.subarray(0, count),
  };
}

function seedCellFromCompiled(
  compiled: CompiledAssemblage,
  suitabilityQ16: Uint16Array,
  current: Uint16Array,
  carryingScale: Uint16Array,
  base: number,
): void {
  const slots = compiled.slots;
  const weights = compiled.weightsQ16;
  for (let m = 0; m < slots.length; m++) {
    const slot = slots[m] as number;
    const suit = suitabilityQ16[base + slot] as number;
    if (suit === 0) continue;
    const cap = mulQ16(suit, carryingScale[slot] as number);
    const seeded = mulQ16(cap, weights[m] as number);
    if (seeded > (current[base + slot] as number)) {
      current[base + slot] = seeded;
    }
  }
}

function seedEcologyInitialPopulations(
  ctx: RingContext,
  tree: TreeOfLife,
  foodWeb: EcologyFoodWeb,
  cols: number,
  rows: number,
  speciesCount: number,
  suitabilityQ16: Uint16Array,
  current: Uint16Array,
  resolveAssemblage: (
    treeArg: TreeOfLife,
    style: ProvinceStyleEntry['data'],
    seed: Seed,
  ) => ProvinceAssemblage,
): void {
  const compiledIntCache = new Map<number, CompiledAssemblage>();
  const compiledStrCache = new Map<string, CompiledAssemblage>();
  const carryingScale = foodWeb.carryingScaleQ16;
  const styles = ctx.provinceStyles;
  const specSeed = ctx.spec.seed;

  if (rows <= SEED_BATCH_CELLS) {
    const rowUNorms = new Float64Array(rows);
    for (let row = 0; row < rows; row++) {
      rowUNorms[row] = ((row + 0.5) / rows) * 2 - 1;
    }
    const maxCols = Math.max(1, Math.floor(SEED_BATCH_CELLS / rows));
    for (let startCol = 0; startCol < cols; startCol += maxCols) {
      const colCount = Math.min(maxCols, cols - startCol);
      const chunkCells = colCount * rows;
      let p = 0;
      for (let lc = 0; lc < colCount; lc++) {
        const sNorm = (startCol + lc + 0.5) / cols;
        seedSNormScratch.fill(sNorm, p, p + rows);
        seedUNormScratch.set(rowUNorms, p);
        p += rows;
      }
      sampleProvinceBatch(
        ctx,
        seedSNormScratch,
        seedUNormScratch,
        chunkCells,
        seedDomScratch,
        seedCellSScratch,
        seedCellUScratch,
        seedAmpScratch,
        seedRidgeScratch,
      );
      const cellOffset = startCol * rows;
      for (let k = 0; k < chunkCells; k++) {
        const styleEntry = styles[seedDomScratch[k] as number] as ProvinceStyleEntry | undefined;
        if (!styleEntry) continue;
        const cellS = seedCellSScratch[k] as number;
        const cellU = seedCellUScratch[k] as number;
        const canNumKey =
          styleEntry.index >= 0 &&
          styleEntry.index < 64 &&
          cellS >= 0 &&
          cellS < 0x10_0000 &&
          cellU >= -512 &&
          cellU < 512;
        const numKey = canNumKey ? (cellS * 1024 + (cellU + 512)) * 64 + styleEntry.index : -1;
        let compiled = canNumKey
          ? compiledIntCache.get(numKey)
          : compiledStrCache.get(`${styleEntry.index}:${cellS}:${cellU}`);
        if (!compiled) {
          const provSeed = deriveSeed(specSeed, 'ecology:province', cellS, cellU);
          compiled = compileAssemblage(resolveAssemblage(tree, styleEntry.data, provSeed), foodWeb);
          if (canNumKey) {
            compiledIntCache.set(numKey, compiled);
          } else {
            compiledStrCache.set(`${styleEntry.index}:${cellS}:${cellU}`, compiled);
          }
        }
        seedCellFromCompiled(
          compiled,
          suitabilityQ16,
          current,
          carryingScale,
          (cellOffset + k) * speciesCount,
        );
      }
    }
    return;
  }

  const blendScratch = createProvinceBlend();
  for (let col = 0; col < cols; col++) {
    const sNorm = (col + 0.5) / cols;
    for (let row = 0; row < rows; row++) {
      const uNorm = ((row + 0.5) / rows) * 2 - 1;
      const cell = col * rows + row;
      sampleProvinceInto(ctx, sNorm, uNorm, blendScratch);
      const styleEntry = styles[blendScratch.dominantIndex] as ProvinceStyleEntry | undefined;
      if (!styleEntry) continue;
      const cacheKey = `${styleEntry.index}:${blendScratch.cellS}:${blendScratch.cellU}`;
      let compiled = compiledStrCache.get(cacheKey);
      if (!compiled) {
        const provSeed = deriveSeed(
          specSeed,
          'ecology:province',
          blendScratch.cellS,
          blendScratch.cellU,
        );
        compiled = compileAssemblage(resolveAssemblage(tree, styleEntry.data, provSeed), foodWeb);
        compiledStrCache.set(cacheKey, compiled);
      }
      seedCellFromCompiled(compiled, suitabilityQ16, current, carryingScale, cell * speciesCount);
    }
  }
}

/**
 * Allocates and initialises a deterministic whole-ring coarse ecology grid from `ctx` and `tree`,
 * seeds starting abundances from province assemblages, and runs `warmupSteps` (default 16) before
 * resetting `stepIndex = 0` so fresh links start in a rough ecological balance.
 */
export function createEcologyGrid(
  ctx: RingContext,
  tree: TreeOfLife,
  opts: CreateEcologyGridOptions = {},
): EcologyGrid {
  return createEcologyGridCore(ctx, tree, opts, true);
}

/**
 * Pure TypeScript reference path for `createEcologyGrid` (used as transparent fallback when
 * synchronous WebAssembly compilation is unavailable or bounds exceed kernel capacities).
 */
export function createEcologyGridTs(
  ctx: RingContext,
  tree: TreeOfLife,
  opts: CreateEcologyGridOptions = {},
): EcologyGrid {
  return createEcologyGridCore(ctx, tree, opts, false);
}

function createEcologyGridCore(
  ctx: RingContext,
  tree: TreeOfLife,
  opts: CreateEcologyGridOptions,
  allowWasm: boolean,
): EcologyGrid {
  const stepGameS = opts.stepGameS ?? ECOLOGY_DEFAULT_STEP_GAME_S;
  if (!Number.isFinite(stepGameS) || stepGameS <= 0) {
    throw new RangeError(`createEcologyGrid: invalid stepGameS ${stepGameS}`);
  }
  const warmupSteps = opts.warmupSteps ?? ECOLOGY_DEFAULT_WARMUP_STEPS;
  if (!Number.isInteger(warmupSteps) || warmupSteps < 0) {
    throw new RangeError(`createEcologyGrid: invalid warmupSteps ${warmupSteps}`);
  }

  const foodWeb = buildFoodWeb(tree, { maxSpecies: opts.maxSpecies });
  const layout = computeEcologyLayout(
    ctx.spec.circumferenceM,
    ctx.spec.widthM,
    foodWeb.species.length,
    {
      maxCells: opts.maxCells ?? ECOLOGY_DEFAULT_MAX_CELLS,
      targetCellSizeM: opts.targetCellSizeM,
    },
  );
  const profile = resolveEcologyProfileForSpec(ctx.spec);
  const optBPairs = oneillEcologyBandPairCount(ctx.spec);
  const rawSeason = opts.seasonOverride ?? deriveSeasonCycle(ctx.spec);
  const season: SeasonCycle =
    !opts.seasonOverride && profile.seasonalityScale !== 1
      ? {
          kind: rawSeason.kind,
          periodGameS: rawSeason.periodGameS,
          phaseOffsetQ16: rawSeason.phaseOffsetQ16,
          tempAmplitudeC:
            Math.round(clamp(rawSeason.tempAmplitudeC * profile.seasonalityScale, 0.5, 22) * 10) /
            10,
          wetnessAmplitudeQ16: Math.round(
            clamp(rawSeason.wetnessAmplitudeQ16 * profile.seasonalityScale, 0, 32_768),
          ),
          insolationAmplitudeQ16: Math.round(
            clamp(rawSeason.insolationAmplitudeQ16 * profile.seasonalityScale, 0, 32_768),
          ),
        }
      : rawSeason;

  const { cols, rows, cellCount, speciesCount } = layout;
  const totalSlots = cellCount * speciesCount;
  const baseTempC = new Int16Array(cellCount);
  const baseWetnessQ16 = new Uint16Array(cellCount);
  const landMaskQ16 = new Uint16Array(cellCount);
  const suitabilityQ16 = new Uint16Array(totalSlots);
  const current = new Uint16Array(totalSlots);
  const next = new Uint16Array(totalSlots);
  const damageQ16 = new Uint16Array(cellCount);

  const optTempTenths = new Int16Array(speciesCount);
  const invTempTolQ16 = new Uint16Array(speciesCount);
  for (let sp = 0; sp < speciesCount; sp++) {
    const entry = foodWeb.species[sp] as EcologySpeciesEntry;
    optTempTenths[sp] = Math.round(entry.optimalTempC * 10);
    // Suitability shift per tenth-°C change: Q16 / (15 * tempToleranceC).
    invTempTolQ16[sp] = Math.max(
      1,
      Math.min(ECOLOGY_Q_MAX, Math.round(Q16_ONE / Math.max(40, entry.tempToleranceC * 15))),
    );
  }

  const resolveAssemblage = opts.assemblageFor ?? provinceAssemblage;
  const prodScale = profile.productivityScale;
  let usedWasmInit = false;

  if (allowWasm) {
    const climate = ringClimate(ctx);
    const useRingV1 = resolveNonDefaultGenerator(ctx.spec) === null;
    if (
      fillEcologyGridCellsWasm(
        ctx,
        climate,
        foodWeb,
        cols,
        rows,
        speciesCount,
        optBPairs,
        prodScale,
        useRingV1,
        baseTempC,
        baseWetnessQ16,
        landMaskQ16,
        suitabilityQ16,
      )
    ) {
      usedWasmInit = true;
      if (speciesCount > 0) {
        seedEcologyInitialPopulations(
          ctx,
          tree,
          foodWeb,
          cols,
          rows,
          speciesCount,
          suitabilityQ16,
          current,
          resolveAssemblage,
        );
      }
    }
  }

  if (!usedWasmInit) {
    const climateScratch = createClimateSample();
    const blendScratch = createProvinceBlend();
    const assemblageCache = new Map<string, ProvinceAssemblage>();

    for (let col = 0; col < cols; col++) {
      const sNorm = (col + 0.5) / cols;
      const colInOptBGlass =
        optBPairs > 0 && isOneillOptionBWindowAtS(ctx.spec, sNorm * ctx.spec.circumferenceM, 0);
      for (let row = 0; row < rows; row++) {
        const uNorm = ((row + 0.5) / rows) * 2 - 1;
        const cell = col * rows + row;
        const coarse = sampleCoarse(ctx, sNorm, uNorm);
        climateInto(ctx, sNorm, uNorm, climateScratch, coarse.heightM);

        const rawTemp = Number.isFinite(climateScratch.tempC) ? climateScratch.tempC : 15;
        const tempC = clamp(rawTemp, -100, 100);
        const rawWet = Number.isFinite(climateScratch.wetness) ? climateScratch.wetness : 0.5;
        const wetQ16 = Math.max(
          0,
          Math.min(ECOLOGY_Q_MAX, Math.round(clamp(rawWet, 0, 1) * ECOLOGY_Q_MAX)),
        );
        const rawHeight = Number.isFinite(coarse.heightM) ? coarse.heightM : 0;
        const landFrac = colInOptBGlass ? 0 : smoothstep(-40, 40, rawHeight - ctx.waterLevelM);
        const landQ16 = colInOptBGlass
          ? 0
          : Math.max(0, Math.min(ECOLOGY_Q_MAX, Math.round(landFrac * ECOLOGY_Q_MAX)));

        baseTempC[cell] = Math.round(tempC * 10);
        baseWetnessQ16[cell] = wetQ16;
        landMaskQ16[cell] = landQ16;

        if (speciesCount === 0) continue;

        const base = cell * speciesCount;
        for (let sp = 0; sp < speciesCount; sp++) {
          const entry = foodWeb.species[sp] as EcologySpeciesEntry;
          if (colInOptBGlass && entry.habitat !== 'air') {
            suitabilityQ16[base + sp] = 0;
            continue;
          }
          const rawSuit = computeStaticSuitability(tempC, wetQ16, landQ16, entry);
          suitabilityQ16[base + sp] =
            prodScale === 1
              ? rawSuit
              : Math.max(0, Math.min(ECOLOGY_Q_MAX, Math.round(rawSuit * prodScale)));
        }

        sampleProvinceInto(ctx, sNorm, uNorm, blendScratch);
        const styleEntry = ctx.provinceStyles[blendScratch.dominantIndex] as
          | ProvinceStyleEntry
          | undefined;
        if (styleEntry) {
          const cacheKey = `${styleEntry.index}:${blendScratch.cellS}:${blendScratch.cellU}`;
          let assem = assemblageCache.get(cacheKey);
          if (!assem) {
            const provSeed = deriveSeed(
              ctx.spec.seed,
              'ecology:province',
              blendScratch.cellS,
              blendScratch.cellU,
            );
            assem = resolveAssemblage(tree, styleEntry.data, provSeed);
            assemblageCache.set(cacheKey, assem);
          }
          for (let m = 0; m < assem.members.length; m++) {
            const mem = assem.members[m];
            if (!mem) continue;
            const slot = foodWeb.slotById.get(mem.speciesId);
            if (slot === undefined) continue;
            const suit = suitabilityQ16[base + slot] as number;
            if (suit === 0) continue;
            // Seed initial density proportional to assemblage weight, suitability, and carrying scale.
            const weightQ16 = Math.min(
              ECOLOGY_Q_MAX,
              Math.round(clamp(mem.abundance * 2.2, 0.04, 0.85) * ECOLOGY_Q_MAX),
            );
            const cap = mulQ16(suit, foodWeb.carryingScaleQ16[slot] as number);
            const seeded = mulQ16(cap, weightQ16);
            if (seeded > (current[base + slot] as number)) {
              current[base + slot] = seeded;
            }
          }
        }
      }
    }
  }

  const rk = ringKey(ctx.spec);
  const configHash = computeEcologyConfigHash({
    ringKey: rk,
    layout,
    stepGameS,
    season,
    foodWeb,
  });

  const grid: EcologyGrid = {
    ringKey: rk,
    seed: ctx.spec.seed,
    layout,
    season,
    stepGameS,
    foodWeb,
    baseTempC,
    baseWetnessQ16,
    landMaskQ16,
    suitabilityQ16,
    optTempTenths,
    invTempTolQ16,
    current,
    next,
    damageQ16,
    inStep: false,
    configHash,
    stepIndex: 0,
  };

  for (let w = 0; w < warmupSteps; w++) {
    stepEcologyGrid(grid);
  }
  grid.stepIndex = 0;
  return grid;
}

/**
 * Advances columns `[startCol, startCol + colCount)` of `grid` strictly from `grid.current`
 * into `grid.next` using pure 32-bit integer math and zero heap allocations (via synchronous
 * WAT Wasm kernel when available, falling back transparently to pure TypeScript).
 * Call `commitEcologyStep(grid)` after all columns `[0, layout.cols)` have been stepped.
 */
export function stepEcologyCols(
  grid: EcologyGrid,
  startCol: number,
  colCount: number,
  config?: Readonly<EcologyStepConfig>,
): void {
  stepEcologyColsCore(grid, startCol, colCount, config, true);
}

/**
 * Pure TypeScript reference path for `stepEcologyCols` (also used as transparent fallback when
 * synchronous WebAssembly compilation is unavailable or grid bounds exceed kernel tables).
 */
export function stepEcologyColsTs(
  grid: EcologyGrid,
  startCol: number,
  colCount: number,
  config?: Readonly<EcologyStepConfig>,
): void {
  stepEcologyColsCore(grid, startCol, colCount, config, false);
}

function stepEcologyColsCore(
  grid: EcologyGrid,
  startCol: number,
  colCount: number,
  config: Readonly<EcologyStepConfig> | undefined,
  allowWasm: boolean,
): void {
  const { cols, rows, speciesCount } = grid.layout;
  if (!Number.isSafeInteger(cols) || cols <= 0 || !Number.isSafeInteger(rows) || rows <= 0) {
    throw new RangeError(`stepEcologyCols: invalid layout ${cols}x${rows}`);
  }
  if (!Number.isInteger(startCol) || !Number.isInteger(colCount)) {
    throw new RangeError(
      `stepEcologyCols: startCol=${startCol} colCount=${colCount} must be integers`,
    );
  }
  if (colCount === 0) return;
  if (startCol < 0 || colCount < 0 || startCol + colCount > cols) {
    throw new RangeError(
      `stepEcologyCols: range [${startCol}, ${startCol + colCount}) out of [0, ${cols})`,
    );
  }

  const growthScale = validateStepScale('growthScaleQ16', config?.growthScaleQ16, Q16_ONE, 131_072);
  const intakeScale = validateStepScale('intakeScaleQ16', config?.intakeScaleQ16, Q16_ONE, 131_072);
  const mortalityScale = validateStepScale(
    'mortalityScaleQ16',
    config?.mortalityScaleQ16,
    Q16_ONE,
    131_072,
  );
  const migrationScale = validateStepScale(
    'migrationScaleQ16',
    config?.migrationScaleQ16,
    Q16_ONE,
    131_072,
  );
  const damageRecovery = validateStepScale(
    'damageRecoveryQ16',
    config?.damageRecoveryQ16,
    DEFAULT_DAMAGE_RECOVERY_Q16,
    ECOLOGY_Q_MAX,
  );

  const override = config?.seasonForcingOverride;
  let seasonTempDelta: number;
  let seasonWetScale: number;
  let seasonGrowthScale: number;
  if (override !== undefined) {
    if (!Number.isFinite(override.tempDeltaC)) {
      throw new RangeError(
        `stepEcologyCols: invalid seasonForcingOverride.tempDeltaC ${override.tempDeltaC}`,
      );
    }
    seasonTempDelta = Math.round(override.tempDeltaC);
    seasonWetScale = validateStepScale(
      'seasonForcingOverride.wetnessScaleQ16',
      override.wetnessScaleQ16,
      Q16_ONE,
      131_072,
    );
    seasonGrowthScale = validateStepScale(
      'seasonForcingOverride.growthScaleQ16',
      override.growthScaleQ16,
      Q16_ONE,
      131_072,
    );
  } else {
    const forcing = evalSeasonForcing(grid.season, grid.stepIndex, grid.stepGameS, scratchSeason);
    seasonTempDelta = forcing.tempDeltaC;
    seasonWetScale = forcing.wetnessScaleQ16;
    seasonGrowthScale = forcing.growthScaleQ16;
  }

  grid.inStep = true;
  if (speciesCount === 0) return;

  const runBiology = growthScale !== 0 || intakeScale !== 0 || mortalityScale !== 0;

  const curArr = grid.current;
  const nextArr = grid.next;
  const suitArr = grid.suitabilityQ16;
  const tempArr = grid.baseTempC;
  const damageArr = grid.damageQ16;
  const optTemp = grid.optTempTenths;
  const invTol = grid.invTempTolQ16;

  const fw = grid.foodWeb;
  const roleIds = fw.roleIds;
  const growthRates = fw.growthRateQ16;
  const mortRates = fw.mortalityRateQ16;
  const migRates = fw.migrationRateQ16;
  const carryingScales = fw.carryingScaleQ16;
  const linkCount = fw.linkConsumer.length;
  const linkCons = fw.linkConsumer;
  const linkRes = fw.linkResource;
  const linkIntake = fw.linkIntakeQ16;
  const linkEff = fw.linkEfficiencyQ16;

  // Hoist per-species and per-link effective rates once per slice call (zero per-cell recompute).
  let hasRecyclers = false;
  for (let sp = 0; sp < speciesCount; sp++) {
    scratchMigRate[sp] =
      migrationScale === Q16_ONE
        ? (migRates[sp] as number)
        : scaleQ16(migRates[sp] as number, migrationScale);
    scratchEffGrowth[sp] =
      growthScale === 0
        ? 0
        : scaleQ16(scaleQ16(growthRates[sp] as number, growthScale), seasonGrowthScale);
    scratchBaseMort[sp] =
      mortalityScale === 0 ? 0 : scaleQ16(mortRates[sp] as number, mortalityScale);
    const r = roleIds[sp] as number;
    if (r === ROLE_SCAVENGER || r === ROLE_DECOMPOSER) hasRecyclers = true;
  }
  if (intakeScale !== 0 && linkCount > 0) {
    if (scratchLinkIntake.length < linkCount) {
      scratchLinkIntake = new Uint16Array(linkCount);
    }
    for (let l = 0; l < linkCount; l++) {
      scratchLinkIntake[l] =
        intakeScale === Q16_ONE
          ? (linkIntake[l] as number)
          : scaleQ16(linkIntake[l] as number, intakeScale);
    }
  }

  const hasTempShift = seasonTempDelta !== 0;
  const hasWetShift = seasonWetScale !== Q16_ONE;
  const wetBlend = 49_152 + (seasonWetScale >>> 2);

  if (
    allowWasm &&
    stepEcologyColsWasm(
      grid,
      startCol,
      colCount,
      scratchMigRate,
      scratchEffGrowth,
      scratchBaseMort,
      scratchLinkIntake,
      seasonTempDelta,
      wetBlend,
      hasTempShift,
      hasWetShift,
      runBiology,
      growthScale !== 0,
      intakeScale !== 0,
      mortalityScale !== 0,
      hasRecyclers,
      damageRecovery,
    )
  ) {
    return;
  }

  // Sliding 3-column cache of seasonal `dynSuit` cuts redundant suitability evaluations by 5x.
  const colSlots = rows * speciesCount;
  ensureColScratch(colSlots);

  let colSuitW = scratchColW;
  let colSuitC = scratchColC;
  let colSuitE = scratchColE;
  const firstW = startCol === 0 ? cols - 1 : startCol - 1;
  const firstE = startCol + 1 === cols ? 0 : startCol + 1;
  fillColDynSuit(
    firstW,
    rows,
    speciesCount,
    suitArr,
    tempArr,
    optTemp,
    invTol,
    seasonTempDelta,
    wetBlend,
    hasTempShift,
    hasWetShift,
    colSuitW,
  );
  fillColDynSuit(
    startCol,
    rows,
    speciesCount,
    suitArr,
    tempArr,
    optTemp,
    invTol,
    seasonTempDelta,
    wetBlend,
    hasTempShift,
    hasWetShift,
    colSuitC,
  );
  fillColDynSuit(
    firstE,
    rows,
    speciesCount,
    suitArr,
    tempArr,
    optTemp,
    invTol,
    seasonTempDelta,
    wetBlend,
    hasTempShift,
    hasWetShift,
    colSuitE,
  );

  const endCol = startCol + colCount;
  const maxRow = rows - 1;

  for (let col = startCol; col < endCol; col++) {
    if (col > startCol) {
      // Shift sliding window: W <- C, C <- E, and compute only the new east column.
      const prevW = colSuitW;
      colSuitW = colSuitC;
      colSuitC = colSuitE;
      colSuitE = prevW;
      const nextE = col + 1 === cols ? 0 : col + 1;
      fillColDynSuit(
        nextE,
        rows,
        speciesCount,
        suitArr,
        tempArr,
        optTemp,
        invTol,
        seasonTempDelta,
        wetBlend,
        hasTempShift,
        hasWetShift,
        colSuitE,
      );
    }

    const westCol = col === 0 ? cols - 1 : col - 1;
    const eastCol = col + 1 === cols ? 0 : col + 1;
    const colOff = col * rows;
    const westOff = westCol * rows;
    const eastOff = eastCol * rows;

    for (let row = 0; row < rows; row++) {
      const cell = colOff + row;
      const cellW = westOff + row;
      const cellE = eastOff + row;
      const hasN = row > 0;
      const hasS = row < maxRow;
      const cellN = hasN ? cell - 1 : 0;
      const cellS = hasS ? cell + 1 : 0;

      const base = cell * speciesCount;
      const baseW = cellW * speciesCount;
      const baseE = cellE * speciesCount;
      const baseN = cellN * speciesCount;
      const baseS = cellS * speciesCount;
      const rowOff = row * speciesCount;
      const rowNOff = rowOff - speciesCount;
      const rowSOff = rowOff + speciesCount;

      // 1. Exact symmetric integer migration across orthogonal neighbours (toroidal s, clamped u).
      for (let sp = 0; sp < speciesCount; sp++) {
        const cur = curArr[base + sp] as number;
        const vW = curArr[baseW + sp] as number;
        const vE = curArr[baseE + sp] as number;
        const vN = hasN ? (curArr[baseN + sp] as number) : 0;
        const vS = hasS ? (curArr[baseS + sp] as number) : 0;

        if (cur === 0 && vW === 0 && vE === 0 && vN === 0 && vS === 0) {
          scratchMigrated[sp] = 0;
          scratchDynSuit[sp] = 0;
          continue;
        }

        const sC = colSuitC[rowOff + sp] as number;
        scratchDynSuit[sp] = sC;

        const mRate = scratchMigRate[sp] as number;
        if (mRate === 0) {
          scratchMigrated[sp] = cur;
          continue;
        }

        let val = cur;

        if (cur !== 0 || vW !== 0) {
          const sW = colSuitW[rowOff + sp] as number;
          if (cur !== 0) {
            let b = 32_768 + ((sW - sC) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val -= (Math.imul(cur, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
          if (vW !== 0) {
            let b = 32_768 + ((sC - sW) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val += (Math.imul(vW, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
        }
        if (cur !== 0 || vE !== 0) {
          const sE = colSuitE[rowOff + sp] as number;
          if (cur !== 0) {
            let b = 32_768 + ((sE - sC) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val -= (Math.imul(cur, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
          if (vE !== 0) {
            let b = 32_768 + ((sC - sE) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val += (Math.imul(vE, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
        }
        if (hasN && (cur !== 0 || vN !== 0)) {
          const sN = colSuitC[rowNOff + sp] as number;
          if (cur !== 0) {
            let b = 32_768 + ((sN - sC) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val -= (Math.imul(cur, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
          if (vN !== 0) {
            let b = 32_768 + ((sC - sN) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val += (Math.imul(vN, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
        }
        if (hasS && (cur !== 0 || vS !== 0)) {
          const sS = colSuitC[rowSOff + sp] as number;
          if (cur !== 0) {
            let b = 32_768 + ((sS - sC) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val -= (Math.imul(cur, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
          if (vS !== 0) {
            let b = 32_768 + ((sC - sS) >> 1);
            if (b < 8_192) b = 8_192;
            else if (b > 57_344) b = 57_344;
            val += (Math.imul(vS, ((Math.imul(mRate, b) >>> 0) >>> 16) >>> 2) >>> 0) >>> 16;
          }
        }

        scratchMigrated[sp] = val;
      }

      if (!runBiology) {
        for (let sp = 0; sp < speciesCount; sp++) {
          const v = scratchMigrated[sp] as number;
          nextArr[base + sp] = v <= 0 ? 0 : Math.min(v, ECOLOGY_Q_MAX);
        }
        continue;
      }

      // 2. Fixed-point logistic producer/filter-feeder growth, trophic links, mortality, damage.
      const dmg = damageArr[cell] as number;
      const healthQ16 = ECOLOGY_Q_MAX - dmg;

      for (let sp = 0; sp < speciesCount; sp++) {
        scratchGain[sp] = 0;
        scratchLoss[sp] = 0;
      }

      // Trophic transfers along foodWeb.links.
      if (intakeScale !== 0 && linkCount > 0) {
        for (let l = 0; l < linkCount; l++) {
          const cSlot = linkCons[l] as number;
          const rSlot = linkRes[l] as number;
          const cVal = scratchMigrated[cSlot] as number;
          const rVal = scratchMigrated[rSlot] as number;
          if (cVal <= 0 || rVal <= 0) continue;
          const clampedC = Math.min(cVal, ECOLOGY_Q_MAX);
          const clampedR = Math.min(rVal, ECOLOGY_Q_MAX);
          const enc = (Math.imul(clampedC, clampedR) >>> 0) >>> 16;
          const eat = (Math.imul(enc, scratchLinkIntake[l] as number) >>> 0) >>> 16;
          if (eat <= 0) continue;
          scratchLoss[rSlot] = (scratchLoss[rSlot] as number) + eat;
          scratchGain[cSlot] =
            (scratchGain[cSlot] as number) + ((Math.imul(eat, linkEff[l] as number) >>> 0) >>> 16);
        }
      }

      let mortPool = 0;

      // Primary growth, crowding decay, and background mortality.
      for (let sp = 0; sp < speciesCount; sp++) {
        const cur = scratchMigrated[sp] as number;
        const gainSp = scratchGain[sp] as number;
        if (cur <= 0 && gainSp === 0) {
          nextArr[base + sp] = 0;
          continue;
        }
        const clampedCur = cur > ECOLOGY_Q_MAX ? ECOLOGY_Q_MAX : Math.max(cur, 0);
        const suit = scratchDynSuit[sp] as number;
        const role = roleIds[sp] as number;
        const cap = mulQ16(mulQ16(suit, carryingScales[sp] as number), healthQ16);

        let delta = gainSp - (scratchLoss[sp] as number);
        if (delta < -clampedCur) delta = -clampedCur;

        if ((role === ROLE_PRODUCER || role === ROLE_FILTER_FEEDER) && growthScale !== 0) {
          if (clampedCur < cap && cap > 0) {
            const headroomQ16 = Math.floor(((cap - clampedCur) * Q16_ONE) / cap);
            delta += mulQ16(mulQ16(clampedCur, scratchEffGrowth[sp] as number), headroomQ16);
          } else if (clampedCur > cap) {
            const excess = clampedCur - cap;
            const decay = mulQ16(excess, 12_288);
            delta -= decay;
            mortPool += decay;
          }
        } else if (clampedCur > cap) {
          const excess = clampedCur - cap;
          const decay = mulQ16(excess, 6_144);
          delta -= decay;
          mortPool += decay;
        }

        if (mortalityScale !== 0 && clampedCur > 0) {
          const baseMort = scratchBaseMort[sp] as number;
          const stressQ16 = Q16_ONE + (ECOLOGY_Q_MAX - suit);
          const effMort = scaleQ16(baseMort, stressQ16);
          const died = mulQ16(clampedCur, effMort);
          delta -= died;
          mortPool += died;
        }

        const outVal = clampedCur + delta;
        nextArr[base + sp] = outVal <= 0 ? 0 : Math.min(outVal, ECOLOGY_Q_MAX);
      }

      // Scavengers & decomposers recycle a fraction of the cell's mortality pool.
      if (hasRecyclers && mortPool > 0 && intakeScale !== 0) {
        const clampedPool = Math.min(mortPool, ECOLOGY_Q_MAX);
        for (let sp = 0; sp < speciesCount; sp++) {
          const role = roleIds[sp] as number;
          if (role !== ROLE_SCAVENGER && role !== ROLE_DECOMPOSER) continue;
          const cur = nextArr[base + sp] as number;
          if (cur <= 0) continue;
          const cap = mulQ16(
            mulQ16(scratchDynSuit[sp] as number, carryingScales[sp] as number),
            healthQ16,
          );
          if (cur >= cap) continue;
          const recycle = mulQ16(clampedPool, role === ROLE_DECOMPOSER ? 16_384 : 12_288);
          const updated = cur + recycle;
          nextArr[base + sp] = Math.min(updated, cap);
        }
      }

      // Slow per-cell damage recovery (no neighbour reads `damageQ16`, so slice-independent).
      if (dmg > 0 && damageRecovery > 0) {
        const heal = mulQ16(dmg, damageRecovery) + 1;
        damageArr[cell] = dmg > heal ? dmg - heal : 0;
      }
    }
  }
}

/** Swaps double buffers (`current` <-> `next`), clears `grid.inStep`, and increments `grid.stepIndex` by 1. */
export function commitEcologyStep(grid: EcologyGrid): void {
  const prev = grid.current;
  grid.current = grid.next;
  grid.next = prev;
  grid.inStep = false;
  grid.stepIndex += 1;
}

/** Convenience helper executing one full whole-ring step across `[0, layout.cols)` and committing. */
export function stepEcologyGrid(grid: EcologyGrid, config?: Readonly<EcologyStepConfig>): void {
  stepEcologyCols(grid, 0, grid.layout.cols, config);
  commitEcologyStep(grid);
}

/**
 * Applies an integer abundance delta to `(col, row, speciesSlot)`, wrapping `col` modulo `cols`,
 * clamping `row` to `[0, rows - 1]`, and saturating the stored value to `[0, ECOLOGY_Q_MAX]`.
 */
export function applyCellDelta(
  grid: EcologyGrid,
  col: number,
  row: number,
  speciesSlot: number,
  deltaQ16: number,
): number {
  if (grid.inStep) {
    throw new Error('applyCellDelta: cannot mutate grid while grid.inStep is true');
  }
  const { cols, rows, speciesCount } = grid.layout;
  if (!Number.isInteger(speciesSlot) || speciesSlot < 0 || speciesSlot >= speciesCount) {
    throw new RangeError(`applyCellDelta: speciesSlot ${speciesSlot} out of [0, ${speciesCount})`);
  }
  if (!Number.isFinite(deltaQ16)) {
    throw new RangeError(`applyCellDelta: deltaQ16 must be finite, got ${deltaQ16}`);
  }
  if (!Number.isInteger(col) || !Number.isInteger(row)) {
    throw new RangeError(`applyCellDelta: col=${col} row=${row} must be integers`);
  }
  const wrappedCol = floorMod(col, cols);
  const clampedRow = row < 0 ? 0 : row >= rows ? rows - 1 : row;
  const idx = (wrappedCol * rows + clampedRow) * speciesCount + speciesSlot;
  const cur = grid.current[idx] as number;
  const nextVal = Math.round(cur + deltaQ16);
  const clamped = nextVal <= 0 ? 0 : Math.min(nextVal, ECOLOGY_Q_MAX);
  grid.current[idx] = clamped;
  return clamped;
}

/** Sets per-cell environmental damage (`0` healthy .. `ECOLOGY_Q_MAX` devastated). */
export function setCellDamage(
  grid: EcologyGrid,
  col: number,
  row: number,
  damageQ16: number,
): void {
  if (grid.inStep) {
    throw new Error('setCellDamage: cannot mutate grid while grid.inStep is true');
  }
  const { cols, rows } = grid.layout;
  if (!Number.isInteger(col) || !Number.isInteger(row)) {
    throw new RangeError(`setCellDamage: col=${col} row=${row} must be integers`);
  }
  if (!Number.isFinite(damageQ16)) {
    throw new RangeError(`setCellDamage: damageQ16 must be finite, got ${damageQ16}`);
  }
  const wrappedCol = floorMod(col, cols);
  const clampedRow = row < 0 ? 0 : row >= rows ? rows - 1 : row;
  const clamped = Math.max(0, Math.min(ECOLOGY_Q_MAX, Math.round(damageQ16)));
  grid.damageQ16[wrappedCol * rows + clampedRow] = clamped;
}

/**
 * Allocation-free query normalizing `grid.current` species abundances into `[0, 1]` inside `out`
 * at `(sNorm, uNorm)` (wrapping `sNorm` toroidally via `floorMod`, clamping `uNorm` to `[-1, 1]`).
 */
export function sampleEcologyInto(
  grid: EcologyGrid,
  sNorm: number,
  uNorm: number,
  out: Float32Array,
  opts?: Readonly<SampleEcologyOptions>,
): Float32Array {
  const { cols, rows, speciesCount } = grid.layout;
  if (!Number.isSafeInteger(cols) || cols <= 0 || !Number.isSafeInteger(rows) || rows <= 0) {
    throw new RangeError(`sampleEcologyInto: invalid layout ${cols}x${rows}`);
  }
  if (!Number.isFinite(sNorm) || !Number.isFinite(uNorm)) {
    throw new RangeError(`sampleEcologyInto: sNorm=${sNorm} uNorm=${uNorm} must be finite`);
  }
  if (out.length < speciesCount) {
    throw new RangeError(
      `sampleEcologyInto: out.length ${out.length} < speciesCount ${speciesCount}`,
    );
  }
  if (speciesCount === 0) return out;

  const sWrap = sNorm >= 0 && sNorm < 1 ? sNorm : floorMod(sNorm, 1);
  const uClamp = uNorm < -1 ? -1 : Math.min(uNorm, 1);
  const invQ = 1 / ECOLOGY_Q_MAX;
  const cur = grid.current;

  if (opts?.mode === 'nearest') {
    const col = Math.min(cols - 1, Math.floor(sWrap * cols));
    const row = Math.min(rows - 1, Math.floor((uClamp + 1) * 0.5 * rows));
    const base = (col * rows + row) * speciesCount;
    for (let sp = 0; sp < speciesCount; sp++) {
      out[sp] = (cur[base + sp] as number) * invQ;
    }
    return out;
  }

  // Bilinear interpolation across cell centres (wrapping s toroidally, clamping u at rim walls).
  const fx = sWrap * cols - 0.5;
  const fy = (uClamp + 1) * 0.5 * rows - 0.5;
  const c0Raw = Math.floor(fx);
  const tx = fx - c0Raw;
  const c0 = floorMod(c0Raw, cols);
  const c1 = c0 + 1 === cols ? 0 : c0 + 1;

  let r0: number;
  let r1: number;
  let ty: number;
  if (fy <= 0) {
    r0 = 0;
    r1 = 0;
    ty = 0;
  } else if (fy >= rows - 1) {
    r0 = rows - 1;
    r1 = rows - 1;
    ty = 0;
  } else {
    r0 = Math.floor(fy);
    r1 = r0 + 1;
    ty = fy - r0;
  }

  const w00 = (1 - tx) * (1 - ty) * invQ;
  const w10 = tx * (1 - ty) * invQ;
  const w01 = (1 - tx) * ty * invQ;
  const w11 = tx * ty * invQ;

  const b00 = (c0 * rows + r0) * speciesCount;
  const b10 = (c1 * rows + r0) * speciesCount;
  const b01 = (c0 * rows + r1) * speciesCount;
  const b11 = (c1 * rows + r1) * speciesCount;

  for (let sp = 0; sp < speciesCount; sp++) {
    out[sp] =
      (cur[b00 + sp] as number) * w00 +
      (cur[b10 + sp] as number) * w10 +
      (cur[b01 + sp] as number) * w01 +
      (cur[b11 + sp] as number) * w11;
  }
  return out;
}

/** Exact integer sum of `speciesSlot` across every cell in `grid.current` (for tests/diagnostics). */
export function totalSpeciesMass(grid: EcologyGrid, speciesSlot: number): bigint {
  const { cellCount, speciesCount } = grid.layout;
  if (!Number.isInteger(speciesSlot) || speciesSlot < 0 || speciesSlot >= speciesCount) {
    throw new RangeError(
      `totalSpeciesMass: speciesSlot ${speciesSlot} out of [0, ${speciesCount})`,
    );
  }
  const cur = grid.current;
  let sum = 0n;
  for (let cell = 0; cell < cellCount; cell++) {
    sum += BigInt(cur[cell * speciesCount + speciesSlot] as number);
  }
  return sum;
}

export type { RingSpec };
