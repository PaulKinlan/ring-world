// Lazy synchronous WASM runtime (fixed-width SIMD, 1..32 pages) & TS fallback adapter (`water/fine/wasm`).
import { createWasmIdleController } from '../../../context/wasm-idle.ts';
import { WATER_FINE_KERNEL_WASM_B64 } from './bytes.ts';

interface WaterFineWasmExports {
  readonly mem: WebAssembly.Memory;
  applySubNoiseAndSea(
    nx: number,
    ny: number,
    netSeed: number,
    subSeed: number,
    half: number,
    cellM: number,
    routeStep: number,
    routeAmp: number,
    routePeriod: number,
    seaLevelM: number,
    originU: number,
    parentCell: number,
    colSwPtr: number,
    colGiPtr: number,
    flagsPtr: number,
    groundPtr: number,
    tiePtr: number,
  ): number;
  floodSubLattice(
    nx: number,
    ny: number,
    hasParentLake: number,
    initCount: number,
    initLakeOutLen: number,
    initIdsPtr: number,
    flagsPtr: number,
    downPtr: number,
    groundPtr: number,
    levelPtr: number,
    lakeRawPtr: number,
    visitedPtr: number,
    tiePtr: number,
    heapKeysPtr: number,
    heapIdsPtr: number,
    orderPtr: number,
    lakeOutletPtr: number,
    basinsPtr: number,
    outCountsPtr: number,
  ): void;
  propagateLevelsAndFlow(
    nx: number,
    ny: number,
    orderLen: number,
    downPtr: number,
    orderPtr: number,
    levelPtr: number,
    level32Ptr: number,
    qPtr: number,
    qExtPtr: number,
    qPerennialPtr: number,
    areaPtr: number,
  ): void;
  buildCarveBucketsAndLakeNear(
    nx: number,
    ny: number,
    count: number,
    pad: number,
    cellM: number,
    axPtr: number,
    ayPtr: number,
    bxPtr: number,
    byPtr: number,
    reachPtr: number,
    bucketStartPtr: number,
    bucketItemsPtr: number,
    fillScratchPtr: number,
    lakeIdxPtr: number,
    lakeNearPtr: number,
  ): void;
}

interface WaterFineWasmRuntime {
  readonly exports: WaterFineWasmExports;
  buf: ArrayBuffer;
  u8: Uint8Array;
  u16: Uint16Array;
  i32: Int32Array;
  u32: Uint32Array;
  f32: Float32Array;
  f64: Float64Array;
}

const SCRATCH_BASE = 64;
let forceTsFallback = false;
let cachedMod: WebAssembly.Module | null = null;
let cachedRuntime: WaterFineWasmRuntime | null | undefined;
const idleController = createWasmIdleController(() => {
  cachedRuntime = undefined;
});

/** Drop linear-memory WASM instance while retaining the compiled Module. */
export function disposeWaterFineWasm(): void {
  idleController.dispose();
}

export function getWaterFineWasmMemoryBytesForTest(): number {
  return cachedRuntime ? cachedRuntime.exports.mem.buffer.byteLength : 0;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function getRuntime(): WaterFineWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === undefined) {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      cachedRuntime = null;
      return null;
    }
    try {
      cachedMod ??= new WebAssembly.Module(decodeBase64(WATER_FINE_KERNEL_WASM_B64));
      const instance = new WebAssembly.Instance(cachedMod);
      const exports = instance.exports as unknown as WaterFineWasmExports;
      const buf = exports.mem.buffer;
      cachedRuntime = {
        exports,
        buf,
        u8: new Uint8Array(buf),
        u16: new Uint16Array(buf),
        i32: new Int32Array(buf),
        u32: new Uint32Array(buf),
        f32: new Float32Array(buf),
        f64: new Float64Array(buf),
      };
    } catch {
      cachedRuntime = null;
      return null;
    }
  }
  if (cachedRuntime) idleController.touch();
  return cachedRuntime;
}

function refreshViews(rt: WaterFineWasmRuntime): void {
  const curBuf = rt.exports.mem.buffer;
  if (curBuf !== rt.buf) {
    rt.buf = curBuf;
    rt.u8 = new Uint8Array(curBuf);
    rt.u16 = new Uint16Array(curBuf);
    rt.i32 = new Int32Array(curBuf);
    rt.u32 = new Uint32Array(curBuf);
    rt.f32 = new Float32Array(curBuf);
    rt.f64 = new Float64Array(curBuf);
  }
}

