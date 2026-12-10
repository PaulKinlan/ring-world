// Zero-allocation procedural DSP engine for `SalarSaltflatsProcessor`
// (`arcward-salar-saltflats`, 34th procedural AudioWorklet, M3/M6 Salar Salt Flats & Brine Basin).
// Synthesizes crystalline crosswind shimmer, shallow mirror-brine refraction hum with WCAG
// <= 0.16 Hz (0.10 Hz) heat-mirage LFO, thermal halite crust crackles, and ethereal glass chimes
// with strict vacuum / Option B / wrecked exact 0.0000 silence.
import {
  clamp01,
  clampFinite,
  flushDenormal,
  TptSvf,
  TWO_PI,
  XorShift32,
} from '../soundscape/dsp.ts';
import {
  computeSalarSaltflatsTargets,
  emptySalarSaltflatsSample,
  mergeSalarSaltflatsSample,
  SALAR_SALTFLATS_MAX_VOICES,
  SALAR_SALTFLATS_MODE_PROFILES,
  type SalarSaltflatsSample,
  type SalarSaltflatsSampleInput,
  type SalarSaltflatsStats,
  type SalarSaltflatsTargets,
} from './types.ts';

function softClip(x: number): number {
  const a = x < 0 ? -x : x;
  if (a <= 0.75) return x;
  return x / (1 + 0.35 * (a - 0.75));
}

