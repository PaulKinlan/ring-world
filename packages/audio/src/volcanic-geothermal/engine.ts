// Pure zero-allocation deterministic stereo DSP for `VolcanicGeothermalProcessor`:
// 1) Pressurized fumarole steam jet (dual stereo SVF bandpass + slow surge LFO)
// 2) Hydrothermal spring bubble pops (6-voice damped rising-pitch resonant plops)
// 3) Deep caldera sub-tremor bed (warm 2nd-order LP geological rumble + harmonic drone)
import {
  computeVolcanicGeothermalTargets,
  emptyVolcanicGeothermalSample,
  mergeVolcanicGeothermalSample,
  sanitizeVolcanicGeothermalSample,
  VOLCANIC_GEOTHERMAL_MAX_BUBBLES,
  type VolcanicGeothermalSample,
  type VolcanicGeothermalStats,
  type VolcanicGeothermalTargets,
} from './types.ts';
import {
  getVolcanicGeothermalWasmKernel,
  VOLCANIC_GEOTHERMAL_WASM_MAX_FRAMES,
} from './wasm/index.ts';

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
  let x = state >>> 0 || 0x7a1c_e04d;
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

export class VolcanicGeothermalEngine {
  readonly #sampleRate: number;
  readonly #invSr: number;
  readonly #smoothAlpha: number;
  readonly #steamMidF: number;
  readonly #steamHighF: number;
  readonly #tremorLpAlpha: number;

  #sample: VolcanicGeothermalSample;
  #targets: VolcanicGeothermalTargets;
  #rng: number;
  #blocks = 0;
  #peakAbs = 0;

  // Smoothed 45 ms envelopes.
  #steamEnv = 0;
  #bubbleEnv = 0;
  #tremorEnv = 0;
  #gainEnv = 0;

  // Dual stereo SVF bandpass states for fumarole steam (body + nozzle hiss).
  #midLpL = 0;
  #midBpL = 0;
  #midLpR = 0;
  #midBpR = 0;
  #hiLpL = 0;
  #hiBpL = 0;
  #hiLpR = 0;
  #hiBpR = 0;

  // Slow organic steam-surge & tectonic tremor phases (frozen under reducedMotion).
  #surgePhaseL = 0;
  #surgePhaseR = 1.7;
  #tremorPhaseL = 0;
  #tremorPhaseR = 0.9;
  #tremorSwellPhase = 0;

  // 2-pole low-pass rumble filter states for caldera sub-tremor.
  #rumbleLp1L = 0;
  #rumbleLp2L = 0;
  #rumbleLp1R = 0;
  #rumbleLp2R = 0;

  // Preallocated hydrothermal bubble voice pool (zero per-frame allocs).
  readonly #bubActive = new Uint8Array(VOLCANIC_GEOTHERMAL_MAX_BUBBLES);
  readonly #bubPhase = new Float32Array(VOLCANIC_GEOTHERMAL_MAX_BUBBLES);
  readonly #bubFreq = new Float32Array(VOLCANIC_GEOTHERMAL_MAX_BUBBLES);
  readonly #bubRise = new Float32Array(VOLCANIC_GEOTHERMAL_MAX_BUBBLES);
  readonly #bubEnv = new Float32Array(VOLCANIC_GEOTHERMAL_MAX_BUBBLES);
  readonly #bubDecay = new Float32Array(VOLCANIC_GEOTHERMAL_MAX_BUBBLES);
  readonly #bubPanL = new Float32Array(VOLCANIC_GEOTHERMAL_MAX_BUBBLES);
  readonly #bubPanR = new Float32Array(VOLCANIC_GEOTHERMAL_MAX_BUBBLES);
  #bubbleCountdown = 0;

