// Ultra-lightweight (< 0.05 ms/block) zero-allocation deterministic stereo DSP for
// `AlpineGlacierProcessor` (`arcward-alpine-glacier`, 21st registered AudioWorklet):
// 1) Deep sub-ice resonant creaks & groans
// 2) Stochastic distant ice-shelf calving cracks & muffled bass rumbles
// 3) Crystalline high-pass spindrift hiss (wind + altitude modulated)
// 4) Subtle glacial meltwater rivulet trickle
import {
  ALPINE_GLACIER_MAX_RIVULETS,
  type AlpineGlacierSample,
  type AlpineGlacierSampleInput,
  type AlpineGlacierStats,
  type AlpineGlacierTargets,
  computeAlpineGlacierTargets,
  emptyAlpineGlacierSample,
  mergeAlpineGlacierSample,
  sanitizeAlpineGlacierSample,
} from './types.ts';
import {
  ALPINE_GLACIER_WASM_MAX_FRAMES,
  type AlpineGlacierKernelViews,
  createAlpineGlacierWasmViews,
  F64_CALVE_CRACK_ENV,
  F64_CALVE_LP_ALPHA,
  F64_CALVE_LP1,
  F64_CALVE_LP2,
  F64_CALVE_PAN_L,
  F64_CALVE_PAN_R,
  F64_CALVE_RUMBLE_ENV,
  F64_CRACK_DECAY,
  F64_CREAK_ENV,
  F64_CREAK_PHASE_L,
  F64_CREAK_PHASE_R,
  F64_GAIN_ENV,
  F64_GROAN_LFO_PHASE,
  F64_GUST_PHASE_L,
  F64_GUST_PHASE_R,
  F64_INV_SR,
  F64_MELT_ENV,
  F64_PEAK_ABS,
  F64_PREV_NOISE_L,
  F64_PREV_NOISE_R,
  F64_RUMBLE_DECAY,
  F64_SAMPLE_RATE,
  F64_SMOOTH_ALPHA,
  F64_SPIN_BP_F,
  F64_SPIN_BP_L,
  F64_SPIN_BP_R,
  F64_SPIN_ENV,
  F64_SPIN_HP_ALPHA,
  F64_SPIN_LP_L,
  F64_SPIN_LP_R,
  F64_STRAIN_DECAY,
  F64_STRAIN_ENV,
  F64_STRAIN_FREQ,
  F64_STRAIN_PHASE,
  F64_TGT_CALVE,
  F64_TGT_CREAK,
  F64_TGT_GAIN,
  F64_TGT_MELT,
  F64_TGT_SPIN,
  I32_CALVE_COUNTDOWN,
  I32_CALVING_COUNT,
  I32_MONO,
  I32_REDUCED,
  I32_RIV_COUNTDOWN,
  I32_RNG,
  I32_STRAIN_COUNTDOWN,
  isAlpineGlacierTsFallbackForced,
} from './wasm/runtime.ts';

const TWO_PI = Math.PI * 2;
const DEZIPPER_TAU_S = 0.045;
const SILENCE_EPS = 1e-6;
const DENORMAL_EPS = 1e-24;
const SOFT_KNEE_START = 0.68;
const SOFT_KNEE_CEIL = 0.92;

function flushDenormal(v: number): number {
  return Math.abs(v) < DENORMAL_EPS ? 0 : v;
}

function xorshift32(state: number): number {
  let x = state >>> 0 || 0x5f37_59df;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  return x >>> 0 || 1;
}

function softLimit(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const ax = Math.abs(x);
  if (ax <= SOFT_KNEE_START) return x;
  const excess = ax - SOFT_KNEE_START;
  const span = SOFT_KNEE_CEIL - SOFT_KNEE_START;
  const shaped = SOFT_KNEE_START + (span * excess) / (span + excess);
  return x < 0 ? -shaped : shaped;
}

export class AlpineGlacierEngine {
  readonly #sampleRate: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #spinHpAlpha: number;
  readonly #spinBpF: number;
  readonly #calveLpAlpha: number;
  readonly #crackDecay: number;
  readonly #rumbleDecay: number;
  readonly #strainDecay: number;

