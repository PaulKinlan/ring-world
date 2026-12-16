// Zero-import Fixed-Width v128 (f32x4) SIMD WASM wrapper for `packages/sim/src/digging/`.
// Accelerates ray-vs-AABB slab culling and 16^3 edited-chunk trilinear SDF batch evaluation.
// Falls back cleanly to bit-exact pure-TS implementations on runtimes without synchronous
// `WebAssembly.Module` compilation or Fixed-Width SIMD (`workerd`, `--no-experimental-wasm-simd`).
import { VOLUME_BAND_M, VOLUME_CHUNK_CELL_COUNT, VOLUME_SDF_MAX } from '@arcward/worldgen';
import { DIG_SDF_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum boxes or query points processed per single kernel invocation. */
export const DIG_SDF_MAX_BATCH = 1024;

const OFF_CHUNK_SDF = 0;
const OFF_BOX_MIN_S = 4096;
const OFF_BOX_MAX_S = 8192;
const OFF_BOX_MIN_U = 12288;
const OFF_BOX_MAX_U = 16384;
const OFF_BOX_MIN_H = 20480;
const OFF_BOX_MAX_H = 24576;
const OFF_OUT_HIT_IDX = 28672;
const OFF_OUT_T_ENTER = 32768;
const OFF_OUT_T_EXIT = 36864;
const OFF_PTS_S = 40960;
const OFF_PTS_U = 45056;
const OFF_PTS_H = 49152;
const OFF_OUT_SDF = 53248;

const SLAB_EPS = Math.fround(1e-12);
const DEQUANT_F32 = Math.fround(VOLUME_BAND_M / VOLUME_SDF_MAX);

const B64_LUT = new Int8Array(128).fill(-1);
{
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) {
    B64_LUT[alpha.charCodeAt(i)] = i;
  }
}

/** Pure-TS `atob`/`Buffer`-free Base64 decoder safe in browsers, Workers, Node, and workerd. */
function decodeBase64(b64: string): Uint8Array {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61 /* '=' */) end--;
  const out = new Uint8Array((end * 3) >> 2);
  let p = 0;
  for (let i = 0; i < end; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? 0;
    const b = i + 1 < end ? (B64_LUT[b64.charCodeAt(i + 1) & 127] ?? 0) : 0;
    const c = i + 2 < end ? (B64_LUT[b64.charCodeAt(i + 2) & 127] ?? 0) : 0;
    const d = i + 3 < end ? (B64_LUT[b64.charCodeAt(i + 3) & 127] ?? 0) : 0;
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < end) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < end) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

interface DigSdfWasmKernel {
  readonly memory: WebAssembly.Memory;
  readonly chunkSdf: Int8Array;
  readonly boxMinS: Float32Array;
  readonly boxMaxS: Float32Array;
  readonly boxMinU: Float32Array;
  readonly boxMaxU: Float32Array;
  readonly boxMinH: Float32Array;
  readonly boxMaxH: Float32Array;
  readonly outHitIdx: Int32Array;
  readonly outTEnter: Float32Array;
  readonly outTExit: Float32Array;
  readonly ptsS: Float32Array;
  readonly ptsU: Float32Array;
  readonly ptsH: Float32Array;
  readonly outSdf: Float32Array;
  rayAabbBatchSimd(
    count: number,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    tMin: number,
    tMax: number,
  ): number;
  rayAabbBatchScalar(
    count: number,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    tMin: number,
    tMax: number,
  ): number;
  sampleChunkSdfBatchSimd(count: number): void;
  sampleChunkSdfBatchScalar(count: number): void;
}

export const DIG_SDF_WASM_IDLE_MS = 1000;

let cachedModule: WebAssembly.Module | null | undefined;
let cachedKernel: DigSdfWasmKernel | null = null;
let wasmDisabledForTest = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let idleTouched = false;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  idleTouched = false;
}

