// Shared Fixed-Width v128 SIMD 4-Band Noise + Dual TPT SVF + LFO + Aux Osc Bank Runtime & TS Parity Fallback.
import { computeTptSvfCoeffs, flushDenormal, softLimitKnee } from '../dsp-shared.ts';
import { createCachedWasmKernel, type WasmMemoryViews } from '../runtime.ts';
import { NOISE_SVF_SIMD_KERNEL_WASM_B64 } from './bytes.ts';

export const NOISE_SVF_MAX_FRAMES = 4096;
const NOISE_SVF_AUX_SLOTS = 16;

// Control i32 indices (bytes 0..15):
export const NSVF_I32_MONO = 0; // byte 0
export const NSVF_I32_CASCADE2 = 1; // byte 4
export const NSVF_I32_AUX_QUADS = 2; // byte 8

// Vectorized 4-lane i32/u32 & f32 base indices (4 lanes per group):
export const NSVF_U32_RNG4 = 16 >> 2; // bytes 16..31
const NSVF_F32_PINK4 = 32 >> 2; // bytes 32..47
const NSVF_F32_PINK_MUL4 = 48 >> 2; // bytes 48..63
const NSVF_F32_PINK_GAIN4 = 64 >> 2; // bytes 64..79
export const NSVF_F32_ENV4 = 80 >> 2; // bytes 80..95
export const NSVF_F32_TGT_ENV4 = 96 >> 2; // bytes 96..111
export const NSVF_F32_ALPHA4 = 112 >> 2; // bytes 112..127

const NSVF_F32_SVF1_IC1 = 128 >> 2;
const NSVF_F32_SVF1_IC2 = 144 >> 2;
const NSVF_F32_SVF1_A1 = 160 >> 2;
const NSVF_F32_SVF1_A2 = 176 >> 2;
const NSVF_F32_SVF1_A3 = 192 >> 2;
const NSVF_F32_SVF1_LPW = 208 >> 2;
const NSVF_F32_SVF1_BPW = 224 >> 2;
const NSVF_F32_SVF1_HPW = 240 >> 2;

const NSVF_F32_SVF2_IC1 = 256 >> 2;
const NSVF_F32_SVF2_IC2 = 272 >> 2;
const NSVF_F32_SVF2_A1 = 288 >> 2;
const NSVF_F32_SVF2_A2 = 304 >> 2;
const NSVF_F32_SVF2_A3 = 320 >> 2;
const NSVF_F32_SVF2_LPW = 336 >> 2;
const NSVF_F32_SVF2_BPW = 352 >> 2;
const NSVF_F32_SVF2_HPW = 368 >> 2;
export const NSVF_F32_BAND2_GAIN = 384 >> 2;

const NSVF_F32_B1_PANL = 400 >> 2;
const NSVF_F32_B1_PANR = 416 >> 2;
const NSVF_F32_B2_PANL = 432 >> 2;
const NSVF_F32_B2_PANR = 448 >> 2;
const NSVF_F32_LFO_PHASE = 464 >> 2;
const NSVF_F32_LFO_INC = 480 >> 2;
const NSVF_F32_LFO_DEPTH = 496 >> 2;

export const NSVF_F32_KNEE = 512 >> 2; // byte 512
export const NSVF_F32_CEIL = 516 >> 2; // byte 516
export const NSVF_F32_PEAK = 520 >> 2; // byte 520
export const NSVF_F32_MASTER_ENV = 528 >> 2; // byte 528
export const NSVF_F32_MASTER_TGT = 532 >> 2; // byte 532
export const NSVF_F32_MASTER_ALPHA = 536 >> 2; // byte 536
export const NSVF_F32_MASTER_LP_ALPHA = 540 >> 2; // byte 540
export const NSVF_F32_MASTER_LP_L = 544 >> 2; // byte 544
export const NSVF_F32_MASTER_LP_R = 548 >> 2; // byte 548

