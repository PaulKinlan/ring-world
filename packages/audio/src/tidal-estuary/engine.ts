// Zero-allocation procedural DSP engine for `TidalEstuaryProcessor`
// (`arcward-tidal-estuary`, 30th procedural AudioWorklet, M3 wetlands & estuaries).
// Synthesizes stereo brackish tide surge, cordgrass/mangrove reed wind rustle, rising-pitch
// mudflat bubble pops, and dusk marsh calls with strict vacuum / Option B / wrecked silence.
import {
  clamp01,
  clampFinite,
  flushDenormal,
  TptSvf,
  TWO_PI,
  XorShift32,
} from '../soundscape/dsp.ts';
import {
  computeTidalEstuaryTargets,
  emptyTidalEstuarySample,
  mergeTidalEstuarySample,
  TIDAL_ESTUARY_MAX_VOICES,
  TIDAL_ESTUARY_MODE_PROFILES,
  type TidalEstuarySample,
  type TidalEstuarySampleInput,
  type TidalEstuaryStats,
  type TidalEstuaryTargets,
} from './types.ts';

function softClip(x: number): number {
  const a = x < 0 ? -x : x;
  if (a <= 0.75) return x;
  return x / (1 + 0.35 * (a - 0.75));
}

export class TidalEstuaryEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #sample: TidalEstuarySample;
  #targets: TidalEstuaryTargets;
  #rng: XorShift32;

  readonly #reedSvfL = new TptSvf();
  readonly #reedSvfR = new TptSvf();
  readonly #tideSvfL = new TptSvf();
  readonly #tideSvfR = new TptSvf();

  // Smoothed continuous bed parameters.
  #reedEnv = 0;
  #tideEnv = 0;
  #masterGain = 0;
  #tideLfoPhase = 0;

  // Fixed SoA 6-voice transient pool (kind 0 = mudflat bubble pop, kind 1 = marsh/shorebird call).
  readonly #vActive = new Uint8Array(TIDAL_ESTUARY_MAX_VOICES);
  readonly #vKind = new Uint8Array(TIDAL_ESTUARY_MAX_VOICES);
  readonly #vPhase = new Float32Array(TIDAL_ESTUARY_MAX_VOICES);
  readonly #vFreq = new Float32Array(TIDAL_ESTUARY_MAX_VOICES);
  readonly #vSweep = new Float32Array(TIDAL_ESTUARY_MAX_VOICES);
  readonly #vEnv = new Float32Array(TIDAL_ESTUARY_MAX_VOICES);
  readonly #vDecay = new Float32Array(TIDAL_ESTUARY_MAX_VOICES);
  readonly #vGainL = new Float32Array(TIDAL_ESTUARY_MAX_VOICES);
  readonly #vGainR = new Float32Array(TIDAL_ESTUARY_MAX_VOICES);
  readonly #vModPhase = new Float32Array(TIDAL_ESTUARY_MAX_VOICES);
  readonly #vModRate = new Float32Array(TIDAL_ESTUARY_MAX_VOICES);
  #nextVoice = 0;

  // Deterministic inter-arrival timers (in samples).
  #samplesUntilBubble = 0;
  #samplesUntilCall = 0;

  // Telemetry stats.
  #blocks = 0;
  #bubbleCount = 0;
  #callCount = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<TidalEstuarySampleInput>) {
    this.#sr = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#sample = mergeTidalEstuarySample(emptyTidalEstuarySample(), initialSample);
    this.#targets = computeTidalEstuaryTargets(this.#sample);
    this.#rng = new XorShift32(this.#sample.seed || 0x4e8c_19a5);
    this.#updateFilters();
    this.#scheduleNextBubble();
    this.#scheduleNextCall();
  }

  get sample(): Readonly<TidalEstuarySample> {
    return this.#sample;
  }

  get targets(): Readonly<TidalEstuaryTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<TidalEstuarySampleInput> | null | undefined): TidalEstuaryTargets {
    const prevSeed = this.#sample.seed;
    mergeTidalEstuarySample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = new XorShift32(this.#sample.seed || 0x4e8c_19a5);
    }
    this.#targets = computeTidalEstuaryTargets(this.#sample);
    this.#updateFilters();
    return this.#targets;
  }

  triggerMudBubble(strength = 0.75, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = TIDAL_ESTUARY_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.24;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.2, 1);
    const freq = clampFinite(profile.bubbleBaseHz * pScale, 180, 2_800, profile.bubbleBaseHz);
    const slot = this.#allocVoice();
    this.#vActive[slot] = 1;
    this.#vKind[slot] = 0;
    this.#vPhase[slot] = 0;
    this.#vFreq[slot] = freq;
    // Classic upward meniscus-collapse pitch chirp (per-sample multiplicative sweep).
    this.#vSweep[slot] = Math.exp(Math.log(1.65) / (0.045 * this.#sr));
    this.#vEnv[slot] = amp;
    this.#vDecay[slot] = Math.exp(-1 / (0.036 * this.#sr));
    this.#vModPhase[slot] = 0;
    this.#vModRate[slot] = 0;
    this.#setVoicePan(slot, pan);
    this.#bubbleCount += 1;
  }

  triggerMarshCall(strength = 0.7, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = TIDAL_ESTUARY_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.16;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.0, 1);
    const freq = clampFinite(profile.callBaseHz * pScale, 320, 3_600, profile.callBaseHz);
    const slot = this.#allocVoice();
    this.#vActive[slot] = 1;
    this.#vKind[slot] = 1;
    this.#vPhase[slot] = 0;
    this.#vFreq[slot] = freq;
    // Gentle downward melodic inflected trill.
    this.#vSweep[slot] = Math.exp(Math.log(0.92) / (0.24 * this.#sr));
    this.#vEnv[slot] = amp;
    this.#vDecay[slot] = Math.exp(-1 / (0.14 * this.#sr));
    this.#vModPhase[slot] = 0;
    this.#vModRate[slot] = this.#sample.reducedMotion ? 0 : 18;
    this.#setVoicePan(slot, pan);
    this.#callCount += 1;
  }

  reset(): void {
    this.#reedEnv = 0;
    this.#tideEnv = 0;
    this.#masterGain = 0;
    this.#tideLfoPhase = 0;
    this.#reedSvfL.reset();
    this.#reedSvfR.reset();
    this.#tideSvfL.reset();
    this.#tideSvfR.reset();
    this.#vActive.fill(0);
    this.#vEnv.fill(0);
    this.#peakAbs = 0;
    this.#scheduleNextBubble();
    this.#scheduleNextCall();
  }

  stats(): TidalEstuaryStats {
    let activeVoices = 0;
    for (let i = 0; i < TIDAL_ESTUARY_MAX_VOICES; i++) {
      if (this.#vActive[i]) activeVoices += 1;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      bubbleCount: this.#bubbleCount,
      callCount: this.#callCount,
      tideEnv: this.#tideEnv,
      reedEnv: this.#reedEnv,
      peakAbs: this.#peakAbs,
    };
  }

  process(outL: Float32Array, outR: Float32Array): void {
    const frames = outL.length;
    this.#blocks += 1;
    const t = this.#targets;

    if (t.vacuumSilent || t.optionBSilent) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      this.#reedEnv = 0;
      this.#tideEnv = 0;
      this.#masterGain = 0;
      this.#vActive.fill(0);
      this.#vEnv.fill(0);
      return;
    }

    let anyVoice = false;
    for (let i = 0; i < TIDAL_ESTUARY_MAX_VOICES; i++) {
      if (this.#vActive[i]) {
        anyVoice = true;
        break;
      }
    }

    if (
      !t.active &&
      !anyVoice &&
      this.#reedEnv < 1e-5 &&
      this.#tideEnv < 1e-5 &&
      this.#masterGain < 1e-5
    ) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      this.#reedEnv = 0;
      this.#tideEnv = 0;
      this.#masterGain = 0;
      return;
    }

    const mono = this.#sample.monoAudio || outR === outL;
    const smooth = 1 - Math.exp(-1 / (0.045 * this.#sr));
    const lfoInc = TWO_PI * 0.11 * this.#invSr;
    const lfoDepth = t.tideLfoDepth;
    let peak = this.#peakAbs;

    for (let n = 0; n < frames; n++) {
      // Autonomous mudflat bubbles & dusk marsh calls when active.
      if (t.active) {
        if (t.bubbleRateHz > 0) {
          this.#samplesUntilBubble -= 1;
          if (this.#samplesUntilBubble <= 0) {
            const u0 = this.#rng.next() * 0.5 + 0.5;
            const u1 = this.#rng.next();
            const u2 = this.#rng.next() * 0.5 + 0.5;
            this.triggerMudBubble(0.45 + 0.45 * u0, u1 * 0.85, 0.72 + 0.65 * u2);
            this.#scheduleNextBubble();
          }
        }
        if (t.callRateHz > 0) {
          this.#samplesUntilCall -= 1;
          if (this.#samplesUntilCall <= 0) {
            const u0 = this.#rng.next() * 0.5 + 0.5;
            const u1 = this.#rng.next();
            const u2 = this.#rng.next() * 0.5 + 0.5;
            this.triggerMarshCall(0.4 + 0.45 * u0, u1 * 0.9, 0.85 + 0.35 * u2);
            this.#scheduleNextCall();
          }
        }
      }

      this.#reedEnv += (t.reedLevel - this.#reedEnv) * smooth;
      this.#tideEnv += (t.tideLevel - this.#tideEnv) * smooth;
      this.#masterGain += (t.masterGain - this.#masterGain) * smooth;

      let tideMod = 1;
      if (lfoDepth > 0) {
        this.#tideLfoPhase += lfoInc;
        if (this.#tideLfoPhase >= TWO_PI) this.#tideLfoPhase -= TWO_PI;
        tideMod = 1 + lfoDepth * Math.sin(this.#tideLfoPhase);
      }

      const wL = this.#rng.next();
      const wR = this.#rng.next();
      const reedL = this.#reedSvfL.stepBand(wL) * this.#reedEnv;
      const reedR = this.#reedSvfR.stepBand(wR) * this.#reedEnv;
      const tideL = this.#tideSvfL.stepBand(wL * 0.85 + wR * 0.15) * this.#tideEnv * tideMod;
      const tideR = this.#tideSvfR.stepBand(wR * 0.85 + wL * 0.15) * this.#tideEnv * tideMod;

      let vSumL = 0;
      let vSumR = 0;
      for (let v = 0; v < TIDAL_ESTUARY_MAX_VOICES; v++) {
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
          Math.max(120, (this.#vFreq[v] ?? 500) * (this.#vSweep[v] ?? 1)),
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
            sig *= 0.65 + 0.35 * Math.sin(mph);
          }
          sig = sig * 0.78 + Math.sin(ph * 2) * 0.22;
        }
        const s = sig * env;
        vSumL += s * (this.#vGainL[v] ?? Math.SQRT1_2);
        vSumR += s * (this.#vGainR[v] ?? Math.SQRT1_2);
      }

      const rawL = (reedL + tideL + vSumL) * this.#masterGain;
      const rawR = (reedR + tideR + vSumR) * this.#masterGain;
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

    this.#reedEnv = flushDenormal(this.#reedEnv);
    this.#tideEnv = flushDenormal(this.#tideEnv);
    this.#masterGain = flushDenormal(this.#masterGain);
    this.#peakAbs = peak;
  }

  #updateFilters(): void {
    const t = this.#targets;
    this.#reedSvfL.set(t.reedHz, t.reedQ, this.#sr);
    this.#reedSvfR.set(t.reedHz * 1.04, t.reedQ, this.#sr);
    this.#tideSvfL.set(t.tideHz, t.tideQ, this.#sr);
    this.#tideSvfR.set(t.tideHz * 0.96, t.tideQ, this.#sr);
  }

  #allocVoice(): number {
    for (let i = 0; i < TIDAL_ESTUARY_MAX_VOICES; i++) {
      if (!this.#vActive[i]) return i;
    }
    const idx = this.#nextVoice;
    this.#nextVoice = (this.#nextVoice + 1) % TIDAL_ESTUARY_MAX_VOICES;
    return idx;
  }

  #setVoicePan(slot: number, pan: number): void {
    const p = this.#sample.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const angle = (p + 1) * 0.25 * Math.PI;
    this.#vGainL[slot] = Math.cos(angle);
    this.#vGainR[slot] = Math.sin(angle);
  }

  #scheduleNextBubble(): void {
    const rate = this.#targets.bubbleRateHz;
    if (rate <= 0) {
      this.#samplesUntilBubble = Math.round(this.#sr * 0.5);
      return;
    }
    const u = Math.max(0.15, this.#rng.next() * 0.5 + 0.5);
    this.#samplesUntilBubble = Math.max(64, Math.round((this.#sr / rate) * (0.45 + 1.1 * u)));
  }

  #scheduleNextCall(): void {
    const rate = this.#targets.callRateHz;
    if (rate <= 0) {
      this.#samplesUntilCall = Math.round(this.#sr * 1.0);
      return;
    }
    const u = Math.max(0.15, this.#rng.next() * 0.5 + 0.5);
    this.#samplesUntilCall = Math.max(256, Math.round((this.#sr / rate) * (0.5 + 1.2 * u)));
  }
}
