// Lazy synchronous WebAssembly runtime and TypeScript parity fallback for `@arcward/sim`
// ecology batch sampling, summary stats, and toroidal cellular succession/dispersal (#1484).
//
// `ecology-kernel.wasm` is < 4,096 B with zero external imports so
// `new WebAssembly.Module` compiles synchronously on main threads, Workers, and Node.
// Environments that forbid runtime Wasm compilation (e.g. `workerd`) fall back cleanly to TS.
import { floorMod } from '@arcward/core';
import { ECOLOGY_Q_MAX, type EcologyGrid } from '@arcward/worldgen';
import { SIM_ECOLOGY_KERNEL_WASM_B64 } from './bytes.ts';

const HEADER_BYTES = 64; // u8[64] roleIsProducer
const Q16_INV = 1 / ECOLOGY_Q_MAX;

interface EcologyWasmExports {
  readonly mem: WebAssembly.Memory;
  sampleAndSummarizeBatch(
    nQueries: number,
    cols: number,
    rows: number,
    spCount: number,
    curPtr: number,
    dmgPtr: number,
    queriesPtr: number,
    outDensPtr: number,
    outSummaryPtr: number,
  ): void;
  stepDispersalAndMetrics(
    cols: number,
    startCol: number,
    sliceCols: number,
    rows: number,
    spCount: number,
    curPtr: number,
    nextPtr: number,
    dmgPtr: number,
    outStatsPtr: number,
    prodBoostQ16: number,
    mortDecayQ16: number,
    dispQ16: number,
    recoveryQ16: number,
  ): void;
}

interface EcologyWasmRuntime {
  readonly exports: EcologyWasmExports;
  buf: ArrayBuffer;
  u8: Uint8Array;
  u16: Uint16Array;
  i32: Int32Array;
  f32: Float32Array;
  f64: Float64Array;
}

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

let forceTsFallback = false;
let cachedRuntime: EcologyWasmRuntime | null | undefined;

interface GridResidentCache {
  dirty: boolean;
  lastStepIndex: number;
  lastInStep: boolean;
  lastCols: number;
  lastRows: number;
  lastSp: number;
}

