// Zero-allocation procedural DSP engine for `RedwoodCanopyProcessor`
// (`arcward-redwood-canopy`, 31st procedural AudioWorklet, M3 ancient redwood groves & cloud forests).
// Synthesizes cathedral needle wind soughing, deep resonant timber trunk sway, condensate needle
// drips, and dusk forest calls with strict vacuum / Option B / wrecked silence.
import {
  clamp01,
  clampFinite,
  flushDenormal,
  TptSvf,
  TWO_PI,
  XorShift32,
} from '../soundscape/dsp.ts';
import {
  computeRedwoodCanopyTargets,
  emptyRedwoodCanopySample,
  mergeRedwoodCanopySample,
  REDWOOD_CANOPY_MAX_VOICES,
  REDWOOD_CANOPY_MODE_PROFILES,
  type RedwoodCanopySample,
  type RedwoodCanopySampleInput,
  type RedwoodCanopyStats,
  type RedwoodCanopyTargets,
} from './types.ts';
import {
  getRedwoodCanopyWasmKernel,
  REDWOOD_CANOPY_WASM_MAX_FRAMES,
  type RedwoodCanopyWasmKernel,
} from './wasm/index.ts';

function softClip(x: number): number {
  const a = x < 0 ? -x : x;
  if (a <= 0.75) return x;
  return x / (1 + 0.35 * (a - 0.75));
}

