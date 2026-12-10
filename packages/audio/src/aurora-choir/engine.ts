// Zero-allocation procedural DSP engine for `AuroraChoirProcessor` (`arcward-aurora-choir`).
// Synthesizes stereo magnetospheric whisper (`TptSvf` bandpass), 3-partial harmonic glass-ribbon
// choir with WCAG <= 0.16 Hz breathing LFO (bypassed under `reducedMotion`), and a fixed 6-voice
// electrophonic glint & eclipse chime SoA voice pool.
import { clamp01, clampFinite, flushDenormal, TptSvf, XorShift32 } from '../soundscape/dsp.ts';
import {
  AURORA_CHOIR_MAX_VOICES,
  type AuroraChoirSample,
  type AuroraChoirSampleInput,
  type AuroraChoirStats,
  type AuroraChoirTargets,
  computeAuroraChoirTargets,
  emptyAuroraChoirSample,
  mergeAuroraChoirSample,
} from './types.ts';
import {
  AURORA_CHOIR_WASM_MAX_FRAMES,
  type AuroraChoirWasmKernel,
  getAuroraChoirWasmKernel,
} from './wasm/index.ts';

const TWO_PI = Math.PI * 2;
const SMOOTH_TAU_S = 0.045;
const CHOIR_LFO_HZ = 0.14;
const SILENCE_EPS = 1e-6;

function softClip(x: number): number {
  const ax = Math.abs(x);
  if (ax <= 0.72) return x;
  const excess = ax - 0.72;
  const shaped = 0.72 + (0.26 * excess) / (0.26 + excess);
  return x < 0 ? -shaped : shaped;
}

export class AuroraChoirEngine {
  readonly sampleRate: number;
  readonly #sample: AuroraChoirSample;
  #targets: AuroraChoirTargets;
  readonly #rng: XorShift32;
  readonly #rngR: XorShift32;
  readonly #svfL: TptSvf;
  readonly #svfR: TptSvf;

  // Smoothed continuous parameters (45 ms de-zippering).
  #smoothChoir = 0;
  #smoothWhisper = 0;
  #smoothMaster = 0;
  #smoothRootHz = 220;
  #smoothSecondHz = 330;
  #smoothThirdHz = 495;
  #smoothWhisperHz = 1_850;
  #smoothWhisperQ = 1.8;

  // Continuous oscillator phases.
  #phaseRoot = 0;
  #phaseSecond = 0;
  #phaseThird = 0;
  #phaseDetune = 0;
  #phaseLfo = 0;

  // Fixed 6-voice zero-alloc SoA pool for electrophonic glints & eclipse chimes.
  readonly #vActive = new Uint8Array(AURORA_CHOIR_MAX_VOICES);
  readonly #vKind = new Uint8Array(AURORA_CHOIR_MAX_VOICES); // 0 = glint, 1 = eclipse chime
  readonly #vPhase = new Float64Array(AURORA_CHOIR_MAX_VOICES);
  readonly #vPhase2 = new Float64Array(AURORA_CHOIR_MAX_VOICES);
  readonly #vFreq = new Float32Array(AURORA_CHOIR_MAX_VOICES);
  readonly #vEnv = new Float32Array(AURORA_CHOIR_MAX_VOICES);
  readonly #vDecay = new Float32Array(AURORA_CHOIR_MAX_VOICES);
  readonly #vGainL = new Float32Array(AURORA_CHOIR_MAX_VOICES);
  readonly #vGainR = new Float32Array(AURORA_CHOIR_MAX_VOICES);
  #nextVoice = 0;
  #glintCooldownSamples = 0;

