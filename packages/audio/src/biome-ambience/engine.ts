// Zero-asset, zero-allocation procedural stereo biome soundscape DSP engine
// (`packages/audio/src/biome-ambience/`).
// Five smoothly ramped layers: Coastal Surf, Forest Canopy Rustle, High-Altitude Alpine Wind,
// Dawn/Dusk Distant Avian Chorus & Crickets, and O'Neill Axial Interior Hum.
import {
  type BiomeAmbienceSample,
  type BiomeAmbienceStats,
  type BiomeAmbienceTargets,
  computeBiomeAmbienceTargets,
  DEFAULT_BIOME_AMBIENCE_SAMPLE,
  emptyBiomeAmbienceSample,
  mergeBiomeAmbienceSample,
  sanitizeBiomeAmbienceSample,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const MAX_CHIRPS = 2;
const LIMITER_KNEE = 0.68;
const LIMITER_CEIL = 0.9;
const LIMITER_HEADROOM = LIMITER_CEIL - LIMITER_KNEE;

interface AvianChirpSlot {
  active: boolean;
  samplesLeft: number;
  totalSamples: number;
  phase: number;
  incStart: number;
  incEnd: number;
  ampL: number;
  ampR: number;
}

function makeChirpSlot(): AvianChirpSlot {
  return {
    active: false,
    samplesLeft: 0,
    totalSamples: 1,
    phase: 0,
    incStart: 0,
    incEnd: 0,
    ampL: 0,
    ampR: 0,
  };
}

function softLimit(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const ax = Math.abs(x);
  if (ax <= LIMITER_KNEE) return x;
  const excess = (ax - LIMITER_KNEE) / LIMITER_HEADROOM;
  const limited = LIMITER_KNEE + (LIMITER_HEADROOM * excess) / (1 + excess);
  return x < 0 ? -limited : limited;
}

function flushDenormal(x: number): number {
  return x > -1e-24 && x < 1e-24 ? 0 : x;
}

/**
 * Deterministic, zero-allocation stereo procedural biome ambience engine.
 * Enforces exact `0.0000` airless silence (`airDensity <= 0.02`), smooth zipper-free
 * per-sample exponential parameter ramps, WCAG `reducedMotion` calm mode, exact `monoAudio`
 * fold-down, denormal flushing, and C1 soft-knee limiting (`0.68..0.90`).
 */
export class BiomeAmbienceEngine {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #sample: BiomeAmbienceSample;
  readonly #chirps: AvianChirpSlot[];
  #targets: BiomeAmbienceTargets;

  #rngState: number;
  #blocks = 0;
  #peakAbs = 0;

  // Smooth per-sample exponential envelopes (zero zipper noise)
  #coastalEnv = 0;
  #canopyEnv = 0;
  #alpineEnv = 0;
  #avianEnv = 0;
  #cricketEnv = 0;
  #axialEnv = 0;
  #outScale = 1;

  // Coastal dual-phase surf pink/brown filter states & slow wave LFOs
  #surfLpL1 = 0;
  #surfLpL2 = 0;
  #surfLpR1 = 0;
  #surfLpR2 = 0;
  #surfPhaseL = 0;
  #surfPhaseR = 1.7;

  // Forest canopy SVF bandpass breeze shimmer states
  #canopyLowL = 0;
  #canopyBandL = 0;
  #canopyLowR = 0;
  #canopyBandR = 0;

  // Alpine high-altitude narrowband ridge whistle + hush states
  #alpineLowL = 0;
  #alpineBandL = 0;
  #alpineLowR = 0;
  #alpineBandR = 0;

  // Cricket distant stridulation carrier & pulse phases
  #cricketPhaseA = 0;
  #cricketPhaseB = 0;
  #cricketModPhase = 0;

  // O'Neill axial interior low-mid air-circulation resonance phases
  #axialPhase1 = 0;
  #axialPhase2 = 0;
  #axialPhase3 = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<Partial<BiomeAmbienceSample>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#sample = sanitizeBiomeAmbienceSample(initialSample, emptyBiomeAmbienceSample());
    this.#rngState = this.#sample.seed >>> 0 || DEFAULT_BIOME_AMBIENCE_SAMPLE.seed;
    this.#targets = computeBiomeAmbienceTargets(this.#sample);
    this.#outScale = this.#targets.masterGain * this.#targets.densityScale;
    this.#chirps = [];
    for (let i = 0; i < MAX_CHIRPS; i++) {
      this.#chirps.push(makeChirpSlot());
    }
  }

  get sampleRate(): number {
    return this.#sampleRate;
  }

  get sample(): Readonly<BiomeAmbienceSample> {
    return this.#sample;
  }

  get targets(): Readonly<BiomeAmbienceTargets> {
    return this.#targets;
  }

  setSample(
    patch: Readonly<Partial<BiomeAmbienceSample>> | null | undefined,
  ): BiomeAmbienceTargets {
    const prevSeed = this.#sample.seed;
    mergeBiomeAmbienceSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rngState = this.#sample.seed >>> 0 || DEFAULT_BIOME_AMBIENCE_SAMPLE.seed;
    }
    this.#targets = computeBiomeAmbienceTargets(this.#sample);
    return this.#targets;
  }

  reset(): void {
    this.#rngState = this.#sample.seed >>> 0 || DEFAULT_BIOME_AMBIENCE_SAMPLE.seed;
    this.#blocks = 0;
    this.#peakAbs = 0;
    this.#coastalEnv = 0;
    this.#canopyEnv = 0;
    this.#alpineEnv = 0;
    this.#avianEnv = 0;
    this.#cricketEnv = 0;
    this.#axialEnv = 0;
    this.#surfLpL1 = 0;
    this.#surfLpL2 = 0;
    this.#surfLpR1 = 0;
    this.#surfLpR2 = 0;
    this.#surfPhaseL = 0;
    this.#surfPhaseR = 1.7;
    this.#canopyLowL = 0;
    this.#canopyBandL = 0;
    this.#canopyLowR = 0;
    this.#canopyBandR = 0;
    this.#alpineLowL = 0;
    this.#alpineBandL = 0;
    this.#alpineLowR = 0;
    this.#alpineBandR = 0;
    this.#cricketPhaseA = 0;
    this.#cricketPhaseB = 0;
    this.#cricketModPhase = 0;
    this.#axialPhase1 = 0;
    this.#axialPhase2 = 0;
    this.#axialPhase3 = 0;
    for (let i = 0; i < MAX_CHIRPS; i++) {
      const c = this.#chirps[i];
      if (c) c.active = false;
    }
  }

  /** Renders one stereo audio quantum (typically 128 frames) into `outL`/`outR` with zero allocations. */
  processBlock(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const t = this.#targets;
    const targetOutScale = t.masterGain * t.densityScale;
    const anyTarget =
      targetOutScale > 0 &&
      (t.coastalSurf > 0 ||
        t.canopyRustle > 0 ||
        t.alpineWind > 0 ||
        t.avianChorus > 0 ||
        t.cricketChorus > 0 ||
        t.axialHum > 0);

    let anyChirpActive = false;
    for (let i = 0; i < MAX_CHIRPS; i++) {
      if ((this.#chirps[i] as AvianChirpSlot).active) {
        anyChirpActive = true;
        break;
      }
    }

    const anyEnvLive =
      this.#coastalEnv > 1e-6 ||
      this.#canopyEnv > 1e-6 ||
      this.#alpineEnv > 1e-6 ||
      this.#avianEnv > 1e-6 ||
      this.#cricketEnv > 1e-6 ||
      this.#axialEnv > 1e-6;

    // Fast-path exact 0.0000 silence when airless/muted/all layers off and settled.
    if (!anyTarget && !anyEnvLive && !anyChirpActive) {
      this.#coastalEnv = 0;
      this.#canopyEnv = 0;
      this.#alpineEnv = 0;
      this.#avianEnv = 0;
      this.#cricketEnv = 0;
      this.#axialEnv = 0;
      this.#outScale = targetOutScale;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    // Smooth per-sample exponential ramp (~45 ms time constant -> zero zipper noise!).
    const rampAlpha = 1 - Math.exp(-this.#invSampleRate / 0.045);

    const surfLpCoeff = 1 - Math.exp(-TWO_PI * (340 + t.windNorm * 720) * this.#invSampleRate);
    const surfLfoIncL = t.reducedMotion ? 0 : TWO_PI * 0.11 * this.#invSampleRate;
    const surfLfoIncR = t.reducedMotion ? 0 : TWO_PI * 0.165 * this.#invSampleRate;

    const canopyHz = 1_450 + t.windNorm * 1_150;
    const canopyF = Math.min(0.65, 2 * Math.sin(Math.PI * canopyHz * this.#invSampleRate));

    const alpineHz = 440 + t.windNorm * 380;
    const alpineF = Math.min(0.45, 2 * Math.sin(Math.PI * alpineHz * this.#invSampleRate));

    const cricketIncA = TWO_PI * 3_880 * this.#invSampleRate;
    const cricketIncB = TWO_PI * 4_210 * this.#invSampleRate;
    const cricketModInc = TWO_PI * (t.reducedMotion ? 0.6 : 4.2) * this.#invSampleRate;

    const axialInc1 = TWO_PI * 72 * this.#invSampleRate;
    const axialInc2 = TWO_PI * 144 * this.#invSampleRate;
    const axialInc3 = TWO_PI * 216 * this.#invSampleRate;

    // Sparse stochastic avian chirp trigger probability per sample (~0.6 chirps/sec at full chorus).
    const chirpProb =
      t.avianChorus > 0.02
        ? t.avianChorus * (t.reducedMotion ? 0.3 : 0.75) * this.#invSampleRate
        : 0;

    const mono = t.monoAudio;
    let blockPeak = 0;

    for (let i = 0; i < frames; i++) {
      this.#coastalEnv += (t.coastalSurf - this.#coastalEnv) * rampAlpha;
      this.#canopyEnv += (t.canopyRustle - this.#canopyEnv) * rampAlpha;
      this.#alpineEnv += (t.alpineWind - this.#alpineEnv) * rampAlpha;
      this.#avianEnv += (t.avianChorus - this.#avianEnv) * rampAlpha;
      this.#cricketEnv += (t.cricketChorus - this.#cricketEnv) * rampAlpha;
      this.#axialEnv += (t.axialHum - this.#axialEnv) * rampAlpha;
      this.#outScale += (targetOutScale - this.#outScale) * rampAlpha;

      const nL = this.#nextSigned();
      const nR = mono ? nL : this.#nextSigned();

      let sumL = 0;
      let sumR = 0;

      // 1. Coastal Surf & Ocean Wash (dual-phase pink/brown noise surge)
      if (this.#coastalEnv > 1e-5) {
        this.#surfLpL1 += (nL - this.#surfLpL1) * surfLpCoeff;
        this.#surfLpL2 += (this.#surfLpL1 - this.#surfLpL2) * surfLpCoeff;
        this.#surfLpR1 += (nR - this.#surfLpR1) * surfLpCoeff;
        this.#surfLpR2 += (this.#surfLpR1 - this.#surfLpR2) * surfLpCoeff;

        let surgeL = 0.78;
        let surgeR = 0.78;
        if (surfLfoIncL > 0) {
          this.#surfPhaseL += surfLfoIncL;
          if (this.#surfPhaseL >= TWO_PI) this.#surfPhaseL -= TWO_PI;
          this.#surfPhaseR += surfLfoIncR;
          if (this.#surfPhaseR >= TWO_PI) this.#surfPhaseR -= TWO_PI;
          surgeL = 0.62 + 0.38 * Math.sin(this.#surfPhaseL);
          surgeR = mono ? surgeL : 0.62 + 0.38 * Math.sin(this.#surfPhaseR);
        }
        sumL += this.#surfLpL2 * this.#coastalEnv * 0.42 * surgeL;
        sumR += this.#surfLpR2 * this.#coastalEnv * 0.42 * surgeR;
      }

      // 2. Forest Canopy Rustle (decorrelated SVF bandpass breeze shimmer)
      if (this.#canopyEnv > 1e-5) {
        const hpCL = nL - this.#canopyLowL - 0.62 * this.#canopyBandL;
        this.#canopyBandL += canopyF * hpCL;
        this.#canopyLowL += canopyF * this.#canopyBandL;

        const hpCR = nR - this.#canopyLowR - 0.62 * this.#canopyBandR;
        this.#canopyBandR += canopyF * hpCR;
        this.#canopyLowR += canopyF * this.#canopyBandR;

        sumL += this.#canopyBandL * this.#canopyEnv * 0.16;
        sumR += this.#canopyBandR * this.#canopyEnv * 0.16;
      }

      // 3. High-Altitude Alpine Wind & Thermal Hush (narrowband ridge whistle)
      if (this.#alpineEnv > 1e-5) {
        const hpAL = nL - this.#alpineLowL - 0.14 * this.#alpineBandL;
        this.#alpineBandL += alpineF * hpAL;
        this.#alpineLowL += alpineF * this.#alpineBandL;

        const hpAR = nR - this.#alpineLowR - 0.14 * this.#alpineBandR;
        this.#alpineBandR += alpineF * hpAR;
        this.#alpineLowR += alpineF * this.#alpineBandR;

        sumL += (this.#alpineBandL * 0.18 + this.#alpineLowL * 0.06) * this.#alpineEnv;
        sumR += (this.#alpineBandR * 0.18 + this.#alpineLowR * 0.06) * this.#alpineEnv;
      }

      // 4a. Sparse Dawn/Dusk Distant Avian Chorus (2-slot frequency-gliding harmonic chirps)
      if (chirpProb > 0 && this.#nextUnit() < chirpProb) {
        this.#spawnChirp(mono, t.reducedMotion);
        anyChirpActive = true;
      }
      if (anyChirpActive) {
        let liveCount = 0;
        for (let cIdx = 0; cIdx < MAX_CHIRPS; cIdx++) {
          const c = this.#chirps[cIdx] as AvianChirpSlot;
          if (!c.active) continue;
          const prog = 1 - c.samplesLeft / c.totalSamples;
          const env = Math.sin(Math.PI * prog);
          const inc = c.incStart + (c.incEnd - c.incStart) * prog;
          c.phase += inc;
          if (c.phase >= TWO_PI) c.phase -= TWO_PI;
          const sig = Math.sin(c.phase) * env * this.#avianEnv;
          sumL += sig * c.ampL;
          sumR += sig * c.ampR;
          c.samplesLeft--;
          if (c.samplesLeft <= 0) c.active = false;
          else liveCount++;
        }
        anyChirpActive = liveCount > 0;
      }

      // 4b. Distant Twilight Crickets (soft dual-carrier stridulation)
      if (this.#cricketEnv > 1e-5) {
        this.#cricketPhaseA += cricketIncA;
        if (this.#cricketPhaseA >= TWO_PI) this.#cricketPhaseA -= TWO_PI;
        this.#cricketPhaseB += cricketIncB;
        if (this.#cricketPhaseB >= TWO_PI) this.#cricketPhaseB -= TWO_PI;
        this.#cricketModPhase += cricketModInc;
        if (this.#cricketModPhase >= TWO_PI) this.#cricketModPhase -= TWO_PI;
        const pulse = t.reducedMotion ? 0.55 : Math.max(0, Math.sin(this.#cricketModPhase));
        const crA = Math.sin(this.#cricketPhaseA) * pulse * this.#cricketEnv * 0.032;
        const crB = Math.sin(this.#cricketPhaseB) * pulse * this.#cricketEnv * 0.028;
        sumL += crA + crB * 0.35;
        sumR += mono ? crA + crB * 0.35 : crB + crA * 0.35;
      }

      // 5. O'Neill Axial Interior Hum (ultra-subtle warm low-mid air-circulation resonance)
      if (this.#axialEnv > 1e-5) {
        this.#axialPhase1 += axialInc1;
        if (this.#axialPhase1 >= TWO_PI) this.#axialPhase1 -= TWO_PI;
        this.#axialPhase2 += axialInc2;
        if (this.#axialPhase2 >= TWO_PI) this.#axialPhase2 -= TWO_PI;
        this.#axialPhase3 += axialInc3;
        if (this.#axialPhase3 >= TWO_PI) this.#axialPhase3 -= TWO_PI;
        const hum =
          (Math.sin(this.#axialPhase1) * 0.55 +
            Math.sin(this.#axialPhase2) * 0.3 +
            Math.sin(this.#axialPhase3) * 0.15) *
          this.#axialEnv *
          0.075;
        sumL += hum;
        sumR += hum;
      }

      let finalL = softLimit(sumL * this.#outScale);
      let finalR = softLimit(sumR * this.#outScale);
      if (mono) {
        const m = 0.5 * (finalL + finalR);
        finalL = m;
        finalR = m;
      }

      outL[i] = finalL;
      outR[i] = finalR;
      const aL = Math.abs(finalL);
      const aR = Math.abs(finalR);
      if (aL > blockPeak) blockPeak = aL;
      if (aR > blockPeak) blockPeak = aR;
    }

    // Clamp tiny settled tail envelopes to exact 0 when target is 0.
    if (t.coastalSurf === 0 && this.#coastalEnv < 1e-5) this.#coastalEnv = 0;
    if (t.canopyRustle === 0 && this.#canopyEnv < 1e-5) this.#canopyEnv = 0;
    if (t.alpineWind === 0 && this.#alpineEnv < 1e-5) this.#alpineEnv = 0;
    if (t.avianChorus === 0 && this.#avianEnv < 1e-5) this.#avianEnv = 0;
    if (t.cricketChorus === 0 && this.#cricketEnv < 1e-5) this.#cricketEnv = 0;
    if (t.axialHum === 0 && this.#axialEnv < 1e-5) this.#axialEnv = 0;
    if (targetOutScale === 0 && this.#outScale < 1e-5) this.#outScale = 0;

    // Flush denormals once per block.
    this.#surfLpL1 = flushDenormal(this.#surfLpL1);
    this.#surfLpL2 = flushDenormal(this.#surfLpL2);
    this.#surfLpR1 = flushDenormal(this.#surfLpR1);
    this.#surfLpR2 = flushDenormal(this.#surfLpR2);
    this.#canopyLowL = flushDenormal(this.#canopyLowL);
    this.#canopyBandL = flushDenormal(this.#canopyBandL);
    this.#canopyLowR = flushDenormal(this.#canopyLowR);
    this.#canopyBandR = flushDenormal(this.#canopyBandR);
    this.#alpineLowL = flushDenormal(this.#alpineLowL);
    this.#alpineBandL = flushDenormal(this.#alpineBandL);
    this.#alpineLowR = flushDenormal(this.#alpineLowR);
    this.#alpineBandR = flushDenormal(this.#alpineBandR);

    this.#peakAbs = blockPeak;
  }

  getStats(): BiomeAmbienceStats {
    let activeChirps = 0;
    for (let i = 0; i < MAX_CHIRPS; i++) {
      if ((this.#chirps[i] as AvianChirpSlot).active) activeChirps++;
    }
    return {
      blocks: this.#blocks,
      activeChirps,
      coastalEnv: this.#coastalEnv,
      canopyEnv: this.#canopyEnv,
      alpineEnv: this.#alpineEnv,
      axialEnv: this.#axialEnv,
      peakAbs: this.#peakAbs,
    };
  }

  #spawnChirp(mono: boolean, reducedMotion: boolean): void {
    let slot: AvianChirpSlot | null = null;
    for (let i = 0; i < MAX_CHIRPS; i++) {
      const c = this.#chirps[i] as AvianChirpSlot;
      if (!c.active) {
        slot = c;
        break;
      }
    }
    if (!slot) return;
    const durS = 0.08 + this.#nextUnit() * 0.11;
    const baseHz = 1_950 + this.#nextUnit() * 1_450;
    const glide = (this.#nextUnit() - 0.35) * (reducedMotion ? 160 : 520);
    const pan = mono || reducedMotion ? 0 : (this.#nextUnit() * 2 - 1) * 0.65;
    const angle = (pan + 1) * 0.25 * Math.PI;
    const amp = 0.065 + this.#nextUnit() * 0.045;

    slot.active = true;
    slot.totalSamples = Math.max(64, Math.floor(durS * this.#sampleRate));
    slot.samplesLeft = slot.totalSamples;
    slot.phase = 0;
    slot.incStart = TWO_PI * baseHz * this.#invSampleRate;
    slot.incEnd = TWO_PI * Math.max(1_100, baseHz + glide) * this.#invSampleRate;
    slot.ampL = amp * Math.cos(angle);
    slot.ampR = amp * Math.sin(angle);
  }

  #nextUint32(): number {
    let x = this.#rngState >>> 0;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    this.#rngState = x >>> 0 || 1;
    return this.#rngState;
  }

  #nextUnit(): number {
    return this.#nextUint32() * 2.3283064365386963e-10;
  }

  #nextSigned(): number {
    return this.#nextUnit() * 2 - 1;
  }
}
