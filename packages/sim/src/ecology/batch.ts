// Pure-TypeScript ecology batch sampling, summary stats, and toroidal cellular dispersal
// (`@arcward/sim`, Design 70 JS_WINS_REVERT: replaced tree-shaken `ecology-kernel.wasm`).
import { floorMod } from '@arcward/core';
import { ECOLOGY_Q_MAX, type EcologyGrid } from '@arcward/worldgen';

const Q16_INV = 1 / ECOLOGY_Q_MAX;

export interface BatchSampleSummaryOutput {
  /** Normalized densities per query (`nQueries * speciesCount`). */
  readonly densities: Float32Array;
  /** Producer biomass totals per query (`nQueries`). */
  readonly totalProducer: Float32Array;
  /** Consumer + decomposer biomass totals per query (`nQueries`). */
  readonly totalConsumer: Float32Array;
  /** Dominant species slot index per query (`-1` when empty). */
  readonly dominantSlot: Int32Array;
  /** Dominant normalized abundance per query (`nQueries`). */
  readonly dominantDensity: Float32Array;
  /** Normalized cell environmental damage per query (`nQueries`). */
  readonly damage: Float32Array;
}

export interface DispersalStepParams {
  readonly startCol: number;
  readonly sliceCols: number;
  readonly prodBoostQ16: number;
  readonly mortDecayQ16: number;
  readonly dispersalQ16: number;
  readonly recoveryQ16: number;
}

export interface DispersalStepMetrics {
  readonly sumProducerQ16: number;
  readonly sumConsumerQ16: number;
  readonly sumDamageQ16: number;
  readonly usedWasm: boolean;
}

/** Allocates reusable output arrays for `N` batch spatial ecology queries. */
export function createBatchSampleSummaryOutput(
  nQueries: number,
  speciesCount: number,
): BatchSampleSummaryOutput {
  const safeN = Number.isFinite(nQueries) && nQueries > 0 ? Math.trunc(nQueries) : 1;
  const safeSp = Number.isFinite(speciesCount) && speciesCount > 0 ? Math.trunc(speciesCount) : 1;
  return {
    densities: new Float32Array(safeN * safeSp),
    totalProducer: new Float32Array(safeN),
    totalConsumer: new Float32Array(safeN),
    dominantSlot: new Int32Array(safeN),
    dominantDensity: new Float32Array(safeN),
    damage: new Float32Array(safeN),
  };
}

/** Evaluates `nQueries` bilinear `(sNorm, uNorm)` samples and biomass/dominant summaries. */
export function sampleAndSummarizeBatch(
  grid: EcologyGrid,
  coordsSNormUNorm: Float32Array,
  nQueries: number,
  out: BatchSampleSummaryOutput,
): BatchSampleSummaryOutput {
  const { cols, rows, speciesCount } = grid.layout;
  const safeQueries = Number.isFinite(nQueries) ? Math.trunc(nQueries) : 0;
  if (safeQueries <= 0 || cols <= 0 || rows <= 0 || speciesCount <= 0) return out;
  const maxQ = Math.min(
    safeQueries,
    Math.floor(coordsSNormUNorm.length / 2),
    Math.floor(out.densities.length / speciesCount),
    out.totalProducer.length,
    out.totalConsumer.length,
    out.dominantSlot.length,
    out.dominantDensity.length,
    out.damage.length,
  );
  if (maxQ <= 0) return out;
  const cur = grid.current;
  const dmg = grid.damageQ16;
  const species = grid.foodWeb.species;

  for (let q = 0; q < maxQ; q++) {
    const rawS = coordsSNormUNorm[q * 2] ?? 0;
    const rawU = coordsSNormUNorm[q * 2 + 1] ?? 0;
    const sNorm = Number.isFinite(rawS) ? rawS : 0;
    const uNorm = Number.isFinite(rawU) ? rawU : 0;
    const sFloor = sNorm - Math.floor(sNorm);
    const sWrap = sFloor >= 1 ? 0 : sFloor;
    const uClamp = Math.min(1, Math.max(-1, uNorm));

    const dmgCol = Math.min(cols - 1, Math.floor(sWrap * cols));
    const dmgRow = Math.min(rows - 1, Math.floor((uClamp + 1) * 0.5 * rows));
    out.damage[q] = (dmg[dmgCol * rows + dmgRow] ?? 0) * Q16_INV;

    const fx = sWrap * cols - 0.5;
    const fy = (uClamp + 1) * 0.5 * rows - 0.5;
    const c0Raw = Math.floor(fx);
    const tx = fx - c0Raw;
    const c0 = floorMod(c0Raw, cols);
    const c1 = c0 + 1 >= cols ? 0 : c0 + 1;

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

    const w00 = (1 - tx) * (1 - ty) * Q16_INV;
    const w10 = tx * (1 - ty) * Q16_INV;
    const w01 = (1 - tx) * ty * Q16_INV;
    const w11 = tx * ty * Q16_INV;

    const b00 = (c0 * rows + r0) * speciesCount;
    const b10 = (c1 * rows + r0) * speciesCount;
    const b01 = (c0 * rows + r1) * speciesCount;
    const b11 = (c1 * rows + r1) * speciesCount;

    const dBase = q * speciesCount;
    let totProd = 0;
    let totCons = 0;
    let domDens = 0;
    let domIdx = -1;

    for (let sp = 0; sp < speciesCount; sp++) {
      const val = Math.fround(
        (cur[b00 + sp] ?? 0) * w00 +
          (cur[b10 + sp] ?? 0) * w10 +
          (cur[b01 + sp] ?? 0) * w01 +
          (cur[b11 + sp] ?? 0) * w11,
      );
      out.densities[dBase + sp] = val;
      if (species[sp]?.role === 'producer') totProd += val;
      else totCons += val;
      if (val > domDens) {
        domDens = val;
        domIdx = sp;
      }
    }

    out.totalProducer[q] = totProd;
    out.totalConsumer[q] = totCons;
    out.dominantSlot[q] = domIdx;
    out.dominantDensity[q] = domDens;
  }
  return out;
}

