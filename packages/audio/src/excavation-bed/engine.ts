// Zero-allocation procedural DSP engine for `arcward-excavation-bed` (27th AudioWorklet, M5).
// Synthesizes stratum-specific surface crunch, airborne dust scatter (muted in vacuum),
// solid-conducted tool vibration, builder-alloy harmonic shimmer, and fixed 4-voice
// fracture bursts + O'Neill Option B Glass-Bay Protection chime ping.
import { clamp01, clampFinite, flushDenormal } from '../soundscape/dsp.ts';
import {
  computeExcavationBedTargets,
  EXCAVATION_BED_MAX_VOICES,
  type ExcavationBedSample,
  type ExcavationBedSampleInput,
  type ExcavationBedStats,
  type ExcavationBedTargets,
  type ExcavationStratum,
  emptyExcavationBedSample,
  isExcavationStratum,
  mergeExcavationBedSample,
  STRATUM_ACOUSTIC_PROFILES,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const SMOOTH_TAU_S = 0.045;
const SILENT_EPS = 1e-5;

function softClipSample(x: number): number {
  const a = Math.abs(x);
  if (a <= 0.85) return x;
  const excess = a - 0.85;
  const limited = 0.85 + (0.14 * excess) / (0.14 + excess);
  return x < 0 ? -limited : limited;
}

interface BurstVoice {
  active: boolean;
  isGlassPing: boolean;
  env: number;
  decayPerSample: number;
  phase1: number;
  phase2: number;
  inc1: number;
  inc2: number;
  noiseMix: number;
  panL: number;
  panR: number;
  ic1: number;
  ic2: number;
  g: number;
  k: number;
}

function makeBurstVoice(): BurstVoice {
  return {
    active: false,
    isGlassPing: false,
    env: 0,
    decayPerSample: 0.999,
    phase1: 0,
    phase2: 0,
    inc1: 0,
    inc2: 0,
    noiseMix: 0,
    panL: Math.SQRT1_2,
    panR: Math.SQRT1_2,
    ic1: 0,
    ic2: 0,
    g: 0.1,
    k: 0.5,
  };
}

export class ExcavationBedEngine {
  readonly #sampleRate: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #sample: ExcavationBedSample = emptyExcavationBedSample();
  #targets: ExcavationBedTargets = computeExcavationBedTargets(this.#sample);

  #rngL = 0x3e71_a4b5;
  #rngR = 0x7b3d_19c7;

  // Smoothed continuous envelopes & parameters (`45 ms` de-zippering).
  #crunchEnv = 0;
  #dustEnv = 0;
  #solidEnv = 0;
  #alloyEnv = 0;
  #gainEnv = 0.72;
  #crunchHz = 420;
  #resHz = 110;
  #pan = 0;

  // Oscillator phases for solid tool vibration & builder-alloy fifth shimmer.
  #solidPhase = 0;
  #alloyPhase1 = 0;
  #alloyPhase2 = 0;

  // Stereo TPT SVF states for surface crunch and airborne dust scatter.
  #crL1 = 0;
  #crL2 = 0;
  #crR1 = 0;
  #crR2 = 0;
  #duL1 = 0;
  #duL2 = 0;
  #duR1 = 0;
  #duR2 = 0;

  // Fixed 4-voice fracture burst / Option B glass-guard ping pool (zero per-block allocation).
  readonly #voices: readonly BurstVoice[] = Array.from(
    { length: EXCAVATION_BED_MAX_VOICES },
    makeBurstVoice,
  );
  #nextVoiceSlot = 0;

  #blocks = 0;
  #burstCount = 0;
  #glassGuardCount = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initial?: Readonly<ExcavationBedSampleInput>) {
    this.#sampleRate =
      Number.isFinite(sampleRate) && sampleRate >= 8_000 && sampleRate <= 192_000
        ? sampleRate
        : 48_000;
    this.#invSr = 1 / this.#sampleRate;
    this.#smoothAlpha = 1 - Math.exp(-this.#invSr / SMOOTH_TAU_S);
    if (initial) {
      this.setSample(initial);
    } else {
      this.#reseedRng(this.#sample.seed);
    }
  }

  get sample(): Readonly<ExcavationBedSample> {
    return this.#sample;
  }

  get targets(): Readonly<ExcavationBedTargets> {
    return this.#targets;
  }

  #reseedRng(seed: number): void {
    const s = seed >>> 0 || 0x3e71_a4b5;
    this.#rngL = s;
    this.#rngR = ((s ^ 0x5a5a_a5a5) + 0x9e37_79b9) >>> 0 || 0x7b3d_19c7;
  }

  #nextNoiseL(): number {
    let x = this.#rngL | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#rngL = x >>> 0 || 1;
    return this.#rngL * 4.656612875245797e-10 * 2 - 1;
  }

  #nextNoiseR(): number {
    let x = this.#rngR | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#rngR = x >>> 0 || 3;
    return this.#rngR * 4.656612875245797e-10 * 2 - 1;
  }

  setSample(patch: Readonly<ExcavationBedSampleInput> | null | undefined): ExcavationBedTargets {
    const prevSeed = this.#sample.seed;
    mergeExcavationBedSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#reseedRng(this.#sample.seed);
    }
    this.#targets = computeExcavationBedTargets(this.#sample);
    return this.#targets;
  }

  /**
   * Triggers a stratum-coupled fracture burst (`soil`, `basalt`, `calcite`, `builderAlloy`).
   * In hard vacuum, airborne crackle is attenuated down to solid-conducted tool impact.
   */
  triggerFractureBurst(
    stratum: ExcavationStratum = this.#sample.stratum,
    strength = 0.8,
    pan = this.#sample.pan,
  ): boolean {
    if (this.#targets.masterGain <= 1e-4) return false;
    const safeStratum = isExcavationStratum(stratum) ? stratum : 'soil';
    const profile = STRATUM_ACOUSTIC_PROFILES[safeStratum];
    const amp = clamp01(strength) * (this.#targets.reducedMotion ? 0.55 : 1);
    if (amp <= 0.01) return false;

    const slot = this.#voices[this.#nextVoiceSlot];
    if (!slot) return false;
    this.#nextVoiceSlot = (this.#nextVoiceSlot + 1) % EXCAVATION_BED_MAX_VOICES;

    const p = this.#targets.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const angle = (p + 1) * (Math.PI * 0.25);
    const vacAtten = this.#targets.inVacuum ? profile.solidConductGain * 0.5 : 1;

    slot.active = true;
    slot.isGlassPing = false;
    slot.env = amp * 0.55 * vacAtten;
    const tauS =
      safeStratum === 'builderAlloy'
        ? 0.28
        : safeStratum === 'calcite'
          ? 0.22
          : safeStratum === 'basalt'
            ? 0.16
            : 0.12;
    slot.decayPerSample = Math.exp(-this.#invSr / tauS);
    slot.phase1 = 0;
    slot.phase2 = 0;
    slot.inc1 = TWO_PI * profile.resonanceHz * this.#invSr;
    slot.inc2 = TWO_PI * profile.resonanceHz * 1.498 * this.#invSr;
    slot.noiseMix = this.#targets.inVacuum ? 0.15 : 1 - profile.alloyHarmonic * 0.65;
    slot.panL = Math.cos(angle);
    slot.panR = Math.sin(angle);
    slot.ic1 = 0;
    slot.ic2 = 0;
    slot.g = Math.tan(Math.PI * Math.min(profile.crunchHz * this.#invSr, 0.42));
    slot.k = 1 / Math.max(0.5, profile.crunchQ);
    this.#burstCount++;
    return true;
  }

  /**
   * Triggers a crisp crystalline double-harmonic ping when an excavator hits an O'Neill Option B
   * structural glass bay (`Hull Glass Protected — Cannot Excavate Window Bay`).
   * Conducts solidly through the tool even in thin/vacuum atmospheres.
   */
  triggerGlassGuardPing(strength = 0.85, pan = 0): boolean {
    if (this.#targets.masterGain <= 1e-4) return false;
    const amp = clamp01(strength) * (this.#targets.reducedMotion ? 0.55 : 1);
    if (amp <= 0.01) return false;

    const slot = this.#voices[this.#nextVoiceSlot];
    if (!slot) return false;
    this.#nextVoiceSlot = (this.#nextVoiceSlot + 1) % EXCAVATION_BED_MAX_VOICES;

    const p = this.#targets.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const angle = (p + 1) * (Math.PI * 0.25);

    slot.active = true;
    slot.isGlassPing = true;
    slot.env = amp * 0.48 * (this.#targets.inVacuum ? 0.65 : 1);
    slot.decayPerSample = Math.exp(-this.#invSr / 0.26);
    slot.phase1 = 0;
    slot.phase2 = 0;
    // Crystalline glass-bay guard interval (880 Hz + 1,318.5 Hz perfect fifth).
    slot.inc1 = TWO_PI * 880 * this.#invSr;
    slot.inc2 = TWO_PI * 1_318.5 * this.#invSr;
    slot.noiseMix = 0;
    slot.panL = Math.cos(angle);
    slot.panR = Math.sin(angle);
    slot.ic1 = 0;
    slot.ic2 = 0;
    slot.g = 0.1;
    slot.k = 0.5;
    this.#glassGuardCount++;
    return true;
  }

  reset(): void {
    this.#crunchEnv = 0;
    this.#dustEnv = 0;
    this.#solidEnv = 0;
    this.#alloyEnv = 0;
    this.#solidPhase = 0;
    this.#alloyPhase1 = 0;
    this.#alloyPhase2 = 0;
    this.#crL1 = 0;
    this.#crL2 = 0;
    this.#crR1 = 0;
    this.#crR2 = 0;
    this.#duL1 = 0;
    this.#duL2 = 0;
    this.#duR1 = 0;
    this.#duR2 = 0;
    for (let i = 0; i < this.#voices.length; i++) {
      const v = this.#voices[i];
      if (!v) continue;
      v.active = false;
      v.env = 0;
      v.ic1 = 0;
      v.ic2 = 0;
    }
    this.#peakAbs = 0;
  }

  #hasActiveVoice(): boolean {
    for (let i = 0; i < this.#voices.length; i++) {
      if (this.#voices[i]?.active) return true;
    }
    return false;
  }

  /** Renders one stereo block (typically 128 frames) in-place with zero allocations. */
  render(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const t = this.#targets;
    const anyVoice = this.#hasActiveVoice();

    // Exact `0.0000` silent fast-path when idle and all envelopes/bursts have settled.
    if (
      !t.active &&
      !anyVoice &&
      this.#crunchEnv < SILENT_EPS &&
      this.#dustEnv < SILENT_EPS &&
      this.#solidEnv < SILENT_EPS &&
      this.#alloyEnv < SILENT_EPS
    ) {
      this.#crunchEnv = 0;
      this.#dustEnv = 0;
      this.#solidEnv = 0;
      this.#alloyEnv = 0;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    const blockAlpha = 1 - Math.exp(-(frames * this.#invSr) / SMOOTH_TAU_S);
    this.#crunchHz += (t.crunchHz - this.#crunchHz) * blockAlpha;
    this.#resHz += (t.resonanceHz - this.#resHz) * blockAlpha;
    this.#pan += (t.pan - this.#pan) * blockAlpha;

    const gCr = Math.tan(Math.PI * Math.min(this.#crunchHz * this.#invSr, 0.42));
    const kCr = 0.45;
    const a1Cr = 1 / (1 + gCr * (gCr + kCr));
    const a2Cr = gCr * a1Cr;
    const a3Cr = gCr * a2Cr;

    const gDu = Math.tan(Math.PI * Math.min(2_600 * this.#invSr, 0.42));
    const kDu = 0.85;
    const a1Du = 1 / (1 + gDu * (gDu + kDu));
    const a2Du = gDu * a1Du;
    const a3Du = gDu * a2Du;

    const panAngle = (this.#pan + 1) * (Math.PI * 0.25);
    const panL = Math.cos(panAngle) * Math.SQRT2;
    const panR = Math.sin(panAngle) * Math.SQRT2;

    const solidInc = TWO_PI * (this.#resHz * 0.5) * this.#invSr;
    const alloyInc1 = TWO_PI * this.#resHz * this.#invSr;
    const alloyInc2 = TWO_PI * (this.#resHz * 1.498) * this.#invSr;
    const alpha = this.#smoothAlpha;
    const mono = t.monoAudio;

    let crEnv = this.#crunchEnv;
    let duEnv = this.#dustEnv;
    let soEnv = this.#solidEnv;
    let alEnv = this.#alloyEnv;
    let gEnv = this.#gainEnv;
    let crL1 = this.#crL1;
    let crL2 = this.#crL2;
    let crR1 = this.#crR1;
    let crR2 = this.#crR2;
    let duL1 = this.#duL1;
    let duL2 = this.#duL2;
    let duR1 = this.#duR1;
    let duR2 = this.#duR2;
    let solidPhase = this.#solidPhase;
    let alPhase1 = this.#alloyPhase1;
    let alPhase2 = this.#alloyPhase2;
    let peak = this.#peakAbs;

    for (let i = 0; i < frames; i++) {
      crEnv += (t.surfaceCrunch - crEnv) * alpha;
      duEnv += (t.airborneDust - duEnv) * alpha;
      soEnv += (t.solidConduct - soEnv) * alpha;
      alEnv += (t.alloyShimmer - alEnv) * alpha;
      gEnv += (t.masterGain - gEnv) * alpha;

      const nL = this.#nextNoiseL();
      const nR = mono ? nL : this.#nextNoiseR();
      let sigL = 0;
      let sigR = 0;

      // 1. Stratum surface crunch bandpass.
      if (crEnv > SILENT_EPS) {
        const v3L = nL - crL2;
        const v1L = a1Cr * crL1 + a2Cr * v3L;
        const v2L = crL2 + a2Cr * crL1 + a3Cr * v3L;
        crL1 = 2 * v1L - crL1;
        crL2 = 2 * v2L - crL2;

        const v3R = nR - crR2;
        const v1R = a1Cr * crR1 + a2Cr * v3R;
        const v2R = crR2 + a2Cr * crR1 + a3Cr * v3R;
        crR1 = 2 * v1R - crR1;
        crR2 = 2 * v2R - crR2;

        sigL += v1L * crEnv * panL * 0.45;
        sigR += v1R * crEnv * panR * 0.45;
      }

      // 2. Airborne dust scatter (strictly 0 in vacuum).
      if (duEnv > SILENT_EPS) {
        const v3L = nL - duL2;
        const v1L = a1Du * duL1 + a2Du * v3L;
        const v2L = duL2 + a2Du * duL1 + a3Du * v3L;
        duL1 = 2 * v1L - duL1;
        duL2 = 2 * v2L - duL2;

        const v3R = nR - duR2;
        const v1R = a1Du * duR1 + a2Du * v3R;
        const v2R = duR2 + a2Du * duR1 + a3Du * v3R;
        duR1 = 2 * v1R - duR1;
        duR2 = 2 * v2R - duR2;

        sigL += v1L * duEnv * 0.28;
        sigR += v1R * duEnv * 0.28;
      }

      // 3. Solid-conducted tool vibration (conducts cleanly in thin/vacuum atmospheres).
      if (soEnv > SILENT_EPS) {
        solidPhase += solidInc;
        if (solidPhase >= TWO_PI) solidPhase -= TWO_PI;
        const vib = Math.sin(solidPhase) * soEnv * 0.24;
        sigL += vib * panL;
        sigR += vib * panR;
      }

      // 4. Builder-alloy harmonic shimmer (perfect fifth overtone).
      if (alEnv > SILENT_EPS) {
        alPhase1 += alloyInc1;
        if (alPhase1 >= TWO_PI) alPhase1 -= TWO_PI;
        alPhase2 += alloyInc2;
        if (alPhase2 >= TWO_PI) alPhase2 -= TWO_PI;
        const shimmer = (0.65 * Math.sin(alPhase1) + 0.35 * Math.sin(alPhase2)) * alEnv * 0.26;
        sigL += shimmer * panL;
        sigR += shimmer * panR;
      }

      // 5. Fixed 4-voice fracture burst & Option B glass-bay guard ping pool.
      if (anyVoice) {
        for (let vIdx = 0; vIdx < EXCAVATION_BED_MAX_VOICES; vIdx++) {
          const v = this.#voices[vIdx];
          if (!v?.active) continue;
          v.phase1 += v.inc1;
          if (v.phase1 >= TWO_PI) v.phase1 -= TWO_PI;
          v.phase2 += v.inc2;
          if (v.phase2 >= TWO_PI) v.phase2 -= TWO_PI;
          const tone = 0.65 * Math.sin(v.phase1) + 0.35 * Math.sin(v.phase2);
          let sampleV = tone;
          if (!v.isGlassPing && v.noiseMix > 0.01) {
            const a1 = 1 / (1 + v.g * (v.g + v.k));
            const a2 = v.g * a1;
            const a3 = v.g * a2;
            const v3 = nL - v.ic2;
            const v1 = a1 * v.ic1 + a2 * v3;
            const v2 = v.ic2 + a2 * v.ic1 + a3 * v3;
            v.ic1 = 2 * v1 - v.ic1;
            v.ic2 = 2 * v2 - v.ic2;
            sampleV = tone * (1 - v.noiseMix) + v1 * v.noiseMix;
          }
          const outV = sampleV * v.env;
          sigL += outV * v.panL;
          sigR += outV * v.panR;
          v.env *= v.decayPerSample;
          if (v.env < SILENT_EPS) {
            v.active = false;
            v.env = 0;
            v.ic1 = 0;
            v.ic2 = 0;
          }
        }
      }

      let oL = softClipSample(sigL * gEnv);
      let oR = softClipSample(sigR * gEnv);
      if (mono) {
        const m = 0.5 * (oL + oR);
        oL = m;
        oR = m;
      }
      outL[i] = oL;
      outR[i] = oR;
      const aL = Math.abs(oL);
      const aR = Math.abs(oR);
      if (aL > peak) peak = aL;
      if (aR > peak) peak = aR;
    }

    this.#crunchEnv = flushDenormal(crEnv);
    this.#dustEnv = flushDenormal(duEnv);
    this.#solidEnv = flushDenormal(soEnv);
    this.#alloyEnv = flushDenormal(alEnv);
    this.#gainEnv = flushDenormal(gEnv);
    this.#crL1 = flushDenormal(crL1);
    this.#crL2 = flushDenormal(crL2);
    this.#crR1 = flushDenormal(crR1);
    this.#crR2 = flushDenormal(crR2);
    this.#duL1 = flushDenormal(duL1);
    this.#duL2 = flushDenormal(duL2);
    this.#duR1 = flushDenormal(duR1);
    this.#duR2 = flushDenormal(duR2);
    this.#solidPhase = solidPhase;
    this.#alloyPhase1 = alPhase1;
    this.#alloyPhase2 = alPhase2;
    this.#peakAbs = peak;
  }

  stats(): ExcavationBedStats {
    let activeVoices = 0;
    for (let i = 0; i < this.#voices.length; i++) {
      if (this.#voices[i]?.active) activeVoices++;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      burstCount: this.#burstCount,
      glassGuardCount: this.#glassGuardCount,
      crunchEnv: this.#crunchEnv,
      dustEnv: this.#dustEnv,
      alloyEnv: this.#alloyEnv,
      peakAbs: this.#peakAbs,
    };
  }
}
