// Zero-allocation procedural DSP engine for `CoralLagoonProcessor`
// (`arcward-coral-lagoon`, consolidated onto shared Fixed-Width v128 SIMD `noise-svf-simd`).
import { nextXorshift32 } from '../dsp-wasm/dsp-shared.ts';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';
import {
  CORAL_LAGOON_MAX_VOICES,
  CORAL_LAGOON_MODE_PROFILES,
  type CoralLagoonSample,
  type CoralLagoonSampleInput,
  type CoralLagoonStats,
  type CoralLagoonTargets,
  computeCoralLagoonTargets,
  emptyCoralLagoonSample,
  mergeCoralLagoonSample,
} from './types.ts';
import {
  CORAL_LAGOON_WASM_MAX_FRAMES,
  createCoralLagoonNsvf,
  isCoralLagoonWasmEnabled,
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
} from './wasm/index.ts';

export class CoralLagoonEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smooth: number;
  readonly #shrimpSweep: number;
  readonly #shrimpDecay: number;
  readonly #bubbleSweep: number;
  readonly #bubbleDecay: number;
  readonly #sample: CoralLagoonSample;
  #targets: CoralLagoonTargets;
  readonly #nsvf: NoiseSvfSimdInstance;
  #rng: number;
  #nextVoice = 0;

  #samplesUntilShrimp = 0;
  #samplesUntilBubble = 0;
  #blocks = 0;
  #shrimpCount = 0;
  #bubbleCount = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<CoralLagoonSampleInput>) {
    this.#sr = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#smooth = 1 - Math.exp(-1 / (0.05 * this.#sr));
    this.#shrimpSweep = Math.exp(Math.log(0.72) / (0.016 * this.#sr));
    this.#shrimpDecay = Math.exp(-1 / (0.014 * this.#sr));
    this.#bubbleSweep = Math.exp(Math.log(1.38) / (0.055 * this.#sr));
    this.#bubbleDecay = Math.exp(-1 / (0.058 * this.#sr));
    this.#sample = mergeCoralLagoonSample(emptyCoralLagoonSample(), initialSample);
    this.#targets = computeCoralLagoonTargets(this.#sample);
    const seed = (this.#sample.seed || 0x71a4_3d95) >>> 0;
    this.#rng = seed;
    this.#nsvf = createCoralLagoonNsvf(seed);
    this.#initKernel();
    this.#updateFilters();
    this.#scheduleNextShrimp();
    this.#scheduleNextBubble();
  }

  #initKernel(): void {
    const nsvf = this.#nsvf;
    nsvf.i32[NSVF_I32_CASCADE2] = 0;
    nsvf.i32[NSVF_I32_AUX_QUADS] = 2; // 6 transient voice slots
    nsvf.f32[NSVF_F32_KNEE] = 0.75;
    nsvf.f32[NSVF_F32_CEIL] = 0.98;
    nsvf.f32[NSVF_F32_MASTER_ENV] = 0;
    nsvf.f32[NSVF_F32_MASTER_ALPHA] = this.#smooth;
  }

  get sample(): Readonly<CoralLagoonSample> {
    return this.#sample;
  }

  get targets(): Readonly<CoralLagoonTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<CoralLagoonSampleInput> | null | undefined): CoralLagoonTargets {
    const prevSeed = this.#sample.seed;
    mergeCoralLagoonSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = (this.#sample.seed || 0x71a4_3d95) >>> 0;
      this.#nsvf.reset(this.#rng);
      this.#initKernel();
    }
    this.#targets = computeCoralLagoonTargets(this.#sample);
    this.#updateFilters();
    return this.#targets;
  }

  triggerShrimpSnap(strength = 0.72, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = CORAL_LAGOON_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.19;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.0, 1);
    const freq = clampFinite(profile.shrimpBaseHz * pScale, 1_200, 6_800, profile.shrimpBaseHz);
    const slot = this.#allocVoice();
    const angle = (clampFinite(pan, -1, 1, 0) + 1) * (Math.PI * 0.25);
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    i32[NSVF_AUX_ACTIVE + slot] = -1;
    f32[NSVF_AUX_PHASE + slot] = 0;
    f32[NSVF_AUX_INC + slot] = freq * this.#invSr;
    f32[NSVF_AUX_SWEEP + slot] = this.#shrimpSweep;
    f32[NSVF_AUX_ENV + slot] = amp;
    f32[NSVF_AUX_DECAY + slot] = this.#shrimpDecay;
    f32[NSVF_AUX_TARGET + slot] = -1;
    f32[NSVF_AUX_PANL + slot] = Math.cos(angle);
    f32[NSVF_AUX_PANR + slot] = Math.sin(angle);
    this.#shrimpCount += 1;
  }

  triggerReefBubble(strength = 0.7, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = CORAL_LAGOON_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.18;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.0, 1);
    const freq = clampFinite(profile.bubbleBaseHz * pScale, 180, 1_800, profile.bubbleBaseHz);
    const slot = this.#allocVoice();
    const angle = (clampFinite(pan, -1, 1, 0) + 1) * (Math.PI * 0.25);
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    i32[NSVF_AUX_ACTIVE + slot] = -1;
    f32[NSVF_AUX_PHASE + slot] = 0;
    f32[NSVF_AUX_INC + slot] = freq * this.#invSr;
    f32[NSVF_AUX_SWEEP + slot] = this.#bubbleSweep;
    f32[NSVF_AUX_ENV + slot] = amp;
    f32[NSVF_AUX_DECAY + slot] = this.#bubbleDecay;
    f32[NSVF_AUX_TARGET + slot] = -1;
    f32[NSVF_AUX_PANL + slot] = Math.cos(angle);
    f32[NSVF_AUX_PANR + slot] = Math.sin(angle);
    this.#bubbleCount += 1;
  }

  reset(): void {
    const seed = (this.#sample.seed || 0x71a4_3d95) >>> 0;
    this.#rng = seed;
    this.#nsvf.reset(seed);
    this.#initKernel();
    this.#updateFilters();
    this.#peakAbs = 0;
    this.#scheduleNextShrimp();
    this.#scheduleNextBubble();
  }

  stats(): CoralLagoonStats {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let activeVoices = 0;
    for (let i = 0; i < CORAL_LAGOON_MAX_VOICES; i++) {
      if ((i32[NSVF_AUX_ACTIVE + i] ?? 0) !== 0) activeVoices += 1;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      shrimpCount: this.#shrimpCount,
      bubbleCount: this.#bubbleCount,
      surfEnv: f32[NSVF_F32_ENV4] ?? 0,
      swellEnv: f32[NSVF_F32_ENV4 + 2] ?? 0,
      peakAbs: this.#peakAbs,
    };
  }

  process(outL: Float32Array, outR: Float32Array): void {
    const frames = outR === outL ? outL.length : Math.min(outL.length, outR.length);
    this.#blocks += 1;
    if (frames <= 0) return;

    const nsvf = this.#nsvf;
    const i32 = nsvf.i32;
    const f32 = nsvf.f32;
    const t = this.#targets;

    if (t.vacuumSilent || t.optionBSilent) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      for (let k = 0; k < 4; k++) f32[NSVF_F32_ENV4 + k] = 0;
      f32[NSVF_F32_MASTER_ENV] = 0;
      for (let s = 0; s < CORAL_LAGOON_MAX_VOICES; s++) {
        i32[NSVF_AUX_ACTIVE + s] = 0;
        f32[NSVF_AUX_ENV + s] = 0;
      }
      return;
    }

    let anyVoice = false;
    for (let i = 0; i < CORAL_LAGOON_MAX_VOICES; i++) {
      if ((i32[NSVF_AUX_ACTIVE + i] ?? 0) !== 0) {
        anyVoice = true;
        break;
      }
    }

    if (
      !t.active &&
      !anyVoice &&
      (f32[NSVF_F32_ENV4] ?? 0) < 1e-5 &&
      (f32[NSVF_F32_ENV4 + 2] ?? 0) < 1e-5 &&
      (f32[NSVF_F32_MASTER_ENV] ?? 0) < 1e-5
    ) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      for (let k = 0; k < 4; k++) f32[NSVF_F32_ENV4 + k] = 0;
      f32[NSVF_F32_MASTER_ENV] = 0;
      return;
    }

    const mono = this.#sample.monoAudio || outR === outL;
    i32[NSVF_I32_MONO] = mono ? 1 : 0;
    f32[NSVF_F32_MASTER_TGT] = t.masterGain;

    const useWasm =
      isCoralLagoonWasmEnabled() && noiseSvfSimdLoader.isAvailable() && nsvf.views !== null;

    let off = 0;
    while (off < frames) {
      const chunk = Math.min(CORAL_LAGOON_WASM_MAX_FRAMES, frames - off);
      if (t.active) {
        if (t.shrimpRateHz > 0) {
          this.#samplesUntilShrimp -= chunk;
          if (this.#samplesUntilShrimp <= 0) {
            const u0 = this.#nextRand01();
            const u1 = this.#nextSigned();
            const u2 = this.#nextRand01();
            this.triggerShrimpSnap(0.32 + 0.52 * u0, u1 * 0.9, 0.78 + 0.5 * u2);
            this.#scheduleNextShrimp();
          }
        }
        if (t.bubbleRateHz > 0) {
          this.#samplesUntilBubble -= chunk;
          if (this.#samplesUntilBubble <= 0) {
            const u0 = this.#nextRand01();
            const u1 = this.#nextSigned();
            const u2 = this.#nextRand01();
            this.triggerReefBubble(0.35 + 0.48 * u0, u1 * 0.85, 0.75 + 0.55 * u2);
            this.#scheduleNextBubble();
          }
        }
      }

      if (useWasm) {
        nsvf.renderBlock(chunk);
      } else {
        runNoiseSvfSimdTs(i32, nsvf.u32, f32, nsvf.outL, nsvf.outR, chunk);
      }

      const p = f32[NSVF_F32_PEAK] ?? 0;
      if (p > this.#peakAbs) this.#peakAbs = p;

      if (
        off === 0 &&
        chunk === 128 &&
        outL.length === 128 &&
        (outR === outL || outR.length === 128)
      ) {
        outL.set(nsvf.outL128);
        if (outR !== outL) outR.set(nsvf.outR128);
      } else {
        for (let k = 0; k < chunk; k++) {
          outL[off + k] = nsvf.outL[k] ?? 0;
          if (outR !== outL) outR[off + k] = nsvf.outR[k] ?? 0;
        }
      }
      off += chunk;
    }
  }

  #allocVoice(): number {
    const i32 = this.#nsvf.i32;
    for (let i = 0; i < CORAL_LAGOON_MAX_VOICES; i++) {
      const slot = (this.#nextVoice + i) % CORAL_LAGOON_MAX_VOICES;
      if ((i32[NSVF_AUX_ACTIVE + slot] ?? 0) === 0) {
        this.#nextVoice = (slot + 1) % CORAL_LAGOON_MAX_VOICES;
        return slot;
      }
    }
    const slot = this.#nextVoice;
    this.#nextVoice = (slot + 1) % CORAL_LAGOON_MAX_VOICES;
    return slot;
  }

  #nextRand01(): number {
    this.#rng = nextXorshift32(this.#rng);
    return (this.#rng >>> 0) / 0x1_0000_0000;
  }

  #nextSigned(): number {
    return this.#nextRand01() * 2 - 1;
  }

  #updateFilters(): void {
    const t = this.#targets;
    const a = this.#smooth;
    const nsvf = this.#nsvf;
    nsvf.configureBand1(0, this.#sr, {
      cutoffHz: t.surfHz,
      q: t.surfQ,
      bpW: 1,
      targetEnv: t.surfLevel * 0.72,
      alpha: a,
      panL: 1.0,
      panR: 0.0,
      lfoHz: 0.14,
      lfoDepth: t.waveLfoDepth,
    });
    nsvf.configureBand1(1, this.#sr, {
      cutoffHz: t.surfHz * 1.01,
      q: t.surfQ,
      bpW: 1,
      targetEnv: t.surfLevel * 0.72,
      alpha: a,
      panL: 0.0,
      panR: 1.0,
      lfoHz: 0.14,
      lfoDepth: t.waveLfoDepth,
    });
    nsvf.configureBand1(2, this.#sr, {
      cutoffHz: t.swellHz,
      q: t.swellQ,
      bpW: 1,
      targetEnv: t.swellLevel * 0.65,
      alpha: a,
      panL: 0.85,
      panR: 0.35,
    });
    nsvf.configureBand1(3, this.#sr, {
      cutoffHz: t.swellHz * 1.02,
      q: t.swellQ,
      bpW: 1,
      targetEnv: t.swellLevel * 0.65,
      alpha: a,
      panL: 0.35,
      panR: 0.85,
    });
  }

  #scheduleNextShrimp(): void {
    const rate = this.#targets.shrimpRateHz;
    if (rate <= 0) {
      this.#samplesUntilShrimp = this.#sr;
      return;
    }
    const jitter = 0.55 + 0.9 * this.#nextRand01();
    this.#samplesUntilShrimp = Math.max(24, Math.round((this.#sr / rate) * jitter));
  }

  #scheduleNextBubble(): void {
    const rate = this.#targets.bubbleRateHz;
    if (rate <= 0) {
      this.#samplesUntilBubble = this.#sr;
      return;
    }
    const jitter = 0.5 + 1.0 * this.#nextRand01();
    this.#samplesUntilBubble = Math.max(48, Math.round((this.#sr / rate) * jitter));
  }
}
