// Zero-allocation procedural DSP engine for `arcward-excavation-bed` (27th AudioWorklet, M5).
// Synthesizes organic, subtle stratum-coupled digging audio: soft damped low earth thud +
// short band-limited granular soil/gravel/rock scrape + gentle settling grit tail, vacuum-honest
// solid conduction, delicate builder-alloy shimmer, and O'Neill Option B Glass-Bay Protection ping.
import { flushDenormal } from '../soundscape/dsp.ts';
import {
  computeExcavationBedTargets,
  EXCAVATION_BED_MAX_VOICES,
  type ExcavationBedSample,
  type ExcavationBedSampleInput,
  type ExcavationBedStats,
  type ExcavationBedTargets,
  type ExcavationStratum,
  emptyExcavationBedSample,
  mergeExcavationBedSample,
} from './types.ts';
import {
  type BurstVoice,
  configureFractureBurstVoice,
  configureGlassGuardVoice,
  EXCAVATION_SILENT_EPS,
  EXCAVATION_TWO_PI,
  makeBurstVoice,
  stepBurstVoiceSample,
} from './voices.ts';
import {
  EXCAVATION_BED_WASM_MAX_FRAMES,
  type ExcavationBedWasmKernel,
  getExcavationBedWasmKernel,
} from './wasm/index.ts';

const SMOOTH_TAU_S = 0.045;
const BED_GRIT_ALPHA = 0.006;
const DUST_CENTER_HZ = 1_150;
const CRUNCH_DAMPING_K = 1.35;
const DUST_DAMPING_K = 1.45;

function softClipSample(x: number): number {
  const a = Math.abs(x);
  if (a <= 0.85) return x;
  const excess = a - 0.85;
  const limited = 0.85 + (0.14 * excess) / (0.14 + excess);
  return x < 0 ? -limited : limited;
}

export class ExcavationBedEngine {
  readonly #sampleRate: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #sample: ExcavationBedSample = emptyExcavationBedSample();
  #targets: ExcavationBedTargets = computeExcavationBedTargets(this.#sample);

  #rngL = 0x3e71_a4b5;
  #rngR = 0x7b3d_19c7;

  // Smoothed continuous envelopes & parameters (`45 ms` de-zippering).
  #crunchEnv = 0;
  #dustEnv = 0;
  #solidEnv = 0;
  #alloyEnv = 0;
  #gainEnv = 0.72;
  #crunchHz = 320;
  #resHz = 82;
  #pan = 0;
  #gritL = 0.25;
  #gritR = 0.25;

  // Oscillator phases for solid tool body & builder-alloy fifth shimmer.
  #solidPhase = 0;
  #alloyPhase1 = 0;
  #alloyPhase2 = 0;

  // Stereo TPT SVF states for surface crunch and settling grit scatter.
  #crL1 = 0;
  #crL2 = 0;
  #crR1 = 0;
  #crR2 = 0;
  #duL1 = 0;
  #duL2 = 0;
  #duR1 = 0;
  #duR2 = 0;