function armIdleTimer(): void {
  if (typeof setTimeout !== 'function') return;
  idleTouched = false;
  const next = setTimeout(() => {
    idleTimer = null;
    if (idleTouched) {
      armIdleTimer();
      return;
    }
    disposeDigSdfWasmInstance();
  }, DIG_SDF_WASM_IDLE_MS);
  if (typeof next === 'object' && next !== null && 'unref' in next) {
    (next as { unref?: () => void }).unref?.();
  }
  idleTimer = next;
}

function touchIdleTimer(): void {
  if (idleTimer !== null) {
    idleTouched = true;
    return;
  }
  armIdleTimer();
}

function initDigSdfKernel(): DigSdfWasmKernel | null {
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      cachedModule = null;
      return null;
    }
    if (cachedModule === undefined) {
      const bytes = decodeBase64(DIG_SDF_KERNEL_WASM_B64);
      cachedModule = new WebAssembly.Module(bytes as unknown as BufferSource);
    }
    if (cachedModule === null) return null;
    const inst = new WebAssembly.Instance(cachedModule, {});
    const exp = inst.exports as {
      mem: WebAssembly.Memory;
      rayAabbBatchSimd: (
        count: number,
        ox: number,
        oy: number,
        oz: number,
        dx: number,
        dy: number,
        dz: number,
        tMin: number,
        tMax: number,
      ) => number;
      rayAabbBatchScalar: (
        count: number,
        ox: number,
        oy: number,
        oz: number,
        dx: number,
        dy: number,
        dz: number,
        tMin: number,
        tMax: number,
      ) => number;
      sampleChunkSdfBatchSimd: (count: number) => void;
      sampleChunkSdfBatchScalar: (count: number) => void;
    };
    const buf = exp.mem.buffer;
    return {
      memory: exp.mem,
      chunkSdf: new Int8Array(buf, OFF_CHUNK_SDF, VOLUME_CHUNK_CELL_COUNT),
      boxMinS: new Float32Array(buf, OFF_BOX_MIN_S, DIG_SDF_MAX_BATCH),
      boxMaxS: new Float32Array(buf, OFF_BOX_MAX_S, DIG_SDF_MAX_BATCH),
      boxMinU: new Float32Array(buf, OFF_BOX_MIN_U, DIG_SDF_MAX_BATCH),
      boxMaxU: new Float32Array(buf, OFF_BOX_MAX_U, DIG_SDF_MAX_BATCH),
      boxMinH: new Float32Array(buf, OFF_BOX_MIN_H, DIG_SDF_MAX_BATCH),
      boxMaxH: new Float32Array(buf, OFF_BOX_MAX_H, DIG_SDF_MAX_BATCH),
      outHitIdx: new Int32Array(buf, OFF_OUT_HIT_IDX, DIG_SDF_MAX_BATCH),
      outTEnter: new Float32Array(buf, OFF_OUT_T_ENTER, DIG_SDF_MAX_BATCH),
      outTExit: new Float32Array(buf, OFF_OUT_T_EXIT, DIG_SDF_MAX_BATCH),
      ptsS: new Float32Array(buf, OFF_PTS_S, DIG_SDF_MAX_BATCH),
      ptsU: new Float32Array(buf, OFF_PTS_U, DIG_SDF_MAX_BATCH),
      ptsH: new Float32Array(buf, OFF_PTS_H, DIG_SDF_MAX_BATCH),
      outSdf: new Float32Array(buf, OFF_OUT_SDF, DIG_SDF_MAX_BATCH),
      rayAabbBatchSimd: exp.rayAabbBatchSimd,
      rayAabbBatchScalar: exp.rayAabbBatchScalar,
      sampleChunkSdfBatchSimd: exp.sampleChunkSdfBatchSimd,
      sampleChunkSdfBatchScalar: exp.sampleChunkSdfBatchScalar,
    };
  } catch {
    if (cachedModule === undefined) cachedModule = null;
    return null;
  }
}

