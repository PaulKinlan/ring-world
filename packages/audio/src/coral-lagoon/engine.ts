// Zero-allocation procedural DSP engine for `CoralLagoonProcessor`
// (`arcward-coral-lagoon`, 33rd procedural AudioWorklet, M3 coral atolls, kelp coves & tidal reefs).
// Synthesizes shallow lagoon surf wash, warm resonant sub-swell, snapping-shrimp cavitation crackles,
// and rising-pitch Minnaert reef bubble pops with strict vacuum / Option B / wrecked silence.
import {
  clamp01,
  clampFinite,
  flushDenormal,
  TptSvf,
  TWO_PI,
  XorShift32,
} from '../soundscape/dsp.ts';
import {
  CORAL_LAGOON_MAX_VOICES,
  CORAL_LAGOON_MODE_PROFILES,
  type CoralLagoonSample,
  type CoralLagoonSampleInput,
  type CoralLagoonStats,
  type CoralLagoonTargets,
  computeCoralLagoonTargets,
  emptyCoralLagoonSample,
  mergeCoralLagoonSample,
} from './types.ts';
import {
  CORAL_LAGOON_WASM_MAX_FRAMES,
  type CoralLagoonWasmKernel,
  getCoralLagoonWasmKernel,
} from './wasm/index.ts';

function softClip(x: number): number {
  const a = x < 0 ? -x : x;
  if (a <= 0.75) return x;
  return x / (1 + 0.35 * (a - 0.75));
}

