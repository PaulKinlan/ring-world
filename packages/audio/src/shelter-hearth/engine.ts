// Zero-allocation procedural DSP engine for `ShelterHearthProcessor`
// (`arcward-shelter-hearth`, 23rd registered AudioWorkletProcessor, M5 Modular Shelter Interior).
// Consolidated onto shared Fixed-Width v128 SIMD `noise-svf-simd` with TS mirror fallback.
import { nextXorshift32 } from '../dsp-wasm/dsp-shared.ts';
import { clampFinite, safeSampleRate, TWO_PI } from '../soundscape/dsp.ts';
import {
  computeShelterHearthTargets,
  emptyShelterHearthSample,
  mergeShelterHearthSample,
  SHELTER_HEARTH_MAX_EMBERS,
  type ShelterHearthSample,
  type ShelterHearthSampleInput,
  type ShelterHearthStats,
  type ShelterHearthTargets,
  sanitizeShelterHearthSample,
} from './types.ts';
import {
  createShelterHearthNsvf,
  isShelterHearthWasmAvailable,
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
  SHELTER_HEARTH_MAX_WASM_BLOCK,
} from './wasm/index.ts';

const SILENT_ENV_EPS = 1e-6;
const SMOOTH_TAU_S = 0.045;

export class ShelterHearthEngine {
  readonly #sr: number;
  readonly #dt: number;
  readonly #smoothAlpha: number;
  readonly #sample: ShelterHearthSample;
  #targets: ShelterHearthTargets;

  readonly #forceTs: boolean;
  readonly #nsvf: NoiseSvfSimdInstance;
  #rng: number;
  #nextEmberSlot = 0;

  #lastCutoffHz = -1;
  #creakEnv = 0;
  #beaconEnv = 0;
  #beaconLfoPhase = 0;

  #blocks = 0;
  #emberCount = 0;
  #peakAbs = 0;

  constructor(
    sampleRate: number,
    initialSample?: Readonly<ShelterHearthSampleInput>,
    options?: { readonly forceTs?: boolean },
  ) {
    this.#sr = safeSampleRate(sampleRate);
    this.#dt = 1 / this.#sr;
    this.#smoothAlpha = 1 - Math.exp(-this.#dt / SMOOTH_TAU_S);
    this.#sample = sanitizeShelterHearthSample(initialSample, emptyShelterHearthSample());
    this.#targets = computeShelterHearthTargets(this.#sample);
    this.#rng = this.#sample.seed >>> 0 || 1;
    this.#forceTs = options?.forceTs === true;
    this.#nsvf = createShelterHearthNsvf(this.#rng, this.#forceTs);
    this.#initNsvf();
  }

  #nextRng(): number {
    this.#rng = nextXorshift32(this.#rng);
    return (this.#rng >>> 0) / 2_147_483_648 - 1;
  }

  #initNsvf(): void {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    this.#nsvf.reset(this.#rng);
    i32[NSVF_I32_AUX_QUADS] = 3; // 0..5 = ember pops, 6..7 = hearth A/B, 8..9 = beacon A/B
    f32[NSVF_F32_KNEE] = 0.72;
    f32[NSVF_F32_CEIL] = 0.98;
    f32[NSVF_F32_MASTER_ENV] = 0;
    f32[NSVF_F32_MASTER_TGT] = 0;
    f32[NSVF_F32_MASTER_ALPHA] = this.#smoothAlpha;
    f32[NSVF_F32_MASTER_LP_ALPHA] = 1;

