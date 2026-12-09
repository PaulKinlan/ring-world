// Zero-allocation 4-channel Hadamard Feedback Delay Network (FDN) cave reverb.
// Pre-allocates one contiguous Float32Array delay pool (< 64 KB) with mutually coprime delays
// <= 80 ms, one-pole high-frequency air/stone damping, strict denormal flushing, and
// synchronous <= 4,096 B WAT/WASM DSP acceleration with transparent TS fallback.
import { clamp01, flushDenormal, safeSampleRate } from './dsp.ts';
import {
  type CaveReverbWasmInstance,
  createCaveReverbWasmInstance,
  REVERB_WASM_CHUNK_FRAMES,
  REVERB_WASM_LEFT_F32_OFFSET,
  REVERB_WASM_MAX_POOL_FLOATS,
  REVERB_WASM_RIGHT_F32_OFFSET,
  REVERB_WASM_STATE_F64_OFFSET,
  REVERB_WASM_TAIL_ACTIVE_I32_OFFSET,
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

  readonly #pool: Float32Array;
  readonly #wasm: CaveReverbWasmInstance | null;
  readonly #q128L: Float32Array | null;
  readonly #q128R: Float32Array | null;
  readonly #offsets: readonly [number, number, number, number];
  readonly #d0: number;
  readonly #d1: number;
  readonly #d2: number;
  readonly #d3: number;
  readonly #delaySec: readonly [number, number, number, number];
  #idx0 = 0;
  #idx1 = 0;
  #idx2 = 0;
  #idx3 = 0;
  #lp0 = 0;
  #lp1 = 0;
  #lp2 = 0;
  #lp3 = 0;
  #g0 = 0;
  #g1 = 0;
  #g2 = 0;
  #g3 = 0;
  #damp = 0.35;
  #metallic = 0;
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
    this.#d0 = d0;
    this.#d1 = d1;
    this.#d2 = d2;
    this.#d3 = d3;
    this.delaySamples = [d0, d1, d2, d3];
    this.#offsets = [0, d0, d0 + d1, d0 + d1 + d2];
    this.#delaySec = [d0 / sr, d1 / sr, d2 / sr, d3 / sr];

    const totalFloats = d0 + d1 + d2 + d3;
    const wasm = totalFloats <= REVERB_WASM_MAX_POOL_FLOATS ? createCaveReverbWasmInstance() : null;
    this.#wasm = wasm;
    if (wasm) {
      wasm.init(d0, d1, d2, d3, this.#smoothRate);
      this.#pool = new Float32Array(wasm.mem.buffer, 0, totalFloats);
      this.#q128L = new Float32Array(wasm.mem.buffer, REVERB_WASM_LEFT_F32_OFFSET * 4, 128);
      this.#q128R = new Float32Array(wasm.mem.buffer, REVERB_WASM_RIGHT_F32_OFFSET * 4, 128);
    } else {
      this.#pool = new Float32Array(totalFloats);
      this.#q128L = null;
      this.#q128R = null;
    }
    this.memoryBytes = this.#pool.byteLength;
    this.#updateDecayTargets(0.5, 0, 0);
  }

  /** True while wet mix or delay tail energy is active and must continue draining. */
  get isActive(): boolean {
    return this.#wet > 1e-6 || this.#tailActive;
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
    this.#g0 = Math.min(0.996, 10 ** ((-3 * this.#delaySec[0]) / rt60));
    this.#g1 = Math.min(0.996, 10 ** ((-3 * this.#delaySec[1]) / rt60));
    this.#g2 = Math.min(0.996, 10 ** ((-3 * this.#delaySec[2]) / rt60));
    this.#g3 = Math.min(0.996, 10 ** ((-3 * this.#delaySec[3]) / rt60));
    // Open-air canyon slapback is brighter than damp caves; builders' halls preserve bright metallic reflections.
    const caveDamp = 0.24 + 0.34 * d;
    const slapDamp = 0.58 + 0.16 * (1 - d);
    const hallDamp = 0.84 + 0.12 * d;
    const baseDamp = caveDamp + (slapDamp - caveDamp) * s;
    this.#damp = baseDamp + (hallDamp - baseDamp) * m;
    this.#metallic = m;
    this.#wasm?.setParams(this.#g0, this.#g1, this.#g2, this.#g3, this.#damp, this.#metallic);
  }

  /** Clears all FDN buffers and filter states cleanly without reallocating. */
  reset(): void {
    if (this.#wasm) {
      this.#wasm.reset();
    } else {
      this.#pool.fill(0);
    }
    this.#idx0 = 0;
    this.#idx1 = 0;
    this.#idx2 = 0;
    this.#idx3 = 0;
    this.#lp0 = 0;
    this.#lp1 = 0;
    this.#lp2 = 0;
    this.#lp3 = 0;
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
    if (this.#wasm) {
      this.#wasm.stepSample(inL, inR, targetWet, mono ? 1 : 0);
      const f64 = this.#wasm.memF64;
      this.outL = f64[REVERB_WASM_STATE_F64_OFFSET] ?? 0;
      this.outR = f64[REVERB_WASM_STATE_F64_OFFSET + 1] ?? 0;
      this.#wet = f64[REVERB_WASM_STATE_F64_OFFSET + 2] ?? 0;
      this.#tailActive = (this.#wasm.memI32[REVERB_WASM_TAIL_ACTIVE_I32_OFFSET] ?? 0) !== 0;
      return;
    }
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
    this.#stepSample(inL, inR, targetWet, mono);
  }

  #stepSample(inL: number, inR: number, targetWet: number, mono: boolean): void {
    this.#wet += (targetWet - this.#wet) * this.#smoothRate;
    if (targetWet <= 1e-6 && this.#wet <= 1e-6) {
      this.#wet = 0;
    }
    const pool = this.#pool;
    const o1 = this.#offsets[1];
    const o2 = this.#offsets[2];
    const o3 = this.#offsets[3];

    const r0 = pool[this.#idx0] ?? 0;
    const r1 = pool[o1 + this.#idx1] ?? 0;
    const r2 = pool[o2 + this.#idx2] ?? 0;
    const r3 = pool[o3 + this.#idx3] ?? 0;

    // One-pole air/rock absorption filter per delay line.
    const damp = this.#damp;
    this.#lp0 = flushDenormal(this.#lp0 + damp * (r0 - this.#lp0));
    this.#lp1 = flushDenormal(this.#lp1 + damp * (r1 - this.#lp1));
    this.#lp2 = flushDenormal(this.#lp2 + damp * (r2 - this.#lp2));
    this.#lp3 = flushDenormal(this.#lp3 + damp * (r3 - this.#lp3));

    const f0 = this.#lp0 * this.#g0;
    const f1 = this.#lp1 * this.#g1;
    const f2 = this.#lp2 * this.#g2;
    const f3 = this.#lp3 * this.#g3;

    // Energy-preserving 4x4 Hadamard orthogonal mixing matrix (0.5 * H4).
    const h0 = 0.5 * (f0 + f1 + f2 + f3);
    const h1 = 0.5 * (f0 - f1 + f2 - f3);
    const h2 = 0.5 * (f0 + f1 - f2 - f3);
    const h3 = 0.5 * (f0 - f1 - f2 + f3);

    const safeL = Number.isFinite(inL) ? inL : 0;
    const safeR = Number.isFinite(inR) ? inR : 0;
    const monoIn = 0.5 * (safeL + safeR);

    pool[this.#idx0] = flushDenormal(h0 + safeL * 0.7 + monoIn * 0.3);
    pool[o1 + this.#idx1] = flushDenormal(h1 + safeR * 0.7 + monoIn * 0.3);
    pool[o2 + this.#idx2] = flushDenormal(h2 + safeR * 0.65 + monoIn * 0.35);
    pool[o3 + this.#idx3] = flushDenormal(h3 + safeL * 0.65 + monoIn * 0.35);

    this.#idx0 = this.#idx0 + 1 >= this.#d0 ? 0 : this.#idx0 + 1;
    this.#idx1 = this.#idx1 + 1 >= this.#d1 ? 0 : this.#idx1 + 1;
    this.#idx2 = this.#idx2 + 1 >= this.#d2 ? 0 : this.#idx2 + 1;
    this.#idx3 = this.#idx3 + 1 >= this.#d3 ? 0 : this.#idx3 + 1;

    const wet = this.#wet;
    this.#tailActive =
      wet > 1e-6 || this.#lp0 !== 0 || this.#lp1 !== 0 || this.#lp2 !== 0 || this.#lp3 !== 0;
    const dryGain = 1 - 0.35 * wet;
    const shimmer = this.#metallic > 0 ? 0.14 * this.#metallic * (r0 - r1 + r2 - r3) : 0;
    if (mono) {
      const wetMono = (r0 + r1 + r2 + r3) * (0.5 * Math.SQRT1_2) + shimmer * 0.5;
      const out = flushDenormal(Math.tanh(monoIn * dryGain + wetMono * wet));
      this.outL = out;
      this.outR = out;
    } else {
      const wetL = (r0 + r2) * 0.5 + shimmer;
      const wetR = (r1 + r3) * 0.5 - shimmer;
      this.outL = flushDenormal(Math.tanh(safeL * dryGain + wetL * wet));
      this.outR = flushDenormal(Math.tanh(safeR * dryGain + wetR * wet));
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
    if (!left || !Number.isFinite(n) || n <= 0) return;
    const count = Math.min(Math.floor(n), left.length, right ? right.length : left.length);
    if (count <= 0) return;

    this.#updateDecayTargets(caveDepth, slapback, metallic);
    const targetWet = clamp01(wetMix);

    // Fast bypass when completely dry and delay energy has settled below denormal floor.
    if (targetWet <= 1e-6 && this.#wet <= 1e-6) {
      if (this.#tailActive) this.reset();
      return;
    }

    const wasm = this.#wasm;
    if (wasm) {
      const memF32 = wasm.memF32;
      const hasRight = right !== null ? 1 : 0;
      const monoFlag = mono ? 1 : 0;
      if (
        count === 128 &&
        left.length === 128 &&
        (right === null || right.length === 128) &&
        this.#q128L !== null &&
        this.#q128R !== null
      ) {
        memF32.set(left, REVERB_WASM_LEFT_F32_OFFSET);
        if (right !== null) memF32.set(right, REVERB_WASM_RIGHT_F32_OFFSET);
        wasm.processBlock(128, hasRight, targetWet, monoFlag);
        left.set(this.#q128L);
        if (right !== null) right.set(this.#q128R);
      } else {
        let off = 0;
        while (off < count) {
          const chunk = Math.min(REVERB_WASM_CHUNK_FRAMES, count - off);
          if (right !== null) {
            for (let k = 0; k < chunk; k++) {
              memF32[REVERB_WASM_LEFT_F32_OFFSET + k] = left[off + k] ?? 0;
              memF32[REVERB_WASM_RIGHT_F32_OFFSET + k] = right[off + k] ?? 0;
            }
          } else {
            for (let k = 0; k < chunk; k++) {
              memF32[REVERB_WASM_LEFT_F32_OFFSET + k] = left[off + k] ?? 0;
            }
          }
          wasm.processBlock(chunk, hasRight, targetWet, monoFlag);
          if (right !== null) {
            for (let k = 0; k < chunk; k++) {
              left[off + k] = memF32[REVERB_WASM_LEFT_F32_OFFSET + k] ?? 0;
              right[off + k] = memF32[REVERB_WASM_RIGHT_F32_OFFSET + k] ?? 0;
            }
          } else {
            for (let k = 0; k < chunk; k++) {
              left[off + k] = memF32[REVERB_WASM_LEFT_F32_OFFSET + k] ?? 0;
            }
          }
          off += chunk;
        }
      }
      this.#wet = wasm.memF64[REVERB_WASM_STATE_F64_OFFSET + 2] ?? 0;
      this.#tailActive = (wasm.memI32[REVERB_WASM_TAIL_ACTIVE_I32_OFFSET] ?? 0) !== 0;
      return;
    }

    for (let i = 0; i < count; i++) {
      if (targetWet <= 1e-6 && this.#wet <= 1e-6) {
        if (this.#tailActive) this.reset();
        const safeL = Number.isFinite(left[i]) ? (left[i] ?? 0) : 0;
        const safeR = right ? (Number.isFinite(right[i]) ? (right[i] ?? 0) : 0) : safeL;
        if (mono) {
          const out = flushDenormal(Math.tanh(0.5 * (safeL + safeR)));
          left[i] = out;
          if (right) right[i] = out;
        } else {
          left[i] = flushDenormal(Math.tanh(safeL));
          if (right) right[i] = flushDenormal(Math.tanh(safeR));
        }
        continue;
      }
      const inL = left[i] ?? 0;
      const inR = right ? (right[i] ?? 0) : inL;
      this.#stepSample(inL, inR, targetWet, mono);
      left[i] = this.outL;
      if (right) right[i] = this.outR;
    }
    if (targetWet <= 1e-6 && this.#wet <= 1e-6 && this.#tailActive) {
      this.reset();
    }
  }
}
