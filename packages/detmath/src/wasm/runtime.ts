// Synchronous WebAssembly runtime for @arcward/detmath (decision 2026-12-08-detmath-webassembly).
// All four modules are strictly <= 4,096 bytes so synchronous `new WebAssembly.Module` succeeds
// on browser main threads, Web Workers, and Node without making the public API async.
import { ELEM_WASM_B64, POW_WASM_B64, REMPIO2_WASM_B64, TRIG_WASM_B64 } from './bytes.ts';

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const ELEM_WASM_BYTES = decodeBase64(ELEM_WASM_B64);
export const POW_WASM_BYTES = decodeBase64(POW_WASM_B64);
export const REMPIO2_WASM_BYTES = decodeBase64(REMPIO2_WASM_B64);
export const TRIG_WASM_BYTES = decodeBase64(TRIG_WASM_B64);

interface ElemExports {
  mem: WebAssembly.Memory;
  dexp(x: number): number;
  dlog(x: number): number;
  dhypot(x: number, y: number): number;
  datan(x: number): number;
  datan2(y: number, x: number): number;
  dexp_batch(inPtr: number, outPtr: number, n: number): void;
  dlog_batch(inPtr: number, outPtr: number, n: number): void;
  datan2_batch(inYPtr: number, inXPtr: number, outPtr: number, n: number): void;
}

interface PowExports {
  mem: WebAssembly.Memory;
  dpow(x: number, y: number): number;
  dpow_batch(inAPtr: number, inBPtr: number, outPtr: number, n: number): void;
}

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

const elemExports = new WebAssembly.Instance(new WebAssembly.Module(ELEM_WASM_BYTES))
  .exports as unknown as ElemExports;
const powExports = new WebAssembly.Instance(new WebAssembly.Module(POW_WASM_BYTES))
  .exports as unknown as PowExports;
const remExports = new WebAssembly.Instance(new WebAssembly.Module(REMPIO2_WASM_BYTES))
  .exports as unknown as RemExports;
const trigExports = new WebAssembly.Instance(new WebAssembly.Module(TRIG_WASM_BYTES), {
  rem: { mem: remExports.mem, rempio2: remExports.rempio2 },
}).exports as unknown as TrigExports;

// Direct bindings to Wasm exports (zero JS wrapper overhead per scalar call).
export const dexp: (x: number) => number = elemExports.dexp;
export const dlog: (x: number) => number = elemExports.dlog;
export const dhypot: (x: number, y: number) => number = elemExports.dhypot;
export const datan: (x: number) => number = elemExports.datan;
export const datan2: (y: number, x: number) => number = elemExports.datan2;
export const dpow: (x: number, y: number) => number = powExports.dpow;
export const dsin: (x: number) => number = trigExports.dsin;
export const dcos: (x: number) => number = trigExports.dcos;
export const dtan: (x: number) => number = trigExports.dtan;

// Bulk scratch layout (all modules allocate 2 pages = 131,072 bytes; 0..4095 reserved for static data):
//   [4096 .. 36864):   bufA (4096 f64s)
//   [36864 .. 69632):  bufB (4096 f64s)
//   [69632 .. 102400): bufOut (4096 f64s)
const CHUNK = 4096;
const PTR_A = 4096;
const PTR_B = PTR_A + CHUNK * 8;
const PTR_OUT = PTR_B + CHUNK * 8;

const elemF64A = new Float64Array(elemExports.mem.buffer, PTR_A, CHUNK);
const elemF64B = new Float64Array(elemExports.mem.buffer, PTR_B, CHUNK);
const elemF64Out = new Float64Array(elemExports.mem.buffer, PTR_OUT, CHUNK);

const powF64A = new Float64Array(powExports.mem.buffer, PTR_A, CHUNK);
const powF64B = new Float64Array(powExports.mem.buffer, PTR_B, CHUNK);
const powF64Out = new Float64Array(powExports.mem.buffer, PTR_OUT, CHUNK);

const trigF64A = new Float64Array(remExports.mem.buffer, PTR_A, CHUNK);
const trigF64Out = new Float64Array(remExports.mem.buffer, PTR_OUT, CHUNK);

function overlapsForward(src: Float64Array, dst: Float64Array): boolean {
  if (src.buffer !== dst.buffer || src.length <= CHUNK) return false;
  const srcStart = src.byteOffset;
  const srcEnd = srcStart + src.byteLength;
  const dstStart = dst.byteOffset;
  return dstStart > srcStart && dstStart < srcEnd;
}