const MAX_WASM_BYTES = 32 * 65_536;

function ensureBytes(rt: WaterFineWasmRuntime, totalBytes: number): boolean {
  if (!Number.isFinite(totalBytes) || totalBytes < 0 || totalBytes > MAX_WASM_BYTES) {
    return false;
  }
  refreshViews(rt);
  if (totalBytes <= rt.buf.byteLength) return true;
  const pages = Math.ceil((totalBytes - rt.buf.byteLength) / 65_536);
  try {
    rt.exports.mem.grow(pages);
  } catch {
    return false;
  }
  refreshViews(rt);
  return rt.buf.byteLength >= totalBytes;
}

function align8(n: number): number {
  return Math.ceil(n / 8) * 8;
}

function validGridCount(nx: number, ny: number): number {
  if (!Number.isSafeInteger(nx) || !Number.isSafeInteger(ny) || nx < 0 || ny < 0) return -1;
  const n = nx * ny;
  return Number.isSafeInteger(n) ? n : -1;
}

/** Forces pure-TypeScript fallback execution in tests to verify `workerd` compatibility parity. */
export function setWaterFineWasmFallbackForTest(disabled: boolean): void {
  forceTsFallback = Boolean(disabled);
}

/** True when the synchronous Wasm fine-water kernel compiled and is active. */
export function isWaterFineWasmActive(): boolean {
  return getRuntime() !== null;
}

export interface FineSubNoiseInput {
  readonly nx: number;
  readonly ny: number;
  readonly netSeed: number;
  readonly subSeed: number;
  readonly parentCell: number;
  readonly halfWidthM: number;
  readonly cellM: number;
  readonly routeStep: number;
  readonly routeAmp: number;
  readonly routePeriod: number;
  readonly seaLevelM: number;
  readonly originU: number;
  readonly colSw: Float64Array;
  readonly colGi: Int32Array;
  readonly flags: Uint8Array;
  readonly ground: Float64Array;
  readonly tie: Uint32Array;
}

/**
 * Applies deterministic `hash2` salt + smoothstep routing noise, marks `CELL_SEA`, and populates
 * `tie[]` via WASM. Returns exact `seaCount`, or `-1` when falling back to pure TypeScript.
 */
export function applySubNoiseAndSeaWasm(input: FineSubNoiseInput): number {
  const rt = getRuntime();
  if (!rt) return -1;
  const { nx, ny } = input;
  const n = validGridCount(nx, ny);
  if (n < 0) return -1;
  if (n === 0) return 0;
  if (
    input.colSw.length < nx ||
    input.colGi.length < nx ||
    input.flags.length < n ||
    input.ground.length < n ||
    input.tie.length < n
  ) {
    return -1;
  }

  const colSwPtr = align8(SCRATCH_BASE);
  const colGiPtr = align8(colSwPtr + nx * 8);
  const flagsPtr = align8(colGiPtr + nx * 4);
  const groundPtr = align8(flagsPtr + n);
  const tiePtr = align8(groundPtr + n * 8);
  const totalBytes = tiePtr + n * 4;

  if (!ensureBytes(rt, totalBytes)) return -1;
  rt.f64.set(input.colSw.subarray(0, nx), colSwPtr >>> 3);
  rt.i32.set(input.colGi.subarray(0, nx), colGiPtr >>> 2);
  rt.u8.set(input.flags.subarray(0, n), flagsPtr);
  rt.f64.set(input.ground.subarray(0, n), groundPtr >>> 3);

  const seaCount = rt.exports.applySubNoiseAndSea(
    nx,
    ny,
    input.netSeed | 0,
    input.subSeed | 0,
    input.halfWidthM,
    input.cellM,
    input.routeStep,
    input.routeAmp,
    input.routePeriod | 0,
    input.seaLevelM,
    input.originU,
    input.parentCell | 0,
    colSwPtr,
    colGiPtr,
    flagsPtr,
    groundPtr,
    tiePtr,
  );

  input.flags.set(rt.u8.subarray(flagsPtr, flagsPtr + n));
  input.ground.set(rt.f64.subarray(groundPtr >>> 3, (groundPtr >>> 3) + n));
  input.tie.set(rt.u32.subarray(tiePtr >>> 2, (tiePtr >>> 2) + n));
  idleController.touch();
  return seaCount;
}

