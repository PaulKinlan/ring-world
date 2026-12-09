// Zero-allocation procedural DSP engine for Multi-Precipitation Storm-Front Beds
// (`rain`, `snow`, `dust`) and Distance-Delayed Multi-Bounce Rolling Thunder
// (`packages/audio/src/weather-audio/`).
// Guarantees: 0 per-block allocations, deterministic xorshift32 noise, strict calm & vacuum
// silence (`intensity <= 0.01` or `airDensity <= 0.01`), WCAG `reducedMotion` & exact `mono`
// fold-down, denormal flush, C1 soft-knee limiter (`0.68..0.90`), and < 0.25 ms Rule-9 CPU budget.
import { clamp01 } from '../soundscape/dsp.ts';
import {
  computeStormThunderModel,
  DEFAULT_WEATHER_AUDIO_PARAMS,
  emptyWeatherAudioParams,
  mergeWeatherAudioParams,
  STORM_CALM_INTENSITY_CUTOFF,
  STORM_VACUUM_DENSITY_CUTOFF,
  type StormFrontAudioStats,
  sanitizeWeatherAudioParams,
  type WeatherAudioParams,
} from './types.ts';

const MAX_THUNDER_SLOTS = 4;
const TWO_PI = Math.PI * 2;
const LIMITER_KNEE = 0.68;
const LIMITER_CEIL = 0.9;
const LIMITER_HEADROOM = LIMITER_CEIL - LIMITER_KNEE;

interface ThunderSlot {
  active: boolean;
  age: number;
  delaySamples: number;
  samplesLeft: number;
  totalSamples: number;
  gainL: number;
  gainR: number;
  crackEnv: number;
  crackDecay: number;
  lpCoeff: number;
  lp1: number;
  lp2: number;
  subPhase: number;
  subInc: number;
  bouncePhase: number;
  bounceInc: number;
  rumbleAmp: number;
}

