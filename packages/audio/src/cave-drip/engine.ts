// Zero-allocation procedural DSP engine for `CaveDripProcessor`
// (`arcward-cave-drip`, 28th registered AudioWorkletProcessor, M3 Subterranean Karst & Undercroft).
import {
  clampFinite,
  flushDenormal,
  safeSampleRate,
  TptSvf,
  TWO_PI,
  writeConstantPowerPan,
  XorShift32,
} from '../soundscape/dsp.ts';
import {
  CAVE_DRIP_MAX_VOICES,
  type CaveDripSample,
  type CaveDripSampleInput,
  type CaveDripStats,
  type CaveDripTargets,
  computeCaveDripTargets,
  emptyCaveDripSample,
  mergeCaveDripSample,
  sanitizeCaveDripSample,
} from './types.ts';
import {
  CAVE_DRIP_WASM_MAX_FRAMES,
  type CaveDripWasmKernel,
  getCaveDripWasmKernel,
} from './wasm/index.ts';

const SILENT_ENV_EPS = 1e-6;
const SMOOTH_TAU_S = 0.045;

function softClip(x: number): number {
  const ax = Math.abs(x);
  if (ax <= 0.72) return x;
  const excess = ax - 0.72;
  const shaped = 0.72 + (0.26 * excess) / (0.26 + excess);
  return x < 0 ? -shaped : shaped;
}

/**
 * Real-time zero-allocation procedural DSP engine synthesizing:
 * 1) Subterranean cavern air & draft breath (stereo depth-coupled TPT SVF bandpass)
 * 2) Metallic Builders' Undercroft resonant fifth hum (WCAG-safe slow LFO)
 * 3) Fixed 6-voice rising-pitch stalactite water drips & cenote plinks with cavern stereo reflections
 * 4) Distant subterranean rockfall / settling rumble voice
 */
export class CaveDripEngine {
  readonly #sr: number;
  readonly #dt: number;
  readonly #smoothAlpha: number;
  readonly #sample: CaveDripSample;
  #targets: CaveDripTargets;

  readonly #rng: XorShift32;
  readonly #draftBpL = new TptSvf();
  readonly #draftBpR = new TptSvf();
  readonly #rumbleLp = new TptSvf();
  readonly #panScratch = new Float32Array(2);

  // Fixed 6-voice zero-alloc drip / rumble SoA pool (kind: 0 = drip chirp, 1 = rockfall rumble).
  readonly #voiceKind = new Uint8Array(CAVE_DRIP_MAX_VOICES);
  readonly #voiceAmp = new Float32Array(CAVE_DRIP_MAX_VOICES);
  readonly #voiceDecay = new Float32Array(CAVE_DRIP_MAX_VOICES);
  readonly #voicePhase = new Float64Array(CAVE_DRIP_MAX_VOICES);
  readonly #voiceFreq = new Float64Array(CAVE_DRIP_MAX_VOICES);
  readonly #voiceSweep = new Float64Array(CAVE_DRIP_MAX_VOICES);
  readonly #voicePanL = new Float32Array(CAVE_DRIP_MAX_VOICES);
  readonly #voicePanR = new Float32Array(CAVE_DRIP_MAX_VOICES);
  #nextVoiceSlot = 0;

  #draftEnv = 0;
  #humEnv = 0;
  #gainEnv = 0;
  #lastDraftHz = 185;
  #lastDraftQ = 1.6;

  #humPhaseA = 0;
  #humPhaseB = 0;
  #humLfoPhase = 0;

  #blocks = 0;
  #dripCount = 0;
  #rumbleCount = 0;
  #peakAbs = 0;

  constructor(sampleRate: number, initialSample?: Readonly<CaveDripSampleInput>) {
    this.#sr = safeSampleRate(sampleRate);
    this.#dt = 1 / this.#sr;
    this.#smoothAlpha = 1 - Math.exp(-this.#dt / SMOOTH_TAU_S);
    this.#sample = sanitizeCaveDripSample(initialSample, emptyCaveDripSample());
    this.#targets = computeCaveDripTargets(this.#sample);
    this.#rng = new XorShift32(this.#sample.seed);
    this.#lastDraftHz = this.#targets.draftHz;
    this.#lastDraftQ = this.#targets.draftQ;
    this.#draftBpL.set(this.#lastDraftHz, this.#lastDraftQ, this.#sr);
    this.#draftBpR.set(this.#lastDraftHz * 1.07, this.#lastDraftQ, this.#sr);
    this.#rumbleLp.set(95, 0.85, this.#sr);
  }

