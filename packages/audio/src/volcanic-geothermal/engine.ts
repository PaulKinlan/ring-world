// Pure zero-allocation deterministic stereo DSP for `VolcanicGeothermalProcessor`:
// 1) Pressurized fumarole steam jet (dual stereo SVF bandpass + slow surge LFO)
// 2) Hydrothermal spring bubble pops (6-voice damped rising-pitch resonant plops)
// 3) Deep caldera sub-tremor bed (warm LP geological rumble + harmonic drone)
// Consolidated onto shared Fixed-Width v128 SIMD `noise-svf-simd` with TS mirror fallback.
import { nextXorshift32 } from '../dsp-wasm/dsp-shared.ts';
import { TWO_PI } from '../soundscape/dsp.ts';
import {
  computeVolcanicGeothermalTargets,
  emptyVolcanicGeothermalSample,
  mergeVolcanicGeothermalSample,
  sanitizeVolcanicGeothermalSample,
  VOLCANIC_GEOTHERMAL_MAX_BUBBLES,
  type VolcanicGeothermalSample,
  type VolcanicGeothermalStats,
  type VolcanicGeothermalTargets,
} from './types.ts';
import {
  createVolcanicGeothermalNsvf,
  isVolcanicGeothermalWasmAvailable,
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
  NSVF_F32_BAND2_GAIN,
  NSVF_F32_CEIL,
  NSVF_F32_ENV4,
  NSVF_F32_KNEE,
  NSVF_F32_MASTER_ALPHA,
  NSVF_F32_MASTER_ENV,
  NSVF_F32_MASTER_LP_ALPHA,
  NSVF_F32_MASTER_TGT,
  NSVF_F32_PEAK,
  NSVF_F32_TGT_ENV4,
  NSVF_I32_AUX_QUADS,
  NSVF_I32_MONO,
  runNoiseSvfSimdTs,
  VOLCANIC_GEOTHERMAL_WASM_MAX_FRAMES,
} from './wasm/index.ts';

const DEZIPPER_TAU_S = 0.045;
const SILENCE_EPS = 1e-6;

export class VolcanicGeothermalEngine {
  readonly #sampleRate: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;

  #sample: VolcanicGeothermalSample;
  #targets: VolcanicGeothermalTargets;
  readonly #nsvf: NoiseSvfSimdInstance;
  #rng: number;
  #blocks = 0;
  #peakAbs = 0;
  #bubbleCountdown = 0;
  #tremorEnv = 0;
  #tremorSwellPhase = 0;
  #lastReduced: boolean | null = null;

  constructor(
    sampleRate = 48_000,
    initialSample?: Readonly<Partial<VolcanicGeothermalSample>> | null,
  ) {
    this.#sampleRate = Number.isFinite(sampleRate) && sampleRate > 1_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sampleRate;
    this.#smoothAlpha = 1 - Math.exp(-this.#invSr / DEZIPPER_TAU_S);

    this.#sample = sanitizeVolcanicGeothermalSample(initialSample, emptyVolcanicGeothermalSample());
    this.#targets = computeVolcanicGeothermalTargets(this.#sample);
    this.#rng = this.#sample.seed >>> 0 || 0x7a1c_e04d;
    this.#bubbleCountdown = Math.round(this.#sampleRate * 0.08);
    this.#nsvf = createVolcanicGeothermalNsvf(this.#rng);
    this.#initNsvf();
  }

