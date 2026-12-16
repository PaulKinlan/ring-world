// Whole-ring coarse ecology grid allocation, static habitat suitability, seeding, and warmup.
import { clamp, smoothstep } from '@arcward/detmath';
import { ringKey } from '@arcward/ringspec';
import { deriveSeed } from '@arcward/rng';
import { climateInto, createClimateSample, ringClimate } from '../climate/climate.ts';
import {
  createProvinceBlend,
  type ProvinceStyleEntry,
  type RingContext,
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
import { buildFoodWeb, type EcologySpeciesEntry } from './food-web.ts';
import { scratchSeason } from './grid-scratch.ts';
import { stepEcologyGrid } from './grid-step.ts';
import {
  type CreateEcologyGridOptions,
  DEFAULT_DAMAGE_RECOVERY_Q16,
  type EcologyGrid,
  mulQ16,
  Q16_ONE,
  scaleQ16,
} from './grid-types.ts';
import { fillEcologyGridCellsWasm } from './init-wasm/runtime.ts';
import {
  computeEcologyLayout,
  ECOLOGY_DEFAULT_MAX_CELLS,
  ECOLOGY_DEFAULT_STEP_GAME_S,
  ECOLOGY_DEFAULT_WARMUP_STEPS,
  ECOLOGY_Q_MAX,
} from './layout.ts';
import {
  isOneillOptionBWindowAtS,
  oneillEcologyBandPairCount,
  resolveEcologyProfileForSpec,
} from './profiles.ts';
import { deriveSeasonCycle, evalSeasonForcing, type SeasonCycle } from './season.ts';
import { seedEcologyInitialPopulationsTs } from './seed-ts.ts';
import { seedEcologyInitialPopulationsWasm } from './seed-wasm/runtime.ts';
import { warmupEcologyGridWasm } from './wasm/warmup.ts';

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
      if (
        speciesCount > 0 &&
        (resolveAssemblage !== provinceAssemblage ||
          !seedEcologyInitialPopulationsWasm(
            ctx,
            tree,
            foodWeb,
            cols,
            rows,
            speciesCount,
            suitabilityQ16,
            current,
          ))
      ) {
        seedEcologyInitialPopulationsTs(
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

  if (
    !allowWasm ||
    warmupSteps <= 0 ||
    speciesCount <= 0 ||
    !warmupEcologyGridWasm(
      grid,
      warmupSteps,
      DEFAULT_DAMAGE_RECOVERY_Q16,
      (stepIdx) => evalSeasonForcing(grid.season, stepIdx, grid.stepGameS, scratchSeason),
      scaleQ16,
    )
  ) {
    for (let w = 0; w < warmupSteps; w++) stepEcologyGrid(grid);
  }
  grid.stepIndex = 0;
  return grid;
}