  get sample(): Readonly<CaveDripSample> {
    return this.#sample;
  }

  get targets(): Readonly<CaveDripTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<CaveDripSampleInput> | null | undefined): CaveDripTargets {
    mergeCaveDripSample(this.#sample, patch);
    this.#targets = computeCaveDripTargets(this.#sample);
    return this.#targets;
  }

  /** Queues a rising-pitch stalactite water drip with stereo cavern reflection (vacuum-gated). */
  triggerCaveDrip(strength = 0.72, pan = 0, pitchScale = 1): void {
    if (this.#targets.vacuumSilent) return;
    const s = clampFinite(strength, 0.05, 1, 0.72);
    const p = clampFinite(pan, -1, 1, 0);
    const ps = clampFinite(pitchScale, 0.5, 2, 1);
    const slot = this.#nextVoiceSlot;
    this.#nextVoiceSlot = (slot + 1) % CAVE_DRIP_MAX_VOICES;

    const u1 = (this.#rng.next() + 1) * 0.5;
    const u2 = (this.#rng.next() + 1) * 0.5;
    const baseHz =
      (this.#targets.dripPitchMinHz +
        u1 * (this.#targets.dripPitchMaxHz - this.#targets.dripPitchMinHz)) *
      ps;
    const decayS = 0.018 + u2 * 0.028;

    this.#voiceKind[slot] = 0;
    this.#voiceAmp[slot] = s * 0.24;
    this.#voiceDecay[slot] = Math.exp(-this.#dt / decayS);
    this.#voicePhase[slot] = 0;
    this.#voiceFreq[slot] = Math.min(this.#sr * 0.35, Math.max(220, baseHz));
    // Rising bubble-cavity chirp (+48% pitch glide over decay window).
    this.#voiceSweep[slot] = ((this.#voiceFreq[slot] ?? 900) * 0.48) / decayS;
    writeConstantPowerPan(p, this.#targets.monoAudio, this.#panScratch, 0);
    this.#voicePanL[slot] = this.#panScratch[0] ?? Math.SQRT1_2;
    this.#voicePanR[slot] = this.#panScratch[1] ?? Math.SQRT1_2;
    this.#dripCount++;
  }

  /** Queues a distant subterranean settling / rockfall rumble (vacuum-gated). */
  triggerRockfallRumble(strength = 0.68, pan = 0): void {
    if (this.#targets.vacuumSilent) return;
    const s = clampFinite(strength, 0.05, 1, 0.68);
    const p = clampFinite(pan, -1, 1, 0);
    const slot = this.#nextVoiceSlot;
    this.#nextVoiceSlot = (slot + 1) % CAVE_DRIP_MAX_VOICES;

    this.#voiceKind[slot] = 1;
    this.#voiceAmp[slot] = s * 0.28;
    this.#voiceDecay[slot] = Math.exp(-this.#dt / 0.42);
    this.#voicePhase[slot] = 0;
    this.#voiceFreq[slot] = 68;
    this.#voiceSweep[slot] = 0;
    writeConstantPowerPan(p, this.#targets.monoAudio, this.#panScratch, 0);
    this.#voicePanL[slot] = this.#panScratch[0] ?? Math.SQRT1_2;
    this.#voicePanR[slot] = this.#panScratch[1] ?? Math.SQRT1_2;
    this.#rumbleCount++;
  }

  reset(): void {
    this.#draftEnv = 0;
    this.#humEnv = 0;
    this.#gainEnv = 0;
    this.#voiceAmp.fill(0);
    this.#draftBpL.reset();
    this.#draftBpR.reset();
    this.#rumbleLp.reset();
    this.#peakAbs = 0;
  }

  stats(): CaveDripStats {
    let activeVoices = 0;
    for (let i = 0; i < CAVE_DRIP_MAX_VOICES; i++) {
      if ((this.#voiceAmp[i] ?? 0) > SILENT_ENV_EPS) activeVoices++;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      dripCount: this.#dripCount,
      rumbleCount: this.#rumbleCount,
      draftEnv: this.#draftEnv,
      humEnv: this.#humEnv,
      peakAbs: this.#peakAbs,
    };
  }

  renderBlock(outL: Float32Array, outR?: Float32Array | null): void {
    const n = outR ? Math.min(outL.length, outR.length) : outL.length;
    if (n <= 0) return;
    this.#blocks++;

    const t = this.#targets;
    if (t.vacuumSilent) {
      this.#voiceAmp.fill(0);
    }

    let activeVoices = 0;
    for (let k = 0; k < CAVE_DRIP_MAX_VOICES; k++) {
      if ((this.#voiceAmp[k] ?? 0) > SILENT_ENV_EPS) activeVoices++;
    }

    // Exact 0.0000 silent fast-path outdoors, over Option B glass bays, or in vacuum.
    if (
      !t.active &&
      activeVoices === 0 &&
      this.#draftEnv <= SILENT_ENV_EPS &&
      this.#humEnv <= SILENT_ENV_EPS
    ) {
      this.#draftEnv = 0;
      this.#humEnv = 0;
      this.#gainEnv = 0;
      for (let i = 0; i < n; i++) {
        outL[i] = 0;
        if (outR) outR[i] = 0;
      }
      return;
    }

    if (
      Math.abs(t.draftHz - this.#lastDraftHz) > 2 ||
      Math.abs(t.draftQ - this.#lastDraftQ) > 0.08
    ) {
      this.#lastDraftHz = t.draftHz;
      this.#lastDraftQ = t.draftQ;
      this.#draftBpL.set(t.draftHz, t.draftQ, this.#sr);
      this.#draftBpR.set(t.draftHz * 1.07, t.draftQ, this.#sr);
    }

    const alpha = this.#smoothAlpha;
    const dt = this.#dt;
    const mono = t.monoAudio || !outR;
    const rateScale = t.reducedMotion ? 0.45 : 1;

    // Stochastic stalactite drip trigger per block.
    if (t.active && t.dripRateHz > 0.05) {
      const prob = t.dripRateHz * (n * dt);
      const u = (this.#rng.next() + 1) * 0.5;
      if (u < prob) {
        const pan = this.#rng.next() * 0.82;
        const strength = 0.35 + 0.55 * ((this.#rng.next() + 1) * 0.5);
        this.triggerCaveDrip(strength, pan, 1);
      }
    }

    const humHzA = t.humRootHz;
    const humHzB = humHzA * 1.498;
    const targetDraft = t.active ? t.cavernDraft : 0;
    const targetHum = t.active ? t.undercroftHum : 0;
    const targetGain = t.active ? t.masterGain : 0;
    const masterGainFloor = activeVoices > 0 ? t.masterGain : 0;

    const kernel = getCaveDripWasmKernel();
    if (kernel !== null) {
      this.#renderBlockWasm(
        kernel,
        outL,
        outR,
        n,
        alpha,
        dt,
        mono,
        t.active,
        targetDraft,
        targetHum,
        targetGain,
        masterGainFloor,
        humHzA * dt,
        humHzB * dt,
        0.14 * rateScale * dt,
      );
      return;
    }

    let peak = this.#peakAbs;

    for (let i = 0; i < n; i++) {
      this.#draftEnv += (targetDraft - this.#draftEnv) * alpha;
      this.#humEnv += (targetHum - this.#humEnv) * alpha;
      this.#gainEnv += (targetGain - this.#gainEnv) * alpha;

      let l = 0;
      let r = 0;

      // 1. Subterranean cavern air & draft breath.
      if (this.#draftEnv > SILENT_ENV_EPS) {
        const dL = this.#draftBpL.stepBand(this.#rng.next());
        const dR = this.#draftBpR.stepBand(this.#rng.next());
        const g = this.#draftEnv * 0.19;
        l += dL * g;
        r += dR * g;
      }

      // 2. Metallic Builders' Undercroft resonant fifth hum.
      if (this.#humEnv > SILENT_ENV_EPS) {
        this.#humPhaseA = (this.#humPhaseA + humHzA * dt) % 1;
        this.#humPhaseB = (this.#humPhaseB + humHzB * dt) % 1;
        this.#humLfoPhase = (this.#humLfoPhase + 0.14 * rateScale * dt) % 1;
        const breathe = 0.74 + 0.26 * Math.sin(this.#humLfoPhase * TWO_PI);
        const hum =
          (0.64 * Math.sin(this.#humPhaseA * TWO_PI) + 0.36 * Math.sin(this.#humPhaseB * TWO_PI)) *
          0.07 *
          breathe *
          this.#humEnv;
        l += hum;
        r += hum;
      }

      // 3. Fixed 6-voice stalactite drips (with cross-channel cavern reflection) & rockfall rumbles.
      for (let k = 0; k < CAVE_DRIP_MAX_VOICES; k++) {
        const amp = this.#voiceAmp[k] ?? 0;
        if (amp <= SILENT_ENV_EPS) {
          this.#voiceAmp[k] = 0;
          continue;
        }
        const panL = this.#voicePanL[k] ?? Math.SQRT1_2;
        const panR = this.#voicePanR[k] ?? Math.SQRT1_2;
        if ((this.#voiceKind[k] ?? 0) === 1) {
          const rumble = this.#rumbleLp.stepLow(this.#rng.next()) * amp;
          l += rumble * panL;
          r += rumble * panR;
        } else {
          const f = Math.min(
            this.#sr * 0.4,
            (this.#voiceFreq[k] ?? 900) + (this.#voiceSweep[k] ?? 0) * dt,
          );
          this.#voiceFreq[k] = f;
          const ph = ((this.#voicePhase[k] ?? 0) + f * dt) % 1;
          this.#voicePhase[k] = ph;
          const drip = Math.sin(ph * TWO_PI) * amp;
          // Direct drip + soft opposite-ear cavern wall early reflection.
          l += drip * (panL + panR * 0.22);
          r += drip * (panR + panL * 0.22);
        }
        this.#voiceAmp[k] = amp * (this.#voiceDecay[k] ?? 0.995);
      }

      const master = Math.max(this.#gainEnv, masterGainFloor);
      const finalL = flushDenormal(softClip(l * master));
      const finalR = flushDenormal(softClip(r * master));

      if (mono) {
        const m = flushDenormal(0.5 * (finalL + finalR));
        outL[i] = m;
        if (outR) outR[i] = m;
        const am = Math.abs(m);
        if (am > peak) peak = am;
      } else {
        outL[i] = finalL;
        if (outR) outR[i] = finalR;
        const a = Math.max(Math.abs(finalL), Math.abs(finalR));
        if (a > peak) peak = a;
      }
    }

    this.#peakAbs = peak;
    if (!t.active) {
      if (this.#draftEnv <= SILENT_ENV_EPS) this.#draftEnv = 0;
      if (this.#humEnv <= SILENT_ENV_EPS) this.#humEnv = 0;
    }
    this.#draftBpL.flush();
    this.#draftBpR.flush();
    this.#rumbleLp.flush();
  }

  #renderBlockWasm(
    kernel: CaveDripWasmKernel,
    outL: Float32Array,
    outR: Float32Array | null | undefined,
    frames: number,
    alpha: number,
    dt: number,
    mono: boolean,
    active: boolean,
    targetDraft: number,
    targetHum: number,
    targetGain: number,
    masterGainFloor: number,
    humHzADt: number,
    humHzBDt: number,
    humLfoDt: number,
  ): void {
    const sf = kernel.stateF64;
    const si = kernel.stateI32;

    sf[0] = alpha;
    sf[1] = dt;
    sf[2] = this.#sr * 0.4;
    sf[3] = targetDraft;
    sf[4] = targetHum;
    sf[5] = targetGain;
    sf[6] = masterGainFloor;
    sf[7] = humHzADt;
    sf[8] = humHzBDt;
    sf[9] = humLfoDt;
    sf[10] = this.#draftBpL.a1;
    sf[11] = this.#draftBpL.a2;
    sf[12] = this.#draftBpL.a3;
    sf[13] = this.#draftBpR.a1;
    sf[14] = this.#draftBpR.a2;
    sf[15] = this.#draftBpR.a3;
    sf[16] = this.#rumbleLp.a1;
    sf[17] = this.#rumbleLp.a2;
    sf[18] = this.#rumbleLp.a3;

    sf[19] = this.#draftEnv;
    sf[20] = this.#humEnv;
    sf[21] = this.#gainEnv;
    sf[22] = this.#humPhaseA;
    sf[23] = this.#humPhaseB;
    sf[24] = this.#humLfoPhase;
    sf[25] = this.#draftBpL.ic1;
    sf[26] = this.#draftBpL.ic2;
    sf[27] = this.#draftBpR.ic1;
    sf[28] = this.#draftBpR.ic2;
    sf[29] = this.#rumbleLp.ic1;
    sf[30] = this.#rumbleLp.ic2;
    sf[31] = this.#peakAbs;

    si[0] = this.#rng.rng | 0;
    si[1] = mono ? 1 : 0;
    si[2] = active ? 1 : 0;
    si[3] = 0;

    const vKind = kernel.voiceKindI32;
    const vAmp = kernel.voiceAmpF32;
    const vDecay = kernel.voiceDecayF32;
    const vPanL = kernel.voicePanLF32;
    const vPanR = kernel.voicePanRF32;
    const vPhase = kernel.voicePhaseF64;
    const vFreq = kernel.voiceFreqF64;
    const vSweep = kernel.voiceSweepF64;

    for (let k = 0; k < CAVE_DRIP_MAX_VOICES; k++) {
      vKind[k] = this.#voiceKind[k] ?? 0;
      vAmp[k] = this.#voiceAmp[k] ?? 0;
      vDecay[k] = this.#voiceDecay[k] ?? 0.995;
      vPanL[k] = this.#voicePanL[k] ?? Math.SQRT1_2;
      vPanR[k] = this.#voicePanR[k] ?? Math.SQRT1_2;
      vPhase[k] = this.#voicePhase[k] ?? 0;
      vFreq[k] = this.#voiceFreq[k] ?? 900;
      vSweep[k] = this.#voiceSweep[k] ?? 0;
    }

    for (let offset = 0; offset < frames; offset += CAVE_DRIP_WASM_MAX_FRAMES) {
      const chunk = Math.min(CAVE_DRIP_WASM_MAX_FRAMES, frames - offset);
      const flushEnd = offset + chunk >= frames ? 1 : 0;
      kernel.renderBlock(chunk, flushEnd);
      kernel.copyOutputs(outL, outR, offset, chunk);
    }

    this.#draftEnv = sf[19] ?? 0;
    this.#humEnv = sf[20] ?? 0;
    this.#gainEnv = sf[21] ?? 0;
    this.#humPhaseA = sf[22] ?? 0;
    this.#humPhaseB = sf[23] ?? 0;
    this.#humLfoPhase = sf[24] ?? 0;
    this.#draftBpL.ic1 = sf[25] ?? 0;
    this.#draftBpL.ic2 = sf[26] ?? 0;
    this.#draftBpR.ic1 = sf[27] ?? 0;
    this.#draftBpR.ic2 = sf[28] ?? 0;
    this.#rumbleLp.ic1 = sf[29] ?? 0;
    this.#rumbleLp.ic2 = sf[30] ?? 0;
    this.#peakAbs = sf[31] ?? 0;
    this.#rng.rng = (si[0] ?? 1) >>> 0;

    for (let k = 0; k < CAVE_DRIP_MAX_VOICES; k++) {
      this.#voiceAmp[k] = vAmp[k] ?? 0;
      this.#voicePhase[k] = vPhase[k] ?? 0;
      this.#voiceFreq[k] = vFreq[k] ?? 900;
    }
  }
}