// Aux oscillator arrays (16 slots = 4 quads):
export const NSVF_AUX_ACTIVE = 1024 >> 2; // i32[16]
export const NSVF_AUX_PHASE = 1088 >> 2; // f32[16]
export const NSVF_AUX_INC = 1152 >> 2; // f32[16]
export const NSVF_AUX_SWEEP = 1216 >> 2; // f32[16]
export const NSVF_AUX_ENV = 1280 >> 2; // f32[16]
export const NSVF_AUX_DECAY = 1344 >> 2; // f32[16]
export const NSVF_AUX_TARGET = 1408 >> 2; // f32[16]
export const NSVF_AUX_PANL = 1472 >> 2; // f32[16]
export const NSVF_AUX_PANR = 1536 >> 2; // f32[16]

const NSVF_OUT_L_OFFSET_BYTES = 4096;
const NSVF_OUT_R_OFFSET_BYTES = 20480;

export const noiseSvfSimdLoader = createCachedWasmKernel(NOISE_SVF_SIMD_KERNEL_WASM_B64);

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

export function runNoiseSvfSimdTs(
  i32: Int32Array,
  u32: Uint32Array,
  f32: Float32Array,
  outL: Float32Array,
  outR: Float32Array,
  frames: number,
): void {
  const n = Math.max(0, Math.min(NOISE_SVF_MAX_FRAMES, frames | 0));
  if (n <= 0) return;

  const mono = (i32[NSVF_I32_MONO] ?? 0) !== 0;
  const cascade = (i32[NSVF_I32_CASCADE2] ?? 0) !== 0;
  const auxQuads = Math.max(0, Math.min(4, i32[NSVF_I32_AUX_QUADS] ?? 0));

  let hasLfo = false;
  let hasSvf2 = cascade;
  for (let k = 0; k < 4; k++) {
    if ((f32[NSVF_F32_LFO_DEPTH + k] ?? 0) !== 0) hasLfo = true;
    if ((f32[NSVF_F32_BAND2_GAIN + k] ?? 0) !== 0) hasSvf2 = true;
  }

  for (let i = 0; i < n; i++) {
    let sumL = 0;
    let sumR = 0;
    for (let k = 0; k < 4; k++) {
      let rng = (u32[NSVF_U32_RNG4 + k] ?? 1) | 0;
      rng ^= rng << 13;
      rng ^= rng >>> 17;
      rng ^= rng << 5;
      u32[NSVF_U32_RNG4 + k] = rng >>> 0;
      const white = Math.fround(rng * 4.656613e-10);
      const pink = Math.fround(
        (f32[NSVF_F32_PINK4 + k] ?? 0) * (f32[NSVF_F32_PINK_MUL4 + k] ?? 0) +
          white * (f32[NSVF_F32_PINK_GAIN4 + k] ?? 1),
      );
      f32[NSVF_F32_PINK4 + k] = pink;

      const env = Math.fround(
        (f32[NSVF_F32_ENV4 + k] ?? 0) +
          ((f32[NSVF_F32_TGT_ENV4 + k] ?? 0) - (f32[NSVF_F32_ENV4 + k] ?? 0)) *
            (f32[NSVF_F32_ALPHA4 + k] ?? 1),
      );
      f32[NSVF_F32_ENV4 + k] = env;

      let modGain = env;
      if (hasLfo) {
        const lfoPh = f32[NSVF_F32_LFO_PHASE + k] ?? 0;
        const lfoDep = f32[NSVF_F32_LFO_DEPTH + k] ?? 0;
        modGain = Math.fround(env * (1 + lfoDep * fastSinTurnsF32(lfoPh)));
        const nextLfo = Math.fround(lfoPh + (f32[NSVF_F32_LFO_INC + k] ?? 0));
        f32[NSVF_F32_LFO_PHASE + k] = Math.fround(nextLfo - Math.round(nextLfo));
      }

      const ic1_1 = f32[NSVF_F32_SVF1_IC1 + k] ?? 0;
      const ic2_1 = f32[NSVF_F32_SVF1_IC2 + k] ?? 0;
      const a1_1 = f32[NSVF_F32_SVF1_A1 + k] ?? 0;
      const a2_1 = f32[NSVF_F32_SVF1_A2 + k] ?? 0;
      const a3_1 = f32[NSVF_F32_SVF1_A3 + k] ?? 0;
      const v3_1 = Math.fround(pink - ic2_1);
      const v1_1 = Math.fround(a1_1 * ic1_1 + a2_1 * v3_1);
      const v2_1 = Math.fround(ic2_1 + a2_1 * ic1_1 + a3_1 * v3_1);
      f32[NSVF_F32_SVF1_IC1 + k] = Math.fround(2 * v1_1 - ic1_1);
      f32[NSVF_F32_SVF1_IC2 + k] = Math.fround(2 * v2_1 - ic2_1);
      const out1 = Math.fround(
        modGain *
          ((f32[NSVF_F32_SVF1_LPW + k] ?? 0) * v2_1 +
            (f32[NSVF_F32_SVF1_BPW + k] ?? 0) * v1_1 +
            (f32[NSVF_F32_SVF1_HPW + k] ?? 0) * (pink - v1_1 - v2_1)),
      );
      sumL = Math.fround(sumL + out1 * (f32[NSVF_F32_B1_PANL + k] ?? 0));
      sumR = Math.fround(sumR + out1 * (f32[NSVF_F32_B1_PANR + k] ?? 0));

      if (hasSvf2) {
        const in2 = cascade ? out1 : pink;
        const ic1_2 = f32[NSVF_F32_SVF2_IC1 + k] ?? 0;
        const ic2_2 = f32[NSVF_F32_SVF2_IC2 + k] ?? 0;
        const a1_2 = f32[NSVF_F32_SVF2_A1 + k] ?? 0;
        const a2_2 = f32[NSVF_F32_SVF2_A2 + k] ?? 0;
        const a3_2 = f32[NSVF_F32_SVF2_A3 + k] ?? 0;
        const v3_2 = Math.fround(in2 - ic2_2);
        const v1_2 = Math.fround(a1_2 * ic1_2 + a2_2 * v3_2);
        const v2_2 = Math.fround(ic2_2 + a2_2 * ic1_2 + a3_2 * v3_2);
        f32[NSVF_F32_SVF2_IC1 + k] = Math.fround(2 * v1_2 - ic1_2);
        f32[NSVF_F32_SVF2_IC2 + k] = Math.fround(2 * v2_2 - ic2_2);
        const out2 = Math.fround(
          (f32[NSVF_F32_BAND2_GAIN + k] ?? 0) *
            ((f32[NSVF_F32_SVF2_LPW + k] ?? 0) * v2_2 +
              (f32[NSVF_F32_SVF2_BPW + k] ?? 0) * v1_2 +
              (f32[NSVF_F32_SVF2_HPW + k] ?? 0) * (in2 - v1_2 - v2_2)),
        );
        sumL = Math.fround(sumL + out2 * (f32[NSVF_F32_B2_PANL + k] ?? 0));
        sumR = Math.fround(sumR + out2 * (f32[NSVF_F32_B2_PANR + k] ?? 0));
      }
    }
    outL[i] = sumL;
    outR[i] = sumR;
  }

  for (let k = 0; k < 4; k++) {
    f32[NSVF_F32_PINK4 + k] = flushDenormal(f32[NSVF_F32_PINK4 + k] ?? 0);
    f32[NSVF_F32_SVF1_IC1 + k] = flushDenormal(f32[NSVF_F32_SVF1_IC1 + k] ?? 0);
    f32[NSVF_F32_SVF1_IC2 + k] = flushDenormal(f32[NSVF_F32_SVF1_IC2 + k] ?? 0);
    f32[NSVF_F32_SVF2_IC1 + k] = flushDenormal(f32[NSVF_F32_SVF2_IC1 + k] ?? 0);
    f32[NSVF_F32_SVF2_IC2 + k] = flushDenormal(f32[NSVF_F32_SVF2_IC2 + k] ?? 0);
  }

  const auxCount = auxQuads << 2;
  for (let s = 0; s < auxCount; s++) {
    if ((i32[NSVF_AUX_ACTIVE + s] ?? 0) === 0) continue;
    let ph = f32[NSVF_AUX_PHASE + s] ?? 0;
    let inc = f32[NSVF_AUX_INC + s] ?? 0;
    const swp = f32[NSVF_AUX_SWEEP + s] ?? 1;
    let env = f32[NSVF_AUX_ENV + s] ?? 0;
    const dec = f32[NSVF_AUX_DECAY + s] ?? 1;
    const tgt = f32[NSVF_AUX_TARGET + s] ?? -1;
    const pL = f32[NSVF_AUX_PANL + s] ?? 0;
    const pR = f32[NSVF_AUX_PANR + s] ?? 0;
    for (let i = 0; i < n; i++) {
      const sig = Math.fround(fastSinTurnsF32(ph) * env);
      outL[i] = Math.fround((outL[i] ?? 0) + sig * pL);
      outR[i] = Math.fround((outR[i] ?? 0) + sig * pR);
      ph = Math.fround(ph + inc);
      ph = Math.fround(ph - Math.round(ph));
      inc = Math.fround(inc * swp);
      env = tgt >= 0 ? Math.fround(env + (tgt - env) * dec) : Math.fround(env * dec);
      if (tgt < 0 && env <= 1e-6) {
        i32[NSVF_AUX_ACTIVE + s] = 0;
        break;
      }
    }
    f32[NSVF_AUX_PHASE + s] = ph;
    f32[NSVF_AUX_INC + s] = inc;
    f32[NSVF_AUX_ENV + s] = env;
  }

  const mLpAlpha = f32[NSVF_F32_MASTER_LP_ALPHA] ?? 1;
  if (mLpAlpha > 0 && mLpAlpha < 0.9999) {
    let lpL = f32[NSVF_F32_MASTER_LP_L] ?? 0;
    let lpR = f32[NSVF_F32_MASTER_LP_R] ?? 0;
    for (let i = 0; i < n; i++) {
      lpL = Math.fround(lpL + mLpAlpha * ((outL[i] ?? 0) - lpL));
      lpR = Math.fround(lpR + mLpAlpha * ((outR[i] ?? 0) - lpR));
      outL[i] = lpL;
      outR[i] = lpR;
    }
    f32[NSVF_F32_MASTER_LP_L] = flushDenormal(lpL);
    f32[NSVF_F32_MASTER_LP_R] = flushDenormal(lpR);
  }

  const knee = f32[NSVF_F32_KNEE] ?? 0.72;
  const ceil = f32[NSVF_F32_CEIL] ?? 0.94;
  let mEnv = f32[NSVF_F32_MASTER_ENV] ?? 1;
  const mTgt = f32[NSVF_F32_MASTER_TGT] ?? 1;
  const mAlpha = f32[NSVF_F32_MASTER_ALPHA] ?? 1;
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
    const fl = flushDenormal(softLimitKnee(l, knee, ceil));
    const fr = flushDenormal(softLimitKnee(r, knee, ceil));
    outL[i] = fl;
    outR[i] = fr;
    peak = Math.max(peak, Math.abs(fl), Math.abs(fr));
  }
  f32[NSVF_F32_MASTER_ENV] = mEnv;
  f32[NSVF_F32_PEAK] = peak;
}

