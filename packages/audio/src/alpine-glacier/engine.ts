// Zero-allocation deterministic stereo DSP for `AlpineGlacierProcessor`
// (`arcward-alpine-glacier`, consolidated onto shared Fixed-Width v128 SIMD `noise-svf-simd`).
import { nextXorshift32 } from '../dsp-wasm/dsp-shared.ts';
import {
  ALPINE_GLACIER_MAX_RIVULETS,
  type AlpineGlacierSample,
  type AlpineGlacierSampleInput,
  type AlpineGlacierStats,
  type AlpineGlacierTargets,
  computeAlpineGlacierTargets,
  emptyAlpineGlacierSample,
  mergeAlpineGlacierSample,
} from './types.ts';
import {
  ALPINE_GLACIER_WASM_MAX_FRAMES,
  createAlpineGlacierNsvf,
  isAlpineGlacierTsFallbackForced,
  type NoiseSvfSimdInstance,
  NSVF_AUX_ACTIVE,
  NSVF_AUX_DECAY,
  NSVF_AUX_ENV,
  NSVF_AUX_INC,
  NSVF_AUX_PANL,
  NSVF_AUX_PANR,
  NSVF_AUX_PHASE,
  NSVF_AUX_SWEEP,
  NSVF_AUX_TARGET,
  NSVF_F32_CEIL,
  NSVF_F32_ENV4,
  NSVF_F32_KNEE,
  NSVF_F32_MASTER_ALPHA,
  NSVF_F32_MASTER_ENV,
  NSVF_F32_MASTER_TGT,
  NSVF_F32_PEAK,
  NSVF_I32_AUX_QUADS,
  NSVF_I32_CASCADE2,
  NSVF_I32_MONO,
  noiseSvfSimdLoader,
  runNoiseSvfSimdTs,
} from './wasm/runtime.ts';

const DEZIPPER_TAU_S = 0.045;
const SILENCE_EPS = 1e-6;
const SOFT_KNEE_START = 0.68;
const SOFT_KNEE_CEIL = 0.92;

export class AlpineGlacierEngine {
  readonly #sampleRate: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #sample: AlpineGlacierSample;
  #targets: AlpineGlacierTargets;
  readonly #nsvf: NoiseSvfSimdInstance;

  #rng: number;
  #blocks = 0;
  #calvingCount = 0;
  #strainCountdown = 0;
  #calveCountdown = 0;
  #rivCountdown = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<AlpineGlacierSampleInput> | null) {
    const sr = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? sampleRate : 48_000;
    this.#sampleRate = sr;
    this.#invSr = 1 / sr;
    this.#smoothAlpha = 1 - Math.exp(-1 / (DEZIPPER_TAU_S * sr));
    this.#sample = mergeAlpineGlacierSample(emptyAlpineGlacierSample(), initialSample);
    this.#targets = computeAlpineGlacierTargets(this.#sample);
    const seed = (this.#sample.seed >>> 0 || 0x5f37_59df) >>> 0;
    this.#rng = seed;
    this.#nsvf = createAlpineGlacierNsvf(seed);
    this.reset();
  }

  get sampleRate(): number {
    return this.#sampleRate;
  }

  get sample(): Readonly<AlpineGlacierSample> {
    return this.#sample;
  }

  get targets(): Readonly<AlpineGlacierTargets> {
    return this.#targets;
  }

  get usesWasm(): boolean {
    return (
      !isAlpineGlacierTsFallbackForced() &&
      noiseSvfSimdLoader.isAvailable() &&
      this.#nsvf.views !== null
    );
  }

  setSample(patch: Readonly<AlpineGlacierSampleInput> | null | undefined): AlpineGlacierTargets {
    const prevSeed = this.#sample.seed;
    mergeAlpineGlacierSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = (this.#sample.seed >>> 0 || 0x5f37_59df) >>> 0;
      this.#nsvf.reset(this.#rng);
      this.#initKernel();
    }
    this.#targets = computeAlpineGlacierTargets(this.#sample);
    this.#syncTargets();
    return this.#targets;
  }

