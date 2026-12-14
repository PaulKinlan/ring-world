// Zero-allocation 4-channel Hadamard Feedback Delay Network (FDN) cave reverb.
// Pre-allocates one contiguous Float32 delay pool with mutually coprime delays <= 80 ms,
// one-pole high-frequency air/stone damping, strict denormal flushing, and shared
// Fixed-Width v128 SIMD WAT/WASM acceleration (`dsp-wasm/fdn-simd`) with TS parity fallback.
import { clamp01, flushDenormal, safeSampleRate } from './dsp.ts';
import {
  createCaveReverbFdnInstance,
  FDN_F32_DAMP,
  FDN_F32_DRY_SCALE,
  FDN_F32_FB4,
  FDN_F32_IN_LW4,
  FDN_F32_IN_RW4,
  FDN_F32_METALLIC,
  FDN_F32_STEP_OUTL,
  FDN_F32_STEP_OUTR,
  FDN_F32_WET,
  FDN_F32_WET_ALPHA,
  FDN_F32_WET_TGT,
  FDN_I32_HAS_RIGHT,
  FDN_I32_MODE,
  FDN_I32_MONO,
  FDN_I32_TAIL_ACTIVE,
  type FdnSimdInstance,
  isCaveReverbWasmDisabledForTest,
  REVERB_WASM_CHUNK_FRAMES,
} from './wasm/index.ts';

export const CAVE_REVERB_MAX_DELAY_S = 0.08;
export const CAVE_REVERB_MAX_BYTES = 65_536;

const TARGET_DELAYS_S: readonly [number, number, number, number] = [0.0231, 0.0367, 0.0529, 0.0709];
const MAX_BUFFER_FLOATS = 15_360; // 61,440 bytes (< 64 KB even at 192 kHz)
const MIN_RT60_S = 0.35;
const MAX_RT60_S = 2.4;
const SLAPBACK_MIN_RT60_S = 0.22;
const SLAPBACK_MAX_RT60_S = 0.52;
const HALL_MIN_RT60_S = 3.2;
const HALL_MAX_RT60_S = 5.2;