export interface FineFloodResult {
  readonly orderLength: number;
  readonly lakeOutletLength: number;
  readonly basins: { start: number; end: number; seed: number }[];
}

/**
 * Executes Priority-Flood min-heap expansion + closed-basin seeding in WASM linear memory.
 * Returns `null` when Wasm compilation is disabled/unavailable (`workerd` fallback).
 */
export function floodSubLatticeWasm(
  nx: number,
  ny: number,
  hasParentLake: boolean,
  initIds: readonly number[],
  initLakeOutLen: number,
  flags: Uint8Array,
  down: Uint8Array,
  ground: Float64Array,
  level: Float64Array,
  lakeRaw: Int32Array,
  visited: Uint8Array,
  tie: Uint32Array,
  order: Int32Array,
  lakeOutlet: number[],
): FineFloodResult | null {
  const rt = getRuntime();
  if (!rt) return null;
  const n = validGridCount(nx, ny);
  if (n < 0 || !Number.isSafeInteger(initLakeOutLen) || initLakeOutLen < 0) return null;
  if (n === 0) return { orderLength: 0, lakeOutletLength: initLakeOutLen, basins: [] };
  if (
    initLakeOutLen > n + 4 ||
    flags.length < n ||
    down.length < n ||
    ground.length < n ||
    level.length < n ||
    lakeRaw.length < n ||
    visited.length < n ||
    tie.length < n ||
    order.length < n
  ) {
    return null;
  }

  const initCount = initIds.length;
  const initIdsPtr = align8(SCRATCH_BASE);
  const flagsPtr = align8(initIdsPtr + Math.max(4, initCount * 4));
  const downPtr = align8(flagsPtr + n);
  const groundPtr = align8(downPtr + n);
  const levelPtr = align8(groundPtr + n * 8);
  const lakeRawPtr = align8(levelPtr + n * 8);
  const visitedPtr = align8(lakeRawPtr + n * 4);
  const tiePtr = align8(visitedPtr + n);
  const heapKeysPtr = align8(tiePtr + n * 4);
  const heapIdsPtr = align8(heapKeysPtr + n * 8);
  const orderPtr = align8(heapIdsPtr + n * 4);
  const lakeOutletPtr = align8(orderPtr + n * 4);
  const basinsPtr = align8(lakeOutletPtr + (n + 4) * 4);
  const outCountsPtr = align8(basinsPtr + (n + 1) * 12);
  const totalBytes = outCountsPtr + 16;

  if (!ensureBytes(rt, totalBytes)) return null;

  const initBase = initIdsPtr >>> 2;
  for (let i = 0; i < initCount; i++) {
    rt.i32[initBase + i] = initIds[i] ?? 0;
  }
  rt.u8.set(flags.subarray(0, n), flagsPtr);
  rt.u8.set(down.subarray(0, n), downPtr);
  rt.f64.set(ground.subarray(0, n), groundPtr >>> 3);
  rt.f64.set(level.subarray(0, n), levelPtr >>> 3);
  rt.i32.set(lakeRaw.subarray(0, n), lakeRawPtr >>> 2);
  rt.u8.set(visited.subarray(0, n), visitedPtr);
  rt.u32.set(tie.subarray(0, n), tiePtr >>> 2);
  if (initLakeOutLen > 0) {
    const outBase = lakeOutletPtr >>> 2;
    for (let i = 0; i < initLakeOutLen; i++) {
      rt.i32[outBase + i] = lakeOutlet[i] ?? -1;
    }
  }

  rt.exports.floodSubLattice(
    nx,
    ny,
    hasParentLake ? 1 : 0,
    initCount,
    initLakeOutLen,
    initIdsPtr,
    flagsPtr,
    downPtr,
    groundPtr,
    levelPtr,
    lakeRawPtr,
    visitedPtr,
    tiePtr,
    heapKeysPtr,
    heapIdsPtr,
    orderPtr,
    lakeOutletPtr,
    basinsPtr,
    outCountsPtr,
  );

  flags.set(rt.u8.subarray(flagsPtr, flagsPtr + n));
  down.set(rt.u8.subarray(downPtr, downPtr + n));
  level.set(rt.f64.subarray(levelPtr >>> 3, (levelPtr >>> 3) + n));
  lakeRaw.set(rt.i32.subarray(lakeRawPtr >>> 2, (lakeRawPtr >>> 2) + n));
  visited.set(rt.u8.subarray(visitedPtr, visitedPtr + n));
  order.set(rt.i32.subarray(orderPtr >>> 2, (orderPtr >>> 2) + n));

  const countsBase = outCountsPtr >>> 2;
  const orderLength = rt.i32[countsBase] ?? 0;
  const lakeOutletLength = rt.i32[countsBase + 1] ?? 0;
  const basinCount = rt.i32[countsBase + 2] ?? 0;

  const outletBase = lakeOutletPtr >>> 2;
  lakeOutlet.length = lakeOutletLength;
  for (let i = initLakeOutLen; i < lakeOutletLength; i++) {
    lakeOutlet[i] = rt.i32[outletBase + i] ?? -1;
  }

  const basins: { start: number; end: number; seed: number }[] = [];
  const basinBase = basinsPtr >>> 2;
  for (let i = 0; i < basinCount; i++) {
    const off = basinBase + i * 3;
    basins.push({
      start: rt.i32[off] ?? 0,
      end: rt.i32[off + 1] ?? 0,
      seed: rt.i32[off + 2] ?? -1,
    });
  }

  idleController.touch();
  return { orderLength, lakeOutletLength, basins };
}