  readonly #v: AlpineGlacierKernelViews;
  #sample: AlpineGlacierSample;
  #targets: AlpineGlacierTargets;
  #blocks = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<AlpineGlacierSampleInput> | null) {
    this.#sampleRate = Number.isFinite(sampleRate) && sampleRate > 1_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sampleRate;
    this.#smoothAlpha = 1 - Math.exp(-this.#invSr / DEZIPPER_TAU_S);
    this.#spinHpAlpha = Math.exp((-TWO_PI * 2_200) / this.#sampleRate);
    this.#spinBpF = Math.min(0.75, 2 * Math.sin((Math.PI * 3_400) / this.#sampleRate));
    this.#calveLpAlpha = 1 - Math.exp((-TWO_PI * 68) / this.#sampleRate);
    this.#crackDecay = Math.exp(-this.#invSr / 0.018);
    this.#rumbleDecay = Math.exp(-this.#invSr / 0.42);
    this.#strainDecay = Math.exp(-this.#invSr / 0.24);

    this.#v = createAlpineGlacierWasmViews();
    this.#sample = sanitizeAlpineGlacierSample(initialSample, emptyAlpineGlacierSample());
    this.#targets = computeAlpineGlacierTargets(this.#sample);

    const v = this.#v;
    v.scalF64[F64_SAMPLE_RATE] = this.#sampleRate;
    v.scalF64[F64_INV_SR] = this.#invSr;
    v.scalF64[F64_SMOOTH_ALPHA] = this.#smoothAlpha;
    v.scalF64[F64_SPIN_HP_ALPHA] = this.#spinHpAlpha;
    v.scalF64[F64_SPIN_BP_F] = this.#spinBpF;
    v.scalF64[F64_CALVE_LP_ALPHA] = this.#calveLpAlpha;
    v.scalF64[F64_CRACK_DECAY] = this.#crackDecay;
    v.scalF64[F64_RUMBLE_DECAY] = this.#rumbleDecay;
    v.scalF64[F64_STRAIN_DECAY] = this.#strainDecay;

