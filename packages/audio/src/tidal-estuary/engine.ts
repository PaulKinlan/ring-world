// Zero-allocation procedural DSP engine for `TidalEstuaryProcessor`
// (`arcward-tidal-estuary`, 30th procedural AudioWorklet, M3 wetlands & estuaries).
// Synthesizes stereo brackish tide surge, cordgrass/mangrove reed wind rustle, rising-pitch
// mudflat bubble pops, and dusk marsh calls via shared `noise-svf-simd` with TS mirror fallback.
import { nextXorshift32 } from '../dsp-wasm/dsp-shared.ts';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';
import {
  computeTidalEstuaryTargets,
  emptyTidalEstuarySample,
  mergeTidalEstuarySample,
  TIDAL_ESTUARY_MAX_VOICES,
  TIDAL_ESTUARY_MODE_PROFILES,
  type TidalEstuarySample,
  type TidalEstuarySampleInput,
  type TidalEstuaryStats,
  type TidalEstuaryTargets,
} from './types.ts';
import {
  createTidalEstuaryNsvf,
  isTidalEstuaryWasmEnabled,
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
  NSVF_F32_ALPHA4,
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
  TIDAL_ESTUARY_WASM_MAX_FRAMES,
} from './wasm/index.ts';

const SILENCE_EPS = 1e-5;

