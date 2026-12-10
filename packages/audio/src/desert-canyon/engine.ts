// Pure, allocation-free stereo DSP engine for `DesertCanyonProcessor`
// (`arcward-desert-canyon`, 22nd registered procedural AudioWorklet):
//   1. Singing Sand Dune Booming Resonance (`65–105 Hz` warm geophysical dune hum)
//   2. Canyon & Hoodoo Aeolian Rock-Slot Whistle (gentle dual resonant gorge flutes)
//   3. Salt-Flat Thermal Crust Crackle (fixed-pool stochastic crystalline expansion ticks)
//   4. Near-Ground Sand-Saltation Whisper (wind-modulated granular hiss `< 80 m` AGL)
import {
  computeDesertCanyonTargets,
  DESERT_CANYON_MAX_CRACKLES,
  type DesertCanyonSample,
  type DesertCanyonSampleInput,
  type DesertCanyonStats,
  type DesertCanyonTargets,
  emptyDesertCanyonSample,
  mergeDesertCanyonSample,
  sanitizeDesertCanyonSample,
} from './types.ts';
import {
  copyDesertCanyonOutputs,
  createDesertCanyonWasmViews,
  DESERT_CANYON_WASM_MAX_BLOCK,
  type DesertCanyonWasmViews,
  F64_ALPHA,
  F64_DUNE_LFO_PHASE,
  F64_DUNE_LP_L,
  F64_DUNE_LP_R,
  F64_DUNE_PHASE_A,
  F64_DUNE_PHASE_B,
  F64_ENV_CRACKLE,
  F64_ENV_DUNE,
  F64_ENV_GAIN,
  F64_ENV_SALTATION,
  F64_ENV_WHISTLE,
  F64_ENV_WIND,
  F64_INV_SR,
  F64_PEAK_ABS,
  F64_SALT_GRAIN_PHASE,
  F64_SALT_LP_L,
  F64_SALT_LP_R,
  F64_SALT_PREV_L,
  F64_SALT_PREV_R,
  F64_SLOT_BAND_L,
  F64_SLOT_BAND_R,
  F64_SLOT_LFO_L,
  F64_SLOT_LFO_R,
  F64_SLOT_LOW_L,
  F64_SLOT_LOW_R,
  F64_SR,
  F64_TGT_CRACKLE,
  F64_TGT_DUNE,
  F64_TGT_GAIN,
  F64_TGT_SALTATION,
  F64_TGT_WHISTLE,
  F64_TGT_WIND,
  I32_CRK_COOLDOWN,
  I32_CRK_COUNT,
  I32_MONO,
  I32_REDUCED,
  isDesertCanyonTsFallbackForced,
} from './wasm/runtime.ts';

const TWO_PI = Math.PI * 2;
const SILENT_ENV_EPS = 1e-6;

function flushDenormal(x: number): number {
  return Math.abs(x) < 1e-24 ? 0 : x;
}

function softLimit(x: number): number {
  return x / (1 + 0.35 * Math.abs(x));
}

export class DesertCanyonEngine {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #sample: DesertCanyonSample;
  #targets: DesertCanyonTargets;
  readonly #v: DesertCanyonWasmViews;

