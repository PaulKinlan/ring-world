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
import {
  getObsidianSteppeWasmKernel,
  OBSIDIAN_STEPPE_WASM_MAX_FRAMES,
  type ObsidianSteppeWasmKernel,
} from './wasm/index.ts';

function softClip(x: number): number {
  const a = x < 0 ? -x : x;
  if (a <= 0.75) return x;
  return x / (1 + 0.35 * (a - 0.75));
}

export class ObsidianSteppeEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smooth: number;
  readonly #lfoInc: number;
  readonly #shardSweep: number;
  readonly #shardDecay: number;
  readonly #columnDecay: number;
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
    this.#smooth = 1 - Math.exp(-1 / (0.05 * this.#sr));
    this.#lfoInc = TWO_PI * 0.11 * this.#invSr;
    this.#shardSweep = Math.exp(Math.log(0.96) / (0.045 * this.#sr));
    this.#shardDecay = Math.exp(-1 / (0.032 * this.#sr));
    this.#columnDecay = Math.exp(-1 / (0.28 * this.#sr));
    this.#sample = mergeObsidianSteppeSample(emptyObsidianSteppeSample(), initialSample);
    this.#targets = computeObsidianSteppeTargets(this.#sample);
    this.#rng = new XorShift32(this.#sample.seed || 0x5c2e_91b3);
    this.#updateFilters();
    this.#scheduleNextShard();
    this.#scheduleNextColumn();
    // Pre-warm singleton WASM kernel off the audio hot path (0 allocations during `process`).
    getObsidianSteppeWasmKernel();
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
    this.#vSweep[slot] = this.#shardSweep;
    this.#vEnv[slot] = amp;
    this.#vDecay[slot] = this.#shardDecay;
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
    this.#vDecay[slot] = this.#columnDecay;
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
    const frames = outR === outL ? outL.length : Math.min(outL.length, outR.length);
    this.#blocks += 1;
    if (frames <= 0) return;
    const t = this.#targets;

    if (t.vacuumSilent || t.optionBSilent) {
      outL.fill(0, 0, frames);
      if (outR !== outL) outR.fill(0, 0, frames);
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
      outL.fill(0, 0, frames);
      if (outR !== outL) outR.fill(0, 0, frames);
      this.#harpEnv = 0;
      this.#humEnv = 0;
      this.#masterGain = 0;
      return;
    }

    const kernel = getObsidianSteppeWasmKernel();
    if (kernel) {
      this.#processWasm(kernel, outL, outR, frames, anyVoice);
      return;
    }

    this.#processTs(outL, outR, frames);
  }

  #processWasm(
    kernel: ObsidianSteppeWasmKernel,
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    anyVoice: boolean,
  ): void {
    const t = this.#targets;
    const profile = OBSIDIAN_STEPPE_MODE_PROFILES[this.#sample.mode];
    const f64 = kernel.stateF64;
    const i32 = kernel.stateI32;

    f64[0] = this.#sr;
    f64[1] = this.#invSr;
    f64[2] = this.#smooth;
    f64[3] = this.#lfoInc;
    f64[4] = t.gustLfoDepth;
    f64[5] = t.harpLevel;
    f64[6] = t.humLevel;
    f64[7] = t.masterGain;
    f64[8] = t.shardRateHz;
    f64[9] = t.columnRateHz;
    f64[10] = profile.shardBaseHz;
    f64[11] = profile.columnBaseHz;
    f64[12] = this.#shardSweep;
    f64[13] = this.#shardDecay;
    f64[14] = this.#columnDecay;
    f64[15] = this.#harpEnv;
    f64[16] = this.#humEnv;
    f64[17] = this.#masterGain;
    f64[18] = this.#gustLfoPhase;
    f64[19] = this.#peakAbs;

    f64[20] = this.#harpSvfL.a1;
    f64[21] = this.#harpSvfL.a2;
    f64[22] = this.#harpSvfL.a3;
    f64[23] = this.#harpSvfL.ic1;
    f64[24] = this.#harpSvfL.ic2;
    f64[25] = this.#harpSvfR.a1;
    f64[26] = this.#harpSvfR.a2;
    f64[27] = this.#harpSvfR.a3;
    f64[28] = this.#harpSvfR.ic1;
    f64[29] = this.#harpSvfR.ic2;
    f64[30] = this.#humSvfL.a1;
    f64[31] = this.#humSvfL.a2;
    f64[32] = this.#humSvfL.a3;
    f64[33] = this.#humSvfL.ic1;
    f64[34] = this.#humSvfL.ic2;
    f64[35] = this.#humSvfR.a1;
    f64[36] = this.#humSvfR.a2;
    f64[37] = this.#humSvfR.a3;
    f64[38] = this.#humSvfR.ic1;
    f64[39] = this.#humSvfR.ic2;
    f64[40] = this.#sample.gain;

    i32[0] = this.#rng.rng | 0;
    i32[1] = t.active ? 1 : 0;
    i32[2] = this.#sample.monoAudio || outR === outL ? 1 : 0;
    i32[3] = this.#sample.monoAudio ? 1 : 0;
    i32[4] = this.#nextVoice | 0;
    i32[5] = this.#samplesUntilShard | 0;
    i32[6] = this.#samplesUntilColumn | 0;
    i32[7] = this.#shardCount | 0;
    i32[8] = this.#columnCount | 0;
    i32[9] = !t.vacuumSilent && !t.optionBSilent && this.#sample.gain > 1e-4 ? 1 : 0;

    if (anyVoice) {
      kernel.vActive.set(this.#vActive);
      kernel.vKind.set(this.#vKind);
      kernel.vPhase.set(this.#vPhase);
      kernel.vFreq.set(this.#vFreq);
      kernel.vSweep.set(this.#vSweep);
      kernel.vEnv.set(this.#vEnv);
      kernel.vDecay.set(this.#vDecay);
      kernel.vGainL.set(this.#vGainL);
      kernel.vGainR.set(this.#vGainR);
      kernel.vOvertoneRatio.set(this.#vOvertoneRatio);
    } else {
      kernel.vActive.fill(0);
    }

    let offset = 0;
    while (offset < frames) {
      const remaining = frames - offset;
      const chunk = Math.min(remaining, OBSIDIAN_STEPPE_WASM_MAX_FRAMES);
      const flushEnd = offset + chunk >= frames ? 1 : 0;
      kernel.renderBlock(chunk, flushEnd);
      kernel.copyOutputs(outL, outR, offset, chunk);
      offset += chunk;
    }

    this.#harpEnv = f64[15] ?? 0;
    this.#humEnv = f64[16] ?? 0;
    this.#masterGain = f64[17] ?? 0;
    this.#gustLfoPhase = f64[18] ?? 0;
    this.#peakAbs = f64[19] ?? 0;

    this.#harpSvfL.ic1 = f64[23] ?? 0;
    this.#harpSvfL.ic2 = f64[24] ?? 0;
    this.#harpSvfR.ic1 = f64[28] ?? 0;
    this.#harpSvfR.ic2 = f64[29] ?? 0;
    this.#humSvfL.ic1 = f64[33] ?? 0;
    this.#humSvfL.ic2 = f64[34] ?? 0;
    this.#humSvfR.ic1 = f64[38] ?? 0;
    this.#humSvfR.ic2 = f64[39] ?? 0;

    this.#rng.rng = (i32[0] ?? 1) >>> 0;
    this.#nextVoice = i32[4] ?? 0;
    this.#samplesUntilShard = i32[5] ?? 0;
    this.#samplesUntilColumn = i32[6] ?? 0;
    const prevShards = this.#shardCount;
    const prevColumns = this.#columnCount;
    this.#shardCount = i32[7] ?? 0;
    this.#columnCount = i32[8] ?? 0;

    if (anyVoice || this.#shardCount !== prevShards || this.#columnCount !== prevColumns) {
      this.#vActive.set(kernel.vActive);
      this.#vKind.set(kernel.vKind);
      this.#vPhase.set(kernel.vPhase);
      this.#vFreq.set(kernel.vFreq);
      this.#vSweep.set(kernel.vSweep);
      this.#vEnv.set(kernel.vEnv);
      this.#vDecay.set(kernel.vDecay);
      this.#vGainL.set(kernel.vGainL);
      this.#vGainR.set(kernel.vGainR);
      this.#vOvertoneRatio.set(kernel.vOvertoneRatio);
    }
  }

  #processTs(outL: Float32Array, outR: Float32Array, frames: number): void {
    const t = this.#targets;
    const mono = this.#sample.monoAudio || outR === outL;
    const smooth = this.#smooth;
    const lfoInc = this.#lfoInc;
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
