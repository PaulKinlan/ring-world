// Synchronous WebAssembly runtime & TS fallback bridge for `@arcward/sim` thermals
// (`packages/sim/src/thermals/wasm/index.ts`, #1475).
//
// `thermals-kernel.wasm` is 1,740 bytes (<= 4,096 B) with zero external imports so
// `new WebAssembly.Module` compiles synchronously on main threads, Web Workers, and Node.
// Environments blocking runtime Wasm compilation (e.g. Cloudflare Workers) fall back transparently.
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import {
  acquireThermalColumnPool,
  getTrustedThermalColumnPool,
  pushPooledThermalColumn,
  rollbackThermalColumnPool,
  THERMAL_ID_TAG_CASCADE_NEG,
  THERMAL_ID_TAG_CASCADE_POS,
  THERMAL_KIND_CASCADE,
} from '../pool.ts';
import type { ThermalColumn, ThermalTuning } from '../types.ts';
import { THERMALS_KERNEL_WASM_B64 } from './bytes.ts';

const scratchWasmPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const scratchColWrapPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function wrapPosForWasm(pos: Readonly<RingPos>, circumferenceM: number, out: RingPos): RingPos {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  let ts0 = pos.ts0;
  let s = pos.s;
  if (Number.isFinite(tilesPerRing) && tilesPerRing > 0) {
    if (ts0 < 0 || ts0 >= tilesPerRing) {
      ts0 = floorMod(ts0, tilesPerRing);
    }
    if (s < 0 || s >= TILE_BASE_M) {
      const carry = Math.floor(s / TILE_BASE_M);
      s = floorMod(s, TILE_BASE_M);
      if (Number.isFinite(carry)) {
        ts0 = floorMod(ts0 + carry, tilesPerRing);
      }
    }
  }
  out.ts0 = Number.isFinite(ts0) ? ts0 : 0;
  out.s = Number.isFinite(s) ? s : 0;
  out.u = pos.u;
  out.h = pos.h;
  return out;
}

export const THERMALS_WASM_MAX_COLS = 512;

interface ThermalsKernelExports {
  mem: WebAssembly.Memory;
  evalThermalColumnsBatch(
    count: number,
    posTs0: number,
    posS: number,
    posU: number,
    posH: number,
    c: number,
    rhoFactor: number,
    spireEmAssistFloor: number,
  ): void;
  scanRimCascadeSide(
    outStart: number,
    side: number,
    baseSeed: number,
    centerCell: number,
    spanCells: number,
    cellCount: number,
    cellM: number,
    c: number,
    halfW: number,
    rimBandM: number,
    posTs0: number,
    posS: number,
    posU: number,
    queryRadiusM: number,
    cascadeRadiusM: number,
    cascadeMaxHeightM: number,
    topM: number,
  ): number;
}

const MAX_I32 = 0x7fffffff;

interface ThermalsWasmRuntime {
  readonly exports: ThermalsKernelExports;
  buffer: ArrayBufferLike;
  colTs0: Float64Array;
  colS: Float64Array;
  colU: Float64Array;
  colH: Float64Array;
  colRadius: Float64Array;
  colHeight: Float64Array;
  colPeakLift: Float64Array;
  colCondScale: Float64Array;
  colKind: Uint8Array;
  outLifts: Float64Array;
  cascTs0: Float64Array;
  cascS: Float64Array;
  cascU: Float64Array;
  cascRadius: Float64Array;
  cascHeight: Float64Array;
  cascCell: Int32Array;
  cascSide: Int32Array;
}

let cachedRuntime: ThermalsWasmRuntime | null | undefined;
let forceTsFallback = false;

// Monotonic generation stamped on internal column lists populated by `collectThermalColumns`
// so steady-state ticks skip re-packing SoA typed arrays into Wasm linear memory.
const packedListGen = new WeakMap<readonly ThermalColumn[], number>();
let nextListGen = 1;
let residentListRef: readonly ThermalColumn[] | null = null;
let residentListGen = 0;
let residentListLen = -1;

export function markThermalColumnsUpdated(columns: readonly ThermalColumn[]): void {
  if (!columns || typeof columns !== 'object') return;
  packedListGen.set(columns, ++nextListGen);
}

