// Lazy synchronous WebAssembly runtime for @arcward/worldgen model-site layout
// (settlementBeltAt, clusterChanceAt/Batch, and tile-level candidate batching).
//
// `sites-kernel.wasm` is <= 4,096 bytes with zero WASM imports so `new WebAssembly.Module`
// and `new WebAssembly.Instance(mod, {})` run synchronously without blocking async APIs.
// Environments disallowing dynamic Wasm compilation fall back transparently to pure TS.
import type { ModelKind } from '@arcward/core';
import type { RingContext } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { SITES_KERNEL_WASM_B64 } from './bytes.ts';

export const SITES_MAX_BATCH_CANDS = 1024;
export const SITES_MAX_PROVINCE_PERIOD_S = 0x7fff_ffff;
const MODEL_SITE_BELT_CELL_M = 65536;

// Offsets matching sites-kernel.wat (1 page = 65,536 bytes).
const OFF_OUT_SABS = 0;
const OFF_OUT_U = 8192;
const OFF_OUT_YAW = 16384;
const OFF_OUT_SCALE = 24576;
const OFF_OUT_SEED = 32768;
const OFF_OUT_KIND = 36864;
const OFF_IN_CS = 45056;
const OFF_IN_CU = 49152;
const OFF_OUT_CHANCE = 53248;

const KIND_BY_CODE: readonly ModelKind[] = ['station', 'ruin', 'prop'];

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface SitesKernelExports {
  mem: WebAssembly.Memory;
  settlement_belt_at(seed: number, beltCellsAround: number, sAbs: number): number;
  cluster_chance_at(
    seed: number,
    cellsAround: number,
    beltCellsAround: number,
    invHalfWidthM: number,
    pSeed: number,
    pPeriodS: number,
    tilesAround0: number,
    invTilesAround0: number,
    clusterChance: number,
    beltGain: number,
    cs: number,
    cu: number,
  ): number;
  cluster_chance_batch(
    seed: number,
    cellsAround: number,
    beltCellsAround: number,
    invHalfWidthM: number,
    pSeed: number,
    pPeriodS: number,
    tilesAround0: number,
    invTilesAround0: number,
    clusterChance: number,
    beltGain: number,
    count: number,
  ): void;
  tile_candidates_batch(
    seed: number,
    cellsAround: number,
    beltCellsAround: number,
    invHalfWidthM: number,
    pSeed: number,
    pPeriodS: number,
    tilesAround0: number,
    invTilesAround0: number,
    clusterChance: number,
    beltGain: number,
    maxSites: number,
    stationChance: number,
    cs0: number,
    cu0: number,
    cellsPerEdge: number,
    sMin: number,
    sMax: number,
    uMin: number,
    uMax: number,
  ): number;
}

export interface SitesCandidatesWasmView {
  readonly count: number;
  readonly sAbs: Float64Array;
  readonly u: Float64Array;
  readonly yaw: Float64Array;
  readonly scale: Float64Array;
  readonly seed: Uint32Array;
  readonly kind: Int32Array;
}

/**
 * Computes all cluster candidates for a tile's `(cs0..cs0+cellsPerEdge-1) x (cu0..cu0+cellsPerEdge-1)`
 * lattice block clipped to `[sMin, sMax) x [uMin, uMax)` inside one WASM call, returning a direct
 * typed-array view (zero intermediate JS allocations), or `null` if unavailable/out of domain.
 */