  // Telemetry accumulators.
  #blocks = 0;
  #glintCount = 0;
  #chimeCount = 0;
  #choirEnv = 0;
  #whisperEnv = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initial?: Readonly<AuroraChoirSampleInput>) {
    this.sampleRate =
      typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate >= 8_000
        ? Math.min(192_000, sampleRate)
        : 48_000;
    this.#sample = mergeAuroraChoirSample(emptyAuroraChoirSample(), initial);
    this.#targets = computeAuroraChoirTargets(this.#sample);
    this.#rng = new XorShift32(this.#sample.seed);
    this.#rngR = new XorShift32((this.#sample.seed ^ 0x2468_ace1) >>> 0 || 1);
    this.#svfL = new TptSvf();
    this.#svfR = new TptSvf();
    this.#smoothRootHz = this.#targets.rootHz;
    this.#smoothSecondHz = this.#targets.secondHz;
    this.#smoothThirdHz = this.#targets.thirdHz;
    this.#smoothWhisperHz = this.#targets.whisperHz;
    this.#smoothWhisperQ = this.#targets.whisperQ;
    this.#glintCooldownSamples = Math.floor(this.sampleRate * 0.25);
    // Warm static WASM kernel outside the real-time `process()` path so AudioWorklet stays 0-alloc.
    getAuroraChoirWasmKernel();
  }

  get sample(): Readonly<AuroraChoirSample> {
    return this.#sample;
  }

  get targets(): Readonly<AuroraChoirTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<AuroraChoirSampleInput> | null | undefined): AuroraChoirTargets {
    mergeAuroraChoirSample(this.#sample, patch);
    this.#targets = computeAuroraChoirTargets(this.#sample);
    return this.#targets;
  }

  /** Fires a crystalline electrophonic corona glint impulse (zero allocations). */
  triggerCoronaGlint(strength = 0.75, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent) return;
    const s = clamp01(strength);
    if (s <= 0.01) return;
    const slot = this.#allocateSlot();
    const p = clampFinite(pan, -1, 1, 0);
    const scale = clampFinite(pitchScale, 0.5, 2.0, 1);
    const baseHz = (1_480 + (this.#rng.next() * 0.5 + 0.5) * 1_900) * scale;
    this.#vActive[slot] = 1;
    this.#vKind[slot] = 0;
    this.#vPhase[slot] = 0;
    this.#vPhase2[slot] = 0;
    this.#vFreq[slot] = baseHz;
    this.#vEnv[slot] = 0.22 * s;
    // Fast crystalline decay (~140 ms).
    this.#vDecay[slot] = Math.exp(-1 / (this.sampleRate * 0.14));
    const angle = (p * 0.5 + 0.5) * (Math.PI * 0.5);
    this.#vGainL[slot] = Math.cos(angle);
    this.#vGainR[slot] = Math.sin(angle);
    this.#glintCount++;
  }

  /** Fires a resonant fifth-interval shadow-square eclipse chime (zero allocations). */
  triggerEclipseChime(strength = 0.85, pan = 0): void {
    if (this.#targets.vacuumSilent) return;
    const s = clamp01(strength);
    if (s <= 0.01) return;
    const slot = this.#allocateSlot();
    const p = clampFinite(pan, -1, 1, 0);
    const rootHz = this.#targets.rootHz * 2;
    this.#vActive[slot] = 1;
    this.#vKind[slot] = 1;
    this.#vPhase[slot] = 0;
    this.#vPhase2[slot] = 0;
    this.#vFreq[slot] = rootHz;
    this.#vEnv[slot] = 0.28 * s;
    // Long bell-like eclipse bloom (~1.1 s).
    this.#vDecay[slot] = Math.exp(-1 / (this.sampleRate * 1.1));
    const angle = (p * 0.5 + 0.5) * (Math.PI * 0.5);
    this.#vGainL[slot] = Math.cos(angle);
    this.#vGainR[slot] = Math.sin(angle);
    this.#chimeCount++;
  }

  reset(): void {
    this.#smoothChoir = 0;
    this.#smoothWhisper = 0;
    this.#smoothMaster = 0;
    this.#phaseRoot = 0;
    this.#phaseSecond = 0;
    this.#phaseThird = 0;
    this.#phaseDetune = 0;
    this.#phaseLfo = 0;
    this.#svfL.reset();
    this.#svfR.reset();
    this.#vActive.fill(0);
    this.#vEnv.fill(0);
    this.#choirEnv = 0;
    this.#whisperEnv = 0;
    this.#peakAbs = 0;
  }

  stats(): AuroraChoirStats {
    let activeVoices = 0;
    for (let i = 0; i < AURORA_CHOIR_MAX_VOICES; i++) {
      if (this.#vActive[i]) activeVoices++;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      glintCount: this.#glintCount,
      chimeCount: this.#chimeCount,
      choirEnv: this.#choirEnv,
      whisperEnv: this.#whisperEnv,
      peakAbs: this.#peakAbs,
    };
  }

  #allocateSlot(): number {
    for (let i = 0; i < AURORA_CHOIR_MAX_VOICES; i++) {
      const idx = (this.#nextVoice + i) % AURORA_CHOIR_MAX_VOICES;
      if (this.#vActive[idx] === 0) {
        this.#nextVoice = (idx + 1) % AURORA_CHOIR_MAX_VOICES;
        return idx;
      }
    }
    const idx = this.#nextVoice;
    this.#nextVoice = (idx + 1) % AURORA_CHOIR_MAX_VOICES;
    return idx;
  }

  #hasActiveVoices(): boolean {
    for (let i = 0; i < AURORA_CHOIR_MAX_VOICES; i++) {
      if (this.#vActive[i] !== 0) return true;
    }
    return false;
  }

  process(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    this.#blocks++;
    if (frames <= 0) return;

    const t = this.#targets;
    const hasVoices = this.#hasActiveVoices();

    // Exact 0.0000 fast-path when silent/vacuum/idle and all envelopes & voices have drained.
    if (
      !t.active &&
      !hasVoices &&
      this.#smoothChoir <= SILENCE_EPS &&
      this.#smoothWhisper <= SILENCE_EPS &&
      this.#smoothMaster <= SILENCE_EPS
    ) {
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      this.#smoothChoir = 0;
      this.#smoothWhisper = 0;
      this.#smoothMaster = 0;
      this.#choirEnv = 0;
      this.#whisperEnv = 0;
      return;
    }

    const invSr = 1 / this.sampleRate;
    const alpha = 1 - Math.exp(-invSr / SMOOTH_TAU_S);
    const mono = this.#sample.monoAudio;
    const reduced = this.#sample.reducedMotion;
    const lfoInc = reduced ? 0 : TWO_PI * CHOIR_LFO_HZ * invSr;
    const shimmerDepth = t.shimmerDepth;

    // Schedule spontaneous electrophonic glints while aurora/eclipse is active.
    if (t.active && t.glintRateHz > 0) {
      this.#glintCooldownSamples -= frames;
      if (this.#glintCooldownSamples <= 0) {
        const u = Math.max(1e-4, this.#rng.next() * 0.5 + 0.5);
        const intervalS = Math.min(8, Math.max(0.18, -Math.log(u) / t.glintRateHz));
        this.#glintCooldownSamples = Math.floor(intervalS * this.sampleRate);
        const strength = (reduced ? 0.35 : 0.6) * (0.45 + 0.55 * (this.#rng.next() * 0.5 + 0.5));
        const pan = mono ? 0 : this.#rng.next() * 0.85;
        const pitchScale = 0.85 + 0.4 * (this.#rng.next() * 0.5 + 0.5);
        this.triggerCoronaGlint(strength, pan, pitchScale);
      }
    }

    // Update SVF coefficients once per 128-frame block (zero per-sample trig).
    const blockAlpha = 1 - Math.exp(-(frames * invSr) / SMOOTH_TAU_S);
    this.#smoothWhisperHz += (t.whisperHz - this.#smoothWhisperHz) * blockAlpha;
    this.#smoothWhisperQ += (t.whisperQ - this.#smoothWhisperQ) * blockAlpha;
    this.#svfL.set(this.#smoothWhisperHz, this.#smoothWhisperQ, this.sampleRate);
    this.#svfR.set(this.#smoothWhisperHz * 1.03, this.#smoothWhisperQ, this.sampleRate);

    const kernel = getAuroraChoirWasmKernel();
    if (kernel !== null) {
      this.#processWasm(
        kernel,
        outL,
        outR,
        frames,
        t,
        alpha,
        invSr,
        lfoInc,
        shimmerDepth,
        mono,
        this.#hasActiveVoices(),
      );
      return;
    }

    this.#processTs(outL, outR, frames, t, alpha, invSr, lfoInc, shimmerDepth, mono);
  }

  #processWasm(
    kernel: AuroraChoirWasmKernel,
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    t: AuroraChoirTargets,
    alpha: number,
    invSr: number,
    lfoInc: number,
    shimmerDepth: number,
    mono: boolean,
    hasVoices: boolean,
  ): void {
    const S = kernel.stateF64;
    const I = kernel.stateI32;
    const U = kernel.stateU32;

    S[0] = t.choirLevel;
    S[1] = t.whisperLevel;
    S[2] = t.masterGain;
    S[3] = t.rootHz;
    S[4] = t.secondHz;
    S[5] = t.thirdHz;
    S[6] = alpha;
    S[7] = invSr;
    S[8] = lfoInc;
    S[9] = shimmerDepth;
    S[10] = this.#svfL.a1;
    S[11] = this.#svfL.a2;
    S[12] = this.#svfL.a3;
    S[13] = this.#svfR.a1;
    S[14] = this.#svfR.a2;
    S[15] = this.#svfR.a3;

    S[16] = this.#smoothChoir;
    S[17] = this.#smoothWhisper;
    S[18] = this.#smoothMaster;
    S[19] = this.#smoothRootHz;
    S[20] = this.#smoothSecondHz;
    S[21] = this.#smoothThirdHz;
    S[22] = this.#phaseRoot;
    S[23] = this.#phaseSecond;
    S[24] = this.#phaseThird;
    S[25] = this.#phaseDetune;
    S[26] = this.#phaseLfo;
    S[27] = this.#svfL.ic1;
    S[28] = this.#svfL.ic2;
    S[29] = this.#svfR.ic1;
    S[30] = this.#svfR.ic2;

    U[0] = this.#rng.rng >>> 0;
    U[1] = this.#rngR.rng >>> 0;
    I[2] = mono ? 1 : 0;
    I[3] = hasVoices ? 1 : 0;

    if (hasVoices) {
      for (let v = 0; v < AURORA_CHOIR_MAX_VOICES; v++) {
        const active = this.#vActive[v] ?? 0;
        I[4 + v] = active;
        if (active !== 0) {
          I[10 + v] = this.#vKind[v] ?? 0;
          kernel.vPhase[v] = this.#vPhase[v] ?? 0;
          kernel.vPhase2[v] = this.#vPhase2[v] ?? 0;
          kernel.vFreq[v] = this.#vFreq[v] ?? 1_500;
          kernel.vEnv[v] = this.#vEnv[v] ?? 0;
          kernel.vDecay[v] = this.#vDecay[v] ?? 0.999;
          kernel.vGainL[v] = this.#vGainL[v] ?? Math.SQRT1_2;
          kernel.vGainR[v] = this.#vGainR[v] ?? Math.SQRT1_2;
        }
      }
    }

    let blockChoirAcc = 0;
    let blockWhisperAcc = 0;
    let blockPeak = 0;
    for (let offset = 0; offset < frames; offset += AURORA_CHOIR_WASM_MAX_FRAMES) {
      const chunk = Math.min(AURORA_CHOIR_WASM_MAX_FRAMES, frames - offset);
      const flushEnd = offset + chunk >= frames ? 1 : 0;
      kernel.renderBlock(chunk, flushEnd);
      kernel.copyOutputs(outL, outR, offset, chunk);
      blockChoirAcc += S[31] ?? 0;
      blockWhisperAcc += S[32] ?? 0;
      const chunkPeak = S[33] ?? 0;
      if (chunkPeak > blockPeak) blockPeak = chunkPeak;
    }

    this.#smoothChoir = S[16] ?? 0;
    this.#smoothWhisper = S[17] ?? 0;
    this.#smoothMaster = S[18] ?? 0;
    this.#smoothRootHz = S[19] ?? this.#smoothRootHz;
    this.#smoothSecondHz = S[20] ?? this.#smoothSecondHz;
    this.#smoothThirdHz = S[21] ?? this.#smoothThirdHz;
    this.#phaseRoot = S[22] ?? 0;
    this.#phaseSecond = S[23] ?? 0;
    this.#phaseThird = S[24] ?? 0;
    this.#phaseDetune = S[25] ?? 0;
    this.#phaseLfo = S[26] ?? 0;
    this.#svfL.ic1 = S[27] ?? 0;
    this.#svfL.ic2 = S[28] ?? 0;
    this.#svfR.ic1 = S[29] ?? 0;
    this.#svfR.ic2 = S[30] ?? 0;
    this.#rng.rng = (U[0] ?? 1) >>> 0;
    this.#rngR.rng = (U[1] ?? 1) >>> 0;

    if (hasVoices) {
      for (let v = 0; v < AURORA_CHOIR_MAX_VOICES; v++) {
        const active = I[4 + v] ?? 0;
        this.#vActive[v] = active;
        if (active !== 0) {
          this.#vPhase[v] = kernel.vPhase[v] ?? 0;
          this.#vPhase2[v] = kernel.vPhase2[v] ?? 0;
          this.#vEnv[v] = kernel.vEnv[v] ?? 0;
        } else {
          this.#vEnv[v] = 0;
        }
      }
    }

    this.#choirEnv = blockChoirAcc / (frames * 2);
    this.#whisperEnv = blockWhisperAcc / (frames * 2);
    if (blockPeak > this.#peakAbs) this.#peakAbs = blockPeak;
  }

  #processTs(
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    t: AuroraChoirTargets,
    alpha: number,
    invSr: number,
    lfoInc: number,
    shimmerDepth: number,
    mono: boolean,
  ): void {
    let blockChoirAcc = 0;
    let blockWhisperAcc = 0;
    let blockPeak = 0;

    for (let i = 0; i < frames; i++) {
      this.#smoothChoir += (t.choirLevel - this.#smoothChoir) * alpha;
      this.#smoothWhisper += (t.whisperLevel - this.#smoothWhisper) * alpha;
      this.#smoothMaster += (t.masterGain - this.#smoothMaster) * alpha;
      this.#smoothRootHz += (t.rootHz - this.#smoothRootHz) * alpha;
      this.#smoothSecondHz += (t.secondHz - this.#smoothSecondHz) * alpha;
      this.#smoothThirdHz += (t.thirdHz - this.#smoothThirdHz) * alpha;

      // 1. Harmonic Glass-Ribbon Choir (3 consonant partials + subtle stereo detune).
      let choirL = 0;
      let choirR = 0;
      if (this.#smoothChoir > SILENCE_EPS) {
        const lfoMod = shimmerDepth > 0 ? 1 + shimmerDepth * Math.sin(this.#phaseLfo) : 1;
        this.#phaseLfo += lfoInc;
        if (this.#phaseLfo >= TWO_PI) this.#phaseLfo -= TWO_PI;

        const rootInc = TWO_PI * this.#smoothRootHz * invSr;
        const secInc = TWO_PI * this.#smoothSecondHz * invSr;
        const thdInc = TWO_PI * this.#smoothThirdHz * invSr;
        const detInc = TWO_PI * (this.#smoothSecondHz * 1.0028) * invSr;

        const sRoot = Math.sin(this.#phaseRoot);
        const sSec = Math.sin(this.#phaseSecond);
        const sThd = Math.sin(this.#phaseThird);
        const sDet = Math.sin(this.#phaseDetune);

        this.#phaseRoot += rootInc;
        if (this.#phaseRoot >= TWO_PI) this.#phaseRoot -= TWO_PI;
        this.#phaseSecond += secInc;
        if (this.#phaseSecond >= TWO_PI) this.#phaseSecond -= TWO_PI;
        this.#phaseThird += thdInc;
        if (this.#phaseThird >= TWO_PI) this.#phaseThird -= TWO_PI;
        this.#phaseDetune += detInc;
        if (this.#phaseDetune >= TWO_PI) this.#phaseDetune -= TWO_PI;

        const scale = this.#smoothChoir * lfoMod;
        choirL = (sRoot * 0.48 + sSec * 0.34 + sThd * 0.18) * scale;
        choirR = (sRoot * 0.48 + sDet * 0.34 + sThd * 0.18) * scale;
        blockChoirAcc += Math.abs(choirL) + Math.abs(choirR);
      }

      // 2. Magnetospheric Whisper (stereo bandpass shimmer).
      let whispL = 0;
      let whispR = 0;
      if (this.#smoothWhisper > SILENCE_EPS) {
        whispL = this.#svfL.stepBand(this.#rng.next()) * this.#smoothWhisper * 0.45;
        whispR = this.#svfR.stepBand(this.#rngR.next()) * this.#smoothWhisper * 0.45;
        blockWhisperAcc += Math.abs(whispL) + Math.abs(whispR);
      }

      // 3. Fixed 6-voice electrophonic glint & eclipse chime pool.
      let voiceL = 0;
      let voiceR = 0;
      for (let v = 0; v < AURORA_CHOIR_MAX_VOICES; v++) {
        if (this.#vActive[v] === 0) continue;
        const env = this.#vEnv[v] ?? 0;
        if (env <= SILENCE_EPS) {
          this.#vActive[v] = 0;
          this.#vEnv[v] = 0;
          continue;
        }
        const f = this.#vFreq[v] ?? 1_500;
        const ph = this.#vPhase[v] ?? 0;
        let sig = Math.sin(ph);
        if (this.#vKind[v] === 1) {
          // Eclipse chime adds pure fifth harmonic partial.
          const ph2 = this.#vPhase2[v] ?? 0;
          sig = sig * 0.65 + Math.sin(ph2) * 0.35;
          let nextPh2 = ph2 + TWO_PI * (f * 1.5) * invSr;
          if (nextPh2 >= TWO_PI) nextPh2 -= TWO_PI;
          this.#vPhase2[v] = nextPh2;
        }
        let nextPh = ph + TWO_PI * f * invSr;
        if (nextPh >= TWO_PI) nextPh -= TWO_PI;
        this.#vPhase[v] = nextPh;

        const out = sig * env;
        voiceL += out * (this.#vGainL[v] ?? Math.SQRT1_2);
        voiceR += out * (this.#vGainR[v] ?? Math.SQRT1_2);
        this.#vEnv[v] = flushDenormal(env * (this.#vDecay[v] ?? 0.999));
      }

      const master = this.#smoothMaster;
      let l = (choirL + whispL + voiceL) * master;
      let r = (choirR + whispR + voiceR) * master;
      if (mono) {
        const m = (l + r) * 0.5;
        l = m;
        r = m;
      }

      l = softClip(Number.isFinite(l) ? flushDenormal(l) : 0);
      r = softClip(Number.isFinite(r) ? flushDenormal(r) : 0);
      outL[i] = l;
      outR[i] = r;

      const absL = Math.abs(l);
      const absR = Math.abs(r);
      if (absL > blockPeak) blockPeak = absL;
      if (absR > blockPeak) blockPeak = absR;
    }

    this.#smoothChoir = flushDenormal(this.#smoothChoir);
    this.#smoothWhisper = flushDenormal(this.#smoothWhisper);
    this.#smoothMaster = flushDenormal(this.#smoothMaster);
    this.#choirEnv = blockChoirAcc / (frames * 2);
    this.#whisperEnv = blockWhisperAcc / (frames * 2);
    if (blockPeak > this.#peakAbs) this.#peakAbs = blockPeak;
  }
}