export function setForceThermalsTsFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bindViews(exports: ThermalsKernelExports): ThermalsWasmRuntime {
  const buf = exports.mem.buffer;
  return {
    exports,
    buffer: buf,
    colTs0: new Float64Array(buf, 0, THERMALS_WASM_MAX_COLS),
    colS: new Float64Array(buf, 4096, THERMALS_WASM_MAX_COLS),
    colU: new Float64Array(buf, 8192, THERMALS_WASM_MAX_COLS),
    colH: new Float64Array(buf, 12288, THERMALS_WASM_MAX_COLS),
    colRadius: new Float64Array(buf, 16384, THERMALS_WASM_MAX_COLS),
    colHeight: new Float64Array(buf, 20480, THERMALS_WASM_MAX_COLS),
    colPeakLift: new Float64Array(buf, 24576, THERMALS_WASM_MAX_COLS),
    colCondScale: new Float64Array(buf, 28672, THERMALS_WASM_MAX_COLS),
    colKind: new Uint8Array(buf, 32768, THERMALS_WASM_MAX_COLS),
    outLifts: new Float64Array(buf, 33280, 4),
    cascTs0: new Float64Array(buf, 36864, THERMALS_WASM_MAX_COLS),
    cascS: new Float64Array(buf, 40960, THERMALS_WASM_MAX_COLS),
    cascU: new Float64Array(buf, 45056, THERMALS_WASM_MAX_COLS),
    cascRadius: new Float64Array(buf, 49152, THERMALS_WASM_MAX_COLS),
    cascHeight: new Float64Array(buf, 53248, THERMALS_WASM_MAX_COLS),
    cascCell: new Int32Array(buf, 57344, THERMALS_WASM_MAX_COLS),
    cascSide: new Int32Array(buf, 59392, THERMALS_WASM_MAX_COLS),
  };
}

function refreshViewsIfDetached(rt: ThermalsWasmRuntime): ThermalsWasmRuntime | null {
  try {
    const buf = rt.exports.mem.buffer;
    if (rt.buffer !== buf) {
      const rebound = bindViews(rt.exports);
      rt.buffer = rebound.buffer;
      rt.colTs0 = rebound.colTs0;
      rt.colS = rebound.colS;
      rt.colU = rebound.colU;
      rt.colH = rebound.colH;
      rt.colRadius = rebound.colRadius;
      rt.colHeight = rebound.colHeight;
      rt.colPeakLift = rebound.colPeakLift;
      rt.colCondScale = rebound.colCondScale;
      rt.colKind = rebound.colKind;
      rt.outLifts = rebound.outLifts;
      rt.cascTs0 = rebound.cascTs0;
      rt.cascS = rebound.cascS;
      rt.cascU = rebound.cascU;
      rt.cascRadius = rebound.cascRadius;
      rt.cascHeight = rebound.cascHeight;
      rt.cascCell = rebound.cascCell;
      rt.cascSide = rebound.cascSide;
      residentListRef = null;
    }
    return rt;
  } catch {
    return null;
  }
}

