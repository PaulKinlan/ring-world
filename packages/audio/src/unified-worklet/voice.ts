// Pure-CPU, zero-allocation multi-voice DSP mixer running inside `UnifiedMixerProcessor`
// (and directly testable in Node). Combines continuous wind + harmonic ambient pad + spatial
// water/surf beds with a SoA voice-budgeted cue pool (`32` low / `64` high) featuring
// deterministic priority/energy voice stealing and a C1 soft-knee master limiter.
import { airDensityScale } from '../ambience/params.ts';
import {
  createScratchVoiceTrigger,
  cueVoiceKindToCode,
  emptyUnifiedMixerParams,
  isUnifiedQualityTier,
  sanitizeUnifiedMixerParams,
  sanitizeUnifiedVoiceTriggerInto,
  UNIFIED_VOICE_BUDGETS,
  type UnifiedMixerParams,
  type UnifiedQualityTier,
  type UnifiedVoiceTrigger,
} from './types.ts';
import {
  createUnifiedWorkletWasmRuntime,
  isUnifiedWorkletWasmAvailable,
  UNIFIED_WORKLET_MAX_WASM_BLOCK,
  type UnifiedWorkletWasmRuntime,
} from './wasm/index.ts';

const TWO_PI = Math.PI * 2;
const MAX_POOL_CAPACITY = UNIFIED_VOICE_BUDGETS.high; // 64
const DENORMAL_FLOOR = 1e-18;
const SOFT_KNEE = 0.72;
const PEAK_CEILING = 0.94;
const KNEE_RANGE = PEAK_CEILING - SOFT_KNEE;

function sanitizeSample(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return x > -DENORMAL_FLOOR && x < DENORMAL_FLOOR ? 0 : x;
}

/** C1-continuous monotonic soft-knee limiter bounding output strictly below `PEAK_CEILING`. */
function softLimit(x: number): number {
  const s = sanitizeSample(x);
  const abs = s < 0 ? -s : s;
  if (abs <= SOFT_KNEE) return s;
  const excess = (abs - SOFT_KNEE) / KNEE_RANGE;
  const limited = SOFT_KNEE + KNEE_RANGE * (excess / (1 + excess));
  return s < 0 ? -limited : limited;
}

function clamp01(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  return Math.min(x, 1);
}

export interface UnifiedMixerOptions {
  readonly sampleRate?: number;
  readonly seed?: number;
  readonly tier?: UnifiedQualityTier;
  readonly initialParams?: Readonly<Partial<UnifiedMixerParams>>;
  readonly forceTs?: boolean;
}

/**
 * Allocation-free multi-bed + polyphonic cue mixer.
 * All per-voice state lives in pre-allocated Structure-of-Arrays typed arrays (`MAX_POOL_CAPACITY = 64`),
 * guaranteeing zero GC pressure on the AudioWorklet render thread.
 */
export class UnifiedMixerDSP {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #fastReleaseMul: number;
  #rng: number;
  #tier: UnifiedQualityTier;
  #maxVoices: number;

  // Target & smoothed parameters.
  #params: UnifiedMixerParams;
  #sMaster: number;
  #sWind: number;
  #sWindGain: number;
  #sAmbientGain: number;
  #sWaterProx: number;
  #sWaterFlow: number;
  #sWaterPan: number;
  #sWaterGain: number;
  #sAirScale: number;
  #sShelter: number;
  #sSubmerged: number;
  #sDuckScale: number;

  // Continuous bed filter & oscillator state.
  #pink0 = 0;
  #pink1 = 0;
  #pink2 = 0;
  #windLpL = 0;
  #windLpR = 0;
  #waterLp = 0;
  #waterBp = 0;
  #gustPhase = 0;
  #padPhaseA = 0;
  #padPhaseB = 0;
  #padBreath = 0;
  readonly #padRootHz: number;

