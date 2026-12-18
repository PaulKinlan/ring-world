// Zero-allocation procedural DSP engine for `arcward-soaring-wind` backed by `dsp-wasm/noise-svf-simd`.
import { clamp, clamp01, flushDenormal, onePoleAlpha } from '../dsp-wasm/dsp-shared.ts';
import {
  type NoiseSvfSimdInstance,
  NSVF_F32_CEIL,
  NSVF_F32_ENV4,
  NSVF_F32_KNEE,
  NSVF_F32_MASTER_ALPHA,
  NSVF_F32_MASTER_ENV,
  NSVF_F32_MASTER_TGT,
  NSVF_F32_PEAK,
  NSVF_I32_CASCADE2,
  NSVF_I32_MONO,
} from '../dsp-wasm/noise-svf-simd/index.ts';
import {
  computeSoaringWindTargets,
  emptySoaringWindSample,
  mergeSoaringWindSample,
  SOARING_WIND_MAX_GUSTS,
  type SoaringWindSample,
  type SoaringWindSampleInput,
  type SoaringWindStats,
  type SoaringWindTargets,
} from './types.ts';
import { createSoaringWindWasmRuntime, SOARING_WIND_MAX_WASM_BLOCK } from './wasm/index.ts';

const SILENT_EPS = 1e-5;
const SMOOTH_TAU_S = 0.045;

interface GustVoice {
  active: boolean;
  env: number;
  decayPerSample: number;
  panL: number;
  panR: number;
  hz: number;
}

function makeGustVoice(): GustVoice {
  return {
    active: false,
    env: 0,
    decayPerSample: 0.9995,
    panL: Math.SQRT1_2,
    panR: Math.SQRT1_2,
    hz: 420,
  };
}

export class SoaringWindEngine {
  readonly #sampleRate: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #sample: SoaringWindSample = emptySoaringWindSample();
  #targets: SoaringWindTargets = computeSoaringWindTargets(this.#sample);
  readonly #k: NoiseSvfSimdInstance;

  #whistleEnv = 0;
  #thermalEnv = 0;
  #cloudEnv = 0;
  #gainEnv = 0.7;
  #whistleHz = 340;
  #thermalHz = 115;
  #cloudHz = 1_100;
  #bankPan = 0;

