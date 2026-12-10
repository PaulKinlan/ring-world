// Zero-asset, zero-allocation stereo procedural Hydrofoil Water-Skim, Foil Hum &
// Rim-Cascade Spray Synthesizer (`packages/audio/src/hydro-skimmer/`, Refs #173 Mechanic #5).
// Uses the zero-import static-memory WAT/WASM DSP kernel when available with an exact
// TypeScript reference implementation fallback (`< 1e-6` parity across all regimes).
import {
  computeHydroSkimmerTargets,
  describeHydroSkimmerCue,
  emptyHydroSkimmerSample,
  type HydroSkimmerCaptionCue,
  type HydroSkimmerSample,
  type HydroSkimmerStats,
  type HydroSkimmerTargets,
  mergeHydroSkimmerSample,
  sanitizeHydroSkimmerSample,
} from './types.ts';
import {
  getHydroSkimmerWasmKernel,
  HYDRO_SKIMMER_WASM_MAX_FRAMES,
  type HydroSkimmerWasmKernel,
} from './wasm/index.ts';

const TWO_PI = Math.PI * 2;
const LIMITER_KNEE = 0.68;
const LIMITER_CEIL = 0.92;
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
  return Number.isFinite(x) && (x > 1e-24 || x < -1e-24) ? x : 0;
}

/**
 * Deterministic, zero-allocation stereo procedural hydrofoil skimmer DSP synthesizer.
 * Synthesizes 3 speed/regime-modulated layers:
 *  1. Low-speed hull displacement wash (dual-pole stereo LP + slow bow-wave surge LFO)
 *  2. Clean laminar hydrofoil singing hum (fundamental + 2nd/3rd harmonics + sub-body + cavitation flutter)
 *  3. Rim-cascade mist spray (Chamberlin SVF bandpass + low-mid body) & slipstream wind rush
 *
 * Guarantees exact `0.0000` silent fast-path in vacuum/idle, exact `monoAudio` fold-down,
 * WCAG `reducedMotion` calm modulation, finite `[-1, 1]` C1 soft-knee limiting, and
 * `< 1e-6` parity between the hand-written WAT/WASM kernel and pure-TS reference path.
 */
export class HydroSkimmerSynth {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #sample: HydroSkimmerSample;
  #targets: HydroSkimmerTargets;

  #rngState: number;
  #blocks = 0;
  #peakAbs = 0;
  #lastUsedWasm = false;

  // Smooth 45 ms per-sample exponential envelopes
  #hullEnv = 0;
  #foilEnv = 0;
  #sprayEnv = 0;
  #windEnv = 0;
  #masterEnv = 0;

  // Layer 1: Hull displacement dual-pole lowpass + slow stereo bow-wave LFOs (phase in turns)
  #hullLpL1 = 0;
  #hullLpL2 = 0;
  #hullLpR1 = 0;
  #hullLpR2 = 0;
  #hullLfoL = 0;
  #hullLfoR = 0.37;

  // Layer 2: Hydrofoil singing harmonic oscillators + cavitation flutter LFO (phase in turns)
  #foilPhase = 0;
  #foilSubPhase = 0;
  #cavPhase = 0;