export function tileCandidatesViewWasm(
  ctx: RingContext,
  seed: number,
  cellsAround: number,
  beltCellsAround: number,
  clusterChance: number,
  beltGain: number,
  maxSites: number,
  stationChance: number,
  cs0: number,
  cu0: number,
  cellsPerEdge: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
): SitesCandidatesWasmView | null {
  const rt = getRuntime();
  if (rt === null) return null;
  if (
    !hasValidContextForSitesWasm(ctx, cellsAround, beltCellsAround) ||
    !Number.isInteger(cs0) ||
    !Number.isInteger(cu0) ||
    !Number.isInteger(cellsPerEdge) ||
    cellsPerEdge < 1 ||
    cellsPerEdge > 11 ||
    Math.abs(cs0) + cellsPerEdge > SITES_MAX_PROVINCE_PERIOD_S ||
    Math.abs(cu0) + cellsPerEdge > SITES_MAX_PROVINCE_PERIOD_S
  ) {
    return null;
  }
  const pPeriodS = Math.min(SITES_MAX_PROVINCE_PERIOD_S, Math.floor(ctx.provincePeriodS)) | 0;
  const count = rt.exports.tile_candidates_batch(
    seed | 0,
    cellsAround,
    beltCellsAround,
    ctx.invHalfWidthM,
    ctx.provinceSeed | 0,
    pPeriodS,
    ctx.tilesAround0,
    ctx.invTilesAround0,
    clusterChance,
    beltGain,
    maxSites | 0,
    stationChance,
    cs0 | 0,
    cu0 | 0,
    cellsPerEdge | 0,
    sMin,
    sMax,
    uMin,
    uMax,
  );
  return {
    count,
    sAbs: rt.outSAbs,
    u: rt.outU,
    yaw: rt.outYaw,
    scale: rt.outScale,
    seed: rt.outSeed,
    kind: rt.outKind,
  };
}

export function modelKindFromCode(code: number): ModelKind {
  return KIND_BY_CODE[code] ?? 'ruin';
}