  // Pre-allocated SoA voice pool (64 max slots; active ceiling = `#maxVoices`).
  readonly #vActive = new Uint8Array(MAX_POOL_CAPACITY);
  readonly #vKind = new Uint8Array(MAX_POOL_CAPACITY);
  readonly #vPhase = new Float64Array(MAX_POOL_CAPACITY);
  readonly #vPhase2 = new Float64Array(MAX_POOL_CAPACITY);
  readonly #vFreq = new Float32Array(MAX_POOL_CAPACITY);
  readonly #vEnv = new Float32Array(MAX_POOL_CAPACITY);
  readonly #vDecayMul = new Float32Array(MAX_POOL_CAPACITY);
  readonly #vGainL = new Float32Array(MAX_POOL_CAPACITY);
  readonly #vGainR = new Float32Array(MAX_POOL_CAPACITY);
  readonly #vPriority = new Float32Array(MAX_POOL_CAPACITY);
  readonly #vAge = new Uint32Array(MAX_POOL_CAPACITY);
  readonly #vReleasing = new Uint8Array(MAX_POOL_CAPACITY);

  readonly #scratchTrigger = createScratchVoiceTrigger();
  #activeCount = 0;
  #stolenVoices = 0;
  #peakAbs = 0;

  readonly #forceTs: boolean;
  readonly #wasm: UnifiedWorkletWasmRuntime | null;
  #wasmMutated = false;
  #tsMutated = false;

  constructor(opts: UnifiedMixerOptions = {}) {
    const rawSr = opts.sampleRate ?? 48_000;
    this.#sr = Number.isFinite(rawSr) && rawSr >= 8_000 && rawSr <= 192_000 ? rawSr : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#smoothAlpha = 1 - Math.exp(-1 / (0.02 * this.#sr));
    this.#fastReleaseMul = Math.exp(-1 / (0.008 * this.#sr));

    const seed =
      typeof opts.seed === 'number' && Number.isFinite(opts.seed) ? opts.seed | 0 : 0x9e37_79b9;
    this.#rng = seed === 0 ? 0x6d2b_79f5 : seed >>> 0;
    // Derive subtle ring-seeded ambient pad root in [110, 165] Hz.
    this.#padRootHz = 110 + ((this.#rng & 0xff) / 255) * 55;

    this.#tier = isUnifiedQualityTier(opts.tier) ? opts.tier : 'high';
    this.#maxVoices = UNIFIED_VOICE_BUDGETS[this.#tier];
    this.#params = sanitizeUnifiedMixerParams(opts.initialParams, emptyUnifiedMixerParams());

    this.#sMaster = this.#params.masterGain;
    this.#sWind = this.#params.windStrength;
    this.#sWindGain = this.#params.windGain;
    this.#sAmbientGain = this.#params.ambientGain;
    this.#sWaterProx = this.#params.waterProximity;
    this.#sWaterFlow = this.#params.waterFlow;
    this.#sWaterPan = this.#params.waterPan;
    this.#sWaterGain = this.#params.waterGain;
    this.#sAirScale = this.#targetAirScale();
    this.#sShelter = this.#params.shelter;
    this.#sSubmerged = this.#params.submerged;
    this.#sDuckScale = 1 - 0.72 * this.#params.duck;

    this.#forceTs = opts.forceTs === true;
    this.#wasm = this.#forceTs ? null : createUnifiedWorkletWasmRuntime();
    if (this.#wasm !== null) {
      this.#pushTsStateToWasm(this.#wasm);
    }
  }

