// Pure-TS reference fallback for `seedEcologyInitialPopulations` when `ecology-seed-kernel.wasm`
// is disabled, unavailable, or a custom `assemblageFor` callback is provided (#6124).
import type { Seed } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { deriveSeed } from '@arcward/rng';
import {
  createProvinceBlend,
  type ProvinceStyleEntry,
  type RingContext,
  sampleProvinceBatch,
  sampleProvinceInto,
} from '../context/ring-context.ts';
import type { ProvinceAssemblage, TreeOfLife } from '../life/tree-of-life/index.ts';
import type { EcologyFoodWeb } from './food-web.ts';
import { ECOLOGY_Q_MAX } from './layout.ts';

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

function mulQ16(a: number, b: number): number {
  return (Math.imul(a, b) >>> 0) >>> 16;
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

/** Pure-TS reference path for seeding initial species abundances from province assemblages. */
export function seedEcologyInitialPopulationsTs(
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
