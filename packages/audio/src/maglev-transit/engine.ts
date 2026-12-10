// Zero-allocation procedural DSP engine for `TransitMaglevProcessor`
// (`arcward-transit-maglev`, M4 Under-Floor Tube & Rim-Wall Maglev Transit AudioWorklet).
import {
  clampFinite,
  flushDenormal,
  safeSampleRate,
  TptSvf,
  TWO_PI,
  writeConstantPowerPan,
  XorShift32,
} from '../soundscape/dsp.ts';
import {
  computeTransitMaglevTargets,
  emptyTransitMaglevSample,
  mergeTransitMaglevSample,
  sanitizeTransitMaglevSample,
  TRANSIT_MAGLEV_MAX_DETENTS,
  type TransitMaglevSample,
  type TransitMaglevSampleInput,
  type TransitMaglevStats,
  type TransitMaglevTargets,
} from './types.ts';
import {
  createMaglevTransitWasmRuntime,
  isMaglevTransitWasmAvailable,
  MAGLEV_TRANSIT_MAX_WASM_BLOCK,
  type MaglevTransitWasmRuntime,
} from './wasm/index.ts';

const SILENT_ENV_EPS = 1e-6;
const SMOOTH_TAU_S = 0.045;

function softClip(x: number): number {
  const ax = Math.abs(x);
  if (ax <= 0.72) return x;
  const excess = ax - 0.72;
  const shaped = 0.72 + (0.26 * excess) / (0.26 + excess);
  return x < 0 ? -shaped : shaped;
}

/**
 * Real-time zero-allocation procedural DSP engine synthesizing:
 * 1) Sub-bass magnetic levitation coil hum (velocity-coupled fundamental + 3rd harmonic glide)
 * 2) Under-floor tube tunnel resonance & periodic bulkhead/skylight pass-by whoosh
 * 3) Open rim-wall high-velocity aerodynamic wind shear (strictly 0 in exterior vacuum)
 * 4) Station brake-chime detent (`triggerStationDetent`) & regenerative braking whine
 */
export class TransitMaglevEngine {
  readonly #sr: number;
  readonly #dt: number;
  readonly #smoothAlpha: number;
  readonly #sample: TransitMaglevSample;
  #targets: TransitMaglevTargets;

  readonly #rng: XorShift32;
  readonly #tubeBp = new TptSvf();
  readonly #rimBpL = new TptSvf();
  readonly #rimBpR = new TptSvf();
  readonly #panScratch = new Float32Array(2);

  // Fixed 4-voice zero-alloc station brake-chime detent pool.
  readonly #detentAmp = new Float32Array(TRANSIT_MAGLEV_MAX_DETENTS);
  readonly #detentDecay = new Float32Array(TRANSIT_MAGLEV_MAX_DETENTS);
  readonly #detentPhaseA = new Float64Array(TRANSIT_MAGLEV_MAX_DETENTS);
  readonly #detentPhaseB = new Float64Array(TRANSIT_MAGLEV_MAX_DETENTS);
  readonly #detentFreqA = new Float64Array(TRANSIT_MAGLEV_MAX_DETENTS);
  readonly #detentFreqB = new Float64Array(TRANSIT_MAGLEV_MAX_DETENTS);
  readonly #detentPanL = new Float32Array(TRANSIT_MAGLEV_MAX_DETENTS);
  readonly #detentPanR = new Float32Array(TRANSIT_MAGLEV_MAX_DETENTS);
  #nextDetentSlot = 0;

  #coilEnv = 0;
  #coilHzEnv = 48;
  #tubeEnv = 0;
  #rimEnv = 0;
  #brakeEnv = 0;
  #gainEnv = 0;

  #coilPhase = 0;
  #bulkheadPhase = 0;
  #brakePhase = 0;

  #blocks = 0;
  #detentCount = 0;
  #peakAbs = 0;

  readonly #forceTs: boolean;
  readonly #wasm: MaglevTransitWasmRuntime | null;
  #wasmMutated = false;
  #tsMutated = false;

