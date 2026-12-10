// Zero-allocation 48 kHz procedural synthesizer for the rim-wall vacuum sky-track &
// spill-mountain ascender (`packages/audio/src/rim-ascender/`, Refs #173 Mechanic #3).
//
// Three physical acoustic layers:
//   1. Maglev rail harmonic hum + stator/sleeper pulse cadence + pressurized-cabin resonance
//      (transmits structurally through the carriage even in hard vacuum).
//   2. Barometric thinning-air & vacuum transition SVF bandpass whisper
//      (both gain and center frequency smoothly attenuate to exact 0.0 in vacuum).
//   3. Spill-mountain reentry aero-brake rush (2-stage dynamic-pressure lowpass roar +
//      high-Mach thermal shock SVF bandpass + stereo buffeting envelope; 0.0 in vacuum).
//
// Delegates the hot per-sample DSP loop to the zero-import hand-written WAT/WASM kernel
// (`wasm/rim-ascender-kernel.wat`) with an exact pure-TS fallback (< 1e-6 float32 parity).
import {
  computeRimAscenderTargets,
  DEFAULT_RIM_ASCENDER_SAMPLE,
  describeRimAscenderCue,
  mergeRimAscenderSample,
  type RimAscenderCaptionCue,
  type RimAscenderRegime,
  type RimAscenderSample,
  type RimAscenderTargets,
  sanitizeRimAscenderSample,
} from './types.ts';
import {
  getRimAscenderWasmKernel,
  RIM_ASCENDER_WASM_MAX_FRAMES,
  type RimAscenderWasmKernel,
} from './wasm/index.ts';

const TWO_PI = Math.PI * 2;
const DEFAULT_SAMPLE_RATE = 48_000;
const MIN_SAMPLE_RATE = 8_000;
const MAX_SAMPLE_RATE = 192_000;
const ENVELOPE_TAU_S = 0.045;
const LIMITER_KNEE = 0.68;
const LIMITER_CEIL = 0.92;
const LIMITER_HEADROOM = LIMITER_CEIL - LIMITER_KNEE;
const DENORMAL_FLOOR = 1e-24;

/** Diagnostic telemetry snapshot returned by `RimAscenderSynth.getStats()`. */
export interface RimAscenderStats {
  readonly sampleRate: number;
  readonly blocksProcessed: number;
  readonly peakAbs: number;
  readonly usingWasm: boolean;
  readonly active: boolean;
  readonly regime: RimAscenderRegime;
}

function sanitizeSampleRate(sr: number): number {
  if (!Number.isFinite(sr) || sr < MIN_SAMPLE_RATE || sr > MAX_SAMPLE_RATE) {
    return DEFAULT_SAMPLE_RATE;
  }
  return sr;
}

function softLimit(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const ax = Math.abs(x);
  if (ax <= LIMITER_KNEE) return x;
  const ex = (ax - LIMITER_KNEE) / LIMITER_HEADROOM;
  const lim = LIMITER_KNEE + (LIMITER_HEADROOM * ex) / (1 + ex);
  return x < 0 ? -lim : lim;
}

function flushDenormal(x: number): number {
  if (!Number.isFinite(x) || Math.abs(x) < DENORMAL_FLOOR) return 0;
  return x;
}

export class RimAscenderSynth {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #rampAlpha: number;
  #sample: RimAscenderSample;
  #targets: RimAscenderTargets;

  // Persistent PRNG & smooth per-layer envelopes.
  #rngState: number;
  #railEnv = 0;
  #airEnv = 0;
  #reentryEnv = 0;
  #masterEnv = 0;

  // Layer 1: maglev rail harmonic oscillator + sleeper pulse + pressurized cabin phases.
  #railPhase = 0;
  #railSubPhase = 0;
  #sleeperPhase = 0;
  #cabinPhase = 0;

  // Layer 2: thinning-air SVF bandpass + slow stereo breath LFOs.
  #airLowL = 0;
  #airBandL = 0;
  #airLowR = 0;
  #airBandR = 0;
  #airLfoL = 0;
  #airLfoR = 0.37;