  constructor(
    sampleRate = 48_000,
    initialSample?: Readonly<Partial<VolcanicGeothermalSample>> | null,
  ) {
    this.#sampleRate = Number.isFinite(sampleRate) && sampleRate > 1_000 ? sampleRate : 48_000;
    this.#invSr = 1 / this.#sampleRate;
    this.#smoothAlpha = 1 - Math.exp(-this.#invSr / DEZIPPER_TAU_S);
    // Chamberlin SVF stability bound: f < 1.0 (use <= 0.7 for clean Q).
    this.#steamMidF = Math.min(0.65, 2 * Math.sin((Math.PI * 1_120) / this.#sampleRate));
    this.#steamHighF = Math.min(0.75, 2 * Math.sin((Math.PI * 2_950) / this.#sampleRate));
    this.#tremorLpAlpha = 1 - Math.exp((-TWO_PI * 58) / this.#sampleRate);

    this.#sample = sanitizeVolcanicGeothermalSample(initialSample, emptyVolcanicGeothermalSample());
    this.#targets = computeVolcanicGeothermalTargets(this.#sample);
    this.#rng = this.#sample.seed >>> 0 || 0x7a1c_e04d;
    this.#bubbleCountdown = Math.round(this.#sampleRate * 0.08);
  }

  get sample(): Readonly<VolcanicGeothermalSample> {
    return this.#sample;
  }

  get targets(): Readonly<VolcanicGeothermalTargets> {
    return this.#targets;
  }

