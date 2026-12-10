// Zero-allocation procedural DSP engine for `ObsidianSteppeProcessor`
// (`arcward-obsidian-steppe`, 32nd procedural AudioWorklet, M3/M6 basalt columns & obsidian steppes).
// Synthesizes aeolian basalt wind-harp resonance, deep tectonic steppe sub-hum, vitreous obsidian
// shard clinks, and resonant column chimes with strict vacuum / Option B / wrecked silence.
import {
  clamp01,
  clampFinite,
  flushDenormal,
  TptSvf,
  TWO_PI,
  XorShift32,
} from '../soundscape/dsp.ts';
import {
  computeObsidianSteppeTargets,
  emptyObsidianSteppeSample,
  mergeObsidianSteppeSample,
  OBSIDIAN_STEPPE_MAX_VOICES,
  OBSIDIAN_STEPPE_MODE_PROFILES,
  type ObsidianSteppeSample,
  type ObsidianSteppeSampleInput,
  type ObsidianSteppeStats,
  type ObsidianSteppeTargets,
} from './types.ts';

function softClip(x: number): number {
  const a = x < 0 ? -x : x;
  if (a <= 0.75) return x;
  return x / (1 + 0.35 * (a - 0.75));
}

export class ObsidianSteppeEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #sample: ObsidianSteppeSample;
  #targets: ObsidianSteppeTargets;
  #rng: XorShift32;

  readonly #harpSvfL = new TptSvf();
  readonly #harpSvfR = new TptSvf();
  readonly #humSvfL = new TptSvf();
  readonly #humSvfR = new TptSvf();

  // Smoothed continuous bed envelopes.
  #harpEnv = 0;
  #humEnv = 0;
  #masterGain = 0;
  #gustLfoPhase = 0;

  // Fixed SoA 6-voice transient pool (kind 0 = vitreous shard clink, kind 1 = basalt column resonance).
  readonly #vActive = new Uint8Array(OBSIDIAN_STEPPE_MAX_VOICES);
  readonly #vKind = new Uint8Array(OBSIDIAN_STEPPE_MAX_VOICES);
  readonly #vPhase = new Float32Array(OBSIDIAN_STEPPE_MAX_VOICES);
  readonly #vFreq = new Float32Array(OBSIDIAN_STEPPE_MAX_VOICES);
  readonly #vSweep = new Float32Array(OBSIDIAN_STEPPE_MAX_VOICES);
  readonly #vEnv = new Float32Array(OBSIDIAN_STEPPE_MAX_VOICES);
  readonly #vDecay = new Float32Array(OBSIDIAN_STEPPE_MAX_VOICES);
  readonly #vGainL = new Float32Array(OBSIDIAN_STEPPE_MAX_VOICES);
  readonly #vGainR = new Float32Array(OBSIDIAN_STEPPE_MAX_VOICES);
  readonly #vOvertoneRatio = new Float32Array(OBSIDIAN_STEPPE_MAX_VOICES);
  #nextVoice = 0;

  // Deterministic inter-arrival timers (in samples).
  #samplesUntilShard = 0;
  #samplesUntilColumn = 0;

  // Telemetry stats.
  #blocks = 0;
  #shardCount = 0;
  #columnCount = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<ObsidianSteppeSampleInput>) {
    this.#sr = Number.isFinite(sampleRate) && sampleRate >= 8_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#sample = mergeObsidianSteppeSample(emptyObsidianSteppeSample(), initialSample);
    this.#targets = computeObsidianSteppeTargets(this.#sample);
    this.#rng = new XorShift32(this.#sample.seed || 0x5c2e_91b3);
    this.#updateFilters();
    this.#scheduleNextShard();
    this.#scheduleNextColumn();
  }

  get sample(): Readonly<ObsidianSteppeSample> {
    return this.#sample;
  }

  get targets(): Readonly<ObsidianSteppeTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<ObsidianSteppeSampleInput> | null | undefined): ObsidianSteppeTargets {
    const prevSeed = this.#sample.seed;
    mergeObsidianSteppeSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = new XorShift32(this.#sample.seed || 0x5c2e_91b3);
    }
    this.#targets = computeObsidianSteppeTargets(this.#sample);
    this.#updateFilters();
    return this.#targets;
  }

  triggerShardClink(strength = 0.72, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = OBSIDIAN_STEPPE_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.2;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.2, 1);
    const freq = clampFinite(profile.shardBaseHz * pScale, 750, 5_600, profile.shardBaseHz);
    const slot = this.#allocVoice();
    this.#vActive[slot] = 1;
    this.#vKind[slot] = 0;
    this.#vPhase[slot] = 0;
    this.#vFreq[slot] = freq;
    // Vitreous obsidian shard ping with crisp inharmonic partial (2.76x glassy bar mode).
    this.#vSweep[slot] = Math.exp(Math.log(0.96) / (0.045 * this.#sr));
    this.#vEnv[slot] = amp;
    this.#vDecay[slot] = Math.exp(-1 / (0.032 * this.#sr));
    this.#vOvertoneRatio[slot] = 2.76;
    this.#setVoicePan(slot, pan);
    this.#shardCount += 1;
  }

  triggerColumnResonance(strength = 0.7, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent || this.#targets.optionBSilent || this.#sample.gain <= 1e-4) {
      return;
    }
    const profile = OBSIDIAN_STEPPE_MODE_PROFILES[this.#sample.mode];
    const amp = clamp01(strength) * 0.17;
    if (amp <= 1e-4) return;
    const pScale = clampFinite(pitchScale, 0.5, 2.0, 1);
    const freq = clampFinite(profile.columnBaseHz * pScale, 110, 1_400, profile.columnBaseHz);
    const slot = this.#allocVoice();
    this.#vActive[slot] = 1;
    this.#vKind[slot] = 1;
    this.#vPhase[slot] = 0;
    this.#vFreq[slot] = freq;
    // Sustained hexagonal basalt column flute swell with pure fifth overtone (1.5x).
    this.#vSweep[slot] = 1;
    this.#vEnv[slot] = amp;
    this.#vDecay[slot] = Math.exp(-1 / (0.28 * this.#sr));
    this.#vOvertoneRatio[slot] = 1.5;
    this.#setVoicePan(slot, pan);
    this.#columnCount += 1;
  }

  reset(): void {
    this.#harpEnv = 0;
    this.#humEnv = 0;
    this.#masterGain = 0;
    this.#gustLfoPhase = 0;
    this.#harpSvfL.reset();
    this.#harpSvfR.reset();
    this.#humSvfL.reset();
    this.#humSvfR.reset();
    this.#vActive.fill(0);
    this.#vEnv.fill(0);
    this.#peakAbs = 0;
    this.#scheduleNextShard();
    this.#scheduleNextColumn();
  }

  stats(): ObsidianSteppeStats {
    let activeVoices = 0;
    for (let i = 0; i < OBSIDIAN_STEPPE_MAX_VOICES; i++) {
      if (this.#vActive[i]) activeVoices += 1;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      shardCount: this.#shardCount,
      columnCount: this.#columnCount,
      harpEnv: this.#harpEnv,
      humEnv: this.#humEnv,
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
      this.#harpEnv = 0;
      this.#humEnv = 0;
      this.#masterGain = 0;
      this.#vActive.fill(0);
      this.#vEnv.fill(0);
      return;
    }

    let anyVoice = false;
    for (let i = 0; i < OBSIDIAN_STEPPE_MAX_VOICES; i++) {
      if (this.#vActive[i]) {
        anyVoice = true;
        break;
      }
    }

    if (
      !t.active &&
      !anyVoice &&
      this.#harpEnv < 1e-5 &&
      this.#humEnv < 1e-5 &&
      this.#masterGain < 1e-5
    ) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      this.#harpEnv = 0;
      this.#humEnv = 0;
      this.#masterGain = 0;
      return;
    }

    const mono = this.#sample.monoAudio || outR === outL;
    const smooth = 1 - Math.exp(-1 / (0.05 * this.#sr));
    const lfoInc = TWO_PI * 0.11 * this.#invSr;
    const lfoDepth = t.gustLfoDepth;
    let peak = this.#peakAbs;

    for (let n = 0; n < frames; n++) {
      if (t.active) {
        if (t.shardRateHz > 0) {
          this.#samplesUntilShard -= 1;
          if (this.#samplesUntilShard <= 0) {
            const u0 = this.#rng.next() * 0.5 + 0.5;
            const u1 = this.#rng.next();
            const u2 = this.#rng.next() * 0.5 + 0.5;
            this.triggerShardClink(0.38 + 0.48 * u0, u1 * 0.85, 0.78 + 0.52 * u2);
            this.#scheduleNextShard();
          }
        }
        if (t.columnRateHz > 0) {
          this.#samplesUntilColumn -= 1;
          if (this.#samplesUntilColumn <= 0) {
            const u0 = this.#rng.next() * 0.5 + 0.5;
            const u1 = this.#rng.next();
            const u2 = this.#rng.next() * 0.5 + 0.5;
            this.triggerColumnResonance(0.4 + 0.45 * u0, u1 * 0.85, 0.75 + 0.5 * u2);
            this.#scheduleNextColumn();
          }
        }
      }

      this.#harpEnv += (t.harpLevel - this.#harpEnv) * smooth;
      this.#humEnv += (t.humLevel - this.#humEnv) * smooth;
      this.#masterGain += (t.masterGain - this.#masterGain) * smooth;

      let gustMod = 1;
      if (lfoDepth > 0) {
        this.#gustLfoPhase += lfoInc;
        if (this.#gustLfoPhase >= TWO_PI) this.#gustLfoPhase -= TWO_PI;
        gustMod = 1 + lfoDepth * Math.sin(this.#gustLfoPhase);
      }

      const wL = this.#rng.next();
      const wR = this.#rng.next();
      const harpL = this.#harpSvfL.stepBand(wL) * this.#harpEnv * gustMod;
      const harpR = this.#harpSvfR.stepBand(wR) * this.#harpEnv * gustMod;
      const humL = this.#humSvfL.stepBand(wL * 0.7 + wR * 0.3) * this.#humEnv;
      const humR = this.#humSvfR.stepBand(wR * 0.7 + wL * 0.3) * this.#humEnv;

      let vSumL = 0;
      let vSumR = 0;
      for (let v = 0; v < OBSIDIAN_STEPPE_MAX_VOICES; v++) {
        if (!this.#vActive[v]) continue;
        const env = (this.#vEnv[v] ?? 0) * (this.#vDecay[v] ?? 0.999);
        if (env < 1e-5) {
          this.#vActive[v] = 0;
          this.#vEnv[v] = 0;
          continue;
        }
        this.#vEnv[v] = env;
        const freq = Math.min(
          6_400,
          Math.max(80, (this.#vFreq[v] ?? 440) * (this.#vSweep[v] ?? 1)),
        );
        this.#vFreq[v] = freq;
        let ph = (this.#vPhase[v] ?? 0) + TWO_PI * freq * this.#invSr;
        if (ph >= TWO_PI) ph -= TWO_PI;
        this.#vPhase[v] = ph;

        const ratio = this.#vOvertoneRatio[v] ?? 1.5;
        const sig =
          this.#vKind[v] === 0
            ? Math.sin(ph) * 0.68 + Math.sin(ph * ratio) * 0.32
            : Math.sin(ph) * 0.78 + Math.sin(ph * ratio) * 0.22;
        const s = sig * env;
        vSumL += s * (this.#vGainL[v] ?? Math.SQRT1_2);
        vSumR += s * (this.#vGainR[v] ?? Math.SQRT1_2);
      }

      const rawL = (harpL + humL + vSumL) * this.#masterGain;
      const rawR = (harpR + humR + vSumR) * this.#masterGain;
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

    this.#harpEnv = flushDenormal(this.#harpEnv);
    this.#humEnv = flushDenormal(this.#humEnv);
    this.#masterGain = flushDenormal(this.#masterGain);
    this.#peakAbs = peak;
  }

  #updateFilters(): void {
    const t = this.#targets;
    this.#harpSvfL.set(t.harpHz, t.harpQ, this.#sr);
    this.#harpSvfR.set(t.harpHz * 1.122, t.harpQ, this.#sr);
    this.#humSvfL.set(t.humHz, t.humQ, this.#sr);
    this.#humSvfR.set(t.humHz * 0.95, t.humQ, this.#sr);
  }

  #allocVoice(): number {
    for (let i = 0; i < OBSIDIAN_STEPPE_MAX_VOICES; i++) {
      if (!this.#vActive[i]) return i;
    }
    const idx = this.#nextVoice;
    this.#nextVoice = (this.#nextVoice + 1) % OBSIDIAN_STEPPE_MAX_VOICES;
    return idx;
  }

  #setVoicePan(slot: number, pan: number): void {
    const p = this.#sample.monoAudio ? 0 : clampFinite(pan, -1, 1, 0);
    const angle = (p + 1) * 0.25 * Math.PI;
    this.#vGainL[slot] = Math.cos(angle);
    this.#vGainR[slot] = Math.sin(angle);
  }

  #scheduleNextShard(): void {
    const rate = this.#targets.shardRateHz;
    if (rate <= 0) {
      this.#samplesUntilShard = Math.round(this.#sr * 0.5);
      return;
    }
    const u = Math.max(0.15, this.#rng.next() * 0.5 + 0.5);
    this.#samplesUntilShard = Math.max(64, Math.round((this.#sr / rate) * (0.45 + 1.1 * u)));
  }

  #scheduleNextColumn(): void {
    const rate = this.#targets.columnRateHz;
    if (rate <= 0) {
      this.#samplesUntilColumn = Math.round(this.#sr * 1.2);
      return;
    }
    const u = Math.max(0.15, this.#rng.next() * 0.5 + 0.5);
    this.#samplesUntilColumn = Math.max(256, Math.round((this.#sr / rate) * (0.5 + 1.25 * u)));
  }
}
