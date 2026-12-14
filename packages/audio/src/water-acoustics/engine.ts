// Zero-asset, zero-allocation stereo procedural Underwater Hydrophone, Bubble Percolation
// & Waterfall Cascade Synthesizer backed by shared `dsp-wasm/noise-svf-simd`.
import { flushDenormal, nextXorshift32, onePoleAlpha } from '../dsp-wasm/dsp-shared.ts';
import {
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
} from '../dsp-wasm/noise-svf-simd/index.ts';
import {
  computeWaterAcousticsTargets,
  emptyWaterAcousticsSample,
  mergeWaterAcousticsSample,
  sanitizeWaterAcousticsSample,
  type WaterAcousticsSample,
  type WaterAcousticsStats,
  type WaterAcousticsTargets,
} from './types.ts';
import { createWaterAcousticsSimdKernel, WATER_ACOUSTICS_WASM_MAX_FRAMES } from './wasm/index.ts';

const MAX_BUBBLES = 3;

export class WaterAcousticsEngine {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #rampAlpha: number;
  readonly #sample: WaterAcousticsSample;
  readonly #k: NoiseSvfSimdInstance;
  #targets: WaterAcousticsTargets;

  #rngState: number;
  #blocks = 0;
  #peakAbs = 0;
  #hydroEnv = 0;
  #waveLapEnv = 0;
  #cascadeEnv = 0;
  #masterEnv = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<Partial<WaterAcousticsSample>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#rampAlpha = onePoleAlpha(this.#sampleRate, 0.045);
    this.#sample = sanitizeWaterAcousticsSample(initialSample, emptyWaterAcousticsSample());
    this.#targets = computeWaterAcousticsTargets(this.#sample);
    this.#rngState = this.#sample.seed >>> 0 || 1;
    this.#k = createWaterAcousticsSimdKernel(this.#rngState);
    this.#configureKernel();
  }

  #configureKernel(): void {
    const k = this.#k;
    k.i32[NSVF_I32_CASCADE2] = 0;
    k.i32[NSVF_I32_AUX_QUADS] = 1;
    k.f32[NSVF_F32_KNEE] = 0.68;
    k.f32[NSVF_F32_CEIL] = 0.9;
    k.f32[NSVF_F32_MASTER_ENV] = this.#masterEnv;
    k.f32[NSVF_F32_MASTER_ALPHA] = this.#rampAlpha;
  }

  get sample(): Readonly<WaterAcousticsSample> {
    return this.#sample;
  }

  get targets(): Readonly<WaterAcousticsTargets> {
    return this.#targets;
  }

  setSample(
    patch: Readonly<Partial<WaterAcousticsSample>> | null | undefined,
  ): WaterAcousticsTargets {
    const prevSeed = this.#sample.seed;
    mergeWaterAcousticsSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rngState = this.#sample.seed >>> 0 || 1;
      this.#k.reset(this.#rngState);
      this.#configureKernel();
    }
    this.#targets = computeWaterAcousticsTargets(this.#sample);
    return this.#targets;
  }

  reset(): void {
    this.#rngState = this.#sample.seed >>> 0 || 1;
    this.#peakAbs = 0;
    this.#hydroEnv = 0;
    this.#waveLapEnv = 0;
    this.#cascadeEnv = 0;
    this.#masterEnv = 0;
    this.#k.reset(this.#rngState);
    this.#configureKernel();
  }

  #nextUnit(): number {
    this.#rngState = nextXorshift32(this.#rngState);
    return this.#rngState / 4_294_967_296;
  }

  processBlock(outL: Float32Array, outR: Float32Array): void {
    if (!(outL instanceof Float32Array) || !(outR instanceof Float32Array)) return;
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const t = this.#targets;
    const k = this.#k;
    const anyTarget =
      t.masterGain > 1e-4 &&
      (t.hydrophoneRumble > 0 ||
        t.bubbleRate > 0 ||
        t.whaleCall > 0 ||
        t.waveLap > 0 ||
        t.cascadeHiss > 0);

    let anyEventActive = false;
    for (let s = 0; s < 4; s++) {
      if ((k.i32[NSVF_AUX_ACTIVE + s] ?? 0) !== 0) {
        anyEventActive = true;
        break;
      }
    }
    const anyEnvLive =
      this.#hydroEnv > 1e-6 ||
      this.#waveLapEnv > 1e-6 ||
      this.#cascadeEnv > 1e-6 ||
      this.#masterEnv > 1e-6 ||
      anyEventActive;

    if (!anyTarget && !anyEnvLive) {
      this.#hydroEnv = 0;
      this.#waveLapEnv = 0;
      this.#cascadeEnv = 0;
      this.#masterEnv = 0;
      k.f32[NSVF_F32_MASTER_ENV] = 0;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    const alpha = this.#rampAlpha;
    const targetMaster = anyTarget ? t.masterGain * 0.65 : 0;
    const reduced = t.reducedMotion;
    const cascadeFc = 1_450 + t.cascadeHiss * 1_650;

    k.i32[NSVF_I32_MONO] = t.monoAudio ? 1 : 0;
    k.f32[NSVF_F32_MASTER_TGT] = targetMaster;
    k.f32[NSVF_F32_MASTER_ALPHA] = alpha;

    for (let offset = 0; offset < frames; offset += WATER_ACOUSTICS_WASM_MAX_FRAMES) {
      const chunk = Math.min(WATER_ACOUSTICS_WASM_MAX_FRAMES, frames - offset);
      const blockAlpha = 1 - (1 - alpha) ** chunk;
      this.#cascadeEnv += ((anyTarget ? t.cascadeHiss : 0) - this.#cascadeEnv) * blockAlpha;
      if (!anyTarget && this.#cascadeEnv < 1e-6) this.#cascadeEnv = 0;

      // Stochastic underwater bubble & whale sub-call triggering scaled cleanly by chunk length.
      if (anyTarget && t.bubbleRate > 0.02) {
        const prob = Math.min(0.95, t.bubbleRate * (chunk / this.#sampleRate) * 7.5);
        if (this.#nextUnit() < prob) {
          for (let b = 0; b < MAX_BUBBLES; b++) {
            if ((k.i32[NSVF_AUX_ACTIVE + b] ?? 0) === 0) {
              const baseHz = 360 + this.#nextUnit() * 680;
              const pan = t.monoAudio ? 0 : (this.#nextUnit() * 2 - 1) * 0.65;
              const angle = (pan + 1) * (Math.PI * 0.25);
              const amp = 0.09 + this.#nextUnit() * 0.1;
              k.i32[NSVF_AUX_ACTIVE + b] = -1;
              k.f32[NSVF_AUX_PHASE + b] = 0;
              k.f32[NSVF_AUX_INC + b] = baseHz * this.#invSampleRate;
              k.f32[NSVF_AUX_SWEEP + b] = 1.00018;
              k.f32[NSVF_AUX_ENV + b] = amp;
              k.f32[NSVF_AUX_DECAY + b] = Math.exp(-this.#invSampleRate / 0.055);
              k.f32[NSVF_AUX_TARGET + b] = -1;
              k.f32[NSVF_AUX_PANL + b] = Math.cos(angle);
              k.f32[NSVF_AUX_PANR + b] = Math.sin(angle);
              break;
            }
          }
        }
      }
      if (anyTarget && t.whaleCall > 0.05 && (k.i32[NSVF_AUX_ACTIVE + 3] ?? 0) === 0) {
        const wProb = Math.min(0.6, t.whaleCall * (chunk / this.#sampleRate) * 0.45);
        if (this.#nextUnit() < wProb) {
          const baseHz = 95 + this.#nextUnit() * 55;
          const pan = t.monoAudio ? 0 : (this.#nextUnit() * 2 - 1) * 0.45;
          const angle = (pan + 1) * (Math.PI * 0.25);
          const amp = (0.1 + 0.08 * t.whaleCall) * (reduced ? 0.65 : 1);
          k.i32[NSVF_AUX_ACTIVE + 3] = -1;
          k.f32[NSVF_AUX_PHASE + 3] = 0;
          k.f32[NSVF_AUX_INC + 3] = baseHz * this.#invSampleRate;
          k.f32[NSVF_AUX_SWEEP + 3] = 0.999985;
          k.f32[NSVF_AUX_ENV + 3] = amp;
          k.f32[NSVF_AUX_DECAY + 3] = Math.exp(-this.#invSampleRate / 0.65);
          k.f32[NSVF_AUX_TARGET + 3] = -1;
          k.f32[NSVF_AUX_PANL + 3] = Math.cos(angle);
          k.f32[NSVF_AUX_PANR + 3] = Math.sin(angle);
        }
      }

      k.configureBand1(0, this.#sampleRate, {
        cutoffHz: 165,
        q: 0.8,
        lpW: 1,
        targetEnv: anyTarget ? t.hydrophoneRumble : 0,
        alpha,
        panL: 1,
        panR: 0,
        pinkMul: 0.9,
        pinkGain: 0.1,
        lfoHz: reduced ? 0 : 0.18,
        lfoDepth: reduced ? 0 : 0.25,
      });
      k.configureBand1(1, this.#sampleRate, {
        cutoffHz: 165,
        q: 0.8,
        lpW: 1,
        targetEnv: anyTarget ? t.hydrophoneRumble : 0,
        alpha,
        panL: 0,
        panR: 1,
        pinkMul: 0.9,
        pinkGain: 0.1,
        lfoHz: reduced ? 0 : 0.23,
        lfoDepth: reduced ? 0 : 0.25,
      });
      k.configureBand1(2, this.#sampleRate, {
        cutoffHz: 620,
        q: 0.72,
        lpW: 1,
        targetEnv: anyTarget ? t.waveLap : 0,
        alpha,
        panL: 1,
        panR: 0,
        lfoHz: reduced ? 0 : 0.21,
        lfoDepth: reduced ? 0 : 0.45,
      });
      k.configureBand1(3, this.#sampleRate, {
        cutoffHz: 620,
        q: 0.72,
        lpW: 1,
        targetEnv: anyTarget ? t.waveLap : 0,
        alpha,
        panL: 0,
        panR: 1,
        lfoHz: reduced ? 0 : 0.15,
        lfoDepth: reduced ? 0 : 0.45,
      });

      k.configureBand2(0, this.#sampleRate, {
        cutoffHz: cascadeFc,
        q: 1.35,
        bpW: 0.75,
        hpW: 0.25,
        gain: this.#cascadeEnv,
        panL: 1,
        panR: 0,
      });
      k.configureBand2(1, this.#sampleRate, {
        cutoffHz: cascadeFc,
        q: 1.35,
        bpW: 0.75,
        hpW: 0.25,
        gain: this.#cascadeEnv,
        panL: 0,
        panR: 1,
      });

      k.renderBlock(chunk);
      outL.set(k.outL.subarray(0, chunk), offset);
      outR.set(k.outR.subarray(0, chunk), offset);
      const bPeak = k.f32[NSVF_F32_PEAK] ?? 0;
      if (bPeak > this.#peakAbs) this.#peakAbs = bPeak;
    }

    this.#hydroEnv = flushDenormal(
      (k.f32[NSVF_F32_ENV4] ?? 0) < 1e-6 && !anyTarget ? 0 : (k.f32[NSVF_F32_ENV4] ?? 0),
    );
    this.#waveLapEnv = flushDenormal(
      (k.f32[NSVF_F32_ENV4 + 2] ?? 0) < 1e-6 && !anyTarget ? 0 : (k.f32[NSVF_F32_ENV4 + 2] ?? 0),
    );
    this.#masterEnv = flushDenormal(
      (k.f32[NSVF_F32_MASTER_ENV] ?? 0) < 1e-6 && targetMaster === 0
        ? 0
        : (k.f32[NSVF_F32_MASTER_ENV] ?? 0),
    );
    k.f32[NSVF_F32_MASTER_ENV] = this.#masterEnv;
  }

  getStats(): WaterAcousticsStats {
    let activeBubbles = 0;
    for (let i = 0; i < MAX_BUBBLES; i++) {
      if ((this.#k.i32[NSVF_AUX_ACTIVE + i] ?? 0) !== 0) activeBubbles++;
    }
    return {
      blocks: this.#blocks,
      activeBubbles,
      whaleActive: (this.#k.i32[NSVF_AUX_ACTIVE + 3] ?? 0) !== 0,
      hydrophoneEnv: this.#hydroEnv,
      cascadeEnv: this.#cascadeEnv,
      peakAbs: this.#peakAbs,
    };
  }
}