  /** Deterministically triggers a distant ice-shelf calving crack + muffled bass rumble tail. */
  triggerCalving(strength = 0.85, pan = 0): void {
    const s = Number.isFinite(strength) ? Math.max(0.05, Math.min(1, strength)) : 0.85;
    const p = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
    const angle = (p + 1) * (Math.PI * 0.25);
    const pL = Math.cos(angle);
    const pR = Math.sin(angle);

    const nsvf = this.#nsvf;
    const i32 = nsvf.i32;
    const f32 = nsvf.f32;
    // Calving rumble on Band 3
    f32[NSVF_F32_ENV4 + 3] = Math.min(1, Math.max(f32[NSVF_F32_ENV4 + 3] ?? 0, 0.72 * s));
    nsvf.configureBand1(3, this.#sampleRate, {
      cutoffHz: 75,
      q: 0.9,
      lpW: 1.0,
      targetEnv: 0,
      alpha: 1 - Math.exp(-1 / (0.65 * this.#sampleRate)),
      panL: pL * 0.55,
      panR: pR * 0.55,
    });
    // Sharp calving crack on Aux 7
    i32[NSVF_AUX_ACTIVE + 7] = -1;
    f32[NSVF_AUX_PHASE + 7] = 0;
    f32[NSVF_AUX_INC + 7] = 1_350 * this.#invSr;
    f32[NSVF_AUX_SWEEP + 7] = 0.996;
    f32[NSVF_AUX_ENV + 7] = 0.35 * s;
    f32[NSVF_AUX_DECAY + 7] = Math.exp(-1 / (0.045 * this.#sampleRate));
    f32[NSVF_AUX_TARGET + 7] = -1;
    f32[NSVF_AUX_PANL + 7] = pL;
    f32[NSVF_AUX_PANR + 7] = pR;
    this.#calvingCount++;
  }

  reset(): void {
    const seed = (this.#sample.seed >>> 0 || 0x5f37_59df) >>> 0;
    this.#rng = seed;
    this.#blocks = 0;
    this.#calvingCount = 0;
    this.#strainCountdown = Math.round(this.#sampleRate * 0.12);
    this.#calveCountdown = Math.round(this.#sampleRate * 0.16);
    this.#rivCountdown = Math.round(this.#sampleRate * 0.06);
    this.#peakAbs = 0;
    this.#nsvf.reset(seed);
    this.#initKernel();
    this.#syncTargets();
  }

  #initKernel(): void {
    const nsvf = this.#nsvf;
    nsvf.i32[NSVF_I32_CASCADE2] = 0;
    nsvf.i32[NSVF_I32_AUX_QUADS] = 2; // 0..3 rivulets, 4..5 creak, 6 strain, 7 calving crack
    nsvf.f32[NSVF_F32_KNEE] = SOFT_KNEE_START;
    nsvf.f32[NSVF_F32_CEIL] = SOFT_KNEE_CEIL;
    nsvf.f32[NSVF_F32_MASTER_ENV] = 0;
    nsvf.f32[NSVF_F32_MASTER_ALPHA] = this.#smoothAlpha;

    // Continuous sub-ice creak bass partials (aux 4..5)
    for (let c = 4; c <= 5; c++) {
      nsvf.i32[NSVF_AUX_ACTIVE + c] = -1;
      nsvf.f32[NSVF_AUX_SWEEP + c] = 1.0;
      nsvf.f32[NSVF_AUX_ENV + c] = 0;
      nsvf.f32[NSVF_AUX_DECAY + c] = this.#smoothAlpha;
    }
    nsvf.f32[NSVF_AUX_PHASE + 5] = 0.175;
    nsvf.f32[NSVF_AUX_PANL + 4] = 0.85;
    nsvf.f32[NSVF_AUX_PANR + 4] = 0.55;
    nsvf.f32[NSVF_AUX_PANL + 5] = 0.55;
    nsvf.f32[NSVF_AUX_PANR + 5] = 0.85;
  }

  #syncTargets(): void {
    const t = this.#targets;
    const a = this.#smoothAlpha;
    const nsvf = this.#nsvf;
    const active = t.active;
    const reduced = t.reducedMotion;

    nsvf.i32[NSVF_I32_MONO] = t.monoAudio ? 1 : 0;
    nsvf.f32[NSVF_F32_MASTER_TGT] = active ? t.masterGain : 0;

    // Band 0 & 1: Spindrift crystalline hiss L/R
    const spinLvl = active ? t.spindriftHiss * 0.28 : 0;
    const lfoDepth = reduced ? 0.08 : 0.32;
    nsvf.configureBand1(0, this.#sampleRate, {
      cutoffHz: 2_900,
      q: 1.1,
      hpW: 0.7,
      bpW: 0.3,
      targetEnv: spinLvl,
      alpha: a,
      panL: 1.0,
      panR: 0.25,
      lfoHz: 0.22,
      lfoDepth,
    });
    nsvf.configureBand1(1, this.#sampleRate, {
      cutoffHz: 3_150,
      q: 1.1,
      hpW: 0.7,
      bpW: 0.3,
      targetEnv: spinLvl,
      alpha: a,
      panL: 0.25,
      panR: 1.0,
      lfoHz: 0.29,
      lfoDepth,
    });

    // Band 2: Sub-ice deep groan rumble
    nsvf.configureBand1(2, this.#sampleRate, {
      cutoffHz: 95,
      q: 1.2,
      lpW: 1.0,
      targetEnv: active ? t.subIceCreak * 0.32 : 0,
      alpha: a,
      panL: 0.8,
      panR: 0.8,
    });

