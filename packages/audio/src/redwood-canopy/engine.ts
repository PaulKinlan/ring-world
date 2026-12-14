// Zero-allocation procedural DSP engine for `RedwoodCanopyProcessor`
// (`arcward-redwood-canopy`, consolidated onto shared Fixed-Width v128 SIMD `noise-svf-simd`).
import { nextXorshift32 } from '../dsp-wasm/dsp-shared.ts';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';
import {
  computeRedwoodCanopyTargets,
  emptyRedwoodCanopySample,
  mergeRedwoodCanopySample,
  REDWOOD_CANOPY_MAX_VOICES,
  REDWOOD_CANOPY_MODE_PROFILES,
  type RedwoodCanopySample,
  type RedwoodCanopySampleInput,
  type RedwoodCanopyStats,
  type RedwoodCanopyTargets,
} from './types.ts';
import {
  createRedwoodCanopyNsvf,
  isRedwoodCanopyWasmEnabled,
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
  REDWOOD_CANOPY_WASM_MAX_FRAMES,
  runNoiseSvfSimdTs,
} from './wasm/index.ts';

export class RedwoodCanopyEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smooth: number;
  readonly #dripSweep: number;
  readonly #dripDecay: number;
  readonly #callSweep: number;
  readonly #callDecay: number;
  readonly #sample: RedwoodCanopySample;
  #targets: RedwoodCanopyTargets;
  readonly #nsvf: NoiseSvfSimdInstance;
  #rng: number;
  #nextVoice = 0;

  #samplesUntilDrip = 0;
  #samplesUntilCall = 0;
  #blocks = 0;
  #dripCount = 0;
  #callCount = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<RedwoodCanopySampleInput>) {
    this.#sr = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#smooth = 1 - Math.exp(-1 / (0.05 * this.#sr));
    this.#dripSweep = Math.exp(Math.log(1.38) / (0.028 * this.#sr));
    this.#dripDecay = Math.exp(-1 / (0.024 * this.#sr));
    this.#callSweep = Math.exp(Math.log(0.9) / (0.3 * this.#sr));
    this.#callDecay = Math.exp(-1 / (0.19 * this.#sr));
    this.#sample = mergeRedwoodCanopySample(emptyRedwoodCanopySample(), initialSample);
    this.#targets = computeRedwoodCanopyTargets(this.#sample);
    const seed = (this.#sample.seed || 0x3b6d_8a27) >>> 0;
    this.#rng = seed;
    this.#nsvf = createRedwoodCanopyNsvf(seed);
    this.#initKernel();
    this.#updateFilters();
    this.#scheduleNextDrip();
    this.#scheduleNextCall();
  }

  #initKernel(): void {
    const nsvf = this.#nsvf;
    nsvf.i32[NSVF_I32_CASCADE2] = 0;
    nsvf.i32[NSVF_I32_AUX_QUADS] = 2; // 6 transient slots
    nsvf.f32[NSVF_F32_KNEE] = 0.75;
    nsvf.f32[NSVF_F32_CEIL] = 0.98;
    nsvf.f32[NSVF_F32_MASTER_ENV] = 0;
    nsvf.f32[NSVF_F32_MASTER_ALPHA] = this.#smooth;
  }

  get sample(): Readonly<RedwoodCanopySample> {
    return this.#sample;
  }

  get targets(): Readonly<RedwoodCanopyTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<RedwoodCanopySampleInput> | null | undefined): RedwoodCanopyTargets {
    const prevSeed = this.#sample.seed;
    mergeRedwoodCanopySample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = (this.#sample.seed || 0x3b6d_8a27) >>> 0;
      this.#nsvf.reset(this.#rng);
      this.#initKernel();
    }
    this.#targets = computeRedwoodCanopyTargets(this.#sample);
    this.#updateFilters();
    return this.#targets;
  }

  triggerNeedleDrip(strength = 0.72, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = REDWOOD_CANOPY_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.22;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.2, 1);
    const freq = clampFinite(profile.dripBaseHz * pScale, 360, 3_600, profile.dripBaseHz);
    const slot = this.#allocVoice();
    const angle = (clampFinite(pan, -1, 1, 0) + 1) * (Math.PI * 0.25);
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    i32[NSVF_AUX_ACTIVE + slot] = -1;
    f32[NSVF_AUX_PHASE + slot] = 0;
    f32[NSVF_AUX_INC + slot] = freq * this.#invSr;
    f32[NSVF_AUX_SWEEP + slot] = this.#dripSweep;
    f32[NSVF_AUX_ENV + slot] = amp;
    f32[NSVF_AUX_DECAY + slot] = this.#dripDecay;
    f32[NSVF_AUX_TARGET + slot] = -1;
    f32[NSVF_AUX_PANL + slot] = Math.cos(angle);
    f32[NSVF_AUX_PANR + slot] = Math.sin(angle);
    this.#dripCount += 1;
  }

  triggerCanopyCall(strength = 0.68, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = REDWOOD_CANOPY_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.16;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.0, 1);
    const duskShift = 1 - 0.24 * this.#sample.duskFactor;
    const freq = clampFinite(
      profile.callBaseHz * duskShift * pScale,
      260,
      3_200,
      profile.callBaseHz,
    );
    const slot = this.#allocVoice();
    const angle = (clampFinite(pan, -1, 1, 0) + 1) * (Math.PI * 0.25);
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    i32[NSVF_AUX_ACTIVE + slot] = -1;
    f32[NSVF_AUX_PHASE + slot] = 0;
    f32[NSVF_AUX_INC + slot] = freq * this.#invSr;
    f32[NSVF_AUX_SWEEP + slot] = this.#callSweep;
    f32[NSVF_AUX_ENV + slot] = amp;
    f32[NSVF_AUX_DECAY + slot] = this.#callDecay;
    f32[NSVF_AUX_TARGET + slot] = -1;
    f32[NSVF_AUX_PANL + slot] = Math.cos(angle);
    f32[NSVF_AUX_PANR + slot] = Math.sin(angle);
    this.#callCount += 1;
  }

  reset(): void {
    const seed = (this.#sample.seed || 0x3b6d_8a27) >>> 0;
    this.#rng = seed;
    this.#nsvf.reset(seed);
    this.#initKernel();
    this.#updateFilters();
    this.#peakAbs = 0;
    this.#scheduleNextDrip();
    this.#scheduleNextCall();
  }

  stats(): RedwoodCanopyStats {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let activeVoices = 0;
    for (let i = 0; i < REDWOOD_CANOPY_MAX_VOICES; i++) {
      if ((i32[NSVF_AUX_ACTIVE + i] ?? 0) !== 0) activeVoices += 1;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      dripCount: this.#dripCount,
      callCount: this.#callCount,
      needleEnv: f32[NSVF_F32_ENV4] ?? 0,
      trunkEnv: f32[NSVF_F32_ENV4 + 2] ?? 0,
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
      for (let s = 0; s < REDWOOD_CANOPY_MAX_VOICES; s++) {
        i32[NSVF_AUX_ACTIVE + s] = 0;
        f32[NSVF_AUX_ENV + s] = 0;
      }
      return;
    }

    let anyVoice = false;
    for (let i = 0; i < REDWOOD_CANOPY_MAX_VOICES; i++) {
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
      isRedwoodCanopyWasmEnabled() && noiseSvfSimdLoader.isAvailable() && nsvf.views !== null;

    let off = 0;
    while (off < frames) {
      const chunk = Math.min(REDWOOD_CANOPY_WASM_MAX_FRAMES, frames - off);
      if (t.active) {
        if (t.dripRateHz > 0) {
          this.#samplesUntilDrip -= chunk;
          if (this.#samplesUntilDrip <= 0) {
            this.triggerNeedleDrip(
              0.35 + 0.52 * this.#nextRand01(),
              this.#nextSigned() * 0.9,
              0.78 + 0.5 * this.#nextRand01(),
            );
            this.#scheduleNextDrip();
          }
        }
        if (t.callRateHz > 0) {
          this.#samplesUntilCall -= chunk;
          if (this.#samplesUntilCall <= 0) {
            this.triggerCanopyCall(
              0.35 + 0.48 * this.#nextRand01(),
              this.#nextSigned() * 0.85,
              0.8 + 0.45 * this.#nextRand01(),
            );
            this.#scheduleNextCall();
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
    for (let i = 0; i < REDWOOD_CANOPY_MAX_VOICES; i++) {
      const slot = (this.#nextVoice + i) % REDWOOD_CANOPY_MAX_VOICES;
      if ((i32[NSVF_AUX_ACTIVE + slot] ?? 0) === 0) {
        this.#nextVoice = (slot + 1) % REDWOOD_CANOPY_MAX_VOICES;
        return slot;
      }
    }
    const slot = this.#nextVoice;
    this.#nextVoice = (slot + 1) % REDWOOD_CANOPY_MAX_VOICES;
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
      cutoffHz: t.needleHz,
      q: t.needleQ,
      bpW: 1,
      targetEnv: t.needleLevel * 0.72,
      alpha: a,
      panL: 1.0,
      panR: 0.0,
      lfoHz: 0.14,
      lfoDepth: t.swayLfoDepth,
    });
    nsvf.configureBand1(1, this.#sr, {
      cutoffHz: t.needleHz * 1.01,
      q: t.needleQ,
      bpW: 1,
      targetEnv: t.needleLevel * 0.72,
      alpha: a,
      panL: 0.0,
      panR: 1.0,
      lfoHz: 0.14,
      lfoDepth: t.swayLfoDepth,
    });
    nsvf.configureBand1(2, this.#sr, {
      cutoffHz: t.trunkHz,
      q: t.trunkQ,
      bpW: 1,
      targetEnv: t.trunkLevel * 0.65,
      alpha: a,
      panL: 0.85,
      panR: 0.35,
    });
    nsvf.configureBand1(3, this.#sr, {
      cutoffHz: t.trunkHz * 1.02,
      q: t.trunkQ,
      bpW: 1,
      targetEnv: t.trunkLevel * 0.65,
      alpha: a,
      panL: 0.35,
      panR: 0.85,
    });
  }

  #scheduleNextDrip(): void {
    const rate = this.#targets.dripRateHz;
    if (rate <= 0) {
      this.#samplesUntilDrip = this.#sr;
      return;
    }
    const jitter = 0.55 + 0.9 * this.#nextRand01();
    this.#samplesUntilDrip = Math.max(24, Math.round((this.#sr / rate) * jitter));
  }

  #scheduleNextCall(): void {
    const rate = this.#targets.callRateHz;
    if (rate <= 0) {
      this.#samplesUntilCall = this.#sr;
      return;
    }
    const jitter = 0.5 + 1.0 * this.#nextRand01();
    this.#samplesUntilCall = Math.max(48, Math.round((this.#sr / rate) * jitter));
  }
}