  #syncTargetsToWasm(w: UnifiedWorkletWasmRuntime): void {
    const p = this.#params;
    const tf = w.targetF64;
    tf[0] = p.masterGain;
    tf[1] = p.windStrength;
    tf[2] = p.windGain;
    tf[3] = p.ambientGain;
    tf[4] = p.waterProximity;
    tf[5] = p.waterFlow;
    tf[6] = p.waterPan;
    tf[7] = p.waterGain;
    tf[8] = this.#targetAirScale();
    tf[9] = p.shelter;
    tf[10] = p.submerged;
    tf[11] = 1 - 0.72 * p.duck;
    w.ctrlI32[2] = p.mono ? 1 : 0;
  }

  #pushTsStateToWasm(w: UnifiedWorkletWasmRuntime): void {
    const sf = w.stateF64;
    sf[0] = this.#invSr;
    sf[1] = this.#smoothAlpha;
    sf[2] = this.#fastReleaseMul;
    sf[3] = TWO_PI * this.#padRootHz * this.#invSr;
    sf[4] = TWO_PI * this.#padRootHz * 1.4983 * this.#invSr;
    sf[5] = TWO_PI * 0.08 * this.#invSr;
    sf[6] = TWO_PI * 0.14 * this.#invSr;

    sf[7] = this.#sMaster;
    sf[8] = this.#sWind;
    sf[9] = this.#sWindGain;
    sf[10] = this.#sAmbientGain;
    sf[11] = this.#sWaterProx;
    sf[12] = this.#sWaterFlow;
    sf[13] = this.#sWaterPan;
    sf[14] = this.#sWaterGain;
    sf[15] = this.#sAirScale;
    sf[16] = this.#sShelter;
    sf[17] = this.#sSubmerged;
    sf[18] = this.#sDuckScale;

    sf[19] = this.#pink0;
    sf[20] = this.#pink1;
    sf[21] = this.#pink2;
    sf[22] = this.#windLpL;
    sf[23] = this.#windLpR;
    sf[24] = this.#waterLp;
    sf[25] = this.#waterBp;
    sf[26] = this.#gustPhase;
    sf[27] = this.#padPhaseA;
    sf[28] = this.#padPhaseB;
    sf[29] = this.#padBreath;
    sf[30] = this.#peakAbs;

    w.ctrlU32[0] = this.#rng;
    w.ctrlI32[1] = this.#activeCount;

    w.vActive.set(this.#vActive);
    w.vKind.set(this.#vKind);
    w.vReleasing.set(this.#vReleasing);
    w.vPhase.set(this.#vPhase);
    w.vPhase2.set(this.#vPhase2);
    w.vFreq.set(this.#vFreq);
    w.vEnv.set(this.#vEnv);
    w.vDecayMul.set(this.#vDecayMul);
    w.vGainL.set(this.#vGainL);
    w.vGainR.set(this.#vGainR);
    w.vPriority.set(this.#vPriority);
    w.vAge.set(this.#vAge);

    this.#syncTargetsToWasm(w);
  }

  #pullWasmStateToTs(w: UnifiedWorkletWasmRuntime): void {
    const sf = w.stateF64;
    this.#sMaster = sf[7] ?? 0;
    this.#sWind = sf[8] ?? 0;
    this.#sWindGain = sf[9] ?? 0;
    this.#sAmbientGain = sf[10] ?? 0;
    this.#sWaterProx = sf[11] ?? 0;
    this.#sWaterFlow = sf[12] ?? 0;
    this.#sWaterPan = sf[13] ?? 0;
    this.#sWaterGain = sf[14] ?? 0;
    this.#sAirScale = sf[15] ?? 0;
    this.#sShelter = sf[16] ?? 0;
    this.#sSubmerged = sf[17] ?? 0;
    this.#sDuckScale = sf[18] ?? 1;

    this.#pink0 = sf[19] ?? 0;
    this.#pink1 = sf[20] ?? 0;
    this.#pink2 = sf[21] ?? 0;
    this.#windLpL = sf[22] ?? 0;
    this.#windLpR = sf[23] ?? 0;
    this.#waterLp = sf[24] ?? 0;
    this.#waterBp = sf[25] ?? 0;
    this.#gustPhase = sf[26] ?? 0;
    this.#padPhaseA = sf[27] ?? 0;
    this.#padPhaseB = sf[28] ?? 0;
    this.#padBreath = sf[29] ?? 0;
    this.#peakAbs = sf[30] ?? 0;

    this.#rng = w.ctrlU32[0] ?? 1;
    this.#activeCount = w.ctrlI32[1] ?? 0;

    this.#vActive.set(w.vActive);
    this.#vKind.set(w.vKind);
    this.#vReleasing.set(w.vReleasing);
    this.#vPhase.set(w.vPhase);
    this.#vPhase2.set(w.vPhase2);
    this.#vFreq.set(w.vFreq);
    this.#vEnv.set(w.vEnv);
    this.#vDecayMul.set(w.vDecayMul);
    this.#vGainL.set(w.vGainL);
    this.#vGainR.set(w.vGainR);
    this.#vPriority.set(w.vPriority);
    this.#vAge.set(w.vAge);
  }

  get tier(): UnifiedQualityTier {
    return this.#tier;
  }

  get maxVoices(): number {
    return this.#maxVoices;
  }

  get activeVoices(): number {
    return this.#activeCount;
  }

  get stolenVoices(): number {
    return this.#stolenVoices;
  }

  get peakAbs(): number {
    if (this.#wasm !== null && this.#wasmMutated) {
      return this.#wasm.stateF64[30] ?? 0;
    }
    return this.#peakAbs;
  }

  get params(): Readonly<UnifiedMixerParams> {
    return this.#params;
  }

  setParams(patch: Readonly<Partial<UnifiedMixerParams>> | null | undefined): void {
    this.#params = sanitizeUnifiedMixerParams(patch, this.#params);
    if (this.#wasm !== null) {
      this.#syncTargetsToWasm(this.#wasm);
    }
  }

  /** Switches voice budget between `low` (32) and `high` (64), smoothly releasing excess slots. */
  setTier(tier: UnifiedQualityTier): void {
    if (!isUnifiedQualityTier(tier) || tier === this.#tier) return;
    this.#tier = tier;
    this.#maxVoices = UNIFIED_VOICE_BUDGETS[tier];

    const w = !this.#forceTs && isUnifiedWorkletWasmAvailable() ? this.#wasm : null;
    if (w !== null) {
      if (this.#tsMutated) {
        this.#pushTsStateToWasm(w);
        this.#tsMutated = false;
      }
      const vActive = w.vActive;
      const vReleasing = w.vReleasing;
      for (let i = this.#maxVoices; i < MAX_POOL_CAPACITY; i++) {
        if (vActive[i]) {
          vReleasing[i] = 1;
        }
      }
      this.#wasmMutated = true;
      return;
    }

    if (this.#wasm !== null && this.#wasmMutated) {
      this.#pullWasmStateToTs(this.#wasm);
      this.#wasmMutated = false;
    }
    for (let i = this.#maxVoices; i < MAX_POOL_CAPACITY; i++) {
      if (this.#vActive[i]) {
        this.#vReleasing[i] = 1;
      }
    }
    this.#tsMutated = true;
  }

  /** Resets all filter states, voices, and peak telemetry cleanly. */
  reset(): void {
    this.#pink0 = 0;
    this.#pink1 = 0;
    this.#pink2 = 0;
    this.#windLpL = 0;
    this.#windLpR = 0;
    this.#waterLp = 0;
    this.#waterBp = 0;
    this.#vActive.fill(0);
    this.#vReleasing.fill(0);
    this.#activeCount = 0;
    this.#peakAbs = 0;

    if (this.#wasm !== null) {
      const sf = this.#wasm.stateF64;
      sf[19] = 0;
      sf[20] = 0;
      sf[21] = 0;
      sf[22] = 0;
      sf[23] = 0;
      sf[24] = 0;
      sf[25] = 0;
      sf[30] = 0;
      this.#wasm.vActive.fill(0);
      this.#wasm.vReleasing.fill(0);
      this.#wasm.ctrlI32[1] = 0;
    }
    this.#wasmMutated = false;
    this.#tsMutated = false;
  }

  /**
   * Allocates a voice slot within `#maxVoices` using deterministic priority + remaining-energy
   * stealing when full. Returns the assigned slot index, or `-1` if `gain <= 0` or denied.
   */
  triggerVoice(raw: Readonly<Partial<UnifiedVoiceTrigger>>): number {
    const t = sanitizeUnifiedVoiceTriggerInto(raw, this.#scratchTrigger);
    if (t.gain <= 1e-4) return -1;

    const w = !this.#forceTs && isUnifiedWorkletWasmAvailable() ? this.#wasm : null;
    if (w !== null) {
      if (this.#tsMutated) {
        this.#pushTsStateToWasm(w);
        this.#tsMutated = false;
      }
    } else if (this.#wasm !== null && this.#wasmMutated) {
      this.#pullWasmStateToTs(this.#wasm);
      this.#wasmMutated = false;
    }

    const vActive = w ? w.vActive : this.#vActive;
    const vKind = w ? w.vKind : this.#vKind;
    const vPhase = w ? w.vPhase : this.#vPhase;
    const vPhase2 = w ? w.vPhase2 : this.#vPhase2;
    const vFreq = w ? w.vFreq : this.#vFreq;
    const vEnv = w ? w.vEnv : this.#vEnv;
    const vDecayMul = w ? w.vDecayMul : this.#vDecayMul;
    const vGainL = w ? w.vGainL : this.#vGainL;
    const vGainR = w ? w.vGainR : this.#vGainR;
    const vPriority = w ? w.vPriority : this.#vPriority;
    const vAge = w ? w.vAge : this.#vAge;
    const vReleasing = w ? w.vReleasing : this.#vReleasing;

    const cap = this.#maxVoices;
    let slot = -1;

    // Pass 1: find first free slot in [0, cap).
    for (let i = 0; i < cap; i++) {
      if (vActive[i] === 0) {
        slot = i;
        break;
      }
    }

    // Pass 2: voice pool full -> deterministically steal lowest (priority, remainingEnergy),
    // breaking ties by oldest ageSamples. Refuses to steal if every active slot has strictly
    // higher priority than the incoming trigger.
    if (slot === -1) {
      let bestSlot = -1;
      let bestScore = Number.POSITIVE_INFINITY;
      let bestAge = -1;
      for (let i = 0; i < cap; i++) {
        const prio = vPriority[i] ?? 0;
        if (prio > t.priority) continue;
        const energy = (vEnv[i] ?? 0) * (Math.abs(vGainL[i] ?? 0) + Math.abs(vGainR[i] ?? 0));
        // Priority dominates energy (weight 100 vs energy in [0, 2]).
        const score = prio * 100 + energy;
        const age = vAge[i] ?? 0;
        if (score < bestScore - 1e-9 || (Math.abs(score - bestScore) <= 1e-9 && age > bestAge)) {
          bestScore = score;
          bestAge = age;
          bestSlot = i;
        }
      }
      if (bestSlot === -1) return -1;
      slot = bestSlot;
      this.#stolenVoices++;
    } else {
      this.#activeCount++;
    }

    const angle = (t.pan + 1) * (Math.PI * 0.25);
    vActive[slot] = 1;
    vReleasing[slot] = 0;
    vKind[slot] = cueVoiceKindToCode(t.kind);
    vPhase[slot] = 0;
    vPhase2[slot] = 0;
    vFreq[slot] = t.freqHz;
    vEnv[slot] = 1.0;
    vDecayMul[slot] = Math.exp(-4.6 / (t.decayS * this.#sr));
    vGainL[slot] = t.gain * Math.cos(angle);
    vGainR[slot] = t.gain * Math.sin(angle);
    vPriority[slot] = t.priority;
    vAge[slot] = 0;

    if (w !== null) {
      w.ctrlI32[1] = this.#activeCount;
      this.#wasmMutated = true;
    } else {
      this.#tsMutated = true;
    }
    return slot;
  }

  /** Renders `frames` stereo samples into `outL` and `outR` with zero heap allocations. */
  processBlock(outL: Float32Array, outR: Float32Array, frames = outL.length): void {
    const n = Math.min(frames, outL.length, outR.length);
    if (n <= 0) return;

    const w =
      !this.#forceTs && isUnifiedWorkletWasmAvailable() && n <= UNIFIED_WORKLET_MAX_WASM_BLOCK
        ? this.#wasm
        : null;
    if (w !== null) {
      if (this.#tsMutated) {
        this.#pushTsStateToWasm(w);
        this.#tsMutated = false;
      }
      w.ctrlI32[1] = this.#activeCount;
      w.ctrlI32[2] = this.#params.mono ? 1 : 0;
      this.#activeCount = w.exports.processBlock(n);
      if (n === 128 && outL.length === 128 && outR.length === 128) {
        outL.set(w.outL128);
        outR.set(w.outR128);
      } else {
        const wL = w.outL;
        const wR = w.outR;
        for (let i = 0; i < n; i++) {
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

    const alpha = this.#smoothAlpha;
    const invSr = this.#invSr;
    const p = this.#params;
    const targetAir = this.#targetAirScale();
    const targetDuck = 1 - 0.72 * p.duck;
    const mono = p.mono;
    const padIncA = TWO_PI * this.#padRootHz * invSr;
    const padIncB = TWO_PI * this.#padRootHz * 1.4983 * invSr; // warm fifth
    const breathInc = TWO_PI * 0.08 * invSr;
    const gustInc = TWO_PI * 0.14 * invSr;

    let rng = this.#rng;
    let pink0 = this.#pink0;
    let pink1 = this.#pink1;
    let pink2 = this.#pink2;
    let windLpL = this.#windLpL;
    let windLpR = this.#windLpR;
    let waterLp = this.#waterLp;
    let waterBp = this.#waterBp;
    let gustPhase = this.#gustPhase;
    let padPhaseA = this.#padPhaseA;
    let padPhaseB = this.#padPhaseB;
    let padBreath = this.#padBreath;

    let sMaster = this.#sMaster;
    let sWind = this.#sWind;
    let sWindGain = this.#sWindGain;
    let sAmbientGain = this.#sAmbientGain;
    let sWaterProx = this.#sWaterProx;
    let sWaterFlow = this.#sWaterFlow;
    let sWaterPan = this.#sWaterPan;
    let sWaterGain = this.#sWaterGain;
    let sAir = this.#sAirScale;
    let sShelter = this.#sShelter;
    let sSub = this.#sSubmerged;
    let sDuck = this.#sDuckScale;
    let blockPeak = 0;

    // 1. Render continuous beds sample-by-sample into outL / outR.
    for (let i = 0; i < n; i++) {
      sMaster += (p.masterGain - sMaster) * alpha;
      sWind += (p.windStrength - sWind) * alpha;
      sWindGain += (p.windGain - sWindGain) * alpha;
      sAmbientGain += (p.ambientGain - sAmbientGain) * alpha;
      sWaterProx += (p.waterProximity - sWaterProx) * alpha;
      sWaterFlow += (p.waterFlow - sWaterFlow) * alpha;
      sWaterPan += (p.waterPan - sWaterPan) * alpha;
      sWaterGain += (p.waterGain - sWaterGain) * alpha;
      sAir += (targetAir - sAir) * alpha;
      sShelter += (p.shelter - sShelter) * alpha;
      sSub += (p.submerged - sSub) * alpha;
      sDuck += (targetDuck - sDuck) * alpha;

      // Xorshift32 white noise in [-1, 1].
      rng ^= rng << 13;
      rng ^= rng >>> 17;
      rng ^= rng << 5;
      const white = (rng >>> 0) * 4.656612873077393e-10 * 2 - 1;

      // Lightweight 3-pole pink approximation.
      pink0 = 0.997 * pink0 + white * 0.029;
      pink1 = 0.985 * pink1 + white * 0.032;
      pink2 = 0.95 * pink2 + white * 0.048;
      const pink = (pink0 + pink1 + pink2 + white * 0.018) * 0.55;

      // Wind bed: gust-modulated stereo lowpass muffled by shelter & submersion.
      gustPhase += gustInc;
      if (gustPhase >= TWO_PI) gustPhase -= TWO_PI;
      const gust = 0.78 + 0.22 * Math.sin(gustPhase);
      const muffle = (1 - 0.65 * sShelter) * (1 - 0.8 * sSub);
      const windCut = 0.02 + (0.14 * sWind + 0.02) * muffle;
      windLpL += (pink - windLpL) * windCut;
      windLpR += (pink * 0.85 + white * 0.03 - windLpR) * (windCut * 0.93);
      const windAmp = sAir * sWindGain * sWind * gust * sDuck * 0.34;

      // Ambient harmonic pad bed: gentle fifth drone breathing slowly.
      padPhaseA += padIncA;
      if (padPhaseA >= TWO_PI) padPhaseA -= TWO_PI;
      padPhaseB += padIncB;
      if (padPhaseB >= TWO_PI) padPhaseB -= TWO_PI;
      padBreath += breathInc;
      if (padBreath >= TWO_PI) padBreath -= TWO_PI;
      const breath = 0.72 + 0.28 * Math.sin(padBreath);
      const padBase = Math.sin(padPhaseA) * 0.65 + Math.sin(padPhaseB) * 0.35;
      const padAmp = sAir * sAmbientGain * breath * sDuck * 0.075 * (1 - 0.4 * sSub);

      // Spatial water/surf bed: dual-stage surf/flow filter with equal-power pan.
      const waterCut = 0.03 + 0.16 * sWaterFlow * (1 - 0.75 * sSub);
      waterLp += (white * 0.45 - waterLp) * waterCut;
      waterBp += (waterLp - waterBp) * 0.015;
      const waterSig = (waterLp - waterBp * 0.6) * sAir * sWaterGain * sWaterProx * sDuck * 0.42;
      const waterAngle = (sWaterPan + 1) * (Math.PI * 0.25);
      const wL = waterSig * Math.cos(waterAngle);
      const wR = waterSig * Math.sin(waterAngle);

      outL[i] = windLpL * windAmp + padBase * padAmp + wL;
      outR[i] = windLpR * windAmp + padBase * padAmp * 0.96 + wR;
    }

    // 2. Accumulate active polyphonic cue voices across pool slots.
    if (this.#activeCount > 0) {
      let alive = 0;
      const fastRel = this.#fastReleaseMul;
      const voiceAirScale = sAir;

      for (let v = 0; v < MAX_POOL_CAPACITY; v++) {
        if (this.#vActive[v] === 0) continue;
        const kind = this.#vKind[v] ?? 0;
        let phase = this.#vPhase[v] ?? 0;
        let phase2 = this.#vPhase2[v] ?? 0;
        const freq = this.#vFreq[v] ?? 440;
        let env = this.#vEnv[v] ?? 0;
        const decayMul = this.#vReleasing[v] ? fastRel : (this.#vDecayMul[v] ?? fastRel);
        const gL = (this.#vGainL[v] ?? 0) * voiceAirScale;
        const gR = (this.#vGainR[v] ?? 0) * voiceAirScale;
        const inc1 = TWO_PI * freq * invSr;
        const inc2 =
          kind === 0
            ? inc1 * 2.756 // chime metallic partial
            : kind === 1
              ? inc1 * 1.998 // echo-stone octave shimmer
              : kind === 4
                ? inc1 * 1.4983 // cairn pure fifth
                : inc1 * 1.004; // sting / default warm detune

        for (let i = 0; i < n; i++) {
          let s = 0;
          if (kind === 2) {
            // Drip: upward pitch-swept sine droplet.
            const sweep = 1 + (1 - env) * 0.55;
            phase += inc1 * sweep;
            if (phase >= TWO_PI) phase -= TWO_PI;
            s = Math.sin(phase) * env * 0.28;
          } else if (kind === 3) {
            // Footstep: crisp filtered thump + damped noise transient.
            rng ^= rng << 13;
            rng ^= rng >>> 17;
            rng ^= rng << 5;
            const nSample = (rng >>> 0) * 4.656612873077393e-10 * 2 - 1;
            phase += inc1 * 0.35;
            if (phase >= TWO_PI) phase -= TWO_PI;
            s = (Math.sin(phase) * 0.65 + nSample * 0.35 * env) * env * 0.32;
          } else {
            // Chime / echo / cairn / sting: dual-partial harmonic synthesis.
            phase += inc1;
            if (phase >= TWO_PI) phase -= TWO_PI;
            phase2 += inc2;
            if (phase2 >= TWO_PI) phase2 -= TWO_PI;
            s = (Math.sin(phase) * 0.72 + Math.sin(phase2) * 0.28 * env) * env * 0.22;
          }

          outL[i] = (outL[i] ?? 0) + s * gL;
          outR[i] = (outR[i] ?? 0) + s * gR;
          env *= decayMul;
        }

        this.#vPhase[v] = phase;
        this.#vPhase2[v] = phase2;
        this.#vEnv[v] = env;
        this.#vAge[v] = ((this.#vAge[v] ?? 0) + n) >>> 0;

        if (env < 1e-4) {
          this.#vActive[v] = 0;
          this.#vReleasing[v] = 0;
        } else {
          alive++;
        }
      }
      this.#activeCount = alive;
    }

    // 3. Apply master gain, optional mono fold-down, C1 soft-knee limiter, and denormal cleanup.
    for (let i = 0; i < n; i++) {
      let l = (outL[i] ?? 0) * sMaster;
      let r = (outR[i] ?? 0) * sMaster;
      if (mono) {
        const m = 0.5 * (l + r);
        l = m;
        r = m;
      }
      l = softLimit(l);
      r = softLimit(r);
      outL[i] = l;
      outR[i] = r;
      const aL = l < 0 ? -l : l;
      const aR = r < 0 ? -r : r;
      if (aL > blockPeak) blockPeak = aL;
      if (aR > blockPeak) blockPeak = aR;
    }

    // Persist state cleanly with denormal flushing.
    this.#rng = rng === 0 ? 0x6d2b_79f5 : rng >>> 0;
    this.#pink0 = sanitizeSample(pink0);
    this.#pink1 = sanitizeSample(pink1);
    this.#pink2 = sanitizeSample(pink2);
    this.#windLpL = sanitizeSample(windLpL);
    this.#windLpR = sanitizeSample(windLpR);
    this.#waterLp = sanitizeSample(waterLp);
    this.#waterBp = sanitizeSample(waterBp);
    this.#gustPhase = gustPhase;
    this.#padPhaseA = padPhaseA;
    this.#padPhaseB = padPhaseB;
    this.#padBreath = padBreath;
    this.#sMaster = sMaster;
    this.#sWind = sWind;
    this.#sWindGain = sWindGain;
    this.#sAmbientGain = sAmbientGain;
    this.#sWaterProx = sWaterProx;
    this.#sWaterFlow = sWaterFlow;
    this.#sWaterPan = sWaterPan;
    this.#sWaterGain = sWaterGain;
    this.#sAirScale = sAir;
    this.#sShelter = sShelter;
    this.#sSubmerged = sSub;
    this.#sDuckScale = sDuck;
    if (blockPeak > this.#peakAbs) this.#peakAbs = blockPeak;
  }

  #targetAirScale(): number {
    const raw = airDensityScale(
      this.#params.airDensity,
      this.#params.heightM,
      this.#params.airThicknessM,
    );
    return clamp01(raw);
  }
}