    this.reset();
  }

  get sample(): Readonly<AlpineGlacierSample> {
    return this.#sample;
  }

  get targets(): Readonly<AlpineGlacierTargets> {
    return this.#targets;
  }

  get usesWasm(): boolean {
    return !isAlpineGlacierTsFallbackForced() && this.#v.renderBlock !== null;
  }

  setSample(patch: Readonly<AlpineGlacierSampleInput> | null | undefined): AlpineGlacierTargets {
    const prevSeed = this.#sample.seed;
    mergeAlpineGlacierSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#v.rngU32[I32_RNG] = this.#sample.seed >>> 0 || 0x5f37_59df;
    }
    this.#targets = computeAlpineGlacierTargets(this.#sample);
    return this.#targets;
  }

  /** Deterministically triggers a distant ice-shelf calving crack + muffled bass rumble tail. */
  triggerCalving(strength = 0.85, pan = 0): void {
    const s = Number.isFinite(strength) ? Math.max(0.05, Math.min(1, strength)) : 0.85;
    const p = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
    const angle = (p + 1) * (Math.PI * 0.25);
    const v = this.#v;
    v.scalF64[F64_CALVE_CRACK_ENV] = Math.min(
      1,
      Math.max(v.scalF64[F64_CALVE_CRACK_ENV] ?? 0, 0.55 * s),
    );
    v.scalF64[F64_CALVE_RUMBLE_ENV] = Math.min(
      1,
      Math.max(v.scalF64[F64_CALVE_RUMBLE_ENV] ?? 0, 0.72 * s),
    );
    v.scalF64[F64_CALVE_PAN_L] = Math.cos(angle);
    v.scalF64[F64_CALVE_PAN_R] = Math.sin(angle);
    v.scalI32[I32_CALVING_COUNT] = (v.scalI32[I32_CALVING_COUNT] ?? 0) + 1;
  }

  reset(): void {
    const v = this.#v;
    v.scalI32.fill(0);
    v.scalF64.fill(0, F64_TGT_CREAK);
    v.rngU32[I32_RNG] = this.#sample.seed >>> 0 || 0x5f37_59df;
    this.#blocks = 0;

    v.scalI32[I32_STRAIN_COUNTDOWN] = Math.round(this.#sampleRate * 0.12);
    v.scalI32[I32_CALVE_COUNTDOWN] = Math.round(this.#sampleRate * 0.16);
    v.scalI32[I32_RIV_COUNTDOWN] = Math.round(this.#sampleRate * 0.06);

    v.scalF64[F64_CREAK_PHASE_R] = 1.1;
    v.scalF64[F64_STRAIN_FREQ] = 112;
    v.scalF64[F64_CALVE_PAN_L] = Math.SQRT1_2;
    v.scalF64[F64_CALVE_PAN_R] = Math.SQRT1_2;
    v.scalF64[F64_GUST_PHASE_R] = 2.1;

    v.rivActive.fill(0);
    v.rivPhase.fill(0);
    v.rivFreq.fill(0);
    v.rivEnv.fill(0);
    v.rivDecay.fill(0);
    v.rivPanL.fill(0);
    v.rivPanR.fill(0);
  }

  stats(): AlpineGlacierStats {
    const v = this.#v;
    let activeRivulets = 0;
    for (let i = 0; i < ALPINE_GLACIER_MAX_RIVULETS; i++) {
      if (v.rivActive[i] === 1) activeRivulets++;
    }
    return {
      blocks: this.#blocks,
      calvingCount: v.scalI32[I32_CALVING_COUNT] ?? 0,
      activeRivulets,
      spindriftEnv: v.scalF64[F64_SPIN_ENV] ?? 0,
      creakEnv: v.scalF64[F64_CREAK_ENV] ?? 0,
      peakAbs: v.scalF64[F64_PEAK_ABS] ?? 0,
    };
  }

  #nextUniform(): number {
    const next = xorshift32(this.#v.rngU32[I32_RNG] ?? 0x5f37_59df);
    this.#v.rngU32[I32_RNG] = next;
    return (next >>> 0) * (1 / 4_294_967_296);
  }

  #spawnRivulet(): void {
    const v = this.#v;
    let slot = -1;
    let lowest = 2;
    for (let i = 0; i < ALPINE_GLACIER_MAX_RIVULETS; i++) {
      if (v.rivActive[i] === 0) {
        slot = i;
        break;
      }
      const env = v.rivEnv[i] ?? 0;
      if (env < lowest) {
        lowest = env;
        slot = i;
      }
    }
    if (slot < 0) return;

    const uF = this.#nextUniform();
    const uD = this.#nextUniform();
    const uP = this.#nextUniform();
    const uA = this.#nextUniform();
    const durS = 0.012 + uD * 0.024;
    const pan = (uP * 2 - 1) * 0.78;
    const angle = (pan + 1) * (Math.PI * 0.25);

    v.rivActive[slot] = 1;
    v.rivPhase[slot] = 0;
    v.rivFreq[slot] = 620 + uF * 860;
    v.rivEnv[slot] = 0.09 + uA * 0.12;
    v.rivDecay[slot] = Math.exp(-5.6 / (durS * this.#sampleRate));
    v.rivPanL[slot] = Math.cos(angle);
    v.rivPanR[slot] = Math.sin(angle);
  }

  renderBlock(outL: Float32Array, outR: Float32Array): void {
    const n = Math.min(outL.length, outR.length);
    this.#blocks++;
    if (n <= 0) return;

    const v = this.#v;
    const t = this.#targets;
    const tgtCreak = t.active ? t.subIceCreak : 0;
    const tgtCalve = t.active ? t.calvingRate : 0;
    const tgtSpin = t.active ? t.spindriftHiss : 0;
    const tgtMelt = t.active ? t.meltRivulet : 0;
    const tgtGain = t.active ? t.masterGain : 0;

    // Exact 0.0000 silent fast-path when targets and active tails are dormant.
    if (
      tgtCreak <= SILENCE_EPS &&
      tgtCalve <= SILENCE_EPS &&
      tgtSpin <= SILENCE_EPS &&
      tgtMelt <= SILENCE_EPS &&
      (v.scalF64[F64_CREAK_ENV] ?? 0) <= SILENCE_EPS &&
      (v.scalF64[F64_SPIN_ENV] ?? 0) <= SILENCE_EPS &&
      (v.scalF64[F64_MELT_ENV] ?? 0) <= SILENCE_EPS &&
      (v.scalF64[F64_CALVE_CRACK_ENV] ?? 0) <= SILENCE_EPS &&
      (v.scalF64[F64_CALVE_RUMBLE_ENV] ?? 0) <= SILENCE_EPS &&
      (v.scalF64[F64_STRAIN_ENV] ?? 0) <= SILENCE_EPS
    ) {
      let anyRiv = false;
      for (let i = 0; i < ALPINE_GLACIER_MAX_RIVULETS; i++) {
        if (v.rivActive[i] === 1) {
          anyRiv = true;
          break;
        }
      }
      if (!anyRiv) {
        outL.fill(0, 0, n);
        outR.fill(0, 0, n);
        return;
      }
    }

    const reduced = t.reducedMotion;
    const mono = t.monoAudio;

    v.scalI32[I32_REDUCED] = reduced ? 1 : 0;
    v.scalI32[I32_MONO] = mono ? 1 : 0;
    v.scalF64[F64_TGT_CREAK] = tgtCreak;
    v.scalF64[F64_TGT_CALVE] = tgtCalve;
    v.scalF64[F64_TGT_SPIN] = tgtSpin;
    v.scalF64[F64_TGT_MELT] = tgtMelt;
    v.scalF64[F64_TGT_GAIN] = tgtGain;

    if (!isAlpineGlacierTsFallbackForced() && v.renderBlock) {
      for (let offset = 0; offset < n; offset += ALPINE_GLACIER_WASM_MAX_FRAMES) {
        const chunk = Math.min(ALPINE_GLACIER_WASM_MAX_FRAMES, n - offset);
        v.renderBlock(chunk);
        v.copyOutputs(outL, outR, offset, chunk);
      }
      return;
    }

    this.#renderBlockTs(
      outL,
      outR,
      n,
      tgtCreak,
      tgtCalve,
      tgtSpin,
      tgtMelt,
      tgtGain,
      reduced,
      mono,
    );
  }

  /** Pure-TypeScript per-sample fallback used when `WebAssembly` is missing or disallowed. */
  #renderBlockTs(
    outL: Float32Array,
    outR: Float32Array,
    n: number,
    tgtCreak: number,
    tgtCalve: number,
    tgtSpin: number,
    tgtMelt: number,
    tgtGain: number,
    reduced: boolean,
    mono: boolean,
  ): void {
    const v = this.#v;
    const alpha = this.#smoothAlpha;
    const invSr = this.#invSr;
    const hpA = this.#spinHpAlpha;
    const spinF = this.#spinBpF;
    const spinQ = 0.58;
    const calveLpA = this.#calveLpAlpha;
    const crackDecay = this.#crackDecay;
    const rumbleDecay = this.#rumbleDecay;
    const strainDecay = this.#strainDecay;

    let creakEnv = v.scalF64[F64_CREAK_ENV] ?? 0;
    let spindriftEnv = v.scalF64[F64_SPIN_ENV] ?? 0;
    let meltEnv = v.scalF64[F64_MELT_ENV] ?? 0;
    let gainEnv = v.scalF64[F64_GAIN_ENV] ?? 0;

    let creakPhaseL = v.scalF64[F64_CREAK_PHASE_L] ?? 0;
    let creakPhaseR = v.scalF64[F64_CREAK_PHASE_R] ?? 1.1;
    let groanLfoPhase = v.scalF64[F64_GROAN_LFO_PHASE] ?? 0;
    let strainEnv = v.scalF64[F64_STRAIN_ENV] ?? 0;
    let strainFreq = v.scalF64[F64_STRAIN_FREQ] ?? 112;
    let strainPhase = v.scalF64[F64_STRAIN_PHASE] ?? 0;
    let strainCountdown = v.scalI32[I32_STRAIN_COUNTDOWN] ?? 0;

    let calveCrackEnv = v.scalF64[F64_CALVE_CRACK_ENV] ?? 0;
    let calveRumbleEnv = v.scalF64[F64_CALVE_RUMBLE_ENV] ?? 0;
    let calveLp1 = v.scalF64[F64_CALVE_LP1] ?? 0;
    let calveLp2 = v.scalF64[F64_CALVE_LP2] ?? 0;
    let calveCountdown = v.scalI32[I32_CALVE_COUNTDOWN] ?? 0;

    let prevNoiseL = v.scalF64[F64_PREV_NOISE_L] ?? 0;
    let prevNoiseR = v.scalF64[F64_PREV_NOISE_R] ?? 0;
    let spinLpL = v.scalF64[F64_SPIN_LP_L] ?? 0;
    let spinBpL = v.scalF64[F64_SPIN_BP_L] ?? 0;
    let spinLpR = v.scalF64[F64_SPIN_LP_R] ?? 0;
    let spinBpR = v.scalF64[F64_SPIN_BP_R] ?? 0;
    let gustPhaseL = v.scalF64[F64_GUST_PHASE_L] ?? 0;
    let gustPhaseR = v.scalF64[F64_GUST_PHASE_R] ?? 2.1;
    let rivCountdown = v.scalI32[I32_RIV_COUNTDOWN] ?? 0;
    let peak = v.scalF64[F64_PEAK_ABS] ?? 0;

    const creakStepL = TWO_PI * 52 * invSr;
    const creakStepR = TWO_PI * 52.8 * invSr;
    const groanStep = reduced ? 0 : TWO_PI * 0.11 * invSr;
    const gustStepL = reduced ? 0 : TWO_PI * 0.17 * invSr;
    const gustStepR = reduced ? 0 : TWO_PI * 0.23 * invSr;

    for (let i = 0; i < n; i++) {
      creakEnv += (tgtCreak - creakEnv) * alpha;
      spindriftEnv += (tgtSpin - spindriftEnv) * alpha;
      meltEnv += (tgtMelt - meltEnv) * alpha;
      gainEnv += (tgtGain - gainEnv) * alpha;

      const wL = this.#nextUniform() * 2 - 1;
      const wR = this.#nextUniform() * 2 - 1;

      // 1) Deep sub-ice resonant creaks & groans.
      let iceL = 0;
      let iceR = 0;
      if (creakEnv > SILENCE_EPS || strainEnv > SILENCE_EPS) {
        if (tgtCreak > 0.02) {
          strainCountdown--;
          if (strainCountdown <= 0) {
            strainEnv = 0.28 + 0.24 * this.#nextUniform();
            strainFreq = 84 + 62 * this.#nextUniform();
            strainPhase = 0;
            const rateHz = (0.4 + 1.2 * tgtCreak) * (reduced ? 0.5 : 1);
            strainCountdown = Math.max(
              240,
              Math.round((this.#sampleRate / rateHz) * (0.5 + this.#nextUniform())),
            );
          }
        }
        const swell = reduced ? 0.8 : 0.72 + 0.28 * Math.sin(groanLfoPhase);
        groanLfoPhase += groanStep;
        if (groanLfoPhase >= TWO_PI) groanLfoPhase -= TWO_PI;

        const baseL = Math.sin(creakPhaseL) * 0.14 + Math.sin(creakPhaseL * 1.65) * 0.06;
        const baseR = Math.sin(creakPhaseR) * 0.14 + Math.sin(creakPhaseR * 1.65) * 0.06;
        creakPhaseL += creakStepL;
        if (creakPhaseL >= TWO_PI) creakPhaseL -= TWO_PI;
        creakPhaseR += creakStepR;
        if (creakPhaseR >= TWO_PI) creakPhaseR -= TWO_PI;

        let strainSig = 0;
        if (strainEnv > SILENCE_EPS) {
          strainPhase += TWO_PI * strainFreq * invSr;
          if (strainPhase >= TWO_PI) strainPhase -= TWO_PI;
          strainSig = Math.sin(strainPhase) * strainEnv * 0.22;
          strainEnv *= strainDecay;
        }
        iceL = (baseL * swell + strainSig) * creakEnv;
        iceR = (baseR * swell + strainSig * 0.88) * creakEnv;
      }

      // 2) Stochastic distant ice-shelf calving cracks & muffled bass rumbles.
      if (tgtCalve > 0.02) {
        calveCountdown--;
        if (calveCountdown <= 0) {
          const str = 0.45 + 0.5 * this.#nextUniform();
          const pan = (this.#nextUniform() * 2 - 1) * 0.85;
          v.scalF64[F64_CALVE_CRACK_ENV] = calveCrackEnv;
          v.scalF64[F64_CALVE_RUMBLE_ENV] = calveRumbleEnv;
          this.triggerCalving(str, pan);
          calveCrackEnv = v.scalF64[F64_CALVE_CRACK_ENV] ?? 0;
          calveRumbleEnv = v.scalF64[F64_CALVE_RUMBLE_ENV] ?? 0;
          const rateHz = (0.35 + 1.15 * tgtCalve) * (reduced ? 0.45 : 1);
          calveCountdown = Math.max(
            384,
            Math.round((this.#sampleRate / rateHz) * (0.55 + this.#nextUniform())),
          );
        }
      }

      let calveL = 0;
      let calveR = 0;
      if (calveCrackEnv > SILENCE_EPS || calveRumbleEnv > SILENCE_EPS) {
        const crackNoise = (wL - prevNoiseL) * 0.5;
        const crackSig = crackNoise * calveCrackEnv * 0.48;
        calveLp1 += (wL - calveLp1) * calveLpA;
        calveLp2 += (calveLp1 - calveLp2) * calveLpA;
        const rumbleSig = calveLp2 * calveRumbleEnv * 2.1;
        const combined = crackSig + rumbleSig;
        calveL = combined * (v.scalF64[F64_CALVE_PAN_L] ?? Math.SQRT1_2);
        calveR = combined * (v.scalF64[F64_CALVE_PAN_R] ?? Math.SQRT1_2);
        calveCrackEnv *= crackDecay;
        calveRumbleEnv *= rumbleDecay;
      }

      // 3) Crystalline high-pass spindrift hiss (wind + altitude modulated).
      let spinL = 0;
      let spinR = 0;
      if (spindriftEnv > SILENCE_EPS) {
        const hpL = wL - hpA * prevNoiseL;
        const hpR = wR - hpA * prevNoiseR;

        const svHpL = hpL - spinLpL - spinQ * spinBpL;
        spinBpL += spinF * svHpL;
        spinLpL += spinF * spinBpL;

        const svHpR = hpR - spinLpR - spinQ * spinBpR;
        spinBpR += spinF * svHpR;
        spinLpR += spinF * spinBpR;

        const gustL = reduced ? 0.82 : 0.76 + 0.24 * Math.sin(gustPhaseL);
        const gustR = reduced ? 0.82 : 0.76 + 0.24 * Math.sin(gustPhaseR);
        gustPhaseL += gustStepL;
        if (gustPhaseL >= TWO_PI) gustPhaseL -= TWO_PI;
        gustPhaseR += gustStepR;
        if (gustPhaseR >= TWO_PI) gustPhaseR -= TWO_PI;

        spinL = spinBpL * 0.22 * spindriftEnv * gustL;
        spinR = spinBpR * 0.22 * spindriftEnv * gustR;
      }
      prevNoiseL = wL;
      prevNoiseR = wR;

      // 4) Subtle glacial meltwater rivulet trickle (4-voice damped droplet pings).
      if (tgtMelt > 0.02 && meltEnv > SILENCE_EPS) {
        rivCountdown--;
        if (rivCountdown <= 0) {
          this.#spawnRivulet();
          const rateHz = (2.2 + 7.5 * tgtMelt) * (reduced ? 0.55 : 1);
          rivCountdown = Math.max(
            96,
            Math.round((this.#sampleRate / rateHz) * (0.4 + 1.1 * this.#nextUniform())),
          );
        }
      }

      let rivL = 0;
      let rivR = 0;
      for (let slot = 0; slot < ALPINE_GLACIER_MAX_RIVULETS; slot++) {
        if (v.rivActive[slot] === 0) continue;
        const env = (v.rivEnv[slot] ?? 0) * (v.rivDecay[slot] ?? 0.99);
        if (env < 5e-4) {
          v.rivActive[slot] = 0;
          v.rivEnv[slot] = 0;
          continue;
        }
        let ph = (v.rivPhase[slot] ?? 0) + TWO_PI * (v.rivFreq[slot] ?? 880) * invSr;
        if (ph >= TWO_PI) ph -= TWO_PI;
        v.rivPhase[slot] = ph;
        v.rivEnv[slot] = env;

        const sig = Math.sin(ph) * env * meltEnv * 0.55;
        rivL += sig * (v.rivPanL[slot] ?? Math.SQRT1_2);
        rivR += sig * (v.rivPanR[slot] ?? Math.SQRT1_2);
      }

      let l = softLimit((iceL + calveL + spinL + rivL) * gainEnv);
      let r = softLimit((iceR + calveR + spinR + rivR) * gainEnv);
      if (mono) {
        const m = 0.5 * (l + r);
        l = m;
        r = m;
      }
      outL[i] = l;
      outR[i] = r;

      const absL = Math.abs(l);
      const absR = Math.abs(r);
      if (absL > peak) peak = absL;
      if (absR > peak) peak = absR;
    }

    v.scalI32[I32_STRAIN_COUNTDOWN] = strainCountdown;
    v.scalI32[I32_CALVE_COUNTDOWN] = calveCountdown;
    v.scalI32[I32_RIV_COUNTDOWN] = rivCountdown;

    v.scalF64[F64_CREAK_ENV] = flushDenormal(creakEnv);
    v.scalF64[F64_SPIN_ENV] = flushDenormal(spindriftEnv);
    v.scalF64[F64_MELT_ENV] = flushDenormal(meltEnv);
    v.scalF64[F64_GAIN_ENV] = flushDenormal(gainEnv);
    v.scalF64[F64_CREAK_PHASE_L] = creakPhaseL;
    v.scalF64[F64_CREAK_PHASE_R] = creakPhaseR;
    v.scalF64[F64_GROAN_LFO_PHASE] = groanLfoPhase;
    v.scalF64[F64_STRAIN_ENV] = flushDenormal(strainEnv);
    v.scalF64[F64_STRAIN_FREQ] = strainFreq;
    v.scalF64[F64_STRAIN_PHASE] = strainPhase;
    v.scalF64[F64_CALVE_CRACK_ENV] = flushDenormal(calveCrackEnv);
    v.scalF64[F64_CALVE_RUMBLE_ENV] = flushDenormal(calveRumbleEnv);
    v.scalF64[F64_CALVE_LP1] = flushDenormal(calveLp1);
    v.scalF64[F64_CALVE_LP2] = flushDenormal(calveLp2);
    v.scalF64[F64_PREV_NOISE_L] = prevNoiseL;
    v.scalF64[F64_PREV_NOISE_R] = prevNoiseR;
    v.scalF64[F64_SPIN_LP_L] = flushDenormal(spinLpL);
    v.scalF64[F64_SPIN_BP_L] = flushDenormal(spinBpL);
    v.scalF64[F64_SPIN_LP_R] = flushDenormal(spinLpR);
    v.scalF64[F64_SPIN_BP_R] = flushDenormal(spinBpR);
    v.scalF64[F64_GUST_PHASE_L] = gustPhaseL;
    v.scalF64[F64_GUST_PHASE_R] = gustPhaseR;
    v.scalF64[F64_PEAK_ABS] = peak;
  }
}