export class CoralLagoonEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smooth: number;
  readonly #shrimpSweep: number;
  readonly #shrimpDecay: number;
  readonly #bubbleSweep: number;
  readonly #bubbleDecay: number;
  readonly #sample: CoralLagoonSample;
  #targets: CoralLagoonTargets;
  #rng: XorShift32;

  readonly #surfSvfL = new TptSvf();
  readonly #surfSvfR = new TptSvf();
  readonly #swellSvfL = new TptSvf();
  readonly #swellSvfR = new TptSvf();

  // Smoothed continuous bed envelopes.
  #surfEnv = 0;
  #swellEnv = 0;
  #masterGain = 0;
  #waveLfoPhase = 0;

  // Fixed SoA 6-voice transient pool (kind 0 = snapping-shrimp crackle, kind 1 = rising reef bubble pop).
  readonly #vActive = new Uint8Array(CORAL_LAGOON_MAX_VOICES);
  readonly #vKind = new Uint8Array(CORAL_LAGOON_MAX_VOICES);
  readonly #vPhase = new Float32Array(CORAL_LAGOON_MAX_VOICES);
  readonly #vFreq = new Float32Array(CORAL_LAGOON_MAX_VOICES);
  readonly #vSweep = new Float32Array(CORAL_LAGOON_MAX_VOICES);
  readonly #vEnv = new Float32Array(CORAL_LAGOON_MAX_VOICES);
  readonly #vDecay = new Float32Array(CORAL_LAGOON_MAX_VOICES);
  readonly #vGainL = new Float32Array(CORAL_LAGOON_MAX_VOICES);
  readonly #vGainR = new Float32Array(CORAL_LAGOON_MAX_VOICES);
  readonly #vOvertoneRatio = new Float32Array(CORAL_LAGOON_MAX_VOICES);
  #nextVoice = 0;

  // Deterministic inter-arrival timers (in samples).
  #samplesUntilShrimp = 0;
  #samplesUntilBubble = 0;

  // Telemetry stats.
  #blocks = 0;
  #shrimpCount = 0;
  #bubbleCount = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<CoralLagoonSampleInput>) {
    this.#sr = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#smooth = 1 - Math.exp(-1 / (0.05 * this.#sr));
    this.#shrimpSweep = Math.exp(Math.log(0.72) / (0.016 * this.#sr));
    this.#shrimpDecay = Math.exp(-1 / (0.014 * this.#sr));
    this.#bubbleSweep = Math.exp(Math.log(1.38) / (0.055 * this.#sr));
    this.#bubbleDecay = Math.exp(-1 / (0.058 * this.#sr));
    this.#sample = mergeCoralLagoonSample(emptyCoralLagoonSample(), initialSample);
    this.#targets = computeCoralLagoonTargets(this.#sample);
    this.#rng = new XorShift32(this.#sample.seed || 0x71a4_3d95);
    this.#updateFilters();
    this.#scheduleNextShrimp();
    this.#scheduleNextBubble();
  }

  get sample(): Readonly<CoralLagoonSample> {
    return this.#sample;
  }

  get targets(): Readonly<CoralLagoonTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<CoralLagoonSampleInput> | null | undefined): CoralLagoonTargets {
    const prevSeed = this.#sample.seed;
    mergeCoralLagoonSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = new XorShift32(this.#sample.seed || 0x71a4_3d95);
    }
    this.#targets = computeCoralLagoonTargets(this.#sample);
    this.#updateFilters();
    return this.#targets;
  }

  triggerShrimpSnap(strength = 0.72, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = CORAL_LAGOON_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.19;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.0, 1);
    const freq = clampFinite(profile.shrimpBaseHz * pScale, 1_200, 6_800, profile.shrimpBaseHz);
    const slot = this.#allocVoice();
    this.#vActive[slot] = 1;
    this.#vKind[slot] = 0;
    this.#vPhase[slot] = 0;
    this.#vFreq[slot] = freq;
    // Ultra-crisp snapping-shrimp cavitation crackle (~14 ms decay, downward pitch snap).
    this.#vSweep[slot] = Math.exp(Math.log(0.72) / (0.016 * this.#sr));
    this.#vEnv[slot] = amp;
    this.#vDecay[slot] = Math.exp(-1 / (0.014 * this.#sr));
    this.#vOvertoneRatio[slot] = 2.38;
    this.#setVoicePan(slot, pan);
    this.#shrimpCount += 1;
  }

  triggerReefBubble(strength = 0.7, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = CORAL_LAGOON_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.18;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.0, 1);
    const freq = clampFinite(profile.bubbleBaseHz * pScale, 180, 1_800, profile.bubbleBaseHz);
    const slot = this.#allocVoice();
    this.#vActive[slot] = 1;
    this.#vKind[slot] = 1;
    this.#vPhase[slot] = 0;
    this.#vFreq[slot] = freq;
    // Classic rising-pitch Minnaert bubble chirp (upward 1.38x glide over 55 ms).
    this.#vSweep[slot] = Math.exp(Math.log(1.38) / (0.055 * this.#sr));
    this.#vEnv[slot] = amp;
    this.#vDecay[slot] = Math.exp(-1 / (0.058 * this.#sr));
    this.#vOvertoneRatio[slot] = 2.0;
    this.#setVoicePan(slot, pan);
    this.#bubbleCount += 1;
  }

  reset(): void {
    this.#surfEnv = 0;
    this.#swellEnv = 0;
    this.#masterGain = 0;
    this.#waveLfoPhase = 0;
    this.#surfSvfL.reset();
    this.#surfSvfR.reset();
    this.#swellSvfL.reset();
    this.#swellSvfR.reset();
    this.#vActive.fill(0);
    this.#vEnv.fill(0);
    this.#peakAbs = 0;
    this.#scheduleNextShrimp();
    this.#scheduleNextBubble();
  }

  stats(): CoralLagoonStats {
    let activeVoices = 0;
    for (let i = 0; i < CORAL_LAGOON_MAX_VOICES; i++) {
      if (this.#vActive[i]) activeVoices += 1;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      shrimpCount: this.#shrimpCount,
      bubbleCount: this.#bubbleCount,
      surfEnv: this.#surfEnv,
      swellEnv: this.#swellEnv,
      peakAbs: this.#peakAbs,
    };
  }

  process(outL: Float32Array, outR: Float32Array): void {
    const frames = outR === outL ? outL.length : Math.min(outL.length, outR.length);
    this.#blocks += 1;
    if (frames <= 0) return;
    const t = this.#targets;

    if (t.vacuumSilent || t.optionBSilent) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      this.#surfEnv = 0;
      this.#swellEnv = 0;
      this.#masterGain = 0;
      this.#vActive.fill(0);
      this.#vEnv.fill(0);
      return;
    }

    let anyVoice = false;
    for (let i = 0; i < CORAL_LAGOON_MAX_VOICES; i++) {
      if (this.#vActive[i]) {
        anyVoice = true;
        break;
      }
    }

    if (
      !t.active &&
      !anyVoice &&
      this.#surfEnv < 1e-5 &&
      this.#swellEnv < 1e-5 &&
      this.#masterGain < 1e-5
    ) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      this.#surfEnv = 0;
      this.#swellEnv = 0;
      this.#masterGain = 0;
      return;
    }

    const mono = this.#sample.monoAudio || outR === outL;
    const kernel = getCoralLagoonWasmKernel();
    if (kernel) {
      this.#processWasm(kernel, outL, outR, frames, mono);
      return;
    }

    const smooth = this.#smooth;
    const lfoInc = TWO_PI * 0.14 * this.#invSr;
    const lfoDepth = t.waveLfoDepth;
    let peak = this.#peakAbs;

    for (let n = 0; n < frames; n++) {
      if (t.active) {
        if (t.shrimpRateHz > 0) {
          this.#samplesUntilShrimp -= 1;
          if (this.#samplesUntilShrimp <= 0) {
            const u0 = this.#rng.next() * 0.5 + 0.5;
            const u1 = this.#rng.next();
            const u2 = this.#rng.next() * 0.5 + 0.5;
            this.triggerShrimpSnap(0.32 + 0.52 * u0, u1 * 0.9, 0.78 + 0.5 * u2);
            this.#scheduleNextShrimp();
          }
        }
        if (t.bubbleRateHz > 0) {
          this.#samplesUntilBubble -= 1;
          if (this.#samplesUntilBubble <= 0) {
            const u0 = this.#rng.next() * 0.5 + 0.5;
            const u1 = this.#rng.next();
            const u2 = this.#rng.next() * 0.5 + 0.5;
            this.triggerReefBubble(0.35 + 0.48 * u0, u1 * 0.85, 0.75 + 0.55 * u2);
            this.#scheduleNextBubble();
          }
        }
      }

      this.#surfEnv += (t.surfLevel - this.#surfEnv) * smooth;
      this.#swellEnv += (t.swellLevel - this.#swellEnv) * smooth;
      this.#masterGain += (t.masterGain - this.#masterGain) * smooth;

      let waveMod = 1;
      if (lfoDepth > 0) {
        this.#waveLfoPhase += lfoInc;
        if (this.#waveLfoPhase >= TWO_PI) this.#waveLfoPhase -= TWO_PI;
        waveMod = 1 + lfoDepth * Math.sin(this.#waveLfoPhase);
      }

      const wL = this.#rng.next();
      const wR = this.#rng.next();
      const surfL = this.#surfSvfL.stepBand(wL) * this.#surfEnv * waveMod;
      const surfR = this.#surfSvfR.stepBand(wR) * this.#surfEnv * waveMod;
      const swellL = this.#swellSvfL.stepBand(wL * 0.65 + wR * 0.35) * this.#swellEnv;
      const swellR = this.#swellSvfR.stepBand(wR * 0.65 + wL * 0.35) * this.#swellEnv;

      let vSumL = 0;
      let vSumR = 0;
      for (let v = 0; v < CORAL_LAGOON_MAX_VOICES; v++) {
        if (!this.#vActive[v]) continue;
        const env = (this.#vEnv[v] ?? 0) * (this.#vDecay[v] ?? 0.999);
        if (env < 1e-5) {
          this.#vActive[v] = 0;
          this.#vEnv[v] = 0;
          continue;
        }
        this.#vEnv[v] = env;
        const freq = Math.min(
          7_400,
          Math.max(120, (this.#vFreq[v] ?? 500) * (this.#vSweep[v] ?? 1)),
        );
        this.#vFreq[v] = freq;
        let ph = (this.#vPhase[v] ?? 0) + TWO_PI * freq * this.#invSr;
        if (ph >= TWO_PI) ph -= TWO_PI;
        this.#vPhase[v] = ph;

        const ratio = this.#vOvertoneRatio[v] ?? 2.0;
        const sig =
          this.#vKind[v] === 0
            ? Math.sin(ph) * 0.62 + Math.sin(ph * ratio) * 0.38
            : Math.sin(ph) * 0.84 + Math.sin(ph * ratio) * 0.16;
        const s = sig * env;
        vSumL += s * (this.#vGainL[v] ?? Math.SQRT1_2);
        vSumR += s * (this.#vGainR[v] ?? Math.SQRT1_2);
      }

      const rawL = (surfL + swellL + vSumL) * this.#masterGain;
      const rawR = (surfR + swellR + vSumR) * this.#masterGain;
      let outSampleL = softClip(flushDenormal(rawL));
      let outSampleR = softClip(flushDenormal(rawR));

      if (mono) {
        const m = 0.5 * (outSampleL + outSampleR);
        outSampleL = m;
        outSampleR = m;
      }

      outL[n] = outSampleL;
      if (outR !== outL) outR[n] = outSampleR;

      const aL = outSampleL < 0 ? -outSampleL : outSampleL;
      const aR = outSampleR < 0 ? -outSampleR : outSampleR;
      if (aL > peak) peak = aL;
      if (aR > peak) peak = aR;
    }

    this.#surfEnv = flushDenormal(this.#surfEnv);
    this.#swellEnv = flushDenormal(this.#swellEnv);
    this.#masterGain = flushDenormal(this.#masterGain);
    this.#peakAbs = peak;
  }

  #processWasm(
    kernel: CoralLagoonWasmKernel,
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    mono: boolean,
  ): void {
    const t = this.#targets;
    const profile = CORAL_LAGOON_MODE_PROFILES[this.#sample.mode];
    const sf = kernel.stateF64;
    const si = kernel.stateI32;

    sf[0] = this.#sr;
    sf[1] = this.#invSr;
    sf[2] = this.#smooth;
    sf[3] = TWO_PI * 0.14 * this.#invSr;
    sf[4] = t.waveLfoDepth;
    sf[5] = t.surfLevel;
    sf[6] = t.swellLevel;
    sf[7] = t.masterGain;
    sf[8] = t.shrimpRateHz;
    sf[9] = t.bubbleRateHz;
    sf[10] = profile.shrimpBaseHz;
    sf[11] = profile.bubbleBaseHz;
    sf[12] = this.#shrimpSweep;
    sf[13] = this.#shrimpDecay;
    sf[14] = this.#bubbleSweep;
    sf[15] = this.#bubbleDecay;
    sf[16] = this.#surfEnv;
    sf[17] = this.#swellEnv;
    sf[18] = this.#masterGain;
    sf[19] = this.#waveLfoPhase;
    sf[20] = this.#peakAbs;

    sf[21] = this.#surfSvfL.ic1;
    sf[22] = this.#surfSvfL.ic2;
    sf[23] = this.#surfSvfL.a1;
    sf[24] = this.#surfSvfL.a2;
    sf[25] = this.#surfSvfL.a3;

    sf[26] = this.#surfSvfR.ic1;
    sf[27] = this.#surfSvfR.ic2;
    sf[28] = this.#surfSvfR.a1;
    sf[29] = this.#surfSvfR.a2;
    sf[30] = this.#surfSvfR.a3;

    sf[31] = this.#swellSvfL.ic1;
    sf[32] = this.#swellSvfL.ic2;
    sf[33] = this.#swellSvfL.a1;
    sf[34] = this.#swellSvfL.a2;
    sf[35] = this.#swellSvfL.a3;

    sf[36] = this.#swellSvfR.ic1;
    sf[37] = this.#swellSvfR.ic2;
    sf[38] = this.#swellSvfR.a1;
    sf[39] = this.#swellSvfR.a2;
    sf[40] = this.#swellSvfR.a3;

    si[0] = this.#rng.rng | 0;
    si[1] = this.#samplesUntilShrimp | 0;
    si[2] = this.#samplesUntilBubble | 0;
    si[3] = this.#nextVoice | 0;
    si[4] = this.#shrimpCount | 0;
    si[5] = this.#bubbleCount | 0;
    si[6] = t.active ? 1 : 0;
    si[7] = mono ? 1 : 0;
    si[8] = this.#sample.monoAudio ? 1 : 0;
    si[9] = !t.vacuumSilent && !t.optionBSilent && this.#sample.gain > 1e-4 ? 1 : 0;

    for (let v = 0; v < CORAL_LAGOON_MAX_VOICES; v++) {
      kernel.vActive[v] = this.#vActive[v] ?? 0;
      kernel.vKind[v] = this.#vKind[v] ?? 0;
      kernel.vPhase[v] = this.#vPhase[v] ?? 0;
      kernel.vFreq[v] = this.#vFreq[v] ?? 500;
      kernel.vSweep[v] = this.#vSweep[v] ?? 1;
      kernel.vEnv[v] = this.#vEnv[v] ?? 0;
      kernel.vDecay[v] = this.#vDecay[v] ?? 0.999;
      kernel.vGainL[v] = this.#vGainL[v] ?? Math.SQRT1_2;
      kernel.vGainR[v] = this.#vGainR[v] ?? Math.SQRT1_2;
      kernel.vOvertoneRatio[v] = this.#vOvertoneRatio[v] ?? 2.0;
    }

    for (let offset = 0; offset < frames; offset += CORAL_LAGOON_WASM_MAX_FRAMES) {
      const chunk = Math.min(CORAL_LAGOON_WASM_MAX_FRAMES, frames - offset);
      const isLast = offset + chunk >= frames ? 1 : 0;
      kernel.renderBlock(chunk, isLast);
      kernel.copyOutputs(outL, outR, offset, chunk);
    }

    this.#surfEnv = sf[16] ?? 0;
    this.#swellEnv = sf[17] ?? 0;
    this.#masterGain = sf[18] ?? 0;
    this.#waveLfoPhase = sf[19] ?? 0;
    this.#peakAbs = sf[20] ?? 0;
    this.#surfSvfL.ic1 = sf[21] ?? 0;
    this.#surfSvfL.ic2 = sf[22] ?? 0;
    this.#surfSvfR.ic1 = sf[26] ?? 0;
    this.#surfSvfR.ic2 = sf[27] ?? 0;
    this.#swellSvfL.ic1 = sf[31] ?? 0;
    this.#swellSvfL.ic2 = sf[32] ?? 0;
    this.#swellSvfR.ic1 = sf[36] ?? 0;
    this.#swellSvfR.ic2 = sf[37] ?? 0;

    this.#rng.rng = (si[0] ?? 1) >>> 0;
    this.#samplesUntilShrimp = si[1] ?? 0;
    this.#samplesUntilBubble = si[2] ?? 0;
    this.#nextVoice = si[3] ?? 0;
    this.#shrimpCount = si[4] ?? 0;
    this.#bubbleCount = si[5] ?? 0;

    for (let v = 0; v < CORAL_LAGOON_MAX_VOICES; v++) {
      this.#vActive[v] = kernel.vActive[v] ?? 0;
      this.#vKind[v] = kernel.vKind[v] ?? 0;
      this.#vPhase[v] = kernel.vPhase[v] ?? 0;
      this.#vFreq[v] = kernel.vFreq[v] ?? 0;
      this.#vSweep[v] = kernel.vSweep[v] ?? 1;
      this.#vEnv[v] = kernel.vEnv[v] ?? 0;
      this.#vDecay[v] = kernel.vDecay[v] ?? 0.999;
      this.#vGainL[v] = kernel.vGainL[v] ?? Math.SQRT1_2;
      this.#vGainR[v] = kernel.vGainR[v] ?? Math.SQRT1_2;
      this.#vOvertoneRatio[v] = kernel.vOvertoneRatio[v] ?? 2.0;
    }
  }

  #updateFilters(): void {
    const t = this.#targets;
    this.#surfSvfL.set(t.surfHz, t.surfQ, this.#sr);
    this.#surfSvfR.set(t.surfHz * 1.07, t.surfQ, this.#sr);
    this.#swellSvfL.set(t.swellHz, t.swellQ, this.#sr);
    this.#swellSvfR.set(t.swellHz * 0.94, t.swellQ, this.#sr);
  }

  #allocVoice(): number {
    for (let i = 0; i < CORAL_LAGOON_MAX_VOICES; i++) {
      if (!this.#vActive[i]) return i;
    }
    const idx = this.#nextVoice;
    this.#nextVoice = (this.#nextVoice + 1) % CORAL_LAGOON_MAX_VOICES;
    return idx;
  }

  #setVoicePan(slot: number, pan: number): void {
    const p = this.#sample.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const angle = (p + 1) * 0.25 * Math.PI;
    this.#vGainL[slot] = Math.cos(angle);
    this.#vGainR[slot] = Math.sin(angle);
  }

  #scheduleNextShrimp(): void {
    const rate = this.#targets.shrimpRateHz;
    if (rate <= 0) {
      this.#samplesUntilShrimp = Math.round(this.#sr * 0.5);
      return;
    }
    const u = Math.max(0.15, this.#rng.next() * 0.5 + 0.5);
    const meanSamples = this.#sr / rate;
    this.#samplesUntilShrimp = Math.max(256, Math.round(meanSamples * (0.45 + 1.1 * u)));
  }

  #scheduleNextBubble(): void {
    const rate = this.#targets.bubbleRateHz;
    if (rate <= 0) {
      this.#samplesUntilBubble = Math.round(this.#sr * 0.5);
      return;
    }
    const u = Math.max(0.15, this.#rng.next() * 0.5 + 0.5);
    const meanSamples = this.#sr / rate;
    this.#samplesUntilBubble = Math.max(512, Math.round(meanSamples * (0.45 + 1.1 * u)));
  }
}