export class RedwoodCanopyEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smooth: number;
  readonly #dripSweep: number;
  readonly #dripDecay: number;
  readonly #callSweep: number;
  readonly #callDecay: number;
  readonly #sample: RedwoodCanopySample;
  #targets: RedwoodCanopyTargets;
  #rng: XorShift32;

  readonly #needleSvfL = new TptSvf();
  readonly #needleSvfR = new TptSvf();
  readonly #trunkSvfL = new TptSvf();
  readonly #trunkSvfR = new TptSvf();

  // Smoothed continuous bed envelopes.
  #needleEnv = 0;
  #trunkEnv = 0;
  #masterGain = 0;
  #swayLfoPhase = 0;

  // Fixed SoA 6-voice transient pool (kind 0 = needle condensate drip, kind 1 = forest canopy call).
  readonly #vActive = new Uint8Array(REDWOOD_CANOPY_MAX_VOICES);
  readonly #vKind = new Uint8Array(REDWOOD_CANOPY_MAX_VOICES);
  readonly #vPhase = new Float32Array(REDWOOD_CANOPY_MAX_VOICES);
  readonly #vFreq = new Float32Array(REDWOOD_CANOPY_MAX_VOICES);
  readonly #vSweep = new Float32Array(REDWOOD_CANOPY_MAX_VOICES);
  readonly #vEnv = new Float32Array(REDWOOD_CANOPY_MAX_VOICES);
  readonly #vDecay = new Float32Array(REDWOOD_CANOPY_MAX_VOICES);
  readonly #vGainL = new Float32Array(REDWOOD_CANOPY_MAX_VOICES);
  readonly #vGainR = new Float32Array(REDWOOD_CANOPY_MAX_VOICES);
  readonly #vModPhase = new Float32Array(REDWOOD_CANOPY_MAX_VOICES);
  readonly #vModRate = new Float32Array(REDWOOD_CANOPY_MAX_VOICES);
  #nextVoice = 0;

  // Deterministic inter-arrival timers (in samples).
  #samplesUntilDrip = 0;
  #samplesUntilCall = 0;

  // Telemetry stats.
  #blocks = 0;
  #dripCount = 0;
  #callCount = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<RedwoodCanopySampleInput>) {
    this.#sr = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#smooth = 1 - Math.exp(-1 / (0.05 * this.#sr));
    this.#dripSweep = Math.exp(Math.log(1.38) / (0.028 * this.#sr));
    this.#dripDecay = Math.exp(-1 / (0.024 * this.#sr));
    this.#callSweep = Math.exp(Math.log(0.9) / (0.3 * this.#sr));
    this.#callDecay = Math.exp(-1 / (0.19 * this.#sr));
    this.#sample = mergeRedwoodCanopySample(emptyRedwoodCanopySample(), initialSample);
    this.#targets = computeRedwoodCanopyTargets(this.#sample);
    this.#rng = new XorShift32(this.#sample.seed || 0x3b6d_8a27);
    this.#updateFilters();
    this.#scheduleNextDrip();
    this.#scheduleNextCall();
  }

  get sample(): Readonly<RedwoodCanopySample> {
    return this.#sample;
  }

  get targets(): Readonly<RedwoodCanopyTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<RedwoodCanopySampleInput> | null | undefined): RedwoodCanopyTargets {
    const prevSeed = this.#sample.seed;
    mergeRedwoodCanopySample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = new XorShift32(this.#sample.seed || 0x3b6d_8a27);
    }
    this.#targets = computeRedwoodCanopyTargets(this.#sample);
    this.#updateFilters();
    return this.#targets;
  }

  triggerNeedleDrip(strength = 0.72, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = REDWOOD_CANOPY_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.22;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.2, 1);
    const freq = clampFinite(profile.dripBaseHz * pScale, 360, 3_600, profile.dripBaseHz);
    const slot = this.#allocVoice();
    this.#vActive[slot] = 1;
    this.#vKind[slot] = 0;
    this.#vPhase[slot] = 0;
    this.#vFreq[slot] = freq;
    // Crisp high-foliage droplet plink with brief upward cavity-bounce chirp.
    this.#vSweep[slot] = Math.exp(Math.log(1.38) / (0.028 * this.#sr));
    this.#vEnv[slot] = amp;
    this.#vDecay[slot] = Math.exp(-1 / (0.024 * this.#sr));
    this.#vModPhase[slot] = 0;
    this.#vModRate[slot] = 0;
    this.#setVoicePan(slot, pan);
    this.#dripCount += 1;
  }

  triggerCanopyCall(strength = 0.68, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = REDWOOD_CANOPY_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.16;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.0, 1);
    const duskShift = 1 - 0.24 * this.#sample.duskFactor;
    const freq = clampFinite(
      profile.callBaseHz * duskShift * pScale,
      260,
      3_200,
      profile.callBaseHz,
    );
    const slot = this.#allocVoice();
    this.#vActive[slot] = 1;
    this.#vKind[slot] = 1;
    this.#vPhase[slot] = 0;
    this.#vFreq[slot] = freq;
    // Soft hollow owl/thrush downward glide across the grove.
    this.#vSweep[slot] = Math.exp(Math.log(0.9) / (0.3 * this.#sr));
    this.#vEnv[slot] = amp;
    this.#vDecay[slot] = Math.exp(-1 / (0.19 * this.#sr));
    this.#vModPhase[slot] = 0;
    this.#vModRate[slot] = this.#sample.reducedMotion ? 0 : 7.5;
    this.#setVoicePan(slot, pan);
    this.#callCount += 1;
  }

  reset(): void {
    this.#needleEnv = 0;
    this.#trunkEnv = 0;
    this.#masterGain = 0;
    this.#swayLfoPhase = 0;
    this.#needleSvfL.reset();
    this.#needleSvfR.reset();
    this.#trunkSvfL.reset();
    this.#trunkSvfR.reset();
    this.#vActive.fill(0);
    this.#vEnv.fill(0);
    this.#peakAbs = 0;
    this.#scheduleNextDrip();
    this.#scheduleNextCall();
  }

  stats(): RedwoodCanopyStats {
    let activeVoices = 0;
    for (let i = 0; i < REDWOOD_CANOPY_MAX_VOICES; i++) {
      if (this.#vActive[i]) activeVoices += 1;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      dripCount: this.#dripCount,
      callCount: this.#callCount,
      needleEnv: this.#needleEnv,
      trunkEnv: this.#trunkEnv,
      peakAbs: this.#peakAbs,
    };
  }

  process(outL: Float32Array, outR: Float32Array): void {
    const frames = outR === outL ? outL.length : Math.min(outL.length, outR.length);
    this.#blocks += 1;
    const t = this.#targets;

    if (t.vacuumSilent || t.optionBSilent) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      this.#needleEnv = 0;
      this.#trunkEnv = 0;
      this.#masterGain = 0;
      this.#vActive.fill(0);
      this.#vEnv.fill(0);
      return;
    }

    let anyVoice = false;
    for (let i = 0; i < REDWOOD_CANOPY_MAX_VOICES; i++) {
      if (this.#vActive[i]) {
        anyVoice = true;
        break;
      }
    }

    if (
      !t.active &&
      !anyVoice &&
      this.#needleEnv < 1e-5 &&
      this.#trunkEnv < 1e-5 &&
      this.#masterGain < 1e-5
    ) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      this.#needleEnv = 0;
      this.#trunkEnv = 0;
      this.#masterGain = 0;
      return;
    }

    if (frames <= 0) return;

    const mono = this.#sample.monoAudio || outR === outL;
    const smooth = this.#smooth;
    const lfoInc = TWO_PI * 0.09 * this.#invSr;
    const lfoDepth = t.swayLfoDepth;

    const wasmKernel = getRedwoodCanopyWasmKernel();
    if (wasmKernel !== null) {
      this.#processWasm(wasmKernel, outL, outR, frames, mono, smooth, lfoInc, lfoDepth);
      return;
    }

    let peak = this.#peakAbs;

    for (let n = 0; n < frames; n++) {
      if (t.active) {
        if (t.dripRateHz > 0) {
          this.#samplesUntilDrip -= 1;
          if (this.#samplesUntilDrip <= 0) {
            const u0 = this.#rng.next() * 0.5 + 0.5;
            const u1 = this.#rng.next();
            const u2 = this.#rng.next() * 0.5 + 0.5;
            this.triggerNeedleDrip(0.4 + 0.45 * u0, u1 * 0.85, 0.78 + 0.55 * u2);
            this.#scheduleNextDrip();
          }
        }
        if (t.callRateHz > 0) {
          this.#samplesUntilCall -= 1;
          if (this.#samplesUntilCall <= 0) {
            const u0 = this.#rng.next() * 0.5 + 0.5;
            const u1 = this.#rng.next();
            const u2 = this.#rng.next() * 0.5 + 0.5;
            this.triggerCanopyCall(0.38 + 0.42 * u0, u1 * 0.9, 0.85 + 0.32 * u2);
            this.#scheduleNextCall();
          }
        }
      }

      this.#needleEnv += (t.needleLevel - this.#needleEnv) * smooth;
      this.#trunkEnv += (t.trunkLevel - this.#trunkEnv) * smooth;
      this.#masterGain += (t.masterGain - this.#masterGain) * smooth;

      let swayMod = 1;
      if (lfoDepth > 0) {
        this.#swayLfoPhase += lfoInc;
        if (this.#swayLfoPhase >= TWO_PI) this.#swayLfoPhase -= TWO_PI;
        swayMod = 1 + lfoDepth * Math.sin(this.#swayLfoPhase);
      }

      const wL = this.#rng.next();
      const wR = this.#rng.next();
      const needleL = this.#needleSvfL.stepBand(wL) * this.#needleEnv * swayMod;
      const needleR = this.#needleSvfR.stepBand(wR) * this.#needleEnv * swayMod;
      const trunkL = this.#trunkSvfL.stepBand(wL * 0.75 + wR * 0.25) * this.#trunkEnv;
      const trunkR = this.#trunkSvfR.stepBand(wR * 0.75 + wL * 0.25) * this.#trunkEnv;

      let vSumL = 0;
      let vSumR = 0;
      for (let v = 0; v < REDWOOD_CANOPY_MAX_VOICES; v++) {
        if (!this.#vActive[v]) continue;
        const env = (this.#vEnv[v] ?? 0) * (this.#vDecay[v] ?? 0.999);
        if (env < 1e-5) {
          this.#vActive[v] = 0;
          this.#vEnv[v] = 0;
          continue;
        }
        this.#vEnv[v] = env;
        const freq = Math.min(
          4_800,
          Math.max(120, (this.#vFreq[v] ?? 600) * (this.#vSweep[v] ?? 1)),
        );
        this.#vFreq[v] = freq;
        let ph = (this.#vPhase[v] ?? 0) + TWO_PI * freq * this.#invSr;
        if (ph >= TWO_PI) ph -= TWO_PI;
        this.#vPhase[v] = ph;

        let sig = Math.sin(ph);
        if (this.#vKind[v] === 1) {
          const modRate = this.#vModRate[v] ?? 0;
          if (modRate > 0) {
            let mph = (this.#vModPhase[v] ?? 0) + TWO_PI * modRate * this.#invSr;
            if (mph >= TWO_PI) mph -= TWO_PI;
            this.#vModPhase[v] = mph;
            sig *= 0.78 + 0.22 * Math.sin(mph);
          }
          sig = sig * 0.85 + Math.sin(ph * 1.5) * 0.15;
        }
        const s = sig * env;
        vSumL += s * (this.#vGainL[v] ?? Math.SQRT1_2);
        vSumR += s * (this.#vGainR[v] ?? Math.SQRT1_2);
      }

      const rawL = (needleL + trunkL + vSumL) * this.#masterGain;
      const rawR = (needleR + trunkR + vSumR) * this.#masterGain;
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

    this.#needleEnv = flushDenormal(this.#needleEnv);
    this.#trunkEnv = flushDenormal(this.#trunkEnv);
    this.#masterGain = flushDenormal(this.#masterGain);
    this.#peakAbs = peak;
  }

  #processWasm(
    kernel: RedwoodCanopyWasmKernel,
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    mono: boolean,
    smooth: number,
    lfoInc: number,
    lfoDepth: number,
  ): void {
    const t = this.#targets;
    const profile = REDWOOD_CANOPY_MODE_PROFILES[this.#sample.mode];
    const S = kernel.stateF64;
    const I = kernel.stateI32;

    S[0] = t.needleLevel;
    S[1] = t.trunkLevel;
    S[2] = t.masterGain;
    S[3] = t.dripRateHz;
    S[4] = t.callRateHz;
    S[5] = lfoDepth;
    S[6] = smooth;
    S[7] = lfoInc;

    S[8] = this.#sr;
    S[9] = this.#invSr;
    S[10] = profile.dripBaseHz;
    S[11] = this.#dripSweep;
    S[12] = this.#dripDecay;
    S[13] = profile.callBaseHz * (1 - 0.24 * this.#sample.duskFactor);
    S[14] = this.#callSweep;
    S[15] = this.#callDecay;
    S[16] = this.#sample.reducedMotion ? 0 : 7.5;

    S[17] = this.#needleEnv;
    S[18] = this.#trunkEnv;
    S[19] = this.#masterGain;
    S[20] = this.#swayLfoPhase;
    S[21] = this.#peakAbs;

    S[22] = this.#needleSvfL.ic1;
    S[23] = this.#needleSvfL.ic2;
    S[24] = this.#needleSvfL.a1;
    S[25] = this.#needleSvfL.a2;
    S[26] = this.#needleSvfL.a3;

    S[27] = this.#needleSvfR.ic1;
    S[28] = this.#needleSvfR.ic2;
    S[29] = this.#needleSvfR.a1;
    S[30] = this.#needleSvfR.a2;
    S[31] = this.#needleSvfR.a3;

    S[32] = this.#trunkSvfL.ic1;
    S[33] = this.#trunkSvfL.ic2;
    S[34] = this.#trunkSvfL.a1;
    S[35] = this.#trunkSvfL.a2;
    S[36] = this.#trunkSvfL.a3;

    S[37] = this.#trunkSvfR.ic1;
    S[38] = this.#trunkSvfR.ic2;
    S[39] = this.#trunkSvfR.a1;
    S[40] = this.#trunkSvfR.a2;
    S[41] = this.#trunkSvfR.a3;

    I[0] = this.#rng.rng | 0;
    I[1] = t.active ? 1 : 0;
    I[2] = mono ? 1 : 0;
    I[3] = this.#sample.monoAudio ? 1 : 0;
    I[4] = this.#samplesUntilDrip | 0;
    I[5] = this.#samplesUntilCall | 0;
    I[6] = this.#nextVoice | 0;
    I[7] = this.#dripCount | 0;
    I[8] = this.#callCount | 0;

    for (let v = 0; v < REDWOOD_CANOPY_MAX_VOICES; v++) {
      kernel.vActive[v] = this.#vActive[v] ?? 0;
      kernel.vKind[v] = this.#vKind[v] ?? 0;
      kernel.vPhase[v] = this.#vPhase[v] ?? 0;
      kernel.vFreq[v] = this.#vFreq[v] ?? 0;
      kernel.vSweep[v] = this.#vSweep[v] ?? 1;
      kernel.vEnv[v] = this.#vEnv[v] ?? 0;
      kernel.vDecay[v] = this.#vDecay[v] ?? 0.999;
      kernel.vGainL[v] = this.#vGainL[v] ?? Math.SQRT1_2;
      kernel.vGainR[v] = this.#vGainR[v] ?? Math.SQRT1_2;
      kernel.vModPhase[v] = this.#vModPhase[v] ?? 0;
      kernel.vModRate[v] = this.#vModRate[v] ?? 0;
    }

    let offset = 0;
    while (offset < frames) {
      const chunk = Math.min(REDWOOD_CANOPY_WASM_MAX_FRAMES, frames - offset);
      const isLast = offset + chunk >= frames ? 1 : 0;
      kernel.renderBlock(chunk, isLast);
      kernel.copyOutputs(outL, outR, offset, chunk);
      offset += chunk;
    }

    this.#needleEnv = S[17] ?? 0;
    this.#trunkEnv = S[18] ?? 0;
    this.#masterGain = S[19] ?? 0;
    this.#swayLfoPhase = S[20] ?? 0;
    this.#peakAbs = S[21] ?? 0;

    this.#needleSvfL.ic1 = S[22] ?? 0;
    this.#needleSvfL.ic2 = S[23] ?? 0;
    this.#needleSvfR.ic1 = S[27] ?? 0;
    this.#needleSvfR.ic2 = S[28] ?? 0;
    this.#trunkSvfL.ic1 = S[32] ?? 0;
    this.#trunkSvfL.ic2 = S[33] ?? 0;
    this.#trunkSvfR.ic1 = S[37] ?? 0;
    this.#trunkSvfR.ic2 = S[38] ?? 0;

    this.#rng.rng = (I[0] ?? 1) >>> 0;
    this.#samplesUntilDrip = I[4] ?? 0;
    this.#samplesUntilCall = I[5] ?? 0;
    this.#nextVoice = I[6] ?? 0;
    this.#dripCount = I[7] ?? 0;
    this.#callCount = I[8] ?? 0;

    for (let v = 0; v < REDWOOD_CANOPY_MAX_VOICES; v++) {
      this.#vActive[v] = kernel.vActive[v] ?? 0;
      this.#vKind[v] = kernel.vKind[v] ?? 0;
      this.#vPhase[v] = kernel.vPhase[v] ?? 0;
      this.#vFreq[v] = kernel.vFreq[v] ?? 0;
      this.#vSweep[v] = kernel.vSweep[v] ?? 1;
      this.#vEnv[v] = kernel.vEnv[v] ?? 0;
      this.#vDecay[v] = kernel.vDecay[v] ?? 0.999;
      this.#vGainL[v] = kernel.vGainL[v] ?? Math.SQRT1_2;
      this.#vGainR[v] = kernel.vGainR[v] ?? Math.SQRT1_2;
      this.#vModPhase[v] = kernel.vModPhase[v] ?? 0;
      this.#vModRate[v] = kernel.vModRate[v] ?? 0;
    }
  }

  #updateFilters(): void {
    const t = this.#targets;
    this.#needleSvfL.set(t.needleHz, t.needleQ, this.#sr);
    this.#needleSvfR.set(t.needleHz * 1.05, t.needleQ, this.#sr);
    this.#trunkSvfL.set(t.trunkHz, t.trunkQ, this.#sr);
    this.#trunkSvfR.set(t.trunkHz * 0.94, t.trunkQ, this.#sr);
  }

  #allocVoice(): number {
    for (let i = 0; i < REDWOOD_CANOPY_MAX_VOICES; i++) {
      if (!this.#vActive[i]) return i;
    }
    const idx = this.#nextVoice;
    this.#nextVoice = (this.#nextVoice + 1) % REDWOOD_CANOPY_MAX_VOICES;
    return idx;
  }

  #setVoicePan(slot: number, pan: number): void {
    const p = this.#sample.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const angle = (p + 1) * 0.25 * Math.PI;
    this.#vGainL[slot] = Math.cos(angle);
    this.#vGainR[slot] = Math.sin(angle);
  }

  #scheduleNextDrip(): void {
    const rate = this.#targets.dripRateHz;
    if (rate <= 0) {
      this.#samplesUntilDrip = Math.round(this.#sr * 0.5);
      return;
    }
    const u = Math.max(0.15, this.#rng.next() * 0.5 + 0.5);
    this.#samplesUntilDrip = Math.max(64, Math.round((this.#sr / rate) * (0.45 + 1.1 * u)));
  }

  #scheduleNextCall(): void {
    const rate = this.#targets.callRateHz;
    if (rate <= 0) {
      this.#samplesUntilCall = Math.round(this.#sr * 1.2);
      return;
    }
    const u = Math.max(0.15, this.#rng.next() * 0.5 + 0.5);
    this.#samplesUntilCall = Math.max(256, Math.round((this.#sr / rate) * (0.5 + 1.25 * u)));
  }
}