function getRuntime(): ThermalsWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) {
    return cachedRuntime ? refreshViewsIfDetached(cachedRuntime) : null;
  }
  if (typeof WebAssembly !== 'object' || typeof atob !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(THERMALS_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as ThermalsKernelExports;
    cachedRuntime = bindViews(exports);
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

export function hasThermalsWasmRuntime(): boolean {
  return getRuntime() !== null;
}

export interface ThermalColumnsEvalOut {
  spireLift: number;
  cascadeOnlyLift: number;
  waterfallLift: number;
}

function packColumnsRange(
  rt: ThermalsWasmRuntime,
  columns: readonly ThermalColumn[],
  start: number,
  end: number,
  circumferenceM: number,
): number {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const hasTileWrap = Number.isFinite(tilesPerRing) && tilesPerRing > 0;
  const pool = getTrustedThermalColumnPool(columns);
  if (pool) {
    let valid = 0;
    const pTs0 = pool.ts0;
    const pS = pool.s;
    const pU = pool.u;
    const pH = pool.h;
    const pRad = pool.radiusM;
    const pHeight = pool.heightM;
    const pLift = pool.peakLiftMps;
    const pCond = pool.conditionScale;
    const pKind = pool.kindCode;
    for (let i = start; i < end; i++) {
      const ts0 = pTs0[i] ?? Number.NaN;
      const s = pS[i] ?? Number.NaN;
      const u = pU[i] ?? Number.NaN;
      const h = pH[i] ?? Number.NaN;
      const radiusM = pRad[i] ?? 0;
      const heightM = pHeight[i] ?? 0;
      const peakLiftMps = pLift[i] ?? 0;
      const conditionScale = pCond[i] ?? 0;
      if (
        !Number.isFinite(ts0) ||
        !Number.isFinite(s) ||
        !Number.isFinite(u) ||
        !Number.isFinite(h) ||
        !(radiusM > 0) ||
        !(heightM > 0) ||
        !(peakLiftMps > 0) ||
        !(conditionScale > 0)
      ) {
        continue;
      }
      if (hasTileWrap && (ts0 < 0 || ts0 >= tilesPerRing || s < 0 || s >= TILE_BASE_M)) {
        scratchColWrapPos.ts0 = ts0;
        scratchColWrapPos.s = s;
        scratchColWrapPos.u = u;
        scratchColWrapPos.h = h;
        const wrappedCol = wrapPosForWasm(scratchColWrapPos, circumferenceM, scratchWasmPos);
        rt.colTs0[valid] = wrappedCol.ts0;
        rt.colS[valid] = wrappedCol.s;
      } else {
        rt.colTs0[valid] = ts0;
        rt.colS[valid] = s;
      }
      rt.colU[valid] = u;
      rt.colH[valid] = h;
      rt.colRadius[valid] = radiusM;
      rt.colHeight[valid] = heightM;
      rt.colPeakLift[valid] = peakLiftMps;
      rt.colCondScale[valid] = conditionScale;
      rt.colKind[valid] = pKind[i] ?? 0;
      valid++;
    }
    return valid;
  }

  let valid = 0;
  for (let i = start; i < end; i++) {
    const col = columns[i];
    if (
      !col?.pos ||
      !Number.isFinite(col.pos.ts0) ||
      !Number.isFinite(col.pos.s) ||
      !Number.isFinite(col.pos.u) ||
      !Number.isFinite(col.pos.h) ||
      !Number.isFinite(col.radiusM) ||
      !(col.radiusM > 0) ||
      !Number.isFinite(col.heightM) ||
      !(col.heightM > 0) ||
      !Number.isFinite(col.peakLiftMps) ||
      !(col.peakLiftMps > 0) ||
      !Number.isFinite(col.conditionScale) ||
      !(col.conditionScale > 0)
    ) {
      continue;
    }
    const wrappedCol = wrapPosForWasm(col.pos, circumferenceM, scratchWasmPos);
    rt.colTs0[valid] = wrappedCol.ts0;
    rt.colS[valid] = wrappedCol.s;
    rt.colU[valid] = col.pos.u;
    rt.colH[valid] = col.pos.h;
    rt.colRadius[valid] = col.radiusM;
    rt.colHeight[valid] = col.heightM;
    rt.colPeakLift[valid] = col.peakLiftMps;
    rt.colCondScale[valid] = col.conditionScale;
    rt.colKind[valid] = col.kind === 'spire' ? 0 : col.kind === 'cascade' ? 1 : 2;
    valid++;
  }
  return valid;
}

/**
 * Evaluates thermal column lifts into `out` via `thermals-kernel.wasm`.
 * Returns `false` if dynamic Wasm is unavailable so the caller executes the exact TS scalar loop.
 */
export function evalThermalColumnsWasm(
  columns: readonly ThermalColumn[],
  pos: Readonly<RingPos>,
  circumferenceM: number,
  rhoFactor: number,
  spireEmAssistFloor: number,
  out: ThermalColumnsEvalOut,
): boolean {
  const rt = getRuntime();
  if (
    !rt ||
    !Array.isArray(columns) ||
    !pos ||
    !out ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(rhoFactor) ||
    !Number.isFinite(spireEmAssistFloor)
  ) {
    return false;
  }

  const total = columns.length;
  if (total === 0) {
    out.spireLift = 0;
    out.cascadeOnlyLift = 0;
    out.waterfallLift = 0;
    return true;
  }

  const safePos = wrapPosForWasm(pos, circumferenceM, scratchWasmPos);
  const posTs0 = safePos.ts0;
  const posS = safePos.s;
  const posU = safePos.u;
  const posH = safePos.h;

  try {
    // Zero-repack fast path for stamped `collectThermalColumns` arrays within single batch size.
    const listGen = packedListGen.get(columns);
    if (total <= THERMALS_WASM_MAX_COLS && listGen !== undefined) {
      let count = residentListLen;
      if (residentListRef !== columns || residentListGen !== listGen) {
        count = packColumnsRange(rt, columns, 0, total, circumferenceM);
        residentListRef = columns;
        residentListGen = listGen;
        residentListLen = count;
      }
      if (count === 0) {
        out.spireLift = 0;
        out.cascadeOnlyLift = 0;
        out.waterfallLift = 0;
        return true;
      }
      if ((count & 1) !== 0 && count < THERMALS_WASM_MAX_COLS) {
        rt.colRadius[count] = 0;
      }
      rt.exports.evalThermalColumnsBatch(
        count,
        posTs0,
        posS,
        posU,
        posH,
        circumferenceM,
        rhoFactor,
        spireEmAssistFloor,
      );
      const s0 = rt.outLifts[0] ?? 0;
      const c0 = rt.outLifts[1] ?? 0;
      const w0 = rt.outLifts[2] ?? 0;
      out.spireLift = Number.isFinite(s0) ? s0 : 0;
      out.cascadeOnlyLift = Number.isFinite(c0) ? c0 : 0;
      out.waterfallLift = Number.isFinite(w0) ? w0 : 0;
      return true;
    }
    // General chunked path (unstamped external arrays or > 512 columns).
    let spireTotal = 0;
    let cascadeTotal = 0;
    let waterfallTotal = 0;
    for (let start = 0; start < total; start += THERMALS_WASM_MAX_COLS) {
      const end = Math.min(total, start + THERMALS_WASM_MAX_COLS);
      const count = packColumnsRange(rt, columns, start, end, circumferenceM);
      if (count === 0) continue;
      if ((count & 1) !== 0 && count < THERMALS_WASM_MAX_COLS) {
        rt.colRadius[count] = 0;
      }
      rt.exports.evalThermalColumnsBatch(
        count,
        posTs0,
        posS,
        posU,
        posH,
        circumferenceM,
        rhoFactor,
        spireEmAssistFloor,
      );
      const s0 = rt.outLifts[0] ?? 0;
      const c0 = rt.outLifts[1] ?? 0;
      const w0 = rt.outLifts[2] ?? 0;
      if (Number.isFinite(s0)) spireTotal += s0;
      if (Number.isFinite(c0)) cascadeTotal += c0;
      if (Number.isFinite(w0)) waterfallTotal += w0;
    }
    residentListRef = null;
    out.spireLift = Number.isFinite(spireTotal) ? spireTotal : 0;
    out.cascadeOnlyLift = Number.isFinite(cascadeTotal) ? cascadeTotal : 0;
    out.waterfallLift = Number.isFinite(waterfallTotal) ? waterfallTotal : 0;
    return true;
  } catch {
    residentListRef = null;
    return false;
  }
}

/**
 * Scans deterministic rim-cascade thermal columns on active rim belts using `thermals-kernel.wasm`
 * and appends surviving `ThermalColumn` entries into `out`. Returns `false` if Wasm is unavailable.
 */
export function appendRimCascadesWasm(
  out: ThermalColumn[],
  baseSeed: number,
  centerCell: number,
  spanCells: number,
  cellCount: number,
  cellM: number,
  circumferenceM: number,
  halfW: number,
  rimBandM: number,
  pos: Readonly<RingPos>,
  queryRadiusM: number,
  topM: number,
  oceanScale: number,
  condScale: number,
  tuning: Readonly<ThermalTuning>,
): boolean {
  const rt = getRuntime();
  if (
    !rt ||
    !Array.isArray(out) ||
    !pos ||
    !tuning ||
    !Number.isFinite(baseSeed) ||
    !Number.isInteger(cellCount) ||
    cellCount < 1 ||
    cellCount > MAX_I32 ||
    !Number.isInteger(centerCell) ||
    centerCell < -MAX_I32 ||
    centerCell > MAX_I32 ||
    !Number.isInteger(spanCells) ||
    spanCells < 0 ||
    spanCells * 2 + 1 > 256 ||
    !Number.isFinite(cellM) ||
    !(cellM > 0) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(halfW) ||
    !(halfW > 0) ||
    !Number.isFinite(rimBandM) ||
    !(rimBandM > 0) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(queryRadiusM) ||
    !(queryRadiusM > 0) ||
    !Number.isFinite(topM) ||
    !Number.isFinite(oceanScale) ||
    !Number.isFinite(condScale) ||
    !Number.isFinite(tuning.rimCascadeRadiusM) ||
    !(tuning.rimCascadeRadiusM > 0) ||
    !Number.isFinite(tuning.rimCascadeMaxHeightM) ||
    !(tuning.rimCascadeMaxHeightM > 0) ||
    !Number.isFinite(tuning.rimCascadePeakLiftMps)
  ) {
    return false;
  }

  const beltInnerU = halfW - rimBandM;
  const searchReachM = queryRadiusM + tuning.rimCascadeRadiusM * 1.2;
  if (!Number.isFinite(searchReachM)) return false;

  const safePos = wrapPosForWasm(pos, circumferenceM, scratchWasmPos);
  const posTs0 = safePos.ts0;
  const posS = safePos.s;
  const posU = safePos.u;

  const startLen = out.length;
  try {
    let count = 0;

    if (posU + beltInnerU <= searchReachM) {
      count = rt.exports.scanRimCascadeSide(
        count,
        -1,
        baseSeed | 0,
        centerCell | 0,
        spanCells | 0,
        cellCount | 0,
        cellM,
        circumferenceM,
        halfW,
        rimBandM,
        posTs0,
        posS,
        posU,
        queryRadiusM,
        tuning.rimCascadeRadiusM,
        tuning.rimCascadeMaxHeightM,
        topM,
      );
    }
    if (!Number.isInteger(count) || count < 0 || count > THERMALS_WASM_MAX_COLS) return false;
    if (beltInnerU - posU <= searchReachM) {
      count = rt.exports.scanRimCascadeSide(
        count,
        1,
        baseSeed | 0,
        centerCell | 0,
        spanCells | 0,
        cellCount | 0,
        cellM,
        circumferenceM,
        halfW,
        rimBandM,
        posTs0,
        posS,
        posU,
        queryRadiusM,
        tuning.rimCascadeRadiusM,
        tuning.rimCascadeMaxHeightM,
        topM,
      );
    }

    if (!Number.isInteger(count) || count < 0 || count > THERMALS_WASM_MAX_COLS) return false;

    const pool = acquireThermalColumnPool(out);
    if (pool.count !== out.length) {
      pool.count = out.length;
    }
    const peakLiftMps = tuning.rimCascadePeakLiftMps * oceanScale;
    for (let i = 0; i < count; i++) {
      const sideSign = rt.cascSide[i] ?? 1;
      const cellIdx = rt.cascCell[i] ?? 0;
      pushPooledThermalColumn(
        pool,
        out,
        THERMAL_KIND_CASCADE,
        sideSign > 0 ? THERMAL_ID_TAG_CASCADE_POS : THERMAL_ID_TAG_CASCADE_NEG,
        cellIdx,
        rt.cascTs0[i] ?? 0,
        rt.cascS[i] ?? 0,
        rt.cascU[i] ?? 0,
        0,
        rt.cascRadius[i] ?? tuning.rimCascadeRadiusM,
        rt.cascHeight[i] ?? tuning.rimCascadeMaxHeightM,
        peakLiftMps,
        condScale,
      );
    }
    return true;
  } catch {
    rollbackThermalColumnPool(out, startLen);
    return false;
  }
}
