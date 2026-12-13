// Power Wasm runtime (pow.wasm: dpow, dpowBatch).
import { dpow as tsPow } from '../pow.ts';
import {
  type BinaryBatchViews,
  CHUNK,
  PTR_A,
  PTR_B,
  PTR_OUT,
  resolveBinaryOut,
  runBinaryBatch,
  runBinaryTsBatch,
} from './batch-common.ts';
import { POW_WASM_B64 } from './bytes-pow.ts';
import { decodeBase64, type ExportSpec, hasWasmRuntime, matchesModuleSignature } from './common.ts';

interface PowExports {
  mem: WebAssembly.Memory;
  dpow(x: number, y: number): number;
  dpow_batch(inAPtr: number, inBPtr: number, outPtr: number, n: number): void;
}

const POW_EXPORTS: readonly ExportSpec[] = [
  ['mem', 'memory'],
  ['dpow', 'function'],
  ['dpow_batch', 'function'],
];

let powBytes: Uint8Array<ArrayBuffer> | null = null;
let powModule: WebAssembly.Module | null = null;
let powExports: PowExports | null = null;
let powFailed = false;
let powViews: BinaryBatchViews | null = null;

export function getPowWasmBytes(): Uint8Array<ArrayBuffer> {
  if (powBytes === null) powBytes = decodeBase64(POW_WASM_B64);
  return powBytes;
}

export function getPowModule(): WebAssembly.Module {
  if (powModule === null) powModule = new WebAssembly.Module(getPowWasmBytes());
  return powModule;
}

export function seedPowModule(mod: unknown): void {
  if (powModule === null && matchesModuleSignature(mod, POW_EXPORTS)) {
    powModule = mod;
    powFailed = false;
    if (powExports === null) {
      dpow = lazyDpow;
    }
  }
}

function disablePowWasm(): null {
  powFailed = true;
  dpow = tsPow;
  return null;
}

function getPow(): PowExports | null {
  if (powFailed) return null;
  if (powExports === null) {
    try {
      if (!hasWasmRuntime()) return disablePowWasm();
      const exports = new WebAssembly.Instance(getPowModule()).exports as unknown as PowExports;
      powExports = exports;
      dpow = exports.dpow;
    } catch {
      return disablePowWasm();
    }
  }
  return powExports;
}

function getPowViews(exports: PowExports): BinaryBatchViews {
  const { buffer } = exports.mem;
  if (powViews === null || powViews.a.buffer !== buffer) {
    powViews = {
      a: new Float64Array(buffer, PTR_A, CHUNK),
      b: new Float64Array(buffer, PTR_B, CHUNK),
      out: new Float64Array(buffer, PTR_OUT, CHUNK),
    };
  }
  return powViews;
}

const lazyDpow = (x: number, y: number): number => getPow()?.dpow(x, y) ?? tsPow(x, y);

export let dpow: (x: number, y: number) => number = lazyDpow;

/** Bulk deterministic pow(x, y) over Float64Arrays inside WebAssembly linear memory. */
export function dpowBatch(xs: Float64Array, ys: Float64Array, out?: Float64Array): Float64Array {
  const dst = resolveBinaryOut(xs, ys, out);
  if (xs.length === 0) return dst;
  const pow = getPow();
  if (!pow) return runBinaryTsBatch(xs, ys, dst, tsPow);
  let views: BinaryBatchViews;
  try {
    views = getPowViews(pow);
  } catch {
    return runBinaryTsBatch(xs, ys, dst, tsPow);
  }
  return runBinaryBatch(xs, ys, dst, views.a, views.b, views.out, pow.dpow_batch, tsPow);
}
