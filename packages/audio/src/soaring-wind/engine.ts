// Zero-allocation procedural DSP engine for `arcward-soaring-wind` (26th AudioWorklet, M2/M6).
// Synthesizes airspeed-coupled aerodynamic wing-whistle, thermal updraft low-mid swell,
// cloud-deck moisture flutter, and fixed 4-voice gust bursts with exact `0.0000` vacuum silence.
import { clamp01, clampFinite, flushDenormal } from '../soundscape/dsp.ts';
import {
  computeSoaringWindTargets,
  emptySoaringWindSample,
  mergeSoaringWindSample,
  SOARING_WIND_MAX_GUSTS,
  type SoaringWindSample,
  type SoaringWindSampleInput,
  type SoaringWindStats,
  type SoaringWindTargets,
} from './types.ts';
import {
  createSoaringWindWasmRuntime,
  isSoaringWindWasmAvailable,
  SOARING_WIND_MAX_WASM_BLOCK,
  type SoaringWindWasmRuntime,
} from './wasm/index.ts';

function softClipSample(x: number): number {
  const a = Math.abs(x);
  if (a <= 0.85) return x;
  const excess = a - 0.85;
  const limited = 0.85 + (0.14 * excess) / (0.14 + excess);
  return x < 0 ? -limited : limited;
}

const TWO_PI = Math.PI * 2;
const SMOOTH_TAU_S = 0.045;
const SILENT_EPS = 1e-5;

interface GustVoice {
  active: boolean;
  env: number;
  decayPerSample: number;
  panL: number;
  panR: number;
  ic1: number;
  ic2: number;
  g: number;
  k: number;
}

function makeGustVoice(): GustVoice {
  return {
    active: false,
    env: 0,
    decayPerSample: 0.9995,
    panL: Math.SQRT1_2,
    panR: Math.SQRT1_2,
    ic1: 0,
    ic2: 0,
    g: 0.08,
    k: 0.6,
  };
}

export class SoaringWindEngine {
  readonly #sampleRate: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #sample: SoaringWindSample = emptySoaringWindSample();
  #targets: SoaringWindTargets = computeSoaringWindTargets(this.#sample);

  #rngL = 0x5c2b_7a19;
  #rngR = 0x91e1_0da5;

  // Smoothed envelopes & filter cutoffs (`45 ms` de-zippering).
  #whistleEnv = 0;
  #thermalEnv = 0;
  #cloudEnv = 0;
  #gainEnv = 0.7;
  #whistleHz = 340;
  #thermalHz = 115;
  #cloudHz = 1_100;
  #bankPan = 0;

  // Gentle WCAG-safe modulation LFO phases (<= 0.45 Hz, frozen under reducedMotion).
  #thermalLfoPhase = 0;
  #cloudLfoPhase = 0;

  // Stereo TPT SVF states for wing-whistle, thermal swell, and cloud-deck moisture flutter.
  #wL1 = 0;
  #wL2 = 0;
  #wR1 = 0;
  #wR2 = 0;
  #tL1 = 0;
  #tL2 = 0;
  #tR1 = 0;
  #tR2 = 0;
  #cL1 = 0;
  #cL2 = 0;
  #cR1 = 0;
  #cR2 = 0;