/**
 * Executes Q0.16 cellular succession, 4-neighbor toroidal dispersal across `[startCol, startCol+sliceCols)`,
 * damage recovery, and single-pass biomass/damage totals in pure TypeScript.
 */
export function stepDispersalAndMetrics(
  grid: EcologyGrid,
  params: DispersalStepParams,
): DispersalStepMetrics {
  const { cols, rows, speciesCount } = grid.layout;
  const { startCol, sliceCols, prodBoostQ16, mortDecayQ16, dispersalQ16, recoveryQ16 } = params;
  const safeSliceCols =
    Number.isFinite(sliceCols) && cols > 0 ? Math.min(cols, Math.trunc(sliceCols)) : 0;
  const safeStartCol =
    Number.isFinite(startCol) && cols > 0 ? floorMod(Math.trunc(startCol), cols) : 0;
  if (safeSliceCols <= 0 || cols <= 0 || rows <= 0 || speciesCount <= 0) {
    return { sumProducerQ16: 0, sumConsumerQ16: 0, sumDamageQ16: 0, usedWasm: false };
  }

  const cur = grid.current;
  const next = grid.next;
  const dmg = grid.damageQ16;
  const species = grid.foodWeb.species;
  const isProd = new Uint8Array(speciesCount);
  for (let sp = 0; sp < speciesCount; sp++) {
    isProd[sp] = species[sp]?.role === 'producer' ? 1 : 0;
  }

  let sumProd = 0;
  let sumCons = 0;
  let sumDmg = 0;

  for (let k = 0; k < safeSliceCols; k++) {
    const col = floorMod(safeStartCol + k, cols);
    const wCol = col === 0 ? cols - 1 : col - 1;
    const eCol = col + 1 >= cols ? 0 : col + 1;

    for (let r = 0; r < rows; r++) {
      const nRow = r > 0 ? r - 1 : 0;
      const sRow = r + 1 < rows ? r + 1 : rows - 1;
      const cellIdx = col * rows + r;
      const rawD = dmg[cellIdx] ?? 0;
      const dNew = rawD > recoveryQ16 ? rawD - recoveryQ16 : 0;
      dmg[cellIdx] = dNew;
      sumDmg += dNew;
      const viab = 65_536 - (dNew >>> 1);

      const bC = cellIdx * speciesCount;
      const bN = (col * rows + nRow) * speciesCount;
      const bS = (col * rows + sRow) * speciesCount;
      const bW = (wCol * rows + r) * speciesCount;
      const bE = (eCol * rows + r) * speciesCount;

      for (let sp = 0; sp < speciesCount; sp++) {
        const v = cur[bC + sp] ?? 0;
        const vN = cur[bN + sp] ?? 0;
        const vS = cur[bS + sp] ?? 0;
        const vW = cur[bW + sp] ?? 0;
        const vE = cur[bE + sp] ?? 0;
        const lap = (vN + vS + vW + vE - 4 * v) >> 2;
        const dispDelta = (lap * dispersalQ16) >> 16;

        let bioDelta = 0;
        if (isProd[sp] !== 0) {
          const headroom = ((65_535 - v) * v) >>> 16;
          bioDelta = (((headroom * prodBoostQ16) >> 16) * viab) >> 16;
        } else {
          bioDelta = -((v * mortDecayQ16) >>> 16);
        }

        let vNext = v + bioDelta + dispDelta;
        if (vNext < 0) vNext = 0;
        if (vNext > 65_535) vNext = 65_535;
        next[bC + sp] = vNext;

        if (isProd[sp] !== 0) sumProd += vNext;
        else sumCons += vNext;
      }
    }
  }

  return {
    sumProducerQ16: sumProd,
    sumConsumerQ16: sumCons,
    sumDamageQ16: sumDmg,
    usedWasm: false,
  };
}
