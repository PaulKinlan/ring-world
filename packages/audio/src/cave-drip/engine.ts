// Zero-allocation procedural DSP engine for `CaveDripProcessor`
// (`arcward-cave-drip`, 28th registered AudioWorkletProcessor, M3 Subterranean Karst & Undercroft).
// Uses shared Fixed-Width v128 SIMD (`noise-svf-simd`) with transparent pure-TS mirror fallback.
import { nextXorshift32 } from '../dsp-wasm/dsp-shared.ts';
import { clampFinite, safeSampleRate, TWO_PI } from '../soundscape/dsp.ts';
import {
  CAVE_DRIP_MAX_VOICES,
  type CaveDripSample,
  type CaveDripSampleInput,
  type CaveDripStats,
  type CaveDripTargets,
  computeCaveDripTargets,
  emptyCaveDripSample,
  mergeCaveDripSample,
  sanitizeCaveDripSample,
} from './types.ts';
import {
  CAVE_DRIP_WASM_MAX_FRAMES,
  createCaveDripNsvf,
  isCaveDripWasmEnabled,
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
} from './wasm/index.ts';

const SILENT_ENV_EPS = 1e-6;
const SMOOTH_TAU_S = 0.045;
const RUMBLE_TAU_S = 0.42;

/**
 * Real-time zero-allocation procedural DSP engine synthesizing:
 * 1) Subterranean cavern air & draft breath (stereo depth-coupled TPT SVF bandpass)
 * 2) Metallic Builders' Undercroft resonant fifth hum (WCAG-safe slow LFO)
 * 3) Fixed 6-voice rising-pitch stalactite water drips & cenote plinks with cavern stereo reflections
 * 4) Distant subterranean rockfall / settling rumble voice
 */
export class CaveDripEngine {
  readonly #sr: number;
  readonly #dt: number;
  readonly #smoothAlpha: number;
  readonly #rumbleDecayAlpha: number;
  readonly #sample: CaveDripSample;
  #targets: CaveDripTargets;

  readonly #nsvf: NoiseSvfSimdInstance;
  #rng: number;
  #nextVoiceSlot = 0;

  #lastDraftHz = -1;
  #lastDraftQ = -1;
  #lastHumHz = -1;
  #humLfoPhase = 0;

  #blocks = 0;
  #dripCount = 0;
  #rumbleCount = 0;
  #peakAbs = 0;

  constructor(sampleRate: number, initialSample?: Readonly<CaveDripSampleInput>) {
    this.#sr = safeSampleRate(sampleRate);
    this.#dt = 1 / this.#sr;
    this.#smoothAlpha = 1 - Math.exp(-this.#dt / SMOOTH_TAU_S);
    this.#rumbleDecayAlpha = 1 - Math.exp(-this.#dt / RUMBLE_TAU_S);
    this.#sample = sanitizeCaveDripSample(initialSample, emptyCaveDripSample());
    this.#targets = computeCaveDripTargets(this.#sample);
    this.#rng = this.#sample.seed >>> 0 || 1;
    this.#nsvf = createCaveDripNsvf(this.#rng);
    this.#initNsvf();
  }

  #nextFloat(): number {
    this.#rng = nextXorshift32(this.#rng);
    return (this.#rng >>> 0) / 2_147_483_648 - 1;
  }