/**
 * Enforces float32 topological level monotonicity and accumulates `q`, `qExt`, `qPerennial`,
 * and `area` downstream via WASM. Returns `false` if falling back to TS.
 */
export function propagateLevelsAndFlowWasm(
  nx: number,
  ny: number,
  orderLen: number,
  down: Uint8Array,
  order: Int32Array,
  level: Float64Array,
  level32: Float32Array,
  q: Float64Array,
  qExt: Float64Array,
  qPerennial: Float64Array,
  area: Int32Array,
): boolean {
  const rt = getRuntime();
  if (!rt) return false;
  const n = validGridCount(nx, ny);
  if (n < 0 || !Number.isSafeInteger(orderLen) || orderLen < 0) return false;
  if (n === 0) return true;
  if (
    orderLen > n ||
    orderLen > order.length ||
    down.length < n ||
    level.length < n ||
    level32.length < n ||
    q.length < n ||
    qExt.length < n ||
    qPerennial.length < n ||
    area.length < n
  ) {
    return false;
  }

  const downPtr = align8(SCRATCH_BASE);
  const orderPtr = align8(downPtr + n);
  const levelPtr = align8(orderPtr + n * 4);
  const level32Ptr = align8(levelPtr + n * 8);
  const qPtr = align8(level32Ptr + n * 4);
  const qExtPtr = align8(qPtr + n * 8);
  const qPerennialPtr = align8(qExtPtr + n * 8);
  const areaPtr = align8(qPerennialPtr + n * 8);
  const totalBytes = areaPtr + n * 4;

  if (!ensureBytes(rt, totalBytes)) return false;
  rt.u8.set(down.subarray(0, n), downPtr);
  rt.i32.set(order.subarray(0, orderLen), orderPtr >>> 2);
  rt.f64.set(level.subarray(0, n), levelPtr >>> 3);
  rt.f64.set(q.subarray(0, n), qPtr >>> 3);
  rt.f64.set(qExt.subarray(0, n), qExtPtr >>> 3);
  rt.f64.set(qPerennial.subarray(0, n), qPerennialPtr >>> 3);
  rt.i32.set(area.subarray(0, n), areaPtr >>> 2);

  rt.exports.propagateLevelsAndFlow(
    nx,
    ny,
    orderLen,
    downPtr,
    orderPtr,
    levelPtr,
    level32Ptr,
    qPtr,
    qExtPtr,
    qPerennialPtr,
    areaPtr,
  );

  level32.set(rt.f32.subarray(level32Ptr >>> 2, (level32Ptr >>> 2) + n));
  level.set(level32.subarray(0, n));
  q.set(rt.f64.subarray(qPtr >>> 3, (qPtr >>> 3) + n));
  qExt.set(rt.f64.subarray(qExtPtr >>> 3, (qExtPtr >>> 3) + n));
  qPerennial.set(rt.f64.subarray(qPerennialPtr >>> 3, (qPerennialPtr >>> 3) + n));
  area.set(rt.i32.subarray(areaPtr >>> 2, (areaPtr >>> 2) + n));
  idleController.touch();
  return true;
}