  // Layer 3: reentry 2-stage lowpass roar + high-Mach shock SVF + stereo buffet LFOs.
  #reentryLpL1 = 0;
  #reentryLpL2 = 0;
  #reentryLpR1 = 0;
  #reentryLpR2 = 0;
  #shockLowL = 0;
  #shockBandL = 0;
  #shockLowR = 0;
  #shockBandR = 0;
  #buffetL = 0;
  #buffetR = 0.43;

  // Telemetry.
  #blocksProcessed = 0;
  #lastPeakAbs = 0;
  #lastUsedWasm = false;

  constructor(
    sampleRate = DEFAULT_SAMPLE_RATE,
    initialSample?: Readonly<Partial<RimAscenderSample>> | null,
  ) {
    this.#sampleRate = sanitizeSampleRate(sampleRate);
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#rampAlpha = 1 - Math.exp(-this.#invSampleRate / ENVELOPE_TAU_S);
    this.#sample = sanitizeRimAscenderSample(initialSample, DEFAULT_RIM_ASCENDER_SAMPLE);
    this.#targets = computeRimAscenderTargets(this.#sample);
    this.#rngState = this.#sample.seed >>> 0 || 1;
  }

  get sampleRate(): number {
    return this.#sampleRate;
  }

  getSample(): RimAscenderSample {
    return this.#sample;
  }

  getTargets(): RimAscenderTargets {
    return this.#targets;
  }

  getCaptionCue(): RimAscenderCaptionCue | null {
    return describeRimAscenderCue(this.#sample);
  }

  getStats(): RimAscenderStats {
    return {
      sampleRate: this.#sampleRate,
      blocksProcessed: this.#blocksProcessed,
      peakAbs: this.#lastPeakAbs,
      usingWasm: this.#lastUsedWasm,
      active: this.#targets.active,
      regime: this.#targets.regime,
    };
  }

  setSample(patch: Readonly<Partial<RimAscenderSample>> | null | undefined): void {
    this.#sample = mergeRimAscenderSample(this.#sample, patch);
    this.#targets = computeRimAscenderTargets(this.#sample);
  }

  reset(sample?: Readonly<Partial<RimAscenderSample>> | null): void {
    if (sample !== undefined) {
      this.#sample = sanitizeRimAscenderSample(sample, DEFAULT_RIM_ASCENDER_SAMPLE);
      this.#targets = computeRimAscenderTargets(this.#sample);
    }
    this.#rngState = this.#sample.seed >>> 0 || 1;
    this.#railEnv = 0;
    this.#airEnv = 0;
    this.#reentryEnv = 0;
    this.#masterEnv = 0;
    this.#railPhase = 0;
    this.#railSubPhase = 0;
    this.#sleeperPhase = 0;
    this.#cabinPhase = 0;
    this.#airLowL = 0;
    this.#airBandL = 0;
    this.#airLowR = 0;
    this.#airBandR = 0;
    this.#airLfoL = 0;
    this.#airLfoR = 0.37;
    this.#reentryLpL1 = 0;
    this.#reentryLpL2 = 0;
    this.#reentryLpR1 = 0;
    this.#reentryLpR2 = 0;
    this.#shockLowL = 0;
    this.#shockBandL = 0;
    this.#shockLowR = 0;
    this.#shockBandR = 0;
    this.#buffetL = 0;
    this.#buffetR = 0.43;
    this.#blocksProcessed = 0;
    this.#lastPeakAbs = 0;
    this.#lastUsedWasm = false;
  }

  #nextNoise(): number {
    let x = this.#rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    if (x === 0) x = 1;
    this.#rngState = x >>> 0;
    return this.#rngState * 4.656612873077393e-10 - 1;
  }

