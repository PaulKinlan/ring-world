// Zero-allocation procedural DSP engine for `ObsidianSteppeProcessor`
// (`arcward-obsidian-steppe`, consolidated onto shared Fixed-Width v128 SIMD `noise-svf-simd`).
import { nextXorshift32 } from '../dsp-wasm/dsp-shared.ts';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';
import {
  computeObsidianSteppeTargets,
  emptyObsidianSteppeSample,
  mergeObsidianSteppeSample,
  OBSIDIAN_STEPPE_MAX_VOICES,
  OBSIDIAN_STEPPE_MODE_PROFILES,
  type ObsidianSteppeSample,
  type ObsidianSteppeSampleInput,
  type ObsidianSteppeStats,
  type ObsidianSteppeTargets,
} from './types.ts';
import {
  createObsidianSteppeNsvf,
  isObsidianSteppeWasmEnabled,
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
  OBSIDIAN_STEPPE_WASM_MAX_FRAMES,
  runNoiseSvfSimdTs,
} from './wasm/index.ts';

export class ObsidianSteppeEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smooth: number;
  readonly #shardSweep: number;
  readonly #shardDecay: number;
  readonly #columnDecay: number;
  readonly #sample: ObsidianSteppeSample;
  #targets: ObsidianSteppeTargets;
  readonly #nsvf: NoiseSvfSimdInstance;
  #rng: number;
  #nextVoice = 0;

  #samplesUntilShard = 0;
  #samplesUntilColumn = 0;
  #blocks = 0;
  #shardCount = 0;
  #columnCount = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<ObsidianSteppeSampleInput>) {
    this.#sr = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#smooth = 1 - Math.exp(-1 / (0.05 * this.#sr));
    this.#shardSweep = Math.exp(Math.log(0.96) / (0.045 * this.#sr));
    this.#shardDecay = Math.exp(-1 / (0.032 * this.#sr));
    this.#columnDecay = Math.exp(-1 / (0.28 * this.#sr));
    this.#sample = mergeObsidianSteppeSample(emptyObsidianSteppeSample(), initialSample);
    this.#targets = computeObsidianSteppeTargets(this.#sample);
    const seed = (this.#sample.seed || 0x5c2e_91b3) >>> 0;
    this.#rng = seed;
    this.#nsvf = createObsidianSteppeNsvf(seed);
    this.#initKernel();
    this.#updateFilters();
    this.#scheduleNextShard();
    this.#scheduleNextColumn();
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

  get sample(): Readonly<ObsidianSteppeSample> {
    return this.#sample;
  }

  get targets(): Readonly<ObsidianSteppeTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<ObsidianSteppeSampleInput> | null | undefined): ObsidianSteppeTargets {
    const prevSeed = this.#sample.seed;
    mergeObsidianSteppeSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = (this.#sample.seed || 0x5c2e_91b3) >>> 0;
      this.#nsvf.reset(this.#rng);
      this.#initKernel();
    }
    this.#targets = computeObsidianSteppeTargets(this.#sample);
    this.#updateFilters();
    return this.#targets;
  }

  triggerShardClink(strength = 0.72, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = OBSIDIAN_STEPPE_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.2;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.2, 1);
    const freq = clampFinite(profile.shardBaseHz * pScale, 750, 5_600, profile.shardBaseHz);
    const slot = this.#allocVoice();
    const angle = (clampFinite(pan, -1, 1, 0) + 1) * (Math.PI * 0.25);
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    i32[NSVF_AUX_ACTIVE + slot] = -1;
    f32[NSVF_AUX_PHASE + slot] = 0;
    f32[NSVF_AUX_INC + slot] = freq * this.#invSr;
    f32[NSVF_AUX_SWEEP + slot] = this.#shardSweep;
    f32[NSVF_AUX_ENV + slot] = amp;
    f32[NSVF_AUX_DECAY + slot] = this.#shardDecay;
    f32[NSVF_AUX_TARGET + slot] = -1;
    f32[NSVF_AUX_PANL + slot] = Math.cos(angle);
    f32[NSVF_AUX_PANR + slot] = Math.sin(angle);
    this.#shardCount += 1;
  }

  triggerColumnResonance(strength = 0.7, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = OBSIDIAN_STEPPE_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.17;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.0, 1);
    const freq = clampFinite(profile.columnBaseHz * pScale, 110, 1_400, profile.columnBaseHz);
    const slot = this.#allocVoice();
    const angle = (clampFinite(pan, -1, 1, 0) + 1) * (Math.PI * 0.25);
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    i32[NSVF_AUX_ACTIVE + slot] = -1;
    f32[NSVF_AUX_PHASE + slot] = 0;
    f32[NSVF_AUX_INC + slot] = freq * this.#invSr;
    f32[NSVF_AUX_SWEEP + slot] = 1.0;
    f32[NSVF_AUX_ENV + slot] = amp;
    f32[NSVF_AUX_DECAY + slot] = this.#columnDecay;
    f32[NSVF_AUX_TARGET + slot] = -1;
    f32[NSVF_AUX_PANL + slot] = Math.cos(angle);
    f32[NSVF_AUX_PANR + slot] = Math.sin(angle);
    this.#columnCount += 1;
  }

  reset(): void {
    const seed = (this.#sample.seed || 0x5c2e_91b3) >>> 0;
    this.#rng = seed;
    this.#nsvf.reset(seed);
    this.#initKernel();
    this.#updateFilters();
    this.#peakAbs = 0;
    this.#scheduleNextShard();
    this.#scheduleNextColumn();
  }

  stats(): ObsidianSteppeStats {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let activeVoices = 0;
    for (let i = 0; i < OBSIDIAN_STEPPE_MAX_VOICES; i++) {
      if ((i32[NSVF_AUX_ACTIVE + i] ?? 0) !== 0) activeVoices += 1;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      shardCount: this.#shardCount,
      columnCount: this.#columnCount,
      harpEnv: f32[NSVF_F32_ENV4] ?? 0,
      humEnv: f32[NSVF_F32_ENV4 + 2] ?? 0,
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
      for (let s = 0; s < OBSIDIAN_STEPPE_MAX_VOICES; s++) {
        i32[NSVF_AUX_ACTIVE + s] = 0;
        f32[NSVF_AUX_ENV + s] = 0;
      }
      return;
    }

    let anyVoice = false;
    for (let i = 0; i < OBSIDIAN_STEPPE_MAX_VOICES; i++) {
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
      isObsidianSteppeWasmEnabled() && noiseSvfSimdLoader.isAvailable() && nsvf.views !== null;

    let off = 0;
    while (off < frames) {
      const chunk = Math.min(OBSIDIAN_STEPPE_WASM_MAX_FRAMES, frames - off);
      if (t.active) {
        if (t.shardRateHz > 0) {
          this.#samplesUntilShard -= chunk;
          if (this.#samplesUntilShard <= 0) {
            this.triggerShardClink(
              0.32 + 0.55 * this.#nextRand01(),
              this.#nextSigned() * 0.9,
              0.78 + 0.52 * this.#nextRand01(),
            );
            this.#scheduleNextShard();
          }
        }
        if (t.columnRateHz > 0) {
          this.#samplesUntilColumn -= chunk;
          if (this.#samplesUntilColumn <= 0) {
            this.triggerColumnResonance(
              0.35 + 0.48 * this.#nextRand01(),
              this.#nextSigned() * 0.85,
              0.78 + 0.45 * this.#nextRand01(),
            );
            this.#scheduleNextColumn();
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
    for (let i = 0; i < OBSIDIAN_STEPPE_MAX_VOICES; i++) {
      const slot = (this.#nextVoice + i) % OBSIDIAN_STEPPE_MAX_VOICES;
      if ((i32[NSVF_AUX_ACTIVE + slot] ?? 0) === 0) {
        this.#nextVoice = (slot + 1) % OBSIDIAN_STEPPE_MAX_VOICES;
        return slot;
      }
    }
    const slot = this.#nextVoice;
    this.#nextVoice = (slot + 1) % OBSIDIAN_STEPPE_MAX_VOICES;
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
      cutoffHz: t.harpHz,
      q: t.harpQ,
      bpW: 1,
      targetEnv: t.harpLevel * 0.72,
      alpha: a,
      panL: 1.0,
      panR: 0.0,
      lfoHz: 0.11,
      lfoDepth: t.gustLfoDepth,
    });
    nsvf.configureBand1(1, this.#sr, {
      cutoffHz: t.harpHz * 1.01,
      q: t.harpQ,
      bpW: 1,
      targetEnv: t.harpLevel * 0.72,
      alpha: a,
      panL: 0.0,
      panR: 1.0,
      lfoHz: 0.11,
      lfoDepth: t.gustLfoDepth,
    });
    nsvf.configureBand1(2, this.#sr, {
      cutoffHz: t.humHz,
      q: t.humQ,
      bpW: 1,
      targetEnv: t.humLevel * 0.65,
      alpha: a,
      panL: 0.85,
      panR: 0.35,
    });
    nsvf.configureBand1(3, this.#sr, {
      cutoffHz: t.humHz * 1.02,
      q: t.humQ,
      bpW: 1,
      targetEnv: t.humLevel * 0.65,
      alpha: a,
      panL: 0.35,
      panR: 0.85,
    });
  }

  #scheduleNextShard(): void {
    const rate = this.#targets.shardRateHz;
    if (rate <= 0) {
      this.#samplesUntilShard = this.#sr;
      return;
    }
    const jitter = 0.55 + 0.9 * this.#nextRand01();
    this.#samplesUntilShard = Math.max(24, Math.round((this.#sr / rate) * jitter));
  }

  #scheduleNextColumn(): void {
    const rate = this.#targets.columnRateHz;
    if (rate <= 0) {
      this.#samplesUntilColumn = this.#sr;
      return;
    }
    const jitter = 0.5 + 1.0 * this.#nextRand01();
    this.#samplesUntilColumn = Math.max(48, Math.round((this.#sr / rate) * jitter));
  }
}
