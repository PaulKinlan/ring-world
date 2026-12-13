// Zero-allocation procedural DSP engine for `TransitMaglevProcessor`
// (`arcward-transit-maglev`, M4 Under-Floor Tube & Rim-Wall Maglev Transit AudioWorklet).
// Consolidated onto shared Fixed-Width v128 SIMD `noise-svf-simd` with TS mirror fallback.
import { clampFinite, safeSampleRate } from '../soundscape/dsp.ts';
import {
  computeTransitMaglevTargets,
  emptyTransitMaglevSample,
  mergeTransitMaglevSample,
  sanitizeTransitMaglevSample,
  TRANSIT_MAGLEV_MAX_DETENTS,
  type TransitMaglevSample,
  type TransitMaglevSampleInput,
  type TransitMaglevStats,
  type TransitMaglevTargets,
} from './types.ts';
import {
  createMaglevTransitNsvf,
  isMaglevTransitWasmAvailable,
  MAGLEV_TRANSIT_MAX_WASM_BLOCK,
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
  NSVF_F32_MASTER_LP_ALPHA,
  NSVF_F32_MASTER_TGT,
  NSVF_F32_PEAK,
  NSVF_F32_TGT_ENV4,
  NSVF_I32_AUX_QUADS,
  NSVF_I32_MONO,
  runNoiseSvfSimdTs,
} from './wasm/index.ts';

const SILENT_ENV_EPS = 1e-6;
const SMOOTH_TAU_S = 0.045;

export class TransitMaglevEngine {
  readonly #sr: number;
  readonly #dt: number;
  readonly #smoothAlpha: number;
  readonly #sample: TransitMaglevSample;
  #targets: TransitMaglevTargets;

  readonly #forceTs: boolean;
  readonly #nsvf: NoiseSvfSimdInstance;
  #nextDetentSlot = 0;
  #lastBulkheadRate = -1;

  #coilEnv = 0;
  #coilHzEnv = 48;
  #brakeEnv = 0;

  #blocks = 0;
  #detentCount = 0;
  #peakAbs = 0;

  constructor(
    sampleRate: number,
    initialSample?: Readonly<TransitMaglevSampleInput>,
    options?: { readonly forceTs?: boolean },
  ) {
    this.#sr = safeSampleRate(sampleRate);
    this.#dt = 1 / this.#sr;
    this.#smoothAlpha = 1 - Math.exp(-this.#dt / SMOOTH_TAU_S);
    this.#sample = sanitizeTransitMaglevSample(initialSample, emptyTransitMaglevSample());
    this.#targets = computeTransitMaglevTargets(this.#sample);
    this.#coilHzEnv = this.#targets.coilHz;
    this.#forceTs = options?.forceTs === true;
    this.#nsvf = createMaglevTransitNsvf(this.#sample.seed || 1, this.#forceTs);
    this.#initNsvf();
  }

  #initNsvf(): void {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    this.#nsvf.reset(this.#sample.seed || 1);
    i32[NSVF_I32_AUX_QUADS] = 3; // 0..7 = 4x2 detents, 8..9 = coil 1st+3rd, 10 = brake whine
    f32[NSVF_F32_KNEE] = 0.72;
    f32[NSVF_F32_CEIL] = 0.98;
    f32[NSVF_F32_MASTER_ENV] = 0;
    f32[NSVF_F32_MASTER_TGT] = 0;
    f32[NSVF_F32_MASTER_ALPHA] = this.#smoothAlpha;
    f32[NSVF_F32_MASTER_LP_ALPHA] = 1;

    for (let s = 8; s <= 10; s++) {
      f32[NSVF_AUX_DECAY + s] = this.#smoothAlpha;
      f32[NSVF_AUX_PANL + s] = 1;
      f32[NSVF_AUX_PANR + s] = 1;
      f32[NSVF_AUX_SWEEP + s] = 1;
    }

