// Zero-asset, zero-allocation stereo procedural spatial landmark, portal & cairn harmonic
// resonance synthesizer (`packages/audio/src/beacon-chimes/`).
import {
  BEACON_CHIMES_MAX_SOURCES,
  BEACON_CHIMES_VACUUM_DENSITY,
  type BeaconChimeParams,
  type BeaconChimeResolvedVoice,
  type BeaconChimesStats,
  computeBeaconChimeVoice,
  emptyBeaconChimeParams,
  mergeBeaconChimeParams,
  sanitizeBeaconChimeParams,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const LIMITER_KNEE = 0.68;
const LIMITER_CEIL = 0.9;
const LIMITER_HEADROOM = LIMITER_CEIL - LIMITER_KNEE;

interface VoiceSlot {
  // Smooth per-sample ramped control state (zero zipper noise)
  gainL: number;
  gainR: number;
  targetGainL: number;
  targetGainR: number;
  freqHz: number;
  targetFreqHz: number;

  // Timbre parameters
  partial2Ratio: number;
  partial3Ratio: number;
  partial2Amp: number;
  partial3Amp: number;
  bedAmp: number;
  chimeDecayCoeff: number;
  shimmerInc: number;
  activeTarget: boolean;

  // Oscillator & chime strike phases
  phase1: number;
  phase2: number;
  phase3: number;
  shimmerPhase: number;
  chimeEnv: number;
  chimeCountdownSamples: number;
}

function makeVoiceSlot(index: number): VoiceSlot {
  return {
    gainL: 0,
    gainR: 0,
    targetGainL: 0,
    targetGainR: 0,
    freqHz: 220,
    targetFreqHz: 220,
    partial2Ratio: 2,
    partial3Ratio: 3,
    partial2Amp: 0.3,
    partial3Amp: 0.15,
    bedAmp: 0.2,
    chimeDecayCoeff: 0.9999,
    shimmerInc: 0,
    activeTarget: false,
    phase1: index * 0.71,
    phase2: index * 1.13,
    phase3: index * 1.97,
    shimmerPhase: index * 1.57,
    chimeEnv: 0,
    chimeCountdownSamples: 400 + index * 1_600,
  };
}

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

/**
 * Deterministic, zero-allocation 4-voice spatial harmonic chime & resonance DSP engine.
 * Enforces exact `0.0000` airless silence (`airDensity <= 0.02`), smooth 45 ms per-sample
 * exponential ramps (zero zipper noise), constant-power azimuth panning with exact `monoAudio`
 * fold-down, gentle Doppler shift on flybys, WCAG `reducedMotion` calm mode, denormal flush,
 * and C1 soft-knee limiting (`0.68..0.90`).
 */
export class BeaconChimesEngine {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #params: BeaconChimeParams;
  readonly #slots: VoiceSlot[];

  #rngState: number;
  #masterEnv = 0;
  #blocks = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialParams?: Readonly<Partial<BeaconChimeParams>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#params = sanitizeBeaconChimeParams(initialParams, emptyBeaconChimeParams());
    this.#rngState = this.#params.seed;
    this.#slots = [];
    for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
      this.#slots.push(makeVoiceSlot(i));
    }
    this.#syncTargets(true);
  }

  get params(): Readonly<BeaconChimeParams> {
    return this.#params;
  }

  setParams(patch: Readonly<Partial<BeaconChimeParams>> | null | undefined): void {
    const prevSeed = this.#params.seed;
    mergeBeaconChimeParams(this.#params, patch);
    if (this.#params.seed !== prevSeed) {
      this.#rngState = this.#params.seed;
    }
    this.#syncTargets(false);
  }

  reset(): void {
    this.#rngState = this.#params.seed;
    this.#masterEnv = 0;
    this.#peakAbs = 0;
    for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
      const slot = this.#slots[i] as VoiceSlot;
      slot.gainL = 0;
      slot.gainR = 0;
      slot.chimeEnv = 0;
      slot.phase1 = i * 0.71;
      slot.phase2 = i * 1.13;
      slot.phase3 = i * 1.97;
      slot.shimmerPhase = i * 1.57;
      slot.chimeCountdownSamples = 400 + i * 1_600;
    }
    this.#syncTargets(true);
  }

  #nextUniform(): number {
    let x = this.#rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#rngState = x >>> 0 || 1;
    return this.#rngState / 4_294_967_296;
  }

  #syncTargets(snapFreq: boolean): void {
    const p = this.#params;
    const silent = p.airDensity <= BEACON_CHIMES_VACUUM_DENSITY || p.gain <= 0;
    for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
      const slot = this.#slots[i] as VoiceSlot;
      const src = p.sources[i];
      if (silent || !src) {
        slot.activeTarget = false;
        slot.targetGainL = 0;
        slot.targetGainR = 0;
        continue;
      }
      const resolved: BeaconChimeResolvedVoice = computeBeaconChimeVoice(
        src,
        p.airDensity,
        p.baseRootHz,
        p.reducedMotion,
      );
      slot.activeTarget = resolved.active;
      slot.targetGainL = resolved.gainL;
      slot.targetGainR = resolved.gainR;
      slot.targetFreqHz = resolved.rootHz;
      if (snapFreq || (slot.gainL < 1e-5 && slot.gainR < 1e-5)) {
        slot.freqHz = resolved.rootHz;
      }
      slot.partial2Ratio = resolved.partial2Ratio;
      slot.partial3Ratio = resolved.partial3Ratio;
      slot.partial2Amp = resolved.partial2Amp;
      slot.partial3Amp = resolved.partial3Amp;
      slot.bedAmp = resolved.bedAmp;
      slot.chimeDecayCoeff = Math.exp(-this.#invSampleRate / Math.max(0.2, resolved.chimeDecayS));
      slot.shimmerInc = TWO_PI * resolved.shimmerRateHz * this.#invSampleRate;
    }
  }

  /** Renders one stereo audio quantum (typically 128 frames) into `outL`/`outR` with zero allocations. */
  processBlock(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const p = this.#params;
    const silentTarget = p.airDensity <= BEACON_CHIMES_VACUUM_DENSITY || p.gain <= 0;
    const targetMaster = silentTarget ? 0 : p.gain * 0.42;

    let anyLive = targetMaster > 0;
    if (!anyLive && this.#masterEnv > 1e-6) anyLive = true;
    let anySlotActive = false;
    for (let s = 0; s < BEACON_CHIMES_MAX_SOURCES; s++) {
      const slot = this.#slots[s] as VoiceSlot;
      if (slot.activeTarget || slot.gainL > 1e-6 || slot.gainR > 1e-6 || slot.chimeEnv > 1e-6) {
        anySlotActive = true;
        break;
      }
    }

    // Fast-path exact 0.0000 silence when airless, muted, or all sources off and settled.
    if ((!anyLive || !anySlotActive) && this.#masterEnv <= 1e-6) {
      this.#masterEnv = 0;
      for (let s = 0; s < BEACON_CHIMES_MAX_SOURCES; s++) {
        const slot = this.#slots[s] as VoiceSlot;
        slot.gainL = 0;
        slot.gainR = 0;
        slot.chimeEnv = 0;
      }
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    // Smooth 45 ms per-sample exponential ramp (zero zipper noise on sudden source/pan/Doppler changes).
    const rampAlpha = 1 - Math.exp(-this.#invSampleRate / 0.045);
    const mono = p.monoAudio;
    const reduced = p.reducedMotion;
    const twoPiInvSr = TWO_PI * this.#invSampleRate;

    // Zero output buffers before summing active spatial voices.
    for (let i = 0; i < frames; i++) {
      outL[i] = 0;
      outR[i] = 0;
    }

    // Render each active spatial voice slot into outL/outR.
    for (let s = 0; s < BEACON_CHIMES_MAX_SOURCES; s++) {
      const slot = this.#slots[s] as VoiceSlot;
      if (!slot.activeTarget && slot.gainL <= 1e-6 && slot.gainR <= 1e-6 && slot.chimeEnv <= 1e-6) {
        slot.gainL = 0;
        slot.gainR = 0;
        slot.chimeEnv = 0;
        continue;
      }

      const tGL = silentTarget ? 0 : slot.targetGainL;
      const tGR = silentTarget ? 0 : slot.targetGainR;
      const tFreq = slot.targetFreqHz;
      const r2 = slot.partial2Ratio;
      const r3 = slot.partial3Ratio;
      const a2 = slot.partial2Amp;
      const a3 = slot.partial3Amp;
      const bedAmp = slot.bedAmp;
      const decay = slot.chimeDecayCoeff;
      const shimInc = slot.shimmerInc;

      let gL = slot.gainL;
      let gR = slot.gainR;
      let freq = slot.freqHz;
      let ph1 = slot.phase1;
      let ph2 = slot.phase2;
      let ph3 = slot.phase3;
      let shimPh = slot.shimmerPhase;
      let chimeEnv = slot.chimeEnv;
      let countdown = slot.chimeCountdownSamples;

      for (let i = 0; i < frames; i++) {
        gL += (tGL - gL) * rampAlpha;
        gR += (tGR - gR) * rampAlpha;
        freq += (tFreq - freq) * rampAlpha;

        if (slot.activeTarget && !silentTarget) {
          countdown--;
          if (countdown <= 0) {
            // Trigger soft crystalline chime ping; calmer and sparser under reducedMotion.
            chimeEnv = reduced ? 0.45 : 0.78;
            const minGapS = reduced ? 2.4 : 1.1;
            const spanS = reduced ? 2.8 : 1.8;
            countdown = Math.floor((minGapS + this.#nextUniform() * spanS) * this.#sampleRate);
          }
        }

        const inc = freq * twoPiInvSr;
        ph1 += inc;
        if (ph1 >= TWO_PI) ph1 -= TWO_PI;
        ph2 += inc * r2;
        if (ph2 >= TWO_PI) ph2 -= TWO_PI;
        ph3 += inc * r3;
        if (ph3 >= TWO_PI) ph3 -= TWO_PI;

        shimPh += shimInc;
        if (shimPh >= TWO_PI) shimPh -= TWO_PI;

        // Gentle breathing harmonic shimmer bed + struck chime bell envelope.
        const shimmerMod = reduced ? 0.85 : 0.72 + 0.28 * Math.sin(shimPh);
        const s1 = Math.sin(ph1);
        const s2 = Math.sin(ph2) * a2;
        const s3 = Math.sin(ph3) * a3;

        const bedSig = (s1 + s2 * 0.55) * bedAmp * shimmerMod;
        const chimeSig = (s1 + s2 + s3 * (0.4 + 0.6 * chimeEnv)) * chimeEnv * 0.55;
        const voiceSig = bedSig + chimeSig;

        chimeEnv *= decay;

        outL[i] = (outL[i] ?? 0) + voiceSig * gL;
        outR[i] = (outR[i] ?? 0) + voiceSig * gR;
      }

      slot.gainL = flushDenormal(gL);
      slot.gainR = flushDenormal(gR);
      slot.freqHz = freq;
      slot.phase1 = ph1;
      slot.phase2 = ph2;
      slot.phase3 = ph3;
      slot.shimmerPhase = shimPh;
      slot.chimeEnv = flushDenormal(chimeEnv < 1e-6 ? 0 : chimeEnv);
      slot.chimeCountdownSamples = countdown;
    }

    // Apply master envelope ramp, exact mono fold-down, and C1 soft-knee limiter.
    let master = this.#masterEnv;
    let blockPeak = 0;
    for (let i = 0; i < frames; i++) {
      master += (targetMaster - master) * rampAlpha;
      let l = (outL[i] ?? 0) * master;
      let r = (outR[i] ?? 0) * master;
      if (mono) {
        const m = 0.5 * (l + r);
        l = m;
        r = m;
      }
      l = softLimit(l);
      r = softLimit(r);
      outL[i] = l;
      outR[i] = r;
      const a = Math.max(Math.abs(l), Math.abs(r));
      if (a > blockPeak) blockPeak = a;
    }
    this.#masterEnv = flushDenormal(master < 1e-6 && targetMaster === 0 ? 0 : master);
    if (blockPeak > this.#peakAbs) this.#peakAbs = blockPeak;
  }

  getStats(): BeaconChimesStats {
    let activeSources = 0;
    let ringingChimes = 0;
    for (let i = 0; i < BEACON_CHIMES_MAX_SOURCES; i++) {
      const slot = this.#slots[i] as VoiceSlot;
      if (slot.activeTarget || slot.gainL > 1e-4 || slot.gainR > 1e-4) activeSources++;
      if (slot.chimeEnv > 0.02) ringingChimes++;
    }
    return {
      blocks: this.#blocks,
      activeSources,
      ringingChimes,
      peakAbs: this.#peakAbs,
    };
  }
}