export interface FineCarveBucketsResult {
  readonly bucketStart: Int32Array;
  readonly bucketItems: Int32Array;
  readonly lakeNear: Uint8Array;
}

/**
 * Builds CSR segment spatial halo buckets and the 2x2 `lakeNear` stencil in one WASM pass.
 * Returns `null` when falling back cleanly to pure TypeScript.
 */
export function buildCarveBucketsAndLakeNearWasm(
  nx: number,
  ny: number,
  count: number,
  pad: number,
  cellM: number,
  ax: Float64Array,
  ay: Float64Array,
  bx: Float64Array,
  by: Float64Array,
  reach: Float64Array,
  lakeIndex: Uint16Array,
): FineCarveBucketsResult | null {
  const rt = getRuntime();
  if (!rt) return null;
  if (
    !Number.isSafeInteger(nx) ||
    !Number.isSafeInteger(ny) ||
    nx < 1 ||
    ny < 1 ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    !Number.isSafeInteger(pad) ||
    pad < 0 ||
    !Number.isFinite(cellM) ||
    !(cellM > 0)
  ) {
    return null;
  }

  const n = nx * ny;
  const bnx = nx + 2 * pad;
  const bny = ny + 2 * pad;
  const bn = bnx * bny;
  if (
    !Number.isSafeInteger(n) ||
    !Number.isSafeInteger(bn) ||
    lakeIndex.length < n ||
    (count > 0 &&
      (ax.length < count ||
        ay.length < count ||
        bx.length < count ||
        by.length < count ||
        reach.length < count))
  ) {
    return null;
  }
  // Worst-case each segment touches <= bnx * bny buckets.
  const maxItems = Math.max(1, count * bn);

  const axPtr = align8(SCRATCH_BASE);
  const ayPtr = align8(axPtr + count * 8);
  const bxPtr = align8(ayPtr + count * 8);
  const byPtr = align8(bxPtr + count * 8);
  const reachPtr = align8(byPtr + count * 8);
  const bucketStartPtr = align8(reachPtr + count * 8);
  const fillScratchPtr = align8(bucketStartPtr + (bn + 1) * 4);
  const bucketItemsPtr = align8(fillScratchPtr + (bn + 1) * 4);
  const lakeIdxPtr = align8(bucketItemsPtr + maxItems * 4);
  const lakeNearPtr = align8(lakeIdxPtr + n * 2);
  const totalBytes = lakeNearPtr + n;

  if (!ensureBytes(rt, totalBytes)) return null;
  if (count > 0) {
    rt.f64.set(ax.subarray(0, count), axPtr >>> 3);
    rt.f64.set(ay.subarray(0, count), ayPtr >>> 3);
    rt.f64.set(bx.subarray(0, count), bxPtr >>> 3);
    rt.f64.set(by.subarray(0, count), byPtr >>> 3);
    rt.f64.set(reach.subarray(0, count), reachPtr >>> 3);
  }
  rt.u16.set(lakeIndex.subarray(0, n), lakeIdxPtr >>> 1);

  rt.exports.buildCarveBucketsAndLakeNear(
    nx,
    ny,
    count,
    pad,
    cellM,
    axPtr,
    ayPtr,
    bxPtr,
    byPtr,
    reachPtr,
    bucketStartPtr,
    bucketItemsPtr,
    fillScratchPtr,
    lakeIdxPtr,
    lakeNearPtr,
  );

  const bStartBase = bucketStartPtr >>> 2;
  const bucketStart = new Int32Array(bn + 1);
  bucketStart.set(rt.i32.subarray(bStartBase, bStartBase + bn + 1));

  const itemLen = bucketStart[bn] ?? 0;
  const bucketItems =
    itemLen === 0
      ? new Int32Array(0)
      : rt.i32.slice(bucketItemsPtr >>> 2, (bucketItemsPtr >>> 2) + itemLen);

  const lakeNear = new Uint8Array(n);
  lakeNear.set(rt.u8.subarray(lakeNearPtr, lakeNearPtr + n));
  idleController.touch();

  return { bucketStart, bucketItems, lakeNear };
}
