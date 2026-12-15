// Shared Fixed-Width v128 SIMD 4-Channel Hadamard FDN Runtime & TS Parity Fallback.
import { flushDenormal, softLimitKnee } from '../dsp-shared.ts';
import { createCachedWasmKernel, type WasmMemoryViews } from '../runtime.ts';
import { FDN_SIMD_KERNEL_WASM_B64 } from './bytes.ts';

export const FDN_SIMD_MAX_FRAMES = 1024;
const FDN_SIMD_POOL_START_BYTES = 32_768;
export const FDN_SIMD_MAX_POOL_FLOATS = (131_072 - FDN_SIMD_POOL_START_BYTES) >> 2; // 24,576

// i32 indices:
const FDN_I32_LEN = 0; // [0..3]
const FDN_I32_IDX = 4; // [4..7]
const FDN_I32_OFF = 8; // [8..11] byte offsets >= 32768
export const FDN_I32_MODE = 12; // 0 = CaveReverb (tanh), 1 = CylinderTail wet-only (softLimit), 2 = CylinderTail dry+wet (softLimit)
export const FDN_I32_MONO = 13;
export const FDN_I32_HAS_RIGHT = 14;
export const FDN_I32_TAIL_ACTIVE = 15;

// f32 indices:
const FDN_F32_LP4 = 64 >> 2; // [16..19]
export const FDN_F32_FB4 = 80 >> 2; // [20..23]
export const FDN_F32_IN_LW4 = 96 >> 2; // [24..27]
export const FDN_F32_IN_RW4 = 112 >> 2; // [28..31]
export const FDN_F32_DAMP = 128 >> 2; // 32
export const FDN_F32_METALLIC = 132 >> 2; // 33
export const FDN_F32_WET = 136 >> 2; // 34
export const FDN_F32_WET_TGT = 140 >> 2; // 35
export const FDN_F32_WET_ALPHA = 144 >> 2; // 36
export const FDN_F32_DRY_SCALE = 148 >> 2; // 37
export const FDN_F32_KNEE = 152 >> 2; // 38
export const FDN_F32_CEIL = 156 >> 2; // 39
export const FDN_F32_STEP_OUTL = 160 >> 2; // 40
export const FDN_F32_STEP_OUTR = 164 >> 2; // 41
export const FDN_F32_PEAK = 168 >> 2; // 42

const FDN_IN_L_BYTES = 4096;
const FDN_IN_R_BYTES = 8192;
const FDN_OUT_L_BYTES = 12288;
const FDN_OUT_R_BYTES = 16384;

export const fdnSimdLoader = createCachedWasmKernel(FDN_SIMD_KERNEL_WASM_B64);

function flushF32(v: number): number {
  const a = Math.abs(v);
  return a > 1e-20 && a < 1e20 ? v : 0;
}