  constructor(
    sampleRate: number,
    initialSample?: Readonly<TransitMaglevSampleInput>,
    options?: { readonly forceTs?: boolean },
  ) {
    this.#sr = safeSampleRate(sampleRate);
    this.#dt = 1 / this.#sr;
    this.#smoothAlpha = 1 - Math.exp(-this.#dt / SMOOTH_TAU_S);
    this.#sample = sanitizeTransitMaglevSample(initialSample, emptyTransitMaglevSample());
    this.#targets = computeTransitMaglevTargets(this.#sample);
    this.#rng = new XorShift32(this.#sample.seed);
    this.#coilHzEnv = this.#targets.coilHz;
    this.#tubeBp.set(220, 1.8, this.#sr);
    this.#rimBpL.set(680, 1.15, this.#sr);
    this.#rimBpR.set(740, 1.15, this.#sr);

    this.#forceTs = options?.forceTs === true;
    this.#wasm = this.#forceTs ? null : createMaglevTransitWasmRuntime();
    if (this.#wasm !== null) {
      this.#pushTsStateToWasm(this.#wasm);
    }
  }

  #syncTargetsToWasm(w: MaglevTransitWasmRuntime): void {
    const t = this.#targets;
    const tf = w.targetF64;
    tf[0] = t.active ? t.coilHum : 0;
    tf[1] = t.coilHz;
    tf[2] = t.active ? t.tubeWhoosh : 0;
    tf[3] = t.active ? t.rimWindShear : 0;
    tf[4] = t.active ? t.brakeWhine : 0;
    tf[5] = t.active ? t.masterGain : 0;
    tf[6] = t.masterGain;
    tf[7] = t.reducedMotion ? t.bulkheadRateHz * 0.45 : t.bulkheadRateHz;
    w.flagsI32[0] = t.active ? 1 : 0;
    w.flagsI32[1] = t.canConduct ? 1 : 0;
  }

  #pushTsStateToWasm(w: MaglevTransitWasmRuntime): void {
    const sf = w.stateF64;
    sf[0] = this.#dt;
    sf[1] = this.#smoothAlpha;
    sf[2] = this.#coilEnv;
    sf[3] = this.#coilHzEnv;
    sf[4] = this.#tubeEnv;
    sf[5] = this.#rimEnv;
    sf[6] = this.#brakeEnv;
    sf[7] = this.#gainEnv;
    sf[8] = this.#coilPhase;
    sf[9] = this.#bulkheadPhase;
    sf[10] = this.#brakePhase;
    sf[11] = this.#peakAbs;

    sf[12] = this.#tubeBp.ic1;
    sf[13] = this.#tubeBp.ic2;
    sf[14] = this.#tubeBp.a1;
    sf[15] = this.#tubeBp.a2;
    sf[16] = this.#tubeBp.a3;

    sf[17] = this.#rimBpL.ic1;
    sf[18] = this.#rimBpL.ic2;
    sf[19] = this.#rimBpL.a1;
    sf[20] = this.#rimBpL.a2;
    sf[21] = this.#rimBpL.a3;

    sf[22] = this.#rimBpR.ic1;
    sf[23] = this.#rimBpR.ic2;
    sf[24] = this.#rimBpR.a1;
    sf[25] = this.#rimBpR.a2;
    sf[26] = this.#rimBpR.a3;

    w.rngU32[0] = this.#rng.rng;

    w.detentAmp.set(this.#detentAmp);
    w.detentDecay.set(this.#detentDecay);
    w.detentPanL.set(this.#detentPanL);
    w.detentPanR.set(this.#detentPanR);
    w.detentPhaseA.set(this.#detentPhaseA);
    w.detentPhaseB.set(this.#detentPhaseB);
    w.detentFreqA.set(this.#detentFreqA);
    w.detentFreqB.set(this.#detentFreqB);

    this.#syncTargetsToWasm(w);
  }

  #pullWasmStateToTs(w: MaglevTransitWasmRuntime): void {
    const sf = w.stateF64;
    this.#coilEnv = sf[2] ?? 0;
    this.#coilHzEnv = sf[3] ?? 48;
    this.#tubeEnv = sf[4] ?? 0;
    this.#rimEnv = sf[5] ?? 0;
    this.#brakeEnv = sf[6] ?? 0;
    this.#gainEnv = sf[7] ?? 0;
    this.#coilPhase = sf[8] ?? 0;
    this.#bulkheadPhase = sf[9] ?? 0;
    this.#brakePhase = sf[10] ?? 0;
    this.#peakAbs = sf[11] ?? 0;

    this.#tubeBp.ic1 = sf[12] ?? 0;
    this.#tubeBp.ic2 = sf[13] ?? 0;
    this.#rimBpL.ic1 = sf[17] ?? 0;
    this.#rimBpL.ic2 = sf[18] ?? 0;
    this.#rimBpR.ic1 = sf[22] ?? 0;
    this.#rimBpR.ic2 = sf[23] ?? 0;

    this.#rng.rng = w.rngU32[0] ?? 1;

    this.#detentAmp.set(w.detentAmp);
    this.#detentDecay.set(w.detentDecay);
    this.#detentPanL.set(w.detentPanL);
    this.#detentPanR.set(w.detentPanR);
    this.#detentPhaseA.set(w.detentPhaseA);
    this.#detentPhaseB.set(w.detentPhaseB);
    this.#detentFreqA.set(w.detentFreqA);
    this.#detentFreqB.set(w.detentFreqB);
  }

  get sample(): Readonly<TransitMaglevSample> {
    return this.#sample;
  }

  get targets(): Readonly<TransitMaglevTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<TransitMaglevSampleInput> | null | undefined): TransitMaglevTargets {
    mergeTransitMaglevSample(this.#sample, patch);
    this.#targets = computeTransitMaglevTargets(this.#sample);
    if (this.#wasm !== null) {
      this.#syncTargetsToWasm(this.#wasm);
    }
    return this.#targets;
  }

  /** Triggers a crisp harmonic station brake-chime detent (zero-alloc, vacuum-gated). */
  triggerStationDetent(strength = 0.8, pan = 0): void {
    if (!this.#targets.canConduct) return;
    const s = clampFinite(strength, 0.05, 1, 0.8);
    const p = clampFinite(pan, -1, 1, 0);
    const slot = this.#nextDetentSlot;
    this.#nextDetentSlot = (slot + 1) % TRANSIT_MAGLEV_MAX_DETENTS;

    const amp = s * 0.24;
    const decay = Math.exp(-this.#dt / 0.36);
    writeConstantPowerPan(p, this.#targets.monoAudio, this.#panScratch, 0);
    const panL = this.#panScratch[0] ?? Math.SQRT1_2;
    const panR = this.#panScratch[1] ?? Math.SQRT1_2;

    this.#detentAmp[slot] = amp;
    this.#detentDecay[slot] = decay;
    this.#detentPhaseA[slot] = 0;
    this.#detentPhaseB[slot] = 0;
    // Resolved station chime fifth (D4 -> A4).
    this.#detentFreqA[slot] = 293.66;
    this.#detentFreqB[slot] = 440;
    this.#detentPanL[slot] = panL;
    this.#detentPanR[slot] = panR;

    if (this.#wasm !== null) {
      const w = this.#wasm;
      w.detentAmp[slot] = amp;
      w.detentDecay[slot] = decay;
      w.detentPhaseA[slot] = 0;
      w.detentPhaseB[slot] = 0;
      w.detentFreqA[slot] = 293.66;
      w.detentFreqB[slot] = 440;
      w.detentPanL[slot] = panL;
      w.detentPanR[slot] = panR;
    }

    this.#detentCount++;
  }

  reset(): void {
    this.#coilEnv = 0;
    this.#tubeEnv = 0;
    this.#rimEnv = 0;
    this.#brakeEnv = 0;
    this.#gainEnv = 0;
    this.#detentAmp.fill(0);
    this.#tubeBp.reset();
    this.#rimBpL.reset();
    this.#rimBpR.reset();
    this.#peakAbs = 0;

    if (this.#wasm !== null) {
      const sf = this.#wasm.stateF64;
      sf[2] = 0;
      sf[4] = 0;
      sf[5] = 0;
      sf[6] = 0;
      sf[7] = 0;
      sf[11] = 0;
      sf[12] = 0;
      sf[13] = 0;
      sf[17] = 0;
      sf[18] = 0;
      sf[22] = 0;
      sf[23] = 0;
      this.#wasm.detentAmp.fill(0);
    }
    this.#wasmMutated = false;
    this.#tsMutated = false;
  }

  stats(): TransitMaglevStats {
    if (this.#wasm !== null && this.#wasmMutated) {
      const w = this.#wasm;
      const sf = w.stateF64;
      let activeDetents = 0;
      for (let i = 0; i < TRANSIT_MAGLEV_MAX_DETENTS; i++) {
        if ((w.detentAmp[i] ?? 0) > SILENT_ENV_EPS) activeDetents++;
      }
      return {
        blocks: this.#blocks,
        activeDetents,
        detentCount: this.#detentCount,
        coilEnv: sf[2] ?? 0,
        tubeEnv: sf[4] ?? 0,
        rimEnv: sf[5] ?? 0,
        peakAbs: sf[11] ?? 0,
      };
    }

    let activeDetents = 0;
    for (let i = 0; i < TRANSIT_MAGLEV_MAX_DETENTS; i++) {
      if ((this.#detentAmp[i] ?? 0) > SILENT_ENV_EPS) activeDetents++;
    }
    return {
      blocks: this.#blocks,
      activeDetents,
      detentCount: this.#detentCount,
      coilEnv: this.#coilEnv,
      tubeEnv: this.#tubeEnv,
      rimEnv: this.#rimEnv,
      peakAbs: this.#peakAbs,
    };
  }

  renderBlock(outL: Float32Array, outR?: Float32Array | null): void {
    const n = outR ? Math.min(outL.length, outR.length) : outL.length;
    if (n <= 0) return;
    this.#blocks++;

    const t = this.#targets;
    const w = !this.#forceTs && isMaglevTransitWasmAvailable() ? this.#wasm : null;
    if (w !== null) {
      if (this.#tsMutated) {
        this.#pushTsStateToWasm(w);
        this.#tsMutated = false;
      }
      w.flagsI32[2] = t.monoAudio || !outR ? 1 : 0;

      if (n <= MAGLEV_TRANSIT_MAX_WASM_BLOCK) {
        const produced = w.exports.renderBlock(n);
        if (produced === 0) {
          outL.fill(0, 0, n);
          if (outR) outR.fill(0, 0, n);
        } else if (n === 128 && outL.length === 128 && (!outR || outR.length === 128)) {
          outL.set(w.outL128);
          if (outR) outR.set(w.outR128);
        } else {
          const wL = w.outL;
          const wR = w.outR;
          for (let i = 0; i < n; i++) {
            outL[i] = wL[i] ?? 0;
            if (outR) outR[i] = wR[i] ?? 0;
          }
        }
      } else {
        const wL = w.outL;
        const wR = w.outR;
        let offset = 0;
        while (offset < n) {
          const chunk = Math.min(MAGLEV_TRANSIT_MAX_WASM_BLOCK, n - offset);
          const produced = w.exports.renderBlock(chunk);
          if (produced === 0) {
            outL.fill(0, offset, offset + chunk);
            if (outR) outR.fill(0, offset, offset + chunk);
          } else {
            for (let i = 0; i < chunk; i++) {
              outL[offset + i] = wL[i] ?? 0;
              if (outR) outR[offset + i] = wR[i] ?? 0;
            }
          }
          offset += chunk;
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
    if (!t.canConduct) {
      this.#detentAmp.fill(0);
    }

    let activeDetents = 0;
    for (let k = 0; k < TRANSIT_MAGLEV_MAX_DETENTS; k++) {
      if ((this.#detentAmp[k] ?? 0) > SILENT_ENV_EPS) activeDetents++;
    }

    // Exact 0.0000 silent fast-path when stationary or unpressurized in exterior vacuum.
    if (
      !t.active &&
      activeDetents === 0 &&
      this.#coilEnv <= SILENT_ENV_EPS &&
      this.#tubeEnv <= SILENT_ENV_EPS &&
      this.#rimEnv <= SILENT_ENV_EPS &&
      this.#brakeEnv <= SILENT_ENV_EPS
    ) {
      this.#coilEnv = 0;
      this.#tubeEnv = 0;
      this.#rimEnv = 0;
      this.#brakeEnv = 0;
      this.#gainEnv = 0;
      for (let i = 0; i < n; i++) {
        outL[i] = 0;
        if (outR) outR[i] = 0;
      }
      return;
    }

    const alpha = this.#smoothAlpha;
    const dt = this.#dt;
    const mono = t.monoAudio || !outR;
    const bulkheadRate = t.reducedMotion ? t.bulkheadRateHz * 0.45 : t.bulkheadRateHz;
    const targetCoil = t.active ? t.coilHum : 0;
    const targetTube = t.active ? t.tubeWhoosh : 0;
    const targetRim = t.active ? t.rimWindShear : 0;
    const targetBrake = t.active ? t.brakeWhine : 0;
    const targetGain = t.active ? t.masterGain : 0;

    let peak = this.#peakAbs;

    for (let i = 0; i < n; i++) {
      this.#coilEnv += (targetCoil - this.#coilEnv) * alpha;
      this.#coilHzEnv += (t.coilHz - this.#coilHzEnv) * alpha;
      this.#tubeEnv += (targetTube - this.#tubeEnv) * alpha;
      this.#rimEnv += (targetRim - this.#rimEnv) * alpha;
      this.#brakeEnv += (targetBrake - this.#brakeEnv) * alpha;
      this.#gainEnv += (targetGain - this.#gainEnv) * alpha;

      let l = 0;
      let r = 0;

      // 1. Velocity-coupled sub-bass magnetic levitation coil hum (fundamental + 3rd harmonic).
      if (this.#coilEnv > SILENT_ENV_EPS) {
        this.#coilPhase = (this.#coilPhase + this.#coilHzEnv * dt) % 1;
        const hum =
          (0.74 * Math.sin(this.#coilPhase * TWO_PI) +
            0.26 * Math.sin(((this.#coilPhase * 3) % 1) * TWO_PI)) *
          0.16 *
          this.#coilEnv;
        l += hum;
        r += hum;
      }

      // 2. Under-floor tube tunnel resonance with periodic bulkhead pass-by whoosh.
      if (this.#tubeEnv > SILENT_ENV_EPS) {
        this.#bulkheadPhase = (this.#bulkheadPhase + bulkheadRate * dt) % 1;
        const passBy = 0.65 + 0.35 * Math.sin(this.#bulkheadPhase * TWO_PI);
        const tubeNoise = this.#tubeBp.stepBand(this.#rng.next()) * passBy * 0.22 * this.#tubeEnv;
        l += tubeNoise * 1.03;
        r += tubeNoise * 0.97;
      }

      // 3. Open rim-wall high-speed aerodynamic wind shear (strictly 0 in vacuum).
      if (this.#rimEnv > SILENT_ENV_EPS) {
        const wL = this.#rimBpL.stepBand(this.#rng.next());
        const wR = this.#rimBpR.stepBand(this.#rng.next());
        const g = 0.2 * this.#rimEnv;
        l += wL * g;
        r += wR * g;
      }

      // 4. Regenerative braking coil deceleration whine.
      if (this.#brakeEnv > SILENT_ENV_EPS) {
        const brakeHz = this.#coilHzEnv * 2.5 + 140;
        this.#brakePhase = (this.#brakePhase + brakeHz * dt) % 1;
        const whine = Math.sin(this.#brakePhase * TWO_PI) * 0.08 * this.#brakeEnv;
        l += whine;
        r += whine;
      }

      // 5. Fixed 4-voice station brake-chime detents.
      for (let k = 0; k < TRANSIT_MAGLEV_MAX_DETENTS; k++) {
        const amp = this.#detentAmp[k] ?? 0;
        if (amp <= SILENT_ENV_EPS) {
          this.#detentAmp[k] = 0;
          continue;
        }
        const pa = ((this.#detentPhaseA[k] ?? 0) + (this.#detentFreqA[k] ?? 293.66) * dt) % 1;
        const pb = ((this.#detentPhaseB[k] ?? 0) + (this.#detentFreqB[k] ?? 440) * dt) % 1;
        this.#detentPhaseA[k] = pa;
        this.#detentPhaseB[k] = pb;
        const chime = (0.6 * Math.sin(pa * TWO_PI) + 0.4 * Math.sin(pb * TWO_PI)) * amp;
        l += chime * (this.#detentPanL[k] ?? Math.SQRT1_2);
        r += chime * (this.#detentPanR[k] ?? Math.SQRT1_2);
        this.#detentAmp[k] = amp * (this.#detentDecay[k] ?? 0.999);
      }

      const master = Math.max(this.#gainEnv, activeDetents > 0 ? t.masterGain : 0);
      const finalL = flushDenormal(softClip(l * master));
      const finalR = flushDenormal(softClip(r * master));

      if (mono) {
        const m = flushDenormal(0.5 * (finalL + finalR));
        outL[i] = m;
        if (outR) outR[i] = m;
        const am = Math.abs(m);
        if (am > peak) peak = am;
      } else {
        outL[i] = finalL;
        if (outR) outR[i] = finalR;
        const a = Math.max(Math.abs(finalL), Math.abs(finalR));
        if (a > peak) peak = a;
      }
    }

    this.#peakAbs = peak;
    if (!t.active) {
      if (this.#coilEnv <= SILENT_ENV_EPS) this.#coilEnv = 0;
      if (this.#tubeEnv <= SILENT_ENV_EPS) this.#tubeEnv = 0;
      if (this.#rimEnv <= SILENT_ENV_EPS) this.#rimEnv = 0;
      if (this.#brakeEnv <= SILENT_ENV_EPS) this.#brakeEnv = 0;
    }
    this.#tubeBp.flush();
    this.#rimBpL.flush();
    this.#rimBpR.flush();
  }
}
