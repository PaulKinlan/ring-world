// Lazy synchronous WebAssembly bridge and `atob`-free decoder for the resolve/TAA
// reprojection, jitter, and dynamic-resolution math kernel (`reproject-kernel.wat`, #736).
//
// `reproject-kernel.wasm` is <= 4,096 B with zero external imports and a fixed 1-page
// (65,536 B) static memory arena (`0` `memory.grow`) so `new WebAssembly.Module(bytes)`
// compiles synchronously on main threads, Web Workers, and Node. Restricted runtimes or
// forced fallback tests degrade seamlessly to pure TypeScript.
import { REPROJECT_KERNEL_WASM_B64 } from './bytes.ts';

interface ReprojectKernelExports {
  readonly mem: WebAssembly.Memory;
  reprojectFromDepth(uvX: number, uvY: number, depth: number, jx: number, jy: number): number;
  reprojectFromDepthBatch(
    count: number,
    jx: number,
    jy: number,
    inPtr: number,
    outPtr: number,
  ): number;
  toWork(r: number, g: number, b: number, expNow: number): void;
  toWorkBatch(count: number, expNow: number, inPtr: number, outPtr: number): void;
  fromWork(y: number, co: number, cg: number, invExp: number): void;
  fromWorkBatch(count: number, invExp: number, inPtr: number, outPtr: number): void;
  cubicWeights(f: number, c: number): void;
  cubicWeightsBatch(count: number, c: number, fPtr: number, outPtr: number): void;
  sampleWeight(dist: number, falloff: number): number;
  sampleWeightBatch(count: number, falloff: number, distPtr: number, outPtr: number): void;
  accumulate(w: number, s: number, wMax: number): number;
  halton(index: number, base: number): number;
  applyJitter(jx: number, jy: number, inPtr: number, outPtr: number): void;
  dynresEvalStep(
    count: number,
    index: number,
    top: number,
    minScale: number,
    maxScale: number,
    step: number,
    budgetMs: number,
    downAt: number,
    upAt: number,
    missedMs: number,
    gpuSeen: number,
  ): number;
}

export interface ResolveWasmRuntime {
  readonly exports: ReprojectKernelExports;
  readonly f64: Float64Array;
}

const WASM_PAGE_BYTES = 65_536;
const MAT_A_F64 = 0; // byte 0..127 (16 f64)
const MAT_B_F64 = 16; // byte 128..255 (16 f64)
const DYNRES_SAMPLES_F64 = 32; // byte 256..511 (32 f64)
const SCALAR_OUT_F64 = 96; // byte 768..1023 (32 f64)

const ARENA_BYTES = 1024;
const ARENA_F64 = ARENA_BYTES >> 3; // 128
const REPROJECT_CHUNK = 512; // 512 * 3 * 8 = 12,288 B in + 12,288 B out
const TRIPLE_CHUNK = 1024; // 1024 * 3 * 8 = 24,576 B in + 24,576 B out
const CUBIC_CHUNK = 1024; // 1024 * 8 = 8,192 B in + 1024 * 32 = 32,768 B out
const WEIGHT_CHUNK = 2048; // 2048 * 8 = 16,384 B in + 16,384 B out