export function runFdnSimdTs(
  i32: Int32Array,
  f32: Float32Array,
  inL: Float32Array,
  inR: Float32Array,
  outL: Float32Array,
  outR: Float32Array,
  frames: number,
): number {
  const n = Math.max(0, Math.min(FDN_SIMD_MAX_FRAMES, frames | 0));
  if (n <= 0) return i32[FDN_I32_TAIL_ACTIVE] ?? 0;

  const len0 = i32[FDN_I32_LEN] ?? 1;
  const len1 = i32[FDN_I32_LEN + 1] ?? 1;
  const len2 = i32[FDN_I32_LEN + 2] ?? 1;
  const len3 = i32[FDN_I32_LEN + 3] ?? 1;
  let idx0 = i32[FDN_I32_IDX] ?? 0;
  let idx1 = i32[FDN_I32_IDX + 1] ?? 0;
  let idx2 = i32[FDN_I32_IDX + 2] ?? 0;
  let idx3 = i32[FDN_I32_IDX + 3] ?? 0;
  const off0 = (i32[FDN_I32_OFF] ?? FDN_SIMD_POOL_START_BYTES) >> 2;
  const off1 = (i32[FDN_I32_OFF + 1] ?? FDN_SIMD_POOL_START_BYTES) >> 2;
  const off2 = (i32[FDN_I32_OFF + 2] ?? FDN_SIMD_POOL_START_BYTES) >> 2;
  const off3 = (i32[FDN_I32_OFF + 3] ?? FDN_SIMD_POOL_START_BYTES) >> 2;
  const mode = i32[FDN_I32_MODE] ?? 0;
  const mono = (i32[FDN_I32_MONO] ?? 0) !== 0;
  const hasR = (i32[FDN_I32_HAS_RIGHT] ?? 1) !== 0;

  let lp0 = f32[FDN_F32_LP4] ?? 0;
  let lp1 = f32[FDN_F32_LP4 + 1] ?? 0;
  let lp2 = f32[FDN_F32_LP4 + 2] ?? 0;
  let lp3 = f32[FDN_F32_LP4 + 3] ?? 0;
  const fb0 = f32[FDN_F32_FB4] ?? 0;
  const fb1 = f32[FDN_F32_FB4 + 1] ?? 0;
  const fb2 = f32[FDN_F32_FB4 + 2] ?? 0;
  const fb3 = f32[FDN_F32_FB4 + 3] ?? 0;
  const lw0 = f32[FDN_F32_IN_LW4] ?? 0;
  const lw1 = f32[FDN_F32_IN_LW4 + 1] ?? 0;
  const lw2 = f32[FDN_F32_IN_LW4 + 2] ?? 0;
  const lw3 = f32[FDN_F32_IN_LW4 + 3] ?? 0;
  const rw0 = f32[FDN_F32_IN_RW4] ?? 0;
  const rw1 = f32[FDN_F32_IN_RW4 + 1] ?? 0;
  const rw2 = f32[FDN_F32_IN_RW4 + 2] ?? 0;
  const rw3 = f32[FDN_F32_IN_RW4 + 3] ?? 0;

  const damp = f32[FDN_F32_DAMP] ?? 0;
  const metal = f32[FDN_F32_METALLIC] ?? 0;
  let wet = f32[FDN_F32_WET] ?? 0;
  const wetTgt = f32[FDN_F32_WET_TGT] ?? 0;
  const wetAlpha = f32[FDN_F32_WET_ALPHA] ?? 1;
  const dryScale = f32[FDN_F32_DRY_SCALE] ?? 0.35;
  const knee = f32[FDN_F32_KNEE] ?? 0.72;
  const ceil = f32[FDN_F32_CEIL] ?? 0.94;
  let peak = 0;
  let oL = 0;
  let oR = 0;

  for (let i = 0; i < n; i++) {
    const rawL = inL[i] ?? 0;
    const xL = Number.isFinite(rawL) ? Math.fround(rawL) : 0;
    const rawR = hasR ? (inR[i] ?? 0) : xL;
    const xR = Number.isFinite(rawR) ? Math.fround(rawR) : 0;

    wet = Math.fround(wet + (wetTgt - wet) * wetAlpha);
    if (wetTgt <= 1e-6 && wet <= 1e-6) wet = 0;

    const r0 = f32[off0 + idx0] ?? 0;
    const r1 = f32[off1 + idx1] ?? 0;
    const r2 = f32[off2 + idx2] ?? 0;
    const r3 = f32[off3 + idx3] ?? 0;

    lp0 = flushF32(Math.fround(lp0 + damp * (r0 - lp0)));
    lp1 = flushF32(Math.fround(lp1 + damp * (r1 - lp1)));
    lp2 = flushF32(Math.fround(lp2 + damp * (r2 - lp2)));
    lp3 = flushF32(Math.fround(lp3 + damp * (r3 - lp3)));

    const f0 = Math.fround(lp0 * fb0);
    const f1 = Math.fround(lp1 * fb1);
    const f2 = Math.fround(lp2 * fb2);
    const f3 = Math.fround(lp3 * fb3);

    const h0 = Math.fround(0.5 * (f0 + f1 + f2 + f3));
    const h1 = Math.fround(0.5 * (f0 - f1 + f2 - f3));
    const h2 = Math.fround(0.5 * (f0 + f1 - f2 - f3));
    const h3 = Math.fround(0.5 * (f0 - f1 - f2 + f3));

    f32[off0 + idx0] = flushF32(Math.fround(h0 + xL * lw0 + xR * rw0));
    f32[off1 + idx1] = flushF32(Math.fround(h1 + xL * lw1 + xR * rw1));
    f32[off2 + idx2] = flushF32(Math.fround(h2 + xL * lw2 + xR * rw2));
    f32[off3 + idx3] = flushF32(Math.fround(h3 + xL * lw3 + xR * rw3));

    if (++idx0 >= len0) idx0 = 0;
    if (++idx1 >= len1) idx1 = 0;
    if (++idx2 >= len2) idx2 = 0;
    if (++idx3 >= len3) idx3 = 0;

    if (mode !== 0) {
      oL = Math.fround((lp0 + lp2) * 0.5 * wet);
      oR = Math.fround((lp1 + lp3) * 0.5 * wet);
      if (mode === 2) {
        oL = flushDenormal(softLimitKnee(Math.fround(xL + oL), knee, ceil));
        oR = flushDenormal(softLimitKnee(Math.fround(xR + oR), knee, ceil));
        if (mono) {
          const m = flushDenormal(Math.fround(0.5 * (oL + oR)));
          oL = m;
          oR = m;
        }
      } else {
        if (mono) {
          const m = Math.fround(0.5 * (oL + oR));
          oL = m;
          oR = m;
        }
        oL = flushDenormal(softLimitKnee(oL, knee, ceil));
        oR = flushDenormal(softLimitKnee(oR, knee, ceil));
      }
    } else {
      const dryG = Math.fround(1 - dryScale * wet);
      const shim = metal > 0 ? Math.fround(0.14 * metal * (r0 - r1 + r2 - r3)) : 0;
      if (mono) {
        const mIn = Math.fround(0.5 * (xL + xR));
        const wetM = Math.fround((r0 + r1 + r2 + r3) * 0.35355339 + shim * 0.5);
        oL = flushF32(Math.fround(Math.tanh(mIn * dryG + wetM * wet)));
        oR = oL;
      } else {
        const wetL = Math.fround((r0 + r2) * 0.5 + shim);
        const wetR = Math.fround((r1 + r3) * 0.5 - shim);
        oL = flushF32(Math.fround(Math.tanh(xL * dryG + wetL * wet)));
        oR = flushF32(Math.fround(Math.tanh(xR * dryG + wetR * wet)));
      }
    }

    outL[i] = oL;
    outR[i] = oR;
    peak = Math.max(peak, Math.abs(oL), Math.abs(oR));
  }

  i32[FDN_I32_IDX] = idx0;
  i32[FDN_I32_IDX + 1] = idx1;
  i32[FDN_I32_IDX + 2] = idx2;
  i32[FDN_I32_IDX + 3] = idx3;
  f32[FDN_F32_LP4] = lp0;
  f32[FDN_F32_LP4 + 1] = lp1;
  f32[FDN_F32_LP4 + 2] = lp2;
  f32[FDN_F32_LP4 + 3] = lp3;
  f32[FDN_F32_WET] = wet;
  f32[FDN_F32_STEP_OUTL] = oL;
  f32[FDN_F32_STEP_OUTR] = oR;
  f32[FDN_F32_PEAK] = peak;

  const tail = wet > 1e-6 || lp0 !== 0 || lp1 !== 0 || lp2 !== 0 || lp3 !== 0 ? 1 : 0;
  i32[FDN_I32_TAIL_ACTIVE] = tail;
  return tail;
}

