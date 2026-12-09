// Synchronous WebAssembly runtime & TS fallback bridge for `@arcward/sim` thermals
// (`packages/sim/src/thermals/wasm/index.ts`, #1475).
//
// `thermals-kernel.wasm` is 1,740 bytes (<= 4,096 B) with zero external imports so
// `new WebAssembly.Module` compiles synchronously on main threads, Web Workers, and Node.
// Environments blocking runtime Wasm compilation (e.g. Cloudflare Workers) fall back transparently.
import type { RingPos } from '@arcward/core';
import type { ThermalColumn, ThermalTuning } from '../types.ts';
import { THERMALS_KERNEL_WASM_B64 } from './bytes.ts';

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

interface ThermalsWasmRuntime {
  readonly exports: ThermalsKernelExports;
  readonly colTs0: Float64Array;
  readonly colS: Float64Array;
  readonly colU: Float64Array;
  readonly colH: Float64Array;
  readonly colRadius: Float64Array;
  readonly colHeight: Float64Array;
  readonly colPeakLift: Float64Array;
  readonly colCondScale: Float64Array;
  readonly colKind: Uint8Array;
  readonly outLifts: Float64Array;
  readonly cascTs0: Float64Array;
  readonly cascS: Float64Array;
  readonly cascU: Float64Array;
  readonly cascRadius: Float64Array;
  readonly cascHeight: Float64Array;
  readonly cascCell: Int32Array;
  readonly cascSide: Int32Array;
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

function getRuntime(): ThermalsWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object' || typeof atob !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(THERMALS_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as ThermalsKernelExports;
    const buf = exports.mem.buffer;
    cachedRuntime = {
      exports,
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
): number {
  let valid = 0;
  for (let i = start; i < end; i++) {
    const col = columns[i];
    if (
      !col ||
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
    rt.colTs0[valid] = col.pos.ts0;
    rt.colS[valid] = col.pos.s;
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
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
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

  try {
    // Zero-repack fast path for stamped `collectThermalColumns` arrays within single batch size.
    const listGen = packedListGen.get(columns);
    if (total <= THERMALS_WASM_MAX_COLS && listGen !== undefined) {
      let count = residentListLen;
      if (residentListRef !== columns || residentListGen !== listGen) {
        count = packColumnsRange(rt, columns, 0, total);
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
      rt.exports.evalThermalColumnsBatch(
        count,
        pos.ts0,
        pos.s,
        pos.u,
        pos.h,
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
      const count = packColumnsRange(rt, columns, start, end);
      if (count === 0) continue;
      rt.exports.evalThermalColumnsBatch(
        count,
        pos.ts0,
        pos.s,
        pos.u,
        pos.h,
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
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(centerCell) ||
    !Number.isFinite(spanCells) ||
    !Number.isFinite(cellCount) ||
    cellCount <= 0 ||
    !Number.isFinite(cellM) ||
    cellM <= 0 ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    spanCells * 2 + 1 > 256
  ) {
    return false;
  }

  const startLen = out.length;
  try {
    const beltInnerU = halfW - rimBandM;
    const searchReachM = queryRadiusM + tuning.rimCascadeRadiusM * 1.2;
    let count = 0;

    if (pos.u + beltInnerU <= searchReachM) {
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
        pos.ts0,
        pos.s,
        pos.u,
        queryRadiusM,
        tuning.rimCascadeRadiusM,
        tuning.rimCascadeMaxHeightM,
        topM,
      );
    }
    if (beltInnerU - pos.u <= searchReachM) {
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
        pos.ts0,
        pos.s,
        pos.u,
        queryRadiusM,
        tuning.rimCascadeRadiusM,
        tuning.rimCascadeMaxHeightM,
        topM,
      );
    }

    if (count < 0 || count > THERMALS_WASM_MAX_COLS) return false;

    const peakLiftMps = tuning.rimCascadePeakLiftMps * oceanScale;
    for (let i = 0; i < count; i++) {
      const side = (rt.cascSide[i] ?? 1) > 0 ? 'p' : 'n';
      const cellIdx = rt.cascCell[i] ?? 0;
      out.push({
        id: `cascade:${side}:${cellIdx}`,
        kind: 'cascade',
        pos: {
          ts0: rt.cascTs0[i] ?? 0,
          s: rt.cascS[i] ?? 0,
          u: rt.cascU[i] ?? 0,
          h: 0,
        },
        radiusM: rt.cascRadius[i] ?? tuning.rimCascadeRadiusM,
        heightM: rt.cascHeight[i] ?? tuning.rimCascadeMaxHeightM,
        peakLiftMps,
        conditionScale: condScale,
      });
    }
    return true;
  } catch {
    out.length = startLen;
    return false;
  }
}