  /**
   * Renders one stereo audio block into `outL` and `outR` with zero heap allocations.
   * Invalid/nullish or empty buffers are ignored cleanly without throwing.
   */
  processBlock(outL: Float32Array, outR: Float32Array): void {
    if (!(outL instanceof Float32Array) || !(outR instanceof Float32Array)) return;
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;

    const t = this.#targets;
    const tRail = t.maglevHum;
    const tAir = t.thinAirWhisper;
    const tReentry = t.reentryRush;
    const tMaster = t.active ? t.masterGain : 0;

    const anyTarget = tRail > 0 || tAir > 0 || tReentry > 0;
    const anyEnvLive =
      this.#railEnv > 1e-6 ||
      this.#airEnv > 1e-6 ||
      this.#reentryEnv > 1e-6 ||
      this.#masterEnv > 1e-6;

    // Exact 0.0000 silent fast-path when idle or fully muted & settled.
    if ((!anyTarget && !anyEnvLive) || (tMaster === 0 && this.#masterEnv <= 1e-6)) {
      if (!anyTarget) {
        this.#railEnv = 0;
        this.#airEnv = 0;
        this.#reentryEnv = 0;
      }
      if (tMaster === 0) {
        this.#masterEnv = 0;
      }
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      this.#lastPeakAbs = 0;
      this.#lastUsedWasm = getRimAscenderWasmKernel() !== null;
      this.#blocksProcessed++;
      return;
    }

    const sr = this.#sampleRate;
    const invSr = this.#invSampleRate;
    const panAngle = (t.trackPan * 0.45 + 0.5) * (Math.PI * 0.5);
    const panL = t.monoAudio ? Math.SQRT1_2 : Math.cos(panAngle);
    const panR = t.monoAudio ? Math.SQRT1_2 : Math.sin(panAngle);

    const railPhaseInc = t.maglevFundamentalHz * invSr;
    const railSubInc = t.maglevFundamentalHz * 0.5 * invSr;
    const sleeperInc = t.sleeperPulseHz * invSr;
    const cabinInc = 112 * invSr;

    const airF = Math.min(
      0.82,
      2 * Math.sin(Math.PI * Math.min(t.thinAirCenterHz, sr * 0.35) * invSr),
    );
    const airLfoIncL = 0.19 * invSr;
    const airLfoIncR = 0.23 * invSr;

    const reentryLpCoeff = 1 - Math.exp(-TWO_PI * Math.min(t.reentryCutoffHz, sr * 0.42) * invSr);
    const shockHz = 1200 + 2200 * t.reentryTurbulence;
    const reentryShockF = Math.min(
      0.82,
      2 * Math.sin(Math.PI * Math.min(shockHz, sr * 0.35) * invSr),
    );
    const buffetIncL = t.reentryBuffetHz * invSr;
    const buffetIncR = t.reentryBuffetHz * 1.17 * invSr;

    const kernel = getRimAscenderWasmKernel();
    if (kernel !== null) {
      this.#processBlockWasm(
        kernel,
        outL,
        outR,
        frames,
        tRail,
        t.maglevHarmonicMix,
        t.sleeperPulseMix,
        t.cabinPressurizeMix,
        tAir,
        tReentry,
        t.reentryTurbulence,
        tMaster,
        panL,
        panR,
        railPhaseInc,
        railSubInc,
        sleeperInc,
        cabinInc,
        airF,
        airLfoIncL,
        airLfoIncR,
        reentryLpCoeff,
        reentryShockF,
        buffetIncL,
        buffetIncR,
        t.monoAudio,
        t.reducedMotion,
      );
      this.#lastUsedWasm = true;
      this.#blocksProcessed++;
      return;
    }

    this.#processBlockTs(
      outL,
      outR,
      frames,
      tRail,
      t.maglevHarmonicMix,
      t.sleeperPulseMix,
      t.cabinPressurizeMix,
      tAir,
      tReentry,
      t.reentryTurbulence,
      tMaster,
      panL,
      panR,
      railPhaseInc,
      railSubInc,
      sleeperInc,
      cabinInc,
      airF,
      airLfoIncL,
      airLfoIncR,
      reentryLpCoeff,
      reentryShockF,
      buffetIncL,
      buffetIncR,
      t.monoAudio,
      t.reducedMotion,
    );
    this.#lastUsedWasm = false;
    this.#blocksProcessed++;
  }

  #processBlockWasm(
    kernel: RimAscenderWasmKernel,
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    tRail: number,
    tHarm: number,
    tSleeper: number,
    tCabin: number,
    tAir: number,
    tReentry: number,
    tTurb: number,
    tMaster: number,
    panL: number,
    panR: number,
    railPhaseInc: number,
    railSubInc: number,
    sleeperInc: number,
    cabinInc: number,
    airF: number,
    airLfoIncL: number,
    airLfoIncR: number,
    reentryLpCoeff: number,
    reentryShockF: number,
    buffetIncL: number,
    buffetIncR: number,
    mono: boolean,
    reducedMotion: boolean,
  ): void {
    const s = kernel.stateF64;
    const si = kernel.stateI32;

    s[0] = tRail;
    s[1] = tHarm;
    s[2] = tSleeper;
    s[3] = tCabin;
    s[4] = tAir;
    s[5] = tReentry;
    s[6] = tTurb;
    s[7] = tMaster;
    s[8] = panL;
    s[9] = panR;
    s[10] = this.#rampAlpha;
    s[11] = railPhaseInc;
    s[12] = railSubInc;
    s[13] = sleeperInc;
    s[14] = cabinInc;
    s[15] = airF;
    s[16] = airLfoIncL;
    s[17] = airLfoIncR;
    s[18] = reentryLpCoeff;
    s[19] = reentryShockF;
    s[20] = buffetIncL;
    s[21] = buffetIncR;

    s[23] = this.#railEnv;
    s[24] = this.#airEnv;
    s[25] = this.#reentryEnv;
    s[26] = this.#masterEnv;
    s[27] = this.#railPhase;
    s[28] = this.#railSubPhase;
    s[29] = this.#sleeperPhase;
    s[30] = this.#cabinPhase;
    s[31] = this.#airLowL;
    s[32] = this.#airBandL;
    s[33] = this.#airLowR;
    s[34] = this.#airBandR;
    s[35] = this.#airLfoL;
    s[36] = this.#airLfoR;
    s[37] = this.#reentryLpL1;
    s[38] = this.#reentryLpL2;
    s[39] = this.#reentryLpR1;
    s[40] = this.#reentryLpR2;
    s[41] = this.#shockLowL;
    s[42] = this.#shockBandL;
    s[43] = this.#shockLowR;
    s[44] = this.#shockBandR;
    s[45] = this.#buffetL;
    s[46] = this.#buffetR;

    si[0] = this.#rngState | 0;
    si[1] = mono ? 1 : 0;
    si[2] = reducedMotion ? 1 : 0;

    let peak = 0;
    let offset = 0;
    while (offset < frames) {
      const chunk = Math.min(RIM_ASCENDER_WASM_MAX_FRAMES, frames - offset);
      const isLast = offset + chunk >= frames ? 1 : 0;
      kernel.renderBlock(chunk, isLast);
      kernel.copyOutputs(outL, outR, offset, chunk);
      const chunkPeak = s[22] ?? 0;
      if (chunkPeak > peak) peak = chunkPeak;
      offset += chunk;
    }

    this.#lastPeakAbs = peak;
    this.#rngState = (si[0] ?? 1) >>> 0 || 1;
    this.#railEnv = s[23] ?? 0;
    this.#airEnv = s[24] ?? 0;
    this.#reentryEnv = s[25] ?? 0;
    this.#masterEnv = s[26] ?? 0;
    this.#railPhase = s[27] ?? 0;
    this.#railSubPhase = s[28] ?? 0;
    this.#sleeperPhase = s[29] ?? 0;
    this.#cabinPhase = s[30] ?? 0;
    this.#airLowL = s[31] ?? 0;
    this.#airBandL = s[32] ?? 0;
    this.#airLowR = s[33] ?? 0;
    this.#airBandR = s[34] ?? 0;
    this.#airLfoL = s[35] ?? 0;
    this.#airLfoR = s[36] ?? 0;
    this.#reentryLpL1 = s[37] ?? 0;
    this.#reentryLpL2 = s[38] ?? 0;
    this.#reentryLpR1 = s[39] ?? 0;
    this.#reentryLpR2 = s[40] ?? 0;
    this.#shockLowL = s[41] ?? 0;
    this.#shockBandL = s[42] ?? 0;
    this.#shockLowR = s[43] ?? 0;
    this.#shockBandR = s[44] ?? 0;
    this.#buffetL = s[45] ?? 0;
    this.#buffetR = s[46] ?? 0;
  }

  #processBlockTs(
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    tRail: number,
    tHarm: number,
    tSleeper: number,
    tCabin: number,
    tAir: number,
    tReentry: number,
    tTurb: number,
    tMaster: number,
    panL: number,
    panR: number,
    railPhaseInc: number,
    railSubInc: number,
    sleeperInc: number,
    cabinInc: number,
    airF: number,
    airLfoIncL: number,
    airLfoIncR: number,
    reentryLpCoeff: number,
    reentryShockF: number,
    buffetIncL: number,
    buffetIncR: number,
    mono: boolean,
    reducedMotion: boolean,
  ): void {
    const rampAlpha = this.#rampAlpha;
    let railEnv = this.#railEnv;
    let airEnv = this.#airEnv;
    let reentryEnv = this.#reentryEnv;
    let masterEnv = this.#masterEnv;

    let railPhase = this.#railPhase;
    let railSubPhase = this.#railSubPhase;
    let sleeperPhase = this.#sleeperPhase;
    let cabinPhase = this.#cabinPhase;

    let airLowL = this.#airLowL;
    let airBandL = this.#airBandL;
    let airLowR = this.#airLowR;
    let airBandR = this.#airBandR;
    let airLfoL = this.#airLfoL;
    let airLfoR = this.#airLfoR;

    let reentryLpL1 = this.#reentryLpL1;
    let reentryLpL2 = this.#reentryLpL2;
    let reentryLpR1 = this.#reentryLpR1;
    let reentryLpR2 = this.#reentryLpR2;
    let shockLowL = this.#shockLowL;
    let shockBandL = this.#shockBandL;
    let shockLowR = this.#shockLowR;
    let shockBandR = this.#shockBandR;
    let buffetL = this.#buffetL;
    let buffetR = this.#buffetR;

    let peak = 0;

    for (let i = 0; i < frames; i++) {
      railEnv += (tRail - railEnv) * rampAlpha;
      airEnv += (tAir - airEnv) * rampAlpha;
      reentryEnv += (tReentry - reentryEnv) * rampAlpha;
      masterEnv += (tMaster - masterEnv) * rampAlpha;

      const nL = this.#nextNoise();
      const nR = this.#nextNoise();
      let sigL = 0;
      let sigR = 0;

      // Layer 1: Maglev rail harmonic hum + stator sleeper pulse cadence + pressurized cabin bed.
      if (railEnv > 1e-6) {
        railPhase += railPhaseInc;
        if (railPhase >= 1) railPhase -= 1;
        railSubPhase += railSubInc;
        if (railSubPhase >= 1) railSubPhase -= 1;
        sleeperPhase += sleeperInc;
        if (sleeperPhase >= 1) sleeperPhase -= 1;
        cabinPhase += cabinInc;
        if (cabinPhase >= 1) cabinPhase -= 1;

        let railTone =
          Math.sin(railPhase * TWO_PI) +
          tHarm *
            (0.38 * Math.sin(railPhase * 2 * TWO_PI) + 0.16 * Math.sin(railPhase * 3 * TWO_PI)) +
          0.24 * Math.sin(railSubPhase * TWO_PI);

        const sleeperMod = 1 + tSleeper * 0.32 * (0.5 + 0.5 * Math.sin(sleeperPhase * TWO_PI));

        const cabinTone =
          tCabin *
          0.22 *
          (Math.sin(cabinPhase * TWO_PI) + 0.35 * Math.sin(cabinPhase * 1.5 * TWO_PI));

        railTone = (railTone * sleeperMod * 0.34 + cabinTone) * railEnv;
        sigL += railTone * panL;
        sigR += railTone * panR;
      }

      // Layer 2: Barometric thinning-air & vacuum transition SVF bandpass whisper.
      if (airEnv > 1e-6) {
        const hpL = nL - airLowL - 0.68 * airBandL;
        airBandL += airF * hpL;
        airLowL += airF * airBandL;

        const hpR = nR - airLowR - 0.68 * airBandR;
        airBandR += airF * hpR;
        airLowR += airF * airBandR;

        airLfoL += airLfoIncL;
        if (airLfoL >= 1) airLfoL -= 1;
        airLfoR += airLfoIncR;
        if (airLfoR >= 1) airLfoR -= 1;

        const modL = reducedMotion ? 0.65 : 0.56 + 0.24 * Math.sin(airLfoL * TWO_PI);
        const modR = reducedMotion ? 0.65 : 0.56 + 0.24 * Math.sin(airLfoR * TWO_PI);

        sigL += airBandL * 0.52 * (modL * airEnv);
        sigR += airBandR * 0.52 * (modR * airEnv);
      }

      // Layer 3: Spill-mountain reentry aero-brake rush & high-Mach thermal turbulence.
      if (reentryEnv > 1e-6) {
        reentryLpL1 += (nL - reentryLpL1) * reentryLpCoeff;
        reentryLpL2 += (reentryLpL1 - reentryLpL2) * reentryLpCoeff;
        reentryLpR1 += (nR - reentryLpR1) * reentryLpCoeff;
        reentryLpR2 += (reentryLpR1 - reentryLpR2) * reentryLpCoeff;

        const hpL = nL - shockLowL - 0.55 * shockBandL;
        shockBandL += reentryShockF * hpL;
        shockLowL += reentryShockF * shockBandL;

        const hpR = nR - shockLowR - 0.55 * shockBandR;
        shockBandR += reentryShockF * hpR;
        shockLowR += reentryShockF * shockBandR;

        buffetL += buffetIncL;
        if (buffetL >= 1) buffetL -= 1;
        buffetR += buffetIncR;
        if (buffetR >= 1) buffetR -= 1;

        const modL = reducedMotion ? 0.72 : 0.62 + 0.34 * tTurb * Math.sin(buffetL * TWO_PI);
        const modR = reducedMotion ? 0.72 : 0.62 + 0.34 * tTurb * Math.sin(buffetR * TWO_PI);

        sigL += (reentryLpL2 * 0.78 + shockBandL * 0.42 * tTurb) * (modL * reentryEnv);
        sigR += (reentryLpR2 * 0.78 + shockBandR * 0.42 * tTurb) * (modR * reentryEnv);
      }

      let outValL = sigL * masterEnv;
      let outValR = sigR * masterEnv;
      if (mono) {
        const mid = 0.5 * (outValL + outValR);
        outValL = mid;
        outValR = mid;
      }
      outValL = softLimit(outValL);
      outValR = softLimit(outValR);

      outL[i] = outValL;
      outR[i] = outValR;

      const absMax = Math.max(Math.abs(outValL), Math.abs(outValR));
      if (absMax > peak) peak = absMax;
    }

    if (railEnv < 1e-6 && tRail === 0) railEnv = 0;
    if (airEnv < 1e-6 && tAir === 0) airEnv = 0;
    if (reentryEnv < 1e-6 && tReentry === 0) reentryEnv = 0;
    if (masterEnv < 1e-6 && tMaster === 0) masterEnv = 0;

    this.#lastPeakAbs = peak;
    this.#railEnv = flushDenormal(railEnv);
    this.#airEnv = flushDenormal(airEnv);
    this.#reentryEnv = flushDenormal(reentryEnv);
    this.#masterEnv = flushDenormal(masterEnv);
    this.#railPhase = railPhase;
    this.#railSubPhase = railSubPhase;
    this.#sleeperPhase = sleeperPhase;
    this.#cabinPhase = cabinPhase;
    this.#airLowL = flushDenormal(airLowL);
    this.#airBandL = flushDenormal(airBandL);
    this.#airLowR = flushDenormal(airLowR);
    this.#airBandR = flushDenormal(airBandR);
    this.#airLfoL = airLfoL;
    this.#airLfoR = airLfoR;
    this.#reentryLpL1 = flushDenormal(reentryLpL1);
    this.#reentryLpL2 = flushDenormal(reentryLpL2);
    this.#reentryLpR1 = flushDenormal(reentryLpR1);
    this.#reentryLpR2 = flushDenormal(reentryLpR2);
    this.#shockLowL = flushDenormal(shockLowL);
    this.#shockBandL = flushDenormal(shockBandL);
    this.#shockLowR = flushDenormal(shockLowR);
    this.#shockBandR = flushDenormal(shockBandR);
    this.#buffetL = buffetL;
    this.#buffetR = buffetR;
  }
}