  // Fixed 4-voice gust/vortex pool (zero per-block allocation).
  readonly #gusts: readonly GustVoice[] = Array.from(
    { length: SOARING_WIND_MAX_GUSTS },
    makeGustVoice,
  );
  #nextGustSlot = 0;

  #blocks = 0;
  #gustCount = 0;
  #peakAbs = 0;

  readonly #forceTs: boolean;
  readonly #wasm: SoaringWindWasmRuntime | null;
  #wasmMutated = false;
  #tsMutated = false;

  constructor(
    sampleRate = 48_000,
    initial?: Readonly<SoaringWindSampleInput>,
    options?: { readonly forceTs?: boolean },
  ) {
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

    this.#forceTs = options?.forceTs === true;
    this.#wasm = this.#forceTs ? null : createSoaringWindWasmRuntime();
    if (this.#wasm !== null) {
      this.#pushTsStateToWasm(this.#wasm);
    }
  }

  #pushTsStateToWasm(w: SoaringWindWasmRuntime): void {
    const sf = w.stateF64;
    sf[0] = this.#smoothAlpha;
    sf[1] = this.#whistleEnv;
    sf[2] = this.#thermalEnv;
    sf[3] = this.#cloudEnv;
    sf[4] = this.#gainEnv;
    sf[5] = this.#wL1;
    sf[6] = this.#wL2;
    sf[7] = this.#wR1;
    sf[8] = this.#wR2;
    sf[9] = this.#tL1;
    sf[10] = this.#tL2;
    sf[11] = this.#tR1;
    sf[12] = this.#tR2;
    sf[13] = this.#cL1;
    sf[14] = this.#cL2;
    sf[15] = this.#cR1;
    sf[16] = this.#cR2;
    sf[17] = this.#thermalLfoPhase;
    sf[18] = this.#cloudLfoPhase;
    sf[19] = this.#peakAbs;

    w.ctrlU32[0] = this.#rngL;
    w.ctrlU32[1] = this.#rngR;

    for (let i = 0; i < SOARING_WIND_MAX_GUSTS; i++) {
      const g = this.#gusts[i];
      if (!g) continue;
      w.gustActive[i] = g.active ? 1 : 0;
      w.gustEnv[i] = g.env;
      w.gustDecay[i] = g.decayPerSample;
      w.gustPanL[i] = g.panL;
      w.gustPanR[i] = g.panR;
      w.gustIc1[i] = g.ic1;
      w.gustIc2[i] = g.ic2;
      const a1 = 1 / (1 + g.g * (g.g + g.k));
      const a2 = g.g * a1;
      w.gustA1[i] = a1;
      w.gustA2[i] = a2;
      w.gustA3[i] = g.g * a2;
    }
  }

  #pullWasmStateToTs(w: SoaringWindWasmRuntime): void {
    const sf = w.stateF64;
    this.#whistleEnv = sf[1] ?? 0;
    this.#thermalEnv = sf[2] ?? 0;
    this.#cloudEnv = sf[3] ?? 0;
    this.#gainEnv = sf[4] ?? 0.7;
    this.#wL1 = sf[5] ?? 0;
    this.#wL2 = sf[6] ?? 0;
    this.#wR1 = sf[7] ?? 0;
    this.#wR2 = sf[8] ?? 0;
    this.#tL1 = sf[9] ?? 0;
    this.#tL2 = sf[10] ?? 0;
    this.#tR1 = sf[11] ?? 0;
    this.#tR2 = sf[12] ?? 0;
    this.#cL1 = sf[13] ?? 0;
    this.#cL2 = sf[14] ?? 0;
    this.#cR1 = sf[15] ?? 0;
    this.#cR2 = sf[16] ?? 0;
    this.#thermalLfoPhase = sf[17] ?? 0;
    this.#cloudLfoPhase = sf[18] ?? 0;
    this.#peakAbs = sf[19] ?? 0;

    this.#rngL = w.ctrlU32[0] ?? 1;
    this.#rngR = w.ctrlU32[1] ?? 3;

    for (let i = 0; i < SOARING_WIND_MAX_GUSTS; i++) {
      const g = this.#gusts[i];
      if (!g) continue;
      g.active = (w.gustActive[i] ?? 0) !== 0;
      g.env = w.gustEnv[i] ?? 0;
      g.decayPerSample = w.gustDecay[i] ?? 0.9995;
      g.panL = w.gustPanL[i] ?? Math.SQRT1_2;
      g.panR = w.gustPanR[i] ?? Math.SQRT1_2;
      g.ic1 = w.gustIc1[i] ?? 0;
      g.ic2 = w.gustIc2[i] ?? 0;
    }
  }

  get sample(): Readonly<SoaringWindSample> {
    return this.#sample;
  }

  get targets(): Readonly<SoaringWindTargets> {
    return this.#targets;
  }

  #reseedRng(seed: number): void {
    const s = seed >>> 0 || 0x5c2b_7a19;
    this.#rngL = s;
    this.#rngR = ((s ^ 0xa5a5_5a5a) + 0x9e37_79b9) >>> 0 || 0x91e1_0da5;
    if (this.#wasm) {
      this.#wasm.ctrlU32[0] = this.#rngL;
      this.#wasm.ctrlU32[1] = this.#rngR;
    }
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

  setSample(patch: Readonly<SoaringWindSampleInput> | null | undefined): SoaringWindTargets {
    const prevSeed = this.#sample.seed;
    mergeSoaringWindSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#reseedRng(this.#sample.seed);
    }
    this.#targets = computeSoaringWindTargets(this.#sample);
    return this.#targets;
  }

  /** Triggers a soft air-column gust / wing-tip vortex burst (strictly no-op in vacuum). */
  triggerThermalGust(strength = 0.75, pan = 0): boolean {
    if (this.#targets.vacuumSilent || this.#targets.masterGain <= 1e-4) return false;
    const amp = clamp01(strength) * (this.#targets.reducedMotion ? 0.5 : 1);
    if (amp <= 0.01) return false;

    const slotIdx = this.#nextGustSlot;
    const slot = this.#gusts[slotIdx];
    if (!slot) return false;
    this.#nextGustSlot = (slotIdx + 1) % SOARING_WIND_MAX_GUSTS;

    const p = this.#targets.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const angle = (p + 1) * (Math.PI * 0.25);
    const hz = clampFinite(280 + amp * 420, 180, 1_400, 420);

    slot.active = true;
    slot.env = amp * 0.42 * Math.min(1.1, Math.sqrt(this.#targets.effectiveDensity));
    slot.decayPerSample = Math.exp(-this.#invSr / 0.42);
    slot.panL = Math.cos(angle);
    slot.panR = Math.sin(angle);
    slot.ic1 = 0;
    slot.ic2 = 0;
    slot.g = Math.tan(Math.PI * Math.min(hz * this.#invSr, 0.42));
    slot.k = 0.55;

    const w = !this.#forceTs && isSoaringWindWasmAvailable() ? this.#wasm : null;
    if (w !== null) {
      if (this.#tsMutated) {
        this.#pushTsStateToWasm(w);
        this.#tsMutated = false;
      }
      w.gustActive[slotIdx] = 1;
      w.gustEnv[slotIdx] = slot.env;
      w.gustDecay[slotIdx] = slot.decayPerSample;
      w.gustPanL[slotIdx] = slot.panL;
      w.gustPanR[slotIdx] = slot.panR;
      w.gustIc1[slotIdx] = 0;
      w.gustIc2[slotIdx] = 0;
      const a1 = 1 / (1 + slot.g * (slot.g + slot.k));
      const a2 = slot.g * a1;
      w.gustA1[slotIdx] = a1;
      w.gustA2[slotIdx] = a2;
      w.gustA3[slotIdx] = slot.g * a2;
      this.#wasmMutated = true;
    } else {
      this.#tsMutated = true;
    }

    this.#gustCount++;
    return true;
  }

  reset(): void {
    this.#whistleEnv = 0;
    this.#thermalEnv = 0;
    this.#cloudEnv = 0;
    this.#wL1 = 0;
    this.#wL2 = 0;
    this.#wR1 = 0;
    this.#wR2 = 0;
    this.#tL1 = 0;
    this.#tL2 = 0;
    this.#tR1 = 0;
    this.#tR2 = 0;
    this.#cL1 = 0;
    this.#cL2 = 0;
    this.#cR1 = 0;
    this.#cR2 = 0;
    this.#thermalLfoPhase = 0;
    this.#cloudLfoPhase = 0;
    for (let i = 0; i < this.#gusts.length; i++) {
      const v = this.#gusts[i];
      if (!v) continue;
      v.active = false;
      v.env = 0;
      v.ic1 = 0;
      v.ic2 = 0;
    }
    this.#peakAbs = 0;

    if (this.#wasm !== null) {
      const sf = this.#wasm.stateF64;
      for (let i = 1; i <= 19; i++) {
        if (i === 4) continue; // keep #gainEnv matching TS reset()
        sf[i] = 0;
      }
      this.#wasm.gustActive.fill(0);
      this.#wasm.gustEnv.fill(0);
      this.#wasm.gustIc1.fill(0);
      this.#wasm.gustIc2.fill(0);
    }
    this.#wasmMutated = false;
    this.#tsMutated = false;
  }

  #hasActiveGust(): boolean {
    for (let i = 0; i < this.#gusts.length; i++) {
      if (this.#gusts[i]?.active) return true;
    }
    return false;
  }

  /** Renders one stereo block (typically 128 frames) in-place with zero allocations. */
  render(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const t = this.#targets;
    const w =
      !this.#forceTs && isSoaringWindWasmAvailable() && frames <= SOARING_WIND_MAX_WASM_BLOCK
        ? this.#wasm
        : null;

    if (w !== null) {
      if (this.#tsMutated) {
        this.#pushTsStateToWasm(w);
        this.#tsMutated = false;
      }

      const ga = w.gustActive;
      const anyGust =
        (ga[0] ?? 0) !== 0 || (ga[1] ?? 0) !== 0 || (ga[2] ?? 0) !== 0 || (ga[3] ?? 0) !== 0;
      const sf = w.stateF64;

      if (
        t.vacuumSilent ||
        (!t.active &&
          !anyGust &&
          (sf[1] ?? 0) < SILENT_EPS &&
          (sf[2] ?? 0) < SILENT_EPS &&
          (sf[3] ?? 0) < SILENT_EPS)
      ) {
        if (t.vacuumSilent && anyGust) {
          ga.fill(0);
          w.gustEnv.fill(0);
        }
        sf[1] = 0;
        sf[2] = 0;
        sf[3] = 0;
        outL.fill(0, 0, frames);
        outR.fill(0, 0, frames);
        this.#wasmMutated = true;
        return;
      }

      const blockAlpha = 1 - Math.exp(-(frames * this.#invSr) / SMOOTH_TAU_S);
      this.#whistleHz += (t.wingWhistleHz - this.#whistleHz) * blockAlpha;
      this.#thermalHz += (t.thermalHz - this.#thermalHz) * blockAlpha;
      this.#cloudHz += (t.cloudHz - this.#cloudHz) * blockAlpha;
      this.#bankPan += (t.bankPan - this.#bankPan) * blockAlpha;

      const gW = Math.tan(Math.PI * Math.min(this.#whistleHz * this.#invSr, 0.42));
      const a1W = 1 / (1 + gW * (gW + 0.24));
      const a2W = gW * a1W;
      const a3W = gW * a2W;

      const gT = Math.tan(Math.PI * Math.min(this.#thermalHz * this.#invSr, 0.42));
      const a1T = 1 / (1 + gT * (gT + 0.75));
      const a2T = gT * a1T;
      const a3T = gT * a2T;

      const gC = Math.tan(Math.PI * Math.min(this.#cloudHz * this.#invSr, 0.42));
      const a1C = 1 / (1 + gC * (gC + 0.9));
      const a2C = gC * a1C;
      const a3C = gC * a2C;

      const panAngle = (this.#bankPan + 1) * (Math.PI * 0.25);
      const whistlePanL = Math.cos(panAngle) * Math.SQRT2;
      const whistlePanR = Math.sin(panAngle) * Math.SQRT2;

      const bf = w.blockF64;
      bf[0] = t.wingWhistle;
      bf[1] = t.thermalSwell;
      bf[2] = t.cloudFlutter;
      bf[3] = t.masterGain;
      bf[4] = a1W;
      bf[5] = a2W;
      bf[6] = a3W;
      bf[7] = a1T;
      bf[8] = a2T;
      bf[9] = a3T;
      bf[10] = a1C;
      bf[11] = a2C;
      bf[12] = a3C;
      bf[13] = whistlePanL;
      bf[14] = whistlePanR;
      bf[15] = t.reducedMotion ? 0 : TWO_PI * 0.28 * this.#invSr;
      bf[16] = t.reducedMotion ? 0 : TWO_PI * 0.42 * this.#invSr;

      w.ctrlI32[2] = t.monoAudio ? 1 : 0;
      w.ctrlI32[3] = t.reducedMotion ? 1 : 0;
      w.ctrlI32[4] = anyGust ? 1 : 0;

      w.exports.render(frames);
      if (frames === 128 && outL.length === 128 && outR.length === 128) {
        outL.set(w.outL128);
        outR.set(w.outR128);
      } else {
        const wL = w.outL;
        const wR = w.outR;
        for (let i = 0; i < frames; i++) {
          outL[i] = wL[i] ?? 0;
          outR[i] = wR[i] ?? 0;
        }
      }
      this.#wasmMutated = true;
      return;
    }

    if (this.#wasm !== null && this.#wasmMutated) {
      this.#pullWasmStateToTs(this.#wasm);
      this.#wasmMutated = false;
    }
    this.#tsMutated = true;

    const anyGust = this.#hasActiveGust();

    // Exact `0.0000` silent fast-path in vacuum or when stopped/settled.
    if (
      t.vacuumSilent ||
      (!t.active &&
        !anyGust &&
        this.#whistleEnv < SILENT_EPS &&
        this.#thermalEnv < SILENT_EPS &&
        this.#cloudEnv < SILENT_EPS)
    ) {
      if (t.vacuumSilent && anyGust) {
        for (let i = 0; i < this.#gusts.length; i++) {
          const v = this.#gusts[i];
          if (!v) continue;
          v.active = false;
          v.env = 0;
        }
      }
      this.#whistleEnv = 0;
      this.#thermalEnv = 0;
      this.#cloudEnv = 0;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    // Block-rate filter coefficient update after smooth frequency glide (<= 2.67 ms per 128 frames).
    const blockAlpha = 1 - Math.exp(-(frames * this.#invSr) / SMOOTH_TAU_S);
    this.#whistleHz += (t.wingWhistleHz - this.#whistleHz) * blockAlpha;
    this.#thermalHz += (t.thermalHz - this.#thermalHz) * blockAlpha;
    this.#cloudHz += (t.cloudHz - this.#cloudHz) * blockAlpha;
    this.#bankPan += (t.bankPan - this.#bankPan) * blockAlpha;

    const gW = Math.tan(Math.PI * Math.min(this.#whistleHz * this.#invSr, 0.42));
    const kW = 0.24; // Crisp airy aerodynamic resonance without self-oscillation.
    const a1W = 1 / (1 + gW * (gW + kW));
    const a2W = gW * a1W;
    const a3W = gW * a2W;

    const gT = Math.tan(Math.PI * Math.min(this.#thermalHz * this.#invSr, 0.42));
    const kT = 0.75; // Broad warm updraft swell.
    const a1T = 1 / (1 + gT * (gT + kT));
    const a2T = gT * a1T;
    const a3T = gT * a2T;

    const gC = Math.tan(Math.PI * Math.min(this.#cloudHz * this.#invSr, 0.42));
    const kC = 0.9; // Diffused cloud-mist sheen.
    const a1C = 1 / (1 + gC * (gC + kC));
    const a2C = gC * a1C;
    const a3C = gC * a2C;

    const panAngle = (this.#bankPan + 1) * (Math.PI * 0.25);
    const whistlePanL = Math.cos(panAngle) * Math.SQRT2;
    const whistlePanR = Math.sin(panAngle) * Math.SQRT2;

    const thermalLfoInc = t.reducedMotion ? 0 : TWO_PI * 0.28 * this.#invSr;
    const cloudLfoInc = t.reducedMotion ? 0 : TWO_PI * 0.42 * this.#invSr;
    const alpha = this.#smoothAlpha;
    const mono = t.monoAudio;

    let wEnv = this.#whistleEnv;
    let tEnv = this.#thermalEnv;
    let cEnv = this.#cloudEnv;
    let gEnv = this.#gainEnv;
    let wL1 = this.#wL1;
    let wL2 = this.#wL2;
    let wR1 = this.#wR1;
    let wR2 = this.#wR2;
    let tL1 = this.#tL1;
    let tL2 = this.#tL2;
    let tR1 = this.#tR1;
    let tR2 = this.#tR2;
    let cL1 = this.#cL1;
    let cL2 = this.#cL2;
    let cR1 = this.#cR1;
    let cR2 = this.#cR2;
    let tPhase = this.#thermalLfoPhase;
    let cPhase = this.#cloudLfoPhase;
    let peak = this.#peakAbs;

    for (let i = 0; i < frames; i++) {
      wEnv += (t.wingWhistle - wEnv) * alpha;
      tEnv += (t.thermalSwell - tEnv) * alpha;
      cEnv += (t.cloudFlutter - cEnv) * alpha;
      gEnv += (t.masterGain - gEnv) * alpha;

      const nL = this.#nextNoiseL();
      const nR = mono ? nL : this.#nextNoiseR();

      // 1. Wing-whistle bandpass (TPT SVF).
      let sigL = 0;
      let sigR = 0;
      if (wEnv > SILENT_EPS) {
        const v3L = nL - wL2;
        const v1L = a1W * wL1 + a2W * v3L;
        const v2L = wL2 + a2W * wL1 + a3W * v3L;
        wL1 = 2 * v1L - wL1;
        wL2 = 2 * v2L - wL2;

        const v3R = nR - wR2;
        const v1R = a1W * wR1 + a2W * v3R;
        const v2R = wR2 + a2W * wR1 + a3W * v3R;
        wR1 = 2 * v1R - wR1;
        wR2 = 2 * v2R - wR2;

        sigL += v1L * wEnv * whistlePanL * 0.42;
        sigR += v1R * wEnv * whistlePanR * 0.42;
      }

      // 2. Thermal updraft low-mid swell.
      if (tEnv > SILENT_EPS) {
        tPhase += thermalLfoInc;
        if (tPhase >= TWO_PI) tPhase -= TWO_PI;
        const swellMod = t.reducedMotion ? 1 : 0.84 + 0.16 * Math.sin(tPhase);

        const v3L = nL - tL2;
        const v1L = a1T * tL1 + a2T * v3L;
        const v2L = tL2 + a2T * tL1 + a3T * v3L;
        tL1 = 2 * v1L - tL1;
        tL2 = 2 * v2L - tL2;

        const v3R = nR - tR2;
        const v1R = a1T * tR1 + a2T * v3R;
        const v2R = tR2 + a2T * tR1 + a3T * v3R;
        tR1 = 2 * v1R - tR1;
        tR2 = 2 * v2R - tR2;

        const gainT = tEnv * swellMod * 0.55;
        sigL += (v1L + 0.45 * v2L) * gainT;
        sigR += (v1R + 0.45 * v2R) * gainT;
      }

      // 3. Cloud-deck moisture flutter.
      if (cEnv > SILENT_EPS) {
        cPhase += cloudLfoInc;
        if (cPhase >= TWO_PI) cPhase -= TWO_PI;
        const mistMod = t.reducedMotion ? 1 : 0.86 + 0.14 * Math.sin(cPhase);

        const v3L = nL - cL2;
        const v1L = a1C * cL1 + a2C * v3L;
        const v2L = cL2 + a2C * cL1 + a3C * v3L;
        cL1 = 2 * v1L - cL1;
        cL2 = 2 * v2L - cL2;

        const v3R = nR - cR2;
        const v1R = a1C * cR1 + a2C * v3R;
        const v2R = cR2 + a2C * cR1 + a3C * v3R;
        cR1 = 2 * v1R - cR1;
        cR2 = 2 * v2R - cR2;

        const gainC = cEnv * mistMod * 0.34;
        sigL += v1L * gainC;
        sigR += v1R * gainC;
      }

      // 4. Fixed 4-voice gust/vortex pool.
      if (anyGust) {
        for (let gIdx = 0; gIdx < SOARING_WIND_MAX_GUSTS; gIdx++) {
          const v = this.#gusts[gIdx];
          if (!v?.active) continue;
          const a1 = 1 / (1 + v.g * (v.g + v.k));
          const a2 = v.g * a1;
          const a3 = v.g * a2;
          const v3 = nL - v.ic2;
          const v1 = a1 * v.ic1 + a2 * v3;
          const v2 = v.ic2 + a2 * v.ic1 + a3 * v3;
          v.ic1 = 2 * v1 - v.ic1;
          v.ic2 = 2 * v2 - v.ic2;
          const sampleG = v1 * v.env;
          sigL += sampleG * v.panL;
          sigR += sampleG * v.panR;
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

    this.#whistleEnv = flushDenormal(wEnv);
    this.#thermalEnv = flushDenormal(tEnv);
    this.#cloudEnv = flushDenormal(cEnv);
    this.#gainEnv = flushDenormal(gEnv);
    this.#wL1 = flushDenormal(wL1);
    this.#wL2 = flushDenormal(wL2);
    this.#wR1 = flushDenormal(wR1);
    this.#wR2 = flushDenormal(wR2);
    this.#tL1 = flushDenormal(tL1);
    this.#tL2 = flushDenormal(tL2);
    this.#tR1 = flushDenormal(tR1);
    this.#tR2 = flushDenormal(tR2);
    this.#cL1 = flushDenormal(cL1);
    this.#cL2 = flushDenormal(cL2);
    this.#cR1 = flushDenormal(cR1);
    this.#cR2 = flushDenormal(cR2);
    this.#thermalLfoPhase = tPhase;
    this.#cloudLfoPhase = cPhase;
    this.#peakAbs = peak;
  }

  stats(): SoaringWindStats {
    if (this.#wasm !== null && this.#wasmMutated) {
      const w = this.#wasm;
      const sf = w.stateF64;
      let activeGusts = 0;
      for (let i = 0; i < SOARING_WIND_MAX_GUSTS; i++) {
        if ((w.gustActive[i] ?? 0) !== 0) activeGusts++;
      }
      return {
        blocks: this.#blocks,
        activeGusts,
        gustCount: this.#gustCount,
        whistleEnv: sf[1] ?? 0,
        thermalEnv: sf[2] ?? 0,
        cloudEnv: sf[3] ?? 0,
        peakAbs: sf[19] ?? 0,
      };
    }

    let activeGusts = 0;
    for (let i = 0; i < this.#gusts.length; i++) {
      if (this.#gusts[i]?.active) activeGusts++;
    }
    return {
      blocks: this.#blocks,
      activeGusts,
      gustCount: this.#gustCount,
      whistleEnv: this.#whistleEnv,
      thermalEnv: this.#thermalEnv,
      cloudEnv: this.#cloudEnv,
      peakAbs: this.#peakAbs,
    };
  }
}
