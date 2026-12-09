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

  #sample: AlpineGlacierSample;
  #targets: AlpineGlacierTargets;
  #rng: number;
  #blocks = 0;
  #calvingCount = 0;
  #peakAbs = 0;

  // 45 ms de-zippered envelopes.
  #creakEnv = 0;
  #spindriftEnv = 0;
  #meltEnv = 0;
  #gainEnv = 0;

  // Layer 1: deep sub-ice resonant creak/groan oscillators & strain phase.
  #creakPhaseL = 0;
  #creakPhaseR = 1.1;
  #groanLfoPhase = 0;
  #strainEnv = 0;
  #strainFreq = 112;
  #strainPhase = 0;
  #strainCountdown = 0;

  // Layer 2: stochastic calving crack + muffled bass rumble tail.
  #calveCrackEnv = 0;
  #calveRumbleEnv = 0;
  #calvePanL = Math.SQRT1_2;
  #calvePanR = Math.SQRT1_2;
  #calveLp1 = 0;
  #calveLp2 = 0;
  #calveCountdown = 0;

  // Layer 3: crystalline high-pass spindrift hiss (1-pole HP + SVF shimmer).
  #prevNoiseL = 0;
  #prevNoiseR = 0;
  #spinLpL = 0;
  #spinBpL = 0;
  #spinLpR = 0;
  #spinBpR = 0;
  #gustPhaseL = 0;
  #gustPhaseR = 2.1;

  // Layer 4: preallocated 4-voice glacial meltwater rivulet droplet pool.
  readonly #rivActive = new Uint8Array(ALPINE_GLACIER_MAX_RIVULETS);
  readonly #rivPhase = new Float32Array(ALPINE_GLACIER_MAX_RIVULETS);
  readonly #rivFreq = new Float32Array(ALPINE_GLACIER_MAX_RIVULETS);
  readonly #rivEnv = new Float32Array(ALPINE_GLACIER_MAX_RIVULETS);
  readonly #rivDecay = new Float32Array(ALPINE_GLACIER_MAX_RIVULETS);
  readonly #rivPanL = new Float32Array(ALPINE_GLACIER_MAX_RIVULETS);
  readonly #rivPanR = new Float32Array(ALPINE_GLACIER_MAX_RIVULETS);
  #rivCountdown = 0;

  constructor(sampleRate = 48_000, initialSample?: Readonly<AlpineGlacierSampleInput> | null) {
    this.#sampleRate = Number.isFinite(sampleRate) && sampleRate > 1_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sampleRate;
    this.#smoothAlpha = 1 - Math.exp(-this.#invSr / DEZIPPER_TAU_S);
    this.#spinHpAlpha = Math.exp((-TWO_PI * 2_200) / this.#sampleRate);
    this.#spinBpF = Math.min(0.75, 2 * Math.sin((Math.PI * 3_400) / this.#sampleRate));
    this.#calveLpAlpha = 1 - Math.exp((-TWO_PI * 68) / this.#sampleRate);

    this.#sample = sanitizeAlpineGlacierSample(initialSample, emptyAlpineGlacierSample());
    this.#targets = computeAlpineGlacierTargets(this.#sample);
    this.#rng = this.#sample.seed >>> 0 || 0x5f37_59df;
    this.#strainCountdown = Math.round(this.#sampleRate * 0.12);
    this.#calveCountdown = Math.round(this.#sampleRate * 0.16);
    this.#rivCountdown = Math.round(this.#sampleRate * 0.06);
  }

  get sample(): Readonly<AlpineGlacierSample> {
    return this.#sample;
  }

  get targets(): Readonly<AlpineGlacierTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<AlpineGlacierSampleInput> | null | undefined): AlpineGlacierTargets {
    const prevSeed = this.#sample.seed;
    mergeAlpineGlacierSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = this.#sample.seed >>> 0 || 0x5f37_59df;
    }
    this.#targets = computeAlpineGlacierTargets(this.#sample);
    return this.#targets;
  }

  /** Deterministically triggers a distant ice-shelf calving crack + muffled bass rumble tail. */
  triggerCalving(strength = 0.85, pan = 0): void {
    const s = Number.isFinite(strength) ? Math.max(0.05, Math.min(1, strength)) : 0.85;
    const p = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
    const angle = (p + 1) * (Math.PI * 0.25);
    this.#calveCrackEnv = Math.min(1, Math.max(this.#calveCrackEnv, 0.55 * s));
    this.#calveRumbleEnv = Math.min(1, Math.max(this.#calveRumbleEnv, 0.72 * s));
    this.#calvePanL = Math.cos(angle);
    this.#calvePanR = Math.sin(angle);
    this.#calvingCount++;
  }

  reset(): void {
    this.#rng = this.#sample.seed >>> 0 || 0x5f37_59df;
    this.#blocks = 0;
    this.#calvingCount = 0;
    this.#peakAbs = 0;
    this.#creakEnv = 0;
    this.#spindriftEnv = 0;
    this.#meltEnv = 0;
    this.#gainEnv = 0;
    this.#creakPhaseL = 0;
    this.#creakPhaseR = 1.1;
    this.#groanLfoPhase = 0;
    this.#strainEnv = 0;
    this.#strainFreq = 112;
    this.#strainPhase = 0;
    this.#strainCountdown = Math.round(this.#sampleRate * 0.12);
    this.#calveCrackEnv = 0;
    this.#calveRumbleEnv = 0;
    this.#calvePanL = Math.SQRT1_2;
    this.#calvePanR = Math.SQRT1_2;
    this.#calveLp1 = 0;
    this.#calveLp2 = 0;
    this.#calveCountdown = Math.round(this.#sampleRate * 0.16);
    this.#prevNoiseL = 0;
    this.#prevNoiseR = 0;
    this.#spinLpL = 0;
    this.#spinBpL = 0;
    this.#spinLpR = 0;
    this.#spinBpR = 0;
    this.#gustPhaseL = 0;
    this.#gustPhaseR = 2.1;
    this.#rivActive.fill(0);
    this.#rivPhase.fill(0);
    this.#rivFreq.fill(0);
    this.#rivEnv.fill(0);
    this.#rivDecay.fill(0);
    this.#rivPanL.fill(0);
    this.#rivPanR.fill(0);
    this.#rivCountdown = Math.round(this.#sampleRate * 0.06);
  }

  stats(): AlpineGlacierStats {
    let activeRivulets = 0;
    for (let i = 0; i < ALPINE_GLACIER_MAX_RIVULETS; i++) {
      if (this.#rivActive[i] === 1) activeRivulets++;
    }
    return {
      blocks: this.#blocks,
      calvingCount: this.#calvingCount,
      activeRivulets,
      spindriftEnv: this.#spindriftEnv,
      creakEnv: this.#creakEnv,
      peakAbs: this.#peakAbs,
    };
  }

  #nextUniform(): number {
    this.#rng = xorshift32(this.#rng);
    return (this.#rng >>> 0) * (1 / 4_294_967_296);
  }

  #spawnRivulet(): void {
    let slot = -1;
    let lowest = 2;
    for (let i = 0; i < ALPINE_GLACIER_MAX_RIVULETS; i++) {
      if (this.#rivActive[i] === 0) {
        slot = i;
        break;
      }
      const env = this.#rivEnv[i] ?? 0;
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

    this.#rivActive[slot] = 1;
    this.#rivPhase[slot] = 0;
    this.#rivFreq[slot] = 620 + uF * 860;
    this.#rivEnv[slot] = 0.09 + uA * 0.12;
    this.#rivDecay[slot] = Math.exp(-5.6 / (durS * this.#sampleRate));
    this.#rivPanL[slot] = Math.cos(angle);
    this.#rivPanR[slot] = Math.sin(angle);
  }

  renderBlock(outL: Float32Array, outR: Float32Array): void {
    const n = Math.min(outL.length, outR.length);
    this.#blocks++;
    if (n <= 0) return;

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
      this.#creakEnv <= SILENCE_EPS &&
      this.#spindriftEnv <= SILENCE_EPS &&
      this.#meltEnv <= SILENCE_EPS &&
      this.#calveCrackEnv <= SILENCE_EPS &&
      this.#calveRumbleEnv <= SILENCE_EPS &&
      this.#strainEnv <= SILENCE_EPS
    ) {
      let anyRiv = false;
      for (let i = 0; i < ALPINE_GLACIER_MAX_RIVULETS; i++) {
        if (this.#rivActive[i] === 1) {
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

    const alpha = this.#smoothAlpha;
    const invSr = this.#invSr;
    const hpA = this.#spinHpAlpha;
    const spinF = this.#spinBpF;
    const spinQ = 0.58;
    const calveLpA = this.#calveLpAlpha;
    const reduced = t.reducedMotion;
    const mono = t.monoAudio;

    const crackDecay = Math.exp(-invSr / 0.018);
    const rumbleDecay = Math.exp(-invSr / 0.42);
    const strainDecay = Math.exp(-invSr / 0.24);

    let creakEnv = this.#creakEnv;
    let spindriftEnv = this.#spindriftEnv;
    let meltEnv = this.#meltEnv;
    let gainEnv = this.#gainEnv;

    let creakPhaseL = this.#creakPhaseL;
    let creakPhaseR = this.#creakPhaseR;
    let groanLfoPhase = this.#groanLfoPhase;
    let strainEnv = this.#strainEnv;
    let strainFreq = this.#strainFreq;
    let strainPhase = this.#strainPhase;
    let strainCountdown = this.#strainCountdown;

    let calveCrackEnv = this.#calveCrackEnv;
    let calveRumbleEnv = this.#calveRumbleEnv;
    let calveLp1 = this.#calveLp1;
    let calveLp2 = this.#calveLp2;
    let calveCountdown = this.#calveCountdown;

    let prevNoiseL = this.#prevNoiseL;
    let prevNoiseR = this.#prevNoiseR;
    let spinLpL = this.#spinLpL;
    let spinBpL = this.#spinBpL;
    let spinLpR = this.#spinLpR;
    let spinBpR = this.#spinBpR;
    let gustPhaseL = this.#gustPhaseL;
    let gustPhaseR = this.#gustPhaseR;
    let rivCountdown = this.#rivCountdown;
    let peak = this.#peakAbs;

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
          this.triggerCalving(str, pan);
          calveCrackEnv = this.#calveCrackEnv;
          calveRumbleEnv = this.#calveRumbleEnv;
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
        calveL = combined * this.#calvePanL;
        calveR = combined * this.#calvePanR;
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
      for (let v = 0; v < ALPINE_GLACIER_MAX_RIVULETS; v++) {
        if (this.#rivActive[v] === 0) continue;
        const env = (this.#rivEnv[v] ?? 0) * (this.#rivDecay[v] ?? 0.99);
        if (env < 5e-4) {
          this.#rivActive[v] = 0;
          this.#rivEnv[v] = 0;
          continue;
        }
        let ph = (this.#rivPhase[v] ?? 0) + TWO_PI * (this.#rivFreq[v] ?? 880) * invSr;
        if (ph >= TWO_PI) ph -= TWO_PI;
        this.#rivPhase[v] = ph;
        this.#rivEnv[v] = env;

        const sig = Math.sin(ph) * env * meltEnv * 0.55;
        rivL += sig * (this.#rivPanL[v] ?? Math.SQRT1_2);
        rivR += sig * (this.#rivPanR[v] ?? Math.SQRT1_2);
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

    this.#creakEnv = flushDenormal(creakEnv);
    this.#spindriftEnv = flushDenormal(spindriftEnv);
    this.#meltEnv = flushDenormal(meltEnv);
    this.#gainEnv = flushDenormal(gainEnv);
    this.#creakPhaseL = creakPhaseL;
    this.#creakPhaseR = creakPhaseR;
    this.#groanLfoPhase = groanLfoPhase;
    this.#strainEnv = flushDenormal(strainEnv);
    this.#strainFreq = strainFreq;
    this.#strainPhase = strainPhase;
    this.#strainCountdown = strainCountdown;
    this.#calveCrackEnv = flushDenormal(calveCrackEnv);
    this.#calveRumbleEnv = flushDenormal(calveRumbleEnv);
    this.#calveLp1 = flushDenormal(calveLp1);
    this.#calveLp2 = flushDenormal(calveLp2);
    this.#calveCountdown = calveCountdown;
    this.#prevNoiseL = prevNoiseL;
    this.#prevNoiseR = prevNoiseR;
    this.#spinLpL = flushDenormal(spinLpL);
    this.#spinBpL = flushDenormal(spinBpL);
    this.#spinLpR = flushDenormal(spinLpR);
    this.#spinBpR = flushDenormal(spinBpR);
    this.#gustPhaseL = gustPhaseL;
    this.#gustPhaseR = gustPhaseR;
    this.#rivCountdown = rivCountdown;
    this.#peakAbs = peak;
  }
}
