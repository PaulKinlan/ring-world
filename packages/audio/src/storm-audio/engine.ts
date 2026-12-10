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
import {
  createStormAudioWasmViews,
  F64_BED_HP_L,
  F64_BED_HP_R,
  F64_BED_LP_L1,
  F64_BED_LP_L2,
  F64_BED_LP_R1,
  F64_BED_LP_R2,
  F64_BLOCK_PEAK,
  F64_DROP_DECAY,
  F64_DROP_ENV_L,
  F64_DROP_ENV_R,
  F64_DROP_INC_L,
  F64_DROP_INC_R,
  F64_DROP_PHASE_L,
  F64_DROP_PHASE_R,
  F64_DROP_RATE,
  F64_DUST_WEIGHT,
  F64_GUST_INC,
  F64_GUST_PHASE,
  F64_HOWL_BAND_L,
  F64_HOWL_BAND_R,
  F64_HOWL_F,
  F64_HOWL_LOW_L,
  F64_HOWL_LOW_R,
  F64_HP_COEFF,
  F64_INV_SR,
  F64_LP_COEFF,
  F64_OUT_SCALE,
  F64_PRECIP_ENV,
  F64_RAIN_WEIGHT,
  F64_SNOW_WEIGHT,
  I32_ANY_THUNDER,
  I32_MONO,
  I32_PRECIP_ACTIVE,
  I32_RNG,
  isStormAudioTsFallbackForced,
  STORM_AUDIO_MAX_THUNDER_SLOTS,
  STORM_AUDIO_WASM_MAX_FRAMES,
  type StormAudioKernelViews,
  TH_F64_BOUNCE_INC,
  TH_F64_BOUNCE_PHASE,
  TH_F64_CRACK_DECAY,
  TH_F64_CRACK_ENV,
  TH_F64_GAIN_L,
  TH_F64_GAIN_R,
  TH_F64_LP_COEFF,
  TH_F64_LP1,
  TH_F64_LP2,
  TH_F64_RUMBLE_AMP,
  TH_F64_SHIFT,
  TH_F64_SUB_INC,
  TH_F64_SUB_PHASE,
  TH_I32_ACTIVE,
  TH_I32_AGE,
  TH_I32_DELAY_SAMPLES,
  TH_I32_SAMPLES_LEFT,
  TH_I32_SHIFT,
  TH_I32_TOTAL_SAMPLES,
} from './wasm/runtime.ts';

