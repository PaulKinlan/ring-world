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
import {
  CYLINDER_RESONANCE_WASM_MAX_FRAMES,
  type CylinderResonanceKernelViews,
  createCylinderResonanceWasmViews,
  F64_AX_BAND_L,
  F64_AX_BAND_R,
  F64_AX_ENV,
  F64_AX_LFO_PH,
  F64_AX_LOW_L,
  F64_AX_LOW_R,
  F64_AX_PH_L,
  F64_AX_PH_R,
  F64_AXIAL_F,
  F64_COR_ENV,
  F64_COR_HZ,
  F64_COR_LFO_PH,
  F64_COR_LP_COEFF,
  F64_COR_LP1_L,
  F64_COR_LP1_R,
  F64_COR_LP2_L,
  F64_COR_LP2_R,
  F64_GL_BAND_L,
  F64_GL_BAND_R,
  F64_GL_LFO_PH,
  F64_GL_LOW_L,
  F64_GL_LOW_R,
  F64_GL_PH1,
  F64_GL_PH2,
  F64_GL_PH3,
  F64_GLASS_F,
  F64_HULL_FIFTH_PH,
  F64_HULL_PH_L,
  F64_HULL_PH_R,
  F64_INV_SR,
  F64_LAND_BAND_L,
  F64_LAND_BAND_R,
  F64_LAND_ENV,
  F64_LAND_F,
  F64_LAND_LOW_L,
  F64_LAND_LOW_R,
  F64_MASTER_GAIN,
  F64_PEAK_ABS,
  F64_SMOOTH_ALPHA,
  F64_TGT_AX,
  F64_TGT_COR,
  F64_TGT_COR_HZ,
  F64_TGT_GAIN,
  F64_TGT_LAND,
  F64_TGT_WIN,
  F64_WIN_ENV,
  I32_CALM,
  I32_MONO,
  I32_RNG,
  isCylinderResonanceTsFallbackForced,
} from './wasm/runtime.ts';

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
  readonly #v: CylinderResonanceKernelViews;
  #targets: CylinderResonanceTargets;

  #blocks = 0;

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

    this.#corLpCoeff = Math.min(0.6, 1 - Math.exp((-TWO_PI * 115) / sr));
    this.#landF = Math.min(0.45, 2 * Math.sin((Math.PI * 290) / sr));
    this.#glassF = Math.min(0.65, 2 * Math.sin((Math.PI * 1_650) / sr));
    this.#axialF = Math.min(0.55, 2 * Math.sin((Math.PI * 760) / sr));

    this.#v = createCylinderResonanceWasmViews();
    const v = this.#v;
    v.scalF64[F64_INV_SR] = this.#invSr;
    v.scalF64[F64_SMOOTH_ALPHA] = this.#smoothAlpha;
    v.scalF64[F64_COR_LP_COEFF] = this.#corLpCoeff;
    v.scalF64[F64_LAND_F] = this.#landF;
    v.scalF64[F64_GLASS_F] = this.#glassF;
    v.scalF64[F64_AXIAL_F] = this.#axialF;

    this.reset();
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

  get usesWasm(): boolean {
    return !isCylinderResonanceTsFallbackForced() && this.#v.renderBlock !== null;
  }

  setSample(
    patch: Readonly<Partial<CylinderResonanceSample>> | null | undefined,
  ): CylinderResonanceTargets {
    const prevSeed = this.#sample.seed;
    mergeCylinderResonanceSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#v.rngU32[I32_RNG] = (this.#sample.seed || 0x3c6e_f372) >>> 0;
    }
    this.#targets = computeCylinderResonanceTargets(this.#sample);
    return this.#targets;
  }

  reset(): void {
    const v = this.#v;
    v.scalI32.fill(0);
    v.scalF64.fill(0, F64_TGT_COR);
    v.rngU32[I32_RNG] = (this.#sample.seed || 0x3c6e_f372) >>> 0;
    this.#blocks = 0;

    v.scalF64[F64_COR_HZ] = this.#targets.coriolisBaseHz;
    v.scalF64[F64_HULL_PH_R] = 0.17;
    v.scalF64[F64_GL_PH2] = 0.31;
    v.scalF64[F64_GL_PH3] = 0.63;
    v.scalF64[F64_AX_PH_R] = 0.25;
  }

  getStats(): CylinderResonanceStats {
    const v = this.#v;
    return {
      blocks: this.#blocks,
      coriolisEnv: v.scalF64[F64_COR_ENV] ?? 0,
      windowEnv: v.scalF64[F64_WIN_ENV] ?? 0,
      axialEnv: v.scalF64[F64_AX_ENV] ?? 0,
      peakAbs: v.scalF64[F64_PEAK_ABS] ?? 0,
    };
  }

  #nextWhite(): number {
    let x = (this.#v.rngU32[I32_RNG] ?? 0) | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    const next = x >>> 0 || 1;
    this.#v.rngU32[I32_RNG] = next;
    return next / 0x8000_0000 - 1;
  }

  processBlock(outL: Float32Array, outR: Float32Array): void {
    const n = Math.min(outL.length, outR.length);
    this.#blocks++;
    if (n === 0) return;

    const v = this.#v;
    const t = this.#targets;
    const silentTargets = !t.active || t.masterGain <= 0;
    if (
      silentTargets &&
      (v.scalF64[F64_COR_ENV] ?? 0) < SILENT_EPS &&
      (v.scalF64[F64_LAND_ENV] ?? 0) < SILENT_EPS &&
      (v.scalF64[F64_WIN_ENV] ?? 0) < SILENT_EPS &&
      (v.scalF64[F64_AX_ENV] ?? 0) < SILENT_EPS &&
      (v.scalF64[F64_MASTER_GAIN] ?? 0) < SILENT_EPS
    ) {
      v.scalF64[F64_COR_ENV] = 0;
      v.scalF64[F64_LAND_ENV] = 0;
      v.scalF64[F64_WIN_ENV] = 0;
      v.scalF64[F64_AX_ENV] = 0;
      v.scalF64[F64_MASTER_GAIN] = 0;
      outL.fill(0, 0, n);
      outR.fill(0, 0, n);
      return;
    }

    const mono = this.#sample.monoAudio;
    const calm = this.#sample.reducedMotion;
    const tCor = t.coriolisBed;
    const tCorHz = t.coriolisBaseHz;
    const tLand = t.landDampTone;
    const tWin = t.windowShimmer;
    const tAx = t.axialCavernAir;
    const tGain = t.masterGain;

    v.scalI32[I32_MONO] = mono ? 1 : 0;
    v.scalI32[I32_CALM] = calm ? 1 : 0;
    v.scalF64[F64_TGT_COR] = tCor;
    v.scalF64[F64_TGT_COR_HZ] = tCorHz;
    v.scalF64[F64_TGT_LAND] = tLand;
    v.scalF64[F64_TGT_WIN] = tWin;
    v.scalF64[F64_TGT_AX] = tAx;
    v.scalF64[F64_TGT_GAIN] = tGain;

    if (!isCylinderResonanceTsFallbackForced() && v.renderBlock) {
      for (let offset = 0; offset < n; offset += CYLINDER_RESONANCE_WASM_MAX_FRAMES) {
        const chunk = Math.min(CYLINDER_RESONANCE_WASM_MAX_FRAMES, n - offset);
        v.renderBlock(chunk);
        v.copyOutputs(outL, outR, offset, chunk);
      }
      return;
    }

    this.#processBlockTs(outL, outR, n, tCor, tCorHz, tLand, tWin, tAx, tGain, mono, calm);
  }

  /** Pure-TypeScript per-sample fallback used when `WebAssembly` is missing or disallowed. */
  #processBlockTs(
    outL: Float32Array,
    outR: Float32Array,
    n: number,
    tCor: number,
    tCorHz: number,
    tLand: number,
    tWin: number,
    tAx: number,
    tGain: number,
    mono: boolean,
    calm: boolean,
  ): void {
    const v = this.#v;
    const a = this.#smoothAlpha;
    const invSr = this.#invSr;
    const corLpC = this.#corLpCoeff;
    const landF = this.#landF;
    const glassF = this.#glassF;
    const axialF = this.#axialF;

    let corEnv = v.scalF64[F64_COR_ENV] ?? 0;
    let corHz = v.scalF64[F64_COR_HZ] ?? tCorHz;
    let landEnv = v.scalF64[F64_LAND_ENV] ?? 0;
    let winEnv = v.scalF64[F64_WIN_ENV] ?? 0;
    let axEnv = v.scalF64[F64_AX_ENV] ?? 0;
    let gain = v.scalF64[F64_MASTER_GAIN] ?? 0;

    let hullPhL = v.scalF64[F64_HULL_PH_L] ?? 0;
    let hullPhR = v.scalF64[F64_HULL_PH_R] ?? 0.17;
    let hullFifthPh = v.scalF64[F64_HULL_FIFTH_PH] ?? 0;
    let corLfoPh = v.scalF64[F64_COR_LFO_PH] ?? 0;
    let glPh1 = v.scalF64[F64_GL_PH1] ?? 0;
    let glPh2 = v.scalF64[F64_GL_PH2] ?? 0.31;
    let glPh3 = v.scalF64[F64_GL_PH3] ?? 0.63;
    let glLfoPh = v.scalF64[F64_GL_LFO_PH] ?? 0;
    let axPhL = v.scalF64[F64_AX_PH_L] ?? 0;
    let axPhR = v.scalF64[F64_AX_PH_R] ?? 0.25;
    let axLfoPh = v.scalF64[F64_AX_LFO_PH] ?? 0;

    let corLp1L = v.scalF64[F64_COR_LP1_L] ?? 0;
    let corLp2L = v.scalF64[F64_COR_LP2_L] ?? 0;
    let corLp1R = v.scalF64[F64_COR_LP1_R] ?? 0;
    let corLp2R = v.scalF64[F64_COR_LP2_R] ?? 0;

    let landLowL = v.scalF64[F64_LAND_LOW_L] ?? 0;
    let landBandL = v.scalF64[F64_LAND_BAND_L] ?? 0;
    let landLowR = v.scalF64[F64_LAND_LOW_R] ?? 0;
    let landBandR = v.scalF64[F64_LAND_BAND_R] ?? 0;

    let glLowL = v.scalF64[F64_GL_LOW_L] ?? 0;
    let glBandL = v.scalF64[F64_GL_BAND_L] ?? 0;
    let glLowR = v.scalF64[F64_GL_LOW_R] ?? 0;
    let glBandR = v.scalF64[F64_GL_BAND_R] ?? 0;

    let axLowL = v.scalF64[F64_AX_LOW_L] ?? 0;
    let axBandL = v.scalF64[F64_AX_BAND_L] ?? 0;
    let axLowR = v.scalF64[F64_AX_LOW_R] ?? 0;
    let axBandR = v.scalF64[F64_AX_BAND_R] ?? 0;

    let peak = v.scalF64[F64_PEAK_ABS] ?? 0;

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

      // 3. Zero-G Axial-Hub Cavern Air.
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

    v.scalF64[F64_COR_ENV] = flushDenormal(corEnv);
    v.scalF64[F64_COR_HZ] = corHz;
    v.scalF64[F64_LAND_ENV] = flushDenormal(landEnv);
    v.scalF64[F64_WIN_ENV] = flushDenormal(winEnv);
    v.scalF64[F64_AX_ENV] = flushDenormal(axEnv);
    v.scalF64[F64_MASTER_GAIN] = flushDenormal(gain);

    v.scalF64[F64_HULL_PH_L] = hullPhL;
    v.scalF64[F64_HULL_PH_R] = hullPhR;
    v.scalF64[F64_HULL_FIFTH_PH] = hullFifthPh;
    v.scalF64[F64_COR_LFO_PH] = corLfoPh;
    v.scalF64[F64_GL_PH1] = glPh1;
    v.scalF64[F64_GL_PH2] = glPh2;
    v.scalF64[F64_GL_PH3] = glPh3;
    v.scalF64[F64_GL_LFO_PH] = glLfoPh;
    v.scalF64[F64_AX_PH_L] = axPhL;
    v.scalF64[F64_AX_PH_R] = axPhR;
    v.scalF64[F64_AX_LFO_PH] = axLfoPh;

    v.scalF64[F64_COR_LP1_L] = flushDenormal(corLp1L);
    v.scalF64[F64_COR_LP2_L] = flushDenormal(corLp2L);
    v.scalF64[F64_COR_LP1_R] = flushDenormal(corLp1R);
    v.scalF64[F64_COR_LP2_R] = flushDenormal(corLp2R);

    v.scalF64[F64_LAND_LOW_L] = flushDenormal(landLowL);
    v.scalF64[F64_LAND_BAND_L] = flushDenormal(landBandL);
    v.scalF64[F64_LAND_LOW_R] = flushDenormal(landLowR);
    v.scalF64[F64_LAND_BAND_R] = flushDenormal(landBandR);

    v.scalF64[F64_GL_LOW_L] = flushDenormal(glLowL);
    v.scalF64[F64_GL_BAND_L] = flushDenormal(glBandL);
    v.scalF64[F64_GL_LOW_R] = flushDenormal(glLowR);
    v.scalF64[F64_GL_BAND_R] = flushDenormal(glBandR);

    v.scalF64[F64_AX_LOW_L] = flushDenormal(axLowL);
    v.scalF64[F64_AX_BAND_L] = flushDenormal(axBandL);
    v.scalF64[F64_AX_LOW_R] = flushDenormal(axLowR);
    v.scalF64[F64_AX_BAND_R] = flushDenormal(axBandR);

    v.scalF64[F64_PEAK_ABS] = peak;
  }
}
