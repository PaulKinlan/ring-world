// Zero-asset, zero-allocation stereo procedural Hydrofoil Water-Skim, Foil Hum &
// Rim-Cascade Spray Synthesizer backed by shared `dsp-wasm/noise-svf-simd`.
import { flushDenormal, onePoleAlpha } from '../dsp-wasm/dsp-shared.ts';
import {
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
} from '../dsp-wasm/noise-svf-simd/index.ts';
import {
  computeHydroSkimmerTargets,
  describeHydroSkimmerCue,
  emptyHydroSkimmerSample,
  type HydroSkimmerCaptionCue,
  type HydroSkimmerSample,
  type HydroSkimmerStats,
  type HydroSkimmerTargets,
  mergeHydroSkimmerSample,
  sanitizeHydroSkimmerSample,
} from './types.ts';
import { createHydroSkimmerSimdKernel, HYDRO_SKIMMER_WASM_MAX_FRAMES } from './wasm/index.ts';

export class HydroSkimmerSynth {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #rampAlpha: number;
  readonly #sample: HydroSkimmerSample;
  readonly #k: NoiseSvfSimdInstance;
  #targets: HydroSkimmerTargets;

  #blocks = 0;
  #peakAbs = 0;
  #lastUsedWasm = false;
  #hullEnv = 0;
  #foilEnv = 0;
  #sprayEnv = 0;
  #windEnv = 0;
  #masterEnv = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<Partial<HydroSkimmerSample>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' &&
      Number.isFinite(sampleRate) &&
      sampleRate >= 8_000 &&
      sampleRate <= 384_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#rampAlpha = onePoleAlpha(this.#sampleRate, 0.045);
    this.#sample = sanitizeHydroSkimmerSample(initialSample, emptyHydroSkimmerSample());
    this.#targets = computeHydroSkimmerTargets(this.#sample);
    this.#k = createHydroSkimmerSimdKernel(this.#sample.seed);
    this.#configureKernel();
  }

  #configureKernel(): void {
    const k = this.#k;
    k.i32[NSVF_I32_CASCADE2] = 0;
    k.i32[NSVF_I32_AUX_QUADS] = 1;
    k.f32[NSVF_F32_KNEE] = 0.68;
    k.f32[NSVF_F32_CEIL] = 0.92;
    k.f32[NSVF_F32_MASTER_ENV] = this.#masterEnv;
    k.f32[NSVF_F32_MASTER_ALPHA] = this.#rampAlpha;
    for (let s = 0; s < 4; s++) {
      k.i32[NSVF_AUX_ACTIVE + s] = -1;
      k.f32[NSVF_AUX_SWEEP + s] = 1;
    }
  }

  get sample(): Readonly<HydroSkimmerSample> {
    return this.#sample;
  }

  get targets(): Readonly<HydroSkimmerTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<Partial<HydroSkimmerSample>> | null | undefined): HydroSkimmerTargets {
    const prevSeed = this.#sample.seed;
    mergeHydroSkimmerSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#k.reset(this.#sample.seed);
      this.#configureKernel();
    }
    this.#targets = computeHydroSkimmerTargets(this.#sample);
    return this.#targets;
  }

  getCaptionCue(): HydroSkimmerCaptionCue | null {
    return describeHydroSkimmerCue(this.#sample);
  }

  reset(): void {
    this.#peakAbs = 0;
    this.#hullEnv = 0;
    this.#foilEnv = 0;
    this.#sprayEnv = 0;
    this.#windEnv = 0;
    this.#masterEnv = 0;
    this.#k.reset(this.#sample.seed);
    this.#configureKernel();
  }

  processBlock(outL: Float32Array, outR: Float32Array): void {
    if (!(outL instanceof Float32Array) || !(outR instanceof Float32Array)) return;
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;
    this.#lastUsedWasm = this.#k.usingWasm;

    const t = this.#targets;
    const anyTarget =
      t.active &&
      t.masterGain > 1e-4 &&
      (t.hullWash > 0 || t.foilHum > 0 || t.cascadeSpray > 0 || t.windRush > 0);
    const anyEnvLive =
      this.#hullEnv > 1e-6 ||
      this.#foilEnv > 1e-6 ||
      this.#sprayEnv > 1e-6 ||
      this.#windEnv > 1e-6 ||
      this.#masterEnv > 1e-6;

    if (!anyTarget && !anyEnvLive) {
      this.#hullEnv = 0;
      this.#foilEnv = 0;
      this.#sprayEnv = 0;
      this.#windEnv = 0;
      this.#masterEnv = 0;
      this.#k.f32[NSVF_F32_MASTER_ENV] = 0;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    const alpha = this.#rampAlpha;
    const k = this.#k;
    const targetMaster = anyTarget ? t.masterGain * 0.62 : 0;
    const mono = t.monoAudio;
    const panAngle = (mono ? 0 : t.bankPan + 1) * (Math.PI * 0.25);
    const panL = mono ? Math.SQRT1_2 : Math.cos(panAngle);
    const panR = mono ? Math.SQRT1_2 : Math.sin(panAngle);
    const hullLfoL = t.reducedMotion ? 0 : 0.31;
    const hullLfoR = t.reducedMotion ? 0 : 0.43;
    const windHz = 520 + t.windRush * 1_180;

    k.i32[NSVF_I32_MONO] = mono ? 1 : 0;
    k.f32[NSVF_F32_MASTER_TGT] = targetMaster;
    k.f32[NSVF_F32_MASTER_ALPHA] = alpha;

    for (let offset = 0; offset < frames; offset += HYDRO_SKIMMER_WASM_MAX_FRAMES) {
      const chunk = Math.min(HYDRO_SKIMMER_WASM_MAX_FRAMES, frames - offset);
      const blockAlpha = 1 - (1 - alpha) ** chunk;
      this.#windEnv += ((anyTarget ? t.windRush : 0) - this.#windEnv) * blockAlpha;
      this.#foilEnv += ((anyTarget ? t.foilHum : 0) - this.#foilEnv) * blockAlpha;

      k.configureBand1(0, this.#sampleRate, {
        cutoffHz: t.hullCutoffHz,
        q: 0.75,
        lpW: 1,
        targetEnv: anyTarget ? t.hullWash : 0,
        alpha,
        panL: 1,
        panR: 0,
        pinkMul: 0.82,
        pinkGain: 0.18,
        lfoHz: hullLfoL,
        lfoDepth: t.reducedMotion ? 0 : 0.28,
      });
      k.configureBand1(1, this.#sampleRate, {
        cutoffHz: t.hullCutoffHz,
        q: 0.75,
        lpW: 1,
        targetEnv: anyTarget ? t.hullWash : 0,
        alpha,
        panL: 0,
        panR: 1,
        pinkMul: 0.82,
        pinkGain: 0.18,
        lfoHz: hullLfoR,
        lfoDepth: t.reducedMotion ? 0 : 0.28,
      });
      k.configureBand1(2, this.#sampleRate, {
        cutoffHz: t.sprayCenterHz,
        q: 1.6,
        bpW: 0.75,
        lpW: 0.25,
        targetEnv: anyTarget ? t.cascadeSpray : 0,
        alpha,
        panL: 1,
        panR: 0,
      });
      k.configureBand1(3, this.#sampleRate, {
        cutoffHz: t.sprayCenterHz,
        q: 1.6,
        bpW: 0.75,
        lpW: 0.25,
        targetEnv: anyTarget ? t.cascadeSpray : 0,
        alpha,
        panL: 0,
        panR: 1,
      });

      k.configureBand2(0, this.#sampleRate, {
        cutoffHz: windHz,
        q: 0.707,
        lpW: 1,
        gain: this.#windEnv,
        panL: 1,
        panR: 0,
      });
      k.configureBand2(1, this.#sampleRate, {
        cutoffHz: windHz,
        q: 0.707,
        lpW: 1,
        gain: this.#windEnv,
        panL: 0,
        panR: 1,
      });

      const baseInc = t.foilFundamentalHz * this.#invSampleRate;
      const foilTgt = anyTarget ? t.foilHum : 0;
      const harm = t.foilHarmonicMix;
      const ratios = [1, 2, 3, 0.503] as const;
      const weights = [0.55, 0.25 * harm, 0.12 * harm, 0.22] as const;
      for (let s = 0; s < 4; s++) {
        k.i32[NSVF_AUX_ACTIVE + s] = -1;
        k.f32[NSVF_AUX_INC + s] = baseInc * (ratios[s] ?? 1);
        k.f32[NSVF_AUX_DECAY + s] = alpha;
        k.f32[NSVF_AUX_TARGET + s] = foilTgt * (weights[s] ?? 0);
        k.f32[NSVF_AUX_PANL + s] = panL;
        k.f32[NSVF_AUX_PANR + s] = panR;
      }

      k.renderBlock(chunk);
      outL.set(k.outL.subarray(0, chunk), offset);
      outR.set(k.outR.subarray(0, chunk), offset);
      const bPeak = k.f32[NSVF_F32_PEAK] ?? 0;
      if (bPeak > this.#peakAbs) this.#peakAbs = bPeak;
    }

    this.#hullEnv = flushDenormal(k.f32[NSVF_F32_ENV4] ?? 0);
    this.#sprayEnv = flushDenormal(k.f32[NSVF_F32_ENV4 + 2] ?? 0);
    this.#foilEnv = flushDenormal(Math.max(this.#foilEnv, (k.f32[NSVF_AUX_ENV] ?? 0) * 1.8));
    this.#windEnv = flushDenormal(this.#windEnv);
    this.#masterEnv = flushDenormal(
      (k.f32[NSVF_F32_MASTER_ENV] ?? 0) < 1e-6 && targetMaster === 0
        ? 0
        : (k.f32[NSVF_F32_MASTER_ENV] ?? 0),
    );
    k.f32[NSVF_F32_MASTER_ENV] = this.#masterEnv;
  }

  getStats(): HydroSkimmerStats {
    return {
      blocks: this.#blocks,
      regime: this.#targets.regime,
      hullEnv: this.#hullEnv,
      foilEnv: this.#foilEnv,
      sprayEnv: this.#sprayEnv,
      windEnv: this.#windEnv,
      peakAbs: this.#peakAbs,
      usingWasm: this.#lastUsedWasm,
    };
  }
}