export interface NoiseSvfSimdInstance {
  readonly views: WasmMemoryViews | null;
  readonly i32: Int32Array;
  readonly u32: Uint32Array;
  readonly f32: Float32Array;
  readonly outL: Float32Array;
  readonly outR: Float32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
  readonly usingWasm: boolean;
  reset(seed?: number): void;
  configureBand1(
    lane: number,
    sampleRate: number,
    opts: {
      cutoffHz: number;
      q: number;
      lpW?: number;
      bpW?: number;
      hpW?: number;
      targetEnv: number;
      alpha: number;
      panL: number;
      panR: number;
      pink?: number | boolean;
      pinkMul?: number;
      pinkGain?: number;
      lfoHz?: number;
      lfoDepth?: number;
    },
  ): void;
  configureBand2(
    lane: number,
    sampleRate: number,
    opts: {
      cutoffHz: number;
      q: number;
      lpW?: number;
      bpW?: number;
      hpW?: number;
      gain: number;
      panL: number;
      panR: number;
    },
  ): void;
  renderBlock(frames: number): void;
}

export function createNoiseSvfSimdInstance(
  forceTs = false,
  seed = 0x1357_9bdf,
): NoiseSvfSimdInstance {
  const views = forceTs ? null : noiseSvfSimdLoader.instantiate();
  const buffer = views ? views.buffer : new ArrayBuffer(65_536);
  const i32 = views ? views.i32 : new Int32Array(buffer);
  const u32 = views ? views.u32 : new Uint32Array(buffer);
  const f32 = views ? views.f32 : new Float32Array(buffer);
  const outL = new Float32Array(buffer, NSVF_OUT_L_OFFSET_BYTES, NOISE_SVF_MAX_FRAMES);
  const outR = new Float32Array(buffer, NSVF_OUT_R_OFFSET_BYTES, NOISE_SVF_MAX_FRAMES);
  const outL128 = outL.subarray(0, 128);
  const outR128 = outR.subarray(0, 128);
  const renderFn = views ? (views.instance.exports.renderBlock as (frames: number) => void) : null;

  const reset = (s = seed): void => {
    u32.fill(0);
    const base = s >>> 0 || 0x1357_9bdf;
    u32[NSVF_U32_RNG4] = base;
    u32[NSVF_U32_RNG4 + 1] = (base ^ 0x9e37_79b9) >>> 0 || 2;
    u32[NSVF_U32_RNG4 + 2] = (base ^ 0x85eb_ca6b) >>> 0 || 3;
    u32[NSVF_U32_RNG4 + 3] = (base ^ 0xc2b2_ae35) >>> 0 || 4;
    for (let k = 0; k < 4; k++) {
      f32[NSVF_F32_PINK_GAIN4 + k] = 1;
    }
    f32[NSVF_F32_KNEE] = 0.72;
    f32[NSVF_F32_CEIL] = 0.94;
    f32[NSVF_F32_MASTER_ENV] = 1;
    f32[NSVF_F32_MASTER_TGT] = 1;
    f32[NSVF_F32_MASTER_ALPHA] = 1;
    f32[NSVF_F32_MASTER_LP_ALPHA] = 1;
  };
  reset(seed);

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
    configureBand1(lane, sampleRate, opts) {
      if (lane < 0 || lane >= 4) return;
      const [a1, a2, a3] = computeTptSvfCoeffs(opts.cutoffHz, opts.q, sampleRate);
      f32[NSVF_F32_SVF1_A1 + lane] = a1;
      f32[NSVF_F32_SVF1_A2 + lane] = a2;
      f32[NSVF_F32_SVF1_A3 + lane] = a3;
      f32[NSVF_F32_SVF1_LPW + lane] = opts.lpW ?? 0;
      f32[NSVF_F32_SVF1_BPW + lane] = opts.bpW ?? 0;
      f32[NSVF_F32_SVF1_HPW + lane] = opts.hpW ?? 0;
      f32[NSVF_F32_TGT_ENV4 + lane] = opts.targetEnv;
      f32[NSVF_F32_ALPHA4 + lane] = opts.alpha;
      f32[NSVF_F32_B1_PANL + lane] = opts.panL;
      f32[NSVF_F32_B1_PANR + lane] = opts.panR;
      f32[NSVF_F32_PINK_MUL4 + lane] = opts.pinkMul ?? 0;
      f32[NSVF_F32_PINK_GAIN4 + lane] = opts.pinkGain ?? 1;
      f32[NSVF_F32_LFO_INC + lane] = (opts.lfoHz ?? 0) / sampleRate;
      f32[NSVF_F32_LFO_DEPTH + lane] = opts.lfoDepth ?? 0;
    },
    configureBand2(lane, sampleRate, opts) {
      if (lane < 0 || lane >= 4) return;
      const [a1, a2, a3] = computeTptSvfCoeffs(opts.cutoffHz, opts.q, sampleRate);
      f32[NSVF_F32_SVF2_A1 + lane] = a1;
      f32[NSVF_F32_SVF2_A2 + lane] = a2;
      f32[NSVF_F32_SVF2_A3 + lane] = a3;
      f32[NSVF_F32_SVF2_LPW + lane] = opts.lpW ?? 0;
      f32[NSVF_F32_SVF2_BPW + lane] = opts.bpW ?? 0;
      f32[NSVF_F32_SVF2_HPW + lane] = opts.hpW ?? 0;
      f32[NSVF_F32_BAND2_GAIN + lane] = opts.gain;
      f32[NSVF_F32_B2_PANL + lane] = opts.panL;
      f32[NSVF_F32_B2_PANR + lane] = opts.panR;
    },
    renderBlock(frames) {
      if (renderFn) {
        renderFn(frames);
      } else {
        runNoiseSvfSimdTs(i32, u32, f32, outL, outR, frames);
      }
    },
  };
}