function gcd(a: number, b: number): number {
  let x = a;
  let y = b;
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function isCoprimeToPrior(candidate: number, list: readonly number[], count: number): boolean {
  for (let i = 0; i < count; i++) {
    if (gcd(candidate, list[i] ?? 1) !== 1) return false;
  }
  return true;
}

/** Monotonic bounded search for a coprime delay >= 1 that can never oscillate or hang. */
function pickCoprimeDelay(
  target: number,
  minDelay: number,
  maxDelay: number,
  prior: readonly number[],
  count: number,
): number {
  const hi = Math.max(1, maxDelay);
  const lo = Math.min(minDelay, hi);
  const start = Math.max(lo, Math.min(hi, target));
  for (let cand = start; cand >= lo; cand--) {
    if (isCoprimeToPrior(cand, prior, count)) return cand;
  }
  for (let cand = start + 1; cand <= hi; cand++) {
    if (isCoprimeToPrior(cand, prior, count)) return cand;
  }
  for (let cand = lo - 1; cand >= 1; cand--) {
    if (isCoprimeToPrior(cand, prior, count)) return cand;
  }
  return start;
}

export class CaveReverb {
  readonly sampleRate: number;
  readonly delaySamples: readonly [number, number, number, number];
  readonly memoryBytes: number;
  outL = 0;
  outR = 0;

  readonly #fdn: FdnSimdInstance;
  readonly #delaySec: readonly [number, number, number, number];
  #wet = 0;
  #lastCaveDepth = Number.NaN;
  #lastSlapback = Number.NaN;
  #lastMetallic = Number.NaN;
  #tailActive = false;
  readonly #smoothRate: number;

  constructor(sampleRate: number) {
    const sr = safeSampleRate(sampleRate);
    this.sampleRate = sr;
    this.#smoothRate = 1 - Math.exp(-1 / (0.045 * sr));

    // Scale delays down proportionally only at ultra-high sample rates (> 80 kHz) to stay < 64 KB.
    const rawCap = Math.floor(CAVE_REVERB_MAX_DELAY_S * sr);
    const totalTarget =
      (TARGET_DELAYS_S[0] + TARGET_DELAYS_S[1] + TARGET_DELAYS_S[2] + TARGET_DELAYS_S[3]) * sr;
    const rateCapScale = totalTarget > MAX_BUFFER_FLOATS ? MAX_BUFFER_FLOATS / totalTarget : 1;

    const chosen = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const target = Math.round((TARGET_DELAYS_S[i] ?? 0.03) * sr * rateCapScale);
      chosen[i] = pickCoprimeDelay(target, 17, rawCap, chosen, i);
    }

    const d0 = chosen[0] ?? 17;
    const d1 = chosen[1] ?? 29;
    const d2 = chosen[2] ?? 43;
    const d3 = chosen[3] ?? 61;
    this.delaySamples = [d0, d1, d2, d3];
    this.#delaySec = [d0 / sr, d1 / sr, d2 / sr, d3 / sr];
    const totalFloats = d0 + d1 + d2 + d3;
    this.memoryBytes = totalFloats * 4;

    const fdn = createCaveReverbFdnInstance(this.delaySamples);
    this.#fdn = fdn;
    fdn.i32[FDN_I32_MODE] = 0;
    fdn.f32[FDN_F32_WET_ALPHA] = this.#smoothRate;
    fdn.f32[FDN_F32_DRY_SCALE] = 0.35;
    // Stereo + mono injection weights matching legacy CaveReverb:
    // ch0: 0.7L + 0.3*(0.5L+0.5R) = 0.85L + 0.15R
    // ch1: 0.7R + 0.3*(0.5L+0.5R) = 0.15L + 0.85R
    // ch2: 0.65R + 0.35*(0.5L+0.5R) = 0.175L + 0.825R
    // ch3: 0.65L + 0.35*(0.5L+0.5R) = 0.825L + 0.175R
    fdn.f32[FDN_F32_IN_LW4 + 0] = 0.85;
    fdn.f32[FDN_F32_IN_LW4 + 1] = 0.15;
    fdn.f32[FDN_F32_IN_LW4 + 2] = 0.175;
    fdn.f32[FDN_F32_IN_LW4 + 3] = 0.825;
    fdn.f32[FDN_F32_IN_RW4 + 0] = 0.15;
    fdn.f32[FDN_F32_IN_RW4 + 1] = 0.85;
    fdn.f32[FDN_F32_IN_RW4 + 2] = 0.825;
    fdn.f32[FDN_F32_IN_RW4 + 3] = 0.175;

    this.#updateDecayTargets(0.5, 0, 0);
  }

  /** True while wet mix or delay tail energy is active and must continue draining. */
  get isActive(): boolean {
    return this.#wet > 1e-6 || this.#tailActive;
  }

  /** True when `processBlock(wetMix)` will run the FDN kernel + limiter rather than early-returning. */
  willProcess(wetMix: number): boolean {
    return clamp01(wetMix) > 1e-6 || this.#wet > 1e-6;
  }

  #updateDecayTargets(caveDepth: number, slapback = 0, metallic = 0): void {
    const d = clamp01(caveDepth);
    const s = clamp01(slapback);
    const m = clamp01(metallic);
    if (d === this.#lastCaveDepth && s === this.#lastSlapback && m === this.#lastMetallic) return;
    this.#lastCaveDepth = d;
    this.#lastSlapback = s;
    this.#lastMetallic = m;
    const caveRt60 = MIN_RT60_S + (MAX_RT60_S - MIN_RT60_S) * d;
    const slapRt60 = SLAPBACK_MIN_RT60_S + (SLAPBACK_MAX_RT60_S - SLAPBACK_MIN_RT60_S) * d;
    const hallRt60 = HALL_MIN_RT60_S + (HALL_MAX_RT60_S - HALL_MIN_RT60_S) * d;
    const baseRt60 = caveRt60 + (slapRt60 - caveRt60) * s;
    const rt60 = baseRt60 + (hallRt60 - baseRt60) * m;

    const f32 = this.#fdn.f32;
    f32[FDN_F32_FB4 + 0] = Math.min(0.996, 10 ** ((-3 * this.#delaySec[0]) / rt60));
    f32[FDN_F32_FB4 + 1] = Math.min(0.996, 10 ** ((-3 * this.#delaySec[1]) / rt60));
    f32[FDN_F32_FB4 + 2] = Math.min(0.996, 10 ** ((-3 * this.#delaySec[2]) / rt60));
    f32[FDN_F32_FB4 + 3] = Math.min(0.996, 10 ** ((-3 * this.#delaySec[3]) / rt60));

    const caveDamp = 0.24 + 0.34 * d;
    const slapDamp = 0.58 + 0.16 * (1 - d);
    const hallDamp = 0.84 + 0.12 * d;
    const baseDamp = caveDamp + (slapDamp - caveDamp) * s;
    f32[FDN_F32_DAMP] = baseDamp + (hallDamp - baseDamp) * m;
    f32[FDN_F32_METALLIC] = m;
  }

  /** Clears all FDN buffers and filter states cleanly without reallocating. */
  reset(): void {
    this.#fdn.resetDelays();
    this.#wet = 0;
    this.#tailActive = false;
    this.outL = 0;
    this.outR = 0;
  }

  /** Updates cached RT60/damping coefficients once per block when space parameters change. */
  prepareBlock(caveDepth: number, slapback = 0, metallic = 0): void {
    this.#updateDecayTargets(caveDepth, slapback, metallic);
  }

  /** Processes one stereo frame, storing the wet+dry result in `this.outL` and `this.outR`. */
  processSample(
    inL: number,
    inR: number,
    wetMix: number,
    caveDepth: number,
    mono: boolean,
    slapback = 0,
    metallic = 0,
  ): void {
    this.#updateDecayTargets(caveDepth, slapback, metallic);
    const targetWet = clamp01(wetMix);
    if (targetWet <= 1e-6 && this.#wet <= 1e-6) {
      if (this.#tailActive) this.reset();
      const safeL = Number.isFinite(inL) ? inL : 0;
      const safeR = Number.isFinite(inR) ? inR : 0;
      if (mono) {
        const out = flushDenormal(Math.tanh(0.5 * (safeL + safeR)));
        this.outL = out;
        this.outR = out;
      } else {
        this.outL = flushDenormal(Math.tanh(safeL));
        this.outR = flushDenormal(Math.tanh(safeR));
      }
      return;
    }

    const fdn = this.#fdn;
    fdn.inL[0] = inL;
    fdn.inR[0] = inR;
    fdn.i32[FDN_I32_HAS_RIGHT] = 1;
    fdn.i32[FDN_I32_MONO] = mono ? 1 : 0;
    fdn.f32[FDN_F32_WET_TGT] = targetWet;
    fdn.processBlock(1, isCaveReverbWasmDisabledForTest());
    this.outL = fdn.f32[FDN_F32_STEP_OUTL] ?? 0;
    this.outR = fdn.f32[FDN_F32_STEP_OUTR] ?? 0;
    this.#wet = fdn.f32[FDN_F32_WET] ?? 0;
    this.#tailActive = (fdn.i32[FDN_I32_TAIL_ACTIVE] ?? 0) !== 0;
    if (targetWet <= 1e-6 && this.#wet <= 1e-6 && this.#tailActive) {
      this.reset();
    }
  }

  /** Processes `n` frames in-place into `left` (and `right` when non-null) with zero heap allocations. */
  processBlock(
    left: Float32Array,
    right: Float32Array | null,
    n: number,
    wetMix: number,
    caveDepth: number,
    mono: boolean,
    slapback = 0,
    metallic = 0,
  ): void {
    this.processBlockOut(
      left,
      right,
      n,
      left,
      right,
      0,
      wetMix,
      caveDepth,
      mono,
      slapback,
      metallic,
    );
  }

  /**
   * Processes `n` frames from `srcL`/`srcR` directly into `dstL[dstOff..]`/`dstR[dstOff..]`
   * without intermediate scratch round-trips.
   */
  processBlockOut(
    srcL: Float32Array,
    srcR: Float32Array | null,
    n: number,
    dstL: Float32Array,
    dstR: Float32Array | null,
    dstOff: number,
    wetMix: number,
    caveDepth: number,
    mono: boolean,
    slapback = 0,
    metallic = 0,
    srcLChunks?: readonly Float32Array[],
    srcRChunks?: readonly Float32Array[],
  ): void {
    if (!srcL || !dstL || !Number.isFinite(n) || n <= 0) return;
    const count = Math.min(
      Math.floor(n),
      srcL.length,
      srcR ? srcR.length : srcL.length,
      dstL.length - dstOff,
      dstR ? dstR.length - dstOff : dstL.length - dstOff,
    );
    if (count <= 0) return;

    this.#updateDecayTargets(caveDepth, slapback, metallic);
    const targetWet = clamp01(wetMix);

    if (targetWet <= 1e-6 && this.#wet <= 1e-6) {
      if (this.#tailActive) this.reset();
      if (srcL !== dstL || dstOff !== 0) {
        copySlice(srcL, dstL, dstOff, count);
        if (srcR && dstR && (srcR !== dstR || dstOff !== 0)) {
          copySlice(srcR, dstR, dstOff, count);
        }
      }
      return;
    }

    const fdn = this.#fdn;
    const hasRight = srcR !== null && dstR !== null;
    fdn.i32[FDN_I32_HAS_RIGHT] = hasRight ? 1 : 0;
    fdn.i32[FDN_I32_MONO] = mono ? 1 : 0;
    fdn.f32[FDN_F32_WET_TGT] = targetWet;
    const forceTs = isCaveReverbWasmDisabledForTest();

    if (
      count === 128 &&
      srcL.length === 128 &&
      dstL.length === 128 &&
      dstOff === 0 &&
      (!hasRight || (srcR.length === 128 && dstR.length === 128))
    ) {
      fdn.inL128.set(srcL);
      if (hasRight) fdn.inR128.set(srcR);
      fdn.processBlock(128, forceTs);
      dstL.set(fdn.outL128);
      if (hasRight) dstR.set(fdn.outR128);
    } else {
      let off = 0;
      while (off < count) {
        const chunk = Math.min(REVERB_WASM_CHUNK_FRAMES, count - off);
        const chunkIdx = off >> 10;
        const inViewL =
          chunk === REVERB_WASM_CHUNK_FRAMES && srcLChunks && (off & 1023) === 0
            ? srcLChunks[chunkIdx]
            : undefined;
        fdn.inL.set(inViewL ?? srcL.subarray(off, off + chunk));
        if (hasRight) {
          const inViewR =
            chunk === REVERB_WASM_CHUNK_FRAMES && srcRChunks && (off & 1023) === 0
              ? srcRChunks[chunkIdx]
              : undefined;
          fdn.inR.set(inViewR ?? srcR.subarray(off, off + chunk));
        }
        fdn.processBlock(chunk, forceTs);
        dstL.set(
          chunk === REVERB_WASM_CHUNK_FRAMES ? fdn.outL : fdn.outL.subarray(0, chunk),
          dstOff + off,
        );
        if (hasRight) {
          dstR.set(
            chunk === REVERB_WASM_CHUNK_FRAMES ? fdn.outR : fdn.outR.subarray(0, chunk),
            dstOff + off,
          );
        }
        off += chunk;
      }
    }
    this.#wet = fdn.f32[FDN_F32_WET] ?? 0;
    this.#tailActive = (fdn.i32[FDN_I32_TAIL_ACTIVE] ?? 0) !== 0;
    if (targetWet <= 1e-6 && this.#wet <= 1e-6 && this.#tailActive) {
      this.reset();
    }
  }
}

function copySlice(src: Float32Array, dst: Float32Array, dstOff: number, count: number): void {
  if (dstOff === 0 && src.length === count && dst.length === count) {
    dst.set(src);
  } else {
    dst.set(src.length === count ? src : src.subarray(0, count), dstOff);
  }
}
