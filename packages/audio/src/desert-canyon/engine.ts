// Pure, allocation-free stereo DSP engine for `DesertCanyonProcessor`
// (`arcward-desert-canyon`, 22nd registered procedural AudioWorklet):
//   1. Singing Sand Dune Booming Resonance (`65–105 Hz` warm geophysical dune hum)
//   2. Canyon & Hoodoo Aeolian Rock-Slot Whistle (gentle dual resonant gorge flutes)
//   3. Salt-Flat Thermal Crust Crackle (fixed-pool stochastic crystalline expansion ticks)
//   4. Near-Ground Sand-Saltation Whisper (wind-modulated granular hiss `< 80 m` AGL)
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

const TWO_PI = Math.PI * 2;
const SILENT_ENV_EPS = 1e-6;

function flushDenormal(x: number): number {
  return Math.abs(x) < 1e-24 ? 0 : x;
}

function softLimit(x: number): number {
  return x / (1 + 0.35 * Math.abs(x));
}

export class DesertCanyonEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #sample: DesertCanyonSample;
  #targets: DesertCanyonTargets;

  #rngState: number;
  #blocks = 0;
  #crackleCount = 0;
  #peakAbs = 0;

  // De-zippered envelopes (45 ms time constant).
  #envDune = 0;
  #envWhistle = 0;
  #envCrackle = 0;
  #envSaltation = 0;
  #envGain = 0;
  #envWind = 0;

  // 1. Singing Sand Dune oscillator & slow LFO state.
  #dunePhaseA = 0;
  #dunePhaseB = 0;
  #duneLfoPhase = 0;
  #duneLpL = 0;
  #duneLpR = 0;

  // 2. Dual Aeolian Canyon Rock-Slot SVF bandpass resonators + gust LFOs.
  #slotLowL = 0;
  #slotBandL = 0;
  #slotLowR = 0;
  #slotBandR = 0;
  #slotLfoL = 0;
  #slotLfoR = 1.7;

  // 3. Salt-Flat Thermal Crust Crackle fixed voice pool (zero allocations).
  readonly #crkActive = new Uint8Array(DESERT_CANYON_MAX_CRACKLES);
  readonly #crkPhase = new Float32Array(DESERT_CANYON_MAX_CRACKLES);
  readonly #crkPhaseInc = new Float32Array(DESERT_CANYON_MAX_CRACKLES);
  readonly #crkAmp = new Float32Array(DESERT_CANYON_MAX_CRACKLES);
  readonly #crkDecay = new Float32Array(DESERT_CANYON_MAX_CRACKLES);
  readonly #crkPanL = new Float32Array(DESERT_CANYON_MAX_CRACKLES);
  readonly #crkPanR = new Float32Array(DESERT_CANYON_MAX_CRACKLES);
  #crackleCooldownSamples = 0;

  // 4. Near-Ground Sand-Saltation high-band granular whisper filters.
  #saltPrevL = 0;
  #saltPrevR = 0;
  #saltLpL = 0;
  #saltLpR = 0;
  #saltGrainPhase = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<DesertCanyonSampleInput> | null) {
    this.#sr =
      Number.isFinite(sampleRate) && sampleRate >= 8_000 && sampleRate <= 192_000
        ? sampleRate
        : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#smoothAlpha = 1 - Math.exp(-1 / (0.045 * this.#sr));
    this.#sample = sanitizeDesertCanyonSample(initialSample, emptyDesertCanyonSample());
    this.#targets = computeDesertCanyonTargets(this.#sample);
    this.#rngState = this.#sample.seed >>> 0 || 0x5a17_d04e;
    this.#crackleCooldownSamples = Math.floor(0.08 * this.#sr);
  }

  get sample(): Readonly<DesertCanyonSample> {
    return this.#sample;
  }

  get targets(): Readonly<DesertCanyonTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<DesertCanyonSampleInput> | null | undefined): DesertCanyonTargets {
    mergeDesertCanyonSample(this.#sample, patch);
    this.#targets = computeDesertCanyonTargets(this.#sample);
    return this.#targets;
  }

  reset(): void {
    this.#rngState = this.#sample.seed >>> 0 || 0x5a17_d04e;
    this.#blocks = 0;
    this.#crackleCount = 0;
    this.#peakAbs = 0;
    this.#envDune = 0;
    this.#envWhistle = 0;
    this.#envCrackle = 0;
    this.#envSaltation = 0;
    this.#envGain = 0;
    this.#envWind = 0;
    this.#dunePhaseA = 0;
    this.#dunePhaseB = 0;
    this.#duneLfoPhase = 0;
    this.#duneLpL = 0;
    this.#duneLpR = 0;
    this.#slotLowL = 0;
    this.#slotBandL = 0;
    this.#slotLowR = 0;
    this.#slotBandR = 0;
    this.#slotLfoL = 0;
    this.#slotLfoR = 1.7;
    this.#crkActive.fill(0);
    this.#crkAmp.fill(0);
    this.#crackleCooldownSamples = Math.floor(0.08 * this.#sr);
    this.#saltPrevL = 0;
    this.#saltPrevR = 0;
    this.#saltLpL = 0;
    this.#saltLpR = 0;
    this.#saltGrainPhase = 0;
  }

  /** Manually triggers a single thermal salt-crust expansion crackle tick (useful for tests/workbench). */
  triggerCrackle(strength = 0.75, pan = 0): boolean {
    if (!this.#targets.active) return false;
    const clampedStrength = Number.isFinite(strength)
      ? Math.max(0.05, Math.min(1, strength))
      : 0.75;
    const clampedPan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
    return this.#spawnCrackleVoice(clampedStrength, clampedPan);
  }

  stats(): DesertCanyonStats {
    let activeCrackles = 0;
    for (let i = 0; i < DESERT_CANYON_MAX_CRACKLES; i++) {
      if (this.#crkActive[i] === 1) activeCrackles++;
    }
    return {
      blocks: this.#blocks,
      activeCrackles,
      crackleCount: this.#crackleCount,
      duneEnv: this.#envDune,
      whistleEnv: this.#envWhistle,
      saltationEnv: this.#envSaltation,
      peakAbs: this.#peakAbs,
    };
  }

  #nextRand01(): number {
    let x = this.#rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#rngState = x >>> 0 || 1;
    return (this.#rngState & 0x00ff_ffff) / 16_777_216;
  }

  #nextSigned(): number {
    return this.#nextRand01() * 2 - 1;
  }

  #spawnCrackleVoice(strength: number, pan: number): boolean {
    let slot = -1;
    for (let i = 0; i < DESERT_CANYON_MAX_CRACKLES; i++) {
      if (this.#crkActive[i] === 0) {
        slot = i;
        break;
      }
    }
    if (slot < 0) return false;
    const freqHz = 2_100 + this.#nextRand01() * 2_600;
    const decayS = 0.004 + this.#nextRand01() * 0.011;
    const angle = (pan + 1) * 0.25 * Math.PI;
    this.#crkActive[slot] = 1;
    this.#crkPhase[slot] = 0;
    this.#crkPhaseInc[slot] = TWO_PI * freqHz * this.#invSr;
    this.#crkAmp[slot] = 0.28 * strength;
    this.#crkDecay[slot] = Math.exp(-1 / (decayS * this.#sr));
    this.#crkPanL[slot] = Math.cos(angle);
    this.#crkPanR[slot] = Math.sin(angle);
    this.#crackleCount++;
    return true;
  }

  renderBlock(outL: Float32Array, outR: Float32Array): void {
    const n = Math.min(outL.length, outR.length);
    this.#blocks++;
    const t = this.#targets;

    // Strict 0.0000 silent fast-path when inactive and envelopes have decayed.
    const isSilentState =
      !t.active &&
      this.#envDune < SILENT_ENV_EPS &&
      this.#envWhistle < SILENT_ENV_EPS &&
      this.#envCrackle < SILENT_ENV_EPS &&
      this.#envSaltation < SILENT_ENV_EPS;
    if (isSilentState) {
      outL.fill(0, 0, n);
      outR.fill(0, 0, n);
      this.#envDune = 0;
      this.#envWhistle = 0;
      this.#envCrackle = 0;
      this.#envSaltation = 0;
      this.#envGain = 0;
      return;
    }

    const alpha = this.#smoothAlpha;
    const tgtDune = t.active ? t.singingDune : 0;
    const tgtWhistle = t.active ? t.canyonWhistle : 0;
    const tgtCrackle = t.active ? t.saltCrackle : 0;
    const tgtSaltation = t.active ? t.sandSaltation : 0;
    const tgtGain = t.active ? t.masterGain : 0;
    const tgtWind = t.windNorm;
    const reduced = t.reducedMotion;
    const mono = t.monoAudio;

    // Precompute block-rate filter coefficients from current smoothed wind.
    const lfoRateScale = reduced ? 0.3 : 1;
    const duneBaseHz = 72 + 24 * this.#envWind;
    const duneIncA = TWO_PI * duneBaseHz * this.#invSr;
    const duneIncB = TWO_PI * (duneBaseHz * 1.498) * this.#invSr;
    const duneLfoInc = TWO_PI * (0.14 * lfoRateScale) * this.#invSr;

    const slotLfoIncL = TWO_PI * (0.19 * lfoRateScale) * this.#invSr;
    const slotLfoIncR = TWO_PI * (0.23 * lfoRateScale) * this.#invSr;
    const slotFreqL = 320 + 210 * this.#envWind + 35 * Math.sin(this.#slotLfoL);
    const slotFreqR = 465 + 270 * this.#envWind + 42 * Math.sin(this.#slotLfoR);
    const fL = Math.min(0.45, 2 * Math.sin(Math.PI * slotFreqL * this.#invSr));
    const fR = Math.min(0.45, 2 * Math.sin(Math.PI * slotFreqR * this.#invSr));
    const slotQ = 0.24; // Smooth musical gorge resonance (never self-oscillates).

    const saltLpCoeff = Math.min(0.55, TWO_PI * (2_800 + 1_900 * this.#envWind) * this.#invSr);
    const saltGrainInc = TWO_PI * (4.2 * lfoRateScale) * this.#invSr;
    const duneLpCoeff = Math.min(0.25, TWO_PI * 190 * this.#invSr);

    let peak = 0;

    for (let i = 0; i < n; i++) {
      this.#envDune += alpha * (tgtDune - this.#envDune);
      this.#envWhistle += alpha * (tgtWhistle - this.#envWhistle);
      this.#envCrackle += alpha * (tgtCrackle - this.#envCrackle);
      this.#envSaltation += alpha * (tgtSaltation - this.#envSaltation);
      this.#envGain += alpha * (tgtGain - this.#envGain);
      this.#envWind += alpha * (tgtWind - this.#envWind);

      const whiteL = this.#nextSigned();
      const whiteR = this.#nextSigned();

      // 1. Singing Sand Dune Booming Resonance (65-105 Hz warm geophysical hum).
      let duneL = 0;
      let duneR = 0;
      if (this.#envDune > SILENT_ENV_EPS) {
        this.#dunePhaseA += duneIncA;
        if (this.#dunePhaseA >= TWO_PI) this.#dunePhaseA -= TWO_PI;
        this.#dunePhaseB += duneIncB;
        if (this.#dunePhaseB >= TWO_PI) this.#dunePhaseB -= TWO_PI;
        this.#duneLfoPhase += duneLfoInc;
        if (this.#duneLfoPhase >= TWO_PI) this.#duneLfoPhase -= TWO_PI;
        const swell = reduced ? 0.85 : 0.72 + 0.28 * Math.sin(this.#duneLfoPhase);
        const rawL =
          Math.sin(this.#dunePhaseA) * 0.68 + Math.sin(this.#dunePhaseB) * 0.22 + whiteL * 0.08;
        const rawR =
          Math.sin(this.#dunePhaseA + 0.35) * 0.68 +
          Math.sin(this.#dunePhaseB + 0.5) * 0.22 +
          whiteR * 0.08;
        this.#duneLpL += duneLpCoeff * (rawL - this.#duneLpL);
        this.#duneLpR += duneLpCoeff * (rawR - this.#duneLpR);
        const dg = this.#envDune * swell * 0.28;
        duneL = this.#duneLpL * dg;
        duneR = this.#duneLpR * dg;
      }

      // 2. Canyon & Hoodoo Aeolian Rock-Slot Whistle (dual resonant gorge flutes).
      let whistleL = 0;
      let whistleR = 0;
      if (this.#envWhistle > SILENT_ENV_EPS) {
        this.#slotLfoL += slotLfoIncL;
        if (this.#slotLfoL >= TWO_PI) this.#slotLfoL -= TWO_PI;
        this.#slotLfoR += slotLfoIncR;
        if (this.#slotLfoR >= TWO_PI) this.#slotLfoR -= TWO_PI;
        const highL = whiteL - this.#slotLowL - slotQ * this.#slotBandL;
        this.#slotBandL += fL * highL;
        this.#slotLowL += fL * this.#slotBandL;
        const highR = whiteR - this.#slotLowR - slotQ * this.#slotBandR;
        this.#slotBandR += fR * highR;
        this.#slotLowR += fR * this.#slotBandR;
        const modL = reduced ? 0.8 : 0.65 + 0.35 * Math.sin(this.#slotLfoL);
        const modR = reduced ? 0.8 : 0.65 + 0.35 * Math.sin(this.#slotLfoR);
        const wg = this.#envWhistle * 0.16;
        whistleL = (this.#slotBandL * modL * 0.78 + this.#slotBandR * modR * 0.22) * wg;
        whistleR = (this.#slotBandR * modR * 0.78 + this.#slotBandL * modL * 0.22) * wg;
      }

      // 3. Salt-Flat Thermal Crust Crackle (stochastic crystalline expansion ticks).
      let crackleL = 0;
      let crackleR = 0;
      if (this.#envCrackle > SILENT_ENV_EPS) {
        this.#crackleCooldownSamples--;
        if (this.#crackleCooldownSamples <= 0) {
          const minGapS = reduced ? 0.35 : 0.11;
          const randGapS = (reduced ? 0.85 : 0.42) * (1.25 - 0.65 * this.#envCrackle);
          this.#crackleCooldownSamples = Math.max(
            64,
            Math.floor((minGapS + this.#nextRand01() * randGapS) * this.#sr),
          );
          if (this.#nextRand01() < 0.35 + 0.55 * this.#envCrackle) {
            this.#spawnCrackleVoice(0.35 + 0.65 * this.#nextRand01(), this.#nextSigned() * 0.85);
          }
        }
        for (let v = 0; v < DESERT_CANYON_MAX_CRACKLES; v++) {
          if (this.#crkActive[v] === 0) continue;
          const phase = (this.#crkPhase[v] ?? 0) + (this.#crkPhaseInc[v] ?? 0);
          this.#crkPhase[v] = phase >= TWO_PI ? phase - TWO_PI : phase;
          const amp = (this.#crkAmp[v] ?? 0) * (this.#crkDecay[v] ?? 0.99);
          if (amp < 1e-4) {
            this.#crkActive[v] = 0;
            this.#crkAmp[v] = 0;
            continue;
          }
          this.#crkAmp[v] = amp;
          const sig = Math.sin(phase) * amp * this.#envCrackle;
          crackleL += sig * (this.#crkPanL[v] ?? Math.SQRT1_2);
          crackleR += sig * (this.#crkPanR[v] ?? Math.SQRT1_2);
        }
      }

      // 4. Near-Ground Sand-Saltation Whisper (wind-modulated granular hiss < 80 m AGL).
      let saltL = 0;
      let saltR = 0;
      if (this.#envSaltation > SILENT_ENV_EPS) {
        this.#saltGrainPhase += saltGrainInc;
        if (this.#saltGrainPhase >= TWO_PI) this.#saltGrainPhase -= TWO_PI;
        const hpL = whiteL - this.#saltPrevL;
        this.#saltPrevL = whiteL;
        const hpR = whiteR - this.#saltPrevR;
        this.#saltPrevR = whiteR;
        this.#saltLpL += saltLpCoeff * (hpL - this.#saltLpL);
        this.#saltLpR += saltLpCoeff * (hpR - this.#saltLpR);
        const flutter = reduced ? 0.85 : 0.78 + 0.22 * Math.sin(this.#saltGrainPhase);
        const sg = this.#envSaltation * flutter * 0.14;
        saltL = this.#saltLpL * sg;
        saltR = this.#saltLpR * sg;
      }

      let mixL = (duneL + whistleL + crackleL + saltL) * this.#envGain;
      let mixR = (duneR + whistleR + crackleR + saltR) * this.#envGain;
      if (mono) {
        const m = 0.5 * (mixL + mixR);
        mixL = m;
        mixR = m;
      }
      mixL = softLimit(mixL);
      mixR = softLimit(mixR);
      outL[i] = mixL;
      outR[i] = mixR;

      const absL = Math.abs(mixL);
      const absR = Math.abs(mixR);
      if (absL > peak) peak = absL;
      if (absR > peak) peak = absR;
    }

    // Flush filter states to prevent subnormal CPU spikes.
    this.#duneLpL = flushDenormal(this.#duneLpL);
    this.#duneLpR = flushDenormal(this.#duneLpR);
    this.#slotLowL = flushDenormal(this.#slotLowL);
    this.#slotBandL = flushDenormal(this.#slotBandL);
    this.#slotLowR = flushDenormal(this.#slotLowR);
    this.#slotBandR = flushDenormal(this.#slotBandR);
    this.#saltLpL = flushDenormal(this.#saltLpL);
    this.#saltLpR = flushDenormal(this.#saltLpR);
    this.#envDune = flushDenormal(this.#envDune);
    this.#envWhistle = flushDenormal(this.#envWhistle);
    this.#envCrackle = flushDenormal(this.#envCrackle);
    this.#envSaltation = flushDenormal(this.#envSaltation);
    this.#peakAbs = peak;
  }
}
