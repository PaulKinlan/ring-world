// Zero-allocation stereo DSP engine for `DesertCanyonProcessor`
// (`arcward-desert-canyon`, consolidated onto shared Fixed-Width v128 SIMD `noise-svf-simd`).
import { nextXorshift32 } from '../dsp-wasm/dsp-shared.ts';
import {
  computeDesertCanyonTargets,
  DESERT_CANYON_MAX_CRACKLES,
  type DesertCanyonSample,
  type DesertCanyonSampleInput,
  type DesertCanyonStats,
  type DesertCanyonTargets,
  emptyDesertCanyonSample,
  mergeDesertCanyonSample,
  sanitizeDesertCanyonSample,
} from './types.ts';
import {
  createDesertCanyonNsvf,
  DESERT_CANYON_WASM_MAX_BLOCK,
  isDesertCanyonTsFallbackForced,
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

const SILENT_ENV_EPS = 1e-6;
const CRACKLE_SLOT_OFFSET = 2; // Aux 0..1 = singing dune oscillators, Aux 2..7 = crackle pool

export class DesertCanyonEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #sample: DesertCanyonSample;
  #targets: DesertCanyonTargets;
  readonly #nsvf: NoiseSvfSimdInstance;

  #rng: number;
  #crackleCooldown = 0;
  #crackleCount = 0;
  #blocks = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<DesertCanyonSampleInput> | null) {
    this.#sr =
      Number.isFinite(sampleRate) && sampleRate >= 8_000 && sampleRate <= 192_000
        ? sampleRate
        : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#smoothAlpha = 1 - Math.exp(-1 / (0.045 * this.#sr));
    this.#sample = sanitizeDesertCanyonSample(initialSample, emptyDesertCanyonSample());
    this.#targets = computeDesertCanyonTargets(this.#sample);
    const seed = (this.#sample.seed >>> 0 || 0x5a17_d04e) >>> 0;
    this.#rng = seed;
    this.#nsvf = createDesertCanyonNsvf(seed);
    this.reset();
  }

  get usesWasm(): boolean {
    return (
      !isDesertCanyonTsFallbackForced() &&
      noiseSvfSimdLoader.isAvailable() &&
      this.#nsvf.views !== null
    );
  }

  get sample(): Readonly<DesertCanyonSample> {
    return this.#sample;
  }

  get targets(): Readonly<DesertCanyonTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<DesertCanyonSampleInput> | null | undefined): DesertCanyonTargets {
    const prevSeed = this.#sample.seed;
    mergeDesertCanyonSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = (this.#sample.seed >>> 0 || 0x5a17_d04e) >>> 0;
      this.#nsvf.reset(this.#rng);
      this.#initKernel();
    }
    this.#targets = computeDesertCanyonTargets(this.#sample);
    this.#syncTargets();
    return this.#targets;
  }

  reset(): void {
    const seed = (this.#sample.seed >>> 0 || 0x5a17_d04e) >>> 0;
    this.#rng = seed;
    this.#blocks = 0;
    this.#crackleCount = 0;
    this.#crackleCooldown = Math.floor(0.08 * this.#sr);
    this.#peakAbs = 0;
    this.#nsvf.reset(seed);
    this.#initKernel();
    this.#syncTargets();
  }

  #initKernel(): void {
    const nsvf = this.#nsvf;
    nsvf.i32[NSVF_I32_CASCADE2] = 0;
    nsvf.i32[NSVF_I32_AUX_QUADS] = 2; // 2 dune + 6 crackle = 8 slots
    nsvf.f32[NSVF_F32_KNEE] = 0.72;
    nsvf.f32[NSVF_F32_CEIL] = 0.94;
    nsvf.f32[NSVF_F32_MASTER_ENV] = 0;
    nsvf.f32[NSVF_F32_MASTER_ALPHA] = this.#smoothAlpha;

    // Singing sand dune booming oscillators (aux 0..1)
    for (let d = 0; d < 2; d++) {
      nsvf.i32[NSVF_AUX_ACTIVE + d] = -1;
      nsvf.f32[NSVF_AUX_SWEEP + d] = 1.0;
      nsvf.f32[NSVF_AUX_ENV + d] = 0;
      nsvf.f32[NSVF_AUX_DECAY + d] = this.#smoothAlpha;
    }
    nsvf.f32[NSVF_AUX_PANL + 0] = 0.85;
    nsvf.f32[NSVF_AUX_PANR + 0] = 0.55;
    nsvf.f32[NSVF_AUX_PANL + 1] = 0.55;
    nsvf.f32[NSVF_AUX_PANR + 1] = 0.85;
  }

  #syncTargets(): void {
    const t = this.#targets;
    const a = this.#smoothAlpha;
    const nsvf = this.#nsvf;
    const active = t.active;

    nsvf.i32[NSVF_I32_MONO] = t.monoAudio ? 1 : 0;
    nsvf.f32[NSVF_F32_MASTER_TGT] = active ? t.masterGain : 0;

    // Band 0 & 1: Canyon aeolian rock-slot whistles L/R
    const whistleLvl = active ? t.canyonWhistle * 0.25 : 0;
    const lfoDepth = t.reducedMotion ? 0.08 : 0.35;
    nsvf.configureBand1(0, this.#sr, {
      cutoffHz: 620,
      q: 7.5,
      bpW: 1.0,
      targetEnv: whistleLvl,
      alpha: a,
      panL: 1.0,
      panR: 0.25,
      lfoHz: 0.18,
      lfoDepth,
    });
    nsvf.configureBand1(1, this.#sr, {
      cutoffHz: 685,
      q: 7.5,
      bpW: 1.0,
      targetEnv: whistleLvl,
      alpha: a,
      panL: 0.25,
      panR: 1.0,
      lfoHz: 0.23,
      lfoDepth,
    });

    // Band 2 & 3: Near-ground sand-saltation whisper L/R
    const saltLvl = active ? t.sandSaltation * 0.24 : 0;
    nsvf.configureBand1(2, this.#sr, {
      cutoffHz: 3_200,
      q: 0.9,
      hpW: 0.7,
      bpW: 0.3,
      targetEnv: saltLvl,
      alpha: a,
      panL: 1.0,
      panR: 0.3,
    });
    nsvf.configureBand1(3, this.#sr, {
      cutoffHz: 3_450,
      q: 0.9,
      hpW: 0.7,
      bpW: 0.3,
      targetEnv: saltLvl,
      alpha: a,
      panL: 0.3,
      panR: 1.0,
    });

    // Aux 0..1: Singing sand dune booming resonance (78 Hz + 82 Hz warm geophysical hum)
    const duneLvl = active ? t.singingDune * 0.16 : 0;
    nsvf.f32[NSVF_AUX_INC + 0] = (78 + 12 * t.windNorm) * this.#invSr;
    nsvf.f32[NSVF_AUX_TARGET + 0] = duneLvl;
    nsvf.f32[NSVF_AUX_INC + 1] = (82 + 12 * t.windNorm) * this.#invSr;
    nsvf.f32[NSVF_AUX_TARGET + 1] = duneLvl * 0.85;
  }

  /** Manually triggers a single thermal salt-crust expansion crackle tick. */
  triggerCrackle(strength = 0.75, pan = 0): boolean {
    if (!this.#targets.active) return false;
    const clampedStrength = Number.isFinite(strength)
      ? Math.max(0.05, Math.min(1, strength))
      : 0.75;
    const clampedPan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
    return this.#spawnCrackleVoice(clampedStrength, clampedPan);
  }

  stats(): DesertCanyonStats {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let activeCrackles = 0;
    for (let i = 0; i < DESERT_CANYON_MAX_CRACKLES; i++) {
      if ((i32[NSVF_AUX_ACTIVE + CRACKLE_SLOT_OFFSET + i] ?? 0) !== 0) activeCrackles++;
    }
    return {
      blocks: this.#blocks,
      activeCrackles,
      crackleCount: this.#crackleCount,
      duneEnv: f32[NSVF_AUX_ENV] ?? 0,
      whistleEnv: f32[NSVF_F32_ENV4] ?? 0,
      saltationEnv: f32[NSVF_F32_ENV4 + 2] ?? 0,
      peakAbs: this.#peakAbs,
    };
  }

  #nextRand01(): number {
    this.#rng = nextXorshift32(this.#rng);
    return (this.#rng >>> 0) / 0x1_0000_0000;
  }

  #nextSigned(): number {
    return this.#nextRand01() * 2 - 1;
  }

  #spawnCrackleVoice(strength: number, pan: number): boolean {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let slot = -1;
    for (let i = 0; i < DESERT_CANYON_MAX_CRACKLES; i++) {
      if ((i32[NSVF_AUX_ACTIVE + CRACKLE_SLOT_OFFSET + i] ?? 0) === 0) {
        slot = i;
        break;
      }
    }
    if (slot < 0) return false;
    const s = CRACKLE_SLOT_OFFSET + slot;
    const freqHz = 1_800 + this.#nextRand01() * 2_600;
    const durS = 0.009 + this.#nextRand01() * 0.011;
    const angle = (pan + 1) * (Math.PI * 0.25);

    i32[NSVF_AUX_ACTIVE + s] = -1;
    f32[NSVF_AUX_PHASE + s] = 0;
    f32[NSVF_AUX_INC + s] = freqHz * this.#invSr;
    f32[NSVF_AUX_SWEEP + s] = 0.996;
    f32[NSVF_AUX_ENV + s] = strength * 0.28;
    f32[NSVF_AUX_DECAY + s] = Math.exp(-5.0 / (durS * this.#sr));
    f32[NSVF_AUX_TARGET + s] = -1;
    f32[NSVF_AUX_PANL + s] = Math.cos(angle);
    f32[NSVF_AUX_PANR + s] = Math.sin(angle);
    this.#crackleCount++;
    return true;
  }

  renderBlock(outL: Float32Array, outR: Float32Array): void {
    const n = Math.min(outL.length, outR.length);
    this.#blocks++;
    if (n <= 0) return;

    const t = this.#targets;
    const nsvf = this.#nsvf;
    const f32 = nsvf.f32;
    const i32 = nsvf.i32;

    let anyCrackle = false;
    for (let i = 0; i < DESERT_CANYON_MAX_CRACKLES; i++) {
      if ((i32[NSVF_AUX_ACTIVE + CRACKLE_SLOT_OFFSET + i] ?? 0) !== 0) {
        anyCrackle = true;
        break;
      }
    }

    if (
      !t.active &&
      !anyCrackle &&
      (f32[NSVF_AUX_ENV] ?? 0) < SILENT_ENV_EPS &&
      (f32[NSVF_F32_ENV4] ?? 0) < SILENT_ENV_EPS &&
      (f32[NSVF_F32_ENV4 + 2] ?? 0) < SILENT_ENV_EPS &&
      (f32[NSVF_F32_MASTER_ENV] ?? 0) < SILENT_ENV_EPS
    ) {
      outL.fill(0, 0, n);
      outR.fill(0, 0, n);
      for (let k = 0; k < 4; k++) f32[NSVF_F32_ENV4 + k] = 0;
      f32[NSVF_AUX_ENV + 0] = 0;
      f32[NSVF_AUX_ENV + 1] = 0;
      f32[NSVF_F32_MASTER_ENV] = 0;
      return;
    }

    const forceTs = isDesertCanyonTsFallbackForced() || !this.usesWasm;
    let offset = 0;
    while (offset < n) {
      const chunk = Math.min(DESERT_CANYON_WASM_MAX_BLOCK, n - offset);
      if (t.active && t.saltCrackle > 0.02) {
        this.#crackleCooldown -= chunk;
        if (this.#crackleCooldown <= 0) {
          this.#spawnCrackleVoice(0.35 + 0.55 * t.saltCrackle, this.#nextSigned() * 0.85);
          const rateScale = t.reducedMotion ? 0.5 : 1.0;
          const meanGapS = (0.35 - 0.25 * t.saltCrackle) / rateScale;
          this.#crackleCooldown = Math.max(
            48,
            Math.floor((0.4 + 1.2 * this.#nextRand01()) * meanGapS * this.#sr),
          );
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