const TWO_PI = Math.PI * 2;
const LIMITER_KNEE = 0.68;
const LIMITER_CEIL = 0.9;
const LIMITER_HEADROOM = LIMITER_CEIL - LIMITER_KNEE;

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
  readonly #v: StormAudioKernelViews;

  #thunderCounter = 0;
  #blocks = 0;

  // Smoothed continuous bed parameters
  #precipEnv = 0;
  #densityGain = 1;
  #masterGain = 1;
  #rainWeight = 1;
  #snowWeight = 0;
  #dustWeight = 0;

  constructor(sampleRate = 48_000, initialParams?: Readonly<Partial<WeatherAudioParams>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#params = sanitizeWeatherAudioParams(initialParams, emptyWeatherAudioParams());
    this.#v = createStormAudioWasmViews();
    this.#v.rngU32[I32_RNG] = this.#params.seed >>> 0 || DEFAULT_WEATHER_AUDIO_PARAMS.seed;
    this.#v.scalF64[F64_INV_SR] = this.#invSampleRate;
    this.#masterGain = this.#params.gain;
    this.#densityGain = this.#computeDensityGain();
    this.#rainWeight = this.#params.precipitation === 'rain' ? 1 : 0;
    this.#snowWeight = this.#params.precipitation === 'snow' ? 1 : 0;
    this.#dustWeight = this.#params.precipitation === 'dust' ? 1 : 0;
  }

  get sampleRate(): number {
    return this.#sampleRate;
  }

  get params(): Readonly<WeatherAudioParams> {
    return this.#params;
  }

  get usesWasm(): boolean {
    return !isStormAudioTsFallbackForced() && this.#v.renderBlock !== null;
  }

  setParams(patch: Readonly<Partial<WeatherAudioParams>> | null | undefined): void {
    const prevSeed = this.#params.seed;
    mergeWeatherAudioParams(this.#params, patch);
    if (this.#params.seed !== prevSeed) {
      this.#v.rngU32[I32_RNG] = this.#params.seed >>> 0 || DEFAULT_WEATHER_AUDIO_PARAMS.seed;
    }
  }

  reset(): void {
    const v = this.#v;
    v.scalI32.fill(0);
    v.scalF64.fill(0, F64_PRECIP_ENV);
    v.thI32.fill(0);
    v.thF64.fill(0);
    v.rngU32[I32_RNG] = this.#params.seed >>> 0 || DEFAULT_WEATHER_AUDIO_PARAMS.seed;
    this.#thunderCounter = 0;
    this.#blocks = 0;
    this.#precipEnv = 0;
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

    const v = this.#v;
    // Select first inactive slot or steal oldest slot.
    let chosenSlot = 0;
    let oldestAge = v.thI32[TH_I32_AGE] ?? 0;
    for (let i = 0; i < STORM_AUDIO_MAX_THUNDER_SLOTS; i++) {
      const b32 = i << TH_I32_SHIFT;
      if ((v.thI32[b32 + TH_I32_ACTIVE] ?? 0) === 0) {
        chosenSlot = i;
        break;
      }
      const age = v.thI32[b32 + TH_I32_AGE] ?? 0;
      if (age < oldestAge) {
        oldestAge = age;
        chosenSlot = i;
      }
    }

    const effectivePan = p.mono ? 0 : p.reducedMotion ? model.pan * 0.45 : model.pan;
    const angle = (effectivePan + 1) * 0.25 * Math.PI;
    const amp = model.attenuation * safeIntensity * p.thunderGain * (p.reducedMotion ? 0.65 : 0.92);
    const totalSamples = Math.max(256, Math.floor(model.durationS * this.#sampleRate));
    const delaySamples = Math.max(0, Math.round(model.delayS * this.#sampleRate));
    const effectiveCutoff = p.reducedMotion ? Math.min(model.cutoffHz, 1_400) : model.cutoffHz;

    const b32 = chosenSlot << TH_I32_SHIFT;
    const b64 = chosenSlot << TH_F64_SHIFT;
    v.thI32[b32 + TH_I32_ACTIVE] = 1;
    v.thI32[b32 + TH_I32_AGE] = ++this.#thunderCounter;
    v.thI32[b32 + TH_I32_DELAY_SAMPLES] = delaySamples;
    v.thI32[b32 + TH_I32_SAMPLES_LEFT] = totalSamples;
    v.thI32[b32 + TH_I32_TOTAL_SAMPLES] = totalSamples;

    v.thF64[b64 + TH_F64_GAIN_L] = amp * Math.cos(angle);
    v.thF64[b64 + TH_F64_GAIN_R] = amp * Math.sin(angle);
    v.thF64[b64 + TH_F64_CRACK_ENV] = p.reducedMotion ? model.crackMix * 0.45 : model.crackMix;
    v.thF64[b64 + TH_F64_CRACK_DECAY] = Math.exp(
      -this.#invSampleRate / (distanceM < 400 ? 0.085 : 0.045),
    );
    v.thF64[b64 + TH_F64_LP_COEFF] = 1 - Math.exp(-TWO_PI * effectiveCutoff * this.#invSampleRate);
    v.thF64[b64 + TH_F64_LP1] = 0;
    v.thF64[b64 + TH_F64_LP2] = 0;
    v.thF64[b64 + TH_F64_SUB_PHASE] = 0;
    v.thF64[b64 + TH_F64_SUB_INC] = TWO_PI * (42 + this.#nextUnit() * 18) * this.#invSampleRate;
    v.thF64[b64 + TH_F64_BOUNCE_PHASE] = this.#nextUnit() * TWO_PI;
    // Multi-bounce canyon rolling cadence (~1.6..2.8 Hz slow rumble waves)
    v.thF64[b64 + TH_F64_BOUNCE_INC] =
      TWO_PI * (p.reducedMotion ? 1.1 : 1.6 + this.#nextUnit() * 1.2) * this.#invSampleRate;
    v.thF64[b64 + TH_F64_RUMBLE_AMP] = 0.85;

    return model.delayS;
  }

  /** Renders one stereo audio quantum (typically 128 frames) into `outL`/`outR` with zero allocations. */
  processBlock(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const v = this.#v;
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
    for (let i = 0; i < STORM_AUDIO_MAX_THUNDER_SLOTS; i++) {
      if ((v.thI32[(i << TH_I32_SHIFT) + TH_I32_ACTIVE] ?? 0) === 1) {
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

    v.scalI32[I32_PRECIP_ACTIVE] = precipActive ? 1 : 0;
    v.scalI32[I32_ANY_THUNDER] = anyThunder ? 1 : 0;
    v.scalI32[I32_MONO] = mono ? 1 : 0;
    v.scalF64[F64_PRECIP_ENV] = this.#precipEnv;
    v.scalF64[F64_RAIN_WEIGHT] = this.#rainWeight;
    v.scalF64[F64_SNOW_WEIGHT] = this.#snowWeight;
    v.scalF64[F64_DUST_WEIGHT] = this.#dustWeight;
    v.scalF64[F64_LP_COEFF] = lpCoeff;
    v.scalF64[F64_HP_COEFF] = hpCoeff;
    v.scalF64[F64_HOWL_F] = howlF;
    v.scalF64[F64_GUST_INC] = gustInc;
    v.scalF64[F64_DROP_RATE] = dropRate;
    v.scalF64[F64_DROP_DECAY] = dropDecay;
    v.scalF64[F64_OUT_SCALE] = outScale;
    v.scalF64[F64_BLOCK_PEAK] = 0;

    if (!isStormAudioTsFallbackForced() && v.renderBlock) {
      for (let offset = 0; offset < frames; offset += STORM_AUDIO_WASM_MAX_FRAMES) {
        const chunk = Math.min(STORM_AUDIO_WASM_MAX_FRAMES, frames - offset);
        v.renderBlock(chunk);
        v.copyOutputs(outL, outR, offset, chunk);
      }
      return;
    }

    this.#processBlockTs(
      outL,
      outR,
      frames,
      precipActive,
      anyThunder,
      lpCoeff,
      hpCoeff,
      howlF,
      gustInc,
      dropRate,
      dropDecay,
      outScale,
      mono,
    );
  }

  /** Pure-TypeScript per-sample fallback used when `WebAssembly` is missing or disallowed. */
  #processBlockTs(
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    precipActive: boolean,
    anyThunder: boolean,
    lpCoeff: number,
    hpCoeff: number,
    howlF: number,
    gustInc: number,
    dropRate: number,
    dropDecay: number,
    outScale: number,
    mono: boolean,
  ): void {
    const v = this.#v;
    const invSr = this.#invSampleRate;
    const rainW = this.#rainWeight;
    const snowW = this.#snowWeight;
    const dustW = this.#dustWeight;
    const precipEnv = this.#precipEnv;

    let bedLpL1 = v.scalF64[F64_BED_LP_L1] ?? 0;
    let bedLpL2 = v.scalF64[F64_BED_LP_L2] ?? 0;
    let bedHpL = v.scalF64[F64_BED_HP_L] ?? 0;
    let bedLpR1 = v.scalF64[F64_BED_LP_R1] ?? 0;
    let bedLpR2 = v.scalF64[F64_BED_LP_R2] ?? 0;
    let bedHpR = v.scalF64[F64_BED_HP_R] ?? 0;
    let howlBandL = v.scalF64[F64_HOWL_BAND_L] ?? 0;
    let howlLowL = v.scalF64[F64_HOWL_LOW_L] ?? 0;
    let howlBandR = v.scalF64[F64_HOWL_BAND_R] ?? 0;
    let howlLowR = v.scalF64[F64_HOWL_LOW_R] ?? 0;
    let dropEnvL = v.scalF64[F64_DROP_ENV_L] ?? 0;
    let dropEnvR = v.scalF64[F64_DROP_ENV_R] ?? 0;
    let dropPhaseL = v.scalF64[F64_DROP_PHASE_L] ?? 0;
    let dropPhaseR = v.scalF64[F64_DROP_PHASE_R] ?? 0;
    let dropIncL = v.scalF64[F64_DROP_INC_L] ?? 0;
    let dropIncR = v.scalF64[F64_DROP_INC_R] ?? 0;
    let gustPhase = v.scalF64[F64_GUST_PHASE] ?? 0;

    let blockPeak = 0;

    for (let i = 0; i < frames; i++) {
      let sumL = 0;
      let sumR = 0;

      // 1. Precipitation-kind texture bed
      if (precipActive) {
        const nL = this.#nextSigned();
        const nR = mono ? nL : this.#nextSigned();

        bedLpL1 += (nL - bedLpL1) * lpCoeff;
        bedLpL2 += (bedLpL1 - bedLpL2) * lpCoeff;
        bedHpL += (bedLpL2 - bedHpL) * hpCoeff;
        const shapedL = bedLpL2 - bedHpL;

        bedLpR1 += (nR - bedLpR1) * lpCoeff;
        bedLpR2 += (bedLpR1 - bedLpR2) * lpCoeff;
        bedHpR += (bedLpR2 - bedHpR) * hpCoeff;
        const shapedR = bedLpR2 - bedHpR;

        let gust = 1;
        if (gustInc > 0) {
          gustPhase += gustInc;
          if (gustPhase >= TWO_PI) gustPhase -= TWO_PI;
          gust = 0.88 + 0.12 * Math.sin(gustPhase);
        }

        const gritL = dustW > 0.01 ? (nL - bedHpL) * dustW * 0.42 : 0;
        const gritR = dustW > 0.01 ? (nR - bedHpR) * dustW * 0.42 : 0;

        let howlL = 0;
        let howlR = 0;
        if (snowW > 0.01) {
          const hpHL = nL - howlLowL - 0.18 * howlBandL;
          howlBandL += howlF * hpHL;
          howlLowL += howlF * howlBandL;
          howlL = howlBandL * snowW * 0.34;

          const hpHR = nR - howlLowR - 0.18 * howlBandR;
          howlBandR += howlF * hpHR;
          howlLowR += howlF * howlBandR;
          howlR = howlBandR * snowW * 0.34;
        }

        let dropL = 0;
        let dropR = 0;
        if (dropRate > 0.0001) {
          if (dropEnvL < 0.02 && this.#nextUnit() < dropRate) {
            dropEnvL = 0.32 + this.#nextUnit() * 0.45;
            dropIncL = TWO_PI * (1_500 + this.#nextUnit() * 2_400) * invSr;
          }
          if (dropEnvL > 1e-4) {
            dropPhaseL += dropIncL;
            if (dropPhaseL >= TWO_PI) dropPhaseL -= TWO_PI;
            dropL = Math.sin(dropPhaseL) * dropEnvL * rainW * 0.35;
            dropEnvL *= dropDecay;
          }
          if (mono) {
            dropR = dropL;
          } else {
            if (dropEnvR < 0.02 && this.#nextUnit() < dropRate) {
              dropEnvR = 0.32 + this.#nextUnit() * 0.45;
              dropIncR = TWO_PI * (1_500 + this.#nextUnit() * 2_400) * invSr;
            }
            if (dropEnvR > 1e-4) {
              dropPhaseR += dropIncR;
              if (dropPhaseR >= TWO_PI) dropPhaseR -= TWO_PI;
              dropR = Math.sin(dropPhaseR) * dropEnvR * rainW * 0.35;
              dropEnvR *= dropDecay;
            }
          }
        }

        sumL += (shapedL + gritL + howlL + dropL) * precipEnv * gust;
        sumR += (shapedR + gritR + howlR + dropR) * precipEnv * gust;
      }

      // 2. Distance-delayed rolling thunder slots
      if (anyThunder) {
        for (let tIdx = 0; tIdx < STORM_AUDIO_MAX_THUNDER_SLOTS; tIdx++) {
          const b32 = tIdx << TH_I32_SHIFT;
          if ((v.thI32[b32 + TH_I32_ACTIVE] ?? 0) === 0) continue;
          const delay = v.thI32[b32 + TH_I32_DELAY_SAMPLES] ?? 0;
          if (delay > 0) {
            v.thI32[b32 + TH_I32_DELAY_SAMPLES] = delay - 1;
            continue;
          }

          const b64 = tIdx << TH_F64_SHIFT;
          const samplesLeft = v.thI32[b32 + TH_I32_SAMPLES_LEFT] ?? 0;
          const totalSamples = v.thI32[b32 + TH_I32_TOTAL_SAMPLES] ?? 1;
          const progress = 1 - samplesLeft / totalSamples;
          const attack = progress < 0.03 ? progress / 0.03 : 1;
          const tail = (1 - progress) * (1 - progress);
          let bouncePhase =
            (v.thF64[b64 + TH_F64_BOUNCE_PHASE] ?? 0) + (v.thF64[b64 + TH_F64_BOUNCE_INC] ?? 0);
          if (bouncePhase >= TWO_PI) bouncePhase -= TWO_PI;
          v.thF64[b64 + TH_F64_BOUNCE_PHASE] = bouncePhase;
          const bounceMod = 0.62 + 0.38 * Math.sin(bouncePhase);

          const rawNoise = this.#nextSigned();
          const lpCoeffTh = v.thF64[b64 + TH_F64_LP_COEFF] ?? 0;
          const lp1 =
            (v.thF64[b64 + TH_F64_LP1] ?? 0) +
            (rawNoise - (v.thF64[b64 + TH_F64_LP1] ?? 0)) * lpCoeffTh;
          const lp2 =
            (v.thF64[b64 + TH_F64_LP2] ?? 0) + (lp1 - (v.thF64[b64 + TH_F64_LP2] ?? 0)) * lpCoeffTh;
          v.thF64[b64 + TH_F64_LP1] = lp1;
          v.thF64[b64 + TH_F64_LP2] = lp2;

          let subPhase =
            (v.thF64[b64 + TH_F64_SUB_PHASE] ?? 0) + (v.thF64[b64 + TH_F64_SUB_INC] ?? 0);
          if (subPhase >= TWO_PI) subPhase -= TWO_PI;
          v.thF64[b64 + TH_F64_SUB_PHASE] = subPhase;
          const subBody = Math.sin(subPhase) * 0.28 * tail * attack;

          let crack = 0;
          const crackEnv = v.thF64[b64 + TH_F64_CRACK_ENV] ?? 0;
          if (crackEnv > 1e-4) {
            crack = rawNoise * crackEnv * 0.72;
            v.thF64[b64 + TH_F64_CRACK_ENV] = crackEnv * (v.thF64[b64 + TH_F64_CRACK_DECAY] ?? 0);
          }

          const thunderSample =
            (lp2 * 1.85 * attack * tail * bounceMod + subBody) *
              (v.thF64[b64 + TH_F64_RUMBLE_AMP] ?? 0) +
            crack;
          sumL += thunderSample * (v.thF64[b64 + TH_F64_GAIN_L] ?? 0);
          sumR += thunderSample * (v.thF64[b64 + TH_F64_GAIN_R] ?? 0);

          const rem = samplesLeft - 1;
          v.thI32[b32 + TH_I32_SAMPLES_LEFT] = rem;
          if (rem <= 0) {
            v.thI32[b32 + TH_I32_ACTIVE] = 0;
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
    v.scalF64[F64_BED_LP_L1] = flushDenormal(bedLpL1);
    v.scalF64[F64_BED_LP_L2] = flushDenormal(bedLpL2);
    v.scalF64[F64_BED_HP_L] = flushDenormal(bedHpL);
    v.scalF64[F64_BED_LP_R1] = flushDenormal(bedLpR1);
    v.scalF64[F64_BED_LP_R2] = flushDenormal(bedLpR2);
    v.scalF64[F64_BED_HP_R] = flushDenormal(bedHpR);
    v.scalF64[F64_HOWL_BAND_L] = flushDenormal(howlBandL);
    v.scalF64[F64_HOWL_LOW_L] = flushDenormal(howlLowL);
    v.scalF64[F64_HOWL_BAND_R] = flushDenormal(howlBandR);
    v.scalF64[F64_HOWL_LOW_R] = flushDenormal(howlLowR);
    v.scalF64[F64_DROP_ENV_L] = dropEnvL;
    v.scalF64[F64_DROP_ENV_R] = dropEnvR;
    v.scalF64[F64_DROP_PHASE_L] = dropPhaseL;
    v.scalF64[F64_DROP_PHASE_R] = dropPhaseR;
    v.scalF64[F64_DROP_INC_L] = dropIncL;
    v.scalF64[F64_DROP_INC_R] = dropIncR;
    v.scalF64[F64_GUST_PHASE] = gustPhase;
    v.scalF64[F64_BLOCK_PEAK] = blockPeak;

    for (let tIdx = 0; tIdx < STORM_AUDIO_MAX_THUNDER_SLOTS; tIdx++) {
      const b64 = tIdx << TH_F64_SHIFT;
      v.thF64[b64 + TH_F64_LP1] = flushDenormal(v.thF64[b64 + TH_F64_LP1] ?? 0);
      v.thF64[b64 + TH_F64_LP2] = flushDenormal(v.thF64[b64 + TH_F64_LP2] ?? 0);
    }
  }

  getStats(): StormFrontAudioStats {
    const v = this.#v;
    let activeThunder = 0;
    let pendingThunder = 0;
    for (let i = 0; i < STORM_AUDIO_MAX_THUNDER_SLOTS; i++) {
      const b32 = i << TH_I32_SHIFT;
      if ((v.thI32[b32 + TH_I32_ACTIVE] ?? 0) === 0) continue;
      if ((v.thI32[b32 + TH_I32_DELAY_SAMPLES] ?? 0) > 0) pendingThunder++;
      else activeThunder++;
    }
    return {
      blocks: this.#blocks,
      activeThunder,
      pendingThunder,
      precipEnvelope: this.#precipEnv,
      peakAbs: v.scalF64[F64_BLOCK_PEAK] ?? 0,
    };
  }

  #computeDensityGain(): number {
    const d = this.#params.airDensity;
    if (d <= STORM_VACUUM_DENSITY_CUTOFF) return 0;
    return Math.min(1.4, Math.sqrt(d));
  }

  #nextUint32(): number {
    let x = (this.#v.rngU32[I32_RNG] ?? 0) >>> 0;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    const next = x >>> 0 || 1;
    this.#v.rngU32[I32_RNG] = next;
    return next;
  }

  #nextUnit(): number {
    return this.#nextUint32() * 2.3283064365386963e-10;
  }

  #nextSigned(): number {
    return this.#nextUnit() * 2 - 1;
  }
}
