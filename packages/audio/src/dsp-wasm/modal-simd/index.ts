// Shared Fixed-Width v128 SIMD Modal / Harmonic / Chirp Bank Runtime & TS Parity Fallback.
import { flushDenormal, softLimitKnee } from '../dsp-shared.ts';
import { createCachedWasmKernel, type WasmMemoryViews } from '../runtime.ts';
import { MODAL_SIMD_KERNEL_WASM_B64 } from './bytes.ts';

const MODAL_SIMD_MAX_SLOTS = 64;
const MODAL_SIMD_MAX_QUADS = 16;
export const MODAL_SIMD_MAX_FRAMES = 4096;

// Typed array index offsets (into Int32Array / Uint32Array / Float32Array on page 0):
export const MODAL_I32_QUAD_COUNT = 0; // byte 0
export const MODAL_I32_MONO = 1; // byte 4
export const MODAL_I32_SVF_ENABLE = 2; // byte 8
const MODAL_I32_ACTIVE_OUT = 3; // byte 12
export const MODAL_U32_RNG4 = 4; // bytes 16..31 (4 x u32)

export const MODAL_F32_KNEE = 8; // byte 32
export const MODAL_F32_CEIL = 9; // byte 36
export const MODAL_F32_PEAK = 10; // byte 40
export const MODAL_F32_NOISE_GAIN_L = 12; // byte 48
export const MODAL_F32_NOISE_GAIN_R = 13; // byte 52
const MODAL_F32_SVF_LP_W = 14; // byte 56
export const MODAL_F32_SVF_BP_W = 15; // byte 60
export const MODAL_F32_SVF_A1 = 16; // byte 64
export const MODAL_F32_SVF_A2 = 17; // byte 68
export const MODAL_F32_SVF_A3 = 18; // byte 72
const MODAL_F32_SVF_HP_W = 19; // byte 76
const MODAL_F32_SVF_IC1_L = 20; // byte 80
const MODAL_F32_SVF_IC2_L = 21; // byte 84
const MODAL_F32_SVF_IC1_R = 22; // byte 88
const MODAL_F32_SVF_IC2_R = 23; // byte 92
export const MODAL_F32_MASTER_ENV = 24; // byte 96
export const MODAL_F32_MASTER_TGT = 25; // byte 100
export const MODAL_F32_MASTER_ALPHA = 26; // byte 104
export const MODAL_F32_POST_LP_ALPHA = 28; // byte 112 (0 = off)
export const MODAL_F32_POST_LP_L = 29; // byte 116
export const MODAL_F32_POST_LP_R = 30; // byte 120
export const MODAL_I32_LIM_MODE = 31; // byte 124 (0 = rational, 1 = tanh)

// Quad SoA array base indices (for 64 slots = 16 quads, slot index `s = 0..63`):
export const MODAL_ARR_ACTIVE = 256 >> 2; // i32[64]
export const MODAL_ARR_DELAY = 512 >> 2; // i32[64]
export const MODAL_ARR_ELAPSED = 768 >> 2; // i32[64]
export const MODAL_ARR_ATTACK = 1024 >> 2; // i32[64]
export const MODAL_ARR_PHASE = 1280 >> 2; // f32[64]
export const MODAL_ARR_PHASE_INC = 1536 >> 2; // f32[64]
export const MODAL_ARR_SWEEP_MUL = 1792 >> 2; // f32[64]
export const MODAL_ARR_ENV = 2048 >> 2; // f32[64]
export const MODAL_ARR_DECAY_MUL = 2304 >> 2; // f32[64]
export const MODAL_ARR_TARGET_AMP = 2560 >> 2; // f32[64]
export const MODAL_ARR_PAN_L = 2816 >> 2; // f32[64]
export const MODAL_ARR_PAN_R = 3072 >> 2; // f32[64]
export const MODAL_ARR_SHIMMER_PHASE = 3328 >> 2; // f32[64]
export const MODAL_ARR_SHIMMER_INC = 3584 >> 2; // f32[64]
export const MODAL_ARR_SHIMMER_DEPTH = 3840 >> 2; // f32[64]
export const MODAL_ARR_OVERTONE_RATIO = 4096 >> 2; // f32[64]
export const MODAL_ARR_OVERTONE_AMP = 4352 >> 2; // f32[64]