function makeThunderSlot(): ThunderSlot {
  return {
    active: false,
    age: 0,
    delaySamples: 0,
    samplesLeft: 0,
    totalSamples: 1,
    gainL: 0,
    gainR: 0,
    crackEnv: 0,
    crackDecay: 0.99,
    lpCoeff: 0.02,
    lp1: 0,
    lp2: 0,
    subPhase: 0,
    subInc: 0,
    bouncePhase: 0,
    bounceInc: 0,
    rumbleAmp: 0,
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
 * Deterministic, zero-allocation procedural DSP engine combining:
 * 1. Three distinct precipitation-kind texture beds (`rain`, `snow`, `dust`) with shelter muffling.
 * 2. Speed-of-sound delayed (`distanceM / 343`), distance-absorbed, azimuth-panned rolling thunder.
 */
export class WeatherAudioEngine {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #params: WeatherAudioParams;
  readonly #thunderSlots: ThunderSlot[];

  #rngState: number;
  #thunderCounter = 0;
  #blocks = 0;
  #peakAbs = 0;

  // Smoothed continuous bed parameters
  #precipEnv = 0;
  #densityGain = 1;
  #masterGain = 1;
  #rainWeight = 1;
  #snowWeight = 0;
  #dustWeight = 0;

  // Stereo precipitation bed filter states
  #bedLpL1 = 0;
  #bedLpL2 = 0;
  #bedHpL = 0;
  #bedLpR1 = 0;
  #bedLpR2 = 0;
  #bedHpR = 0;
  // Snow squall tonal howl SVF (sub-2 kHz)
  #howlBandL = 0;
  #howlLowL = 0;
  #howlBandR = 0;
  #howlLowR = 0;
  // Rain droplet impulse resonator
  #dropEnvL = 0;
  #dropEnvR = 0;
  #dropPhaseL = 0;
  #dropPhaseR = 0;
  #dropIncL = 0;
  #dropIncR = 0;
  #gustPhase = 0;

  constructor(sampleRate = 48_000, initialParams?: Readonly<Partial<WeatherAudioParams>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#params = sanitizeWeatherAudioParams(initialParams, emptyWeatherAudioParams());
    this.#rngState = this.#params.seed >>> 0 || DEFAULT_WEATHER_AUDIO_PARAMS.seed;
    this.#masterGain = this.#params.gain;
    this.#densityGain = this.#computeDensityGain();
    this.#rainWeight = this.#params.precipitation === 'rain' ? 1 : 0;
    this.#snowWeight = this.#params.precipitation === 'snow' ? 1 : 0;
    this.#dustWeight = this.#params.precipitation === 'dust' ? 1 : 0;
    this.#thunderSlots = [];
    for (let i = 0; i < MAX_THUNDER_SLOTS; i++) {
      this.#thunderSlots.push(makeThunderSlot());
    }
  }

  get sampleRate(): number {
    return this.#sampleRate;
  }

  get params(): Readonly<WeatherAudioParams> {
    return this.#params;
  }

  setParams(patch: Readonly<Partial<WeatherAudioParams>> | null | undefined): void {
    const prevSeed = this.#params.seed;
    mergeWeatherAudioParams(this.#params, patch);
    if (this.#params.seed !== prevSeed) {
      this.#rngState = this.#params.seed >>> 0 || DEFAULT_WEATHER_AUDIO_PARAMS.seed;
    }
  }

  reset(): void {
    this.#rngState = this.#params.seed >>> 0 || DEFAULT_WEATHER_AUDIO_PARAMS.seed;
    this.#thunderCounter = 0;
    this.#blocks = 0;
    this.#peakAbs = 0;
    this.#precipEnv = 0;
    this.#bedLpL1 = 0;
    this.#bedLpL2 = 0;
    this.#bedHpL = 0;
    this.#bedLpR1 = 0;
    this.#bedLpR2 = 0;
    this.#bedHpR = 0;
    this.#howlBandL = 0;
    this.#howlLowL = 0;
    this.#howlBandR = 0;
    this.#howlLowR = 0;
    this.#dropEnvL = 0;
    this.#dropEnvR = 0;
    this.#gustPhase = 0;
    for (let i = 0; i < MAX_THUNDER_SLOTS; i++) {
      const s = this.#thunderSlots[i];
      if (s) s.active = false;
    }
  }

  /**
   * Queues a distance-delayed (`distanceM / 343`), azimuth-panned rolling thunder clap.
   * Returns the physical propagation delay in seconds (or `-1` if skipped due to vacuum/mute).
   */
  triggerThunder(distanceM: number, azimuthRad = 0, intensity = 1): number {
    const p = this.#params;
    if (p.airDensity <= STORM_VACUUM_DENSITY_CUTOFF || p.gain <= 0 || p.thunderGain <= 0) {
      return -1;
    }
    const model = computeStormThunderModel(distanceM, azimuthRad, p.airDensity);
    if (model.attenuation <= 0 || model.durationS <= 0) return -1;

    const safeIntensity = Number.isFinite(intensity) ? clamp01(intensity) : 1;
    if (safeIntensity <= 0) return -1;

    // Select first inactive slot or steal oldest slot.
    let chosen = this.#thunderSlots[0] as ThunderSlot;
    for (let i = 0; i < MAX_THUNDER_SLOTS; i++) {
      const c = this.#thunderSlots[i] as ThunderSlot;
      if (!c.active) {
        chosen = c;
        break;
      }
      if (c.age < chosen.age) chosen = c;
    }

    const effectivePan = p.mono ? 0 : p.reducedMotion ? model.pan * 0.45 : model.pan;
    const angle = (effectivePan + 1) * 0.25 * Math.PI;
    const amp = model.attenuation * safeIntensity * p.thunderGain * (p.reducedMotion ? 0.65 : 0.92);
    const totalSamples = Math.max(256, Math.floor(model.durationS * this.#sampleRate));
    const delaySamples = Math.max(0, Math.round(model.delayS * this.#sampleRate));
    const effectiveCutoff = p.reducedMotion ? Math.min(model.cutoffHz, 1_400) : model.cutoffHz;

    chosen.active = true;
    chosen.age = ++this.#thunderCounter;
    chosen.delaySamples = delaySamples;
    chosen.samplesLeft = totalSamples;
    chosen.totalSamples = totalSamples;
    chosen.gainL = amp * Math.cos(angle);
    chosen.gainR = amp * Math.sin(angle);
    chosen.crackEnv = p.reducedMotion ? model.crackMix * 0.45 : model.crackMix;
    chosen.crackDecay = Math.exp(-this.#invSampleRate / (distanceM < 400 ? 0.085 : 0.045));
    chosen.lpCoeff = 1 - Math.exp(-TWO_PI * effectiveCutoff * this.#invSampleRate);
    chosen.lp1 = 0;
    chosen.lp2 = 0;
    chosen.subPhase = 0;
    chosen.subInc = TWO_PI * (42 + this.#nextUnit() * 18) * this.#invSampleRate;
    chosen.bouncePhase = this.#nextUnit() * TWO_PI;
    // Multi-bounce canyon rolling cadence (~1.6..2.8 Hz slow rumble waves)
    chosen.bounceInc =
      TWO_PI * (p.reducedMotion ? 1.1 : 1.6 + this.#nextUnit() * 1.2) * this.#invSampleRate;
    chosen.rumbleAmp = 0.85;

    return model.delayS;
  }

  /** Renders one stereo audio quantum (typically 128 frames) into `outL`/`outR` with zero allocations. */
  processBlock(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const p = this.#params;
    const isVacuum = p.airDensity <= STORM_VACUUM_DENSITY_CUTOFF;
    const isCalm = p.intensity <= STORM_CALM_INTENSITY_CUTOFF;
    const targetDensityGain = isVacuum ? 0 : this.#computeDensityGain();
    const targetMasterGain = p.gain;
    const targetPrecipEnv =
      isVacuum || isCalm || p.precipGain <= 0
        ? 0
        : clamp01(p.intensity) * 0.44 * p.precipGain * (1 - p.shelter * 0.52);

    let anyThunder = false;
    for (let i = 0; i < MAX_THUNDER_SLOTS; i++) {
      if ((this.#thunderSlots[i] as ThunderSlot).active) {
        anyThunder = true;
        break;
      }
    }

    // Strict zero-CPU exact silence fast path in calm or vacuum when all envelopes & thunder are settled.
    if (
      !anyThunder &&
      targetPrecipEnv === 0 &&
      this.#precipEnv < 1e-6 &&
      (isVacuum || isCalm || targetMasterGain <= 0 || this.#densityGain < 1e-6)
    ) {
      this.#precipEnv = 0;
      this.#densityGain = targetDensityGain;
      this.#masterGain = targetMasterGain;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    const blockAlpha = 1 - Math.exp((-frames * this.#invSampleRate) / 0.025);
    this.#densityGain += (targetDensityGain - this.#densityGain) * blockAlpha;
    if (isVacuum && this.#densityGain < 1e-5) this.#densityGain = 0;
    this.#masterGain += (targetMasterGain - this.#masterGain) * blockAlpha;
    this.#precipEnv += (targetPrecipEnv - this.#precipEnv) * blockAlpha;
    if (targetPrecipEnv === 0 && this.#precipEnv < 1e-5) this.#precipEnv = 0;

    const tRain = p.precipitation === 'rain' ? 1 : 0;
    const tSnow = p.precipitation === 'snow' ? 1 : 0;
    const tDust = p.precipitation === 'dust' ? 1 : 0;
    this.#rainWeight += (tRain - this.#rainWeight) * blockAlpha;
    this.#snowWeight += (tSnow - this.#snowWeight) * blockAlpha;
    this.#dustWeight += (tDust - this.#dustWeight) * blockAlpha;

    const precipActive = this.#precipEnv > 1e-6 && this.#densityGain > 1e-6;
    const shelterCutScale = 1 - p.shelter * 0.62;
    const windNorm = clamp01(p.windSpeedMps / 30);

    // Distinct spectral envelopes for rain (mid curtain + droplets), snow (muffled sub-2 kHz squall),
    // and dust (abrasive high-shelf grit).
    const baseLpHz =
      (this.#rainWeight * (2_800 + p.intensity * 1_100) +
        this.#snowWeight * (950 + windNorm * 520) +
        this.#dustWeight * (6_400 + windNorm * 1_400)) *
      shelterCutScale;
    const baseHpHz = this.#rainWeight * 320 + this.#snowWeight * 90 + this.#dustWeight * 1_850;
    const lpCoeff = precipActive
      ? 1 -
        Math.exp(
          -TWO_PI *
            Math.min(this.#sampleRate * 0.44, Math.max(140, baseLpHz)) *
            this.#invSampleRate,
        )
      : 0;
    const hpCoeff = precipActive
      ? 1 -
        Math.exp(
          -TWO_PI * Math.min(this.#sampleRate * 0.35, Math.max(40, baseHpHz)) * this.#invSampleRate,
        )
      : 0;
    const howlHz = 360 + windNorm * 340;
    const howlF = precipActive
      ? Math.min(0.45, 2 * Math.sin(Math.PI * howlHz * this.#invSampleRate))
      : 0;
    const gustInc = p.reducedMotion ? 0 : TWO_PI * (0.28 + windNorm * 0.35) * this.#invSampleRate;
    const dropRate = this.#rainWeight * p.intensity * 0.0042;
    const dropDecay = Math.exp(-this.#invSampleRate / 0.0055);
    const outScale = this.#masterGain * this.#densityGain;
    const mono = p.mono;

    let blockPeak = 0;

    for (let i = 0; i < frames; i++) {
      let sumL = 0;
      let sumR = 0;

      // 1. Precipitation-kind texture bed
      if (precipActive) {
        const nL = this.#nextSigned();
        const nR = mono ? nL : this.#nextSigned();

        this.#bedLpL1 += (nL - this.#bedLpL1) * lpCoeff;
        this.#bedLpL2 += (this.#bedLpL1 - this.#bedLpL2) * lpCoeff;
        this.#bedHpL += (this.#bedLpL2 - this.#bedHpL) * hpCoeff;
        const shapedL = this.#bedLpL2 - this.#bedHpL;

        this.#bedLpR1 += (nR - this.#bedLpR1) * lpCoeff;
        this.#bedLpR2 += (this.#bedLpR1 - this.#bedLpR2) * lpCoeff;
        this.#bedHpR += (this.#bedLpR2 - this.#bedHpR) * hpCoeff;
        const shapedR = this.#bedLpR2 - this.#bedHpR;

        let gust = 1;
        if (gustInc > 0) {
          this.#gustPhase += gustInc;
          if (this.#gustPhase >= TWO_PI) this.#gustPhase -= TWO_PI;
          gust = 0.88 + 0.12 * Math.sin(this.#gustPhase);
        }

        // Dust bed gets extra high-frequency gritty sand sparkle directly from bandpassed raw noise.
        const gritL = this.#dustWeight > 0.01 ? (nL - this.#bedHpL) * this.#dustWeight * 0.42 : 0;
        const gritR = this.#dustWeight > 0.01 ? (nR - this.#bedHpR) * this.#dustWeight * 0.42 : 0;

        // Snow squall adds muffled sub-2 kHz tonal wind howl.
        let howlL = 0;
        let howlR = 0;
        if (this.#snowWeight > 0.01) {
          const hpHL = nL - this.#howlLowL - 0.18 * this.#howlBandL;
          this.#howlBandL += howlF * hpHL;
          this.#howlLowL += howlF * this.#howlBandL;
          howlL = this.#howlBandL * this.#snowWeight * 0.34;

          const hpHR = nR - this.#howlLowR - 0.18 * this.#howlBandR;
          this.#howlBandR += howlF * hpHR;
          this.#howlLowR += howlF * this.#howlBandR;
          howlR = this.#howlBandR * this.#snowWeight * 0.34;
        }

        // Rain bed adds crisp stochastic droplet micro-transients.
        let dropL = 0;
        let dropR = 0;
        if (dropRate > 0.0001) {
          if (this.#dropEnvL < 0.02 && this.#nextUnit() < dropRate) {
            this.#dropEnvL = 0.32 + this.#nextUnit() * 0.45;
            this.#dropIncL = TWO_PI * (1_500 + this.#nextUnit() * 2_400) * this.#invSampleRate;
          }
          if (this.#dropEnvL > 1e-4) {
            this.#dropPhaseL += this.#dropIncL;
            if (this.#dropPhaseL >= TWO_PI) this.#dropPhaseL -= TWO_PI;
            dropL = Math.sin(this.#dropPhaseL) * this.#dropEnvL * this.#rainWeight * 0.35;
            this.#dropEnvL *= dropDecay;
          }
          if (mono) {
            dropR = dropL;
          } else {
            if (this.#dropEnvR < 0.02 && this.#nextUnit() < dropRate) {
              this.#dropEnvR = 0.32 + this.#nextUnit() * 0.45;
              this.#dropIncR = TWO_PI * (1_500 + this.#nextUnit() * 2_400) * this.#invSampleRate;
            }
            if (this.#dropEnvR > 1e-4) {
              this.#dropPhaseR += this.#dropIncR;
              if (this.#dropPhaseR >= TWO_PI) this.#dropPhaseR -= TWO_PI;
              dropR = Math.sin(this.#dropPhaseR) * this.#dropEnvR * this.#rainWeight * 0.35;
              this.#dropEnvR *= dropDecay;
            }
          }
        }

        sumL += (shapedL + gritL + howlL + dropL) * this.#precipEnv * gust;
        sumR += (shapedR + gritR + howlR + dropR) * this.#precipEnv * gust;
      }

      // 2. Distance-delayed rolling thunder slots
      if (anyThunder) {
        for (let tIdx = 0; tIdx < MAX_THUNDER_SLOTS; tIdx++) {
          const t = this.#thunderSlots[tIdx] as ThunderSlot;
          if (!t.active) continue;
          if (t.delaySamples > 0) {
            t.delaySamples--;
            continue;
          }

          const progress = 1 - t.samplesLeft / t.totalSamples;
          // Smooth attack + exponential tail modulated by multi-bounce canyon waves.
          const attack = progress < 0.03 ? progress / 0.03 : 1;
          const tail = (1 - progress) * (1 - progress);
          t.bouncePhase += t.bounceInc;
          if (t.bouncePhase >= TWO_PI) t.bouncePhase -= TWO_PI;
          const bounceMod = 0.62 + 0.38 * Math.sin(t.bouncePhase);

          const rawNoise = this.#nextSigned();
          t.lp1 += (rawNoise - t.lp1) * t.lpCoeff;
          t.lp2 += (t.lp1 - t.lp2) * t.lpCoeff;

          t.subPhase += t.subInc;
          if (t.subPhase >= TWO_PI) t.subPhase -= TWO_PI;
          const subBody = Math.sin(t.subPhase) * 0.28 * tail * attack;

          let crack = 0;
          if (t.crackEnv > 1e-4) {
            crack = rawNoise * t.crackEnv * 0.72;
            t.crackEnv *= t.crackDecay;
          }

          const thunderSample =
            (t.lp2 * 1.85 * attack * tail * bounceMod + subBody) * t.rumbleAmp + crack;
          sumL += thunderSample * t.gainL;
          sumR += thunderSample * t.gainR;

          t.samplesLeft--;
          if (t.samplesLeft <= 0) {
            t.active = false;
          }
        }
      }

      let finalL = softLimit(sumL * outScale);
      let finalR = softLimit(sumR * outScale);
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

    // Flush denormals once per block.
    this.#bedLpL1 = flushDenormal(this.#bedLpL1);
    this.#bedLpL2 = flushDenormal(this.#bedLpL2);
    this.#bedHpL = flushDenormal(this.#bedHpL);
    this.#bedLpR1 = flushDenormal(this.#bedLpR1);
    this.#bedLpR2 = flushDenormal(this.#bedLpR2);
    this.#bedHpR = flushDenormal(this.#bedHpR);
    this.#howlBandL = flushDenormal(this.#howlBandL);
    this.#howlLowL = flushDenormal(this.#howlLowL);
    this.#howlBandR = flushDenormal(this.#howlBandR);
    this.#howlLowR = flushDenormal(this.#howlLowR);
    for (let tIdx = 0; tIdx < MAX_THUNDER_SLOTS; tIdx++) {
      const t = this.#thunderSlots[tIdx] as ThunderSlot;
      t.lp1 = flushDenormal(t.lp1);
      t.lp2 = flushDenormal(t.lp2);
    }

    this.#peakAbs = blockPeak;
  }

  getStats(): StormFrontAudioStats {
    let activeThunder = 0;
    let pendingThunder = 0;
    for (let i = 0; i < MAX_THUNDER_SLOTS; i++) {
      const t = this.#thunderSlots[i] as ThunderSlot;
      if (!t.active) continue;
      if (t.delaySamples > 0) pendingThunder++;
      else activeThunder++;
    }
    return {
      blocks: this.#blocks,
      activeThunder,
      pendingThunder,
      precipEnvelope: this.#precipEnv,
      peakAbs: this.#peakAbs,
    };
  }

  #computeDensityGain(): number {
    const d = this.#params.airDensity;
    if (d <= STORM_VACUUM_DENSITY_CUTOFF) return 0;
    return Math.min(1.4, Math.sqrt(d));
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