  #initNsvf(): void {
    const f32 = this.#nsvf.f32;
    const i32 = this.#nsvf.i32;
    this.#nsvf.reset(this.#rng);
    i32[NSVF_I32_AUX_QUADS] = 2; // slots 0..5 = drips, slots 6..7 = undercroft hum A/B
    f32[NSVF_F32_KNEE] = 0.72;
    f32[NSVF_F32_CEIL] = 0.98;
    f32[NSVF_F32_MASTER_ENV] = 0;
    f32[NSVF_F32_MASTER_TGT] = 0;
    f32[NSVF_F32_MASTER_ALPHA] = this.#smoothAlpha;
    f32[NSVF_F32_MASTER_LP_ALPHA] = 1;
    for (let k = 0; k < 2; k++) {
      f32[NSVF_F32_ALPHA4 + k] = this.#smoothAlpha;
      f32[NSVF_F32_TGT_ENV4 + k] = 0;
    }
    // Lanes 2 & 3 carry exponentially decaying stereo rockfall rumble LP band.
    for (let k = 2; k < 4; k++) {
      f32[NSVF_F32_ALPHA4 + k] = this.#rumbleDecayAlpha;
      f32[NSVF_F32_TGT_ENV4 + k] = 0;
    }
    this.#nsvf.configureBand2(2, this.#sr, {
      cutoffHz: 95,
      q: 0.85,
      lpW: 1,
      gain: 1,
      panL: 1,
      panR: 0,
    });
    this.#nsvf.configureBand2(3, this.#sr, {
      cutoffHz: 95,
      q: 0.85,
      lpW: 1,
      gain: 1,
      panL: 0,
      panR: 1,
    });
    this.#nsvf.configureBand1(2, this.#sr, {
      cutoffHz: 95,
      q: 0.85,
      bpW: 0,
      targetEnv: 0,
      alpha: this.#rumbleDecayAlpha,
      panL: 0,
      panR: 0,
      pink: 0,
    });
    this.#nsvf.configureBand1(3, this.#sr, {
      cutoffHz: 95,
      q: 0.85,
      bpW: 0,
      targetEnv: 0,
      alpha: this.#rumbleDecayAlpha,
      panL: 0,
      panR: 0,
      pink: 0,
    });
    this.#lastDraftHz = -1;
    this.#lastDraftQ = -1;
    this.#lastHumHz = -1;
    this.#syncFilters();
  }

  #syncFilters(): void {
    const t = this.#targets;
    if (
      Math.abs(t.draftHz - this.#lastDraftHz) > 2 ||
      Math.abs(t.draftQ - this.#lastDraftQ) > 0.08
    ) {
      this.#lastDraftHz = t.draftHz;
      this.#lastDraftQ = t.draftQ;
      const targetDraft = t.active ? t.cavernDraft : 0;
      this.#nsvf.configureBand1(0, this.#sr, {
        cutoffHz: t.draftHz,
        q: t.draftQ,
        bpW: 1,
        targetEnv: targetDraft,
        alpha: this.#smoothAlpha,
        panL: 0.19,
        panR: 0,
        pink: 0,
      });
      this.#nsvf.configureBand1(1, this.#sr, {
        cutoffHz: t.draftHz * 1.07,
        q: t.draftQ,
        bpW: 1,
        targetEnv: targetDraft,
        alpha: this.#smoothAlpha,
        panL: 0,
        panR: 0.19,
        pink: 0,
      });
    }
    if (Math.abs(t.humRootHz - this.#lastHumHz) > 0.5) {
      this.#lastHumHz = t.humRootHz;
      const f32 = this.#nsvf.f32;
      f32[NSVF_AUX_INC + 6] = t.humRootHz * this.#dt;
      f32[NSVF_AUX_INC + 7] = t.humRootHz * 1.498 * this.#dt;
      f32[NSVF_AUX_DECAY + 6] = this.#smoothAlpha;
      f32[NSVF_AUX_DECAY + 7] = this.#smoothAlpha;
      f32[NSVF_AUX_PANL + 6] = 1;
      f32[NSVF_AUX_PANR + 6] = 1;
      f32[NSVF_AUX_PANL + 7] = 1;
      f32[NSVF_AUX_PANR + 7] = 1;
      f32[NSVF_AUX_SWEEP + 6] = 1;
      f32[NSVF_AUX_SWEEP + 7] = 1;
    }
  }

  get sample(): Readonly<CaveDripSample> {
    return this.#sample;
  }

  get targets(): Readonly<CaveDripTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<CaveDripSampleInput> | null | undefined): CaveDripTargets {
    mergeCaveDripSample(this.#sample, patch);
    this.#targets = computeCaveDripTargets(this.#sample);
    this.#syncFilters();
    return this.#targets;
  }

  /** Queues a rising-pitch stalactite water drip with stereo cavern reflection (vacuum-gated). */
  triggerCaveDrip(strength = 0.72, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent) return;
    const s = clampFinite(strength, 0.05, 1, 0.72);
    const p = this.#targets.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const ps = clampFinite(pitchScale, 0.5, 2, 1);
    const slot = this.#nextVoiceSlot;
    this.#nextVoiceSlot = (slot + 1) % CAVE_DRIP_MAX_VOICES;

    const u1 = (this.#nextFloat() + 1) * 0.5;
    const u2 = (this.#nextFloat() + 1) * 0.5;
    const baseHz =
      (this.#targets.dripPitchMinHz +
        u1 * (this.#targets.dripPitchMaxHz - this.#targets.dripPitchMinHz)) *
      ps;
    const clampedHz = Math.min(this.#sr * 0.35, Math.max(220, baseHz));
    const decayS = 0.018 + u2 * 0.028;

    const angle = (p + 1) * (Math.PI * 0.25);
    const panL = Math.cos(angle);
    const panR = Math.sin(angle);

    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    i32[NSVF_AUX_ACTIVE + slot] = -1;
    f32[NSVF_AUX_PHASE + slot] = 0;
    f32[NSVF_AUX_INC + slot] = clampedHz * this.#dt;
    // Exponential per-sample sweep approximating +48% glide over `decayS`.
    f32[NSVF_AUX_SWEEP + slot] = Math.exp(Math.log(1.48) * (this.#dt / decayS));
    f32[NSVF_AUX_ENV + slot] = s * 0.24;
    f32[NSVF_AUX_DECAY + slot] = Math.exp(-this.#dt / decayS);
    f32[NSVF_AUX_TARGET + slot] = -1;
    // Direct drip + soft opposite-ear cavern wall early reflection.
    f32[NSVF_AUX_PANL + slot] = panL + panR * 0.22;
    f32[NSVF_AUX_PANR + slot] = panR + panL * 0.22;
    this.#dripCount++;
  }

  /** Queues a distant subterranean settling / rockfall rumble (vacuum-gated). */
  triggerRockfallRumble(strength = 0.68, pan = 0): void {
    if (this.#targets.vacuumSilent) return;
    const s = clampFinite(strength, 0.05, 1, 0.68);
    const p = this.#targets.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    this.#nextVoiceSlot = (this.#nextVoiceSlot + 1) % CAVE_DRIP_MAX_VOICES;

    const angle = (p + 1) * (Math.PI * 0.25);
    const panL = Math.cos(angle);
    const panR = Math.sin(angle);

    const f32 = this.#nsvf.f32;
    const amp = s * 0.28;
    f32[NSVF_F32_ENV4 + 2] = Math.min(1, (f32[NSVF_F32_ENV4 + 2] ?? 0) + amp * panL);
    f32[NSVF_F32_ENV4 + 3] = Math.min(1, (f32[NSVF_F32_ENV4 + 3] ?? 0) + amp * panR);
    this.#rumbleCount++;
  }

  reset(): void {
    this.#humLfoPhase = 0;
    this.#peakAbs = 0;
    this.#initNsvf();
  }

  stats(): CaveDripStats {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let activeVoices = 0;
    for (let k = 0; k < CAVE_DRIP_MAX_VOICES; k++) {
      if (i32[NSVF_AUX_ACTIVE + k] !== 0 && (f32[NSVF_AUX_ENV + k] ?? 0) > SILENT_ENV_EPS) {
        activeVoices++;
      }
    }
    if ((f32[NSVF_F32_ENV4 + 2] ?? 0) + (f32[NSVF_F32_ENV4 + 3] ?? 0) > SILENT_ENV_EPS) {
      activeVoices = Math.min(CAVE_DRIP_MAX_VOICES, activeVoices + 1);
    }
    const humBase = 0.07 * 0.64 * 0.74;
    const humEnv = humBase > 0 ? Math.min(1, (f32[NSVF_AUX_ENV + 6] ?? 0) / humBase) : 0;
    return {
      blocks: this.#blocks,
      activeVoices,
      dripCount: this.#dripCount,
      rumbleCount: this.#rumbleCount,
      draftEnv: f32[NSVF_F32_ENV4] ?? 0,
      humEnv,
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

    if (t.vacuumSilent) {
      for (let k = 0; k < CAVE_DRIP_MAX_VOICES; k++) {
        i32[NSVF_AUX_ACTIVE + k] = 0;
        f32[NSVF_AUX_ENV + k] = 0;
      }
      f32[NSVF_F32_ENV4 + 2] = 0;
      f32[NSVF_F32_ENV4 + 3] = 0;
    }

    let activeVoices = 0;
    for (let k = 0; k < CAVE_DRIP_MAX_VOICES; k++) {
      if (i32[NSVF_AUX_ACTIVE + k] !== 0 && (f32[NSVF_AUX_ENV + k] ?? 0) > SILENT_ENV_EPS) {
        activeVoices++;
      }
    }
    const rumbleLevel = (f32[NSVF_F32_ENV4 + 2] ?? 0) + (f32[NSVF_F32_ENV4 + 3] ?? 0);
    if (rumbleLevel > SILENT_ENV_EPS) activeVoices++;

    const draftEnv = f32[NSVF_F32_ENV4] ?? 0;
    const humEnvA = f32[NSVF_AUX_ENV + 6] ?? 0;

    if (
      !t.active &&
      activeVoices === 0 &&
      draftEnv <= SILENT_ENV_EPS &&
      humEnvA <= SILENT_ENV_EPS
    ) {
      f32[NSVF_F32_ENV4] = 0;
      f32[NSVF_F32_ENV4 + 1] = 0;
      f32[NSVF_F32_ENV4 + 2] = 0;
      f32[NSVF_F32_ENV4 + 3] = 0;
      f32[NSVF_AUX_ENV + 6] = 0;
      f32[NSVF_AUX_ENV + 7] = 0;
      i32[NSVF_AUX_ACTIVE + 6] = 0;
      i32[NSVF_AUX_ACTIVE + 7] = 0;
      f32[NSVF_F32_MASTER_ENV] = 0;
      f32[NSVF_F32_MASTER_TGT] = 0;
      outL.fill(0, 0, n);
      if (outR && outR !== outL) outR.fill(0, 0, n);
      return;
    }

    this.#syncFilters();
    const dt = this.#dt;
    const mono = t.monoAudio || !outR || outR === outL;
    const rateScale = t.reducedMotion ? 0.45 : 1;

    if (t.active && t.dripRateHz > 0.05) {
      const prob = t.dripRateHz * (n * dt);
      const u = (this.#nextFloat() + 1) * 0.5;
      if (u < prob) {
        const pan = this.#nextFloat() * 0.82;
        const strength = 0.35 + 0.55 * ((this.#nextFloat() + 1) * 0.5);
        this.triggerCaveDrip(strength, pan, 1);
      }
    }

    const targetDraft = t.active ? t.cavernDraft : 0;
    const targetHum = t.active ? t.undercroftHum : 0;
    const targetGain = t.active ? t.masterGain : activeVoices > 0 ? t.masterGain : 0;

    f32[NSVF_F32_TGT_ENV4] = targetDraft;
    f32[NSVF_F32_TGT_ENV4 + 1] = targetDraft;
    f32[NSVF_F32_MASTER_TGT] = targetGain;
    i32[NSVF_I32_MONO] = mono ? 1 : 0;

    if (targetHum > SILENT_ENV_EPS || (f32[NSVF_AUX_ENV + 6] ?? 0) > SILENT_ENV_EPS) {
      i32[NSVF_AUX_ACTIVE + 6] = -1;
      i32[NSVF_AUX_ACTIVE + 7] = -1;
    } else {
      i32[NSVF_AUX_ACTIVE + 6] = 0;
      i32[NSVF_AUX_ACTIVE + 7] = 0;
    }

    const useWasm = isCaveDripWasmEnabled() && this.#nsvf.views !== null;
    let peak = this.#peakAbs;
    let offset = 0;

    while (offset < n) {
      const chunk = Math.min(CAVE_DRIP_WASM_MAX_FRAMES, n - offset);
      this.#humLfoPhase = (this.#humLfoPhase + 0.14 * rateScale * dt * chunk) % 1;
      const breathe = 0.74 + 0.26 * Math.sin(this.#humLfoPhase * TWO_PI);
      f32[NSVF_AUX_TARGET + 6] = targetHum * 0.07 * 0.64 * breathe;
      f32[NSVF_AUX_TARGET + 7] = targetHum * 0.07 * 0.36 * breathe;

      if (useWasm) {
        this.#nsvf.renderBlock(chunk);
      } else {
        runNoiseSvfSimdTs(i32, this.#nsvf.u32, f32, this.#nsvf.outL, this.#nsvf.outR, chunk);
      }
      const cPeak = f32[NSVF_F32_PEAK] ?? 0;
      if (cPeak > peak) peak = cPeak;

      if (chunk === 128) {
        outL.set(this.#nsvf.outL128, offset);
        if (outR && outR !== outL) {
          outR.set(mono ? this.#nsvf.outL128 : this.#nsvf.outR128, offset);
        }
      } else {
        const wL = this.#nsvf.outL;
        const wR = this.#nsvf.outR;
        for (let k = 0; k < chunk; k++) {
          outL[offset + k] = wL[k] ?? 0;
          if (outR && outR !== outL) {
            outR[offset + k] = mono ? (wL[k] ?? 0) : (wR[k] ?? 0);
          }
        }
      }
      offset += chunk;
    }

    this.#peakAbs = peak;
  }
}