const MODAL_OUT_L_OFFSET_BYTES = 8192;
const MODAL_OUT_R_OFFSET_BYTES = 24576;

export const modalSimdLoader = createCachedWasmKernel(MODAL_SIMD_KERNEL_WASM_B64);

export interface ModalSimdInstance {
  readonly views: WasmMemoryViews | null;
  readonly i32: Int32Array;
  readonly u32: Uint32Array;
  readonly f32: Float32Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  readonly usingWasm: boolean;
  reset(): void;
  setSlot(
    slot: number,
    opts: {
      active: boolean;
      delaySamples?: number;
      elapsedSamples?: number;
      attackSamples?: number;
      phaseTurns?: number;
      phaseIncTurns?: number;
      sweepMul?: number;
      env?: number;
      decayMul?: number;
      targetAmp?: number;
      panL?: number;
      panR?: number;
      shimmerPhaseTurns?: number;
      shimmerIncTurns?: number;
      shimmerDepth?: number;
      overtoneRatio?: number;
      overtoneAmp?: number;
    },
  ): void;
  renderBlock(frames: number): number;
}

function fastSinTurnsF32(turns: number): number {
  const t = Math.fround(turns - Math.round(turns));
  const at = Math.abs(t);
  const u = at > 0.25 ? Math.fround((t < 0 ? -0.5 : 0.5) - t) : t;
  const x = Math.fround(u * 6.2831855);
  const z = Math.fround(x * x);
  let p = Math.fround(-2.5052108e-8);
  p = Math.fround(2.7557319e-6 + z * p);
  p = Math.fround(-1.984127e-4 + z * p);
  p = Math.fround(8.333333e-3 + z * p);
  p = Math.fround(-1.6666667e-1 + z * p);
  return Math.fround(x * (1.0 + z * p));
}