    // Lanes 0 & 1: ember warm LP bed + structural creak BP on band 2.
    this.#nsvf.configureBand1(0, this.#sr, {
      cutoffHz: 240,
      q: 0.8,
      lpW: 1,
      targetEnv: this.#targets.active ? this.#targets.emberBed : 0,
      alpha: this.#smoothAlpha,
      panL: 0.15,
      panR: 0.05,
      pink: 0,
    });
    this.#nsvf.configureBand1(1, this.#sr, {
      cutoffHz: 240,
      q: 0.8,
      lpW: 1,
      targetEnv: this.#targets.active ? this.#targets.emberBed : 0,
      alpha: this.#smoothAlpha,
      panL: 0.05,
      panR: 0.15,
      pink: 0,
    });
    this.#nsvf.configureBand2(0, this.#sr, {
      cutoffHz: 290,
      q: 4.2,
      bpW: 1,
      gain: 0,
      panL: 1,
      panR: 0.8,
    });

    // Aux slots 6..7 = hearth fundamental + 5th, 8..9 = beacon harmonic 5th (528/792 Hz).
    const beaconFreqs = [528, 792] as const;
    for (let s = 6; s <= 9; s++) {
      f32[NSVF_AUX_DECAY + s] = this.#smoothAlpha;
      f32[NSVF_AUX_PANL + s] = 1;
      f32[NSVF_AUX_PANR + s] = 1;
      f32[NSVF_AUX_SWEEP + s] = 1;
      if (s >= 8) {
        f32[NSVF_AUX_INC + s] = (beaconFreqs[s - 8] ?? 528) * this.#dt;
      }
    }
    this.#lastCutoffHz = -1;
    this.#syncStormFilter();
  }

  #syncStormFilter(): void {
    const t = this.#targets;
    if (Math.abs(t.stormCutoffHz - this.#lastCutoffHz) <= 2) return;
    this.#lastCutoffHz = t.stormCutoffHz;
    const tgtStorm = t.active ? t.muffledStorm : 0;
    this.#nsvf.configureBand1(2, this.#sr, {
      cutoffHz: t.stormCutoffHz,
      q: 0.72,
      lpW: 1,
      targetEnv: tgtStorm,
      alpha: this.#smoothAlpha,
      panL: 0.22,
      panR: 0,
      pink: 0,
    });
    this.#nsvf.configureBand1(3, this.#sr, {
      cutoffHz: Math.max(90, t.stormCutoffHz * 0.94),
      q: 0.72,
      lpW: 1,
      targetEnv: tgtStorm,
      alpha: this.#smoothAlpha,
      panL: 0,
      panR: 0.22,
      pink: 0,
    });
  }

  get sample(): Readonly<ShelterHearthSample> {
    return this.#sample;
  }

  get targets(): Readonly<ShelterHearthTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<ShelterHearthSampleInput> | null | undefined): ShelterHearthTargets {
    mergeShelterHearthSample(this.#sample, patch);
    this.#targets = computeShelterHearthTargets(this.#sample);
    this.#syncStormFilter();
    return this.#targets;
  }

  triggerEmberPop(strength = 0.72, pan = 0): void {
    const s = clampFinite(strength, 0.05, 1, 0.72);
    const p = this.#targets.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const slot = this.#nextEmberSlot;
    this.#nextEmberSlot = (slot + 1) % SHELTER_HEARTH_MAX_EMBERS;

    const u1 = (this.#nextRng() + 1) * 0.5;
    const u2 = (this.#nextRng() + 1) * 0.5;
    const amp = s * 0.24;
    const decayS = 0.006 + u1 * 0.016;
    const decay = Math.exp(-this.#dt / decayS);
    const freq = 1_450 + u2 * 2_750;
    const angle = (p + 1) * (Math.PI * 0.25);

    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    i32[NSVF_AUX_ACTIVE + slot] = -1;
    f32[NSVF_AUX_PHASE + slot] = 0;
    f32[NSVF_AUX_INC + slot] = freq * this.#dt;
    f32[NSVF_AUX_SWEEP + slot] = 1;
    f32[NSVF_AUX_ENV + slot] = amp;
    f32[NSVF_AUX_DECAY + slot] = decay;
    f32[NSVF_AUX_TARGET + slot] = -1;
    f32[NSVF_AUX_PANL + slot] = Math.cos(angle);
    f32[NSVF_AUX_PANR + slot] = Math.sin(angle);
    this.#emberCount++;
  }

  reset(): void {
    this.#creakEnv = 0;
    this.#beaconEnv = 0;
    this.#beaconLfoPhase = 0;
    this.#peakAbs = 0;
    this.#initNsvf();
  }

  stats(): ShelterHearthStats {
    const i32 = this.#nsvf.i32;
    const f32 = this.#nsvf.f32;
    let activeEmbers = 0;
    for (let i = 0; i < SHELTER_HEARTH_MAX_EMBERS; i++) {
      if (i32[NSVF_AUX_ACTIVE + i] !== 0 && (f32[NSVF_AUX_ENV + i] ?? 0) > SILENT_ENV_EPS) {
        activeEmbers++;
      }
    }
    return {
      blocks: this.#blocks,
      activeEmbers,
      emberCount: this.#emberCount,
      emberEnv: f32[NSVF_F32_ENV4] ?? 0,
      stormEnv: f32[NSVF_F32_ENV4 + 2] ?? 0,
      creakEnv: this.#creakEnv,
      beaconEnv: this.#beaconEnv,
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

    let activeEmbers = 0;
    for (let k = 0; k < SHELTER_HEARTH_MAX_EMBERS; k++) {
      if (i32[NSVF_AUX_ACTIVE + k] !== 0 && (f32[NSVF_AUX_ENV + k] ?? 0) > SILENT_ENV_EPS) {
        activeEmbers++;
      }
    }

    const emberEnv = f32[NSVF_F32_ENV4] ?? 0;
    const stormEnv = f32[NSVF_F32_ENV4 + 2] ?? 0;

    if (
      !t.active &&
      activeEmbers === 0 &&
      emberEnv <= 1e-5 &&
      stormEnv <= 1e-5 &&
      this.#creakEnv <= 1e-5 &&
      this.#beaconEnv <= 1e-5
    ) {
      for (let k = 0; k < 4; k++) f32[NSVF_F32_ENV4 + k] = 0;
      for (let s = 0; s <= 9; s++) {
        i32[NSVF_AUX_ACTIVE + s] = 0;
        f32[NSVF_AUX_ENV + s] = 0;
      }
      f32[NSVF_F32_BAND2_GAIN] = 0;
      f32[NSVF_F32_MASTER_ENV] = 0;
      f32[NSVF_F32_MASTER_TGT] = 0;
      this.#creakEnv = 0;
      this.#beaconEnv = 0;
      outL.fill(0, 0, n);
      if (outR && outR !== outL) outR.fill(0, 0, n);
      return;
    }

    this.#syncStormFilter();
    const dt = this.#dt;
    const mono = t.monoAudio || !outR || outR === outL;
    const rateScale = t.reducedMotion ? 0.45 : 1;

    if (t.active && t.emberBed > 0.05) {
      const popProb = t.emberBed * 2.8 * rateScale * (n * dt);
      const u = (this.#nextRng() + 1) * 0.5;
      if (u < popProb) {
        const pan = this.#nextRng() * 0.45;
        const strength = 0.35 + 0.55 * ((this.#nextRng() + 1) * 0.5) * t.emberBed;
        this.triggerEmberPop(strength, pan);
      }
    }

    const tgtEmber = t.active ? t.emberBed : 0;
    const tgtStorm = t.active ? t.muffledStorm : 0;
    const tgtCreak = t.active ? t.structureCreak : 0;
    const tgtBeacon = t.active ? t.beaconResonance : 0;
    const tgtGain = t.active ? t.masterGain : activeEmbers > 0 ? t.masterGain : 0;

    f32[NSVF_F32_TGT_ENV4] = tgtEmber;
    f32[NSVF_F32_TGT_ENV4 + 1] = tgtEmber;
    f32[NSVF_F32_TGT_ENV4 + 2] = tgtStorm;
    f32[NSVF_F32_TGT_ENV4 + 3] = tgtStorm;
    f32[NSVF_F32_MASTER_TGT] = tgtGain;
    i32[NSVF_I32_MONO] = mono ? 1 : 0;

    const hearthHzA = 96 + 18 * this.#sample.hearthWarmth;
    f32[NSVF_AUX_INC + 6] = hearthHzA * dt;
    f32[NSVF_AUX_INC + 7] = hearthHzA * 1.498 * dt;

    const useWasm = !this.#forceTs && isShelterHearthWasmAvailable() && this.#nsvf.views !== null;
    let peak = this.#peakAbs;
    let offset = 0;

    while (offset < n) {
      const chunk = Math.min(SHELTER_HEARTH_MAX_WASM_BLOCK, n - offset);
      const blockAlpha = 1 - Math.exp(-(chunk * dt) / SMOOTH_TAU_S);
      this.#creakEnv += (tgtCreak - this.#creakEnv) * blockAlpha;
      this.#beaconEnv += (tgtBeacon - this.#beaconEnv) * blockAlpha;
      this.#beaconLfoPhase = (this.#beaconLfoPhase + 0.12 * rateScale * dt * chunk) % 1;

      const swell = 0.72 + 0.28 * Math.sin(this.#beaconLfoPhase * TWO_PI);
      f32[NSVF_F32_BAND2_GAIN] = this.#creakEnv * 0.08;
      f32[NSVF_AUX_TARGET + 6] = tgtEmber * 0.06 * 0.66;
      f32[NSVF_AUX_TARGET + 7] = tgtEmber * 0.06 * 0.34;
      f32[NSVF_AUX_TARGET + 8] = tgtBeacon * 0.045 * swell * 0.62;
      f32[NSVF_AUX_TARGET + 9] = tgtBeacon * 0.045 * swell * 0.38;

      for (let s = 6; s <= 9; s++) {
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
      if ((f32[NSVF_F32_ENV4] ?? 0) <= 1e-5) f32[NSVF_F32_ENV4] = 0;
      if ((f32[NSVF_F32_ENV4 + 1] ?? 0) <= 1e-5) f32[NSVF_F32_ENV4 + 1] = 0;
      if ((f32[NSVF_F32_ENV4 + 2] ?? 0) <= 1e-5) f32[NSVF_F32_ENV4 + 2] = 0;
      if ((f32[NSVF_F32_ENV4 + 3] ?? 0) <= 1e-5) f32[NSVF_F32_ENV4 + 3] = 0;
      if (this.#creakEnv <= 1e-5) this.#creakEnv = 0;
      if (this.#beaconEnv <= 1e-5) this.#beaconEnv = 0;
    }
    this.#peakAbs = peak;
  }
}
