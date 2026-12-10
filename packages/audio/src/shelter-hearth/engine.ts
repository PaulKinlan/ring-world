// Zero-allocation procedural DSP engine for `ShelterHearthProcessor`
// (`arcward-shelter-hearth`, 23rd registered AudioWorkletProcessor, M5 Modular Shelter Interior).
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
  computeShelterHearthTargets,
  emptyShelterHearthSample,
  mergeShelterHearthSample,
  SHELTER_HEARTH_MAX_EMBERS,
  type ShelterHearthSample,
  type ShelterHearthSampleInput,
  type ShelterHearthStats,
  type ShelterHearthTargets,
  sanitizeShelterHearthSample,
} from './types.ts';
import {
  createShelterHearthWasmRuntime,
  isShelterHearthWasmAvailable,
  SHELTER_HEARTH_MAX_WASM_BLOCK,
  type ShelterHearthWasmRuntime,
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
 * 1) Crackling timber hearth embers (fixed 6-voice pool + warm LP ember glow)
 * 2) Muffled exterior wind & rain drumming through shelter roof/walls (enclosure-coupled LP)
 * 3) Slow structural timber/composite/stone settling creaks
 * 4) Gentle harmonic-fifth beacon lantern resonance
 */
export class ShelterHearthEngine {
  readonly #sr: number;
  readonly #dt: number;
  readonly #smoothAlpha: number;
  readonly #sample: ShelterHearthSample;
  #targets: ShelterHearthTargets;

  readonly #rng: XorShift32;
  readonly #emberLp = new TptSvf();
  readonly #stormLpL = new TptSvf();
  readonly #stormLpR = new TptSvf();
  readonly #creakBp = new TptSvf();
  readonly #panScratch = new Float32Array(2);

  // Fixed 6-voice ember-pop SoA pool (0 heap allocations in renderBlock).
  readonly #emberAmp = new Float32Array(SHELTER_HEARTH_MAX_EMBERS);
  readonly #emberDecay = new Float32Array(SHELTER_HEARTH_MAX_EMBERS);
  readonly #emberPhase = new Float32Array(SHELTER_HEARTH_MAX_EMBERS);
  readonly #emberFreq = new Float32Array(SHELTER_HEARTH_MAX_EMBERS);
  readonly #emberPanL = new Float32Array(SHELTER_HEARTH_MAX_EMBERS);
  readonly #emberPanR = new Float32Array(SHELTER_HEARTH_MAX_EMBERS);
  #nextEmberSlot = 0;

  #emberEnv = 0;
  #stormEnv = 0;
  #creakEnv = 0;
  #beaconEnv = 0;
  #gainEnv = 0;
  #lastCutoffHz = 260;

  #hearthPhaseA = 0;
  #hearthPhaseB = 0;
  #creakLfoPhase = 0;
  #beaconPhaseA = 0;
  #beaconPhaseB = 0;
  #beaconLfoPhase = 0;

  #blocks = 0;
  #emberCount = 0;
  #peakAbs = 0;

  readonly #forceTs: boolean;
  readonly #wasm: ShelterHearthWasmRuntime | null;
  #wasmMutated = false;
  #tsMutated = false;

  constructor(
    sampleRate: number,
    initialSample?: Readonly<ShelterHearthSampleInput>,
    options?: { readonly forceTs?: boolean },
  ) {
    this.#sr = safeSampleRate(sampleRate);
    this.#dt = 1 / this.#sr;
    this.#smoothAlpha = 1 - Math.exp(-this.#dt / SMOOTH_TAU_S);
    this.#sample = sanitizeShelterHearthSample(initialSample, emptyShelterHearthSample());
    this.#targets = computeShelterHearthTargets(this.#sample);
    this.#rng = new XorShift32(this.#sample.seed);
    this.#emberLp.set(240, 0.8, this.#sr);
    this.#lastCutoffHz = this.#targets.stormCutoffHz;
    this.#stormLpL.set(this.#lastCutoffHz, 0.72, this.#sr);
    this.#stormLpR.set(this.#lastCutoffHz * 0.94, 0.72, this.#sr);
    this.#creakBp.set(290, 4.2, this.#sr);

    this.#forceTs = options?.forceTs === true;
    this.#wasm = this.#forceTs ? null : createShelterHearthWasmRuntime();
    if (this.#wasm !== null) {
      this.#pushTsStateToWasm(this.#wasm);
    }
  }