/** Exact pure-TS fallback matching `modal-simd-kernel.wat` (`<= 1e-5` float32 parity). */
function runModalSimdTs(
  i32: Int32Array,
  u32: Uint32Array,
  f32: Float32Array,
  outL: Float32Array,
  outR: Float32Array,
  frames: number,
): number {
  const n = Math.max(0, Math.min(MODAL_SIMD_MAX_FRAMES, frames | 0));
  if (n <= 0) return 0;
  outL.fill(0, 0, n);
  outR.fill(0, 0, n);

  const quadCount = Math.max(0, Math.min(MODAL_SIMD_MAX_QUADS, i32[MODAL_I32_QUAD_COUNT] ?? 0));
  const slots = quadCount << 2;
  for (let s = 0; s < slots; s++) {
    if ((i32[MODAL_ARR_ACTIVE + s] ?? 0) === 0) continue;
    let del = i32[MODAL_ARR_DELAY + s] ?? 0;
    let elap = i32[MODAL_ARR_ELAPSED + s] ?? 0;
    const att = Math.max(1, i32[MODAL_ARR_ATTACK + s] ?? 1);
    let ph = f32[MODAL_ARR_PHASE + s] ?? 0;
    let inc = f32[MODAL_ARR_PHASE_INC + s] ?? 0;
    const swp = f32[MODAL_ARR_SWEEP_MUL + s] ?? 1;
    let env = f32[MODAL_ARR_ENV + s] ?? 0;
    const dec = f32[MODAL_ARR_DECAY_MUL + s] ?? 1;
    const tgt = f32[MODAL_ARR_TARGET_AMP + s] ?? -1;
    const pL = f32[MODAL_ARR_PAN_L + s] ?? 0;
    const pR = f32[MODAL_ARR_PAN_R + s] ?? 0;
    let shPh = f32[MODAL_ARR_SHIMMER_PHASE + s] ?? 0;
    const shInc = f32[MODAL_ARR_SHIMMER_INC + s] ?? 0;
    const shDep = f32[MODAL_ARR_SHIMMER_DEPTH + s] ?? 0;
    const ovR = f32[MODAL_ARR_OVERTONE_RATIO + s] ?? 0;
    const ovA = f32[MODAL_ARR_OVERTONE_AMP + s] ?? 0;

    for (let i = 0; i < n; i++) {
      if (del > 0) {
        del--;
        continue;
      }
      const attRamp = Math.min(1, elap / att);
      let sig = fastSinTurnsF32(ph);
      if (ovA !== 0) {
        sig = Math.fround(sig + ovA * fastSinTurnsF32(ph * ovR));
      }
      if (shDep !== 0) {
        sig = Math.fround(sig * (1 + shDep * fastSinTurnsF32(shPh)));
        shPh = Math.fround(shPh + shInc);
      }
      const amp = Math.fround(sig * env * attRamp);
      outL[i] = (outL[i] ?? 0) + amp * pL;
      outR[i] = (outR[i] ?? 0) + amp * pR;
      ph = Math.fround(ph + inc);
      ph = Math.fround(ph - Math.round(ph));
      inc = Math.fround(inc * swp);
      env = tgt >= 0 ? Math.fround(env + (tgt - env) * dec) : Math.fround(env * dec);
      elap++;
      if (tgt < 0 && elap >= att && env <= 1e-6) {
        i32[MODAL_ARR_ACTIVE + s] = 0;
        break;
      }
    }
    i32[MODAL_ARR_DELAY + s] = del;
    i32[MODAL_ARR_ELAPSED + s] = elap;
    f32[MODAL_ARR_PHASE + s] = Math.fround(ph - Math.round(ph));
    f32[MODAL_ARR_PHASE_INC + s] = inc;
    f32[MODAL_ARR_ENV + s] = env;
    f32[MODAL_ARR_SHIMMER_PHASE + s] = Math.fround(shPh - Math.round(shPh));
  }

  if ((i32[MODAL_I32_SVF_ENABLE] ?? 0) !== 0) {
    let r0 = (u32[MODAL_U32_RNG4] ?? 1) | 0;
    let r1 = (u32[MODAL_U32_RNG4 + 1] ?? 2) | 0;
    const nGL = f32[MODAL_F32_NOISE_GAIN_L] ?? 0;
    const nGR = f32[MODAL_F32_NOISE_GAIN_R] ?? 0;
    const lpW = f32[MODAL_F32_SVF_LP_W] ?? 0;
    const bpW = f32[MODAL_F32_SVF_BP_W] ?? 0;
    const hpW = f32[MODAL_F32_SVF_HP_W] ?? 0;
    const a1 = f32[MODAL_F32_SVF_A1] ?? 0;
    const a2 = f32[MODAL_F32_SVF_A2] ?? 0;
    const a3 = f32[MODAL_F32_SVF_A3] ?? 0;
    let ic1L = f32[MODAL_F32_SVF_IC1_L] ?? 0;
    let ic2L = f32[MODAL_F32_SVF_IC2_L] ?? 0;
    let ic1R = f32[MODAL_F32_SVF_IC1_R] ?? 0;
    let ic2R = f32[MODAL_F32_SVF_IC2_R] ?? 0;
    for (let i = 0; i < n; i++) {
      r0 ^= r0 << 13;
      r0 ^= r0 >>> 17;
      r0 ^= r0 << 5;
      r1 ^= r1 << 13;
      r1 ^= r1 >>> 17;
      r1 ^= r1 << 5;
      const inL = Math.fround(r0 * 4.656613e-10);
      const inR = Math.fround(r1 * 4.656613e-10);

      let v3 = Math.fround(inL - ic2L);
      let v1 = Math.fround(a1 * ic1L + a2 * v3);
      let v2 = Math.fround(ic2L + a2 * ic1L + a3 * v3);
      ic1L = Math.fround(2 * v1 - ic1L);
      ic2L = Math.fround(2 * v2 - ic2L);
      outL[i] = (outL[i] ?? 0) + nGL * (lpW * v2 + bpW * v1 + hpW * (inL - v1 - v2));

      v3 = Math.fround(inR - ic2R);
      v1 = Math.fround(a1 * ic1R + a2 * v3);
      v2 = Math.fround(ic2R + a2 * ic1R + a3 * v3);
      ic1R = Math.fround(2 * v1 - ic1R);
      ic2R = Math.fround(2 * v2 - ic2R);
      outR[i] = (outR[i] ?? 0) + nGR * (lpW * v2 + bpW * v1 + hpW * (inR - v1 - v2));
    }
    u32[MODAL_U32_RNG4] = r0 >>> 0;
    u32[MODAL_U32_RNG4 + 1] = r1 >>> 0;
    f32[MODAL_F32_SVF_IC1_L] = ic1L;
    f32[MODAL_F32_SVF_IC2_L] = ic2L;
    f32[MODAL_F32_SVF_IC1_R] = ic1R;
    f32[MODAL_F32_SVF_IC2_R] = ic2R;
  }

  const postLpAlpha = f32[MODAL_F32_POST_LP_ALPHA] ?? 0;
  if (postLpAlpha > 0) {
    let lpL = f32[MODAL_F32_POST_LP_L] ?? 0;
    let lpR = f32[MODAL_F32_POST_LP_R] ?? 0;
    for (let i = 0; i < n; i++) {
      lpL = flushDenormal(Math.fround(lpL + ((outL[i] ?? 0) - lpL) * postLpAlpha));
      lpR = flushDenormal(Math.fround(lpR + ((outR[i] ?? 0) - lpR) * postLpAlpha));
      outL[i] = lpL;
      outR[i] = lpR;
    }
    f32[MODAL_F32_POST_LP_L] = lpL;
    f32[MODAL_F32_POST_LP_R] = lpR;
  }

  const mono = (i32[MODAL_I32_MONO] ?? 0) !== 0;
  const limMode = i32[MODAL_I32_LIM_MODE] ?? 0;
  const knee = f32[MODAL_F32_KNEE] ?? 0.72;
  const ceil = f32[MODAL_F32_CEIL] ?? 0.94;
  const head = ceil - knee;
  let mEnv = f32[MODAL_F32_MASTER_ENV] ?? 1;
  const mTgt = f32[MODAL_F32_MASTER_TGT] ?? 1;
  const mAlpha = f32[MODAL_F32_MASTER_ALPHA] ?? 1;
  let peak = 0;

  for (let i = 0; i < n; i++) {
    mEnv = Math.fround(mEnv + (mTgt - mEnv) * mAlpha);
    let l = Math.fround((outL[i] ?? 0) * mEnv);
    let r = Math.fround((outR[i] ?? 0) * mEnv);
    if (mono) {
      const m = Math.fround(0.5 * (l + r));
      l = m;
      r = m;
    }
    let fl: number;
    let fr: number;
    if (limMode !== 0) {
      const al = Math.abs(l);
      const ar = Math.abs(r);
      fl = flushDenormal(
        al > knee ? Math.sign(l) * (knee + head * Math.tanh((al - knee) / head)) : l,
      );
      fr = flushDenormal(
        ar > knee ? Math.sign(r) * (knee + head * Math.tanh((ar - knee) / head)) : r,
      );
    } else {
      fl = flushDenormal(softLimitKnee(l, knee, ceil));
      fr = flushDenormal(softLimitKnee(r, knee, ceil));
    }
    outL[i] = fl;
    outR[i] = fr;
    peak = Math.max(peak, Math.abs(fl), Math.abs(fr));
  }
  f32[MODAL_F32_MASTER_ENV] = mEnv;
  f32[MODAL_F32_PEAK] = peak;

  let activeCount = 0;
  for (let s = 0; s < slots; s++) {
    if ((i32[MODAL_ARR_ACTIVE + s] ?? 0) !== 0) activeCount++;
  }
  i32[MODAL_I32_ACTIVE_OUT] = activeCount;
  return activeCount;
}