function runUnaryBatch(
  src: Float64Array,
  dst: Float64Array,
  bufIn: Float64Array,
  bufOut: Float64Array,
  fn: (inPtr: number, outPtr: number, n: number) => void,
): Float64Array {
  if (dst.length < src.length) {
    throw new RangeError(`output buffer length ${dst.length} < input length ${src.length}`);
  }
  const safeSrc = overlapsForward(src, dst) ? new Float64Array(src) : src;
  for (let offset = 0; offset < safeSrc.length; offset += CHUNK) {
    const n = Math.min(CHUNK, safeSrc.length - offset);
    bufIn.set(safeSrc.subarray(offset, offset + n));
    fn(PTR_A, PTR_OUT, n);
    dst.set(bufOut.subarray(0, n), offset);
  }
  return dst;
}

function runBinaryBatch(
  a: Float64Array,
  b: Float64Array,
  dst: Float64Array,
  bufA: Float64Array,
  bufB: Float64Array,
  bufOut: Float64Array,
  fn: (inAPtr: number, inBPtr: number, outPtr: number, n: number) => void,
): Float64Array {
  if (a.length !== b.length) {
    throw new RangeError(`input buffer lengths differ (${a.length} !== ${b.length})`);
  }
  if (dst.length < a.length) {
    throw new RangeError(`output buffer length ${dst.length} < input length ${a.length}`);
  }
  const safeA = overlapsForward(a, dst) ? new Float64Array(a) : a;
  const safeB = overlapsForward(b, dst) ? new Float64Array(b) : b;
  for (let offset = 0; offset < safeA.length; offset += CHUNK) {
    const n = Math.min(CHUNK, safeA.length - offset);
    bufA.set(safeA.subarray(offset, offset + n));
    bufB.set(safeB.subarray(offset, offset + n));
    fn(PTR_A, PTR_B, PTR_OUT, n);
    dst.set(bufOut.subarray(0, n), offset);
  }
  return dst;
}

/** Bulk deterministic sine over a Float64Array inside WebAssembly linear memory. */
export function dsinBatch(
  xs: Float64Array,
  out: Float64Array = new Float64Array(xs.length),
): Float64Array {
  return runUnaryBatch(xs, out, trigF64A, trigF64Out, trigExports.dsin_batch);
}

/** Bulk deterministic cosine over a Float64Array inside WebAssembly linear memory. */
export function dcosBatch(
  xs: Float64Array,
  out: Float64Array = new Float64Array(xs.length),
): Float64Array {
  return runUnaryBatch(xs, out, trigF64A, trigF64Out, trigExports.dcos_batch);
}

/** Bulk deterministic tangent over a Float64Array inside WebAssembly linear memory. */
export function dtanBatch(
  xs: Float64Array,
  out: Float64Array = new Float64Array(xs.length),
): Float64Array {
  return runUnaryBatch(xs, out, trigF64A, trigF64Out, trigExports.dtan_batch);
}

/** Bulk deterministic exp over a Float64Array inside WebAssembly linear memory. */
export function dexpBatch(
  xs: Float64Array,
  out: Float64Array = new Float64Array(xs.length),
): Float64Array {
  return runUnaryBatch(xs, out, elemF64A, elemF64Out, elemExports.dexp_batch);
}

/** Bulk deterministic natural log over a Float64Array inside WebAssembly linear memory. */
export function dlogBatch(
  xs: Float64Array,
  out: Float64Array = new Float64Array(xs.length),
): Float64Array {
  return runUnaryBatch(xs, out, elemF64A, elemF64Out, elemExports.dlog_batch);
}

/** Bulk deterministic pow(x, y) over Float64Arrays inside WebAssembly linear memory. */
export function dpowBatch(
  xs: Float64Array,
  ys: Float64Array,
  out: Float64Array = new Float64Array(xs.length),
): Float64Array {
  return runBinaryBatch(xs, ys, out, powF64A, powF64B, powF64Out, powExports.dpow_batch);
}

/** Bulk deterministic atan2(y, x) over Float64Arrays inside WebAssembly linear memory. */
export function datan2Batch(
  ys: Float64Array,
  xs: Float64Array,
  out: Float64Array = new Float64Array(ys.length),
): Float64Array {
  return runBinaryBatch(ys, xs, out, elemF64A, elemF64B, elemF64Out, elemExports.datan2_batch);
}
