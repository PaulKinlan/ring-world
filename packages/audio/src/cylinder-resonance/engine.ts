// Zero-allocation procedural Cylinder Acoustics engine
// (`packages/audio/src/cylinder-resonance/engine.ts`).

import {
  type CylinderResonanceSample,
  type CylinderResonanceStats,
  type CylinderResonanceTargets,
  computeCylinderResonanceTargets,
  emptyCylinderResonanceSample,
  mergeCylinderResonanceSample,
} from './types.ts';
import {
  CYLINDER_RESONANCE_WASM_MAX_FRAMES,
  createCylinderResonanceNoiseSvf,
  isCylinderResonanceTsFallbackForced,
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
  NSVF_U32_RNG4,
  noiseSvfSimdLoader,
  runNoiseSvfSimdTs,
} from './wasm/runtime.ts';

const SILENT_EPS = 1e-5;
const AUX_SLOTS = 8;

export class CylinderResonanceEngine {
  readonly #sampleRate: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #sample: CylinderResonanceSample;
  #targets: CylinderResonanceTargets;
  readonly #nsvf: NoiseSvfSimdInstance;

  #blocks = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<Partial<CylinderResonanceSample>>) {
    const sr = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? sampleRate : 48_000;
    this.#sampleRate = sr;
    this.#invSr = 1 / sr;
    this.#smoothAlpha = 1 - Math.exp(-1 / (sr * 0.045));
    this.#sample = emptyCylinderResonanceSample();
    mergeCylinderResonanceSample(this.#sample, initialSample);
    this.#targets = computeCylinderResonanceTargets(this.#sample);
    this.#nsvf = createCylinderResonanceNoiseSvf(this.#sample.seed || 0x3c6e_f372);
    this.reset();
    this.#syncConfig();
  }

  get sampleRate(): number {
    return this.#sampleRate;
  }

  get sample(): Readonly<CylinderResonanceSample> {
    return this.#sample;
  }

  get targets(): Readonly<CylinderResonanceTargets> {
    return this.#targets;
  }

  get usesWasm(): boolean {
    return (
      !isCylinderResonanceTsFallbackForced() &&
      noiseSvfSimdLoader.isAvailable() &&
      this.#nsvf.views !== null
    );
  }

  setSample(
    patch: Readonly<Partial<CylinderResonanceSample>> | null | undefined,
  ): CylinderResonanceTargets {
    const prevSeed = this.#sample.seed;
    mergeCylinderResonanceSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      const s = (this.#sample.seed || 0x3c6e_f372) >>> 0;
      const u32 = this.#nsvf.u32;
      u32[NSVF_U32_RNG4] = s;
      u32[NSVF_U32_RNG4 + 1] = Math.imul(s ^ 0x9e3779b9, 0x85ebca6b) >>> 0 || 1;
      u32[NSVF_U32_RNG4 + 2] = Math.imul(s ^ 0xc2b2ae35, 0x27d4eb2f) >>> 0 || 1;
      u32[NSVF_U32_RNG4 + 3] = Math.imul(s ^ 0x165667b1, 0x9e3779b9) >>> 0 || 1;
    }
    this.#targets = computeCylinderResonanceTargets(this.#sample);
    this.#syncConfig();
    return this.#targets;
  }