export function createModalSimdInstance(forceTs = false): ModalSimdInstance {
  const views = forceTs ? null : modalSimdLoader.instantiate();
  const buffer = views ? views.buffer : new ArrayBuffer(65_536);
  const i32 = views ? views.i32 : new Int32Array(buffer);
  const u32 = views ? views.u32 : new Uint32Array(buffer);
  const f32 = views ? views.f32 : new Float32Array(buffer);
  const outL = new Float32Array(buffer, MODAL_OUT_L_OFFSET_BYTES, MODAL_SIMD_MAX_FRAMES);
  const outR = new Float32Array(buffer, MODAL_OUT_R_OFFSET_BYTES, MODAL_SIMD_MAX_FRAMES);
  const outL128 = outL.subarray(0, 128);
  const outR128 = outR.subarray(0, 128);
  const renderFn = views ? (views.instance.exports.renderBlock as (frames: number) => void) : null;

  const reset = (): void => {
    u32.fill(0);
    i32[MODAL_I32_QUAD_COUNT] = 1;
    u32[MODAL_U32_RNG4] = 0x1357_9bdf;
    u32[MODAL_U32_RNG4 + 1] = 0x2468_ace1;
    u32[MODAL_U32_RNG4 + 2] = 0x9e37_79b9;
    u32[MODAL_U32_RNG4 + 3] = 0x85eb_ca6b;
    f32[MODAL_F32_KNEE] = 0.72;
    f32[MODAL_F32_CEIL] = 0.94;
    f32[MODAL_F32_MASTER_ENV] = 1;
    f32[MODAL_F32_MASTER_TGT] = 1;
    f32[MODAL_F32_MASTER_ALPHA] = 1;
  };
  reset();

  return {
    views,
    i32,
    u32,
    f32,
    outL,
    outR,
    outL128,
    outR128,
    usingWasm: renderFn !== null,
    reset,
    setSlot(slot, opts) {
      if (slot < 0 || slot >= MODAL_SIMD_MAX_SLOTS) return;
      i32[MODAL_ARR_ACTIVE + slot] = opts.active ? -1 : 0;
      i32[MODAL_ARR_DELAY + slot] = opts.delaySamples ?? 0;
      i32[MODAL_ARR_ELAPSED + slot] = opts.elapsedSamples ?? 0;
      i32[MODAL_ARR_ATTACK + slot] = Math.max(1, opts.attackSamples ?? 1);
      f32[MODAL_ARR_PHASE + slot] = opts.phaseTurns ?? 0;
      f32[MODAL_ARR_PHASE_INC + slot] = opts.phaseIncTurns ?? 0;
      f32[MODAL_ARR_SWEEP_MUL + slot] = opts.sweepMul ?? 1;
      f32[MODAL_ARR_ENV + slot] = opts.env ?? 0;
      f32[MODAL_ARR_DECAY_MUL + slot] = opts.decayMul ?? 1;
      f32[MODAL_ARR_TARGET_AMP + slot] = opts.targetAmp ?? -1;
      f32[MODAL_ARR_PAN_L + slot] = opts.panL ?? 0;
      f32[MODAL_ARR_PAN_R + slot] = opts.panR ?? 0;
      f32[MODAL_ARR_SHIMMER_PHASE + slot] = opts.shimmerPhaseTurns ?? 0;
      f32[MODAL_ARR_SHIMMER_INC + slot] = opts.shimmerIncTurns ?? 0;
      f32[MODAL_ARR_SHIMMER_DEPTH + slot] = opts.shimmerDepth ?? 0;
      f32[MODAL_ARR_OVERTONE_RATIO + slot] = opts.overtoneRatio ?? 0;
      f32[MODAL_ARR_OVERTONE_AMP + slot] = opts.overtoneAmp ?? 0;
    },
    renderBlock(frames) {
      if (renderFn) {
        renderFn(frames);
        return i32[MODAL_I32_ACTIVE_OUT] ?? 0;
      }
      return runModalSimdTs(i32, u32, f32, outL, outR, frames);
    },
  };
}