  setSample(
    patch: Readonly<Partial<VolcanicGeothermalSample>> | null | undefined,
  ): VolcanicGeothermalTargets {
    const prevSeed = this.#sample.seed;
    mergeVolcanicGeothermalSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#rng = this.#sample.seed >>> 0 || 0x7a1c_e04d;
    }
    this.#targets = computeVolcanicGeothermalTargets(this.#sample);
    return this.#targets;
  }

  reset(): void {
    this.#rng = this.#sample.seed >>> 0 || 0x7a1c_e04d;
    this.#blocks = 0;
    this.#peakAbs = 0;
    this.#steamEnv = 0;
    this.#bubbleEnv = 0;
    this.#tremorEnv = 0;
    this.#gainEnv = 0;
    this.#midLpL = 0;
    this.#midBpL = 0;
    this.#midLpR = 0;
    this.#midBpR = 0;
    this.#hiLpL = 0;
    this.#hiBpL = 0;
    this.#hiLpR = 0;
    this.#hiBpR = 0;
    this.#surgePhaseL = 0;
    this.#surgePhaseR = 1.7;
    this.#tremorPhaseL = 0;
    this.#tremorPhaseR = 0.9;
    this.#tremorSwellPhase = 0;
    this.#rumbleLp1L = 0;
    this.#rumbleLp2L = 0;
    this.#rumbleLp1R = 0;
    this.#rumbleLp2R = 0;
    this.#bubActive.fill(0);
    this.#bubPhase.fill(0);
    this.#bubFreq.fill(0);
    this.#bubRise.fill(0);
    this.#bubEnv.fill(0);
    this.#bubDecay.fill(0);
    this.#bubPanL.fill(0);
    this.#bubPanR.fill(0);
    this.#bubbleCountdown = Math.round(this.#sampleRate * 0.08);
  }

  stats(): VolcanicGeothermalStats {
    let activeBubbles = 0;
    for (let i = 0; i < VOLCANIC_GEOTHERMAL_MAX_BUBBLES; i++) {
      if (this.#bubActive[i] === 1) activeBubbles++;
    }
    return {
      blocks: this.#blocks,
      activeBubbles,
      steamEnv: this.#steamEnv,
      tremorEnv: this.#tremorEnv,
      peakAbs: this.#peakAbs,
    };
  }

  #nextUniform(): number {
    this.#rng = xorshift32(this.#rng);
    return (this.#rng >>> 0) * (1 / 4_294_967_296);
  }

  #spawnBubble(reducedMotion: boolean): void {
    let slot = -1;
    let lowestEnv = 2;
    for (let i = 0; i < VOLCANIC_GEOTHERMAL_MAX_BUBBLES; i++) {
      if (this.#bubActive[i] === 0) {
        slot = i;
        break;
      }
      const env = this.#bubEnv[i] ?? 0;
      if (env < lowestEnv) {
        lowestEnv = env;
        slot = i;
      }
    }
    if (slot < 0) return;

    const uFreq = this.#nextUniform();
    const uDur = this.#nextUniform();
    const uPan = this.#nextUniform();
    const uAmp = this.#nextUniform();

    // Warm geothermal pool plops: 195..590 Hz with rising surface chirp.
    const baseHz = 195 + uFreq * 395;
    const durS = 0.024 + uDur * 0.048;
    const pan = (uPan * 2 - 1) * 0.72;
    const angle = (pan + 1) * (Math.PI * 0.25);

    this.#bubActive[slot] = 1;
    this.#bubPhase[slot] = 0;
    this.#bubFreq[slot] = baseHz;
    this.#bubRise[slot] = reducedMotion ? 1.0 : 1 + (0.35 * this.#invSr) / durS;
    this.#bubEnv[slot] = 0.16 + uAmp * 0.2;
    this.#bubDecay[slot] = Math.exp(-5.2 / (durS * this.#sampleRate));
    this.#bubPanL[slot] = Math.cos(angle);
    this.#bubPanR[slot] = Math.sin(angle);
  }

  renderBlock(outL: Float32Array, outR: Float32Array): void {
    const n = Math.min(outL.length, outR.length);
    this.#blocks++;
    if (n <= 0) return;

    const t = this.#targets;
    const tgtSteam = t.active ? t.fumaroleSteam : 0;
    const tgtBub = t.active ? t.springBubbles : 0;
    const tgtTrem = t.active ? t.calderaTremor : 0;
    const tgtGain = t.active ? t.masterGain : 0;

    // Exact 0.0000 silent fast-path when targets and smoothed envelopes are dormant.
    if (
      tgtSteam <= SILENCE_EPS &&
      tgtBub <= SILENCE_EPS &&
      tgtTrem <= SILENCE_EPS &&
      this.#steamEnv <= SILENCE_EPS &&
      this.#bubbleEnv <= SILENCE_EPS &&
      this.#tremorEnv <= SILENCE_EPS
    ) {
      let anyBubble = false;
      for (let i = 0; i < VOLCANIC_GEOTHERMAL_MAX_BUBBLES; i++) {
        if (this.#bubActive[i] === 1) {
          anyBubble = true;
          break;
        }
      }
      if (!anyBubble) {
        outL.fill(0, 0, n);
        outR.fill(0, 0, n);
        return;
      }
    }

    const kernel = getVolcanicGeothermalWasmKernel();
    if (kernel !== null) {
      const f = kernel.stateF64;
      const iv = kernel.stateI32;
      const bf = kernel.bubF32;
      f[0] = this.#sampleRate;
      f[1] = this.#invSr;
      f[2] = this.#smoothAlpha;
      f[3] = this.#steamMidF;
      f[4] = this.#steamHighF;
      f[5] = this.#tremorLpAlpha;
      f[6] = tgtSteam;
      f[7] = tgtBub;
      f[8] = tgtTrem;
      f[9] = tgtGain;
      f[10] = this.#steamEnv;
      f[11] = this.#bubbleEnv;
      f[12] = this.#tremorEnv;
      f[13] = this.#gainEnv;
      f[14] = this.#midLpL;
      f[15] = this.#midBpL;
      f[16] = this.#midLpR;
      f[17] = this.#midBpR;
      f[18] = this.#hiLpL;
      f[19] = this.#hiBpL;
      f[20] = this.#hiLpR;
      f[21] = this.#hiBpR;
      f[22] = this.#surgePhaseL;
      f[23] = this.#surgePhaseR;
      f[24] = this.#tremorPhaseL;
      f[25] = this.#tremorPhaseR;
      f[26] = this.#tremorSwellPhase;
      f[27] = this.#rumbleLp1L;
      f[28] = this.#rumbleLp2L;
      f[29] = this.#rumbleLp1R;
      f[30] = this.#rumbleLp2R;
      f[31] = this.#peakAbs;

      iv[0] = this.#rng | 0;
      iv[1] = this.#bubbleCountdown | 0;
      for (let v = 0; v < VOLCANIC_GEOTHERMAL_MAX_BUBBLES; v++) {
        iv[2 + v] = this.#bubActive[v] ?? 0;
        bf[v] = this.#bubPhase[v] ?? 0;
        bf[6 + v] = this.#bubFreq[v] ?? 0;
        bf[12 + v] = this.#bubRise[v] ?? 0;
        bf[18 + v] = this.#bubEnv[v] ?? 0;
        bf[24 + v] = this.#bubDecay[v] ?? 0;
        bf[30 + v] = this.#bubPanL[v] ?? 0;
        bf[36 + v] = this.#bubPanR[v] ?? 0;
      }

      const flags = (t.reducedMotion ? 1 : 0) | (t.monoAudio ? 2 : 0);
      let offset = 0;
      while (offset < n) {
        const chunk = Math.min(VOLCANIC_GEOTHERMAL_WASM_MAX_FRAMES, n - offset);
        kernel.renderBlock(chunk, flags);
        kernel.copyOutputs(outL, outR, offset, chunk);
        offset += chunk;
      }

      this.#steamEnv = f[10] ?? 0;
      this.#bubbleEnv = f[11] ?? 0;
      this.#tremorEnv = f[12] ?? 0;
      this.#gainEnv = f[13] ?? 0;
      this.#midLpL = f[14] ?? 0;
      this.#midBpL = f[15] ?? 0;
      this.#midLpR = f[16] ?? 0;
      this.#midBpR = f[17] ?? 0;
      this.#hiLpL = f[18] ?? 0;
      this.#hiBpL = f[19] ?? 0;
      this.#hiLpR = f[20] ?? 0;
      this.#hiBpR = f[21] ?? 0;
      this.#surgePhaseL = f[22] ?? 0;
      this.#surgePhaseR = f[23] ?? 0;
      this.#tremorPhaseL = f[24] ?? 0;
      this.#tremorPhaseR = f[25] ?? 0;
      this.#tremorSwellPhase = f[26] ?? 0;
      this.#rumbleLp1L = f[27] ?? 0;
      this.#rumbleLp2L = f[28] ?? 0;
      this.#rumbleLp1R = f[29] ?? 0;
      this.#rumbleLp2R = f[30] ?? 0;
      this.#peakAbs = f[31] ?? 0;
      this.#rng = (iv[0] ?? 0) >>> 0;
      this.#bubbleCountdown = iv[1] ?? 0;
      for (let v = 0; v < VOLCANIC_GEOTHERMAL_MAX_BUBBLES; v++) {
        this.#bubActive[v] = iv[2 + v] ?? 0;
        this.#bubPhase[v] = bf[v] ?? 0;
        this.#bubFreq[v] = bf[6 + v] ?? 0;
        this.#bubRise[v] = bf[12 + v] ?? 0;
        this.#bubEnv[v] = bf[18 + v] ?? 0;
        this.#bubDecay[v] = bf[24 + v] ?? 0;
        this.#bubPanL[v] = bf[30 + v] ?? 0;
        this.#bubPanR[v] = bf[36 + v] ?? 0;
      }
      return;
    }

    const alpha = this.#smoothAlpha;
    const midF = this.#steamMidF;
    const hiF = this.#steamHighF;
    const midQ = 0.52;
    const hiQ = 0.62;
    const lpAlpha = this.#tremorLpAlpha;
    const invSr = this.#invSr;
    const reduced = t.reducedMotion;
    const mono = t.monoAudio;

    let steamEnv = this.#steamEnv;
    let bubbleEnv = this.#bubbleEnv;
    let tremorEnv = this.#tremorEnv;
    let gainEnv = this.#gainEnv;

    let midLpL = this.#midLpL;
    let midBpL = this.#midBpL;
    let midLpR = this.#midLpR;
    let midBpR = this.#midBpR;
    let hiLpL = this.#hiLpL;
    let hiBpL = this.#hiBpL;
    let hiLpR = this.#hiLpR;
    let hiBpR = this.#hiBpR;

    let surgePhaseL = this.#surgePhaseL;
    let surgePhaseR = this.#surgePhaseR;
    let tremorPhaseL = this.#tremorPhaseL;
    let tremorPhaseR = this.#tremorPhaseR;
    let tremorSwellPhase = this.#tremorSwellPhase;

    let rumbleLp1L = this.#rumbleLp1L;
    let rumbleLp2L = this.#rumbleLp2L;
    let rumbleLp1R = this.#rumbleLp1R;
    let rumbleLp2R = this.#rumbleLp2R;
    let countdown = this.#bubbleCountdown;
    let peak = this.#peakAbs;

    const surgeStepL = reduced ? 0 : TWO_PI * 0.14 * invSr;
    const surgeStepR = reduced ? 0 : TWO_PI * 0.19 * invSr;
    const tremStepL = TWO_PI * 36 * invSr;
    const tremStepR = TWO_PI * 36.7 * invSr;
    const swellStep = reduced ? 0 : TWO_PI * 0.08 * invSr;

    for (let i = 0; i < n; i++) {
      steamEnv += (tgtSteam - steamEnv) * alpha;
      bubbleEnv += (tgtBub - bubbleEnv) * alpha;
      tremorEnv += (tgtTrem - tremorEnv) * alpha;
      gainEnv += (tgtGain - gainEnv) * alpha;

      // Deterministic stereo white noise (zero Math.random).
      const wL = this.#nextUniform() * 2 - 1;
      const wR = this.#nextUniform() * 2 - 1;

      // 1) Pressurized fumarole steam jet (dual SVF bandpass + gentle pressure surge).
      let steamL = 0;
      let steamR = 0;
      if (steamEnv > SILENCE_EPS) {
        const midHpL = wL - midLpL - midQ * midBpL;
        midBpL += midF * midHpL;
        midLpL += midF * midBpL;

        const midHpR = wR - midLpR - midQ * midBpR;
        midBpR += midF * midHpR;
        midLpR += midF * midBpR;

        const hiHpL = wL - hiLpL - hiQ * hiBpL;
        hiBpL += hiF * hiHpL;
        hiLpL += hiF * hiBpL;

        const hiHpR = wR - hiLpR - hiQ * hiBpR;
        hiBpR += hiF * hiHpR;
        hiLpR += hiF * hiBpR;

        const modL = reduced ? 0.82 : 0.78 + 0.22 * Math.sin(surgePhaseL);
        const modR = reduced ? 0.82 : 0.78 + 0.22 * Math.sin(surgePhaseR);
        surgePhaseL += surgeStepL;
        if (surgePhaseL >= TWO_PI) surgePhaseL -= TWO_PI;
        surgePhaseR += surgeStepR;
        if (surgePhaseR >= TWO_PI) surgePhaseR -= TWO_PI;

        steamL = (midBpL * 0.24 + hiBpL * 0.16) * steamEnv * modL;
        steamR = (midBpR * 0.24 + hiBpR * 0.16) * steamEnv * modR;
      }

      // 2) Hydrothermal spring bubble pops (6-voice damped rising-pitch resonant plops).
      if (tgtBub > 0.01 && bubbleEnv > SILENCE_EPS) {
        countdown--;
        if (countdown <= 0) {
          this.#spawnBubble(reduced);
          const rateHz = (1.6 + 6.8 * tgtBub) * (reduced ? 0.5 : 1);
          const jitter = 0.45 + 1.1 * this.#nextUniform();
          countdown = Math.max(96, Math.round((this.#sampleRate / rateHz) * jitter));
        }
      }

      let bubL = 0;
      let bubR = 0;
      for (let v = 0; v < VOLCANIC_GEOTHERMAL_MAX_BUBBLES; v++) {
        if (this.#bubActive[v] === 0) continue;
        const env = (this.#bubEnv[v] ?? 0) * (this.#bubDecay[v] ?? 0.99);
        if (env < 5e-4) {
          this.#bubActive[v] = 0;
          this.#bubEnv[v] = 0;
          continue;
        }
        const freq = Math.min(1_400, (this.#bubFreq[v] ?? 260) * (this.#bubRise[v] ?? 1));
        let ph = (this.#bubPhase[v] ?? 0) + TWO_PI * freq * invSr;
        if (ph >= TWO_PI) ph -= TWO_PI;
        this.#bubFreq[v] = freq;
        this.#bubPhase[v] = ph;
        this.#bubEnv[v] = env;

        const sig = Math.sin(ph) * env * bubbleEnv * 0.65;
        bubL += sig * (this.#bubPanL[v] ?? Math.SQRT1_2);
        bubR += sig * (this.#bubPanR[v] ?? Math.SQRT1_2);
      }

      // 3) Deep caldera sub-tremor bed (warm 2nd-order LP geological rumble + bedrock resonance).
      let tremL = 0;
      let tremR = 0;
      if (tremorEnv > SILENCE_EPS) {
        rumbleLp1L += (wL - rumbleLp1L) * lpAlpha;
        rumbleLp2L += (rumbleLp1L - rumbleLp2L) * lpAlpha;
        rumbleLp1R += (wR - rumbleLp1R) * lpAlpha;
        rumbleLp2R += (rumbleLp1R - rumbleLp2R) * lpAlpha;

        const swell = reduced ? 0.84 : 0.8 + 0.2 * Math.sin(tremorSwellPhase);
        tremorSwellPhase += swellStep;
        if (tremorSwellPhase >= TWO_PI) tremorSwellPhase -= TWO_PI;

        const toneL = Math.sin(tremorPhaseL) * 0.14 + Math.sin(tremorPhaseL * 1.5) * 0.06;
        const toneR = Math.sin(tremorPhaseR) * 0.14 + Math.sin(tremorPhaseR * 1.5) * 0.06;
        tremorPhaseL += tremStepL;
        if (tremorPhaseL >= TWO_PI) tremorPhaseL -= TWO_PI;
        tremorPhaseR += tremStepR;
        if (tremorPhaseR >= TWO_PI) tremorPhaseR -= TWO_PI;

        tremL = (rumbleLp2L * 1.85 + toneL) * tremorEnv * swell;
        tremR = (rumbleLp2R * 1.85 + toneR) * tremorEnv * swell;
      }

      let l = softLimit((steamL + bubL + tremL) * gainEnv);
      let r = softLimit((steamR + bubR + tremR) * gainEnv);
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

    this.#steamEnv = flushDenormal(steamEnv);
    this.#bubbleEnv = flushDenormal(bubbleEnv);
    this.#tremorEnv = flushDenormal(tremorEnv);
    this.#gainEnv = flushDenormal(gainEnv);
    this.#midLpL = flushDenormal(midLpL);
    this.#midBpL = flushDenormal(midBpL);
    this.#midLpR = flushDenormal(midLpR);
    this.#midBpR = flushDenormal(midBpR);
    this.#hiLpL = flushDenormal(hiLpL);
    this.#hiBpL = flushDenormal(hiBpL);
    this.#hiLpR = flushDenormal(hiLpR);
    this.#hiBpR = flushDenormal(hiBpR);
    this.#surgePhaseL = surgePhaseL;
    this.#surgePhaseR = surgePhaseR;
    this.#tremorPhaseL = tremorPhaseL;
    this.#tremorPhaseR = tremorPhaseR;
    this.#tremorSwellPhase = tremorSwellPhase;
    this.#rumbleLp1L = flushDenormal(rumbleLp1L);
    this.#rumbleLp2L = flushDenormal(rumbleLp2L);
    this.#rumbleLp1R = flushDenormal(rumbleLp1R);
    this.#rumbleLp2R = flushDenormal(rumbleLp2R);
    this.#bubbleCountdown = countdown;
    this.#peakAbs = peak;
  }
}