    // Aux 4..5: Sub-ice creak harmonic bed
    const creakLvl = active ? t.subIceCreak * 0.14 : 0;
    nsvf.f32[NSVF_AUX_INC + 4] = 56 * this.#invSr;
    nsvf.f32[NSVF_AUX_TARGET + 4] = creakLvl;
    nsvf.f32[NSVF_AUX_INC + 5] = 61 * this.#invSr;
    nsvf.f32[NSVF_AUX_TARGET + 5] = creakLvl * 0.9;
  }

  stats(): AlpineGlacierStats {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let activeRivulets = 0;
    for (let i = 0; i < ALPINE_GLACIER_MAX_RIVULETS; i++) {
      if ((i32[NSVF_AUX_ACTIVE + i] ?? 0) !== 0) activeRivulets++;
    }
    return {
      blocks: this.#blocks,
      calvingCount: this.#calvingCount,
      activeRivulets,
      spindriftEnv: f32[NSVF_F32_ENV4] ?? 0,
      creakEnv: f32[NSVF_AUX_ENV + 4] ?? 0,
      peakAbs: this.#peakAbs,
    };
  }

  #nextUniform(): number {
    this.#rng = nextXorshift32(this.#rng);
    return (this.#rng >>> 0) / 0x1_0000_0000;
  }

  #spawnRivulet(): void {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let slot = -1;
    let lowest = 2;
    for (let i = 0; i < ALPINE_GLACIER_MAX_RIVULETS; i++) {
      if ((i32[NSVF_AUX_ACTIVE + i] ?? 0) === 0) {
        slot = i;
        break;
      }
      const env = f32[NSVF_AUX_ENV + i] ?? 0;
      if (env < lowest) {
        lowest = env;
        slot = i;
      }
    }
    if (slot < 0) return;

    const u0 = this.#nextUniform();
    const u1 = this.#nextUniform();
    const u2 = this.#nextUniform();
    const freqHz = 780 + u0 * 1_850;
    const durS = 0.032 + u1 * 0.048;
    const pan = (u2 * 2 - 1) * 0.85;
    const angle = (pan + 1) * (Math.PI * 0.25);

    i32[NSVF_AUX_ACTIVE + slot] = -1;
    f32[NSVF_AUX_PHASE + slot] = 0;
    f32[NSVF_AUX_INC + slot] = freqHz * this.#invSr;
    f32[NSVF_AUX_SWEEP + slot] = 1.0001;
    f32[NSVF_AUX_ENV + slot] = 0.085 * (0.4 + 0.6 * this.#targets.meltRivulet);
    f32[NSVF_AUX_DECAY + slot] = Math.exp(-5.0 / (durS * this.#sampleRate));
    f32[NSVF_AUX_TARGET + slot] = -1;
    f32[NSVF_AUX_PANL + slot] = Math.cos(angle);
    f32[NSVF_AUX_PANR + slot] = Math.sin(angle);
  }

  renderBlock(outL: Float32Array, outR: Float32Array): void {
    const n = Math.min(outL.length, outR.length);
    this.#blocks++;
    if (n <= 0) return;

    const t = this.#targets;
    const nsvf = this.#nsvf;
    const i32 = nsvf.i32;
    const f32 = nsvf.f32;

    let anyAux = false;
    for (let s = 0; s < ALPINE_GLACIER_MAX_RIVULETS; s++) {
      if ((i32[NSVF_AUX_ACTIVE + s] ?? 0) !== 0) {
        anyAux = true;
        break;
      }
    }
    if ((i32[NSVF_AUX_ACTIVE + 6] ?? 0) !== 0 || (i32[NSVF_AUX_ACTIVE + 7] ?? 0) !== 0) {
      anyAux = true;
    }

    if (
      !t.active &&
      !anyAux &&
      (f32[NSVF_F32_ENV4] ?? 0) < SILENCE_EPS &&
      (f32[NSVF_F32_ENV4 + 2] ?? 0) < SILENCE_EPS &&
      (f32[NSVF_F32_ENV4 + 3] ?? 0) < SILENCE_EPS &&
      (f32[NSVF_AUX_ENV + 4] ?? 0) < SILENCE_EPS &&
      (f32[NSVF_F32_MASTER_ENV] ?? 0) < SILENCE_EPS
    ) {
      outL.fill(0, 0, n);
      outR.fill(0, 0, n);
      for (let k = 0; k < 4; k++) f32[NSVF_F32_ENV4 + k] = 0;
      f32[NSVF_AUX_ENV + 4] = 0;
      f32[NSVF_AUX_ENV + 5] = 0;
      f32[NSVF_F32_MASTER_ENV] = 0;
      return;
    }

    const forceTs = isAlpineGlacierTsFallbackForced() || !this.usesWasm;
    let offset = 0;
    while (offset < n) {
      const chunk = Math.min(ALPINE_GLACIER_WASM_MAX_FRAMES, n - offset);
      if (t.active) {
        if (t.subIceCreak > 0.05) {
          this.#strainCountdown -= chunk;
          if (this.#strainCountdown <= 0) {
            const u0 = this.#nextUniform();
            const u1 = this.#nextUniform();
            i32[NSVF_AUX_ACTIVE + 6] = -1;
            f32[NSVF_AUX_PHASE + 6] = 0;
            f32[NSVF_AUX_INC + 6] = (84 + u0 * 96) * this.#invSr;
            f32[NSVF_AUX_SWEEP + 6] = 0.99995;
            f32[NSVF_AUX_ENV + 6] = 0.22 * t.subIceCreak;
            f32[NSVF_AUX_DECAY + 6] = Math.exp(-4.5 / ((0.32 + u1 * 0.25) * this.#sampleRate));
            f32[NSVF_AUX_TARGET + 6] = -1;
            f32[NSVF_AUX_PANL + 6] = 0.72;
            f32[NSVF_AUX_PANR + 6] = 0.72;
            this.#strainCountdown = Math.round(this.#sampleRate * (0.45 + u0 * 0.75));
          }
        }
        if (t.calvingRate > 0.05) {
          this.#calveCountdown -= chunk;
          if (this.#calveCountdown <= 0) {
            const u0 = this.#nextUniform();
            const u1 = this.#nextUniform();
            this.triggerCalving(0.45 + 0.55 * t.calvingRate, u0 * 1.7 - 0.85);
            const rateMul = t.reducedMotion ? 0.55 : 1.0;
            this.#calveCountdown = Math.max(
              256,
              Math.round((this.#sampleRate * (0.65 + u1 * 1.1)) / rateMul),
            );
          }
        }
        if (t.meltRivulet > 0.05) {
          this.#rivCountdown -= chunk;
          if (this.#rivCountdown <= 0) {
            this.#spawnRivulet();
            const u0 = this.#nextUniform();
            this.#rivCountdown = Math.max(
              64,
              Math.round(this.#sampleRate * (0.045 + u0 * (0.14 - 0.09 * t.meltRivulet))),
            );
          }
        }
      }

      if (forceTs) {
        runNoiseSvfSimdTs(i32, nsvf.u32, f32, nsvf.outL, nsvf.outR, chunk);
      } else {
        nsvf.renderBlock(chunk);
      }

      const p = f32[NSVF_F32_PEAK] ?? 0;
      if (p > this.#peakAbs) this.#peakAbs = p;

      if (offset === 0 && chunk === 128 && outL.length === 128 && outR.length === 128) {
        outL.set(nsvf.outL128);
        outR.set(nsvf.outR128);
      } else {
        for (let k = 0; k < chunk; k++) {
          outL[offset + k] = nsvf.outL[k] ?? 0;
          outR[offset + k] = nsvf.outR[k] ?? 0;
        }
      }
      offset += chunk;
    }
  }
}