    // Rim-wall wind shear stereo BP lanes 2 & 3 (0 in vacuum).
    this.#nsvf.configureBand1(2, this.#sr, {
      cutoffHz: 680,
      q: 1.15,
      bpW: 1,
      targetEnv: this.#targets.active ? this.#targets.rimWindShear : 0,
      alpha: this.#smoothAlpha,
      panL: 0.2,
      panR: 0,
      pink: 0,
    });
    this.#nsvf.configureBand1(3, this.#sr, {
      cutoffHz: 740,
      q: 1.15,
      bpW: 1,
      targetEnv: this.#targets.active ? this.#targets.rimWindShear : 0,
      alpha: this.#smoothAlpha,
      panL: 0,
      panR: 0.2,
      pink: 0,
    });
    this.#lastBulkheadRate = -1;
    this.#syncBand1Tube();
  }

  #syncBand1Tube(): void {
    const t = this.#targets;
    const rate = t.reducedMotion ? t.bulkheadRateHz * 0.45 : t.bulkheadRateHz;
    if (Math.abs(rate - this.#lastBulkheadRate) <= 0.005) return;
    this.#lastBulkheadRate = rate;
    const tgtTube = t.active ? t.tubeWhoosh : 0;
    this.#nsvf.configureBand1(0, this.#sr, {
      cutoffHz: 220,
      q: 1.8,
      bpW: 1,
      targetEnv: tgtTube,
      alpha: this.#smoothAlpha,
      panL: 0.22 * 1.03,
      panR: 0,
      pink: 0,
      lfoHz: rate,
      lfoDepth: 0.35,
    });
    this.#nsvf.configureBand1(1, this.#sr, {
      cutoffHz: 220,
      q: 1.8,
      bpW: 1,
      targetEnv: tgtTube,
      alpha: this.#smoothAlpha,
      panL: 0,
      panR: 0.22 * 0.97,
      pink: 0,
      lfoHz: rate,
      lfoDepth: 0.35,
    });
  }

  get sample(): Readonly<TransitMaglevSample> {
    return this.#sample;
  }

  get targets(): Readonly<TransitMaglevTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<TransitMaglevSampleInput> | null | undefined): TransitMaglevTargets {
    mergeTransitMaglevSample(this.#sample, patch);
    this.#targets = computeTransitMaglevTargets(this.#sample);
    this.#syncBand1Tube();
    return this.#targets;
  }

  triggerStationDetent(strength = 0.8, pan = 0): void {
    if (!this.#targets.canConduct) return;
    const s = clampFinite(strength, 0.05, 1, 0.8);
    const p = this.#targets.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const slot = this.#nextDetentSlot;
    this.#nextDetentSlot = (slot + 1) % TRANSIT_MAGLEV_MAX_DETENTS;

    const amp = s * 0.24;
    const decay = Math.exp(-this.#dt / 0.36);
    const angle = (p + 1) * (Math.PI * 0.25);
    const panL = Math.cos(angle);
    const panR = Math.sin(angle);

    const s0 = slot * 2;
    const s1 = s0 + 1;
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;

    i32[NSVF_AUX_ACTIVE + s0] = -1;
    f32[NSVF_AUX_PHASE + s0] = 0;
    f32[NSVF_AUX_INC + s0] = 293.66 * this.#dt;
    f32[NSVF_AUX_SWEEP + s0] = 1;
    f32[NSVF_AUX_ENV + s0] = amp * 0.6;
    f32[NSVF_AUX_DECAY + s0] = decay;
    f32[NSVF_AUX_TARGET + s0] = -1;
    f32[NSVF_AUX_PANL + s0] = panL;
    f32[NSVF_AUX_PANR + s0] = panR;

    i32[NSVF_AUX_ACTIVE + s1] = -1;
    f32[NSVF_AUX_PHASE + s1] = 0;
    f32[NSVF_AUX_INC + s1] = 440 * this.#dt;
    f32[NSVF_AUX_SWEEP + s1] = 1;
    f32[NSVF_AUX_ENV + s1] = amp * 0.4;
    f32[NSVF_AUX_DECAY + s1] = decay;
    f32[NSVF_AUX_TARGET + s1] = -1;
    f32[NSVF_AUX_PANL + s1] = panL;
    f32[NSVF_AUX_PANR + s1] = panR;

    this.#detentCount++;
  }

  reset(): void {
    this.#coilEnv = 0;
    this.#brakeEnv = 0;
    this.#peakAbs = 0;
    this.#coilHzEnv = this.#targets.coilHz;
    this.#initNsvf();
  }

  stats(): TransitMaglevStats {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let activeDetents = 0;
    for (let i = 0; i < TRANSIT_MAGLEV_MAX_DETENTS; i++) {
      if (i32[NSVF_AUX_ACTIVE + i * 2] !== 0 && (f32[NSVF_AUX_ENV + i * 2] ?? 0) > SILENT_ENV_EPS) {
        activeDetents++;
      }
    }
    return {
      blocks: this.#blocks,
      activeDetents,
      detentCount: this.#detentCount,
      coilEnv: this.#coilEnv,
      tubeEnv: f32[NSVF_F32_ENV4] ?? 0,
      rimEnv: f32[NSVF_F32_ENV4 + 2] ?? 0,
      peakAbs: this.#peakAbs,
    };
  }

  renderBlock(outL: Float32Array, outR?: Float32Array | null): void {
    const n = outR ? Math.min(outL.length, outR.length) : outL.length;
    if (n <= 0) return;
    this.#blocks++;

    const t = this.#targets;
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;

    if (!t.canConduct) {
      for (let k = 0; k < 4; k++) {
        f32[NSVF_F32_ENV4 + k] = 0;
        f32[NSVF_F32_TGT_ENV4 + k] = 0;
      }
      for (let s = 0; s <= 10; s++) {
        i32[NSVF_AUX_ACTIVE + s] = 0;
        f32[NSVF_AUX_ENV + s] = 0;
      }
      f32[NSVF_F32_MASTER_ENV] = 0;
      f32[NSVF_F32_MASTER_TGT] = 0;
      this.#coilEnv = 0;
      this.#brakeEnv = 0;
      outL.fill(0, 0, n);
      if (outR && outR !== outL) outR.fill(0, 0, n);
      return;
    }

    let activeDetents = 0;
    for (let i = 0; i < TRANSIT_MAGLEV_MAX_DETENTS; i++) {
      if (i32[NSVF_AUX_ACTIVE + i * 2] !== 0 && (f32[NSVF_AUX_ENV + i * 2] ?? 0) > SILENT_ENV_EPS) {
        activeDetents++;
      }
    }
    const tubeEnv = f32[NSVF_F32_ENV4] ?? 0;
    const rimEnv = f32[NSVF_F32_ENV4 + 2] ?? 0;

    if (
      !t.active &&
      activeDetents === 0 &&
      this.#coilEnv <= SILENT_ENV_EPS &&
      tubeEnv <= SILENT_ENV_EPS &&
      rimEnv <= SILENT_ENV_EPS &&
      this.#brakeEnv <= SILENT_ENV_EPS
    ) {
      this.#coilEnv = 0;
      this.#brakeEnv = 0;
      for (let k = 0; k < 4; k++) f32[NSVF_F32_ENV4 + k] = 0;
      for (let s = 0; s <= 10; s++) {
        i32[NSVF_AUX_ACTIVE + s] = 0;
        f32[NSVF_AUX_ENV + s] = 0;
      }
      f32[NSVF_F32_MASTER_ENV] = 0;
      f32[NSVF_F32_MASTER_TGT] = 0;
      outL.fill(0, 0, n);
      if (outR && outR !== outL) outR.fill(0, 0, n);
      return;
    }

    this.#syncBand1Tube();
    const mono = t.monoAudio || !outR || outR === outL;
    const targetCoil = t.active ? t.coilHum : 0;
    const targetTube = t.active ? t.tubeWhoosh : 0;
    const targetRim = t.active ? t.rimWindShear : 0;
    const targetBrake = t.active ? t.brakeWhine : 0;
    const targetGain = t.active ? t.masterGain : activeDetents > 0 ? t.masterGain : 0;

    f32[NSVF_F32_TGT_ENV4] = targetTube;
    f32[NSVF_F32_TGT_ENV4 + 1] = targetTube;
    f32[NSVF_F32_TGT_ENV4 + 2] = targetRim;
    f32[NSVF_F32_TGT_ENV4 + 3] = targetRim;
    f32[NSVF_F32_MASTER_TGT] = targetGain;
    i32[NSVF_I32_MONO] = mono ? 1 : 0;

    const useWasm = !this.#forceTs && isMaglevTransitWasmAvailable() && this.#nsvf.views !== null;
    let peak = this.#peakAbs;
    let offset = 0;

    while (offset < n) {
      const chunk = Math.min(MAGLEV_TRANSIT_MAX_WASM_BLOCK, n - offset);
      const blockAlpha = 1 - Math.exp(-(chunk * this.#dt) / SMOOTH_TAU_S);
      this.#coilEnv += (targetCoil - this.#coilEnv) * blockAlpha;
      this.#coilHzEnv += (t.coilHz - this.#coilHzEnv) * blockAlpha;
      this.#brakeEnv += (targetBrake - this.#brakeEnv) * blockAlpha;

      f32[NSVF_AUX_INC + 8] = this.#coilHzEnv * this.#dt;
      f32[NSVF_AUX_INC + 9] = this.#coilHzEnv * 3 * this.#dt;
      f32[NSVF_AUX_INC + 10] = (this.#coilHzEnv * 2.5 + 140) * this.#dt;
      f32[NSVF_AUX_TARGET + 8] = targetCoil * 0.16 * 0.74;
      f32[NSVF_AUX_TARGET + 9] = targetCoil * 0.16 * 0.26;
      f32[NSVF_AUX_TARGET + 10] = targetBrake * 0.08;

      for (let s = 8; s <= 10; s++) {
        if (
          (f32[NSVF_AUX_TARGET + s] ?? 0) > SILENT_ENV_EPS ||
          (f32[NSVF_AUX_ENV + s] ?? 0) > SILENT_ENV_EPS
        ) {
          i32[NSVF_AUX_ACTIVE + s] = -1;
        } else {
          i32[NSVF_AUX_ACTIVE + s] = 0;
          f32[NSVF_AUX_ENV + s] = 0;
        }
      }

      if (useWasm) {
        this.#nsvf.renderBlock(chunk);
      } else {
        runNoiseSvfSimdTs(i32, this.#nsvf.u32, f32, this.#nsvf.outL, this.#nsvf.outR, chunk);
      }
      const cPeak = f32[NSVF_F32_PEAK] ?? 0;
      if (cPeak > peak) peak = cPeak;

      if (
        chunk === 128 &&
        outL.length >= offset + 128 &&
        (!outR || outR === outL || outR.length >= offset + 128)
      ) {
        outL.set(this.#nsvf.outL128, offset);
        if (outR && outR !== outL) outR.set(mono ? this.#nsvf.outL128 : this.#nsvf.outR128, offset);
      } else {
        const wL = this.#nsvf.outL;
        const wR = this.#nsvf.outR;
        for (let k = 0; k < chunk; k++) {
          outL[offset + k] = wL[k] ?? 0;
          if (outR && outR !== outL) outR[offset + k] = mono ? (wL[k] ?? 0) : (wR[k] ?? 0);
        }
      }
      offset += chunk;
    }

    if (!t.active) {
      if (this.#coilEnv <= SILENT_ENV_EPS) this.#coilEnv = 0;
      if (this.#brakeEnv <= SILENT_ENV_EPS) this.#brakeEnv = 0;
    }
    this.#peakAbs = peak;
  }
}