export interface FdnSimdInstance {
  readonly views: WasmMemoryViews | null;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
  readonly inL: Float32Array;
  readonly inR: Float32Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly inL128: Float32Array;
  readonly inR128: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  readonly usingWasm: boolean;
  configureDelays(delays: readonly [number, number, number, number]): void;
  resetDelays(): void;
  processBlock(frames: number, forceTs?: boolean): number;
}

export function createFdnSimdInstance(
  delays: readonly [number, number, number, number],
  forceTs = false,
): FdnSimdInstance {
  const views = forceTs ? null : fdnSimdLoader.instantiate();
  const backing = views ? views.buffer : new ArrayBuffer(131_072);
  const i32 = views ? views.i32 : new Int32Array(backing);
  const f32 = views ? views.f32 : new Float32Array(backing);
  const inL = new Float32Array(backing, FDN_IN_L_BYTES, FDN_SIMD_MAX_FRAMES);
  const inR = new Float32Array(backing, FDN_IN_R_BYTES, FDN_SIMD_MAX_FRAMES);
  const outL = new Float32Array(backing, FDN_OUT_L_BYTES, FDN_SIMD_MAX_FRAMES);
  const outR = new Float32Array(backing, FDN_OUT_R_BYTES, FDN_SIMD_MAX_FRAMES);
  const inL128 = inL.subarray(0, 128);
  const inR128 = inR.subarray(0, 128);
  const outL128 = outL.subarray(0, 128);
  const outR128 = outR.subarray(0, 128);
  const rawFn = views?.instance.exports.processBlock as ((frames: number) => number) | undefined;
  const wasmFn = typeof rawFn === 'function' ? rawFn : null;

  let poolEndFloat = FDN_SIMD_MAX_POOL_FLOATS;

  const configureDelays = (d: readonly [number, number, number, number]): void => {
    let cursorFloats = 0;
    for (let k = 0; k < 4; k++) {
      const len = Math.max(
        1,
        Math.min(FDN_SIMD_MAX_POOL_FLOATS - cursorFloats - (3 - k), (d[k] ?? 1) | 0),
      );
      i32[FDN_I32_LEN + k] = len;
      i32[FDN_I32_IDX + k] = 0;
      i32[FDN_I32_OFF + k] = FDN_SIMD_POOL_START_BYTES + (cursorFloats << 2);
      cursorFloats += len;
    }
    poolEndFloat = cursorFloats;
  };

  const resetDelays = (): void => {
    for (let k = 0; k < 4; k++) {
      i32[FDN_I32_IDX + k] = 0;
      f32[FDN_F32_LP4 + k] = 0;
    }
    f32[FDN_F32_WET] = 0;
    f32[FDN_F32_STEP_OUTL] = 0;
    f32[FDN_F32_STEP_OUTR] = 0;
    f32[FDN_F32_PEAK] = 0;
    i32[FDN_I32_TAIL_ACTIVE] = 0;
    f32.fill(0, FDN_SIMD_POOL_START_BYTES >> 2, (FDN_SIMD_POOL_START_BYTES >> 2) + poolEndFloat);
  };

  configureDelays(delays);
  resetDelays();

  return {
    views,
    i32,
    f32,
    inL,
    inR,
    outL,
    outR,
    inL128,
    inR128,
    outL128,
    outR128,
    usingWasm: wasmFn !== null,
    configureDelays,
    resetDelays,
    processBlock(frames: number, force = false): number {
      if (!force && wasmFn) {
        return wasmFn(frames);
      }
      return runFdnSimdTs(i32, f32, inL, inR, outL, outR, frames);
    },
  };
}