  #initNsvf(): void {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    this.#nsvf.reset(this.#rng);
    i32[NSVF_I32_AUX_QUADS] = 3; // slots 0..5 bubbles, slots 6..9 tremor L/R
    f32[NSVF_F32_KNEE] = 0.68;
    f32[NSVF_F32_CEIL] = 0.92;
    f32[NSVF_F32_MASTER_ENV] = 0;
    f32[NSVF_F32_MASTER_TGT] = 0;
    f32[NSVF_F32_MASTER_ALPHA] = this.#smoothAlpha;
    f32[NSVF_F32_MASTER_LP_ALPHA] = 1;
    // Tremor oscillator slots 6..9 (36/54 Hz L, 36.7/55.05 Hz R).
    const freqs = [36, 54, 36.7, 55.05] as const;
    const pLs = [1, 1, 0, 0] as const;
    const pRs = [0, 0, 1, 1] as const;
    for (let k = 0; k < 4; k++) {
      const s = 6 + k;
      f32[NSVF_AUX_INC + s] = (freqs[k] ?? 36) * this.#invSr;
      f32[NSVF_AUX_DECAY + s] = this.#smoothAlpha;
      f32[NSVF_AUX_PANL + s] = pLs[k] ?? 0;
      f32[NSVF_AUX_PANR + s] = pRs[k] ?? 0;
      f32[NSVF_AUX_SWEEP + s] = 1;
    }
    this.#nsvf.configureBand2(0, this.#sampleRate, {
      cutoffHz: 58,
      q: 0.707,
      lpW: 1,
      gain: 0,
      panL: 1,
      panR: 0,
    });
    this.#nsvf.configureBand2(1, this.#sampleRate, {
      cutoffHz: 58,
      q: 0.707,
      lpW: 1,
      gain: 0,
      panL: 0,
      panR: 1,
    });
    this.#lastReduced = null;
    this.#syncFilters();
  }

  #syncFilters(): void {
    const reduced = this.#targets.reducedMotion;
    if (reduced === this.#lastReduced) return;
    this.#lastReduced = reduced;
    const tgtSteam = this.#targets.active ? this.#targets.fumaroleSteam : 0;
    this.#nsvf.configureBand1(0, this.#sampleRate, {
      cutoffHz: 1_120,
      q: 0.52,
      bpW: 1,
      targetEnv: tgtSteam,
      alpha: this.#smoothAlpha,
      panL: 0.24,
      panR: 0,
      pink: 0,
      lfoHz: reduced ? 0 : 0.14,
      lfoDepth: reduced ? 0 : 0.28,
    });
    this.#nsvf.configureBand1(1, this.#sampleRate, {
      cutoffHz: 1_120,
      q: 0.52,
      bpW: 1,
      targetEnv: tgtSteam,
      alpha: this.#smoothAlpha,
      panL: 0,
      panR: 0.24,
      pink: 0,
      lfoHz: reduced ? 0 : 0.19,
      lfoDepth: reduced ? 0 : 0.28,
    });
    this.#nsvf.configureBand1(2, this.#sampleRate, {
      cutoffHz: 2_950,
      q: 0.62,
      bpW: 1,
      targetEnv: tgtSteam,
      alpha: this.#smoothAlpha,
      panL: 0.16,
      panR: 0,
      pink: 0,
      lfoHz: reduced ? 0 : 0.14,
      lfoDepth: reduced ? 0 : 0.28,
    });
    this.#nsvf.configureBand1(3, this.#sampleRate, {
      cutoffHz: 2_950,
      q: 0.62,
      bpW: 1,
      targetEnv: tgtSteam,
      alpha: this.#smoothAlpha,
      panL: 0,
      panR: 0.16,
      pink: 0,
      lfoHz: reduced ? 0 : 0.19,
      lfoDepth: reduced ? 0 : 0.28,
    });
  }

  get sample(): Readonly<VolcanicGeothermalSample> {
    return this.#sample;
  }

  get targets(): Readonly<VolcanicGeothermalTargets> {
    return this.#targets;
  }

  setSample(
    patch: Readonly<Partial<VolcanicGeothermalSample>> | null | undefined,
  ): VolcanicGeothermalTargets {
    const prevSeed = this.#sample.seed;
    mergeVolcanicGeothermalSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = this.#sample.seed >>> 0 || 0x7a1c_e04d;
    }
    this.#targets = computeVolcanicGeothermalTargets(this.#sample);
    this.#syncFilters();
    return this.#targets;
  }

  reset(): void {
    this.#rng = this.#sample.seed >>> 0 || 0x7a1c_e04d;
    this.#blocks = 0;
    this.#peakAbs = 0;
    this.#tremorEnv = 0;
    this.#tremorSwellPhase = 0;
    this.#bubbleCountdown = Math.round(this.#sampleRate * 0.08);
    this.#initNsvf();
  }

  stats(): VolcanicGeothermalStats {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let activeBubbles = 0;
    for (let i = 0; i < VOLCANIC_GEOTHERMAL_MAX_BUBBLES; i++) {
      if (i32[NSVF_AUX_ACTIVE + i] !== 0 && (f32[NSVF_AUX_ENV + i] ?? 0) > 5e-4) {
        activeBubbles++;
      }
    }
    return {
      blocks: this.#blocks,
      activeBubbles,
      steamEnv: f32[NSVF_F32_ENV4] ?? 0,
      tremorEnv: this.#tremorEnv,
      peakAbs: this.#peakAbs,
    };
  }

  #nextUniform(): number {
    this.#rng = nextXorshift32(this.#rng);
    return (this.#rng >>> 0) * (1 / 4_294_967_296);
  }

  #spawnBubble(reducedMotion: boolean, bubbleScale: number): void {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let slot = -1;
    let lowestEnv = 2;
    for (let i = 0; i < VOLCANIC_GEOTHERMAL_MAX_BUBBLES; i++) {
      if (i32[NSVF_AUX_ACTIVE + i] === 0) {
        slot = i;
        break;
      }
      const env = f32[NSVF_AUX_ENV + i] ?? 0;
      if (env < lowestEnv) {
        lowestEnv = env;
        slot = i;
      }
    }
    if (slot < 0) return;

    const uFreq = this.#nextUniform();
    const uDur = this.#nextUniform();
    const uPan = this.#nextUniform();
    const uAmp = this.#nextUniform();

    const baseHz = 195 + uFreq * 395;
    const durS = 0.024 + uDur * 0.048;
    const pan = (uPan * 2 - 1) * 0.72;
    const angle = (pan + 1) * (Math.PI * 0.25);

    i32[NSVF_AUX_ACTIVE + slot] = -1;
    f32[NSVF_AUX_PHASE + slot] = 0;
    f32[NSVF_AUX_INC + slot] = baseHz * this.#invSr;
    f32[NSVF_AUX_SWEEP + slot] = reducedMotion ? 1 : 1 + (0.35 * this.#invSr) / durS;
    f32[NSVF_AUX_ENV + slot] = (0.16 + uAmp * 0.2) * Math.max(0.2, bubbleScale) * 0.65;
    f32[NSVF_AUX_DECAY + slot] = Math.exp(-5.2 / (durS * this.#sampleRate));
    f32[NSVF_AUX_TARGET + slot] = -1;
    f32[NSVF_AUX_PANL + slot] = Math.cos(angle);
    f32[NSVF_AUX_PANR + slot] = Math.sin(angle);
  }

  renderBlock(outL: Float32Array, outR: Float32Array): void {
    const n = Math.min(outL.length, outR.length);
    this.#blocks++;
    if (n <= 0) return;

    const t = this.#targets;
    const tgtSteam = t.active ? t.fumaroleSteam : 0;
    const tgtBub = t.active ? t.springBubbles : 0;
    const tgtTrem = t.active ? t.calderaTremor : 0;
    const tgtGain = t.active ? t.masterGain : 0;

    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    const steamEnv = f32[NSVF_F32_ENV4] ?? 0;

    let anyBubble = false;
    for (let i = 0; i < VOLCANIC_GEOTHERMAL_MAX_BUBBLES; i++) {
      if (i32[NSVF_AUX_ACTIVE + i] !== 0 && (f32[NSVF_AUX_ENV + i] ?? 0) > 5e-4) {
        anyBubble = true;
        break;
      }
    }

    if (
      tgtSteam <= SILENCE_EPS &&
      tgtBub <= SILENCE_EPS &&
      tgtTrem <= SILENCE_EPS &&
      steamEnv <= SILENCE_EPS &&
      this.#tremorEnv <= SILENCE_EPS &&
      !anyBubble
    ) {
      outL.fill(0, 0, n);
      outR.fill(0, 0, n);
      return;
    }

    this.#syncFilters();
    const mono = t.monoAudio || outR === outL;
    for (let k = 0; k < 4; k++) {
      f32[NSVF_F32_TGT_ENV4 + k] = tgtSteam;
    }
    f32[NSVF_F32_MASTER_TGT] = tgtGain;
    i32[NSVF_I32_MONO] = mono ? 1 : 0;

    const useWasm = isVolcanicGeothermalWasmAvailable() && this.#nsvf.views !== null;
    const reduced = t.reducedMotion;
    const swellStep = reduced ? 0 : TWO_PI * 0.08 * this.#invSr;
    let peak = this.#peakAbs;
    let offset = 0;

    while (offset < n) {
      if (tgtBub > 0.01 && this.#bubbleCountdown <= 0) {
        this.#spawnBubble(reduced, tgtBub);
        const rateHz = (1.6 + 6.8 * tgtBub) * (reduced ? 0.5 : 1);
        const jitter = 0.45 + 1.1 * this.#nextUniform();
        this.#bubbleCountdown = Math.max(96, Math.round((this.#sampleRate / rateHz) * jitter));
      }

      const maxWait = tgtBub > 0.01 ? Math.max(1, this.#bubbleCountdown) : n - offset;
      const chunk = Math.min(VOLCANIC_GEOTHERMAL_WASM_MAX_FRAMES, n - offset, maxWait);

      this.#tremorEnv +=
        (tgtTrem - this.#tremorEnv) * (1 - Math.exp((-chunk * this.#invSr) / DEZIPPER_TAU_S));
      if (!reduced) {
        this.#tremorSwellPhase = (this.#tremorSwellPhase + swellStep * chunk) % TWO_PI;
      }
      const swell = reduced ? 0.84 : 0.8 + 0.2 * Math.sin(this.#tremorSwellPhase);
      const tremGain = this.#tremorEnv * swell;

      if (tremGain > SILENCE_EPS) {
        f32[NSVF_F32_BAND2_GAIN] = tremGain * 0.55;
        f32[NSVF_F32_BAND2_GAIN + 1] = tremGain * 0.55;
        for (let k = 0; k < 4; k++) i32[NSVF_AUX_ACTIVE + 6 + k] = -1;
        f32[NSVF_AUX_TARGET + 6] = tremGain * 0.14;
        f32[NSVF_AUX_TARGET + 7] = tremGain * 0.06;
        f32[NSVF_AUX_TARGET + 8] = tremGain * 0.14;
        f32[NSVF_AUX_TARGET + 9] = tremGain * 0.06;
      } else {
        f32[NSVF_F32_BAND2_GAIN] = 0;
        f32[NSVF_F32_BAND2_GAIN + 1] = 0;
        for (let k = 0; k < 4; k++) {
          f32[NSVF_AUX_TARGET + 6 + k] = 0;
          if ((f32[NSVF_AUX_ENV + 6 + k] ?? 0) <= SILENCE_EPS) {
            i32[NSVF_AUX_ACTIVE + 6 + k] = 0;
            f32[NSVF_AUX_ENV + 6 + k] = 0;
          }
        }
      }

      if (useWasm) {
        this.#nsvf.renderBlock(chunk);
      } else {
        runNoiseSvfSimdTs(i32, this.#nsvf.u32, f32, this.#nsvf.outL, this.#nsvf.outR, chunk);
      }
      const cPeak = f32[NSVF_F32_PEAK] ?? 0;
      if (cPeak > peak) peak = cPeak;

      if (chunk === 128 && outL.length >= offset + 128 && outR.length >= offset + 128) {
        outL.set(this.#nsvf.outL128, offset);
        if (outR !== outL) {
          outR.set(mono ? this.#nsvf.outL128 : this.#nsvf.outR128, offset);
        }
      } else {
        const wL = this.#nsvf.outL;
        const wR = this.#nsvf.outR;
        for (let k = 0; k < chunk; k++) {
          outL[offset + k] = wL[k] ?? 0;
          if (outR !== outL) outR[offset + k] = mono ? (wL[k] ?? 0) : (wR[k] ?? 0);
        }
      }

      if (tgtBub > 0.01) this.#bubbleCountdown -= chunk;
      offset += chunk;
    }

    this.#peakAbs = peak;
  }
}
