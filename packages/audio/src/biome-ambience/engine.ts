// Procedural stereo biome soundscape DSP engine (`packages/audio/src/biome-ambience/`),
// consolidated onto shared Fixed-Width v128 SIMD `noise-svf-simd`.
import { FieldCalls } from '../core/field-calls.ts';
import {
  type BiomeAmbienceSample,
  type BiomeAmbienceStats,
  type BiomeAmbienceTargets,
  computeBiomeAmbienceTargets,
  DEFAULT_BIOME_AMBIENCE_SAMPLE,
  emptyBiomeAmbienceSample,
  mergeBiomeAmbienceSample,
  sanitizeBiomeAmbienceSample,
} from './types.ts';
import {
  BIOME_AMBIENCE_KERNEL_MAX_BLOCK,
  createBiomeAmbienceNsvf,
  isBiomeAmbienceTsFallbackForced,
  type NoiseSvfSimdInstance,
  NSVF_AUX_ACTIVE,
  NSVF_AUX_DECAY,
  NSVF_AUX_ENV,
  NSVF_AUX_INC,
  NSVF_AUX_PANL,
  NSVF_AUX_PANR,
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

const LIMITER_KNEE = 0.68;
const LIMITER_CEIL = 0.9;
const CHIRP_SLOT_BASE = 5; // 0..2 axial hum, 3..4 cricket chorus, 5..6 avian chirps

export class BiomeAmbienceEngine {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #smoothAlpha: number;
  readonly #sample: BiomeAmbienceSample;
  readonly #nsvf: NoiseSvfSimdInstance;
  #targets: BiomeAmbienceTargets;

  readonly #calls: FieldCalls;
  #blocks = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<Partial<BiomeAmbienceSample>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#smoothAlpha = 1 - Math.exp(-1 / (0.045 * this.#sampleRate));
    this.#sample = sanitizeBiomeAmbienceSample(initialSample, emptyBiomeAmbienceSample());
    this.#targets = computeBiomeAmbienceTargets(this.#sample);
    const seed = (this.#sample.seed >>> 0 || DEFAULT_BIOME_AMBIENCE_SAMPLE.seed) >>> 0;
    this.#calls = new FieldCalls(this.#sampleRate);
    this.#nsvf = createBiomeAmbienceNsvf(seed);
    this.reset();
  }

  get sampleRate(): number {
    return this.#sampleRate;
  }

  get sample(): Readonly<BiomeAmbienceSample> {
    return this.#sample;
  }

  get targets(): Readonly<BiomeAmbienceTargets> {
    return this.#targets;
  }

  get usesWasm(): boolean {
    return (
      !isBiomeAmbienceTsFallbackForced() &&
      noiseSvfSimdLoader.isAvailable() &&
      this.#nsvf.views !== null
    );
  }

  setSample(
    patch: Readonly<Partial<BiomeAmbienceSample>> | null | undefined,
  ): BiomeAmbienceTargets {
    const prevSeed = this.#sample.seed;
    mergeBiomeAmbienceSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      const seed = (this.#sample.seed >>> 0 || DEFAULT_BIOME_AMBIENCE_SAMPLE.seed) >>> 0;
      this.#calls.reset(seed, true);
      this.#nsvf.reset(seed);
      this.#initKernel();
    }
    this.#targets = computeBiomeAmbienceTargets(this.#sample);
    this.#syncTargets(0);
    return this.#targets;
  }

  reset(): void {
    const seed = (this.#sample.seed >>> 0 || DEFAULT_BIOME_AMBIENCE_SAMPLE.seed) >>> 0;
    this.#calls.reset(seed, true);
    this.#blocks = 0;
    this.#peakAbs = 0;
    this.#nsvf.reset(seed);
    this.#initKernel();
    this.#syncTargets(0);
  }

  #initKernel(): void {
    const nsvf = this.#nsvf;
    nsvf.i32[NSVF_I32_CASCADE2] = 0;
    nsvf.i32[NSVF_I32_AUX_QUADS] = 2; // 0..2 axial hum, 3..4 crickets, 5..6 chirps
    nsvf.f32[NSVF_F32_KNEE] = LIMITER_KNEE;
    nsvf.f32[NSVF_F32_CEIL] = LIMITER_CEIL;
    nsvf.f32[NSVF_F32_MASTER_ENV] = 0;
    nsvf.f32[NSVF_F32_MASTER_ALPHA] = this.#smoothAlpha;

    const invSr = this.#invSampleRate;
    // 0..2: Axial O'Neill hum (72 Hz + 108 Hz fifth + 144 Hz octave)
    const axialFreqs = [72, 108, 144];
    for (let a = 0; a < 3; a++) {
      nsvf.i32[NSVF_AUX_ACTIVE + a] = -1;
      nsvf.f32[NSVF_AUX_INC + a] = (axialFreqs[a] ?? 72) * invSr;
      nsvf.f32[NSVF_AUX_SWEEP + a] = 1.0;
      nsvf.f32[NSVF_AUX_ENV + a] = 0;
      nsvf.f32[NSVF_AUX_DECAY + a] = this.#smoothAlpha;
      nsvf.f32[NSVF_AUX_PANL + a] = a === 1 ? 0.85 : 0.72;
      nsvf.f32[NSVF_AUX_PANR + a] = a === 2 ? 0.85 : 0.72;
    }
    // 3..4: Cricket chorus (alternating callers)
    nsvf.i32[NSVF_AUX_ACTIVE + 3] = -1;
    nsvf.f32[NSVF_AUX_INC + 3] = 2_840 * invSr;
    nsvf.f32[NSVF_AUX_SWEEP + 3] = 1.0;
    nsvf.f32[NSVF_AUX_DECAY + 3] = this.#smoothAlpha;
    nsvf.f32[NSVF_AUX_PANL + 3] = 0.85;
    nsvf.f32[NSVF_AUX_PANR + 3] = 0.5;

    nsvf.i32[NSVF_AUX_ACTIVE + 4] = -1;
    nsvf.f32[NSVF_AUX_INC + 4] = 3_170 * invSr;
    nsvf.f32[NSVF_AUX_SWEEP + 4] = 1.0;
    nsvf.f32[NSVF_AUX_DECAY + 4] = this.#smoothAlpha;
    nsvf.f32[NSVF_AUX_PANL + 4] = 0.5;
    nsvf.f32[NSVF_AUX_PANR + 4] = 0.85;
  }

  #syncTargets(chunk: number): void {
    const t = this.#targets;
    const a = this.#smoothAlpha;
    const nsvf = this.#nsvf;

    nsvf.i32[NSVF_I32_MONO] = t.monoAudio ? 1 : 0;
    nsvf.f32[NSVF_F32_MASTER_TGT] = t.masterGain * t.densityScale;

    // Band 0 & 1: Coastal surf L/R
    const waveDepth = t.reducedMotion ? 0.06 : 0.35;
    const waveRate = t.reducedMotion ? 0.08 : 0.16;
    nsvf.configureBand1(0, this.#sampleRate, {
      cutoffHz: 390,
      q: 0.75,
      lpW: 0.85,
      bpW: 0.15,
      targetEnv: t.coastalSurf * 0.21,
      alpha: a,
      panL: 1.0,
      panR: 0.35,
      pinkMul: 1.0,
      pinkGain: 0.65,
      lfoHz: waveRate,
      lfoDepth: waveDepth,
    });
    nsvf.configureBand1(1, this.#sampleRate, {
      cutoffHz: 420,
      q: 0.75,
      lpW: 0.85,
      bpW: 0.15,
      targetEnv: t.coastalSurf * 0.21,
      alpha: a,
      panL: 0.35,
      panR: 1.0,
      pinkMul: 1.0,
      pinkGain: 0.65,
      lfoHz: waveRate * 1.15,
      lfoDepth: waveDepth,
    });

    // Band 2: Canopy leaf rustle
    nsvf.configureBand1(2, this.#sampleRate, {
      cutoffHz: 890 + t.windNorm * 830,
      q: 0.85,
      bpW: 1.0,
      targetEnv: t.canopyRustle * 0.14,
      alpha: a,
      panL: 0.8,
      panR: 0.72,
      pinkMul: 1.0,
      pinkGain: 0.65,
    });

    // Band 3: Alpine wind
    nsvf.configureBand1(3, this.#sampleRate, {
      cutoffHz: 440 + t.windNorm * 380,
      q: 1.4,
      bpW: 1.0,
      targetEnv: t.alpineWind * 0.16,
      alpha: a,
      panL: 0.75,
      panR: 0.82,
    });

    // Aux 0..2: Axial O'Neill hum
    const f32 = nsvf.f32;
    const axLvl = t.axialHum * 0.058;
    f32[NSVF_AUX_TARGET + 0] = axLvl;
    f32[NSVF_AUX_TARGET + 1] = axLvl * 0.55;
    f32[NSVF_AUX_TARGET + 2] = axLvl * 0.25;

    if (chunk > 0) {
      this.#calls.insects(f32, 3, chunk, t.cricketChorus, t.reducedMotion);
      this.#calls.birds(
        nsvf.i32,
        f32,
        CHIRP_SLOT_BASE,
        chunk,
        t.avianChorus,
        t.reducedMotion,
        1.08,
      );
    }
  }

  /** Renders one stereo audio quantum into `outL`/`outR` with zero allocations. */
  processBlock(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const nsvf = this.#nsvf;
    const i32 = nsvf.i32;
    const f32 = nsvf.f32;
    const t = this.#targets;
    const targetOutScale = t.masterGain * t.densityScale;
    const anyTarget =
      targetOutScale > 0 &&
      (t.coastalSurf > 0 ||
        t.canopyRustle > 0 ||
        t.alpineWind > 0 ||
        t.avianChorus > 0 ||
        t.cricketChorus > 0 ||
        t.axialHum > 0);

    const anyChirpActive =
      (i32[NSVF_AUX_ACTIVE + CHIRP_SLOT_BASE] ?? 0) !== 0 ||
      (i32[NSVF_AUX_ACTIVE + CHIRP_SLOT_BASE + 1] ?? 0) !== 0;
    const anyEnvLive =
      (f32[NSVF_F32_ENV4] ?? 0) > 1e-6 ||
      (f32[NSVF_F32_ENV4 + 2] ?? 0) > 1e-6 ||
      (f32[NSVF_F32_ENV4 + 3] ?? 0) > 1e-6 ||
      (f32[NSVF_AUX_ENV + 0] ?? 0) > 1e-6 ||
      (f32[NSVF_AUX_ENV + 3] ?? 0) > 1e-6 ||
      (f32[NSVF_AUX_ENV + 4] ?? 0) > 1e-6;

    if (!anyTarget && !anyEnvLive && !anyChirpActive) {
      for (let k = 0; k < 4; k++) f32[NSVF_F32_ENV4 + k] = 0;
      for (let s = 0; s < 5; s++) f32[NSVF_AUX_ENV + s] = 0;
      f32[NSVF_F32_MASTER_ENV] = targetOutScale;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    const forceTs = isBiomeAmbienceTsFallbackForced() || !this.usesWasm;
    let offset = 0;
    while (offset < frames) {
      const chunk = Math.min(128, BIOME_AMBIENCE_KERNEL_MAX_BLOCK, frames - offset);
      this.#syncTargets(chunk);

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

  getStats(): BiomeAmbienceStats {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    const activeChirps =
      ((i32[NSVF_AUX_ACTIVE + CHIRP_SLOT_BASE] ?? 0) !== 0 ? 1 : 0) +
      ((i32[NSVF_AUX_ACTIVE + CHIRP_SLOT_BASE + 1] ?? 0) !== 0 ? 1 : 0);
    return {
      blocks: this.#blocks,
      activeChirps,
      coastalEnv: f32[NSVF_F32_ENV4] ?? 0,
      canopyEnv: f32[NSVF_F32_ENV4 + 2] ?? 0,
      alpineEnv: f32[NSVF_F32_ENV4 + 3] ?? 0,
      axialEnv: f32[NSVF_AUX_ENV] ?? 0,
      peakAbs: this.#peakAbs,
    };
  }
}