  readonly #gusts: readonly GustVoice[] = Array.from(
    { length: SOARING_WIND_MAX_GUSTS },
    makeGustVoice,
  );
  #nextGustSlot = 0;
  #blocks = 0;
  #gustCount = 0;
  #peakAbs = 0;

  constructor(
    sampleRate = 48_000,
    initial?: Readonly<SoaringWindSampleInput>,
    options?: { readonly forceTs?: boolean },
  ) {
    this.#sampleRate =
      Number.isFinite(sampleRate) && sampleRate >= 8_000 && sampleRate <= 192_000
        ? sampleRate
        : 48_000;
    this.#invSr = 1 / this.#sampleRate;
    this.#smoothAlpha = onePoleAlpha(this.#sampleRate, SMOOTH_TAU_S);
    this.#k = createSoaringWindWasmRuntime(options?.forceTs === true, this.#sample.seed);
    this.#configureKernel();
    if (initial) {
      this.setSample(initial);
    }
  }

  #configureKernel(): void {
    const k = this.#k;
    k.i32[NSVF_I32_CASCADE2] = 0;
    k.f32[NSVF_F32_KNEE] = 0.85;
    k.f32[NSVF_F32_CEIL] = 0.99;
    k.f32[NSVF_F32_MASTER_ENV] = this.#gainEnv;
    k.f32[NSVF_F32_MASTER_TGT] = this.#gainEnv;
    k.f32[NSVF_F32_MASTER_ALPHA] = this.#smoothAlpha;
  }

  get sample(): Readonly<SoaringWindSample> {
    return this.#sample;
  }

  get targets(): Readonly<SoaringWindTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<SoaringWindSampleInput> | null | undefined): SoaringWindTargets {
    const prevSeed = this.#sample.seed;
    mergeSoaringWindSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#k.reset(this.#sample.seed);
      this.#configureKernel();
    }
    this.#targets = computeSoaringWindTargets(this.#sample);
    return this.#targets;
  }

  triggerThermalGust(strength = 0.75, pan = 0): boolean {
    if (this.#targets.vacuumSilent || this.#targets.masterGain <= 1e-4) return false;
    const amp = clamp01(strength) * (this.#targets.reducedMotion ? 0.5 : 1);
    if (amp <= 0.01) return false;

    const slot = this.#gusts[this.#nextGustSlot];
    if (!slot) return false;
    this.#nextGustSlot = (this.#nextGustSlot + 1) % SOARING_WIND_MAX_GUSTS;

    const p = this.#targets.monoAudio ? 0 : clamp(pan, -1, 1);
    const angle = (p + 1) * (Math.PI * 0.25);
    slot.active = true;
    slot.env = amp * 0.42 * Math.min(1.1, Math.sqrt(this.#targets.effectiveDensity));
    slot.decayPerSample = Math.exp(-this.#invSr / 0.42);
    slot.panL = Math.cos(angle);
    slot.panR = Math.sin(angle);
    slot.hz = clamp(280 + amp * 420, 180, 1_400);
    this.#gustCount++;
    return true;
  }

  reset(): void {
    this.#whistleEnv = 0;
    this.#thermalEnv = 0;
    this.#cloudEnv = 0;
    this.#gainEnv = 0;
    this.#whistleHz = 340;
    this.#thermalHz = 115;
    this.#cloudHz = 1_100;
    this.#bankPan = 0;
    this.#peakAbs = 0;
    this.#gustCount = 0;
    for (const g of this.#gusts) {
      g.active = false;
      g.env = 0;
    }
    this.#k.reset(this.#sample.seed);
    this.#configureKernel();
  }

  render(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const tgt = this.#targets;
    if (tgt.vacuumSilent) {
      for (const g of this.#gusts) {
        g.active = false;
        g.env = 0;
      }
      this.#whistleEnv = 0;
      this.#thermalEnv = 0;
      this.#cloudEnv = 0;
      this.#gainEnv = 0;
      this.#k.f32[NSVF_F32_ENV4] = 0;
      this.#k.f32[NSVF_F32_ENV4 + 1] = 0;
      this.#k.f32[NSVF_F32_ENV4 + 2] = 0;
      this.#k.f32[NSVF_F32_ENV4 + 3] = 0;
      this.#k.f32[NSVF_F32_MASTER_ENV] = 0;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    const alpha = this.#smoothAlpha;
    const k = this.#k;
    k.i32[NSVF_I32_MONO] = tgt.monoAudio ? 1 : 0;
    k.f32[NSVF_F32_MASTER_TGT] = tgt.vacuumSilent ? 0 : tgt.masterGain;
    k.f32[NSVF_F32_MASTER_ALPHA] = alpha;

    for (let offset = 0; offset < frames; offset += SOARING_WIND_MAX_WASM_BLOCK) {
      const chunk = Math.min(SOARING_WIND_MAX_WASM_BLOCK, frames - offset);
      const blockAlpha = 1 - (1 - alpha) ** chunk;

      this.#whistleHz += (tgt.wingWhistleHz - this.#whistleHz) * blockAlpha;
      this.#thermalHz += (tgt.thermalHz - this.#thermalHz) * blockAlpha;
      this.#cloudHz += (tgt.cloudHz - this.#cloudHz) * blockAlpha;
      this.#bankPan += ((tgt.monoAudio ? 0 : tgt.bankPan) - this.#bankPan) * blockAlpha;
      this.#cloudEnv += (tgt.cloudFlutter - this.#cloudEnv) * blockAlpha;

      const bankAngle = (this.#bankPan + 1) * (Math.PI * 0.25);
      // Keep the continuous air broad and low in the mix. Thermal and cloud cues
      // use separate bands so crossing them still stands out.
      const wingWeight = 0.42;
      const wPanL = Math.cos(bankAngle) * Math.SQRT2;
      const wPanR = Math.sin(bankAngle) * Math.SQRT2;
      const lfoHz = tgt.reducedMotion ? 0 : 0.16;
      const lfoDep = tgt.reducedMotion ? 0 : 0.22;

      k.configureBand1(0, this.#sampleRate, {
        cutoffHz: this.#whistleHz,
        q: 1.15,
        bpW: wingWeight,
        targetEnv: tgt.wingWhistle,
        alpha,
        panL: wPanL,
        panR: 0,
      });
      k.configureBand1(1, this.#sampleRate, {
        cutoffHz: this.#whistleHz,
        q: 1.15,
        bpW: wingWeight,
        targetEnv: tgt.wingWhistle,
        alpha,
        panL: 0,
        panR: wPanR,
      });
      k.configureBand1(2, this.#sampleRate, {
        cutoffHz: this.#thermalHz,
        q: 0.78,
        lpW: 1,
        targetEnv: tgt.thermalSwell,
        alpha,
        panL: 1,
        panR: 0,
        lfoHz,
        lfoDepth: lfoDep,
      });
      k.configureBand1(3, this.#sampleRate, {
        cutoffHz: this.#thermalHz,
        q: 0.78,
        lpW: 1,
        targetEnv: tgt.thermalSwell,
        alpha,
        panL: 0,
        panR: 1,
        lfoHz,
        lfoDepth: lfoDep,
      });

      k.configureBand2(0, this.#sampleRate, {
        cutoffHz: this.#cloudHz,
        q: 1.2,
        bpW: 1,
        gain: this.#cloudEnv,
        panL: 1,
        panR: 0,
      });
      k.configureBand2(1, this.#sampleRate, {
        cutoffHz: this.#cloudHz,
        q: 1.2,
        bpW: 1,
        gain: this.#cloudEnv,
        panL: 0,
        panR: 1,
      });

      let gustL = 0;
      let gustR = 0;
      let gustHz = 420;
      for (const g of this.#gusts) {
        if (!g.active) continue;
        gustL += g.env * g.panL;
        gustR += g.env * g.panR;
        gustHz = g.hz;
        g.env *= g.decayPerSample ** chunk;
        if (g.env < SILENT_EPS) {
          g.env = 0;
          g.active = false;
        }
      }
      k.configureBand2(2, this.#sampleRate, {
        cutoffHz: gustHz,
        q: 1.8,
        bpW: 1,
        gain: gustL,
        panL: 1,
        panR: 0,
      });
      k.configureBand2(3, this.#sampleRate, {
        cutoffHz: gustHz,
        q: 1.8,
        bpW: 1,
        gain: gustR,
        panL: 0,
        panR: 1,
      });

      k.renderBlock(chunk);
      outL.set(k.outL.subarray(0, chunk), offset);
      outR.set(k.outR.subarray(0, chunk), offset);
      const bPeak = k.f32[NSVF_F32_PEAK] ?? 0;
      if (bPeak > this.#peakAbs) this.#peakAbs = bPeak;
    }

    this.#whistleEnv = flushDenormal(k.f32[NSVF_F32_ENV4] ?? 0);
    this.#thermalEnv = flushDenormal(k.f32[NSVF_F32_ENV4 + 2] ?? 0);
    this.#cloudEnv = flushDenormal(this.#cloudEnv);
    this.#gainEnv = flushDenormal(k.f32[NSVF_F32_MASTER_ENV] ?? 0);
  }

  stats(): SoaringWindStats {
    let activeGusts = 0;
    for (const g of this.#gusts) {
      if (g.active) activeGusts++;
    }
    return {
      blocks: this.#blocks,
      gustCount: this.#gustCount,
      activeGusts,
      whistleEnv: this.#whistleEnv,
      thermalEnv: this.#thermalEnv,
      cloudEnv: this.#cloudEnv,
      peakAbs: this.#peakAbs,
    };
  }
}