  // Fixed 4-voice fracture burst / Option B glass-guard ping pool (zero per-block allocation).
  readonly #voices: readonly BurstVoice[] = Array.from(
    { length: EXCAVATION_BED_MAX_VOICES },
    makeBurstVoice,
  );
  #nextVoiceSlot = 0;

  #blocks = 0;
  #burstCount = 0;
  #glassGuardCount = 0;
  #peakAbs = 0;

  constructor(sampleRate = 48_000, initial?: Readonly<ExcavationBedSampleInput>) {
    this.#sampleRate =
      Number.isFinite(sampleRate) && sampleRate >= 8_000 && sampleRate <= 192_000
        ? sampleRate
        : 48_000;
    this.#invSr = 1 / this.#sampleRate;
    this.#smoothAlpha = 1 - Math.exp(-this.#invSr / SMOOTH_TAU_S);
    // Pre-warm static WASM kernel & typed-array views once so hot `render()` does 0 allocations.
    getExcavationBedWasmKernel();
    if (initial) {
      this.setSample(initial);
    } else {
      this.#reseedRng(this.#sample.seed);
    }
  }

  get sample(): Readonly<ExcavationBedSample> {
    return this.#sample;
  }

  get targets(): Readonly<ExcavationBedTargets> {
    return this.#targets;
  }

  #reseedRng(seed: number): void {
    const s = seed >>> 0 || 0x3e71_a4b5;
    this.#rngL = s;
    this.#rngR = ((s ^ 0x5a5a_a5a5) + 0x9e37_79b9) >>> 0 || 0x7b3d_19c7;
  }

  #nextNoiseL(): number {
    let x = this.#rngL | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#rngL = x >>> 0 || 1;
    return this.#rngL * 4.656612875245797e-10 * 2 - 1;
  }

  #nextNoiseR(): number {
    let x = this.#rngR | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#rngR = x >>> 0 || 3;
    return this.#rngR * 4.656612875245797e-10 * 2 - 1;
  }

  setSample(patch: Readonly<ExcavationBedSampleInput> | null | undefined): ExcavationBedTargets {
    const prevSeed = this.#sample.seed;
    mergeExcavationBedSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#reseedRng(this.#sample.seed);
    }
    this.#targets = computeExcavationBedTargets(this.#sample);
    return this.#targets;
  }

  /**
   * Triggers a subtle, organic stratum-coupled dig burst (`soil`, `basalt`, `calcite`,
   * `builderAlloy`): click-free attack + damped pitch-dropping earth thud + short band-limited
   * granular soil/gravel/rock scrape + settling grit tail.
   */
  triggerFractureBurst(
    stratum: ExcavationStratum = this.#sample.stratum,
    strength = 0.8,
    pan = this.#sample.pan,
  ): boolean {
    const slot = this.#voices[this.#nextVoiceSlot];
    if (!slot) return false;
    if (!configureFractureBurstVoice(slot, this.#targets, this.#invSr, stratum, strength, pan)) {
      return false;
    }
    this.#nextVoiceSlot = (this.#nextVoiceSlot + 1) % EXCAVATION_BED_MAX_VOICES;
    this.#burstCount++;
    return true;
  }

  /**
   * Triggers a soft crystalline double-harmonic ping when an excavator hits an O'Neill Option B
   * structural glass bay (`Hull Glass Protected — Cannot Excavate Window Bay`).
   */
  triggerGlassGuardPing(strength = 0.85, pan = 0): boolean {
    const slot = this.#voices[this.#nextVoiceSlot];
    if (!slot) return false;
    if (!configureGlassGuardVoice(slot, this.#targets, this.#invSr, strength, pan)) {
      return false;
    }
    this.#nextVoiceSlot = (this.#nextVoiceSlot + 1) % EXCAVATION_BED_MAX_VOICES;
    this.#glassGuardCount++;
    return true;
  }

  reset(): void {
    this.#crunchEnv = 0;
    this.#dustEnv = 0;
    this.#solidEnv = 0;
    this.#alloyEnv = 0;
    this.#gritL = 0.25;
    this.#gritR = 0.25;
    this.#solidPhase = 0;
    this.#alloyPhase1 = 0;
    this.#alloyPhase2 = 0;
    this.#crL1 = 0;
    this.#crL2 = 0;
    this.#crR1 = 0;
    this.#crR2 = 0;
    this.#duL1 = 0;
    this.#duL2 = 0;
    this.#duR1 = 0;
    this.#duR2 = 0;
    for (let i = 0; i < this.#voices.length; i++) {
      const v = this.#voices[i];
      if (!v) continue;
      v.active = false;
      v.env = 0;
      v.attackEnv = 0;
      v.bodyEnv = 0;
      v.gritEnv = 0;
      v.ic1 = 0;
      v.ic2 = 0;
    }
    this.#peakAbs = 0;
  }

  #hasActiveVoice(): boolean {
    for (let i = 0; i < this.#voices.length; i++) {
      if (this.#voices[i]?.active) return true;
    }
    return false;
  }

  /** Renders one stereo block (typically 128 frames) in-place with zero allocations. */
  render(outL: Float32Array, outR: Float32Array): void {
    const frames = Math.min(outL.length, outR.length);
    if (frames <= 0) return;
    this.#blocks++;

    const t = this.#targets;
    const anyVoice = this.#hasActiveVoice();

    // Exact `0.0000` silent fast-path when idle and all envelopes/bursts have settled.
    if (
      !t.active &&
      !anyVoice &&
      this.#crunchEnv < EXCAVATION_SILENT_EPS &&
      this.#dustEnv < EXCAVATION_SILENT_EPS &&
      this.#solidEnv < EXCAVATION_SILENT_EPS &&
      this.#alloyEnv < EXCAVATION_SILENT_EPS
    ) {
      this.#crunchEnv = 0;
      this.#dustEnv = 0;
      this.#solidEnv = 0;
      this.#alloyEnv = 0;
      outL.fill(0, 0, frames);
      outR.fill(0, 0, frames);
      return;
    }

    const blockAlpha = 1 - Math.exp(-(frames * this.#invSr) / SMOOTH_TAU_S);
    this.#crunchHz += (t.crunchHz - this.#crunchHz) * blockAlpha;
    this.#resHz += (t.resonanceHz - this.#resHz) * blockAlpha;
    this.#pan += (t.pan - this.#pan) * blockAlpha;

    const gCr = Math.tan(Math.PI * Math.min(this.#crunchHz * this.#invSr, 0.42));
    const a1Cr = 1 / (1 + gCr * (gCr + CRUNCH_DAMPING_K));
    const a2Cr = gCr * a1Cr;
    const a3Cr = gCr * a2Cr;

    const gDu = Math.tan(Math.PI * Math.min(DUST_CENTER_HZ * this.#invSr, 0.42));
    const a1Du = 1 / (1 + gDu * (gDu + DUST_DAMPING_K));
    const a2Du = gDu * a1Du;
    const a3Du = gDu * a2Du;

    const panAngle = (this.#pan + 1) * (Math.PI * 0.25);
    const panL = Math.cos(panAngle) * Math.SQRT2;
    const panR = Math.sin(panAngle) * Math.SQRT2;

    const solidInc = EXCAVATION_TWO_PI * (this.#resHz * 0.5) * this.#invSr;
    const alloyInc1 = EXCAVATION_TWO_PI * this.#resHz * this.#invSr;
    const alloyInc2 = EXCAVATION_TWO_PI * (this.#resHz * 1.498) * this.#invSr;
    const alpha = this.#smoothAlpha;
    const mono = t.monoAudio;

    const wasm = getExcavationBedWasmKernel();
    if (wasm) {
      this.#renderWasm(
        wasm,
        outL,
        outR,
        frames,
        t,
        alpha,
        a1Cr,
        a2Cr,
        a3Cr,
        a1Du,
        a2Du,
        a3Du,
        panL,
        panR,
        solidInc,
        alloyInc1,
        alloyInc2,
        mono,
        anyVoice,
      );
      return;
    }

    let crEnv = this.#crunchEnv;
    let duEnv = this.#dustEnv;
    let soEnv = this.#solidEnv;
    let alEnv = this.#alloyEnv;
    let gEnv = this.#gainEnv;
    let gritL = this.#gritL;
    let gritR = this.#gritR;
    let crL1 = this.#crL1;
    let crL2 = this.#crL2;
    let crR1 = this.#crR1;
    let crR2 = this.#crR2;
    let duL1 = this.#duL1;
    let duL2 = this.#duL2;
    let duR1 = this.#duR1;
    let duR2 = this.#duR2;
    let solidPhase = this.#solidPhase;
    let alPhase1 = this.#alloyPhase1;
    let alPhase2 = this.#alloyPhase2;
    let peak = this.#peakAbs;

    for (let i = 0; i < frames; i++) {
      crEnv += (t.surfaceCrunch - crEnv) * alpha;
      duEnv += (t.airborneDust - duEnv) * alpha;
      soEnv += (t.solidConduct - soEnv) * alpha;
      alEnv += (t.alloyShimmer - alEnv) * alpha;
      gEnv += (t.masterGain - gEnv) * alpha;

      const nL = this.#nextNoiseL();
      const nR = mono ? nL : this.#nextNoiseR();
      gritL += (nL * nL - gritL) * BED_GRIT_ALPHA;
      gritR = mono ? gritL : gritR + (nR * nR - gritR) * BED_GRIT_ALPHA;
      let sigL = 0;
      let sigR = 0;

      // 1. Warm damped granular soil/rock surface crunch (lowpass + bandpass blend, zero whistle).
      if (crEnv > EXCAVATION_SILENT_EPS) {
        const v3L = nL - crL2;
        const v1L = a1Cr * crL1 + a2Cr * v3L;
        const v2L = crL2 + a2Cr * crL1 + a3Cr * v3L;
        crL1 = 2 * v1L - crL1;
        crL2 = 2 * v2L - crL2;

        const v3R = nR - crR2;
        const v1R = a1Cr * crR1 + a2Cr * v3R;
        const v2R = crR2 + a2Cr * crR1 + a3Cr * v3R;
        crR1 = 2 * v1R - crR1;
        crR2 = 2 * v2R - crR2;

        const grainL = (v1L * 0.55 + v2L * 0.45) * (0.45 + 1.35 * gritL);
        const grainR = (v1R * 0.55 + v2R * 0.45) * (0.45 + 1.35 * gritR);
        sigL += grainL * crEnv * panL * 0.17;
        sigR += grainR * crEnv * panR * 0.17;
      }

      // 2. Subtle settling grit / airborne dust scatter (strictly 0 in vacuum).
      if (duEnv > EXCAVATION_SILENT_EPS) {
        const v3L = nL - duL2;
        const v1L = a1Du * duL1 + a2Du * v3L;
        const v2L = duL2 + a2Du * duL1 + a3Du * v3L;
        duL1 = 2 * v1L - duL1;
        duL2 = 2 * v2L - duL2;

        const v3R = nR - duR2;
        const v1R = a1Du * duR1 + a2Du * v3R;
        const v2R = duR2 + a2Du * duR1 + a3Du * v3R;
        duR1 = 2 * v1R - duR1;
        duR2 = 2 * v2R - duR2;

        sigL += v1L * (0.35 + 1.65 * gritL) * duEnv * 0.09;
        sigR += v1R * (0.35 + 1.65 * gritR) * duEnv * 0.09;
      }

      // 3. Subtle solid-conducted low tool body (conducts cleanly in thin/vacuum atmospheres).
      if (soEnv > EXCAVATION_SILENT_EPS) {
        solidPhase += solidInc;
        if (solidPhase >= EXCAVATION_TWO_PI) solidPhase -= EXCAVATION_TWO_PI;
        const vib = Math.sin(solidPhase) * soEnv * 0.06;
        sigL += vib * panL;
        sigR += vib * panR;
      }

      // 4. Delicate builder-alloy harmonic shimmer (perfect fifth overtone, deep alloy strata only).
      if (alEnv > EXCAVATION_SILENT_EPS) {
        alPhase1 += alloyInc1;
        if (alPhase1 >= EXCAVATION_TWO_PI) alPhase1 -= EXCAVATION_TWO_PI;
        alPhase2 += alloyInc2;
        if (alPhase2 >= EXCAVATION_TWO_PI) alPhase2 -= EXCAVATION_TWO_PI;
        const shimmer = (0.68 * Math.sin(alPhase1) + 0.32 * Math.sin(alPhase2)) * alEnv * 0.085;
        sigL += shimmer * panL;
        sigR += shimmer * panR;
      }

      // 5. Fixed 4-voice organic dig burst & Option B glass-bay guard ping pool.
      if (anyVoice) {
        for (let vIdx = 0; vIdx < EXCAVATION_BED_MAX_VOICES; vIdx++) {
          const v = this.#voices[vIdx];
          if (!v?.active) continue;
          const outV = stepBurstVoiceSample(v, nL, nR);
          sigL += outV * v.panL;
          sigR += outV * v.panR;
        }
      }

      let oL = softClipSample(sigL * gEnv);
      let oR = softClipSample(sigR * gEnv);
      if (mono) {
        const m = 0.5 * (oL + oR);
        oL = m;
        oR = m;
      }
      outL[i] = oL;
      outR[i] = oR;
      const aL = Math.abs(oL);
      const aR = Math.abs(oR);
      if (aL > peak) peak = aL;
      if (aR > peak) peak = aR;
    }

    this.#crunchEnv = flushDenormal(crEnv);
    this.#dustEnv = flushDenormal(duEnv);
    this.#solidEnv = flushDenormal(soEnv);
    this.#alloyEnv = flushDenormal(alEnv);
    this.#gainEnv = flushDenormal(gEnv);
    this.#gritL = flushDenormal(gritL);
    this.#gritR = flushDenormal(gritR);
    this.#crL1 = flushDenormal(crL1);
    this.#crL2 = flushDenormal(crL2);
    this.#crR1 = flushDenormal(crR1);
    this.#crR2 = flushDenormal(crR2);
    this.#duL1 = flushDenormal(duL1);
    this.#duL2 = flushDenormal(duL2);
    this.#duR1 = flushDenormal(duR1);
    this.#duR2 = flushDenormal(duR2);
    this.#solidPhase = solidPhase;
    this.#alloyPhase1 = alPhase1;
    this.#alloyPhase2 = alPhase2;
    this.#peakAbs = peak;
  }

  #renderWasm(
    wasm: ExcavationBedWasmKernel,
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    t: ExcavationBedTargets,
    alpha: number,
    a1Cr: number,
    a2Cr: number,
    a3Cr: number,
    a1Du: number,
    a2Du: number,
    a3Du: number,
    panL: number,
    panR: number,
    solidInc: number,
    alloyInc1: number,
    alloyInc2: number,
    mono: boolean,
    anyVoice: boolean,
  ): void {
    const s = wasm.stateF64;
    const iv = wasm.stateI32;

    s[0] = t.surfaceCrunch;
    s[1] = t.airborneDust;
    s[2] = t.solidConduct;
    s[3] = t.alloyShimmer;
    s[4] = t.masterGain;
    s[5] = alpha;
    s[6] = a1Cr;
    s[7] = a2Cr;
    s[8] = a3Cr;
    s[9] = a1Du;
    s[10] = a2Du;
    s[11] = a3Du;
    s[12] = panL;
    s[13] = panR;
    s[14] = solidInc;
    s[15] = alloyInc1;
    s[16] = alloyInc2;
    s[17] = this.#crunchEnv;
    s[18] = this.#dustEnv;
    s[19] = this.#solidEnv;
    s[20] = this.#alloyEnv;
    s[21] = this.#gainEnv;
    s[22] = this.#crL1;
    s[23] = this.#crL2;
    s[24] = this.#crR1;
    s[25] = this.#crR2;
    s[26] = this.#duL1;
    s[27] = this.#duL2;
    s[28] = this.#duR1;
    s[29] = this.#duR2;
    s[30] = this.#solidPhase;
    s[31] = this.#alloyPhase1;
    s[32] = this.#alloyPhase2;
    s[33] = this.#peakAbs;
    s[34] = this.#gritL;
    s[35] = this.#gritR;

    iv[0] = this.#rngL | 0;
    iv[1] = this.#rngR | 0;
    iv[2] = mono ? 1 : 0;
    iv[3] = anyVoice ? 1 : 0;

    if (anyVoice) {
      const vi = wasm.voiceI32;
      const vf = wasm.voiceF64;
      for (let vIdx = 0; vIdx < EXCAVATION_BED_MAX_VOICES; vIdx++) {
        const v = this.#voices[vIdx];
        const iBase = vIdx * 2;
        if (!v?.active) {
          vi[iBase] = 0;
          continue;
        }
        vi[iBase] = 1;
        vi[iBase + 1] = v.isGlassPing ? 1 : 0;
        s[36 + vIdx] = v.attackEnv;
        s[40 + vIdx] = v.attackAlpha;
        s[44 + vIdx] = v.bodyEnv;
        s[48 + vIdx] = v.bodyDecay;
        s[52 + vIdx] = v.minInc;
        s[56 + vIdx] = v.gritEnv;
        const fBase = vIdx * 14;
        vf[fBase] = v.env;
        vf[fBase + 1] = v.decayPerSample;
        vf[fBase + 2] = v.phase1;
        vf[fBase + 3] = v.phase2;
        vf[fBase + 4] = v.inc1;
        vf[fBase + 5] = v.inc2;
        vf[fBase + 6] = v.toneMix;
        vf[fBase + 7] = v.panL;
        vf[fBase + 8] = v.panR;
        vf[fBase + 9] = v.ic1;
        vf[fBase + 10] = v.ic2;
        const a1 = 1 / (1 + v.g * (v.g + v.k));
        const a2 = v.g * a1;
        const a3 = v.g * a2;
        vf[fBase + 11] = a1;
        vf[fBase + 12] = a2;
        vf[fBase + 13] = a3;
      }
    }

    let offset = 0;
    while (offset < frames) {
      const remaining = frames - offset;
      const chunk = Math.min(remaining, EXCAVATION_BED_WASM_MAX_FRAMES);
      const flushEnd = offset + chunk >= frames ? 1 : 0;
      wasm.renderBlock(chunk, flushEnd);
      wasm.copyOutputs(outL, outR, offset, chunk);
      offset += chunk;
    }

    this.#crunchEnv = s[17] ?? 0;
    this.#dustEnv = s[18] ?? 0;
    this.#solidEnv = s[19] ?? 0;
    this.#alloyEnv = s[20] ?? 0;
    this.#gainEnv = s[21] ?? 0;
    this.#crL1 = s[22] ?? 0;
    this.#crL2 = s[23] ?? 0;
    this.#crR1 = s[24] ?? 0;
    this.#crR2 = s[25] ?? 0;
    this.#duL1 = s[26] ?? 0;
    this.#duL2 = s[27] ?? 0;
    this.#duR1 = s[28] ?? 0;
    this.#duR2 = s[29] ?? 0;
    this.#solidPhase = s[30] ?? 0;
    this.#alloyPhase1 = s[31] ?? 0;
    this.#alloyPhase2 = s[32] ?? 0;
    this.#peakAbs = s[33] ?? 0;
    this.#gritL = s[34] ?? 0;
    this.#gritR = s[35] ?? 0;
    this.#rngL = (iv[0] ?? 1) >>> 0;
    this.#rngR = (iv[1] ?? 3) >>> 0;

    if (anyVoice) {
      const vi = wasm.voiceI32;
      const vf = wasm.voiceF64;
      for (let vIdx = 0; vIdx < EXCAVATION_BED_MAX_VOICES; vIdx++) {
        const v = this.#voices[vIdx];
        if (!v?.active) continue;
        const active = (vi[vIdx * 2] ?? 0) !== 0;
        const fBase = vIdx * 14;
        v.active = active;
        v.env = vf[fBase] ?? 0;
        v.phase1 = vf[fBase + 2] ?? 0;
        v.phase2 = vf[fBase + 3] ?? 0;
        v.inc1 = vf[fBase + 4] ?? 0;
        v.ic1 = vf[fBase + 9] ?? 0;
        v.ic2 = vf[fBase + 10] ?? 0;
        v.attackEnv = s[36 + vIdx] ?? 0;
        v.bodyEnv = s[44 + vIdx] ?? 0;
        v.gritEnv = s[56 + vIdx] ?? 0;
      }
    }
  }

  stats(): ExcavationBedStats {
    let activeVoices = 0;
    for (let i = 0; i < this.#voices.length; i++) {
      if (this.#voices[i]?.active) activeVoices++;
    }
    return {
      blocks: this.#blocks,
      activeVoices,
      burstCount: this.#burstCount,
      glassGuardCount: this.#glassGuardCount,
      crunchEnv: this.#crunchEnv,
      dustEnv: this.#dustEnv,
      alloyEnv: this.#alloyEnv,
      peakAbs: this.#peakAbs,
    };
  }
}