export class TidalEstuaryEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smooth: number;
  readonly #bubbleSweep: number;
  readonly #bubbleDecay: number;
  readonly #callSweep: number;
  readonly #callDecay: number;
  readonly #sample: TidalEstuarySample;
  #targets: TidalEstuaryTargets;
  readonly #nsvf: NoiseSvfSimdInstance;
  #rng: number;

  #nextVoice = 0;
  #samplesUntilBubble = 0;
  #samplesUntilCall = 0;
  #lastReedHz = -1;
  #lastReedQ = -1;
  #lastTideHz = -1;
  #lastTideQ = -1;
  #lastTideLfoDepth = -1;

  #blocks = 0;
  #bubbleCount = 0;
  #callCount = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<TidalEstuarySampleInput>) {
    this.#sr = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#smooth = 1 - Math.exp(-1 / (0.045 * this.#sr));
    this.#bubbleSweep = Math.exp(Math.log(1.65) / (0.045 * this.#sr));
    this.#bubbleDecay = Math.exp(-1 / (0.036 * this.#sr));
    this.#callSweep = Math.exp(Math.log(0.92) / (0.24 * this.#sr));
    this.#callDecay = Math.exp(-1 / (0.14 * this.#sr));
    this.#sample = mergeTidalEstuarySample(emptyTidalEstuarySample(), initialSample);
    this.#targets = computeTidalEstuaryTargets(this.#sample);
    this.#rng = this.#sample.seed >>> 0 || 0x4e8c_19a5;
    this.#nsvf = createTidalEstuaryNsvf(this.#rng);
    this.#initNsvf();
    this.#scheduleNextBubble();
    this.#scheduleNextCall();
  }

  #nextSigned(): number {
    this.#rng = nextXorshift32(this.#rng);
    return (this.#rng >>> 0) / 2_147_483_648 - 1;
  }

  #initNsvf(): void {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    this.#nsvf.reset(this.#rng);
    i32[NSVF_I32_AUX_QUADS] = 3; // 6 voices * 2 harmonics = 12 <= 16 slots
    f32[NSVF_F32_KNEE] = 0.75;
    f32[NSVF_F32_CEIL] = 0.96;
    f32[NSVF_F32_MASTER_ENV] = 0;
    f32[NSVF_F32_MASTER_TGT] = 0;
    f32[NSVF_F32_MASTER_ALPHA] = this.#smooth;
    f32[NSVF_F32_MASTER_LP_ALPHA] = 1;
    for (let k = 0; k < 4; k++) {
      f32[NSVF_F32_ALPHA4 + k] = this.#smooth;
      f32[NSVF_F32_TGT_ENV4 + k] = 0;
    }
    this.#lastReedHz = -1;
    this.#lastTideHz = -1;
    this.#updateFilters();
  }

  get sample(): Readonly<TidalEstuarySample> {
    return this.#sample;
  }

  get targets(): Readonly<TidalEstuaryTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<TidalEstuarySampleInput> | null | undefined): TidalEstuaryTargets {
    const prevSeed = this.#sample.seed;
    mergeTidalEstuarySample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = this.#sample.seed >>> 0 || 0x4e8c_19a5;
    }
    this.#targets = computeTidalEstuaryTargets(this.#sample);
    this.#updateFilters();
    return this.#targets;
  }

  triggerMudBubble(strength = 0.75, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = TIDAL_ESTUARY_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.24;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.2, 1);
    const freq = clampFinite(profile.bubbleBaseHz * pScale, 180, 2_800, profile.bubbleBaseHz);
    const slot = this.#allocVoice();
    const s0 = slot * 2;
    const s1 = s0 + 1;
    const p = this.#sample.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const angle = (p + 1) * 0.25 * Math.PI;
    const panL = Math.cos(angle);
    const panR = Math.sin(angle);

    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    i32[NSVF_AUX_ACTIVE + s0] = -1;
    f32[NSVF_AUX_PHASE + s0] = 0;
    f32[NSVF_AUX_INC + s0] = freq * this.#invSr;
    f32[NSVF_AUX_SWEEP + s0] = this.#bubbleSweep;
    f32[NSVF_AUX_ENV + s0] = amp;
    f32[NSVF_AUX_DECAY + s0] = this.#bubbleDecay;
    f32[NSVF_AUX_TARGET + s0] = -1;
    f32[NSVF_AUX_PANL + s0] = panL;
    f32[NSVF_AUX_PANR + s0] = panR;

    i32[NSVF_AUX_ACTIVE + s1] = 0;
    f32[NSVF_AUX_ENV + s1] = 0;
    this.#bubbleCount += 1;
  }

  triggerMarshCall(strength = 0.7, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = TIDAL_ESTUARY_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.16;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.0, 1);
    const freq = clampFinite(profile.callBaseHz * pScale, 320, 3_600, profile.callBaseHz);
    const slot = this.#allocVoice();
    const s0 = slot * 2;
    const s1 = s0 + 1;
    const p = this.#sample.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const angle = (p + 1) * 0.25 * Math.PI;
    const panL = Math.cos(angle);
    const panR = Math.sin(angle);

    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    i32[NSVF_AUX_ACTIVE + s0] = -1;
    f32[NSVF_AUX_PHASE + s0] = 0;
    f32[NSVF_AUX_INC + s0] = freq * this.#invSr;
    f32[NSVF_AUX_SWEEP + s0] = this.#callSweep;
    f32[NSVF_AUX_ENV + s0] = amp * 0.78;
    f32[NSVF_AUX_DECAY + s0] = this.#callDecay;
    f32[NSVF_AUX_TARGET + s0] = -1;
    f32[NSVF_AUX_PANL + s0] = panL;
    f32[NSVF_AUX_PANR + s0] = panR;

    i32[NSVF_AUX_ACTIVE + s1] = -1;
    f32[NSVF_AUX_PHASE + s1] = 0;
    f32[NSVF_AUX_INC + s1] = freq * 2 * this.#invSr;
    f32[NSVF_AUX_SWEEP + s1] = this.#callSweep;
    f32[NSVF_AUX_ENV + s1] = amp * 0.22;
    f32[NSVF_AUX_DECAY + s1] = this.#callDecay;
    f32[NSVF_AUX_TARGET + s1] = -1;
    f32[NSVF_AUX_PANL + s1] = panL;
    f32[NSVF_AUX_PANR + s1] = panR;
    this.#callCount += 1;
  }

  reset(): void {
    this.#peakAbs = 0;
    this.#initNsvf();
    this.#scheduleNextBubble();
    this.#scheduleNextCall();
  }

  stats(): TidalEstuaryStats {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let activeVoices = 0;
    for (let i = 0; i < TIDAL_ESTUARY_MAX_VOICES; i++) {
      if (i32[NSVF_AUX_ACTIVE + i * 2] !== 0 && (f32[NSVF_AUX_ENV + i * 2] ?? 0) > SILENCE_EPS) {
        activeVoices += 1;
      }
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      bubbleCount: this.#bubbleCount,
      callCount: this.#callCount,
      tideEnv: f32[NSVF_F32_ENV4 + 2] ?? 0,
      reedEnv: f32[NSVF_F32_ENV4] ?? 0,
      peakAbs: this.#peakAbs,
    };
  }

  process(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    this.#blocks += 1;
    if (frames <= 0) return;
    const t = this.#targets;
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;

    if (t.vacuumSilent || t.optionBSilent) {
      outL.fill(0, 0, frames);
      if (outR !== outL) outR.fill(0, 0, frames);
      for (let k = 0; k < 4; k++) {
        f32[NSVF_F32_ENV4 + k] = 0;
        f32[NSVF_F32_TGT_ENV4 + k] = 0;
      }
      f32[NSVF_F32_MASTER_ENV] = 0;
      f32[NSVF_F32_MASTER_TGT] = 0;
      for (let s = 0; s < 12; s++) {
        i32[NSVF_AUX_ACTIVE + s] = 0;
        f32[NSVF_AUX_ENV + s] = 0;
      }
      return;
    }

    let anyVoice = false;
    for (let i = 0; i < TIDAL_ESTUARY_MAX_VOICES; i++) {
      if (i32[NSVF_AUX_ACTIVE + i * 2] !== 0 && (f32[NSVF_AUX_ENV + i * 2] ?? 0) > SILENCE_EPS) {
        anyVoice = true;
        break;
      }
    }
    const reedEnv = f32[NSVF_F32_ENV4] ?? 0;
    const tideEnv = f32[NSVF_F32_ENV4 + 2] ?? 0;
    const masterGain = f32[NSVF_F32_MASTER_ENV] ?? 0;

    if (
      !t.active &&
      !anyVoice &&
      reedEnv < SILENCE_EPS &&
      tideEnv < SILENCE_EPS &&
      masterGain < SILENCE_EPS
    ) {
      outL.fill(0, 0, frames);
      if (outR !== outL) outR.fill(0, 0, frames);
      for (let k = 0; k < 4; k++) f32[NSVF_F32_ENV4 + k] = 0;
      f32[NSVF_F32_MASTER_ENV] = 0;
      return;
    }

    this.#updateFilters();
    const mono = this.#sample.monoAudio || outR === outL;
    f32[NSVF_F32_TGT_ENV4] = t.reedLevel;
    f32[NSVF_F32_TGT_ENV4 + 1] = t.reedLevel;
    f32[NSVF_F32_TGT_ENV4 + 2] = t.tideLevel;
    f32[NSVF_F32_TGT_ENV4 + 3] = t.tideLevel;
    f32[NSVF_F32_MASTER_TGT] = t.masterGain;
    i32[NSVF_I32_MONO] = mono ? 1 : 0;

    const useWasm = isTidalEstuaryWasmEnabled() && this.#nsvf.views !== null;
    let peak = this.#peakAbs;
    let offset = 0;

    while (offset < frames) {
      if (t.active) {
        if (t.bubbleRateHz > 0 && this.#samplesUntilBubble <= 0) {
          const u0 = this.#nextSigned() * 0.5 + 0.5;
          const u1 = this.#nextSigned();
          const u2 = this.#nextSigned() * 0.5 + 0.5;
          this.triggerMudBubble(0.45 + 0.45 * u0, u1 * 0.85, 0.72 + 0.65 * u2);
          this.#scheduleNextBubble();
        }
        if (t.callRateHz > 0 && this.#samplesUntilCall <= 0) {
          const u0 = this.#nextSigned() * 0.5 + 0.5;
          const u1 = this.#nextSigned();
          const u2 = this.#nextSigned() * 0.5 + 0.5;
          this.triggerMarshCall(0.4 + 0.45 * u0, u1 * 0.9, 0.85 + 0.35 * u2);
          this.#scheduleNextCall();
        }
      }

      const maxWaitBubble =
        t.active && t.bubbleRateHz > 0 ? Math.max(1, this.#samplesUntilBubble) : frames - offset;
      const maxWaitCall =
        t.active && t.callRateHz > 0 ? Math.max(1, this.#samplesUntilCall) : frames - offset;
      const chunk = Math.min(
        TIDAL_ESTUARY_WASM_MAX_FRAMES,
        frames - offset,
        maxWaitBubble,
        maxWaitCall,
      );

      if (useWasm) {
        this.#nsvf.renderBlock(chunk);
      } else {
        runNoiseSvfSimdTs(i32, this.#nsvf.u32, f32, this.#nsvf.outL, this.#nsvf.outR, chunk);
      }
      const cPeak = f32[NSVF_F32_PEAK] ?? 0;
      if (cPeak > peak) peak = cPeak;

      if (chunk === 128) {
        outL.set(this.#nsvf.outL128, offset);
        if (outR !== outL) outR.set(mono ? this.#nsvf.outL128 : this.#nsvf.outR128, offset);
      } else {
        const wL = this.#nsvf.outL;
        const wR = this.#nsvf.outR;
        for (let k = 0; k < chunk; k++) {
          outL[offset + k] = wL[k] ?? 0;
          if (outR !== outL) outR[offset + k] = mono ? (wL[k] ?? 0) : (wR[k] ?? 0);
        }
      }

      if (t.active) {
        if (t.bubbleRateHz > 0) this.#samplesUntilBubble -= chunk;
        if (t.callRateHz > 0) this.#samplesUntilCall -= chunk;
      }
      offset += chunk;
    }

    this.#peakAbs = peak;
  }

  #updateFilters(): void {
    const t = this.#targets;
    if (Math.abs(t.reedHz - this.#lastReedHz) > 0.5 || Math.abs(t.reedQ - this.#lastReedQ) > 0.02) {
      this.#lastReedHz = t.reedHz;
      this.#lastReedQ = t.reedQ;
      this.#nsvf.configureBand1(0, this.#sr, {
        cutoffHz: t.reedHz,
        q: t.reedQ,
        bpW: 1,
        targetEnv: t.reedLevel,
        alpha: this.#smooth,
        panL: 1,
        panR: 0,
        pink: 0,
      });
      this.#nsvf.configureBand1(1, this.#sr, {
        cutoffHz: t.reedHz * 1.04,
        q: t.reedQ,
        bpW: 1,
        targetEnv: t.reedLevel,
        alpha: this.#smooth,
        panL: 0,
        panR: 1,
        pink: 0,
      });
    }
    if (
      Math.abs(t.tideHz - this.#lastTideHz) > 0.5 ||
      Math.abs(t.tideQ - this.#lastTideQ) > 0.02 ||
      Math.abs(t.tideLfoDepth - this.#lastTideLfoDepth) > 0.005
    ) {
      this.#lastTideHz = t.tideHz;
      this.#lastTideQ = t.tideQ;
      this.#lastTideLfoDepth = t.tideLfoDepth;
      const lfoHz = t.tideLfoDepth > 0 ? 0.11 : 0;
      this.#nsvf.configureBand1(2, this.#sr, {
        cutoffHz: t.tideHz,
        q: t.tideQ,
        bpW: 1,
        targetEnv: t.tideLevel,
        alpha: this.#smooth,
        panL: 1,
        panR: 0,
        pink: 0,
        lfoHz,
        lfoDepth: t.tideLfoDepth,
      });
      this.#nsvf.configureBand1(3, this.#sr, {
        cutoffHz: t.tideHz * 0.96,
        q: t.tideQ,
        bpW: 1,
        targetEnv: t.tideLevel,
        alpha: this.#smooth,
        panL: 0,
        panR: 1,
        pink: 0,
        lfoHz,
        lfoDepth: t.tideLfoDepth,
      });
    }
  }

  #allocVoice(): number {
    const i32 = this.#nsvf.i32;
    for (let i = 0; i < TIDAL_ESTUARY_MAX_VOICES; i++) {
      if (i32[NSVF_AUX_ACTIVE + i * 2] === 0) return i;
    }
    const idx = this.#nextVoice;
    this.#nextVoice = (this.#nextVoice + 1) % TIDAL_ESTUARY_MAX_VOICES;
    return idx;
  }

  #scheduleNextBubble(): void {
    const rate = this.#targets.bubbleRateHz;
    if (rate <= 0) {
      this.#samplesUntilBubble = Math.round(this.#sr * 0.5);
      return;
    }
    const u = Math.max(0.15, this.#nextSigned() * 0.5 + 0.5);
    this.#samplesUntilBubble = Math.max(64, Math.round((this.#sr / rate) * (0.45 + 1.1 * u)));
  }

  #scheduleNextCall(): void {
    const rate = this.#targets.callRateHz;
    if (rate <= 0) {
      this.#samplesUntilCall = Math.round(this.#sr * 1.0);
      return;
    }
    const u = Math.max(0.15, this.#nextSigned() * 0.5 + 0.5);
    this.#samplesUntilCall = Math.max(256, Math.round((this.#sr / rate) * (0.5 + 1.2 * u)));
  }
}
