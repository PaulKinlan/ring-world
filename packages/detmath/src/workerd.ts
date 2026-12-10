// Cloudflare Workers (`workerd`) conditional entry point for `@arcward/detmath` (#878).
// `workerd` forbids dynamic `new WebAssembly.Module(bytes)` compilation at the V8 embedder level,
// so this entry uses the bit-exact pure-TypeScript fdlibm reference implementations verified
// against the Wasm modules across all golden vectors (`wasm.test.ts` & `workerd.test.ts`).
import { datan, datan2 } from './atan.ts';
import { dexp } from './exp.ts';
import { dhypot } from './hypot.ts';
import { dlog } from './log.ts';
import { dpow } from './pow.ts';
import { dcos, dsin, dtan } from './trig.ts';

export { clamp, dsqrt, floorMod, fract, lerp, smoothstep } from './basic.ts';
export { datan, datan2, dcos, dexp, dhypot, dlog, dpow, dsin, dtan };

/** Compiled WebAssembly modules shape shared with the default entry point. */
export interface DetmathWasmModules {
  readonly elem: WebAssembly.Module;
  readonly pow: WebAssembly.Module;
  readonly rempio2: WebAssembly.Module;
  readonly trig: WebAssembly.Module;
}

/**
 * Dynamic `new WebAssembly.Module(bytes)` is disallowed in `workerd`; scalar and batch functions
 * run directly on the bit-exact TypeScript fdlibm backend instead.
 */
export function getDetmathWasmModules(): DetmathWasmModules {
  throw new Error(
    'detmath dynamic WebAssembly compilation is unavailable in workerd; use the built-in bit-exact TypeScript backend',
  );
}

/** No-op in `workerd`, where the pure-TypeScript fdlibm backend needs no Wasm module seeding. */
export function seedDetmathWasmModules(_modules: Partial<DetmathWasmModules>): void {}

function overlapsForward(src: Float64Array, dst: Float64Array): boolean {
  if (src.buffer !== dst.buffer) return false;
  const srcStart = src.byteOffset;
  const srcEnd = srcStart + src.byteLength;
  const dstStart = dst.byteOffset;
  return dstStart > srcStart && dstStart < srcEnd;
}

function resolveUnaryOut(xs: Float64Array, out: Float64Array | undefined): Float64Array {
  if (!(xs instanceof Float64Array)) {
    throw new RangeError('detmath batch input must be a Float64Array');
  }
  if (out !== undefined) {
    if (!(out instanceof Float64Array)) {
      throw new RangeError('detmath batch output must be a Float64Array');
    }
    if (out.length < xs.length) {
      throw new RangeError(`output buffer length ${out.length} < input length ${xs.length}`);
    }
    return out;
  }
  return new Float64Array(xs.length);
}

function resolveBinaryOut(
  a: Float64Array,
  b: Float64Array,
  out: Float64Array | undefined,
): Float64Array {
  if (!(a instanceof Float64Array) || !(b instanceof Float64Array)) {
    throw new RangeError('detmath batch inputs must be Float64Arrays');
  }
  if (a.length !== b.length) {
    throw new RangeError(`input buffer lengths differ (${a.length} !== ${b.length})`);
  }
  if (out !== undefined) {
    if (!(out instanceof Float64Array)) {
      throw new RangeError('detmath batch output must be a Float64Array');
    }
    if (out.length < a.length) {
      throw new RangeError(`output buffer length ${out.length} < input length ${a.length}`);
    }
    return out;
  }
  return new Float64Array(a.length);
}

function runUnaryBatch(
  xs: Float64Array,
  out: Float64Array | undefined,
  fn: (x: number) => number,
): Float64Array {
  const dst = resolveUnaryOut(xs, out);
  if (xs.length === 0) return dst;
  const safe = overlapsForward(xs, dst) ? new Float64Array(xs) : xs;
  for (let i = 0; i < safe.length; i++) {
    dst[i] = fn(safe[i] as number);
  }
  return dst;
}

function runBinaryBatch(
  a: Float64Array,
  b: Float64Array,
  out: Float64Array | undefined,
  fn: (x: number, y: number) => number,
): Float64Array {
  const dst = resolveBinaryOut(a, b, out);
  if (a.length === 0) return dst;
  const safeA = overlapsForward(a, dst) ? new Float64Array(a) : a;
  const safeB = overlapsForward(b, dst) ? new Float64Array(b) : b;
  for (let i = 0; i < safeA.length; i++) {
    dst[i] = fn(safeA[i] as number, safeB[i] as number);
  }
  return dst;
}

/** Bulk deterministic sine over a Float64Array (bit-exact TS fdlibm backend for workerd). */
export function dsinBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  return runUnaryBatch(xs, out, dsin);
}

/** Bulk deterministic cosine over a Float64Array (bit-exact TS fdlibm backend for workerd). */
export function dcosBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  return runUnaryBatch(xs, out, dcos);
}

/** Bulk deterministic tangent over a Float64Array (bit-exact TS fdlibm backend for workerd). */
export function dtanBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  return runUnaryBatch(xs, out, dtan);
}

/** Bulk deterministic exp over a Float64Array (bit-exact TS fdlibm backend for workerd). */
export function dexpBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  return runUnaryBatch(xs, out, dexp);
}

/** Bulk deterministic natural log over a Float64Array (bit-exact TS fdlibm backend for workerd). */
export function dlogBatch(xs: Float64Array, out?: Float64Array): Float64Array {
  return runUnaryBatch(xs, out, dlog);
}

/** Bulk deterministic pow(x, y) over Float64Arrays (bit-exact TS fdlibm backend for workerd). */
export function dpowBatch(xs: Float64Array, ys: Float64Array, out?: Float64Array): Float64Array {
  return runBinaryBatch(xs, ys, out, dpow);
}

/** Bulk deterministic atan2(y, x) over Float64Arrays (bit-exact TS fdlibm backend for workerd). */
export function datan2Batch(ys: Float64Array, xs: Float64Array, out?: Float64Array): Float64Array {
  return runBinaryBatch(ys, xs, out, datan2);
}
