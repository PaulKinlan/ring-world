// Lazy synchronous WebAssembly runtime for @arcward/worldgen transit lattice anchor
// generation and cylindrical A* pathfinding (issue #1590).
//
// `transit-kernel.wasm` is strictly <= 4,096 bytes with zero external imports so
// `new WebAssembly.Module` compiles synchronously on browser main threads, Web Workers,
// and Node. Environments disallowing dynamic Wasm compilation (e.g. Cloudflare Workers)
// fall back transparently to pure TypeScript in `route.ts`.
import type { RingContext } from '../../context/ring-context.ts';
import type { TransitLatticeLayout } from '../lattice.ts';
import type { TransitSegmentState } from '../types.ts';
import { TRANSIT_KERNEL_WASM_B64 } from './bytes.ts';

export const MAX_WASM_TRANSIT_NODES = 8192;
export const MAX_WASM_TRANSIT_ROWS = 5;

const STATE_BY_ID: readonly TransitSegmentState[] = ['intact', 'degraded', 'broken'];

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface TransitKernelExports {
  mem: WebAssembly.Memory;
  buildAnchors(): void;
  segmentState(colA: number, rowA: number, colB: number, rowB: number): number;
  solveTransitRoute(startIdx: number, goalIdx: number, allowBroken: number): number;
}

