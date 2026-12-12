// Shared Float64Array linear-memory batch runners for @arcward/detmath Wasm modules.

// Bulk scratch layout (all modules allocate 2 pages = 131,072 bytes; 0..4095 reserved for static data):
//   [4096 .. 36864):   bufA (4096 f64s)
//   [36864 .. 69632):  bufB (4096 f64s)
//   [69632 .. 102400): bufOut (4096 f64s)
export const CHUNK = 4096;
export const PTR_A = 4096;
export const PTR_B = PTR_A + CHUNK * 8;
export const PTR_OUT = PTR_B + CHUNK * 8;

export interface BinaryBatchViews {
  readonly a: Float64Array;
  readonly b: Float64Array;
  readonly out: Float64Array;
}

export interface UnaryBatchViews {
  readonly a: Float64Array;
  readonly out: Float64Array;
}

function overlapsForward(src: Float64Array, dst: Float64Array, minLen = CHUNK): boolean {
  if (src.buffer !== dst.buffer || src.length <= minLen) return false;
  const srcStart = src.byteOffset;
  const srcEnd = srcStart + src.byteLength;
  const dstStart = dst.byteOffset;
  return dstStart > srcStart && dstStart < srcEnd;
}

export function runUnaryTsBatch(
  xs: Float64Array,
  dst: Float64Array,
  fn: (x: number) => number,
  startIndex = 0,
): Float64Array {
  const safe = overlapsForward(xs, dst, 0) ? new Float64Array(xs) : xs;
  for (let i = startIndex; i < safe.length; i++) {
    dst[i] = fn(safe[i] as number);
  }
  return dst;
}

export function runBinaryTsBatch(
  a: Float64Array,
  b: Float64Array,
  dst: Float64Array,
  fn: (x: number, y: number) => number,
  startIndex = 0,
): Float64Array {
  const safeA = overlapsForward(a, dst, 0) ? new Float64Array(a) : a;
  const safeB = overlapsForward(b, dst, 0) ? new Float64Array(b) : b;
  for (let i = startIndex; i < safeA.length; i++) {
    dst[i] = fn(safeA[i] as number, safeB[i] as number);
  }
  return dst;
}

export function runUnaryBatch(
  src: Float64Array,
  dst: Float64Array,
  bufIn: Float64Array,
  bufOut: Float64Array,
  fn: (inPtr: number, outPtr: number, n: number) => void,
  tsFn: (x: number) => number,
): Float64Array {
  if (dst.length < src.length) {
    throw new RangeError(`output buffer length ${dst.length} < input length ${src.length}`);
  }
  const safeSrc = overlapsForward(src, dst) ? new Float64Array(src) : src;
  let offset = 0;
  try {
    for (; offset < safeSrc.length; offset += CHUNK) {
      const n = Math.min(CHUNK, safeSrc.length - offset);
      bufIn.set(safeSrc.subarray(offset, offset + n));
      fn(PTR_A, PTR_OUT, n);
      dst.set(bufOut.subarray(0, n), offset);
    }
    return dst;
  } catch {
    return runUnaryTsBatch(safeSrc, dst, tsFn, offset);
  }
}

export function runBinaryBatch(
  a: Float64Array,
  b: Float64Array,
  dst: Float64Array,
  bufA: Float64Array,
  bufB: Float64Array,
  bufOut: Float64Array,
  fn: (inAPtr: number, inBPtr: number, outPtr: number, n: number) => void,
  tsFn: (x: number, y: number) => number,
): Float64Array {
  if (a.length !== b.length) {
    throw new RangeError(`input buffer lengths differ (${a.length} !== ${b.length})`);
  }
  if (dst.length < a.length) {
    throw new RangeError(`output buffer length ${dst.length} < input length ${a.length}`);
  }
  const safeA = overlapsForward(a, dst) ? new Float64Array(a) : a;
  const safeB = overlapsForward(b, dst) ? new Float64Array(b) : b;
  let offset = 0;
  try {
    for (; offset < safeA.length; offset += CHUNK) {
      const n = Math.min(CHUNK, safeA.length - offset);
      bufA.set(safeA.subarray(offset, offset + n));
      bufB.set(safeB.subarray(offset, offset + n));
      fn(PTR_A, PTR_B, PTR_OUT, n);
      dst.set(bufOut.subarray(0, n), offset);
    }
    return dst;
  } catch {
    return runBinaryTsBatch(safeA, safeB, dst, tsFn, offset);
  }
}

export function resolveUnaryOut(xs: Float64Array, out: Float64Array | undefined): Float64Array {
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

export function resolveBinaryOut(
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
