// Trigonometric Wasm runtime (rempio2.wasm + trig.wasm: dsin, dcos, dtan & batches).
import { dcos as tsCos, dsin as tsSin, dtan as tsTan } from '../trig.ts';
import {
  CHUNK,
  PTR_A,
  PTR_OUT,
  resolveUnaryOut,
  runUnaryBatch,
  runUnaryTsBatch,
  type UnaryBatchViews,
} from './batch-common.ts';
import { REMPIO2_WASM_B64 } from './bytes-rempio2.ts';
import { TRIG_WASM_B64 } from './bytes-trig.ts';
import {
  decodeBase64,
  type ExportSpec,
  hasWasmRuntime,
  type ImportSpec,
  matchesModuleSignature,
} from './common.ts';

interface RemExports {
  mem: WebAssembly.Memory;
  rempio2(x: number): number;
}

interface TrigExports {
  dsin(x: number): number;
  dcos(x: number): number;
  dtan(x: number): number;
  dsin_batch(inPtr: number, outPtr: number, n: number): void;
  dcos_batch(inPtr: number, outPtr: number, n: number): void;
  dtan_batch(inPtr: number, outPtr: number, n: number): void;
}

const REMPIO2_EXPORTS: readonly ExportSpec[] = [
  ['mem', 'memory'],
  ['rempio2', 'function'],
];

const TRIG_IMPORTS: readonly ImportSpec[] = [
  ['rem', 'mem', 'memory'],
  ['rem', 'rempio2', 'function'],
];

const TRIG_EXPORTS: readonly ExportSpec[] = [
  ['dsin', 'function'],
  ['dcos', 'function'],
  ['dtan', 'function'],
  ['dsin_batch', 'function'],
  ['dcos_batch', 'function'],
  ['dtan_batch', 'function'],
];

let rempio2Bytes: Uint8Array<ArrayBuffer> | null = null;
let trigBytes: Uint8Array<ArrayBuffer> | null = null;
let rempio2Module: WebAssembly.Module | null = null;
let trigModule: WebAssembly.Module | null = null;
let remExports: RemExports | null = null;
let trigExports: TrigExports | null = null;
let remFailed = false;
let trigFailed = false;
let trigViews: UnaryBatchViews | null = null;

export function getRempio2WasmBytes(): Uint8Array<ArrayBuffer> {
  if (rempio2Bytes === null) rempio2Bytes = decodeBase64(REMPIO2_WASM_B64);
  return rempio2Bytes;
}

export function getTrigWasmBytes(): Uint8Array<ArrayBuffer> {
  if (trigBytes === null) trigBytes = decodeBase64(TRIG_WASM_B64);
  return trigBytes;
}

export function getRempio2Module(): WebAssembly.Module {
  if (rempio2Module === null) rempio2Module = new WebAssembly.Module(getRempio2WasmBytes());
  return rempio2Module;
}

export function getTrigModule(): WebAssembly.Module {
  if (trigModule === null) trigModule = new WebAssembly.Module(getTrigWasmBytes());
  return trigModule;
}

export function seedRempio2Module(mod: unknown): void {
  if (rempio2Module === null && matchesModuleSignature(mod, REMPIO2_EXPORTS)) {
    rempio2Module = mod;
    remFailed = false;
    if (trigExports === null) {
      trigFailed = false;
      dsin = lazyDsin;
      dcos = lazyDcos;
      dtan = lazyDtan;
    }
  }
}

export function seedTrigModule(mod: unknown): void {
  if (trigModule === null && matchesModuleSignature(mod, TRIG_EXPORTS, TRIG_IMPORTS)) {
    trigModule = mod;
    trigFailed = false;
    if (trigExports === null) {
      dsin = lazyDsin;
      dcos = lazyDcos;
      dtan = lazyDtan;
    }
  }
}

function disableTrigWasm(): null {
  trigFailed = true;
  dsin = tsSin;
  dcos = tsCos;
  dtan = tsTan;
  return null;
}

function getRem(): RemExports | null {
  if (remFailed) return null;
  if (remExports === null) {
    try {
      if (!hasWasmRuntime()) {
        remFailed = true;
        return null;
      }
      remExports = new WebAssembly.Instance(getRempio2Module()).exports as unknown as RemExports;
    } catch {
      remFailed = true;
      return null;
    }
  }
  return remExports;
}

function getTrig(): TrigExports | null {
  if (trigFailed) return null;
  if (trigExports === null) {
    try {
      if (!hasWasmRuntime()) return disableTrigWasm();
      const rem = getRem();
      if (rem === null) return disableTrigWasm();
      const exports = new WebAssembly.Instance(getTrigModule(), {
        rem: { mem: rem.mem, rempio2: rem.rempio2 },
      }).exports as unknown as TrigExports;
      trigExports = exports;
      dsin = exports.dsin;
      dcos = exports.dcos;
      dtan = exports.dtan;
    } catch {
      remExports = null;
      remFailed = true;
      return disableTrigWasm();
    }
  }
  return trigExports;
}

function getTrigViews(rem: RemExports): UnaryBatchViews {
  const { buffer } = rem.mem;
  if (trigViews === null || trigViews.a.buffer !== buffer) {
    trigViews = {
      a: new Float64Array(buffer, PTR_A, CHUNK),
      out: new Float64Array(buffer, PTR_OUT, CHUNK),
    };
  }
  return trigViews;
}

const lazyDsin = (x: number): number => getTrig()?.dsin(x) ?? tsSin(x);
const lazyDcos = (x: number): number => getTrig()?.dcos(x) ?? tsCos(x);
const lazyDtan = (x: number): number => getTrig()?.dtan(x) ?? tsTan(x);

export let dsin: (x: number) => number = lazyDsin;
export let dcos: (x: number) => number = lazyDcos;
export let dtan: (x: number) => number = lazyDtan;

/** Bulk deterministic sine over a Float64Array inside WebAssembly linear memory. */
export function dsinBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveUnaryOut(xs, out);
  if (xs.length === 0) return dst;
  const trig = getTrig();
  const rem = trig ? getRem() : null;
  if (!trig || !rem) return runUnaryTsBatch(xs, dst, tsSin);
  let views: UnaryBatchViews;
  try {
    views = getTrigViews(rem);
  } catch {
    return runUnaryTsBatch(xs, dst, tsSin);
  }
  return runUnaryBatch(xs, dst, views.a, views.out, trig.dsin_batch, tsSin);
}

/** Bulk deterministic cosine over a Float64Array inside WebAssembly linear memory. */
export function dcosBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveUnaryOut(xs, out);
  if (xs.length === 0) return dst;
  const trig = getTrig();
  const rem = trig ? getRem() : null;
  if (!trig || !rem) return runUnaryTsBatch(xs, dst, tsCos);
  let views: UnaryBatchViews;
  try {
    views = getTrigViews(rem);
  } catch {
    return runUnaryTsBatch(xs, dst, tsCos);
  }
  return runUnaryBatch(xs, dst, views.a, views.out, trig.dcos_batch, tsCos);
}

/** Bulk deterministic tangent over a Float64Array inside WebAssembly linear memory. */
export function dtanBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveUnaryOut(xs, out);
  if (xs.length === 0) return dst;
  const trig = getTrig();
  const rem = trig ? getRem() : null;
  if (!trig || !rem) return runUnaryTsBatch(xs, dst, tsTan);
  let views: UnaryBatchViews;
  try {
    views = getTrigViews(rem);
  } catch {
    return runUnaryTsBatch(xs, dst, tsTan);
  }
  return runUnaryBatch(xs, dst, views.a, views.out, trig.dtan_batch, tsTan);
}