  #blocks = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<DesertCanyonSampleInput> | null) {
    this.#sr =
      Number.isFinite(sampleRate) && sampleRate >= 8_000 && sampleRate <= 192_000
        ? sampleRate
        : 48_000;
    this.#invSr = 1 / this.#sr;
    this.#smoothAlpha = 1 - Math.exp(-1 / (0.045 * this.#sr));
    this.#sample = sanitizeDesertCanyonSample(initialSample, emptyDesertCanyonSample());
    this.#targets = computeDesertCanyonTargets(this.#sample);
    this.#v = createDesertCanyonWasmViews();
    this.#v.scalF64[F64_SR] = this.#sr;
    this.#v.scalF64[F64_INV_SR] = this.#invSr;
    this.#v.scalF64[F64_ALPHA] = this.#smoothAlpha;
    this.reset();
  }

  get usesWasm(): boolean {
    return this.#v.hasWasm && !isDesertCanyonTsFallbackForced();
  }

  get sample(): Readonly<DesertCanyonSample> {
    return this.#sample;
  }

  get targets(): Readonly<DesertCanyonTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<DesertCanyonSampleInput> | null | undefined): DesertCanyonTargets {
    mergeDesertCanyonSample(this.#sample, patch);
    this.#targets = computeDesertCanyonTargets(this.#sample);
    return this.#targets;
  }

  reset(): void {
    const s = this.#v.scalF64;
    const iv = this.#v.scalI32;
    this.#blocks = 0;
    this.#v.rngU32[0] = this.#sample.seed >>> 0 || 0x5a17_d04e;
    iv[I32_CRK_COOLDOWN] = Math.floor(0.08 * this.#sr);
    iv[I32_CRK_COUNT] = 0;
    s[F64_PEAK_ABS] = 0;
    s[F64_ENV_DUNE] = 0;
    s[F64_ENV_WHISTLE] = 0;
    s[F64_ENV_CRACKLE] = 0;
    s[F64_ENV_SALTATION] = 0;
    s[F64_ENV_GAIN] = 0;
    s[F64_ENV_WIND] = 0;
    s[F64_DUNE_PHASE_A] = 0;
    s[F64_DUNE_PHASE_B] = 0;
    s[F64_DUNE_LFO_PHASE] = 0;
    s[F64_DUNE_LP_L] = 0;
    s[F64_DUNE_LP_R] = 0;
    s[F64_SLOT_LOW_L] = 0;
    s[F64_SLOT_BAND_L] = 0;
    s[F64_SLOT_LOW_R] = 0;
    s[F64_SLOT_BAND_R] = 0;
    s[F64_SLOT_LFO_L] = 0;
    s[F64_SLOT_LFO_R] = 1.7;
    this.#v.crkActive.fill(0);
    this.#v.crkAmp.fill(0);
    s[F64_SALT_PREV_L] = 0;
    s[F64_SALT_PREV_R] = 0;
    s[F64_SALT_LP_L] = 0;
    s[F64_SALT_LP_R] = 0;
    s[F64_SALT_GRAIN_PHASE] = 0;
  }

  /** Manually triggers a single thermal salt-crust expansion crackle tick (useful for tests/workbench). */
  triggerCrackle(strength = 0.75, pan = 0): boolean {
    if (!this.#targets.active) return false;
    const clampedStrength = Number.isFinite(strength)
      ? Math.max(0.05, Math.min(1, strength))
      : 0.75;
    const clampedPan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
    return this.#spawnCrackleVoice(clampedStrength, clampedPan);
  }

  stats(): DesertCanyonStats {
    const s = this.#v.scalF64;
    let activeCrackles = 0;
    for (let i = 0; i < DESERT_CANYON_MAX_CRACKLES; i++) {
      if (this.#v.crkActive[i] === 1) activeCrackles++;
    }
    return {
      blocks: this.#blocks,
      activeCrackles,
      crackleCount: this.#v.scalI32[I32_CRK_COUNT] ?? 0,
      duneEnv: s[F64_ENV_DUNE] ?? 0,
      whistleEnv: s[F64_ENV_WHISTLE] ?? 0,
      saltationEnv: s[F64_ENV_SALTATION] ?? 0,
      peakAbs: s[F64_PEAK_ABS] ?? 0,
    };
  }

  #nextRand01(): number {
    let x = (this.#v.rngU32[0] ?? 1) | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    const u = x >>> 0 || 1;
    this.#v.rngU32[0] = u;
    return (u & 0x00ff_ffff) / 16_777_216;
  }

  #nextSigned(): number {
    return this.#nextRand01() * 2 - 1;
  }

  #spawnCrackleVoice(strength: number, pan: number): boolean {
    const v = this.#v;
    let slot = -1;
    for (let i = 0; i < DESERT_CANYON_MAX_CRACKLES; i++) {
      if (v.crkActive[i] === 0) {
        slot = i;
        break;
      }
    }
    if (slot < 0) return false;
    const freqHz = 2_100 + this.#nextRand01() * 2_600;
    const decayS = 0.004 + this.#nextRand01() * 0.011;
    const angle = (pan + 1) * 0.25 * Math.PI;
    v.crkActive[slot] = 1;
    v.crkPhase[slot] = 0;
    v.crkPhaseInc[slot] = TWO_PI * freqHz * this.#invSr;
    v.crkAmp[slot] = 0.28 * strength;
    v.crkDecay[slot] = Math.exp(-1 / (decayS * this.#sr));
    v.crkPanL[slot] = Math.cos(angle);
    v.crkPanR[slot] = Math.sin(angle);
    v.scalI32[I32_CRK_COUNT] = (v.scalI32[I32_CRK_COUNT] ?? 0) + 1;
    return true;
  }

  renderBlock(outL: Float32Array, outR: Float32Array): void {
    const n = Math.min(outL.length, outR.length);
    this.#blocks++;
    const t = this.#targets;
    const s = this.#v.scalF64;

    // Strict 0.0000 silent fast-path when inactive and envelopes have decayed.
    const isSilentState =
      !t.active &&
      (s[F64_ENV_DUNE] ?? 0) < SILENT_ENV_EPS &&
      (s[F64_ENV_WHISTLE] ?? 0) < SILENT_ENV_EPS &&
      (s[F64_ENV_CRACKLE] ?? 0) < SILENT_ENV_EPS &&
      (s[F64_ENV_SALTATION] ?? 0) < SILENT_ENV_EPS;
    if (isSilentState) {
      outL.fill(0, 0, n);
      outR.fill(0, 0, n);
      s[F64_ENV_DUNE] = 0;
      s[F64_ENV_WHISTLE] = 0;
      s[F64_ENV_CRACKLE] = 0;
      s[F64_ENV_SALTATION] = 0;
      s[F64_ENV_GAIN] = 0;
      return;
    }

    s[F64_TGT_DUNE] = t.active ? t.singingDune : 0;
    s[F64_TGT_WHISTLE] = t.active ? t.canyonWhistle : 0;
    s[F64_TGT_CRACKLE] = t.active ? t.saltCrackle : 0;
    s[F64_TGT_SALTATION] = t.active ? t.sandSaltation : 0;
    s[F64_TGT_GAIN] = t.active ? t.masterGain : 0;
    s[F64_TGT_WIND] = t.windNorm;
    this.#v.scalI32[I32_REDUCED] = t.reducedMotion ? 1 : 0;
    this.#v.scalI32[I32_MONO] = t.monoAudio ? 1 : 0;

    const wasmRender =
      !isDesertCanyonTsFallbackForced() && this.#v.renderBlock !== null
        ? this.#v.renderBlock
        : null;

    let maxPeak = 0;
    let offset = 0;
    while (offset < n) {
      const chunk = Math.min(DESERT_CANYON_WASM_MAX_BLOCK, n - offset);
      if (wasmRender !== null) {
        wasmRender(chunk);
        copyDesertCanyonOutputs(this.#v, outL, outR, offset, chunk);
        const chunkPeak = s[F64_PEAK_ABS] ?? 0;
        if (chunkPeak > maxPeak) maxPeak = chunkPeak;
      } else {
        const chunkPeak = this.#renderChunkTs(outL, outR, offset, chunk);
        if (chunkPeak > maxPeak) maxPeak = chunkPeak;
      }
      offset += chunk;
    }
    s[F64_PEAK_ABS] = maxPeak;
  }

  #renderChunkTs(outL: Float32Array, outR: Float32Array, offset: number, n: number): number {
    const v = this.#v;
    const s = v.scalF64;
    const iv = v.scalI32;

    const alpha = this.#smoothAlpha;
    const tgtDune = s[F64_TGT_DUNE] ?? 0;
    const tgtWhistle = s[F64_TGT_WHISTLE] ?? 0;
    const tgtCrackle = s[F64_TGT_CRACKLE] ?? 0;
    const tgtSaltation = s[F64_TGT_SALTATION] ?? 0;
    const tgtGain = s[F64_TGT_GAIN] ?? 0;
    const tgtWind = s[F64_TGT_WIND] ?? 0;
    const reduced = (iv[I32_REDUCED] ?? 0) !== 0;
    const mono = (iv[I32_MONO] ?? 0) !== 0;

    let envDune = s[F64_ENV_DUNE] ?? 0;
    let envWhistle = s[F64_ENV_WHISTLE] ?? 0;
    let envCrackle = s[F64_ENV_CRACKLE] ?? 0;
    let envSaltation = s[F64_ENV_SALTATION] ?? 0;
    let envGain = s[F64_ENV_GAIN] ?? 0;
    let envWind = s[F64_ENV_WIND] ?? 0;

    let dunePhaseA = s[F64_DUNE_PHASE_A] ?? 0;
    let dunePhaseB = s[F64_DUNE_PHASE_B] ?? 0;
    let duneLfoPhase = s[F64_DUNE_LFO_PHASE] ?? 0;
    let duneLpL = s[F64_DUNE_LP_L] ?? 0;
    let duneLpR = s[F64_DUNE_LP_R] ?? 0;

    let slotLowL = s[F64_SLOT_LOW_L] ?? 0;
    let slotBandL = s[F64_SLOT_BAND_L] ?? 0;
    let slotLowR = s[F64_SLOT_LOW_R] ?? 0;
    let slotBandR = s[F64_SLOT_BAND_R] ?? 0;
    let slotLfoL = s[F64_SLOT_LFO_L] ?? 0;
    let slotLfoR = s[F64_SLOT_LFO_R] ?? 1.7;

    let saltPrevL = s[F64_SALT_PREV_L] ?? 0;
    let saltPrevR = s[F64_SALT_PREV_R] ?? 0;
    let saltLpL = s[F64_SALT_LP_L] ?? 0;
    let saltLpR = s[F64_SALT_LP_R] ?? 0;
    let saltGrainPhase = s[F64_SALT_GRAIN_PHASE] ?? 0;

    let crackleCooldownSamples = iv[I32_CRK_COOLDOWN] ?? 0;

    // Precompute block-rate filter coefficients from current smoothed wind.
    const lfoRateScale = reduced ? 0.3 : 1;
    const duneBaseHz = 72 + 24 * envWind;
    const duneIncA = TWO_PI * duneBaseHz * this.#invSr;
    const duneIncB = TWO_PI * (duneBaseHz * 1.498) * this.#invSr;
    const duneLfoInc = TWO_PI * (0.14 * lfoRateScale) * this.#invSr;

    const slotLfoIncL = TWO_PI * (0.19 * lfoRateScale) * this.#invSr;
    const slotLfoIncR = TWO_PI * (0.23 * lfoRateScale) * this.#invSr;
    const slotFreqL = 320 + 210 * envWind + 35 * Math.sin(slotLfoL);
    const slotFreqR = 465 + 270 * envWind + 42 * Math.sin(slotLfoR);
    const fL = Math.min(0.45, 2 * Math.sin(Math.PI * slotFreqL * this.#invSr));
    const fR = Math.min(0.45, 2 * Math.sin(Math.PI * slotFreqR * this.#invSr));
    const slotQ = 0.24;

    const saltLpCoeff = Math.min(0.55, TWO_PI * (2_800 + 1_900 * envWind) * this.#invSr);
    const saltGrainInc = TWO_PI * (4.2 * lfoRateScale) * this.#invSr;
    const duneLpCoeff = Math.min(0.25, TWO_PI * 190 * this.#invSr);

    let peak = 0;

    for (let i = 0; i < n; i++) {
      envDune += alpha * (tgtDune - envDune);
      envWhistle += alpha * (tgtWhistle - envWhistle);
      envCrackle += alpha * (tgtCrackle - envCrackle);
      envSaltation += alpha * (tgtSaltation - envSaltation);
      envGain += alpha * (tgtGain - envGain);
      envWind += alpha * (tgtWind - envWind);

      const whiteL = this.#nextSigned();
      const whiteR = this.#nextSigned();

      // 1. Singing Sand Dune Booming Resonance (65-105 Hz warm geophysical hum).
      let duneL = 0;
      let duneR = 0;
      if (envDune > SILENT_ENV_EPS) {
        dunePhaseA += duneIncA;
        if (dunePhaseA >= TWO_PI) dunePhaseA -= TWO_PI;
        dunePhaseB += duneIncB;
        if (dunePhaseB >= TWO_PI) dunePhaseB -= TWO_PI;
        duneLfoPhase += duneLfoInc;
        if (duneLfoPhase >= TWO_PI) duneLfoPhase -= TWO_PI;
        const swell = reduced ? 0.85 : 0.72 + 0.28 * Math.sin(duneLfoPhase);
        const rawL = Math.sin(dunePhaseA) * 0.68 + Math.sin(dunePhaseB) * 0.22 + whiteL * 0.08;
        const rawR =
          Math.sin(dunePhaseA + 0.35) * 0.68 + Math.sin(dunePhaseB + 0.5) * 0.22 + whiteR * 0.08;
        duneLpL += duneLpCoeff * (rawL - duneLpL);
        duneLpR += duneLpCoeff * (rawR - duneLpR);
        const dg = envDune * swell * 0.28;
        duneL = duneLpL * dg;
        duneR = duneLpR * dg;
      }

      // 2. Canyon & Hoodoo Aeolian Rock-Slot Whistle (dual resonant gorge flutes).
      let whistleL = 0;
      let whistleR = 0;
      if (envWhistle > SILENT_ENV_EPS) {
        slotLfoL += slotLfoIncL;
        if (slotLfoL >= TWO_PI) slotLfoL -= TWO_PI;
        slotLfoR += slotLfoIncR;
        if (slotLfoR >= TWO_PI) slotLfoR -= TWO_PI;
        const highL = whiteL - slotLowL - slotQ * slotBandL;
        slotBandL += fL * highL;
        slotLowL += fL * slotBandL;
        const highR = whiteR - slotLowR - slotQ * slotBandR;
        slotBandR += fR * highR;
        slotLowR += fR * slotBandR;
        const modL = reduced ? 0.8 : 0.65 + 0.35 * Math.sin(slotLfoL);
        const modR = reduced ? 0.8 : 0.65 + 0.35 * Math.sin(slotLfoR);
        const wg = envWhistle * 0.16;
        whistleL = (slotBandL * modL * 0.78 + slotBandR * modR * 0.22) * wg;
        whistleR = (slotBandR * modR * 0.78 + slotBandL * modL * 0.22) * wg;
      }

      // 3. Salt-Flat Thermal Crust Crackle (stochastic crystalline expansion ticks).
      let crackleL = 0;
      let crackleR = 0;
      if (envCrackle > SILENT_ENV_EPS) {
        crackleCooldownSamples--;
        if (crackleCooldownSamples <= 0) {
          const minGapS = reduced ? 0.35 : 0.11;
          const randGapS = (reduced ? 0.85 : 0.42) * (1.25 - 0.65 * envCrackle);
          crackleCooldownSamples = Math.max(
            64,
            Math.floor((minGapS + this.#nextRand01() * randGapS) * this.#sr),
          );
          if (this.#nextRand01() < 0.35 + 0.55 * envCrackle) {
            this.#spawnCrackleVoice(0.35 + 0.65 * this.#nextRand01(), this.#nextSigned() * 0.85);
          }
        }
        for (let idx = 0; idx < DESERT_CANYON_MAX_CRACKLES; idx++) {
          if (v.crkActive[idx] === 0) continue;
          const phase = (v.crkPhase[idx] ?? 0) + (v.crkPhaseInc[idx] ?? 0);
          v.crkPhase[idx] = phase >= TWO_PI ? phase - TWO_PI : phase;
          const amp = (v.crkAmp[idx] ?? 0) * (v.crkDecay[idx] ?? 0.99);
          if (amp < 1e-4) {
            v.crkActive[idx] = 0;
            v.crkAmp[idx] = 0;
            continue;
          }
          v.crkAmp[idx] = amp;
          const sig = Math.sin(phase) * amp * envCrackle;
          crackleL += sig * (v.crkPanL[idx] ?? Math.SQRT1_2);
          crackleR += sig * (v.crkPanR[idx] ?? Math.SQRT1_2);
        }
      }

      // 4. Near-Ground Sand-Saltation Whisper (wind-modulated granular hiss < 80 m AGL).
      let saltL = 0;
      let saltR = 0;
      if (envSaltation > SILENT_ENV_EPS) {
        saltGrainPhase += saltGrainInc;
        if (saltGrainPhase >= TWO_PI) saltGrainPhase -= TWO_PI;
        const hpL = whiteL - saltPrevL;
        saltPrevL = whiteL;
        const hpR = whiteR - saltPrevR;
        saltPrevR = whiteR;
        saltLpL += saltLpCoeff * (hpL - saltLpL);
        saltLpR += saltLpCoeff * (hpR - saltLpR);
        const flutter = reduced ? 0.85 : 0.78 + 0.22 * Math.sin(saltGrainPhase);
        const sg = envSaltation * flutter * 0.14;
        saltL = saltLpL * sg;
        saltR = saltLpR * sg;
      }

      let mixL = (duneL + whistleL + crackleL + saltL) * envGain;
      let mixR = (duneR + whistleR + crackleR + saltR) * envGain;
      if (mono) {
        const m = 0.5 * (mixL + mixR);
        mixL = m;
        mixR = m;
      }
      mixL = softLimit(mixL);
      mixR = softLimit(mixR);
      outL[offset + i] = mixL;
      outR[offset + i] = mixR;

      const absL = Math.abs(mixL);
      const absR = Math.abs(mixR);
      if (absL > peak) peak = absL;
      if (absR > peak) peak = absR;
    }

    iv[I32_CRK_COOLDOWN] = crackleCooldownSamples;
    s[F64_ENV_DUNE] = flushDenormal(envDune);
    s[F64_ENV_WHISTLE] = flushDenormal(envWhistle);
    s[F64_ENV_CRACKLE] = flushDenormal(envCrackle);
    s[F64_ENV_SALTATION] = flushDenormal(envSaltation);
    s[F64_ENV_GAIN] = envGain;
    s[F64_ENV_WIND] = envWind;
    s[F64_DUNE_PHASE_A] = dunePhaseA;
    s[F64_DUNE_PHASE_B] = dunePhaseB;
    s[F64_DUNE_LFO_PHASE] = duneLfoPhase;
    s[F64_DUNE_LP_L] = flushDenormal(duneLpL);
    s[F64_DUNE_LP_R] = flushDenormal(duneLpR);
    s[F64_SLOT_LOW_L] = flushDenormal(slotLowL);
    s[F64_SLOT_BAND_L] = flushDenormal(slotBandL);
    s[F64_SLOT_LOW_R] = flushDenormal(slotLowR);
    s[F64_SLOT_BAND_R] = flushDenormal(slotBandR);
    s[F64_SLOT_LFO_L] = slotLfoL;
    s[F64_SLOT_LFO_R] = slotLfoR;
    s[F64_SALT_PREV_L] = saltPrevL;
    s[F64_SALT_PREV_R] = saltPrevR;
    s[F64_SALT_LP_L] = flushDenormal(saltLpL);
    s[F64_SALT_LP_R] = flushDenormal(saltLpR);
    s[F64_SALT_GRAIN_PHASE] = saltGrainPhase;
    return peak;
  }
}