  #syncTargetsToWasm(w: ShelterHearthWasmRuntime): void {
    const t = this.#targets;
    const tf = w.targetF64;
    const hearthHzA = 96 + 18 * this.#sample.hearthWarmth;
    tf[0] = t.active ? t.emberBed : 0;
    tf[1] = t.active ? t.muffledStorm : 0;
    tf[2] = t.active ? t.structureCreak : 0;
    tf[3] = t.active ? t.beaconResonance : 0;
    tf[4] = t.active ? t.masterGain : 0;
    tf[5] = t.masterGain;
    tf[6] = hearthHzA;
    tf[7] = hearthHzA * 1.498;
    tf[8] = t.reducedMotion ? 0.45 : 1;
    w.flagsI32[0] = t.active ? 1 : 0;
  }

  #pushTsStateToWasm(w: ShelterHearthWasmRuntime): void {
    const sf = w.stateF64;
    sf[0] = this.#dt;
    sf[1] = this.#smoothAlpha;
    sf[2] = this.#emberEnv;
    sf[3] = this.#stormEnv;
    sf[4] = this.#creakEnv;
    sf[5] = this.#beaconEnv;
    sf[6] = this.#gainEnv;
    sf[7] = this.#hearthPhaseA;
    sf[8] = this.#hearthPhaseB;
    sf[9] = this.#creakLfoPhase;
    sf[10] = this.#beaconPhaseA;
    sf[11] = this.#beaconPhaseB;
    sf[12] = this.#beaconLfoPhase;
    sf[13] = this.#peakAbs;

    sf[14] = this.#emberLp.ic1;
    sf[15] = this.#emberLp.ic2;
    sf[16] = this.#emberLp.a1;
    sf[17] = this.#emberLp.a2;
    sf[18] = this.#emberLp.a3;

    sf[19] = this.#stormLpL.ic1;
    sf[20] = this.#stormLpL.ic2;
    sf[21] = this.#stormLpL.a1;
    sf[22] = this.#stormLpL.a2;
    sf[23] = this.#stormLpL.a3;

    sf[24] = this.#stormLpR.ic1;
    sf[25] = this.#stormLpR.ic2;
    sf[26] = this.#stormLpR.a1;
    sf[27] = this.#stormLpR.a2;
    sf[28] = this.#stormLpR.a3;

    sf[29] = this.#creakBp.ic1;
    sf[30] = this.#creakBp.ic2;
    sf[31] = this.#creakBp.a1;
    sf[32] = this.#creakBp.a2;
    sf[33] = this.#creakBp.a3;

    w.rngU32[0] = this.#rng.rng;

    w.emberAmp.set(this.#emberAmp);
    w.emberDecay.set(this.#emberDecay);
    w.emberPhase.set(this.#emberPhase);
    w.emberFreq.set(this.#emberFreq);
    w.emberPanL.set(this.#emberPanL);
    w.emberPanR.set(this.#emberPanR);

    this.#syncTargetsToWasm(w);
  }

  #pullWasmStateToTs(w: ShelterHearthWasmRuntime): void {
    const sf = w.stateF64;
    this.#emberEnv = sf[2] ?? 0;
    this.#stormEnv = sf[3] ?? 0;
    this.#creakEnv = sf[4] ?? 0;
    this.#beaconEnv = sf[5] ?? 0;
    this.#gainEnv = sf[6] ?? 0;
    this.#hearthPhaseA = sf[7] ?? 0;
    this.#hearthPhaseB = sf[8] ?? 0;
    this.#creakLfoPhase = sf[9] ?? 0;
    this.#beaconPhaseA = sf[10] ?? 0;
    this.#beaconPhaseB = sf[11] ?? 0;
    this.#beaconLfoPhase = sf[12] ?? 0;
    this.#peakAbs = sf[13] ?? 0;

    this.#emberLp.ic1 = sf[14] ?? 0;
    this.#emberLp.ic2 = sf[15] ?? 0;
    this.#stormLpL.ic1 = sf[19] ?? 0;
    this.#stormLpL.ic2 = sf[20] ?? 0;
    this.#stormLpR.ic1 = sf[24] ?? 0;
    this.#stormLpR.ic2 = sf[25] ?? 0;
    this.#creakBp.ic1 = sf[29] ?? 0;
    this.#creakBp.ic2 = sf[30] ?? 0;

    this.#rng.rng = w.rngU32[0] ?? 1;

    this.#emberAmp.set(w.emberAmp);
    this.#emberDecay.set(w.emberDecay);
    this.#emberPhase.set(w.emberPhase);
    this.#emberFreq.set(w.emberFreq);
    this.#emberPanL.set(w.emberPanL);
    this.#emberPanR.set(w.emberPanR);
  }

  #nextRng(): number {
    const w = !this.#forceTs && isShelterHearthWasmAvailable() ? this.#wasm : null;
    if (w !== null) {
      if (this.#tsMutated) {
        this.#pushTsStateToWasm(w);
        this.#tsMutated = false;
      }
      const rngU32 = w.rngU32;
      let x = rngU32[0] ?? 1;
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      const next = x >>> 0;
      rngU32[0] = next;
      this.#wasmMutated = true;
      return next / 2147483648 - 1;
    }
    if (this.#wasm !== null && this.#wasmMutated) {
      this.#pullWasmStateToTs(this.#wasm);
      this.#wasmMutated = false;
    }
    this.#tsMutated = true;
    return this.#rng.next();
  }

  get sample(): Readonly<ShelterHearthSample> {
    return this.#sample;
  }

  get targets(): Readonly<ShelterHearthTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<ShelterHearthSampleInput> | null | undefined): ShelterHearthTargets {
    mergeShelterHearthSample(this.#sample, patch);
    this.#targets = computeShelterHearthTargets(this.#sample);
    if (this.#wasm !== null) {
      this.#syncTargetsToWasm(this.#wasm);
    }
    return this.#targets;
  }

  /** Queues a crisp hearth ember pop into the fixed 6-voice zero-alloc pool. */
  triggerEmberPop(strength = 0.72, pan = 0): void {
    const s = clampFinite(strength, 0.05, 1, 0.72);
    const p = clampFinite(pan, -1, 1, 0);
    const slot = this.#nextEmberSlot;
    this.#nextEmberSlot = (slot + 1) % SHELTER_HEARTH_MAX_EMBERS;

    const u1 = (this.#nextRng() + 1) * 0.5;
    const u2 = (this.#nextRng() + 1) * 0.5;
    const amp = s * 0.24;
    // 6–22 ms exponential decay per ember snap.
    const decayS = 0.006 + u1 * 0.016;
    const decay = Math.exp(-this.#dt / decayS);
    const freq = 1_450 + u2 * 2_750;
    writeConstantPowerPan(p, this.#targets.monoAudio, this.#panScratch, 0);
    const panL = this.#panScratch[0] ?? Math.SQRT1_2;
    const panR = this.#panScratch[1] ?? Math.SQRT1_2;

    const w = !this.#forceTs && isShelterHearthWasmAvailable() ? this.#wasm : null;
    if (w !== null) {
      w.emberAmp[slot] = amp;
      w.emberDecay[slot] = decay;
      w.emberPhase[slot] = 0;
      w.emberFreq[slot] = freq;
      w.emberPanL[slot] = panL;
      w.emberPanR[slot] = panR;
      this.#wasmMutated = true;
    } else {
      this.#emberAmp[slot] = amp;
      this.#emberDecay[slot] = decay;
      this.#emberPhase[slot] = 0;
      this.#emberFreq[slot] = freq;
      this.#emberPanL[slot] = panL;
      this.#emberPanR[slot] = panR;
      this.#tsMutated = true;
    }
    this.#emberCount++;
  }

  reset(): void {
    this.#emberEnv = 0;
    this.#stormEnv = 0;
    this.#creakEnv = 0;
    this.#beaconEnv = 0;
    this.#gainEnv = 0;
    this.#emberAmp.fill(0);
    this.#emberLp.reset();
    this.#stormLpL.reset();
    this.#stormLpR.reset();
    this.#creakBp.reset();
    this.#peakAbs = 0;

    if (this.#wasm !== null) {
      const sf = this.#wasm.stateF64;
      sf[2] = 0;
      sf[3] = 0;
      sf[4] = 0;
      sf[5] = 0;
      sf[6] = 0;
      sf[13] = 0;
      sf[14] = 0;
      sf[15] = 0;
      sf[19] = 0;
      sf[20] = 0;
      sf[24] = 0;
      sf[25] = 0;
      sf[29] = 0;
      sf[30] = 0;
      this.#wasm.emberAmp.fill(0);
    }
    this.#wasmMutated = false;
    this.#tsMutated = false;
  }

  stats(): ShelterHearthStats {
    if (this.#wasm !== null && this.#wasmMutated) {
      const w = this.#wasm;
      const sf = w.stateF64;
      let activeEmbers = 0;
      for (let i = 0; i < SHELTER_HEARTH_MAX_EMBERS; i++) {
        if ((w.emberAmp[i] ?? 0) > SILENT_ENV_EPS) activeEmbers++;
      }
      return {
        blocks: this.#blocks,
        activeEmbers,
        emberCount: this.#emberCount,
        emberEnv: sf[2] ?? 0,
        stormEnv: sf[3] ?? 0,
        creakEnv: sf[4] ?? 0,
        beaconEnv: sf[5] ?? 0,
        peakAbs: sf[13] ?? 0,
      };
    }

    let activeEmbers = 0;
    for (let i = 0; i < SHELTER_HEARTH_MAX_EMBERS; i++) {
      if ((this.#emberAmp[i] ?? 0) > SILENT_ENV_EPS) activeEmbers++;
    }
    return {
      blocks: this.#blocks,
      activeEmbers,
      emberCount: this.#emberCount,
      emberEnv: this.#emberEnv,
      stormEnv: this.#stormEnv,
      creakEnv: this.#creakEnv,
      beaconEnv: this.#beaconEnv,
      peakAbs: this.#peakAbs,
    };
  }

  renderBlock(outL: Float32Array, outR?: Float32Array | null): void {
    const n = outR ? Math.min(outL.length, outR.length) : outL.length;
    if (n <= 0) return;
    this.#blocks++;

    const t = this.#targets;
    const w = !this.#forceTs && isShelterHearthWasmAvailable() ? this.#wasm : null;

    if (w !== null) {
      if (this.#tsMutated) {
        this.#pushTsStateToWasm(w);
        this.#tsMutated = false;
      }

      const ampArr = w.emberAmp;
      let activeEmbers = 0;
      for (let k = 0; k < SHELTER_HEARTH_MAX_EMBERS; k++) {
        if ((ampArr[k] ?? 0) > SILENT_ENV_EPS) activeEmbers++;
      }

      const sf = w.stateF64;
      if (
        !t.active &&
        activeEmbers === 0 &&
        (sf[2] ?? 0) <= SILENT_ENV_EPS &&
        (sf[3] ?? 0) <= SILENT_ENV_EPS &&
        (sf[4] ?? 0) <= SILENT_ENV_EPS &&
        (sf[5] ?? 0) <= SILENT_ENV_EPS
      ) {
        sf[2] = 0;
        sf[3] = 0;
        sf[4] = 0;
        sf[5] = 0;
        sf[6] = 0;
        outL.fill(0, 0, n);
        if (outR) outR.fill(0, 0, n);
        this.#wasmMutated = true;
        return;
      }

      if (Math.abs(t.stormCutoffHz - this.#lastCutoffHz) > 2) {
        this.#lastCutoffHz = t.stormCutoffHz;
        this.#stormLpL.set(t.stormCutoffHz, 0.72, this.#sr);
        this.#stormLpR.set(Math.max(90, t.stormCutoffHz * 0.94), 0.72, this.#sr);
        sf[21] = this.#stormLpL.a1;
        sf[22] = this.#stormLpL.a2;
        sf[23] = this.#stormLpL.a3;
        sf[26] = this.#stormLpR.a1;
        sf[27] = this.#stormLpR.a2;
        sf[28] = this.#stormLpR.a3;
      }

      const dt = this.#dt;
      const mono = t.monoAudio || !outR;
      const rateScale = t.reducedMotion ? 0.45 : 1;

      if (t.active && t.emberBed > 0.05) {
        const popProb = t.emberBed * 2.8 * rateScale * (n * dt);
        const u = (this.#nextRng() + 1) * 0.5;
        if (u < popProb) {
          const pan = this.#nextRng() * 0.45;
          const strength = 0.35 + 0.55 * ((this.#nextRng() + 1) * 0.5) * t.emberBed;
          this.triggerEmberPop(strength, pan);
        }
      }

      w.flagsI32[1] = mono ? 1 : 0;
      w.flagsI32[2] = activeEmbers;

      if (n <= SHELTER_HEARTH_MAX_WASM_BLOCK) {
        w.exports.renderBlock(n);
        if (n === 128 && outL.length === 128 && (!outR || outR.length === 128)) {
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
          const chunk = Math.min(SHELTER_HEARTH_MAX_WASM_BLOCK, n - offset);
          w.exports.renderBlock(chunk);
          for (let i = 0; i < chunk; i++) {
            outL[offset + i] = wL[i] ?? 0;
            if (outR) outR[offset + i] = wR[i] ?? 0;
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
    let activeEmbers = 0;
    for (let k = 0; k < SHELTER_HEARTH_MAX_EMBERS; k++) {
      if ((this.#emberAmp[k] ?? 0) > SILENT_ENV_EPS) activeEmbers++;
    }

    // Exact 0.0000 silent fast-path when outdoors, airless unpressurized, wrecked, submerged, or Option B glass.
    if (
      !t.active &&
      activeEmbers === 0 &&
      this.#emberEnv <= SILENT_ENV_EPS &&
      this.#stormEnv <= SILENT_ENV_EPS &&
      this.#creakEnv <= SILENT_ENV_EPS &&
      this.#beaconEnv <= SILENT_ENV_EPS
    ) {
      this.#emberEnv = 0;
      this.#stormEnv = 0;
      this.#creakEnv = 0;
      this.#beaconEnv = 0;
      this.#gainEnv = 0;
      for (let i = 0; i < n; i++) {
        outL[i] = 0;
        if (outR) outR[i] = 0;
      }
      return;
    }

    // Update enclosure-coupled storm LP cutoff smoothly once per block when changed.
    if (Math.abs(t.stormCutoffHz - this.#lastCutoffHz) > 2) {
      this.#lastCutoffHz = t.stormCutoffHz;
      this.#stormLpL.set(t.stormCutoffHz, 0.72, this.#sr);
      this.#stormLpR.set(Math.max(90, t.stormCutoffHz * 0.94), 0.72, this.#sr);
    }

    const alpha = this.#smoothAlpha;
    const dt = this.#dt;
    const mono = t.monoAudio || !outR;
    const rateScale = t.reducedMotion ? 0.45 : 1;

    // Stochastic ember pop spawn probability per block (~2.8 Hz at full hearth warmth).
    if (t.active && t.emberBed > 0.05) {
      const popProb = t.emberBed * 2.8 * rateScale * (n * dt);
      const u = (this.#rng.next() + 1) * 0.5;
      if (u < popProb) {
        const pan = this.#rng.next() * 0.45;
        const strength = 0.35 + 0.55 * ((this.#rng.next() + 1) * 0.5) * t.emberBed;
        this.triggerEmberPop(strength, pan);
      }
    }

    const hearthHzA = 96 + 18 * this.#sample.hearthWarmth;
    const hearthHzB = hearthHzA * 1.498;
    const beaconHzA = 196;
    const beaconHzB = 293.66;

    const targetEmber = t.active ? t.emberBed : 0;
    const targetStorm = t.active ? t.muffledStorm : 0;
    const targetCreak = t.active ? t.structureCreak : 0;
    const targetBeacon = t.active ? t.beaconResonance : 0;
    const targetGain = t.active ? t.masterGain : 0;

    let peak = this.#peakAbs;

    for (let i = 0; i < n; i++) {
      this.#emberEnv += (targetEmber - this.#emberEnv) * alpha;
      this.#stormEnv += (targetStorm - this.#stormEnv) * alpha;
      this.#creakEnv += (targetCreak - this.#creakEnv) * alpha;
      this.#beaconEnv += (targetBeacon - this.#beaconEnv) * alpha;
      this.#gainEnv += (targetGain - this.#gainEnv) * alpha;

      let l = 0;
      let r = 0;

      // 1. Warm hearth ember glow bed.
      if (this.#emberEnv > SILENT_ENV_EPS) {
        this.#hearthPhaseA = (this.#hearthPhaseA + hearthHzA * dt) % 1;
        this.#hearthPhaseB = (this.#hearthPhaseB + hearthHzB * dt) % 1;
        const warmTone =
          0.55 * Math.sin(this.#hearthPhaseA * TWO_PI) +
          0.25 * Math.sin(this.#hearthPhaseB * TWO_PI);
        const emberNoise = this.#emberLp.stepLow(this.#rng.next()) * 0.24;
        const hearth = (warmTone * 0.075 + emberNoise) * this.#emberEnv;
        l += hearth * 1.02;
        r += hearth * 0.98;
      }

      // 2. Fixed 6-voice hearth ember snaps.
      for (let k = 0; k < SHELTER_HEARTH_MAX_EMBERS; k++) {
        const amp = this.#emberAmp[k] ?? 0;
        if (amp <= SILENT_ENV_EPS) {
          this.#emberAmp[k] = 0;
          continue;
        }
        const ph = ((this.#emberPhase[k] ?? 0) + (this.#emberFreq[k] ?? 2000) * dt) % 1;
        this.#emberPhase[k] = ph;
        const snap = (Math.sin(ph * TWO_PI) * 0.55 + this.#rng.next() * 0.45) * amp;
        l += snap * (this.#emberPanL[k] ?? Math.SQRT1_2);
        r += snap * (this.#emberPanR[k] ?? Math.SQRT1_2);
        this.#emberAmp[k] = amp * (this.#emberDecay[k] ?? 0.99);
      }

      // 3. Muffled exterior storm/wind/rain drumming softly through shelter roof/walls.
      if (this.#stormEnv > SILENT_ENV_EPS) {
        const wL = this.#stormLpL.stepLow(this.#rng.next());
        const wR = this.#stormLpR.stepLow(this.#rng.next());
        const g = this.#stormEnv * 0.22;
        l += wL * g;
        r += wR * g;
      }

      // 4. Slow structural timber/composite settling creaks.
      if (this.#creakEnv > SILENT_ENV_EPS) {
        this.#creakLfoPhase = (this.#creakLfoPhase + 0.17 * rateScale * dt) % 1;
        const pulse = Math.max(0, Math.sin(this.#creakLfoPhase * TWO_PI) - 0.72) / 0.28;
        if (pulse > 1e-4) {
          const creak = this.#creakBp.stepBand(this.#rng.next()) * pulse * pulse * this.#creakEnv;
          l += creak * 0.14;
          r += creak * 0.1;
        }
      }

      // 5. Warm shelter beacon lantern fifth resonance.
      if (this.#beaconEnv > SILENT_ENV_EPS) {
        this.#beaconPhaseA = (this.#beaconPhaseA + beaconHzA * dt) % 1;
        this.#beaconPhaseB = (this.#beaconPhaseB + beaconHzB * dt) % 1;
        this.#beaconLfoPhase = (this.#beaconLfoPhase + 0.12 * rateScale * dt) % 1;
        const breathe = 0.72 + 0.28 * Math.sin(this.#beaconLfoPhase * TWO_PI);
        const hum =
          (0.62 * Math.sin(this.#beaconPhaseA * TWO_PI) +
            0.38 * Math.sin(this.#beaconPhaseB * TWO_PI)) *
          0.055 *
          breathe *
          this.#beaconEnv;
        l += hum;
        r += hum;
      }

      const master = Math.max(this.#gainEnv, activeEmbers > 0 ? t.masterGain : 0);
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
      if (this.#emberEnv <= SILENT_ENV_EPS) this.#emberEnv = 0;
      if (this.#stormEnv <= SILENT_ENV_EPS) this.#stormEnv = 0;
      if (this.#creakEnv <= SILENT_ENV_EPS) this.#creakEnv = 0;
      if (this.#beaconEnv <= SILENT_ENV_EPS) this.#beaconEnv = 0;
    }
    this.#emberLp.flush();
    this.#stormLpL.flush();
    this.#stormLpR.flush();
    this.#creakBp.flush();
  }
}