export class SalarSaltflatsEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #sample: SalarSaltflatsSample;
  #targets: SalarSaltflatsTargets;
  #rng: XorShift32;

  readonly #shimmerSvfL = new TptSvf();
  readonly #shimmerSvfR = new TptSvf();
  readonly #humSvfL = new TptSvf();
  readonly #humSvfR = new TptSvf();

  // Smoothed continuous bed envelopes.
  #shimmerEnv = 0;
  #humEnv = 0;
  #masterGain = 0;
  #mirageLfoPhase = 0;

  // Fixed SoA 6-voice transient pool (kind 0 = thermal crust crackle, kind 1 = crystalline brine chime).
  readonly #vActive = new Uint8Array(SALAR_SALTFLATS_MAX_VOICES);
  readonly #vKind = new Uint8Array(SALAR_SALTFLATS_MAX_VOICES);
  readonly #vPhase = new Float32Array(SALAR_SALTFLATS_MAX_VOICES);
  readonly #vFreq = new Float32Array(SALAR_SALTFLATS_MAX_VOICES);
  readonly #vSweep = new Float32Array(SALAR_SALTFLATS_MAX_VOICES);
  readonly #vEnv = new Float32Array(SALAR_SALTFLATS_MAX_VOICES);
  readonly #vDecay = new Float32Array(SALAR_SALTFLATS_MAX_VOICES);
  readonly #vGainL = new Float32Array(SALAR_SALTFLATS_MAX_VOICES);
  readonly #vGainR = new Float32Array(SALAR_SALTFLATS_MAX_VOICES);
  readonly #vOvertoneRatio = new Float32Array(SALAR_SALTFLATS_MAX_VOICES);
  #nextVoice = 0;

  // Deterministic inter-arrival timers (in samples).
  #samplesUntilCrackle = 0;
  #samplesUntilChime = 0;

  // Telemetry stats.
  #blocks = 0;
  #crackleCount = 0;
  #chimeCount = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<SalarSaltflatsSampleInput>) {
    this.#sr = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#sample = mergeSalarSaltflatsSample(emptySalarSaltflatsSample(), initialSample);
    this.#targets = computeSalarSaltflatsTargets(this.#sample);
    this.#rng = new XorShift32(this.#sample.seed || 0x5c3e_9b41);
    this.#updateFilters();
    this.#scheduleNextCrackle();
    this.#scheduleNextChime();
  }

  get sample(): Readonly<SalarSaltflatsSample> {
    return this.#sample;
  }

  get targets(): Readonly<SalarSaltflatsTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<SalarSaltflatsSampleInput> | null | undefined): SalarSaltflatsTargets {
    const prevSeed = this.#sample.seed;
    mergeSalarSaltflatsSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = new XorShift32(this.#sample.seed || 0x5c3e_9b41);
    }
    this.#targets = computeSalarSaltflatsTargets(this.#sample);
    this.#updateFilters();
    return this.#targets;
  }

  /** Triggers a crisp thermal halite crust expansion crackle (zero allocations). */
  triggerCrustCrackle(strength = 0.72, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = SALAR_SALTFLATS_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.24;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.2, 1);
    const freq = clampFinite(profile.crackleBaseHz * pScale, 800, 7_200, profile.crackleBaseHz);
    const slot = this.#allocVoice();
    this.#vActive[slot] = 1;
    this.#vKind[slot] = 0;
    this.#vPhase[slot] = 0;
    this.#vFreq[slot] = freq;
    // Slight downward stress-release pitch relaxation as the salt crystal settles.
    this.#vSweep[slot] = Math.exp(Math.log(0.92) / (0.016 * this.#sr));
    this.#vEnv[slot] = amp;
    this.#vDecay[slot] = Math.exp(-1 / (0.011 * this.#sr));
    this.#vOvertoneRatio[slot] = 2.41;
    this.#setVoicePan(slot, pan);
    this.#crackleCount += 1;
  }

  /** Triggers an ethereal crystalline brine-basin glass chime (zero allocations). */
  triggerBrineChime(strength = 0.68, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = SALAR_SALTFLATS_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.19;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.2, 1);
    const freq = clampFinite(profile.chimeBaseHz * pScale, 220, 3_600, profile.chimeBaseHz);
    const slot = this.#allocVoice();
    this.#vActive[slot] = 1;
    this.#vKind[slot] = 1;
    this.#vPhase[slot] = 0;
    this.#vFreq[slot] = freq;
    this.#vSweep[slot] = 1;
    this.#vEnv[slot] = amp;
    this.#vDecay[slot] = Math.exp(-1 / (0.28 * this.#sr));
    // Pure fifth harmonic overtone for glassy open-basin resonance.
    this.#vOvertoneRatio[slot] = 1.5;
    this.#setVoicePan(slot, pan);
    this.#chimeCount += 1;
  }

  reset(): void {
    this.#shimmerEnv = 0;
    this.#humEnv = 0;
    this.#masterGain = 0;
    this.#mirageLfoPhase = 0;
    this.#vActive.fill(0);
    this.#vEnv.fill(0);
    this.#shimmerSvfL.reset();
    this.#shimmerSvfR.reset();
    this.#humSvfL.reset();
    this.#humSvfR.reset();
    this.#peakAbs = 0;
    this.#scheduleNextCrackle();
    this.#scheduleNextChime();
  }

  stats(): SalarSaltflatsStats {
    let activeVoices = 0;
    for (let i = 0; i < SALAR_SALTFLATS_MAX_VOICES; i++) {
      if (this.#vActive[i]) activeVoices += 1;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      crackleCount: this.#crackleCount,
      chimeCount: this.#chimeCount,
      shimmerEnv: this.#shimmerEnv,
      humEnv: this.#humEnv,
      peakAbs: this.#peakAbs,
    };
  }

  process(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks += 1;
    const t = this.#targets;

    if (t.vacuumSilent || t.optionBSilent) {
      outL.fill(0, 0, frames);
      if (outR !== outL) outR.fill(0, 0, frames);
      this.#shimmerEnv = 0;
      this.#humEnv = 0;
      this.#masterGain = 0;
      this.#vActive.fill(0);
      this.#vEnv.fill(0);
      return;
    }

    let anyVoice = false;
    for (let i = 0; i < SALAR_SALTFLATS_MAX_VOICES; i++) {
      if (this.#vActive[i]) {
        anyVoice = true;
        break;
      }
    }

    if (
      !t.active &&
      !anyVoice &&
      this.#shimmerEnv < 1e-5 &&
      this.#humEnv < 1e-5 &&
      this.#masterGain < 1e-5
    ) {
      outL.fill(0, 0, frames);
      if (outR !== outL) outR.fill(0, 0, frames);
      this.#shimmerEnv = 0;
      this.#humEnv = 0;
      this.#masterGain = 0;
      return;
    }

    const mono = this.#sample.monoAudio || outR === outL;
    const smooth = 1 - Math.exp(-1 / (0.05 * this.#sr));
    const lfoInc = TWO_PI * 0.1 * this.#invSr; // 0.10 Hz WCAG-safe slow heat-mirage shimmer
    const lfoDepth = t.mirageLfoDepth;
    let peak = this.#peakAbs;

    for (let n = 0; n < frames; n++) {
      if (t.active) {
        if (t.crackleRateHz > 0) {
          this.#samplesUntilCrackle -= 1;
          if (this.#samplesUntilCrackle <= 0) {
            const u0 = this.#rng.next() * 0.5 + 0.5;
            const u1 = this.#rng.next();
            const u2 = this.#rng.next() * 0.5 + 0.5;
            this.triggerCrustCrackle(0.35 + 0.5 * u0, u1 * 0.88, 0.78 + 0.55 * u2);
            this.#scheduleNextCrackle();
          }
        }
        if (t.chimeRateHz > 0) {
          this.#samplesUntilChime -= 1;
          if (this.#samplesUntilChime <= 0) {
            const u0 = this.#rng.next() * 0.5 + 0.5;
            const u1 = this.#rng.next();
            const u2 = this.#rng.next() * 0.5 + 0.5;
            this.triggerBrineChime(0.38 + 0.45 * u0, u1 * 0.82, 0.8 + 0.45 * u2);
            this.#scheduleNextChime();
          }
        }
      }

      this.#shimmerEnv += (t.shimmerLevel - this.#shimmerEnv) * smooth;
      this.#humEnv += (t.humLevel - this.#humEnv) * smooth;
      this.#masterGain += (t.masterGain - this.#masterGain) * smooth;

      let mirageMod = 1;
      if (lfoDepth > 0) {
        this.#mirageLfoPhase += lfoInc;
        if (this.#mirageLfoPhase >= TWO_PI) this.#mirageLfoPhase -= TWO_PI;
        mirageMod = 1 + lfoDepth * Math.sin(this.#mirageLfoPhase);
      }

      const wL = this.#rng.next();
      const wR = this.#rng.next();
      const shimmerL = this.#shimmerSvfL.stepBand(wL) * this.#shimmerEnv * mirageMod;
      const shimmerR = this.#shimmerSvfR.stepBand(wR) * this.#shimmerEnv * mirageMod;
      const humL = this.#humSvfL.stepBand(wL * 0.7 + wR * 0.3) * this.#humEnv;
      const humR = this.#humSvfR.stepBand(wR * 0.7 + wL * 0.3) * this.#humEnv;

      let vSumL = 0;
      let vSumR = 0;
      for (let v = 0; v < SALAR_SALTFLATS_MAX_VOICES; v++) {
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
          Math.max(160, (this.#vFreq[v] ?? 800) * (this.#vSweep[v] ?? 1)),
        );
        this.#vFreq[v] = freq;
        let ph = (this.#vPhase[v] ?? 0) + TWO_PI * freq * this.#invSr;
        if (ph >= TWO_PI) ph -= TWO_PI;
        this.#vPhase[v] = ph;

        const ratio = this.#vOvertoneRatio[v] ?? 1.5;
        const sig =
          this.#vKind[v] === 0
            ? Math.sin(ph) * 0.65 + Math.sin(ph * ratio) * 0.35
            : Math.sin(ph) * 0.72 + Math.sin(ph * ratio) * 0.28;
        const s = sig * env;
        vSumL += s * (this.#vGainL[v] ?? Math.SQRT1_2);
        vSumR += s * (this.#vGainR[v] ?? Math.SQRT1_2);
      }

      const rawL = (shimmerL + humL + vSumL) * this.#masterGain;
      const rawR = (shimmerR + humR + vSumR) * this.#masterGain;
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

    this.#shimmerEnv = flushDenormal(this.#shimmerEnv);
    this.#humEnv = flushDenormal(this.#humEnv);
    this.#masterGain = flushDenormal(this.#masterGain);
    this.#peakAbs = peak;
  }

  #updateFilters(): void {
    const t = this.#targets;
    this.#shimmerSvfL.set(t.shimmerHz, t.shimmerQ, this.#sr);
    this.#shimmerSvfR.set(t.shimmerHz * 1.09, t.shimmerQ, this.#sr);
    this.#humSvfL.set(t.humHz, t.humQ, this.#sr);
    this.#humSvfR.set(t.humHz * 0.96, t.humQ, this.#sr);
  }

  #allocVoice(): number {
    for (let i = 0; i < SALAR_SALTFLATS_MAX_VOICES; i++) {
      if (!this.#vActive[i]) return i;
    }
    const idx = this.#nextVoice;
    this.#nextVoice = (this.#nextVoice + 1) % SALAR_SALTFLATS_MAX_VOICES;
    return idx;
  }

  #setVoicePan(slot: number, pan: number): void {
    const p = this.#sample.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const angle = (p + 1) * 0.25 * Math.PI;
    this.#vGainL[slot] = Math.cos(angle);
    this.#vGainR[slot] = Math.sin(angle);
  }

  #scheduleNextCrackle(): void {
    const rate = this.#targets.crackleRateHz;
    if (rate <= 0) {
      this.#samplesUntilCrackle = Math.round(this.#sr * 0.5);
      return;
    }
    const u = Math.max(0.15, this.#rng.next() * 0.5 + 0.5);
    this.#samplesUntilCrackle = Math.max(64, Math.round((this.#sr / rate) * (0.45 + 1.1 * u)));
  }

  #scheduleNextChime(): void {
    const rate = this.#targets.chimeRateHz;
    if (rate <= 0) {
      this.#samplesUntilChime = Math.round(this.#sr * 1.0);
      return;
    }
    const u = Math.max(0.15, this.#rng.next() * 0.5 + 0.5);
    this.#samplesUntilChime = Math.max(256, Math.round((this.#sr / rate) * (0.5 + 1.2 * u)));
  }
}