/** Releases the live digging SDF WASM instance while retaining the compiled Module. */
export function disposeDigSdfWasmInstance(): void {
  clearIdleTimer();
  cachedKernel = null;
}

/** Returns current live WASM linear memory bytes held by digging (`0` idle or TS fallback). */
export function getDigSdfWasmMemoryBytes(): number {
  return cachedKernel ? cachedKernel.memory.buffer.byteLength : 0;
}

/** Clears both live instance and cached compiled Module (for cold-boot tests). */
export function resetDigSdfWasmCacheForTest(): void {
  disposeDigSdfWasmInstance();
  cachedModule = undefined;
}

/** Test hook to force pure-TS fallback without mutating module globals. */
export function setDigSdfWasmDisabledForTest(disabled: boolean): void {
  wasmDisabledForTest = disabled;
}

/** Returns the synchronous Fixed-Width `v128` digging SDF/AABB kernel, or `null` when unavailable. */
export function getDigSdfWasmKernel(): DigSdfWasmKernel | null {
  if (wasmDisabledForTest) return null;
  if (cachedKernel) {
    touchIdleTimer();
    return cachedKernel;
  }
  if (cachedModule === null) return null;
  cachedKernel = initDigSdfKernel();
  if (cachedKernel) armIdleTimer();
  return cachedKernel;
}

/** True when the digging `v128` SIMD WASM runtime is active. */
export function hasDigSdfWasmRuntime(): boolean {
  return getDigSdfWasmKernel() !== null;
}

function f32Min(a: number, b: number): number {
  return Math.min(a, b);
}

function f32Max(a: number, b: number): number {
  return Math.max(a, b);
}

/**
 * Pure-TS reference for 3D ray-vs-AABB slab culling (0-ULP bit-exact with `rayAabbBatchSimd`).
 */
export function rayAabbBatchTs(
  count: number,
  oxIn: number,
  oyIn: number,
  ozIn: number,
  dxIn: number,
  dyIn: number,
  dzIn: number,
  tMinIn: number,
  tMaxIn: number,
  boxMinS: Float32Array,
  boxMaxS: Float32Array,
  boxMinU: Float32Array,
  boxMaxU: Float32Array,
  boxMinH: Float32Array,
  boxMaxH: Float32Array,
  outHitIdx: Int32Array,
  outTEnter: Float32Array,
  outTExit: Float32Array,
): number {
  const n = Math.min(count | 0, DIG_SDF_MAX_BATCH);
  const tMin = Math.fround(tMinIn);
  const tMax = Math.fround(tMaxIn);
  if (n <= 0 || !(tMin <= tMax)) return 0;

  const ox = Math.fround(oxIn);
  const oy = Math.fround(oyIn);
  const oz = Math.fround(ozIn);
  const dx = Math.fround(dxIn);
  const dy = Math.fround(dyIn);
  const dz = Math.fround(dzIn);
  const hasX = Math.abs(dx) > SLAB_EPS;
  const hasY = Math.abs(dy) > SLAB_EPS;
  const hasZ = Math.abs(dz) > SLAB_EPS;
  const invX = hasX ? Math.fround(1 / dx) : 0;
  const invY = hasY ? Math.fround(1 / dy) : 0;
  const invZ = hasZ ? Math.fround(1 / dz) : 0;

  let hits = 0;
  for (let i = 0; i < n; i++) {
    let lo = tMin;
    let hi = tMax;

    const x0 = boxMinS[i] as number;
    const x1 = boxMaxS[i] as number;
    if (hasX) {
      const t0 = Math.fround(Math.fround(x0 - ox) * invX);
      const t1 = Math.fround(Math.fround(x1 - ox) * invX);
      lo = f32Max(lo, f32Min(t0, t1));
      hi = f32Min(hi, f32Max(t0, t1));
    } else if (!(ox >= x0 && ox <= x1)) {
      continue;
    }

    const y0 = boxMinU[i] as number;
    const y1 = boxMaxU[i] as number;
    if (hasY) {
      const t0 = Math.fround(Math.fround(y0 - oy) * invY);
      const t1 = Math.fround(Math.fround(y1 - oy) * invY);
      lo = f32Max(lo, f32Min(t0, t1));
      hi = f32Min(hi, f32Max(t0, t1));
    } else if (!(oy >= y0 && oy <= y1)) {
      continue;
    }

    const z0 = boxMinH[i] as number;
    const z1 = boxMaxH[i] as number;
    if (hasZ) {
      const t0 = Math.fround(Math.fround(z0 - oz) * invZ);
      const t1 = Math.fround(Math.fround(z1 - oz) * invZ);
      lo = f32Max(lo, f32Min(t0, t1));
      hi = f32Min(hi, f32Max(t0, t1));
    } else if (!(oz >= z0 && oz <= z1)) {
      continue;
    }

    if (lo <= hi) {
      outHitIdx[hits] = i;
      outTEnter[hits] = lo;
      outTExit[hits] = hi;
      hits++;
    }
  }
  return hits;
}

