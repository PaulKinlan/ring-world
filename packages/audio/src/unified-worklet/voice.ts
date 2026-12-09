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
    return this.#peakAbs;
  }

  get params(): Readonly<UnifiedMixerParams> {
    return this.#params;
  }

  setParams(patch: Readonly<Partial<UnifiedMixerParams>> | null | undefined): void {
    this.#params = sanitizeUnifiedMixerParams(patch, this.#params);
  }

  /** Switches voice budget between `low` (32) and `high` (64), smoothly releasing excess slots. */
  setTier(tier: UnifiedQualityTier): void {
    if (!isUnifiedQualityTier(tier) || tier === this.#tier) return;
    this.#tier = tier;
    this.#maxVoices = UNIFIED_VOICE_BUDGETS[tier];
    for (let i = this.#maxVoices; i < MAX_POOL_CAPACITY; i++) {
      if (this.#vActive[i]) {
        this.#vReleasing[i] = 1;
      }
    }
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
  }

  /**
   * Allocates a voice slot within `#maxVoices` using deterministic priority + remaining-energy
   * stealing when full. Returns the assigned slot index, or `-1` if `gain <= 0` or denied.
   */
  triggerVoice(raw: Readonly<Partial<UnifiedVoiceTrigger>>): number {
    const t = sanitizeUnifiedVoiceTriggerInto(raw, this.#scratchTrigger);
    if (t.gain <= 1e-4) return -1;

    const cap = this.#maxVoices;
    let slot = -1;

    // Pass 1: find first free slot in [0, cap).
    for (let i = 0; i < cap; i++) {
      if (this.#vActive[i] === 0) {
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
        const prio = this.#vPriority[i] ?? 0;
        if (prio > t.priority) continue;
        const energy =
          (this.#vEnv[i] ?? 0) * (Math.abs(this.#vGainL[i] ?? 0) + Math.abs(this.#vGainR[i] ?? 0));
        // Priority dominates energy (weight 100 vs energy in [0, 2]).
        const score = prio * 100 + energy;
        const age = this.#vAge[i] ?? 0;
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
    this.#vActive[slot] = 1;
    this.#vReleasing[slot] = 0;
    this.#vKind[slot] = cueVoiceKindToCode(t.kind);
    this.#vPhase[slot] = 0;
    this.#vPhase2[slot] = 0;
    this.#vFreq[slot] = t.freqHz;
    this.#vEnv[slot] = 1.0;
    this.#vDecayMul[slot] = Math.exp(-4.6 / (t.decayS * this.#sr));
    this.#vGainL[slot] = t.gain * Math.cos(angle);
    this.#vGainR[slot] = t.gain * Math.sin(angle);
    this.#vPriority[slot] = t.priority;
    this.#vAge[slot] = 0;
    return slot;
  }

  /** Renders `frames` stereo samples into `outL` and `outR` with zero heap allocations. */
  processBlock(outL: Float32Array, outR: Float32Array, frames = outL.length): void {
    const n = Math.min(frames, outL.length, outR.length);
    if (n <= 0) return;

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