interface SitesKernelRuntime {
  readonly exports: SitesKernelExports;
  readonly outSAbs: Float64Array;
  readonly outU: Float64Array;
  readonly outYaw: Float64Array;
  readonly outScale: Float64Array;
  readonly outSeed: Uint32Array;
  readonly outKind: Int32Array;
  readonly inCS: Int32Array;
  readonly inCU: Int32Array;
  readonly outChance: Float64Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: SitesKernelRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;
const idleController = createWasmIdleController(() => {
  runtime = null;
});

/** Releases the 1-page model-sites WASM instance while keeping the compiled Module cached. */
export function disposeSitesWasmInstance(): void {
  idleController.dispose();
}

/** Returns the raw compiled `sites-kernel.wasm` bytes (<= 4,096 bytes). */
export function getSitesWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(SITES_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getSitesWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getSitesWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function getRuntime(): SitesKernelRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (runtime !== null) {
    idleController.touch();
    return runtime;
  }
  const mod = getSitesWasmModule();
  if (mod === null) return null;
  try {
    const inst = new WebAssembly.Instance(mod, {});
    const exports = inst.exports as unknown as SitesKernelExports;
    const buf = exports.mem.buffer;
    runtime = {
      exports,
      outSAbs: new Float64Array(buf, OFF_OUT_SABS, SITES_MAX_BATCH_CANDS),
      outU: new Float64Array(buf, OFF_OUT_U, SITES_MAX_BATCH_CANDS),
      outYaw: new Float64Array(buf, OFF_OUT_YAW, SITES_MAX_BATCH_CANDS),
      outScale: new Float64Array(buf, OFF_OUT_SCALE, SITES_MAX_BATCH_CANDS),
      outSeed: new Uint32Array(buf, OFF_OUT_SEED, SITES_MAX_BATCH_CANDS),
      outKind: new Int32Array(buf, OFF_OUT_KIND, SITES_MAX_BATCH_CANDS),
      inCS: new Int32Array(buf, OFF_IN_CS, SITES_MAX_BATCH_CANDS),
      inCU: new Int32Array(buf, OFF_IN_CU, SITES_MAX_BATCH_CANDS),
      outChance: new Float64Array(buf, OFF_OUT_CHANCE, SITES_MAX_BATCH_CANDS),
    };
    idleController.touch();
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (for parity testing and environment simulation). */
export function setForceSitesTsFallback(force: boolean): void {
  forceTsFallback = force;
}

export function isForceSitesTsFallback(): boolean {
  return forceTsFallback;
}

export function hasSitesWasmSupport(): boolean {
  return getRuntime() !== null;
}

function hasValidContextForSitesWasm(
  ctx: RingContext,
  cellsAround: number,
  beltCellsAround: number,
): boolean {
  const rawPeriodS = ctx?.provincePeriodS;
  const styles = ctx?.provinceStyles;
  const cdf = ctx?.provinceCdf;
  return (
    Number.isFinite(cellsAround) &&
    cellsAround > 0 &&
    Number.isFinite(beltCellsAround) &&
    beltCellsAround > 0 &&
    beltCellsAround <= SITES_MAX_PROVINCE_PERIOD_S &&
    Number.isFinite(rawPeriodS) &&
    rawPeriodS >= 1 &&
    !!styles &&
    styles.length > 0 &&
    !!cdf &&
    cdf.length > 0 &&
    Number.isFinite(ctx.tilesAround0) &&
    ctx.tilesAround0 > 0 &&
    Number.isFinite(ctx.invTilesAround0) &&
    ctx.invTilesAround0 > 0 &&
    Number.isFinite(ctx.invHalfWidthM) &&
    ctx.invHalfWidthM > 0
  );
}

/** Evaluates `settlementBeltAt` via WASM for safe finite `sAbs`, or returns `null`. */
export function settlementBeltAtWasm(
  seed: number,
  beltCellsAround: number,
  sAbs: number,
): number | null {
  const rt = getRuntime();
  if (rt === null) return null;
  if (
    !Number.isFinite(sAbs) ||
    !Number.isFinite(beltCellsAround) ||
    !(beltCellsAround > 0) ||
    beltCellsAround > SITES_MAX_PROVINCE_PERIOD_S ||
    Math.abs(sAbs) > 1e15 * MODEL_SITE_BELT_CELL_M
  ) {
    return null;
  }
  return rt.exports.settlement_belt_at(seed | 0, beltCellsAround, sAbs);
}

/** Evaluates `clusterChanceAt` via WASM without allocating, or returns `null`. */
export function clusterChanceAtWasm(
  ctx: RingContext,
  seed: number,
  cellsAround: number,
  beltCellsAround: number,
  clusterChance: number,
  beltGain: number,
  cs: number,
  cu: number,
): number | null {
  const rt = getRuntime();
  if (rt === null) return null;
  if (
    !hasValidContextForSitesWasm(ctx, cellsAround, beltCellsAround) ||
    !Number.isInteger(cs) ||
    !Number.isInteger(cu) ||
    Math.abs(cs) > SITES_MAX_PROVINCE_PERIOD_S ||
    Math.abs(cu) > SITES_MAX_PROVINCE_PERIOD_S
  ) {
    return null;
  }
  const pPeriodS = Math.min(SITES_MAX_PROVINCE_PERIOD_S, Math.floor(ctx.provincePeriodS)) | 0;
  return rt.exports.cluster_chance_at(
    seed | 0,
    cellsAround,
    beltCellsAround,
    ctx.invHalfWidthM,
    ctx.provinceSeed | 0,
    pPeriodS,
    ctx.tilesAround0,
    ctx.invTilesAround0,
    clusterChance,
    beltGain,
    cs | 0,
    cu | 0,
  );
}

/** Batch-evaluates `clusterChanceAt` across `count` `(inCS[i], inCU[i])` cell pairs via WASM. */
export function clusterChanceBatchWasm(
  ctx: RingContext,
  seed: number,
  cellsAround: number,
  beltCellsAround: number,
  clusterChance: number,
  beltGain: number,
  csList: Int32Array,
  cuList: Int32Array,
  count: number,
  outChances: Float64Array,
): boolean {
  const rt = getRuntime();
  if (rt === null) return false;
  if (!hasValidContextForSitesWasm(ctx, cellsAround, beltCellsAround)) return false;
  const pPeriodS = Math.min(SITES_MAX_PROVINCE_PERIOD_S, Math.floor(ctx.provincePeriodS)) | 0;
  const s32 = seed | 0;
  const pSeed = ctx.provinceSeed | 0;
  let offset = 0;
  while (offset < count) {
    const chunk = Math.min(SITES_MAX_BATCH_CANDS, count - offset);
    rt.inCS.set(csList.subarray(offset, offset + chunk));
    rt.inCU.set(cuList.subarray(offset, offset + chunk));
    rt.exports.cluster_chance_batch(
      s32,
      cellsAround,
      beltCellsAround,
      ctx.invHalfWidthM,
      pSeed,
      pPeriodS,
      ctx.tilesAround0,
      ctx.invTilesAround0,
      clusterChance,
      beltGain,
      chunk,
    );
    outChances.set(rt.outChance.subarray(0, chunk), offset);
    offset += chunk;
  }
  return true;
}