// Pure-JS Base64 LUT (atob-free, safe across Web Workers, Node, and restricted runtimes).
const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const cleanLen = b64.endsWith('==')
    ? b64.length - 2
    : b64.endsWith('=')
      ? b64.length - 1
      : b64.length;
  const outLen = (cleanLen * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let o = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = B64_LUT[b64.charCodeAt(i)] ?? 0;
    const c1 = B64_LUT[b64.charCodeAt(i + 1)] ?? 0;
    const has2 = i + 2 < cleanLen;
    const has3 = i + 3 < cleanLen;
    const c2 = has2 ? (B64_LUT[b64.charCodeAt(i + 2)] ?? 0) : 0;
    const c3 = has3 ? (B64_LUT[b64.charCodeAt(i + 3)] ?? 0) : 0;
    out[o++] = (c0 << 2) | (c1 >> 4);
    if (has2 && o < outLen) out[o++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (has3 && o < outLen) out[o++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

let cachedRuntime: ResolveWasmRuntime | null | undefined;
let forceFallback = false;

/** Forces pure-TypeScript fallback (parity testing). */
export function setResolveWasmFallbackForTest(fallback: boolean): void {
  forceFallback = fallback;
}

/** Clears cached WASM instance (for `WebAssembly = undefined` / `Module`-throw tests). */
export function resetResolveWasmForTest(): void {
  cachedRuntime = undefined;
}

/** Reports whether the synchronous WASM resolve kernel compiled and initialized cleanly. */
export function isResolveWasmActive(): boolean {
  return getResolveWasmRuntime() !== null;
}

/** Returns the cached synchronous WASM runtime or `null` when unavailable/disabled. */
export function getResolveWasmRuntime(): ResolveWasmRuntime | null {
  if (forceFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object' || typeof WebAssembly?.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(REPROJECT_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as ReprojectKernelExports;
    if (!exports.mem || exports.mem.buffer.byteLength < WASM_PAGE_BYTES) {
      cachedRuntime = null;
      return null;
    }
    cachedRuntime = {
      exports,
      f64: new Float64Array(exports.mem.buffer),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

function writeMat4(f64: Float64Array, base: number, m: ArrayLike<number>): void {
  for (let i = 0; i < 16; i++) {
    f64[base + i] = m[i] ?? 0;
  }
}

/** Scalar WASM `reprojectFromDepth`; returns `null` if WASM is inactive. */
export function reprojectFromDepthWasm<T extends { [i: number]: number }>(
  uvX: number,
  uvY: number,
  depth: number,
  invViewProj: ArrayLike<number>,
  prevViewProj: ArrayLike<number>,
  jitterNdcX: number,
  jitterNdcY: number,
  out: T,
): boolean | null {
  const rt = getResolveWasmRuntime();
  if (!rt) return null;
  writeMat4(rt.f64, MAT_A_F64, invViewProj);
  writeMat4(rt.f64, MAT_B_F64, prevViewProj);
  const ok = rt.exports.reprojectFromDepth(uvX, uvY, depth, jitterNdcX, jitterNdcY);
  if (ok === 0) return false;
  out[0] = rt.f64[SCALAR_OUT_F64] as number;
  out[1] = rt.f64[SCALAR_OUT_F64 + 1] as number;
  return true;
}

/** Chunked zero-grow WASM batch `reprojectFromDepth` (`uvDepths`: packed `[uvX, uvY, depth] * N`). */
export function reprojectFromDepthBatchWasm(
  uvDepths: Float64Array,
  count: number,
  invViewProj: ArrayLike<number>,
  prevViewProj: ArrayLike<number>,
  jitterNdcX: number,
  jitterNdcY: number,
  outUvValid: Float64Array,
  tsFallback: (
    uvX: number,
    uvY: number,
    depth: number,
    invViewProj: ArrayLike<number>,
    prevViewProj: ArrayLike<number>,
    jitterNdcX: number,
    jitterNdcY: number,
    out: [number, number],
  ) => boolean,
): number {
  const rt = getResolveWasmRuntime();
  if (!rt) {
    let validCount = 0;
    const tmp: [number, number] = [0, 0];
    for (let i = 0; i < count; i++) {
      const base = i * 3;
      const ok = tsFallback(
        uvDepths[base] as number,
        uvDepths[base + 1] as number,
        uvDepths[base + 2] as number,
        invViewProj,
        prevViewProj,
        jitterNdcX,
        jitterNdcY,
        tmp,
      );
      if (ok) {
        outUvValid[base] = tmp[0];
        outUvValid[base + 1] = tmp[1];
        outUvValid[base + 2] = 1;
        validCount++;
      } else {
        outUvValid[base + 2] = 0;
      }
    }
    return validCount;
  }

  writeMat4(rt.f64, MAT_A_F64, invViewProj);
  writeMat4(rt.f64, MAT_B_F64, prevViewProj);
  const inF64 = ARENA_F64;
  const outF64 = inF64 + REPROJECT_CHUNK * 3;
  const inPtr = ARENA_BYTES;
  const outPtr = outF64 * 8;
  let totalValid = 0;
  for (let offset = 0; offset < count; offset += REPROJECT_CHUNK) {
    const chunk = Math.min(REPROJECT_CHUNK, count - offset);
    const srcStart = offset * 3;
    const srcEnd = srcStart + chunk * 3;
    rt.f64.set(uvDepths.subarray(srcStart, srcEnd), inF64);
    totalValid += rt.exports.reprojectFromDepthBatch(chunk, jitterNdcX, jitterNdcY, inPtr, outPtr);
    for (let i = 0; i < chunk; i++) {
      const dst = srcStart + i * 3;
      const src = outF64 + i * 3;
      const ok = rt.f64[src + 2] as number;
      if (ok !== 0) {
        outUvValid[dst] = rt.f64[src] as number;
        outUvValid[dst + 1] = rt.f64[src + 1] as number;
        outUvValid[dst + 2] = 1;
      } else {
        outUvValid[dst + 2] = 0;
      }
    }
  }
  return totalValid;
}

/** Scalar WASM `toWork`; returns `null` if WASM is inactive. */
export function toWorkWasm<T extends { [i: number]: number }>(
  r: number,
  g: number,
  b: number,
  expNow: number,
  out: T,
): T | null {
  const rt = getResolveWasmRuntime();
  if (!rt) return null;
  rt.exports.toWork(r, g, b, expNow);
  out[0] = rt.f64[SCALAR_OUT_F64] as number;
  out[1] = rt.f64[SCALAR_OUT_F64 + 1] as number;
  out[2] = rt.f64[SCALAR_OUT_F64 + 2] as number;
  return out;
}

/** Chunked WASM batch `toWork` (`rgb`: packed `[r, g, b] * count`). */
export function toWorkBatchWasm(
  rgb: Float64Array,
  count: number,
  expNow: number,
  outYCoCg: Float64Array,
  tsFallback: (
    r: number,
    g: number,
    b: number,
    expNow: number,
    out: [number, number, number],
  ) => unknown,
): void {
  const rt = getResolveWasmRuntime();
  if (!rt) {
    const tmp: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < count; i++) {
      const base = i * 3;
      tsFallback(
        rgb[base] as number,
        rgb[base + 1] as number,
        rgb[base + 2] as number,
        expNow,
        tmp,
      );
      outYCoCg[base] = tmp[0];
      outYCoCg[base + 1] = tmp[1];
      outYCoCg[base + 2] = tmp[2];
    }
    return;
  }
  const inF64 = ARENA_F64;
  const outF64 = inF64 + TRIPLE_CHUNK * 3;
  const inPtr = ARENA_BYTES;
  const outPtr = outF64 * 8;
  for (let offset = 0; offset < count; offset += TRIPLE_CHUNK) {
    const chunk = Math.min(TRIPLE_CHUNK, count - offset);
    const start = offset * 3;
    const len = chunk * 3;
    rt.f64.set(rgb.subarray(start, start + len), inF64);
    rt.exports.toWorkBatch(chunk, expNow, inPtr, outPtr);
    outYCoCg.set(rt.f64.subarray(outF64, outF64 + len), start);
  }
}

/** Scalar WASM `fromWork`; returns `null` if WASM is inactive. */
export function fromWorkWasm<T extends { [i: number]: number }>(
  y: number,
  co: number,
  cg: number,
  invExp: number,
  out: T,
): T | null {
  const rt = getResolveWasmRuntime();
  if (!rt) return null;
  rt.exports.fromWork(y, co, cg, invExp);
  out[0] = rt.f64[SCALAR_OUT_F64] as number;
  out[1] = rt.f64[SCALAR_OUT_F64 + 1] as number;
  out[2] = rt.f64[SCALAR_OUT_F64 + 2] as number;
  return out;
}

/** Chunked WASM batch `fromWork` (`ycocg`: packed `[y, co, cg] * count`). */
export function fromWorkBatchWasm(
  ycocg: Float64Array,
  count: number,
  invExp: number,
  outRgb: Float64Array,
  tsFallback: (
    y: number,
    co: number,
    cg: number,
    invExp: number,
    out: [number, number, number],
  ) => unknown,
): void {
  const rt = getResolveWasmRuntime();
  if (!rt) {
    const tmp: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < count; i++) {
      const base = i * 3;
      tsFallback(
        ycocg[base] as number,
        ycocg[base + 1] as number,
        ycocg[base + 2] as number,
        invExp,
        tmp,
      );
      outRgb[base] = tmp[0];
      outRgb[base + 1] = tmp[1];
      outRgb[base + 2] = tmp[2];
    }
    return;
  }
  const inF64 = ARENA_F64;
  const outF64 = inF64 + TRIPLE_CHUNK * 3;
  const inPtr = ARENA_BYTES;
  const outPtr = outF64 * 8;
  for (let offset = 0; offset < count; offset += TRIPLE_CHUNK) {
    const chunk = Math.min(TRIPLE_CHUNK, count - offset);
    const start = offset * 3;
    const len = chunk * 3;
    rt.f64.set(ycocg.subarray(start, start + len), inF64);
    rt.exports.fromWorkBatch(chunk, invExp, inPtr, outPtr);
    outRgb.set(rt.f64.subarray(outF64, outF64 + len), start);
  }
}

/** Scalar WASM `cubicWeights`; returns `null` if WASM is inactive. */
export function cubicWeightsWasm<T extends { [i: number]: number }>(
  f: number,
  c: number,
  out: T,
): T | null {
  const rt = getResolveWasmRuntime();
  if (!rt) return null;
  rt.exports.cubicWeights(f, c);
  out[0] = rt.f64[SCALAR_OUT_F64] as number;
  out[1] = rt.f64[SCALAR_OUT_F64 + 1] as number;
  out[2] = rt.f64[SCALAR_OUT_F64 + 2] as number;
  out[3] = rt.f64[SCALAR_OUT_F64 + 3] as number;
  return out;
}

/** Chunked WASM batch `cubicWeights` (`fs`: `count` fractions, `outWeights`: `count * 4` weights). */
export function cubicWeightsBatchWasm(
  fs: Float64Array,
  count: number,
  c: number,
  outWeights: Float64Array,
  tsFallback: (f: number, c: number, out: [number, number, number, number]) => unknown,
): void {
  const rt = getResolveWasmRuntime();
  if (!rt) {
    const tmp: [number, number, number, number] = [0, 0, 0, 0];
    for (let i = 0; i < count; i++) {
      tsFallback(fs[i] as number, c, tmp);
      const base = i * 4;
      outWeights[base] = tmp[0];
      outWeights[base + 1] = tmp[1];
      outWeights[base + 2] = tmp[2];
      outWeights[base + 3] = tmp[3];
    }
    return;
  }
  const inF64 = ARENA_F64;
  const outF64 = inF64 + CUBIC_CHUNK;
  const inPtr = ARENA_BYTES;
  const outPtr = outF64 * 8;
  for (let offset = 0; offset < count; offset += CUBIC_CHUNK) {
    const chunk = Math.min(CUBIC_CHUNK, count - offset);
    rt.f64.set(fs.subarray(offset, offset + chunk), inF64);
    rt.exports.cubicWeightsBatch(chunk, c, inPtr, outPtr);
    outWeights.set(rt.f64.subarray(outF64, outF64 + chunk * 4), offset * 4);
  }
}

/** Scalar WASM `sampleWeight`; returns `null` if WASM is inactive. */
export function sampleWeightWasm(distanceOutputPx: number, falloff: number): number | null {
  const rt = getResolveWasmRuntime();
  if (!rt) return null;
  return rt.exports.sampleWeight(distanceOutputPx, falloff);
}

/** Chunked WASM batch `sampleWeight`. */
export function sampleWeightBatchWasm(
  distances: Float64Array,
  count: number,
  falloff: number,
  outWeights: Float64Array,
  tsFallback: (distanceOutputPx: number, falloff: number) => number,
): void {
  const rt = getResolveWasmRuntime();
  if (!rt) {
    for (let i = 0; i < count; i++) {
      outWeights[i] = tsFallback(distances[i] as number, falloff);
    }
    return;
  }
  const inF64 = ARENA_F64;
  const outF64 = inF64 + WEIGHT_CHUNK;
  const inPtr = ARENA_BYTES;
  const outPtr = outF64 * 8;
  for (let offset = 0; offset < count; offset += WEIGHT_CHUNK) {
    const chunk = Math.min(WEIGHT_CHUNK, count - offset);
    rt.f64.set(distances.subarray(offset, offset + chunk), inF64);
    rt.exports.sampleWeightBatch(chunk, falloff, inPtr, outPtr);
    outWeights.set(rt.f64.subarray(outF64, outF64 + chunk), offset);
  }
}

/** Scalar WASM `accumulate`; returns `null` if WASM is inactive. */
export function accumulateWasm<T extends { [i: number]: number }>(
  w: number,
  s: number,
  wMax: number,
  out: T,
): number | null {
  const rt = getResolveWasmRuntime();
  if (!rt) return null;
  const alpha = rt.exports.accumulate(w, s, wMax);
  out[0] = rt.f64[SCALAR_OUT_F64] as number;
  return alpha;
}

/** Scalar WASM `halton`; returns `null` if WASM is inactive or `index >= 2^53`. */
export function haltonWasm(index: number, base: number): number | null {
  const rt = getResolveWasmRuntime();
  if (!rt || Math.abs(index) > Number.MAX_SAFE_INTEGER) return null;
  return rt.exports.halton(index, base);
}

/** Scalar WASM `applyJitter`; returns `null` if WASM is inactive. */
export function applyJitterWasm<T extends { [i: number]: number }>(
  viewProj: ArrayLike<number>,
  jitterNdcX: number,
  jitterNdcY: number,
  out: T,
): T | null {
  const rt = getResolveWasmRuntime();
  if (!rt) return null;
  writeMat4(rt.f64, MAT_A_F64, viewProj);
  rt.exports.applyJitter(jitterNdcX, jitterNdcY, 0, 0);
  for (let i = 0; i < 16; i++) {
    out[i] = rt.f64[MAT_A_F64 + i] as number;
  }
  return out;
}

const dynresOutScratch = { nextIndex: 0, lastStatMs: 0 };

/**
 * Evaluates one `DynamicResolution` decision window (sort up to 32 samples + percentile
 * hysteresis) in WASM, returning the shared scratch `{ nextIndex, lastStatMs }` or `null`.
 */
export function evalDynResStepWasm(
  samples: Float64Array,
  count: number,
  index: number,
  top: number,
  minScale: number,
  maxScale: number,
  step: number,
  budgetMs: number,
  downAt: number,
  upAt: number,
  missedMs: number,
  gpuSeen: boolean,
): { nextIndex: number; lastStatMs: number } | null {
  const rt = getResolveWasmRuntime();
  if (!rt || count <= 0 || count > 32) return null;
  rt.f64.set(samples.subarray(0, count), DYNRES_SAMPLES_F64);
  dynresOutScratch.nextIndex = rt.exports.dynresEvalStep(
    count,
    index,
    top,
    minScale,
    maxScale,
    step,
    budgetMs,
    downAt,
    upAt,
    missedMs,
    gpuSeen ? 1 : 0,
  );
  dynresOutScratch.lastStatMs = rt.f64[SCALAR_OUT_F64] as number;
  return dynresOutScratch;
}
