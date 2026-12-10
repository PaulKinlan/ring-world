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
import {
  BIOME_AMBIENCE_KERNEL_MAX_BLOCK,
  type BiomeAmbienceKernelViews,
  createBiomeAmbienceKernel,
  F64_ALPINE_BAND_L,
  F64_ALPINE_BAND_R,
  F64_ALPINE_ENV,
  F64_ALPINE_F,
  F64_ALPINE_LOW_L,
  F64_ALPINE_LOW_R,
  F64_AVIAN_ENV,
  F64_AXIAL_ENV,
  F64_AXIAL_INC_1,
  F64_AXIAL_INC_2,
  F64_AXIAL_INC_3,
  F64_AXIAL_PHASE_1,
  F64_AXIAL_PHASE_2,
  F64_AXIAL_PHASE_3,
  F64_BLOCK_PEAK,
  F64_CANOPY_BAND_L,
  F64_CANOPY_BAND_R,
  F64_CANOPY_ENV,
  F64_CANOPY_F,
  F64_CANOPY_LOW_L,
  F64_CANOPY_LOW_R,
  F64_CHIRP_PROB,
  F64_CHIRP0_BASE,
  F64_CHIRP1_BASE,
  F64_COASTAL_ENV,
  F64_CRICKET_ENV,
  F64_CRICKET_INC_A,
  F64_CRICKET_INC_B,
  F64_CRICKET_MOD_INC,
  F64_CRICKET_MOD_PHASE,
  F64_CRICKET_PHASE_A,
  F64_CRICKET_PHASE_B,
  F64_INV_SR,
  F64_OUT_SCALE,
  F64_RAMP_ALPHA,
  F64_SAMPLE_RATE,
  F64_SURF_LFO_INC_L,
  F64_SURF_LFO_INC_R,
  F64_SURF_LP_COEFF,
  F64_SURF_LP_L1,
  F64_SURF_LP_L2,
  F64_SURF_LP_R1,
  F64_SURF_LP_R2,
  F64_SURF_PHASE_L,
  F64_SURF_PHASE_R,
  F64_T_ALPINE,
  F64_T_AVIAN,
  F64_T_AXIAL,
  F64_T_CANOPY,
  F64_T_COASTAL,
  F64_T_CRICKET,
  F64_T_OUT_SCALE,
  I32_ANY_CHIRP_ACTIVE,
  I32_CHIRP0_ACTIVE,
  I32_CHIRP0_LEFT,
  I32_CHIRP0_TOTAL,
  I32_CHIRP1_ACTIVE,
  I32_CHIRP1_LEFT,
  I32_CHIRP1_TOTAL,
  I32_MONO,
  I32_REDUCED_MOTION,
  I32_RNG,
  isBiomeAmbienceTsFallbackForced,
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

function copyWasmOutputs(
  v: BiomeAmbienceKernelViews,
  outL: Float32Array,
  outR: Float32Array,
  offset: number,
  chunk: number,
): void {
  const srcL = v.outL4096;
  const srcR = v.outR4096;
  if (!srcL || !srcR) return;
  if (chunk === 128 && offset === 0 && outL.length >= 128 && outR.length >= 128) {
    outL.set(v.outL128 as Float32Array);
    outR.set(v.outR128 as Float32Array);
    return;
  }
  if (
    chunk === BIOME_AMBIENCE_KERNEL_MAX_BLOCK &&
    offset + chunk <= outL.length &&
    offset + chunk <= outR.length
  ) {
    outL.set(srcL, offset);
    outR.set(srcR, offset);
    return;
  }
  for (let i = 0; i < chunk; i++) {
    outL[offset + i] = srcL[i] ?? 0;
    outR[offset + i] = srcR[i] ?? 0;
  }
}

/**
 * Deterministic, zero-allocation stereo procedural biome ambience engine.
 * Runs a zero-import 1-page WebAssembly DSP kernel when available (with transparent in-place
 * TypeScript fallback), enforcing exact `0.0000` airless silence (`airDensity <= 0.02`),
 * smooth zipper-free per-sample exponential parameter ramps, WCAG `reducedMotion` calm mode,
 * exact `monoAudio` fold-down, denormal flushing, and C1 soft-knee limiting (`0.68..0.90`).
 */
export class BiomeAmbienceEngine {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #sample: BiomeAmbienceSample;
  readonly #v: BiomeAmbienceKernelViews;
  #targets: BiomeAmbienceTargets;
  #blocks = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<Partial<BiomeAmbienceSample>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#sample = sanitizeBiomeAmbienceSample(initialSample, emptyBiomeAmbienceSample());
    this.#targets = computeBiomeAmbienceTargets(this.#sample);
    this.#v = createBiomeAmbienceKernel();

    const s = this.#v.scalF64;
    const i32 = this.#v.scalI32;
    this.#v.rngU32[I32_RNG] = this.#sample.seed >>> 0 || DEFAULT_BIOME_AMBIENCE_SAMPLE.seed;
    i32[I32_CHIRP0_TOTAL] = 1;
    i32[I32_CHIRP1_TOTAL] = 1;
    s[F64_SAMPLE_RATE] = this.#sampleRate;
    s[F64_INV_SR] = this.#invSampleRate;
    s[F64_OUT_SCALE] = this.#targets.masterGain * this.#targets.densityScale;
    s[F64_SURF_PHASE_R] = 1.7;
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

  get usesWasm(): boolean {
    return this.#v.usesWasm && !isBiomeAmbienceTsFallbackForced();
  }

  setSample(
    patch: Readonly<Partial<BiomeAmbienceSample>> | null | undefined,
  ): BiomeAmbienceTargets {
    const prevSeed = this.#sample.seed;
    mergeBiomeAmbienceSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#v.rngU32[I32_RNG] = this.#sample.seed >>> 0 || DEFAULT_BIOME_AMBIENCE_SAMPLE.seed;
    }
    this.#targets = computeBiomeAmbienceTargets(this.#sample);
    return this.#targets;
  }

  reset(): void {
    const i32 = this.#v.scalI32;
    const s = this.#v.scalF64;
    this.#blocks = 0;
    this.#v.rngU32[I32_RNG] = this.#sample.seed >>> 0 || DEFAULT_BIOME_AMBIENCE_SAMPLE.seed;
    i32[I32_ANY_CHIRP_ACTIVE] = 0;
    i32[I32_CHIRP0_ACTIVE] = 0;
    i32[I32_CHIRP0_LEFT] = 0;
    i32[I32_CHIRP0_TOTAL] = 1;
    i32[I32_CHIRP1_ACTIVE] = 0;
    i32[I32_CHIRP1_LEFT] = 0;
    i32[I32_CHIRP1_TOTAL] = 1;
    s[F64_COASTAL_ENV] = 0;
    s[F64_CANOPY_ENV] = 0;
    s[F64_ALPINE_ENV] = 0;
    s[F64_AVIAN_ENV] = 0;
    s[F64_CRICKET_ENV] = 0;
    s[F64_AXIAL_ENV] = 0;
    s[F64_SURF_LP_L1] = 0;
    s[F64_SURF_LP_L2] = 0;
    s[F64_SURF_LP_R1] = 0;
    s[F64_SURF_LP_R2] = 0;
    s[F64_SURF_PHASE_L] = 0;
    s[F64_SURF_PHASE_R] = 1.7;
    s[F64_CANOPY_LOW_L] = 0;
    s[F64_CANOPY_BAND_L] = 0;
    s[F64_CANOPY_LOW_R] = 0;
    s[F64_CANOPY_BAND_R] = 0;
    s[F64_ALPINE_LOW_L] = 0;
    s[F64_ALPINE_BAND_L] = 0;
    s[F64_ALPINE_LOW_R] = 0;
    s[F64_ALPINE_BAND_R] = 0;
    s[F64_CRICKET_PHASE_A] = 0;
    s[F64_CRICKET_PHASE_B] = 0;
    s[F64_CRICKET_MOD_PHASE] = 0;
    s[F64_AXIAL_PHASE_1] = 0;
    s[F64_AXIAL_PHASE_2] = 0;
    s[F64_AXIAL_PHASE_3] = 0;
    s[F64_BLOCK_PEAK] = 0;
  }

  /** Renders one stereo audio quantum (typically 128 frames) into `outL`/`outR` with zero allocations. */
  processBlock(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const v = this.#v;
    const i32 = v.scalI32;
    const s = v.scalF64;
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

    const anyChirpActive =
      (i32[I32_CHIRP0_ACTIVE] ?? 0) !== 0 || (i32[I32_CHIRP1_ACTIVE] ?? 0) !== 0;
    const anyEnvLive =
      (s[F64_COASTAL_ENV] ?? 0) > 1e-6 ||
      (s[F64_CANOPY_ENV] ?? 0) > 1e-6 ||
      (s[F64_ALPINE_ENV] ?? 0) > 1e-6 ||
      (s[F64_AVIAN_ENV] ?? 0) > 1e-6 ||
      (s[F64_CRICKET_ENV] ?? 0) > 1e-6 ||
      (s[F64_AXIAL_ENV] ?? 0) > 1e-6;

    // Fast-path exact 0.0000 silence when airless/muted/all layers off and settled.
    if (!anyTarget && !anyEnvLive && !anyChirpActive) {
      s[F64_COASTAL_ENV] = 0;
      s[F64_CANOPY_ENV] = 0;
      s[F64_ALPINE_ENV] = 0;
      s[F64_AVIAN_ENV] = 0;
      s[F64_CRICKET_ENV] = 0;
      s[F64_AXIAL_ENV] = 0;
      s[F64_OUT_SCALE] = targetOutScale;
      s[F64_BLOCK_PEAK] = 0;
      i32[I32_ANY_CHIRP_ACTIVE] = 0;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    const invSr = this.#invSampleRate;
    const canopyHz = 1_450 + t.windNorm * 1_150;
    const alpineHz = 440 + t.windNorm * 380;

    i32[I32_MONO] = t.monoAudio ? 1 : 0;
    i32[I32_REDUCED_MOTION] = t.reducedMotion ? 1 : 0;
    i32[I32_ANY_CHIRP_ACTIVE] = anyChirpActive ? 1 : 0;

    s[F64_T_COASTAL] = t.coastalSurf;
    s[F64_T_CANOPY] = t.canopyRustle;
    s[F64_T_ALPINE] = t.alpineWind;
    s[F64_T_AVIAN] = t.avianChorus;
    s[F64_T_CRICKET] = t.cricketChorus;
    s[F64_T_AXIAL] = t.axialHum;
    s[F64_T_OUT_SCALE] = targetOutScale;
    s[F64_RAMP_ALPHA] = 1 - Math.exp(-invSr / 0.045);
    s[F64_SURF_LP_COEFF] = 1 - Math.exp(-TWO_PI * (340 + t.windNorm * 720) * invSr);
    s[F64_SURF_LFO_INC_L] = t.reducedMotion ? 0 : TWO_PI * 0.11 * invSr;
    s[F64_SURF_LFO_INC_R] = t.reducedMotion ? 0 : TWO_PI * 0.165 * invSr;
    s[F64_CANOPY_F] = Math.min(0.65, 2 * Math.sin(Math.PI * canopyHz * invSr));
    s[F64_ALPINE_F] = Math.min(0.45, 2 * Math.sin(Math.PI * alpineHz * invSr));
    s[F64_CRICKET_INC_A] = TWO_PI * 3_880 * invSr;
    s[F64_CRICKET_INC_B] = TWO_PI * 4_210 * invSr;
    s[F64_CRICKET_MOD_INC] = TWO_PI * (t.reducedMotion ? 0.6 : 4.2) * invSr;
    s[F64_AXIAL_INC_1] = TWO_PI * 72 * invSr;
    s[F64_AXIAL_INC_2] = TWO_PI * 144 * invSr;
    s[F64_AXIAL_INC_3] = TWO_PI * 216 * invSr;
    s[F64_CHIRP_PROB] =
      t.avianChorus > 0.02 ? t.avianChorus * (t.reducedMotion ? 0.3 : 0.75) * invSr : 0;

    const useWasm = v.renderBlock !== null && !isBiomeAmbienceTsFallbackForced();
    for (let offset = 0; offset < frames; offset += BIOME_AMBIENCE_KERNEL_MAX_BLOCK) {
      const chunk = Math.min(BIOME_AMBIENCE_KERNEL_MAX_BLOCK, frames - offset);
      const resetPeak = offset === 0 ? 1 : 0;
      const finalize = offset + chunk >= frames ? 1 : 0;
      if (useWasm && v.renderBlock) {
        v.renderBlock(chunk, resetPeak, finalize);
        copyWasmOutputs(v, outL, outR, offset, chunk);
      } else {
        this.#processChunkTs(outL, outR, offset, chunk, resetPeak !== 0, finalize !== 0);
      }
    }
  }

  getStats(): BiomeAmbienceStats {
    const i32 = this.#v.scalI32;
    const s = this.#v.scalF64;
    const activeChirps =
      ((i32[I32_CHIRP0_ACTIVE] ?? 0) !== 0 ? 1 : 0) + ((i32[I32_CHIRP1_ACTIVE] ?? 0) !== 0 ? 1 : 0);
    return {
      blocks: this.#blocks,
      activeChirps,
      coastalEnv: s[F64_COASTAL_ENV] ?? 0,
      canopyEnv: s[F64_CANOPY_ENV] ?? 0,
      alpineEnv: s[F64_ALPINE_ENV] ?? 0,
      axialEnv: s[F64_AXIAL_ENV] ?? 0,
      peakAbs: s[F64_BLOCK_PEAK] ?? 0,
    };
  }

  #processChunkTs(
    outL: Float32Array,
    outR: Float32Array,
    offset: number,
    frames: number,
    resetPeak: boolean,
    finalize: boolean,
  ): void {
    const i32 = this.#v.scalI32;
    const s = this.#v.scalF64;
    const mono = (i32[I32_MONO] ?? 0) !== 0;
    const red = (i32[I32_REDUCED_MOTION] ?? 0) !== 0;
    let anyChirpActive = (i32[I32_ANY_CHIRP_ACTIVE] ?? 0) !== 0;

    let coastalEnv = s[F64_COASTAL_ENV] ?? 0;
    let canopyEnv = s[F64_CANOPY_ENV] ?? 0;
    let alpineEnv = s[F64_ALPINE_ENV] ?? 0;
    let avianEnv = s[F64_AVIAN_ENV] ?? 0;
    let cricketEnv = s[F64_CRICKET_ENV] ?? 0;
    let axialEnv = s[F64_AXIAL_ENV] ?? 0;
    let outScale = s[F64_OUT_SCALE] ?? 0;

    let surfLpL1 = s[F64_SURF_LP_L1] ?? 0;
    let surfLpL2 = s[F64_SURF_LP_L2] ?? 0;
    let surfLpR1 = s[F64_SURF_LP_R1] ?? 0;
    let surfLpR2 = s[F64_SURF_LP_R2] ?? 0;
    let surfPhaseL = s[F64_SURF_PHASE_L] ?? 0;
    let surfPhaseR = s[F64_SURF_PHASE_R] ?? 0;

    let canopyLowL = s[F64_CANOPY_LOW_L] ?? 0;
    let canopyBandL = s[F64_CANOPY_BAND_L] ?? 0;
    let canopyLowR = s[F64_CANOPY_LOW_R] ?? 0;
    let canopyBandR = s[F64_CANOPY_BAND_R] ?? 0;

    let alpineLowL = s[F64_ALPINE_LOW_L] ?? 0;
    let alpineBandL = s[F64_ALPINE_BAND_L] ?? 0;
    let alpineLowR = s[F64_ALPINE_LOW_R] ?? 0;
    let alpineBandR = s[F64_ALPINE_BAND_R] ?? 0;

    let cricketPhaseA = s[F64_CRICKET_PHASE_A] ?? 0;
    let cricketPhaseB = s[F64_CRICKET_PHASE_B] ?? 0;
    let cricketModPhase = s[F64_CRICKET_MOD_PHASE] ?? 0;

    let axialPhase1 = s[F64_AXIAL_PHASE_1] ?? 0;
    let axialPhase2 = s[F64_AXIAL_PHASE_2] ?? 0;
    let axialPhase3 = s[F64_AXIAL_PHASE_3] ?? 0;
    let blockPeak = resetPeak ? 0 : (s[F64_BLOCK_PEAK] ?? 0);

    const tCoastal = s[F64_T_COASTAL] ?? 0;
    const tCanopy = s[F64_T_CANOPY] ?? 0;
    const tAlpine = s[F64_T_ALPINE] ?? 0;
    const tAvian = s[F64_T_AVIAN] ?? 0;
    const tCricket = s[F64_T_CRICKET] ?? 0;
    const tAxial = s[F64_T_AXIAL] ?? 0;
    const tOutScale = s[F64_T_OUT_SCALE] ?? 0;
    const rampAlpha = s[F64_RAMP_ALPHA] ?? 0;
    const surfLpCoeff = s[F64_SURF_LP_COEFF] ?? 0;
    const surfLfoIncL = s[F64_SURF_LFO_INC_L] ?? 0;
    const surfLfoIncR = s[F64_SURF_LFO_INC_R] ?? 0;
    const canopyF = s[F64_CANOPY_F] ?? 0;
    const alpineF = s[F64_ALPINE_F] ?? 0;
    const cricketIncA = s[F64_CRICKET_INC_A] ?? 0;
    const cricketIncB = s[F64_CRICKET_INC_B] ?? 0;
    const cricketModInc = s[F64_CRICKET_MOD_INC] ?? 0;
    const axialInc1 = s[F64_AXIAL_INC_1] ?? 0;
    const axialInc2 = s[F64_AXIAL_INC_2] ?? 0;
    const axialInc3 = s[F64_AXIAL_INC_3] ?? 0;
    const chirpProb = s[F64_CHIRP_PROB] ?? 0;

    for (let i = 0; i < frames; i++) {
      coastalEnv += (tCoastal - coastalEnv) * rampAlpha;
      canopyEnv += (tCanopy - canopyEnv) * rampAlpha;
      alpineEnv += (tAlpine - alpineEnv) * rampAlpha;
      avianEnv += (tAvian - avianEnv) * rampAlpha;
      cricketEnv += (tCricket - cricketEnv) * rampAlpha;
      axialEnv += (tAxial - axialEnv) * rampAlpha;
      outScale += (tOutScale - outScale) * rampAlpha;

      const nL = this.#nextSigned();
      const nR = mono ? nL : this.#nextSigned();

      let sumL = 0;
      let sumR = 0;

      if (coastalEnv > 1e-5) {
        surfLpL1 += (nL - surfLpL1) * surfLpCoeff;
        surfLpL2 += (surfLpL1 - surfLpL2) * surfLpCoeff;
        surfLpR1 += (nR - surfLpR1) * surfLpCoeff;
        surfLpR2 += (surfLpR1 - surfLpR2) * surfLpCoeff;

        let surgeL = 0.78;
        let surgeR = 0.78;
        if (surfLfoIncL > 0) {
          surfPhaseL += surfLfoIncL;
          if (surfPhaseL >= TWO_PI) surfPhaseL -= TWO_PI;
          surfPhaseR += surfLfoIncR;
          if (surfPhaseR >= TWO_PI) surfPhaseR -= TWO_PI;
          surgeL = 0.62 + 0.38 * Math.sin(surfPhaseL);
          surgeR = mono ? surgeL : 0.62 + 0.38 * Math.sin(surfPhaseR);
        }
        sumL += surfLpL2 * coastalEnv * 0.42 * surgeL;
        sumR += surfLpR2 * coastalEnv * 0.42 * surgeR;
      }

      if (canopyEnv > 1e-5) {
        const hpCL = nL - canopyLowL - 0.62 * canopyBandL;
        canopyBandL += canopyF * hpCL;
        canopyLowL += canopyF * canopyBandL;

        const hpCR = nR - canopyLowR - 0.62 * canopyBandR;
        canopyBandR += canopyF * hpCR;
        canopyLowR += canopyF * canopyBandR;

        sumL += canopyBandL * canopyEnv * 0.16;
        sumR += canopyBandR * canopyEnv * 0.16;
      }

      if (alpineEnv > 1e-5) {
        const hpAL = nL - alpineLowL - 0.14 * alpineBandL;
        alpineBandL += alpineF * hpAL;
        alpineLowL += alpineF * alpineBandL;

        const hpAR = nR - alpineLowR - 0.14 * alpineBandR;
        alpineBandR += alpineF * hpAR;
        alpineLowR += alpineF * alpineBandR;

        sumL += (alpineBandL * 0.18 + alpineLowL * 0.06) * alpineEnv;
        sumR += (alpineBandR * 0.18 + alpineLowR * 0.06) * alpineEnv;
      }

      if (chirpProb > 0 && this.#nextUnit() < chirpProb) {
        this.#spawnChirpTs(mono, red);
        anyChirpActive = true;
      }
      if (anyChirpActive) {
        let liveCount = 0;
        for (let cIdx = 0; cIdx < 2; cIdx++) {
          const iAct = cIdx === 0 ? I32_CHIRP0_ACTIVE : I32_CHIRP1_ACTIVE;
          if ((i32[iAct] ?? 0) === 0) continue;
          const iLeft = cIdx === 0 ? I32_CHIRP0_LEFT : I32_CHIRP1_LEFT;
          const iTot = cIdx === 0 ? I32_CHIRP0_TOTAL : I32_CHIRP1_TOTAL;
          const fBase = cIdx === 0 ? F64_CHIRP0_BASE : F64_CHIRP1_BASE;
          const left = i32[iLeft] ?? 0;
          const tot = i32[iTot] ?? 1;
          const prog = 1 - left / tot;
          const env = Math.sin(Math.PI * prog);
          const incStart = s[fBase + 1] ?? 0;
          const incEnd = s[fBase + 2] ?? 0;
          let phase = (s[fBase] ?? 0) + incStart + (incEnd - incStart) * prog;
          if (phase >= TWO_PI) phase -= TWO_PI;
          s[fBase] = phase;
          const sig = Math.sin(phase) * env * avianEnv;
          sumL += sig * (s[fBase + 3] ?? 0);
          sumR += sig * (s[fBase + 4] ?? 0);
          const nextLeft = left - 1;
          i32[iLeft] = nextLeft;
          if (nextLeft <= 0) i32[iAct] = 0;
          else liveCount++;
        }
        anyChirpActive = liveCount > 0;
      }

      if (cricketEnv > 1e-5) {
        cricketPhaseA += cricketIncA;
        if (cricketPhaseA >= TWO_PI) cricketPhaseA -= TWO_PI;
        cricketPhaseB += cricketIncB;
        if (cricketPhaseB >= TWO_PI) cricketPhaseB -= TWO_PI;
        cricketModPhase += cricketModInc;
        if (cricketModPhase >= TWO_PI) cricketModPhase -= TWO_PI;
        const pulse = red ? 0.55 : Math.max(0, Math.sin(cricketModPhase));
        const crA = Math.sin(cricketPhaseA) * pulse * cricketEnv * 0.032;
        const crB = Math.sin(cricketPhaseB) * pulse * cricketEnv * 0.028;
        sumL += crA + crB * 0.35;
        sumR += mono ? crA + crB * 0.35 : crB + crA * 0.35;
      }

      if (axialEnv > 1e-5) {
        axialPhase1 += axialInc1;
        if (axialPhase1 >= TWO_PI) axialPhase1 -= TWO_PI;
        axialPhase2 += axialInc2;
        if (axialPhase2 >= TWO_PI) axialPhase2 -= TWO_PI;
        axialPhase3 += axialInc3;
        if (axialPhase3 >= TWO_PI) axialPhase3 -= TWO_PI;
        const hum =
          (Math.sin(axialPhase1) * 0.55 +
            Math.sin(axialPhase2) * 0.3 +
            Math.sin(axialPhase3) * 0.15) *
          axialEnv *
          0.075;
        sumL += hum;
        sumR += hum;
      }

      let finalL = softLimit(sumL * outScale);
      let finalR = softLimit(sumR * outScale);
      if (mono) {
        const m = 0.5 * (finalL + finalR);
        finalL = m;
        finalR = m;
      }

      outL[offset + i] = finalL;
      outR[offset + i] = finalR;
      const aL = Math.abs(finalL);
      const aR = Math.abs(finalR);
      if (aL > blockPeak) blockPeak = aL;
      if (aR > blockPeak) blockPeak = aR;
    }

    if (finalize) {
      if (tCoastal === 0 && coastalEnv < 1e-5) coastalEnv = 0;
      if (tCanopy === 0 && canopyEnv < 1e-5) canopyEnv = 0;
      if (tAlpine === 0 && alpineEnv < 1e-5) alpineEnv = 0;
      if (tAvian === 0 && avianEnv < 1e-5) avianEnv = 0;
      if (tCricket === 0 && cricketEnv < 1e-5) cricketEnv = 0;
      if (tAxial === 0 && axialEnv < 1e-5) axialEnv = 0;
      if (tOutScale === 0 && outScale < 1e-5) outScale = 0;

      surfLpL1 = flushDenormal(surfLpL1);
      surfLpL2 = flushDenormal(surfLpL2);
      surfLpR1 = flushDenormal(surfLpR1);
      surfLpR2 = flushDenormal(surfLpR2);
      canopyLowL = flushDenormal(canopyLowL);
      canopyBandL = flushDenormal(canopyBandL);
      canopyLowR = flushDenormal(canopyLowR);
      canopyBandR = flushDenormal(canopyBandR);
      alpineLowL = flushDenormal(alpineLowL);
      alpineBandL = flushDenormal(alpineBandL);
      alpineLowR = flushDenormal(alpineLowR);
      alpineBandR = flushDenormal(alpineBandR);
    }

    i32[I32_ANY_CHIRP_ACTIVE] = anyChirpActive ? 1 : 0;
    s[F64_COASTAL_ENV] = coastalEnv;
    s[F64_CANOPY_ENV] = canopyEnv;
    s[F64_ALPINE_ENV] = alpineEnv;
    s[F64_AVIAN_ENV] = avianEnv;
    s[F64_CRICKET_ENV] = cricketEnv;
    s[F64_AXIAL_ENV] = axialEnv;
    s[F64_OUT_SCALE] = outScale;
    s[F64_SURF_LP_L1] = surfLpL1;
    s[F64_SURF_LP_L2] = surfLpL2;
    s[F64_SURF_LP_R1] = surfLpR1;
    s[F64_SURF_LP_R2] = surfLpR2;
    s[F64_SURF_PHASE_L] = surfPhaseL;
    s[F64_SURF_PHASE_R] = surfPhaseR;
    s[F64_CANOPY_LOW_L] = canopyLowL;
    s[F64_CANOPY_BAND_L] = canopyBandL;
    s[F64_CANOPY_LOW_R] = canopyLowR;
    s[F64_CANOPY_BAND_R] = canopyBandR;
    s[F64_ALPINE_LOW_L] = alpineLowL;
    s[F64_ALPINE_BAND_L] = alpineBandL;
    s[F64_ALPINE_LOW_R] = alpineLowR;
    s[F64_ALPINE_BAND_R] = alpineBandR;
    s[F64_CRICKET_PHASE_A] = cricketPhaseA;
    s[F64_CRICKET_PHASE_B] = cricketPhaseB;
    s[F64_CRICKET_MOD_PHASE] = cricketModPhase;
    s[F64_AXIAL_PHASE_1] = axialPhase1;
    s[F64_AXIAL_PHASE_2] = axialPhase2;
    s[F64_AXIAL_PHASE_3] = axialPhase3;
    s[F64_BLOCK_PEAK] = blockPeak;
  }

  #spawnChirpTs(mono: boolean, reducedMotion: boolean): void {
    const i32 = this.#v.scalI32;
    const s = this.#v.scalF64;
    let slot = -1;
    if ((i32[I32_CHIRP0_ACTIVE] ?? 0) === 0) slot = 0;
    else if ((i32[I32_CHIRP1_ACTIVE] ?? 0) === 0) slot = 1;
    if (slot < 0) return;

    const durS = 0.08 + this.#nextUnit() * 0.11;
    const baseHz = 1_950 + this.#nextUnit() * 1_450;
    const glide = (this.#nextUnit() - 0.35) * (reducedMotion ? 160 : 520);
    const pan = mono || reducedMotion ? 0 : (this.#nextUnit() * 2 - 1) * 0.65;
    const angle = (pan + 1) * 0.25 * Math.PI;
    const amp = 0.065 + this.#nextUnit() * 0.045;
    const totalSamples = Math.max(64, Math.floor(durS * this.#sampleRate));

    if (slot === 0) {
      i32[I32_CHIRP0_ACTIVE] = 1;
      i32[I32_CHIRP0_LEFT] = totalSamples;
      i32[I32_CHIRP0_TOTAL] = totalSamples;
    } else {
      i32[I32_CHIRP1_ACTIVE] = 1;
      i32[I32_CHIRP1_LEFT] = totalSamples;
      i32[I32_CHIRP1_TOTAL] = totalSamples;
    }
    const fBase = slot === 0 ? F64_CHIRP0_BASE : F64_CHIRP1_BASE;
    s[fBase] = 0;
    s[fBase + 1] = TWO_PI * baseHz * this.#invSampleRate;
    s[fBase + 2] = TWO_PI * Math.max(1_100, baseHz + glide) * this.#invSampleRate;
    s[fBase + 3] = amp * Math.cos(angle);
    s[fBase + 4] = amp * Math.sin(angle);
  }

  #nextUint32(): number {
    const rng = this.#v.rngU32;
    let x = (rng[I32_RNG] ?? 1) >>> 0;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    const next = x >>> 0 || 1;
    rng[I32_RNG] = next;
    return next;
  }

  #nextUnit(): number {
    return this.#nextUint32() * 2.3283064365386963e-10;
  }

  #nextSigned(): number {
    return this.#nextUnit() * 2 - 1;
  }
}