function clamp15F32(x: number): number {
  if (Number.isNaN(x)) return 0;
  return Math.min(15, Math.max(0, x));
}

function loadClampSdfF32(sdf: Int8Array, idx: number): number {
  return Math.max(sdf[idx] as number, -127);
}

/**
 * Pure-TS reference for `16^3` Int8 chunk trilinear SDF evaluation (0-ULP bit-exact with
 * `sampleChunkSdfBatchSimd`).
 */
export function sampleChunkSdfBatchTs(
  chunkSdf: Int8Array,
  count: number,
  ptsS: Float32Array,
  ptsU: Float32Array,
  ptsH: Float32Array,
  outSdf: Float32Array,
): void {
  const n = Math.min(count | 0, DIG_SDF_MAX_BATCH);
  if (n <= 0) return;
  for (let i = 0; i < n; i++) {
    const cs = clamp15F32(ptsS[i] as number);
    const cu = clamp15F32(ptsU[i] as number);
    const ch = clamp15F32(ptsH[i] as number);
    let ls0 = Math.floor(cs);
    let lu0 = Math.floor(cu);
    let lh0 = Math.floor(ch);
    if (ls0 > 14) ls0 = 14;
    if (lu0 > 14) lu0 = 14;
    if (lh0 > 14) lh0 = 14;
    const fs = Math.fround(cs - ls0);
    const fu = Math.fround(cu - lu0);
    const fh = Math.fround(ch - lh0);
    const b = (lh0 << 8) | (lu0 << 4) | ls0;

    const c000 = loadClampSdfF32(chunkSdf, b);
    const c100 = loadClampSdfF32(chunkSdf, b + 1);
    const c010 = loadClampSdfF32(chunkSdf, b + 16);
    const c110 = loadClampSdfF32(chunkSdf, b + 17);
    const c001 = loadClampSdfF32(chunkSdf, b + 256);
    const c101 = loadClampSdfF32(chunkSdf, b + 257);
    const c011 = loadClampSdfF32(chunkSdf, b + 272);
    const c111 = loadClampSdfF32(chunkSdf, b + 273);

    const d00 = Math.fround(c000 + Math.fround(Math.fround(c100 - c000) * fs));
    const d10 = Math.fround(c010 + Math.fround(Math.fround(c110 - c010) * fs));
    const d01 = Math.fround(c001 + Math.fround(Math.fround(c101 - c001) * fs));
    const d11 = Math.fround(c011 + Math.fround(Math.fround(c111 - c011) * fs));
    const d0 = Math.fround(d00 + Math.fround(Math.fround(d10 - d00) * fu));
    const d1 = Math.fround(d01 + Math.fround(Math.fround(d11 - d01) * fu));
    outSdf[i] = Math.fround(Math.fround(d0 + Math.fround(Math.fround(d1 - d0) * fh)) * DEQUANT_F32);
  }
}