  // Layer 3: Rim-cascade mist spray SVF bandpass + body + slipstream wind rush LP
  #sprayLowL = 0;
  #sprayBandL = 0;
  #sprayLowR = 0;
  #sprayBandR = 0;
  #sprayBodyL = 0;
  #sprayBodyR = 0;
  #windLpL = 0;
  #windLpR = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<Partial<HydroSkimmerSample>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' &&
      Number.isFinite(sampleRate) &&
      sampleRate >= 8_000 &&
      sampleRate <= 384_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#sample = sanitizeHydroSkimmerSample(initialSample, emptyHydroSkimmerSample());
    this.#targets = computeHydroSkimmerTargets(this.#sample);
    this.#rngState = this.#sample.seed;
  }

  get sample(): Readonly<HydroSkimmerSample> {
    return this.#sample;
  }

  get targets(): Readonly<HydroSkimmerTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<Partial<HydroSkimmerSample>> | null | undefined): HydroSkimmerTargets {
    const prevSeed = this.#sample.seed;
    mergeHydroSkimmerSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rngState = this.#sample.seed;
    }
    this.#targets = computeHydroSkimmerTargets(this.#sample);
    return this.#targets;
  }

  getCaptionCue(): HydroSkimmerCaptionCue | null {
    return describeHydroSkimmerCue(this.#sample);
  }

  reset(): void {
    this.#rngState = this.#sample.seed;
    this.#peakAbs = 0;
    this.#hullEnv = 0;
    this.#foilEnv = 0;
    this.#sprayEnv = 0;
    this.#windEnv = 0;
    this.#masterEnv = 0;
    this.#hullLpL1 = 0;
    this.#hullLpL2 = 0;
    this.#hullLpR1 = 0;
    this.#hullLpR2 = 0;
    this.#hullLfoL = 0;
    this.#hullLfoR = 0.37;
    this.#foilPhase = 0;
    this.#foilSubPhase = 0;
    this.#cavPhase = 0;
    this.#sprayLowL = 0;
    this.#sprayBandL = 0;
    this.#sprayLowR = 0;
    this.#sprayBandR = 0;
    this.#sprayBodyL = 0;
    this.#sprayBodyR = 0;
    this.#windLpL = 0;
    this.#windLpR = 0;
  }

  #nextNoise(): number {
    let x = this.#rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#rngState = x >>> 0 || 1;
    return this.#rngState / 2_147_483_648 - 1;
  }

  /** Renders one stereo audio quantum (typically 128 frames) into `outL`/`outR` with zero allocations. */
  processBlock(outL: Float32Array, outR: Float32Array): void {
    if (!(outL instanceof Float32Array) || !(outR instanceof Float32Array)) return;
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const t = this.#targets;
    const anyTarget =
      t.active &&
      t.masterGain > 1e-4 &&
      (t.hullWash > 0 || t.foilHum > 0 || t.cascadeSpray > 0 || t.windRush > 0);

    const anyEnvLive =
      this.#hullEnv > 1e-6 ||
      this.#foilEnv > 1e-6 ||
      this.#sprayEnv > 1e-6 ||
      this.#windEnv > 1e-6 ||
      this.#masterEnv > 1e-6;

    // Exact 0.0000 fast-path silence when airless, dry/idle, or muted and settled.
    if (!anyTarget && !anyEnvLive) {
      this.#hullEnv = 0;
      this.#foilEnv = 0;
      this.#sprayEnv = 0;
      this.#windEnv = 0;
      this.#masterEnv = 0;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    const rampAlpha = 1 - Math.exp(-this.#invSampleRate / 0.045);
    const targetMaster = anyTarget ? t.masterGain * 0.62 : 0;

    // Constant-power pan gains for banking hydrofoil singing hum.
    const panAngle = (t.monoAudio ? 0 : t.bankPan + 1) * (Math.PI * 0.25);
    const panL = t.monoAudio ? Math.SQRT1_2 : Math.cos(panAngle);
    const panR = t.monoAudio ? Math.SQRT1_2 : Math.sin(panAngle);

    // Block-rate filter & oscillator coefficients.
    const hullLpCoeff = 1 - Math.exp(-TWO_PI * t.hullCutoffHz * this.#invSampleRate);
    const hullLfoIncL = t.reducedMotion ? 0 : 0.31 * this.#invSampleRate;
    const hullLfoIncR = t.reducedMotion ? 0 : 0.43 * this.#invSampleRate;
    const foilPhaseInc = t.foilFundamentalHz * this.#invSampleRate;
    const foilSubInc = t.foilFundamentalHz * 0.503 * this.#invSampleRate;
    const cavLfoInc = (t.reducedMotion ? 5.5 : 13.5) * this.#invSampleRate;
    const sprayF = Math.min(0.85, 2 * Math.sin(Math.PI * t.sprayCenterHz * this.#invSampleRate));
    const sprayBodyCoeff = 1 - Math.exp(-TWO_PI * 310 * this.#invSampleRate);
    const windHz = 520 + t.windRush * 1_180;
    const windLpCoeff = 1 - Math.exp(-TWO_PI * windHz * this.#invSampleRate);
    const mono = t.monoAudio;

    const kernel = getHydroSkimmerWasmKernel();
    if (kernel !== null) {
      this.#lastUsedWasm = true;
      this.#processBlockWasm(
        kernel,
        outL,
        outR,
        frames,
        t,
        targetMaster,
        panL,
        panR,
        rampAlpha,
        hullLpCoeff,
        hullLfoIncL,
        hullLfoIncR,
        foilPhaseInc,
        foilSubInc,
        cavLfoInc,
        sprayF,
        sprayBodyCoeff,
        windLpCoeff,
        mono,
      );
      return;
    }

    this.#lastUsedWasm = false;
    this.#processBlockTs(
      outL,
      outR,
      frames,
      t,
      targetMaster,
      panL,
      panR,
      rampAlpha,
      hullLpCoeff,
      hullLfoIncL,
      hullLfoIncR,
      foilPhaseInc,
      foilSubInc,
      cavLfoInc,
      sprayF,
      sprayBodyCoeff,
      windLpCoeff,
      mono,
    );
  }

  #processBlockTs(
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    t: HydroSkimmerTargets,
    targetMaster: number,
    panL: number,
    panR: number,
    rampAlpha: number,
    hullLpCoeff: number,
    hullLfoIncL: number,
    hullLfoIncR: number,
    foilPhaseInc: number,
    foilSubInc: number,
    cavLfoInc: number,
    sprayF: number,
    sprayBodyCoeff: number,
    windLpCoeff: number,
    mono: boolean,
  ): void {
    let blockPeak = 0;

    for (let i = 0; i < frames; i++) {
      this.#hullEnv += (t.hullWash - this.#hullEnv) * rampAlpha;
      this.#foilEnv += (t.foilHum - this.#foilEnv) * rampAlpha;
      this.#sprayEnv += (t.cascadeSpray - this.#sprayEnv) * rampAlpha;
      this.#windEnv += (t.windRush - this.#windEnv) * rampAlpha;
      this.#masterEnv += (targetMaster - this.#masterEnv) * rampAlpha;

      const nL = this.#nextNoise();
      const nR = this.#nextNoise();
      let sigL = 0;
      let sigR = 0;

      // Layer 1: Low-speed hull displacement wash.
      if (this.#hullEnv > 1e-6) {
        this.#hullLpL1 += (nL - this.#hullLpL1) * hullLpCoeff;
        this.#hullLpL2 += (this.#hullLpL1 - this.#hullLpL2) * hullLpCoeff;
        this.#hullLpR1 += (nR - this.#hullLpR1) * hullLpCoeff;
        this.#hullLpR2 += (this.#hullLpR1 - this.#hullLpR2) * hullLpCoeff;

        this.#hullLfoL += hullLfoIncL;
        if (this.#hullLfoL >= 1) this.#hullLfoL -= 1;
        this.#hullLfoR += hullLfoIncR;
        if (this.#hullLfoR >= 1) this.#hullLfoR -= 1;

        const surgeL = t.reducedMotion
          ? 0.62
          : 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(TWO_PI * this.#hullLfoL));
        const surgeR = t.reducedMotion
          ? 0.62
          : 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(TWO_PI * this.#hullLfoR));

        sigL += (this.#hullLpL2 * 0.88 + (nL - this.#hullLpL1) * 0.14) * (surgeL * this.#hullEnv);
        sigR += (this.#hullLpR2 * 0.88 + (nR - this.#hullLpR1) * 0.14) * (surgeR * this.#hullEnv);
      }

      // Layer 2: Clean laminar hydrofoil singing hum + cavitation flutter.
      if (this.#foilEnv > 1e-6) {
        this.#foilPhase += foilPhaseInc;
        if (this.#foilPhase >= 1) this.#foilPhase -= 1;
        this.#foilSubPhase += foilSubInc;
        if (this.#foilSubPhase >= 1) this.#foilSubPhase -= 1;

        let foilTone =
          Math.sin(TWO_PI * this.#foilPhase) +
          t.foilHarmonicMix *
            (0.42 * Math.sin(TWO_PI * (this.#foilPhase * 2)) +
              0.18 * Math.sin(TWO_PI * (this.#foilPhase * 3))) +
          0.22 * Math.sin(TWO_PI * this.#foilSubPhase);

        if (t.cavitationFlutter > 1e-4) {
          this.#cavPhase += cavLfoInc;
          if (this.#cavPhase >= 1) this.#cavPhase -= 1;
          const cavMod =
            1 - t.cavitationFlutter * (0.28 + 0.26 * Math.sin(TWO_PI * this.#cavPhase));
          foilTone = foilTone * cavMod + 0.24 * t.cavitationFlutter * ((nL + nR) * 0.5);
        }

        foilTone = foilTone * 0.36 * this.#foilEnv;
        sigL += foilTone * panL;
        sigR += foilTone * panR;
      }

      // Layer 3a: Rim-cascade mist spray & skim rooster-tail SVF bandpass + low-mid body.
      if (this.#sprayEnv > 1e-6) {
        const hpL = nL - this.#sprayLowL - 0.58 * this.#sprayBandL;
        this.#sprayBandL += sprayF * hpL;
        this.#sprayLowL += sprayF * this.#sprayBandL;

        const hpR = nR - this.#sprayLowR - 0.58 * this.#sprayBandR;
        this.#sprayBandR += sprayF * hpR;
        this.#sprayLowR += sprayF * this.#sprayBandR;

        this.#sprayBodyL += (nL - this.#sprayBodyL) * sprayBodyCoeff;
        this.#sprayBodyR += (nR - this.#sprayBodyR) * sprayBodyCoeff;

        sigL += (this.#sprayBandL * 0.44 + this.#sprayBodyL * 0.52) * this.#sprayEnv;
        sigR += (this.#sprayBandR * 0.44 + this.#sprayBodyR * 0.52) * this.#sprayEnv;
      }

      // Layer 3b: Slipstream air wind rush.
      if (this.#windEnv > 1e-6) {
        this.#windLpL += (nL - this.#windLpL) * windLpCoeff;
        this.#windLpR += (nR - this.#windLpR) * windLpCoeff;
        sigL += this.#windLpL * 0.34 * this.#windEnv;
        sigR += this.#windLpR * 0.34 * this.#windEnv;
      }

      let l = sigL * this.#masterEnv;
      let r = sigR * this.#masterEnv;
      if (mono) {
        const m = 0.5 * (l + r);
        l = m;
        r = m;
      }
      l = softLimit(l);
      r = softLimit(r);
      outL[i] = l;
      outR[i] = r;

      const absMax = Math.max(Math.abs(l), Math.abs(r));
      if (absMax > blockPeak) blockPeak = absMax;
    }

    this.#hullEnv = flushDenormal(this.#hullEnv < 1e-6 && t.hullWash === 0 ? 0 : this.#hullEnv);
    this.#foilEnv = flushDenormal(this.#foilEnv < 1e-6 && t.foilHum === 0 ? 0 : this.#foilEnv);
    this.#sprayEnv = flushDenormal(
      this.#sprayEnv < 1e-6 && t.cascadeSpray === 0 ? 0 : this.#sprayEnv,
    );
    this.#windEnv = flushDenormal(this.#windEnv < 1e-6 && t.windRush === 0 ? 0 : this.#windEnv);
    this.#masterEnv = flushDenormal(
      this.#masterEnv < 1e-6 && targetMaster === 0 ? 0 : this.#masterEnv,
    );
    this.#hullLpL1 = flushDenormal(this.#hullLpL1);
    this.#hullLpL2 = flushDenormal(this.#hullLpL2);
    this.#hullLpR1 = flushDenormal(this.#hullLpR1);
    this.#hullLpR2 = flushDenormal(this.#hullLpR2);
    this.#sprayLowL = flushDenormal(this.#sprayLowL);
    this.#sprayBandL = flushDenormal(this.#sprayBandL);
    this.#sprayLowR = flushDenormal(this.#sprayLowR);
    this.#sprayBandR = flushDenormal(this.#sprayBandR);
    this.#sprayBodyL = flushDenormal(this.#sprayBodyL);
    this.#sprayBodyR = flushDenormal(this.#sprayBodyR);
    this.#windLpL = flushDenormal(this.#windLpL);
    this.#windLpR = flushDenormal(this.#windLpR);
    if (blockPeak > this.#peakAbs) this.#peakAbs = blockPeak;
  }

  #processBlockWasm(
    kernel: HydroSkimmerWasmKernel,
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    t: HydroSkimmerTargets,
    targetMaster: number,
    panL: number,
    panR: number,
    rampAlpha: number,
    hullLpCoeff: number,
    hullLfoIncL: number,
    hullLfoIncR: number,
    foilPhaseInc: number,
    foilSubInc: number,
    cavLfoInc: number,
    sprayF: number,
    sprayBodyCoeff: number,
    windLpCoeff: number,
    mono: boolean,
  ): void {
    const s = kernel.stateF64;
    const iv = kernel.stateI32;

    // Upload targets & block coefficients.
    s[0] = t.hullWash;
    s[1] = t.foilHum;
    s[2] = t.foilHarmonicMix;
    s[3] = t.cavitationFlutter;
    s[4] = t.cascadeSpray;
    s[5] = t.windRush;
    s[6] = targetMaster;
    s[7] = panL;
    s[8] = panR;
    s[9] = rampAlpha;
    s[10] = hullLpCoeff;
    s[11] = hullLfoIncL;
    s[12] = hullLfoIncR;
    s[13] = foilPhaseInc;
    s[14] = foilSubInc;
    s[15] = cavLfoInc;
    s[16] = sprayF;
    s[17] = sprayBodyCoeff;
    s[18] = windLpCoeff;
    s[19] = this.#invSampleRate;
    s[20] = 0;

    // Upload persistent envelopes & DSP states.
    s[21] = this.#hullEnv;
    s[22] = this.#foilEnv;
    s[23] = this.#sprayEnv;
    s[24] = this.#windEnv;
    s[25] = this.#masterEnv;
    s[26] = this.#hullLpL1;
    s[27] = this.#hullLpL2;
    s[28] = this.#hullLpR1;
    s[29] = this.#hullLpR2;
    s[30] = this.#hullLfoL;
    s[31] = this.#hullLfoR;
    s[32] = this.#foilPhase;
    s[33] = this.#foilSubPhase;
    s[34] = this.#cavPhase;
    s[35] = this.#sprayLowL;
    s[36] = this.#sprayBandL;
    s[37] = this.#sprayLowR;
    s[38] = this.#sprayBandR;
    s[39] = this.#sprayBodyL;
    s[40] = this.#sprayBodyR;
    s[41] = this.#windLpL;
    s[42] = this.#windLpR;

    iv[0] = this.#rngState | 0;
    iv[1] = mono ? 1 : 0;
    iv[2] = t.reducedMotion ? 1 : 0;
    iv[3] = 0;

    let offset = 0;
    let blockPeak = 0;
    while (offset < frames) {
      const remaining = frames - offset;
      const chunk = Math.min(remaining, HYDRO_SKIMMER_WASM_MAX_FRAMES);
      const flushEnd = offset + chunk >= frames ? 1 : 0;
      kernel.renderBlock(chunk, flushEnd);
      kernel.copyOutputs(outL, outR, offset, chunk);
      const chunkPeak = s[20] ?? 0;
      if (chunkPeak > blockPeak) blockPeak = chunkPeak;
      offset += chunk;
    }

    // Download persistent envelopes & DSP states back to this instance.
    this.#hullEnv = s[21] ?? 0;
    this.#foilEnv = s[22] ?? 0;
    this.#sprayEnv = s[23] ?? 0;
    this.#windEnv = s[24] ?? 0;
    this.#masterEnv = s[25] ?? 0;
    this.#hullLpL1 = s[26] ?? 0;
    this.#hullLpL2 = s[27] ?? 0;
    this.#hullLpR1 = s[28] ?? 0;
    this.#hullLpR2 = s[29] ?? 0;
    this.#hullLfoL = s[30] ?? 0;
    this.#hullLfoR = s[31] ?? 0;
    this.#foilPhase = s[32] ?? 0;
    this.#foilSubPhase = s[33] ?? 0;
    this.#cavPhase = s[34] ?? 0;
    this.#sprayLowL = s[35] ?? 0;
    this.#sprayBandL = s[36] ?? 0;
    this.#sprayLowR = s[37] ?? 0;
    this.#sprayBandR = s[38] ?? 0;
    this.#sprayBodyL = s[39] ?? 0;
    this.#sprayBodyR = s[40] ?? 0;
    this.#windLpL = s[41] ?? 0;
    this.#windLpR = s[42] ?? 0;
    this.#rngState = (iv[0] ?? 1) >>> 0 || 1;
    if (blockPeak > this.#peakAbs) this.#peakAbs = blockPeak;
  }

  getStats(): HydroSkimmerStats {
    return {
      blocks: this.#blocks,
      regime: this.#targets.regime,
      hullEnv: this.#hullEnv,
      foilEnv: this.#foilEnv,
      sprayEnv: this.#sprayEnv,
      windEnv: this.#windEnv,
      peakAbs: this.#peakAbs,
      usingWasm: this.#lastUsedWasm,
    };
  }
}
