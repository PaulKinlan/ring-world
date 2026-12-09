// Zero-asset, zero-allocation stereo procedural Underwater Hydrophone, Bubble Percolation
// & Waterfall Cascade Synthesizer (`packages/audio/src/water-acoustics/`).
import {
  computeWaterAcousticsTargets,
  emptyWaterAcousticsSample,
  mergeWaterAcousticsSample,
  sanitizeWaterAcousticsSample,
  type WaterAcousticsSample,
  type WaterAcousticsStats,
  type WaterAcousticsTargets,
} from './types.ts';
import {
  getWaterAcousticsWasmKernel,
  WATER_ACOUSTICS_WASM_MAX_FRAMES,
  type WaterAcousticsWasmKernel,
} from './wasm/index.ts';

const TWO_PI = Math.PI * 2;
const MAX_BUBBLES = 3;
const LIMITER_KNEE = 0.68;
const LIMITER_CEIL = 0.9;
const LIMITER_HEADROOM = LIMITER_CEIL - LIMITER_KNEE;

interface BubbleSlot {
  active: boolean;
  samplesLeft: number;
  totalSamples: number;
  phase: number;
  incStart: number;
  incEnd: number;
  ampL: number;
  ampR: number;
}

interface WhaleCallSlot {
  active: boolean;
  samplesLeft: number;
  totalSamples: number;
  phase: number;
  incStart: number;
  incEnd: number;
  ampL: number;
  ampR: number;
}