  reset(): void {
    const seed = (this.#sample.seed || 0x3c6e_f372) >>> 0;
    this.#nsvf.reset(seed);
    this.#blocks = 0;
    this.#peakAbs = 0;

    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    i32[NSVF_I32_CASCADE2] = 0;
    i32[NSVF_I32_AUX_QUADS] = 2; // 8 aux slots
    f32[NSVF_F32_KNEE] = 0.72;
    f32[NSVF_F32_CEIL] = 0.9;
    f32[NSVF_F32_MASTER_ENV] = 0;
    f32[NSVF_F32_MASTER_ALPHA] = this.#smoothAlpha;

    // Initialize aux phase offsets & invariant pan/sweep settings.
    for (let s = 0; s < AUX_SLOTS; s++) {
      i32[NSVF_AUX_ACTIVE + s] = -1;
      f32[NSVF_AUX_SWEEP + s] = 1.0;
      f32[NSVF_AUX_ENV + s] = 0;
      f32[NSVF_AUX_DECAY + s] = this.#smoothAlpha;
    }
    f32[NSVF_AUX_PHASE + 1] = 0.17;
    f32[NSVF_AUX_PHASE + 4] = 0.31;
    f32[NSVF_AUX_PHASE + 5] = 0.63;
    f32[NSVF_AUX_PHASE + 7] = 0.25;

    this.#syncConfig();
  }

  #syncConfig(): void {
    const t = this.#targets;
    const calm = this.#sample.reducedMotion;
    const a = this.#smoothAlpha;
    const invSr = this.#invSr;
    const nsvf = this.#nsvf;

    nsvf.i32[NSVF_I32_MONO] = this.#sample.monoAudio ? 1 : 0;
    nsvf.f32[NSVF_F32_MASTER_TGT] = t.masterGain;
    nsvf.f32[NSVF_F32_MASTER_ALPHA] = a;

    // Lane 0: Coriolis Air-Circulation & Sub-Bed (115 Hz LP).
    nsvf.configureBand1(0, this.#sampleRate, {
      cutoffHz: 115,
      q: 0.707,
      lpW: 1.0,
      targetEnv: t.coriolisBed,
      alpha: a,
      panL: 0.24 * 0.42,
      panR: 0.24 * 0.35,
      lfoHz: calm ? 0 : 0.09,
      lfoDepth: calm ? 0 : 0.12,
    });
    // Companion right stereo fill for Coriolis bed.
    nsvf.configureBand2(0, this.#sampleRate, {
      cutoffHz: 135,
      q: 0.707,
      lpW: 1.0,
      gain: 0.24 * 0.28,
      panL: 0.0,
      panR: 0.85,
    });

    // Lane 1: Earth-damped Land-Strip warmth (290 Hz damped SVF).
    nsvf.configureBand1(1, this.#sampleRate, {
      cutoffHz: 290,
      q: 1 / 0.55,
      lpW: 0.3,
      bpW: 0.7,
      targetEnv: t.landDampTone,
      alpha: a,
      panL: 0.16,
      panR: 0.16,
    });

    // Lane 2: Option B Glass Window-Strip crystalline shimmer (1650 Hz BP).
    nsvf.configureBand1(2, this.#sampleRate, {
      cutoffHz: 1650,
      q: 1 / 0.32,
      bpW: 0.72,
      targetEnv: t.windowShimmer,
      alpha: a,
      panL: 0.18 * 0.9,
      panR: 0.18 * 1.1,
      lfoHz: calm ? 0 : 0.24,
      lfoDepth: calm ? 0 : 0.2,
    });

    // Lane 3: Zero-G Axial-Hub Cavern Air (760 Hz BP).
    nsvf.configureBand1(3, this.#sampleRate, {
      cutoffHz: 760,
      q: 1 / 0.38,
      bpW: 0.58,
      targetEnv: t.axialCavernAir,
      alpha: a,
      panL: 0.2,
      panR: 0.2,
    });

    // 8 aux sinusoidal partials (0..2 hull, 3..5 window glass, 6..7 axial cavern).
    const f32 = nsvf.f32;
    const detune = calm ? 0 : 0.35;
    const corHz = t.coriolisBaseHz;
    f32[NSVF_AUX_INC + 0] = (corHz + detune) * invSr;
    f32[NSVF_AUX_TARGET + 0] = 0.24 * 0.55 * t.coriolisBed;
    f32[NSVF_AUX_PANL + 0] = 1.0;
    f32[NSVF_AUX_PANR + 0] = 0.0;

    f32[NSVF_AUX_INC + 1] = (corHz - detune) * invSr;
    f32[NSVF_AUX_TARGET + 1] = 0.24 * 0.55 * t.coriolisBed;
    f32[NSVF_AUX_PANL + 1] = 0.0;
    f32[NSVF_AUX_PANR + 1] = 1.0;

    f32[NSVF_AUX_INC + 2] = corHz * 1.5 * invSr;
    f32[NSVF_AUX_TARGET + 2] = 0.24 * 0.22 * t.coriolisBed;
    f32[NSVF_AUX_PANL + 2] = 1.0;
    f32[NSVF_AUX_PANR + 2] = 1.0;

    f32[NSVF_AUX_INC + 3] = 660 * invSr;
    f32[NSVF_AUX_TARGET + 3] = 0.18 * 0.55 * 0.42 * t.windowShimmer;
    f32[NSVF_AUX_PANL + 3] = 1.0;
    f32[NSVF_AUX_PANR + 3] = 0.85;

    f32[NSVF_AUX_INC + 4] = 990 * invSr;
    f32[NSVF_AUX_TARGET + 4] = 0.18 * 0.55 * 0.26 * t.windowShimmer;
    f32[NSVF_AUX_PANL + 4] = 0.85;
    f32[NSVF_AUX_PANR + 4] = 1.0;

    f32[NSVF_AUX_INC + 5] = 1821.6 * invSr;
    f32[NSVF_AUX_TARGET + 5] = 0.18 * 0.55 * 0.14 * t.windowShimmer;
    f32[NSVF_AUX_PANL + 5] = 1.0;
    f32[NSVF_AUX_PANR + 5] = 0.75;

    f32[NSVF_AUX_INC + 6] = 220 * invSr;
    f32[NSVF_AUX_TARGET + 6] = 0.2 * t.axialCavernAir;
    f32[NSVF_AUX_PANL + 6] = 0.38;
    f32[NSVF_AUX_PANR + 6] = 0.22;

    f32[NSVF_AUX_INC + 7] = 330 * invSr;
    f32[NSVF_AUX_TARGET + 7] = 0.2 * t.axialCavernAir;
    f32[NSVF_AUX_PANL + 7] = 0.22;
    f32[NSVF_AUX_PANR + 7] = 0.38;
  }

  getStats(): CylinderResonanceStats {
    const f32 = this.#nsvf.f32;
    return {
      blocks: this.#blocks,
      coriolisEnv: f32[NSVF_F32_ENV4] ?? 0,
      windowEnv: f32[NSVF_F32_ENV4 + 2] ?? 0,
      axialEnv: f32[NSVF_F32_ENV4 + 3] ?? 0,
      peakAbs: this.#peakAbs,
    };
  }

  processBlock(outL: Float32Array, outR: Float32Array): void {
    const n = Math.min(outL.length, outR.length);
    this.#blocks++;
    if (n === 0) return;

    const nsvf = this.#nsvf;
    const f32 = nsvf.f32;
    const t = this.#targets;
    const silentTargets = !t.active || t.masterGain <= 0;
    if (
      silentTargets &&
      (f32[NSVF_F32_ENV4] ?? 0) < SILENT_EPS &&
      (f32[NSVF_F32_ENV4 + 1] ?? 0) < SILENT_EPS &&
      (f32[NSVF_F32_ENV4 + 2] ?? 0) < SILENT_EPS &&
      (f32[NSVF_F32_ENV4 + 3] ?? 0) < SILENT_EPS &&
      (f32[NSVF_F32_MASTER_ENV] ?? 0) < SILENT_EPS
    ) {
      f32[NSVF_F32_ENV4] = 0;
      f32[NSVF_F32_ENV4 + 1] = 0;
      f32[NSVF_F32_ENV4 + 2] = 0;
      f32[NSVF_F32_ENV4 + 3] = 0;
      f32[NSVF_F32_MASTER_ENV] = 0;
      for (let s = 0; s < AUX_SLOTS; s++) f32[NSVF_AUX_ENV + s] = 0;
      outL.fill(0, 0, n);
      outR.fill(0, 0, n);
      return;
    }

    const useTs = isCylinderResonanceTsFallbackForced() || !this.usesWasm;
    for (let offset = 0; offset < n; offset += CYLINDER_RESONANCE_WASM_MAX_FRAMES) {
      const chunk = Math.min(CYLINDER_RESONANCE_WASM_MAX_FRAMES, n - offset);
      if (useTs) {
        runNoiseSvfSimdTs(nsvf.i32, nsvf.u32, f32, nsvf.outL, nsvf.outR, chunk);
      } else {
        nsvf.renderBlock(chunk);
      }
      const peak = f32[NSVF_F32_PEAK] ?? 0;
      if (peak > this.#peakAbs) this.#peakAbs = peak;
      if (chunk === 128 && offset === 0 && outL.length >= 128 && outR.length >= 128) {
        outL.set(nsvf.outL128);
        outR.set(nsvf.outR128);
      } else {
        outL.set(nsvf.outL.subarray(0, chunk), offset);
        outR.set(nsvf.outR.subarray(0, chunk), offset);
      }
    }
  }
}