const residentCaches = new WeakMap<EcologyGrid, GridResidentCache>();
let lastSyncedGrid: EcologyGrid | null = null;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getRuntime(): EcologyWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(SIM_ECOLOGY_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as EcologyWasmExports;
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
      buf,
      u8: new Uint8Array(buf),
      u16: new Uint16Array(buf),
      i32: new Int32Array(buf),
      f32: new Float32Array(buf),
      f64: new Float64Array(buf),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

function refreshViews(rt: EcologyWasmRuntime): void {
  const curBuf = rt.exports.mem.buffer;
  if (curBuf !== rt.buf) {
    rt.buf = curBuf;
    rt.u8 = new Uint8Array(curBuf);
    rt.u16 = new Uint16Array(curBuf);
    rt.i32 = new Int32Array(curBuf);
    rt.f32 = new Float32Array(curBuf);
    rt.f64 = new Float64Array(curBuf);
  }
}

function ensureBytes(rt: EcologyWasmRuntime, totalBytes: number): void {
  refreshViews(rt);
  if (totalBytes <= rt.buf.byteLength) return;
  const missing = totalBytes - rt.buf.byteLength;
  const pages = Math.ceil(missing / 65_536);
  rt.exports.mem.grow(pages);
  refreshViews(rt);
}

function align8(n: number): number {
  return (n + 7) & ~7;
}

/** Forces pure-TypeScript fallback execution in tests to verify `workerd` compatibility parity. */
export function setEcologyWasmFallbackForTest(disabled: boolean): void {
  forceTsFallback = Boolean(disabled);
  lastSyncedGrid = null;
}

/** True when the synchronous Wasm ecology kernel compiled and is active. */
export function isSimEcologyWasmActive(): boolean {
  return getRuntime() !== null;
}

const MAX_WASM_SCRATCH_BYTES = 0x7fff_ff00;

/** Marks an `EcologyGrid` dirty so its resident Wasm mirror refreshes before the next query. */
export function markSimEcologyGridDirty(grid: EcologyGrid): void {
  if (!grid || typeof grid !== 'object') return;
  const c = residentCaches.get(grid);
  if (c) c.dirty = true;
}

/** Allocates reusable output arrays for `N` batch spatial ecology queries. */
export function createBatchSampleSummaryOutput(
  nQueries: number,
  speciesCount: number,
): BatchSampleSummaryOutput {
  const safeN = Number.isFinite(nQueries) && nQueries >= 1 ? Math.floor(nQueries) : 1;
  const safeSp = Number.isFinite(speciesCount) && speciesCount >= 1 ? Math.floor(speciesCount) : 1;
  return {
    densities: new Float32Array(safeN * safeSp),
    totalProducer: new Float32Array(safeN),
    totalConsumer: new Float32Array(safeN),
    dominantSlot: new Int32Array(safeN),
    dominantDensity: new Float32Array(safeN),
    damage: new Float32Array(safeN),
  };
}

function hasValidGridForBatch(grid: EcologyGrid | null | undefined): boolean {
  if (!grid || typeof grid !== 'object' || !grid.layout || !grid.foodWeb) return false;
  const { cols, rows, speciesCount } = grid.layout;
  return (
    Number.isInteger(cols) &&
    cols > 0 &&
    Number.isInteger(rows) &&
    rows > 0 &&
    Number.isInteger(speciesCount) &&
    speciesCount > 0 &&
    grid.current instanceof Uint16Array &&
    grid.damageQ16 instanceof Uint16Array &&
    Array.isArray(grid.foodWeb.species)
  );
}

function safeBatchQueryCount(
  nQueries: number,
  speciesCount: number,
  coordsSNormUNorm: Float32Array | null | undefined,
  out: BatchSampleSummaryOutput | null | undefined,
): number {
  if (
    !Number.isFinite(nQueries) ||
    nQueries <= 0 ||
    !(coordsSNormUNorm instanceof Float32Array) ||
    !out ||
    !(out.densities instanceof Float32Array) ||
    !(out.totalProducer instanceof Float32Array) ||
    !(out.totalConsumer instanceof Float32Array) ||
    !(out.dominantSlot instanceof Int32Array) ||
    !(out.dominantDensity instanceof Float32Array) ||
    !(out.damage instanceof Float32Array)
  ) {
    return 0;
  }
  return Math.min(
    Math.floor(nQueries),
    Math.floor(coordsSNormUNorm.length / 2),
    Math.floor(out.densities.length / speciesCount),
    out.totalProducer.length,
    out.totalConsumer.length,
    out.dominantSlot.length,
    out.dominantDensity.length,
    out.damage.length,
  );
}

/** Pure-TypeScript exact reference for `sampleAndSummarizeBatch`. */
export function sampleAndSummarizeBatchTs(
  grid: EcologyGrid,
  coordsSNormUNorm: Float32Array,
  nQueries: number,
  out: BatchSampleSummaryOutput,
): BatchSampleSummaryOutput {
  if (!hasValidGridForBatch(grid)) return out;
  const { cols, rows, speciesCount } = grid.layout;
  const safeN = safeBatchQueryCount(nQueries, speciesCount, coordsSNormUNorm, out);
  if (safeN <= 0) return out;
  const cur = grid.current;
  const dmg = grid.damageQ16;
  const species = grid.foodWeb.species;

  for (let q = 0; q < safeN; q++) {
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

function ensureGridPrefixSynced(
  rt: EcologyWasmRuntime,
  grid: EcologyGrid,
  curPtr: number,
  dmgPtr: number,
  alwaysSyncDmg: boolean,
): void {
  let cache = residentCaches.get(grid);
  if (!cache) {
    cache = {
      dirty: true,
      lastStepIndex: -1,
      lastInStep: false,
      lastCols: -1,
      lastRows: -1,
      lastSp: -1,
    };
    residentCaches.set(grid, cache);
  }

  const { cols, rows, speciesCount } = grid.layout;
  const needsSync =
    lastSyncedGrid !== grid ||
    cache.dirty ||
    cache.lastStepIndex !== grid.stepIndex ||
    cache.lastInStep !== grid.inStep ||
    cache.lastCols !== cols ||
    cache.lastRows !== rows ||
    cache.lastSp !== speciesCount;

  if (needsSync) {
    const species = grid.foodWeb.species;
    for (let sp = 0; sp < speciesCount; sp++) {
      rt.u8[sp] = species[sp]?.role === 'producer' ? 1 : 0;
    }
    rt.u16.set(grid.current, curPtr >>> 1);
    rt.u16.set(grid.damageQ16, dmgPtr >>> 1);
    cache.dirty = false;
    cache.lastStepIndex = grid.stepIndex;
    cache.lastInStep = grid.inStep;
    cache.lastCols = cols;
    cache.lastRows = rows;
    cache.lastSp = speciesCount;
    lastSyncedGrid = grid;
  } else if (alwaysSyncDmg) {
    rt.u16.set(grid.damageQ16, dmgPtr >>> 1);
  }
}

/**
 * Evaluates `nQueries` bilinear `(sNorm, uNorm)` samples + biomass/dominant summaries using
 * the synchronous WAT/WASM kernel with incremental dirty-tracked grid caching, or exact TS fallback.
 */
export function sampleAndSummarizeBatch(
  grid: EcologyGrid,
  coordsSNormUNorm: Float32Array,
  nQueries: number,
  out: BatchSampleSummaryOutput,
): BatchSampleSummaryOutput {
  if (!hasValidGridForBatch(grid)) return out;
  const { cols, rows, speciesCount } = grid.layout;
  const safeN = safeBatchQueryCount(nQueries, speciesCount, coordsSNormUNorm, out);
  if (safeN <= 0) return out;

  const rt = getRuntime();
  const minCurLen = cols * rows * speciesCount;
  const minDmgLen = cols * rows;
  if (
    !rt ||
    speciesCount > 64 ||
    grid.current.length < minCurLen ||
    grid.damageQ16.length < minDmgLen
  ) {
    return sampleAndSummarizeBatchTs(grid, coordsSNormUNorm, safeN, out);
  }

  for (let i = 0; i < safeN * 2; i++) {
    if (!Number.isFinite(coordsSNormUNorm[i] ?? 0)) {
      return sampleAndSummarizeBatchTs(grid, coordsSNormUNorm, safeN, out);
    }
  }

  const curBytes = grid.current.byteLength;
  const dmgBytes = grid.damageQ16.byteLength;
  const queriesBytes = safeN * 8;
  const outDensBytes = safeN * speciesCount * 4;
  const outSummaryBytes = safeN * 20;

  const rawTotal =
    HEADER_BYTES + curBytes + dmgBytes + queriesBytes + outDensBytes + outSummaryBytes + 64;
  if (!Number.isFinite(rawTotal) || rawTotal > MAX_WASM_SCRATCH_BYTES) {
    return sampleAndSummarizeBatchTs(grid, coordsSNormUNorm, safeN, out);
  }

  const curPtr = align8(HEADER_BYTES);
  const dmgPtr = align8(curPtr + curBytes);
  const queriesPtr = align8(dmgPtr + dmgBytes);
  const outDensPtr = align8(queriesPtr + queriesBytes);
  const outSummaryPtr = align8(outDensPtr + outDensBytes);
  const totalBytes = outSummaryPtr + outSummaryBytes;

  try {
    ensureBytes(rt, totalBytes);
    ensureGridPrefixSynced(rt, grid, curPtr, dmgPtr, true);

    rt.f32.set(coordsSNormUNorm.subarray(0, safeN * 2), queriesPtr >>> 2);

    rt.exports.sampleAndSummarizeBatch(
      safeN,
      cols,
      rows,
      speciesCount,
      curPtr,
      dmgPtr,
      queriesPtr,
      outDensPtr,
      outSummaryPtr,
    );

    const densBaseF32 = outDensPtr >>> 2;
    out.densities.set(rt.f32.subarray(densBaseF32, densBaseF32 + safeN * speciesCount));

    const sumBaseWord = outSummaryPtr >>> 2;
    out.totalProducer.set(rt.f32.subarray(sumBaseWord, sumBaseWord + safeN));
    out.totalConsumer.set(rt.f32.subarray(sumBaseWord + safeN, sumBaseWord + safeN * 2));
    out.dominantSlot.set(rt.i32.subarray(sumBaseWord + safeN * 2, sumBaseWord + safeN * 3));
    out.dominantDensity.set(rt.f32.subarray(sumBaseWord + safeN * 3, sumBaseWord + safeN * 4));
    out.damage.set(rt.f32.subarray(sumBaseWord + safeN * 4, sumBaseWord + safeN * 5));

    return out;
  } catch {
    return sampleAndSummarizeBatchTs(grid, coordsSNormUNorm, safeN, out);
  }
}

function safeIntOrZero(v: number): number {
  return Number.isFinite(v) ? Math.trunc(v) : 0;
}

/** Pure-TypeScript exact reference for `stepDispersalAndMetrics`. */
export function stepDispersalAndMetricsTs(
  grid: EcologyGrid,
  params: DispersalStepParams,
): DispersalStepMetrics {
  if (!hasValidGridForBatch(grid) || !(grid.next instanceof Uint16Array) || !params) {
    return { sumProducerQ16: 0, sumConsumerQ16: 0, sumDamageQ16: 0, usedWasm: false };
  }
  const { cols, rows, speciesCount } = grid.layout;
  const startCol = safeIntOrZero(params.startCol);
  const sliceCols = Number.isFinite(params.sliceCols) ? Math.floor(params.sliceCols) : 0;
  const prodBoostQ16 = safeIntOrZero(params.prodBoostQ16);
  const mortDecayQ16 = safeIntOrZero(params.mortDecayQ16);
  const dispersalQ16 = safeIntOrZero(params.dispersalQ16);
  const recoveryQ16 = safeIntOrZero(params.recoveryQ16);
  if (sliceCols <= 0 || cols <= 0 || rows <= 0 || speciesCount <= 0) {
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

  for (let k = 0; k < sliceCols; k++) {
    const col = floorMod(startCol + k, cols);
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

/**
 * Executes Q0.16 cellular succession, 4-neighbor toroidal dispersal across `[startCol, startCol+sliceCols)`,
 * damage recovery, and single-pass biomass/damage totals via WAT/WASM or exact TS fallback.
 */
export function stepDispersalAndMetrics(
  grid: EcologyGrid,
  params: DispersalStepParams,
): DispersalStepMetrics {
  if (!hasValidGridForBatch(grid) || !(grid.next instanceof Uint16Array) || !params) {
    return { sumProducerQ16: 0, sumConsumerQ16: 0, sumDamageQ16: 0, usedWasm: false };
  }
  const { cols, rows, speciesCount } = grid.layout;
  const startCol = safeIntOrZero(params.startCol);
  const sliceCols = Number.isFinite(params.sliceCols) ? Math.floor(params.sliceCols) : 0;
  const prodBoostQ16 = safeIntOrZero(params.prodBoostQ16);
  const mortDecayQ16 = safeIntOrZero(params.mortDecayQ16);
  const dispersalQ16 = safeIntOrZero(params.dispersalQ16);
  const recoveryQ16 = safeIntOrZero(params.recoveryQ16);
  if (sliceCols <= 0 || cols <= 0 || rows <= 0 || speciesCount <= 0) {
    return { sumProducerQ16: 0, sumConsumerQ16: 0, sumDamageQ16: 0, usedWasm: false };
  }

  const rt = getRuntime();
  const minSlotLen = cols * rows * speciesCount;
  const minDmgLen = cols * rows;
  if (
    !rt ||
    speciesCount > 64 ||
    grid.current.length < minSlotLen ||
    grid.next.length < minSlotLen ||
    grid.damageQ16.length < minDmgLen
  ) {
    return stepDispersalAndMetricsTs(grid, params);
  }

  const curBytes = grid.current.byteLength;
  const dmgBytes = grid.damageQ16.byteLength;
  const nextBytes = grid.next.byteLength;
  const statsBytes = 24;
  const rawTotal = HEADER_BYTES + curBytes + dmgBytes + nextBytes + statsBytes + 64;
  if (!Number.isFinite(rawTotal) || rawTotal > MAX_WASM_SCRATCH_BYTES) {
    return stepDispersalAndMetricsTs(grid, params);
  }

  const curPtr = align8(HEADER_BYTES);
  const dmgPtr = align8(curPtr + curBytes);
  const nextPtr = align8(dmgPtr + dmgBytes);
  const statsPtr = align8(nextPtr + nextBytes);
  const totalBytes = statsPtr + statsBytes;
  const startNorm = floorMod(startCol, cols);

  try {
    ensureBytes(rt, totalBytes);
    ensureGridPrefixSynced(rt, grid, curPtr, dmgPtr, true);

    rt.exports.stepDispersalAndMetrics(
      cols,
      startNorm,
      sliceCols,
      rows,
      speciesCount,
      curPtr,
      nextPtr,
      dmgPtr,
      statsPtr,
      prodBoostQ16 | 0,
      mortDecayQ16 | 0,
      dispersalQ16 | 0,
      recoveryQ16 | 0,
    );

    // Copy modified slice(s) cleanly back to caller buffers using 1-2 contiguous block copies.
    const u16NextBase = nextPtr >>> 1;
    const u16DmgBase = dmgPtr >>> 1;
    if (sliceCols >= cols) {
      grid.next.set(rt.u16.subarray(u16NextBase, u16NextBase + grid.next.length));
      grid.damageQ16.set(rt.u16.subarray(u16DmgBase, u16DmgBase + grid.damageQ16.length));
    } else {
      const firstCols = Math.min(sliceCols, cols - startNorm);
      const firstCellOff = startNorm * rows;
      const firstCellLen = firstCols * rows;
      const firstSlotOff = firstCellOff * speciesCount;
      const firstSlotLen = firstCellLen * speciesCount;
      grid.next.set(
        rt.u16.subarray(u16NextBase + firstSlotOff, u16NextBase + firstSlotOff + firstSlotLen),
        firstSlotOff,
      );
      grid.damageQ16.set(
        rt.u16.subarray(u16DmgBase + firstCellOff, u16DmgBase + firstCellOff + firstCellLen),
        firstCellOff,
      );

      const wrapCols = sliceCols - firstCols;
      if (wrapCols > 0) {
        const wrapCellLen = wrapCols * rows;
        const wrapSlotLen = wrapCellLen * speciesCount;
        grid.next.set(rt.u16.subarray(u16NextBase, u16NextBase + wrapSlotLen), 0);
        grid.damageQ16.set(rt.u16.subarray(u16DmgBase, u16DmgBase + wrapCellLen), 0);
      }
    }

    const statsF64 = statsPtr >>> 3;
    return {
      sumProducerQ16: rt.f64[statsF64] ?? 0,
      sumConsumerQ16: rt.f64[statsF64 + 1] ?? 0,
      sumDamageQ16: rt.f64[statsF64 + 2] ?? 0,
      usedWasm: true,
    };
  } catch {
    return stepDispersalAndMetricsTs(grid, params);
  }
}