/**
 * Evaluates a ray against `count` SoA AABBs, dispatching to the Fixed-Width `v128` `f32x4` SIMD
 * kernel when `count >= 4` and falling back cleanly to `rayAabbBatchTs` otherwise.
 */
export function rayAabbBatch(
  count: number,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  tMin: number,
  tMax: number,
  boxMinS: Float32Array,
  boxMaxS: Float32Array,
  boxMinU: Float32Array,
  boxMaxU: Float32Array,
  boxMinH: Float32Array,
  boxMaxH: Float32Array,
  outHitIdx: Int32Array,
  outTEnter: Float32Array,
  outTExit: Float32Array,
): number {
  const n = Math.min(count | 0, DIG_SDF_MAX_BATCH);
  if (n <= 0) return 0;
  const kernel = n >= 4 ? getDigSdfWasmKernel() : null;
  if (kernel) {
    kernel.boxMinS.set(n === boxMinS.length ? boxMinS : boxMinS.subarray(0, n));
    kernel.boxMaxS.set(n === boxMaxS.length ? boxMaxS : boxMaxS.subarray(0, n));
    kernel.boxMinU.set(n === boxMinU.length ? boxMinU : boxMinU.subarray(0, n));
    kernel.boxMaxU.set(n === boxMaxU.length ? boxMaxU : boxMaxU.subarray(0, n));
    kernel.boxMinH.set(n === boxMinH.length ? boxMinH : boxMinH.subarray(0, n));
    kernel.boxMaxH.set(n === boxMaxH.length ? boxMaxH : boxMaxH.subarray(0, n));
    const hits = kernel.rayAabbBatchSimd(n, ox, oy, oz, dx, dy, dz, tMin, tMax);
    for (let h = 0; h < hits; h++) {
      outHitIdx[h] = kernel.outHitIdx[h] as number;
      outTEnter[h] = kernel.outTEnter[h] as number;
      outTExit[h] = kernel.outTExit[h] as number;
    }
    return hits;
  }
  return rayAabbBatchTs(
    n,
    ox,
    oy,
    oz,
    dx,
    dy,
    dz,
    tMin,
    tMax,
    boxMinS,
    boxMaxS,
    boxMinU,
    boxMaxU,
    boxMinH,
    boxMaxH,
    outHitIdx,
    outTEnter,
    outTExit,
  );
}

/**
 * Evaluates `count` chunk-local query points `(ptsS, ptsU, ptsH)` in `[0, 15]` against a `16^3`
 * edited Int8 SDF chunk, dispatching to Fixed-Width `v128` `f32x4` SIMD when `count >= 4` and
 * falling back cleanly to `sampleChunkSdfBatchTs` otherwise.
 */
export function sampleChunkSdfBatch(
  chunkSdf: Int8Array,
  count: number,
  ptsS: Float32Array,
  ptsU: Float32Array,
  ptsH: Float32Array,
  outSdf: Float32Array,
): void {
  const n = Math.min(count | 0, DIG_SDF_MAX_BATCH);
  if (n <= 0 || chunkSdf.length < VOLUME_CHUNK_CELL_COUNT) return;
  const kernel = n >= 4 ? getDigSdfWasmKernel() : null;
  if (kernel) {
    kernel.chunkSdf.set(
      chunkSdf.length === VOLUME_CHUNK_CELL_COUNT
        ? chunkSdf
        : chunkSdf.subarray(0, VOLUME_CHUNK_CELL_COUNT),
    );
    kernel.ptsS.set(n === ptsS.length ? ptsS : ptsS.subarray(0, n));
    kernel.ptsU.set(n === ptsU.length ? ptsU : ptsU.subarray(0, n));
    kernel.ptsH.set(n === ptsH.length ? ptsH : ptsH.subarray(0, n));
    kernel.sampleChunkSdfBatchSimd(n);
    outSdf.set(kernel.outSdf.subarray(0, n));
    return;
  }
  sampleChunkSdfBatchTs(chunkSdf, n, ptsS, ptsU, ptsH, outSdf);
}