function makeBubbleSlot(): BubbleSlot {
  return {
    active: false,
    samplesLeft: 0,
    totalSamples: 1,
    phase: 0,
    incStart: 0,
    incEnd: 0,
    ampL: 0,
    ampR: 0,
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
 * Deterministic, zero-allocation stereo procedural water-acoustics DSP engine.
 * Synthesizes Submerged Hydrophone rumble, Minnaert rising bubble pops, distant harmonic
 * whale sub-calls, shoreline wave-lap, and crisp stereo waterfall cascades with 45 ms
 * zipper-free exponential ramps, exact `0.0000` silent fast-path, exact `monoAudio`
 * fold-down, WCAG `reducedMotion` calm mode, denormal flush, and C1 soft-knee limiting.
 */
export class WaterAcousticsEngine {
  readonly #sampleRate: number;
  readonly #invSampleRate: number;
  readonly #sample: WaterAcousticsSample;
  readonly #bubbles: BubbleSlot[];
  readonly #whale: WhaleCallSlot;
  #targets: WaterAcousticsTargets;

  #rngState: number;
  #blocks = 0;
  #peakAbs = 0;

  // Smooth 45 ms per-sample exponential envelopes
  #hydroEnv = 0;
  #waveLapEnv = 0;
  #cascadeEnv = 0;
  #masterEnv = 0;

  // Submerged low-pass hydrophone rumble states & slow pressure LFO
  #hydroLpL1 = 0;
  #hydroLpL2 = 0;
  #hydroLpR1 = 0;
  #hydroLpR2 = 0;
  #hydroLfoPhase = 0;

  // Shoreline wave-lap low/mid surge filter states & slow LFOs
  #lapLpL = 0;
  #lapLpR = 0;
  #lapPhaseL = 0;
  #lapPhaseR = 2.1;

  // Waterfall cascade dual stereo SVF bandpass + tumbling body states
  #casLowL = 0;
  #casBandL = 0;
  #casLowR = 0;
  #casBandR = 0;
  #casBodyL = 0;
  #casBodyR = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<Partial<WaterAcousticsSample>> | null) {
    this.#sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? sampleRate
        : 48_000;
    this.#invSampleRate = 1 / this.#sampleRate;
    this.#sample = sanitizeWaterAcousticsSample(initialSample, emptyWaterAcousticsSample());
    this.#targets = computeWaterAcousticsTargets(this.#sample);
    this.#rngState = this.#sample.seed;
    this.#bubbles = [];
    for (let i = 0; i < MAX_BUBBLES; i++) {
      this.#bubbles.push(makeBubbleSlot());
    }
    this.#whale = {
      active: false,
      samplesLeft: 0,
      totalSamples: 1,
      phase: 0,
      incStart: 0,
      incEnd: 0,
      ampL: 0,
      ampR: 0,
    };
  }

  get sample(): Readonly<WaterAcousticsSample> {
    return this.#sample;
  }

  get targets(): Readonly<WaterAcousticsTargets> {
    return this.#targets;
  }

  setSample(
    patch: Readonly<Partial<WaterAcousticsSample>> | null | undefined,
  ): WaterAcousticsTargets {
    const prevSeed = this.#sample.seed;
    mergeWaterAcousticsSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rngState = this.#sample.seed;
    }
    this.#targets = computeWaterAcousticsTargets(this.#sample);
    return this.#targets;
  }

  reset(): void {
    this.#rngState = this.#sample.seed;
    this.#peakAbs = 0;
    this.#hydroEnv = 0;
    this.#waveLapEnv = 0;
    this.#cascadeEnv = 0;
    this.#masterEnv = 0;
    this.#hydroLpL1 = 0;
    this.#hydroLpL2 = 0;
    this.#hydroLpR1 = 0;
    this.#hydroLpR2 = 0;
    this.#hydroLfoPhase = 0;
    this.#lapLpL = 0;
    this.#lapLpR = 0;
    this.#lapPhaseL = 0;
    this.#lapPhaseR = 2.1;
    this.#casLowL = 0;
    this.#casBandL = 0;
    this.#casLowR = 0;
    this.#casBandR = 0;
    this.#casBodyL = 0;
    this.#casBodyR = 0;
    for (let i = 0; i < MAX_BUBBLES; i++) {
      (this.#bubbles[i] as BubbleSlot).active = false;
    }
    this.#whale.active = false;
  }

  #nextUniform(): number {
    let x = this.#rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#rngState = x >>> 0 || 1;
    return this.#rngState / 4_294_967_296;
  }

  #nextNoise(): number {
    return this.#nextUniform() * 2 - 1;
  }

  #trySpawnBubble(bubbleRate: number): void {
    for (let i = 0; i < MAX_BUBBLES; i++) {
      const b = this.#bubbles[i] as BubbleSlot;
      if (b.active) continue;
      // Minnaert rising bubble pop: chirps upward from ~280..620 Hz to ~1.7x pitch over 20..52 ms.
      const f0 = 280 + this.#nextUniform() * 360;
      const f1 = f0 * (1.45 + this.#nextUniform() * 0.45);
      const durS = 0.02 + this.#nextUniform() * 0.032;
      const total = Math.max(16, Math.floor(durS * this.#sampleRate));
      const pan = (this.#nextUniform() * 2 - 1) * 0.7;
      const angle = (pan + 1) * (Math.PI * 0.25);
      const amp = (0.14 + 0.14 * this.#nextUniform()) * bubbleRate;
      b.active = true;
      b.totalSamples = total;
      b.samplesLeft = total;
      b.phase = 0;
      b.incStart = TWO_PI * f0 * this.#invSampleRate;
      b.incEnd = TWO_PI * f1 * this.#invSampleRate;
      b.ampL = amp * Math.cos(angle);
      b.ampR = amp * Math.sin(angle);
      return;
    }
  }

  #trySpawnWhaleCall(whaleCall: number): void {
    if (this.#whale.active) return;
    const f0 = 72 + this.#nextUniform() * 44;
    const f1 = f0 * (0.72 + this.#nextUniform() * 0.52);
    const durS = 2.0 + this.#nextUniform() * 1.8;
    const total = Math.max(64, Math.floor(durS * this.#sampleRate));
    const pan = (this.#nextUniform() * 2 - 1) * 0.65;
    const angle = (pan + 1) * (Math.PI * 0.25);
    const amp = 0.16 * whaleCall;
    this.#whale.active = true;
    this.#whale.totalSamples = total;
    this.#whale.samplesLeft = total;
    this.#whale.phase = 0;
    this.#whale.incStart = TWO_PI * f0 * this.#invSampleRate;
    this.#whale.incEnd = TWO_PI * f1 * this.#invSampleRate;
    this.#whale.ampL = amp * Math.cos(angle);
    this.#whale.ampR = amp * Math.sin(angle);
  }

  /** Renders one stereo audio quantum (typically 128 frames) into `outL`/`outR` with zero allocations. */
  processBlock(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const t = this.#targets;
    const anyTarget =
      t.masterGain > 0 &&
      (t.hydrophoneRumble > 0 ||
        t.bubbleRate > 0 ||
        t.whaleCall > 0 ||
        t.waveLap > 0 ||
        t.cascadeHiss > 0);

    let anyBubble = false;
    for (let i = 0; i < MAX_BUBBLES; i++) {
      if ((this.#bubbles[i] as BubbleSlot).active) {
        anyBubble = true;
        break;
      }
    }

    const anyEnvLive =
      this.#hydroEnv > 1e-6 ||
      this.#waveLapEnv > 1e-6 ||
      this.#cascadeEnv > 1e-6 ||
      this.#masterEnv > 1e-6;

    // Fast-path exact 0.0000 silence when airless, dry, Option B window, or muted and settled.
    if (!anyTarget && !anyEnvLive && !anyBubble && !this.#whale.active) {
      this.#hydroEnv = 0;
      this.#waveLapEnv = 0;
      this.#cascadeEnv = 0;
      this.#masterEnv = 0;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    const rampAlpha = 1 - Math.exp(-this.#invSampleRate / 0.045);
    const targetMaster = anyTarget ? t.masterGain * 0.55 : 0;

    // Hydrophone 2-pole low-pass cutoff (~140..240 Hz, deeper = warmer).
    const hydroHz = 230 - t.depthNorm * 85;
    const hydroCoeff = 1 - Math.exp(-TWO_PI * hydroHz * this.#invSampleRate);
    const hydroLfoInc = t.reducedMotion ? 0 : TWO_PI * 0.14 * this.#invSampleRate;

    // Shoreline wave-lap LFO & low-pass cutoff.
    const lapCoeff = 1 - Math.exp(-TWO_PI * (480 + t.waveEnergy * 620) * this.#invSampleRate);
    const lapLfoIncL = t.reducedMotion ? 0 : TWO_PI * 0.22 * this.#invSampleRate;
    const lapLfoIncR = t.reducedMotion ? 0 : TWO_PI * 0.29 * this.#invSampleRate;

    // Waterfall cascade stereo SVF bandpass (droplet hiss ~1.4..2.4 kHz + low-mid body ~260 Hz).
    const casHz = 1_450 + t.waveEnergy * 950;
    const casF = Math.min(0.62, 2 * Math.sin(Math.PI * casHz * this.#invSampleRate));
    const casBodyCoeff = 1 - Math.exp(-TWO_PI * 280 * this.#invSampleRate);

    // Stochastic trigger probabilities per sample.
    const bubbleProb = t.bubbleRate > 0.02 ? t.bubbleRate * 4.5 * this.#invSampleRate : 0;
    const whaleProb = t.whaleCall > 0.02 ? t.whaleCall * 0.18 * this.#invSampleRate : 0;

    const mono = t.monoAudio;
    const wasmKernel = getWaterAcousticsWasmKernel();
    if (wasmKernel !== null) {
      this.#processBlockWasm(
        wasmKernel,
        outL,
        outR,
        frames,
        t,
        targetMaster,
        rampAlpha,
        hydroCoeff,
        hydroLfoInc,
        lapCoeff,
        lapLfoIncL,
        lapLfoIncR,
        casF,
        casBodyCoeff,
        bubbleProb,
        whaleProb,
        mono,
      );
      return;
    }

    let blockPeak = 0;

    for (let i = 0; i < frames; i++) {
      this.#hydroEnv += (t.hydrophoneRumble - this.#hydroEnv) * rampAlpha;
      this.#waveLapEnv += (t.waveLap - this.#waveLapEnv) * rampAlpha;
      this.#cascadeEnv += (t.cascadeHiss - this.#cascadeEnv) * rampAlpha;
      this.#masterEnv += (targetMaster - this.#masterEnv) * rampAlpha;

      const nL = this.#nextNoise();
      const nR = this.#nextNoise();

      let sigL = 0;
      let sigR = 0;

      // 1. Submerged hydrophone rumble + rising bubble pops + distant harmonic whale sub-calls.
      if (this.#hydroEnv > 1e-6) {
        this.#hydroLpL1 += (nL - this.#hydroLpL1) * hydroCoeff;
        this.#hydroLpL2 += (this.#hydroLpL1 - this.#hydroLpL2) * hydroCoeff;
        this.#hydroLpR1 += (nR - this.#hydroLpR1) * hydroCoeff;
        this.#hydroLpR2 += (this.#hydroLpR1 - this.#hydroLpR2) * hydroCoeff;
        this.#hydroLfoPhase += hydroLfoInc;
        if (this.#hydroLfoPhase >= TWO_PI) this.#hydroLfoPhase -= TWO_PI;
        const swell = t.reducedMotion ? 0.82 : 0.78 + 0.22 * Math.sin(this.#hydroLfoPhase);
        sigL += this.#hydroLpL2 * 2.1 * swell * this.#hydroEnv;
        sigR += this.#hydroLpR2 * 2.1 * swell * this.#hydroEnv;
      }

      if (bubbleProb > 0 && this.#nextUniform() < bubbleProb) {
        this.#trySpawnBubble(t.bubbleRate);
      }
      for (let bIdx = 0; bIdx < MAX_BUBBLES; bIdx++) {
        const b = this.#bubbles[bIdx] as BubbleSlot;
        if (!b.active) continue;
        const progress = 1 - b.samplesLeft / b.totalSamples;
        const inc = b.incStart + (b.incEnd - b.incStart) * progress;
        b.phase += inc;
        if (b.phase >= TWO_PI) b.phase -= TWO_PI;
        const env = Math.sin(Math.PI * progress) * (1 - 0.55 * progress);
        const s = Math.sin(b.phase) * env;
        sigL += s * b.ampL;
        sigR += s * b.ampR;
        b.samplesLeft--;
        if (b.samplesLeft <= 0) b.active = false;
      }

      if (whaleProb > 0 && this.#nextUniform() < whaleProb) {
        this.#trySpawnWhaleCall(t.whaleCall);
      }
      if (this.#whale.active) {
        const w = this.#whale;
        const progress = 1 - w.samplesLeft / w.totalSamples;
        const inc = w.incStart + (w.incEnd - w.incStart) * progress;
        w.phase += inc;
        if (w.phase >= TWO_PI) w.phase -= TWO_PI;
        const env = 0.5 - 0.5 * Math.cos(TWO_PI * progress);
        const call = (Math.sin(w.phase) + 0.35 * Math.sin(w.phase * 2)) * env;
        sigL += call * w.ampL;
        sigR += call * w.ampR;
        w.samplesLeft--;
        if (w.samplesLeft <= 0) w.active = false;
      }

      // 2. Above-water shoreline wave-lap.
      if (this.#waveLapEnv > 1e-6) {
        this.#lapLpL += (nL - this.#lapLpL) * lapCoeff;
        this.#lapLpR += (nR - this.#lapLpR) * lapCoeff;
        this.#lapPhaseL += lapLfoIncL;
        if (this.#lapPhaseL >= TWO_PI) this.#lapPhaseL -= TWO_PI;
        this.#lapPhaseR += lapLfoIncR;
        if (this.#lapPhaseR >= TWO_PI) this.#lapPhaseR -= TWO_PI;
        const surgeL = t.reducedMotion
          ? 0.55
          : 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(this.#lapPhaseL));
        const surgeR = t.reducedMotion
          ? 0.55
          : 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(this.#lapPhaseR));
        sigL += this.#lapLpL * 0.85 * surgeL * this.#waveLapEnv;
        sigR += this.#lapLpR * 0.85 * surgeR * this.#waveLapEnv;
      }

      // 3. Above-water waterfall cascade droplet-hiss + tumbling low-mid body.
      if (this.#cascadeEnv > 1e-6) {
        const hpL = nL - this.#casLowL - 0.55 * this.#casBandL;
        this.#casBandL += casF * hpL;
        this.#casLowL += casF * this.#casBandL;
        const hpR = nR - this.#casLowR - 0.55 * this.#casBandR;
        this.#casBandR += casF * hpR;
        this.#casLowR += casF * this.#casBandR;

        this.#casBodyL += (nL - this.#casBodyL) * casBodyCoeff;
        this.#casBodyR += (nR - this.#casBodyR) * casBodyCoeff;

        sigL += (this.#casBandL * 0.42 + this.#casBodyL * 0.72) * this.#cascadeEnv;
        sigR += (this.#casBandR * 0.42 + this.#casBodyR * 0.72) * this.#cascadeEnv;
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
      const a = Math.max(Math.abs(l), Math.abs(r));
      if (a > blockPeak) blockPeak = a;
    }

    this.#hydroEnv = flushDenormal(
      this.#hydroEnv < 1e-6 && t.hydrophoneRumble === 0 ? 0 : this.#hydroEnv,
    );
    this.#waveLapEnv = flushDenormal(
      this.#waveLapEnv < 1e-6 && t.waveLap === 0 ? 0 : this.#waveLapEnv,
    );
    this.#cascadeEnv = flushDenormal(
      this.#cascadeEnv < 1e-6 && t.cascadeHiss === 0 ? 0 : this.#cascadeEnv,
    );
    this.#masterEnv = flushDenormal(
      this.#masterEnv < 1e-6 && targetMaster === 0 ? 0 : this.#masterEnv,
    );
    this.#hydroLpL1 = flushDenormal(this.#hydroLpL1);
    this.#hydroLpL2 = flushDenormal(this.#hydroLpL2);
    this.#hydroLpR1 = flushDenormal(this.#hydroLpR1);
    this.#hydroLpR2 = flushDenormal(this.#hydroLpR2);
    this.#lapLpL = flushDenormal(this.#lapLpL);
    this.#lapLpR = flushDenormal(this.#lapLpR);
    this.#casLowL = flushDenormal(this.#casLowL);
    this.#casBandL = flushDenormal(this.#casBandL);
    this.#casLowR = flushDenormal(this.#casLowR);
    this.#casBandR = flushDenormal(this.#casBandR);
    this.#casBodyL = flushDenormal(this.#casBodyL);
    this.#casBodyR = flushDenormal(this.#casBodyR);
    if (blockPeak > this.#peakAbs) this.#peakAbs = blockPeak;
  }

  #processBlockWasm(
    kernel: WaterAcousticsWasmKernel,
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    t: WaterAcousticsTargets,
    targetMaster: number,
    rampAlpha: number,
    hydroCoeff: number,
    hydroLfoInc: number,
    lapCoeff: number,
    lapLfoIncL: number,
    lapLfoIncR: number,
    casF: number,
    casBodyCoeff: number,
    bubbleProb: number,
    whaleProb: number,
    mono: boolean,
  ): void {
    const s = kernel.stateF64;
    const iv = kernel.stateI32;

    s[0] = t.hydrophoneRumble;
    s[1] = t.bubbleRate;
    s[2] = t.whaleCall;
    s[3] = t.waveLap;
    s[4] = t.cascadeHiss;
    s[5] = targetMaster;
    s[6] = rampAlpha;
    s[7] = hydroCoeff;
    s[8] = hydroLfoInc;
    s[9] = lapCoeff;
    s[10] = lapLfoIncL;
    s[11] = lapLfoIncR;
    s[12] = casF;
    s[13] = casBodyCoeff;
    s[14] = bubbleProb;
    s[15] = whaleProb;
    s[16] = this.#invSampleRate;
    s[17] = this.#sampleRate;
    s[18] = 0;

    s[19] = this.#hydroEnv;
    s[20] = this.#waveLapEnv;
    s[21] = this.#cascadeEnv;
    s[22] = this.#masterEnv;
    s[23] = this.#hydroLpL1;
    s[24] = this.#hydroLpL2;
    s[25] = this.#hydroLpR1;
    s[26] = this.#hydroLpR2;
    s[27] = this.#hydroLfoPhase;
    s[28] = this.#lapLpL;
    s[29] = this.#lapLpR;
    s[30] = this.#lapPhaseL;
    s[31] = this.#lapPhaseR;
    s[32] = this.#casLowL;
    s[33] = this.#casBandL;
    s[34] = this.#casLowR;
    s[35] = this.#casBandR;
    s[36] = this.#casBodyL;
    s[37] = this.#casBodyR;

    iv[0] = this.#rngState | 0;
    iv[1] = mono ? 1 : 0;
    iv[2] = t.reducedMotion ? 1 : 0;

    for (let bIdx = 0; bIdx < MAX_BUBBLES; bIdx++) {
      const b = this.#bubbles[bIdx] as BubbleSlot;
      const fBase = 38 + bIdx * 5;
      const iBase = 3 + bIdx * 3;
      iv[iBase] = b.active ? 1 : 0;
      iv[iBase + 1] = b.samplesLeft;
      iv[iBase + 2] = b.totalSamples;
      s[fBase] = b.phase;
      s[fBase + 1] = b.incStart;
      s[fBase + 2] = b.incEnd;
      s[fBase + 3] = b.ampL;
      s[fBase + 4] = b.ampR;
    }

    const w = this.#whale;
    iv[12] = w.active ? 1 : 0;
    iv[13] = w.samplesLeft;
    iv[14] = w.totalSamples;
    s[53] = w.phase;
    s[54] = w.incStart;
    s[55] = w.incEnd;
    s[56] = w.ampL;
    s[57] = w.ampR;

    let blockPeak = 0;
    let offset = 0;
    while (offset < frames) {
      const chunk = Math.min(WATER_ACOUSTICS_WASM_MAX_FRAMES, frames - offset);
      const flushEnd = offset + chunk >= frames ? 1 : 0;
      kernel.renderBlock(chunk, flushEnd);
      kernel.copyOutputs(outL, outR, offset, chunk);
      const chunkPeak = s[18] ?? 0;
      if (chunkPeak > blockPeak) blockPeak = chunkPeak;
      offset += chunk;
    }

    this.#hydroEnv = s[19] ?? 0;
    this.#waveLapEnv = s[20] ?? 0;
    this.#cascadeEnv = s[21] ?? 0;
    this.#masterEnv = s[22] ?? 0;
    this.#hydroLpL1 = s[23] ?? 0;
    this.#hydroLpL2 = s[24] ?? 0;
    this.#hydroLpR1 = s[25] ?? 0;
    this.#hydroLpR2 = s[26] ?? 0;
    this.#hydroLfoPhase = s[27] ?? 0;
    this.#lapLpL = s[28] ?? 0;
    this.#lapLpR = s[29] ?? 0;
    this.#lapPhaseL = s[30] ?? 0;
    this.#lapPhaseR = s[31] ?? 0;
    this.#casLowL = s[32] ?? 0;
    this.#casBandL = s[33] ?? 0;
    this.#casLowR = s[34] ?? 0;
    this.#casBandR = s[35] ?? 0;
    this.#casBodyL = s[36] ?? 0;
    this.#casBodyR = s[37] ?? 0;

    this.#rngState = (iv[0] ?? 1) >>> 0 || 1;
    for (let bIdx = 0; bIdx < MAX_BUBBLES; bIdx++) {
      const b = this.#bubbles[bIdx] as BubbleSlot;
      const fBase = 38 + bIdx * 5;
      const iBase = 3 + bIdx * 3;
      b.active = (iv[iBase] ?? 0) !== 0;
      b.samplesLeft = iv[iBase + 1] ?? 0;
      b.totalSamples = iv[iBase + 2] ?? 1;
      b.phase = s[fBase] ?? 0;
      b.incStart = s[fBase + 1] ?? 0;
      b.incEnd = s[fBase + 2] ?? 0;
      b.ampL = s[fBase + 3] ?? 0;
      b.ampR = s[fBase + 4] ?? 0;
    }

    w.active = (iv[12] ?? 0) !== 0;
    w.samplesLeft = iv[13] ?? 0;
    w.totalSamples = iv[14] ?? 1;
    w.phase = s[53] ?? 0;
    w.incStart = s[54] ?? 0;
    w.incEnd = s[55] ?? 0;
    w.ampL = s[56] ?? 0;
    w.ampR = s[57] ?? 0;

    if (blockPeak > this.#peakAbs) this.#peakAbs = blockPeak;
  }

  getStats(): WaterAcousticsStats {
    let activeBubbles = 0;
    for (let i = 0; i < MAX_BUBBLES; i++) {
      if ((this.#bubbles[i] as BubbleSlot).active) activeBubbles++;
    }
    return {
      blocks: this.#blocks,
      activeBubbles,
      whaleActive: this.#whale.active,
      hydrophoneEnv: this.#hydroEnv,
      cascadeEnv: this.#cascadeEnv,
      peakAbs: this.#peakAbs,
    };
  }
}
