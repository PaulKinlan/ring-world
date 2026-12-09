// Zero-asset, zero-allocation deterministic stereo DSP engine for O'Neill Cylinder & Megastructure
// Spatial Acoustics (`packages/audio/src/cylinder-resonance/engine.ts`).
import {
  type CylinderResonanceSample,
  type CylinderResonanceStats,
  type CylinderResonanceTargets,
  computeCylinderResonanceTargets,
  emptyCylinderResonanceSample,
  mergeCylinderResonanceSample,
  sanitizeCylinderResonanceSample,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const SILENT_EPS = 1e-6;
const DENORMAL_EPS = 1e-24;
const SOFT_KNEE_START = 0.68;
const SOFT_KNEE_CEIL = 0.9;

function flushDenormal(v: number): number {
  return Math.abs(v) < DENORMAL_EPS ? 0 : v;
}

function softLimit(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const ax = Math.abs(x);
  if (ax <= SOFT_KNEE_START) return x;
  const excess = ax - SOFT_KNEE_START;
  const span = SOFT_KNEE_CEIL - SOFT_KNEE_START;
  const shaped = SOFT_KNEE_START + (span * excess) / (span + excess);
  return x < 0 ? -shaped : shaped;
}

/**
 * Deterministic procedural stereo DSP synthesizing:
 * 1. Habitat Coriolis Air-Circulation & Structural Sub-Bed (scaled by `radiusM` & `gravityG`)
 * 2. Option B Glass Window-Strip crystalline shimmer vs earth-damped Land-Strip warmth
 * 3. Zero-G Axial-Hub Cavern Air swelling across `altitudeM / radiusM ∈ [0.35, 0.95]`
 */
export class CylinderResonanceEngine {
  readonly #sampleRate: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #sample: CylinderResonanceSample;
  #targets: CylinderResonanceTargets;

  #rngState: number;
  #blocks = 0;
  #peakAbs = 0;

  // Smoothed parameters (45 ms de-zippering).
  #coriolisEnv = 0;
  #coriolisHz = 54;
  #landEnv = 0;
  #windowEnv = 0;
  #axialEnv = 0;
  #masterGain = 0;

  // Oscillator & LFO phases.
  #hullPhaseL = 0;
  #hullPhaseR = 0.17;
  #hullFifthPhase = 0;
  #coriolisLfoPhase = 0;
  #glassPhase1 = 0;
  #glassPhase2 = 0.31;
  #glassPhase3 = 0.63;
  #glassShimmerLfo = 0;
  #axialPhaseL = 0;
  #axialPhaseR = 0.25;
  #axialLfoPhase = 0;

  // 2-pole lowpass for Coriolis air circulation flow.
  #corLp1L = 0;
  #corLp2L = 0;
  #corLp1R = 0;
  #corLp2R = 0;

  // State-variable bandpass filters for Land-Strip warmth, Glass Window air, and Axial Cavern air.
  #landLowL = 0;
  #landBandL = 0;
  #landLowR = 0;
  #landBandR = 0;

  #glassLowL = 0;
  #glassBandL = 0;
  #glassLowR = 0;
  #glassBandR = 0;

  #axialLowL = 0;
  #axialBandL = 0;
  #axialLowR = 0;
  #axialBandR = 0;

  // Precomputed filter coefficients.
  readonly #corLpCoeff: number;
  readonly #landF: number;
  readonly #glassF: number;
  readonly #axialF: number;

  constructor(sampleRate = 48_000, initialSample?: Readonly<Partial<CylinderResonanceSample>>) {
    const sr = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? sampleRate : 48_000;
    this.#sampleRate = sr;
    this.#invSr = 1 / sr;
    this.#smoothAlpha = 1 - Math.exp(-1 / (sr * 0.045));
    this.#sample = sanitizeCylinderResonanceSample(initialSample, emptyCylinderResonanceSample());
    this.#targets = computeCylinderResonanceTargets(this.#sample);
    this.#coriolisHz = this.#targets.coriolisBaseHz;
    this.#rngState = this.#sample.seed || 0x3c6e_f372;

    this.#corLpCoeff = Math.min(0.6, 1 - Math.exp((-TWO_PI * 115) / sr));
    this.#landF = Math.min(0.45, 2 * Math.sin((Math.PI * 290) / sr));
    this.#glassF = Math.min(0.65, 2 * Math.sin((Math.PI * 1_650) / sr));
    this.#axialF = Math.min(0.55, 2 * Math.sin((Math.PI * 760) / sr));
  }

  get sampleRate(): number {
    return this.#sampleRate;
  }

  get sample(): Readonly<CylinderResonanceSample> {
    return this.#sample;
  }

  get targets(): Readonly<CylinderResonanceTargets> {
    return this.#targets;
  }

  setSample(
    patch: Readonly<Partial<CylinderResonanceSample>> | null | undefined,
  ): CylinderResonanceTargets {
    const prevSeed = this.#sample.seed;
    mergeCylinderResonanceSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rngState = this.#sample.seed || 0x3c6e_f372;
    }
    this.#targets = computeCylinderResonanceTargets(this.#sample);
    return this.#targets;
  }

  reset(): void {
    this.#rngState = this.#sample.seed || 0x3c6e_f372;
    this.#blocks = 0;
    this.#peakAbs = 0;
    this.#coriolisEnv = 0;
    this.#coriolisHz = this.#targets.coriolisBaseHz;
    this.#landEnv = 0;
    this.#windowEnv = 0;
    this.#axialEnv = 0;
    this.#masterGain = 0;
    this.#hullPhaseL = 0;
    this.#hullPhaseR = 0.17;
    this.#hullFifthPhase = 0;
    this.#coriolisLfoPhase = 0;
    this.#glassPhase1 = 0;
    this.#glassPhase2 = 0.31;
    this.#glassPhase3 = 0.63;
    this.#glassShimmerLfo = 0;
    this.#axialPhaseL = 0;
    this.#axialPhaseR = 0.25;
    this.#axialLfoPhase = 0;
    this.#corLp1L = 0;
    this.#corLp2L = 0;
    this.#corLp1R = 0;
    this.#corLp2R = 0;
    this.#landLowL = 0;
    this.#landBandL = 0;
    this.#landLowR = 0;
    this.#landBandR = 0;
    this.#glassLowL = 0;
    this.#glassBandL = 0;
    this.#glassLowR = 0;
    this.#glassBandR = 0;
    this.#axialLowL = 0;
    this.#axialBandL = 0;
    this.#axialLowR = 0;
    this.#axialBandR = 0;
  }

  getStats(): CylinderResonanceStats {
    return {
      blocks: this.#blocks,
      coriolisEnv: this.#coriolisEnv,
      windowEnv: this.#windowEnv,
      axialEnv: this.#axialEnv,
      peakAbs: this.#peakAbs,
    };
  }

  #nextWhite(): number {
    let x = this.#rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#rngState = x >>> 0 || 1;
    return this.#rngState / 0x8000_0000 - 1;
  }

  processBlock(outL: Float32Array, outR: Float32Array): void {
    const n = Math.min(outL.length, outR.length);
    this.#blocks++;
    if (n === 0) return;

    const t = this.#targets;
    const silentTargets = !t.active || t.masterGain <= 0;
    if (
      silentTargets &&
      this.#coriolisEnv < SILENT_EPS &&
      this.#landEnv < SILENT_EPS &&
      this.#windowEnv < SILENT_EPS &&
      this.#axialEnv < SILENT_EPS &&
      this.#masterGain < SILENT_EPS
    ) {
      this.#coriolisEnv = 0;
      this.#landEnv = 0;
      this.#windowEnv = 0;
      this.#axialEnv = 0;
      this.#masterGain = 0;
      outL.fill(0, 0, n);
      outR.fill(0, 0, n);
      return;
    }

    const a = this.#smoothAlpha;
    const invSr = this.#invSr;
    const mono = this.#sample.monoAudio;
    const calm = this.#sample.reducedMotion;
    const corLpC = this.#corLpCoeff;
    const landF = this.#landF;
    const glassF = this.#glassF;
    const axialF = this.#axialF;

    const tCor = t.coriolisBed;
    const tCorHz = t.coriolisBaseHz;
    const tLand = t.landDampTone;
    const tWin = t.windowShimmer;
    const tAx = t.axialCavernAir;
    const tGain = t.masterGain;

    let corEnv = this.#coriolisEnv;
    let corHz = this.#coriolisHz;
    let landEnv = this.#landEnv;
    let winEnv = this.#windowEnv;
    let axEnv = this.#axialEnv;
    let gain = this.#masterGain;

    let hullPhL = this.#hullPhaseL;
    let hullPhR = this.#hullPhaseR;
    let hullFifthPh = this.#hullFifthPhase;
    let corLfoPh = this.#coriolisLfoPhase;
    let glPh1 = this.#glassPhase1;
    let glPh2 = this.#glassPhase2;
    let glPh3 = this.#glassPhase3;
    let glLfoPh = this.#glassShimmerLfo;
    let axPhL = this.#axialPhaseL;
    let axPhR = this.#axialPhaseR;
    let axLfoPh = this.#axialLfoPhase;

    let corLp1L = this.#corLp1L;
    let corLp2L = this.#corLp2L;
    let corLp1R = this.#corLp1R;
    let corLp2R = this.#corLp2R;

    let landLowL = this.#landLowL;
    let landBandL = this.#landBandL;
    let landLowR = this.#landLowR;
    let landBandR = this.#landBandR;

    let glLowL = this.#glassLowL;
    let glBandL = this.#glassBandL;
    let glLowR = this.#glassLowR;
    let glBandR = this.#glassBandR;

    let axLowL = this.#axialLowL;
    let axBandL = this.#axialBandL;
    let axLowR = this.#axialLowR;
    let axBandR = this.#axialBandR;

    let peak = this.#peakAbs;

    for (let i = 0; i < n; i++) {
      corEnv += (tCor - corEnv) * a;
      corHz += (tCorHz - corHz) * a;
      landEnv += (tLand - landEnv) * a;
      winEnv += (tWin - winEnv) * a;
      axEnv += (tAx - axEnv) * a;
      gain += (tGain - gain) * a;

      const wL = this.#nextWhite();
      const wR = this.#nextWhite();

      let sL = 0;
      let sR = 0;

      // 1. Habitat Coriolis Air-Circulation & Structural Sub-Bed.
      if (corEnv > SILENT_EPS) {
        if (!calm) {
          corLfoPh += 0.09 * invSr;
          if (corLfoPh >= 1) corLfoPh -= 1;
        }
        const breath = calm ? 1.0 : 0.88 + 0.12 * Math.sin(TWO_PI * corLfoPh);
        const detuneHz = calm ? 0 : 0.35;
        hullPhL += (corHz + detuneHz) * invSr;
        if (hullPhL >= 1) hullPhL -= 1;
        hullPhR += (corHz - detuneHz) * invSr;
        if (hullPhR >= 1) hullPhR -= 1;
        hullFifthPh += corHz * 1.5 * invSr;
        if (hullFifthPh >= 1) hullFifthPh -= 1;

        corLp1L += (wL - corLp1L) * corLpC;
        corLp2L += (corLp1L - corLp2L) * corLpC;
        corLp1R += (wR - corLp1R) * corLpC;
        corLp2R += (corLp1R - corLp2R) * corLpC;

        const fifth = 0.22 * Math.sin(TWO_PI * hullFifthPh);
        const subL = 0.55 * Math.sin(TWO_PI * hullPhL) + fifth + 0.42 * corLp2L;
        const subR = 0.55 * Math.sin(TWO_PI * hullPhR) + fifth + 0.42 * corLp2R;
        const lvl = 0.24 * corEnv * breath;
        sL += subL * lvl;
        sR += subR * lvl;
      }

      // 2a. Earth-damped Land-Strip acoustic warmth.
      if (landEnv > SILENT_EPS) {
        const hpL = wL - landLowL - 0.55 * landBandL;
        landBandL += landF * hpL;
        landLowL += landF * landBandL;
        const hpR = wR - landLowR - 0.55 * landBandR;
        landBandR += landF * hpR;
        landLowR += landF * landBandR;

        const lvl = 0.16 * landEnv;
        sL += (0.7 * landBandL + 0.3 * landLowL) * lvl;
        sR += (0.7 * landBandR + 0.3 * landLowR) * lvl;
      }

      // 2b. Option B 60° Glass Window-Strip crystalline shimmer.
      if (winEnv > SILENT_EPS) {
        if (!calm) {
          glLfoPh += 0.24 * invSr;
          if (glLfoPh >= 1) glLfoPh -= 1;
        }
        const shimmerMod = calm ? 1.0 : 0.8 + 0.2 * Math.sin(TWO_PI * glLfoPh);
        // Harmonic crystalline glass partials (~660 Hz, ~990 Hz, ~1,821 Hz).
        glPh1 += 660 * invSr;
        if (glPh1 >= 1) glPh1 -= 1;
        glPh2 += 990 * invSr;
        if (glPh2 >= 1) glPh2 -= 1;
        glPh3 += 1_821.6 * invSr;
        if (glPh3 >= 1) glPh3 -= 1;

        const hpL = wL - glLowL - 0.32 * glBandL;
        glBandL += glassF * hpL;
        glLowL += glassF * glBandL;
        const hpR = wR - glLowR - 0.32 * glBandR;
        glBandR += glassF * hpR;
        glLowR += glassF * glBandR;

        const toneL =
          0.42 * Math.sin(TWO_PI * glPh1) +
          0.26 * Math.sin(TWO_PI * glPh2) +
          0.14 * Math.sin(TWO_PI * glPh3);
        const toneR =
          0.42 * Math.sin(TWO_PI * glPh1 + 0.45) +
          0.26 * Math.sin(TWO_PI * glPh2 - 0.35) +
          0.14 * Math.sin(TWO_PI * glPh3 + 0.6);

        const lvl = 0.18 * winEnv * shimmerMod;
        sL += (0.55 * toneL + 0.72 * glBandL) * lvl;
        sR += (0.55 * toneR + 0.72 * glBandR) * lvl;
      }

      // 3. Zero-G Axial-Hub Cavern Air (cathedral high-altitude spaciousness).
      if (axEnv > SILENT_EPS) {
        if (!calm) {
          axLfoPh += 0.13 * invSr;
          if (axLfoPh >= 1) axLfoPh -= 1;
        }
        const drift = calm ? 0 : 0.6 * Math.sin(TWO_PI * axLfoPh);
        axPhL += (220 + drift) * invSr;
        if (axPhL >= 1) axPhL -= 1;
        axPhR += (330 - drift) * invSr;
        if (axPhR >= 1) axPhR -= 1;

        const hpL = wL - axLowL - 0.38 * axBandL;
        axBandL += axialF * hpL;
        axLowL += axialF * axBandL;
        const hpR = wR - axLowR - 0.38 * axBandR;
        axBandR += axialF * hpR;
        axLowR += axialF * axBandR;

        const padL =
          0.38 * Math.sin(TWO_PI * axPhL) + 0.22 * Math.sin(TWO_PI * axPhR) + 0.58 * axBandL;
        const padR =
          0.22 * Math.sin(TWO_PI * axPhL) + 0.38 * Math.sin(TWO_PI * axPhR) + 0.58 * axBandR;
        const lvl = 0.2 * axEnv;
        sL += padL * lvl;
        sR += padR * lvl;
      }

      sL = softLimit(sL * gain);
      sR = softLimit(sR * gain);
      if (mono) {
        const m = 0.5 * (sL + sR);
        sL = m;
        sR = m;
      }

      outL[i] = sL;
      outR[i] = sR;
      const aL = Math.abs(sL);
      const aR = Math.abs(sR);
      if (aL > peak) peak = aL;
      if (aR > peak) peak = aR;
    }

    this.#coriolisEnv = flushDenormal(corEnv);
    this.#coriolisHz = corHz;
    this.#landEnv = flushDenormal(landEnv);
    this.#windowEnv = flushDenormal(winEnv);
    this.#axialEnv = flushDenormal(axEnv);
    this.#masterGain = flushDenormal(gain);

    this.#hullPhaseL = hullPhL;
    this.#hullPhaseR = hullPhR;
    this.#hullFifthPhase = hullFifthPh;
    this.#coriolisLfoPhase = corLfoPh;
    this.#glassPhase1 = glPh1;
    this.#glassPhase2 = glPh2;
    this.#glassPhase3 = glPh3;
    this.#glassShimmerLfo = glLfoPh;
    this.#axialPhaseL = axPhL;
    this.#axialPhaseR = axPhR;
    this.#axialLfoPhase = axLfoPh;

    this.#corLp1L = flushDenormal(corLp1L);
    this.#corLp2L = flushDenormal(corLp2L);
    this.#corLp1R = flushDenormal(corLp1R);
    this.#corLp2R = flushDenormal(corLp2R);

    this.#landLowL = flushDenormal(landLowL);
    this.#landBandL = flushDenormal(landBandL);
    this.#landLowR = flushDenormal(landLowR);
    this.#landBandR = flushDenormal(landBandR);

    this.#glassLowL = flushDenormal(glLowL);
    this.#glassBandL = flushDenormal(glBandL);
    this.#glassLowR = flushDenormal(glLowR);
    this.#glassBandR = flushDenormal(glBandR);

    this.#axialLowL = flushDenormal(axLowL);
    this.#axialBandL = flushDenormal(axBandL);
    this.#axialLowR = flushDenormal(axLowR);
    this.#axialBandR = flushDenormal(axBandR);

    this.#peakAbs = peak;
  }
}