interface TransitKernelRuntime {
  readonly exports: TransitKernelExports;
  readonly cfgF64: Float64Array;
  readonly cfgI32: Int32Array;
  readonly cellU: Int32Array;
  readonly rowBaseU: Float64Array;
  readonly rowJitterU: Float64Array;
  readonly isRimRow: Int32Array;
  readonly rowLineId: Int32Array;
  readonly anchorS: Float64Array;
  readonly anchorU: Float64Array;
  readonly outNodes: Int32Array;
  readonly outLines: Int32Array;
  readonly outStates: Uint8Array;
  syncedLayout: TransitLatticeLayout | null;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: TransitKernelRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;

/** Returns raw compiled `transit-kernel.wasm` bytes (<= 4,096 bytes). */
export function getTransitKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(TRANSIT_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or null if disallowed. */
export function getTransitKernelWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getTransitKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Toggles pure-TS fallback mode for parity and `workerd` tests. */
export function setForceTransitTsFallback(enabled: boolean): void {
  forceTsFallback = enabled;
}

function getRuntime(): TransitKernelRuntime | null {
  if (forceTsFallback || wasmUnavailable) return null;
  if (runtime !== null) return runtime;
  const mod = getTransitKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as TransitKernelExports;
    const { buffer } = exports.mem;
    runtime = {
      exports,
      cfgF64: new Float64Array(buffer, 0, 5),
      cfgI32: new Int32Array(buffer, 40, 6),
      cellU: new Int32Array(buffer, 64, MAX_WASM_TRANSIT_ROWS),
      rowBaseU: new Float64Array(buffer, 96, MAX_WASM_TRANSIT_ROWS),
      rowJitterU: new Float64Array(buffer, 136, MAX_WASM_TRANSIT_ROWS),
      isRimRow: new Int32Array(buffer, 176, MAX_WASM_TRANSIT_ROWS),
      rowLineId: new Int32Array(buffer, 196, MAX_WASM_TRANSIT_ROWS),
      anchorS: new Float64Array(buffer, 1024, MAX_WASM_TRANSIT_NODES),
      anchorU: new Float64Array(buffer, 66560, MAX_WASM_TRANSIT_NODES),
      outNodes: new Int32Array(buffer, 721920, MAX_WASM_TRANSIT_NODES),
      outLines: new Int32Array(buffer, 754688, MAX_WASM_TRANSIT_NODES),
      outStates: new Uint8Array(buffer, 787456, MAX_WASM_TRANSIT_NODES),
      syncedLayout: null,
    };
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function syncLayout(
  rt: TransitKernelRuntime,
  ctx: RingContext,
  layout: TransitLatticeLayout,
): boolean {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !layout ||
    typeof layout !== 'object'
  ) {
    return false;
  }
  const cols = layout.cellsS;
  const rows = layout.rowCount;
  const circ = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  if (
    !Number.isInteger(rows) ||
    rows <= 0 ||
    rows > MAX_WASM_TRANSIT_ROWS ||
    !Number.isInteger(cols) ||
    cols <= 0 ||
    cols * rows > MAX_WASM_TRANSIT_NODES ||
    !Number.isInteger(layout.crossStride) ||
    layout.crossStride <= 0 ||
    !Number.isFinite(circ) ||
    circ <= 0 ||
    circ > 1e150 ||
    !Number.isFinite(halfW) ||
    halfW < 0 ||
    halfW > 1e150 ||
    !Number.isFinite(layout.cellSpanS) ||
    layout.cellSpanS <= 0 ||
    !Number.isFinite(layout.brokenRate) ||
    !Number.isFinite(layout.degradedRate) ||
    !Array.isArray(layout.cellU) ||
    !Array.isArray(layout.rowBaseU) ||
    !Array.isArray(layout.rowJitterU) ||
    !Array.isArray(layout.isRimRow) ||
    !Array.isArray(layout.rowLineId)
  ) {
    return false;
  }
  for (let r = 0; r < rows; r++) {
    const baseU = layout.rowBaseU[r];
    const jitterU = layout.rowJitterU[r];
    if (
      (baseU !== undefined && !Number.isFinite(baseU)) ||
      (jitterU !== undefined && !Number.isFinite(jitterU))
    ) {
      return false;
    }
  }
  if (rt.syncedLayout === layout) return true;

  rt.syncedLayout = null;
  rt.cfgF64[0] = circ;
  rt.cfgF64[1] = halfW;
  rt.cfgF64[2] = layout.cellSpanS;
  rt.cfgF64[3] = layout.brokenRate;
  rt.cfgF64[4] = layout.degradedRate;

  rt.cfgI32[0] = layout.seed | 0;
  rt.cfgI32[1] = layout.edgeSeed | 0;
  rt.cfgI32[2] = cols;
  rt.cfgI32[3] = rows;
  rt.cfgI32[4] = layout.crossStride;
  rt.cfgI32[5] = layout.crossLineBase;

  for (let r = 0; r < rows; r++) {
    rt.cellU[r] = layout.cellU[r] ?? 0;
    rt.rowBaseU[r] = layout.rowBaseU[r] ?? 0;
    rt.rowJitterU[r] = layout.rowJitterU[r] ?? 0;
    rt.isRimRow[r] = (layout.isRimRow[r] ?? false) ? 1 : 0;
    rt.rowLineId[r] = layout.rowLineId[r] ?? 0;
  }

  try {
    rt.exports.buildAnchors();
  } catch {
    return false;
  }
  rt.syncedLayout = layout;
  return true;
}

/** True when `transit-kernel.wasm` compiled and active (not forced off). */
export function isTransitWasmActive(): boolean {
  return getRuntime() !== null;
}

/** Fills caller-allocated `outS` & `outU` anchor arrays via `transit-kernel.wasm` when available. */
export function fillAnchorArraysWasm(
  ctx: RingContext,
  layout: TransitLatticeLayout,
  outS: Float64Array,
  outU: Float64Array,
): boolean {
  if (!outS || !outU) return false;
  const rt = getRuntime();
  if (rt === null || !syncLayout(rt, ctx, layout)) return false;
  const total = layout.cellsS * layout.rowCount;
  if (outS.length < total || outU.length < total) return false;
  outS.set(rt.anchorS.subarray(0, total));
  outU.set(rt.anchorU.subarray(0, total));
  return true;
}

export interface WasmRouteResult {
  readonly status: 'found' | 'unreachable' | 'fallback';
  readonly nodeCount: number;
  readonly nodes: Int32Array;
  readonly lines: Int32Array;
  readonly states: Uint8Array;
}

const emptyI32 = new Int32Array(0);
const emptyU8 = new Uint8Array(0);

/** Runs full cylindrical A* routing inside `transit-kernel.wasm`. */
export function solveTransitRouteWasm(
  ctx: RingContext,
  layout: TransitLatticeLayout,
  startIdx: number,
  goalIdx: number,
  allowBroken: boolean,
): WasmRouteResult {
  const rt = getRuntime();
  if (rt === null || !syncLayout(rt, ctx, layout)) {
    return { status: 'fallback', nodeCount: 0, nodes: emptyI32, lines: emptyI32, states: emptyU8 };
  }
  const total = layout.cellsS * layout.rowCount;
  if (
    !Number.isInteger(startIdx) ||
    startIdx < 0 ||
    startIdx >= total ||
    !Number.isInteger(goalIdx) ||
    goalIdx < 0 ||
    goalIdx >= total
  ) {
    return { status: 'fallback', nodeCount: 0, nodes: emptyI32, lines: emptyI32, states: emptyU8 };
  }
  let res: number;
  try {
    res = rt.exports.solveTransitRoute(startIdx, goalIdx, allowBroken ? 1 : 0);
  } catch {
    rt.syncedLayout = null;
    return { status: 'fallback', nodeCount: 0, nodes: emptyI32, lines: emptyI32, states: emptyU8 };
  }
  if (res < 0 || res > total) {
    return { status: 'fallback', nodeCount: 0, nodes: emptyI32, lines: emptyI32, states: emptyU8 };
  }
  if (res === 0) {
    return {
      status: 'unreachable',
      nodeCount: 0,
      nodes: emptyI32,
      lines: emptyI32,
      states: emptyU8,
    };
  }
  return {
    status: 'found',
    nodeCount: res,
    nodes: rt.outNodes,
    lines: rt.outLines,
    states: rt.outStates,
  };
}

/** Converts encoded state byte (0|1|2) from `solveTransitRouteWasm` to `TransitSegmentState`. */
export function transitStateFromCode(code: number): TransitSegmentState {
  return STATE_BY_ID[code] ?? 'intact';
}
