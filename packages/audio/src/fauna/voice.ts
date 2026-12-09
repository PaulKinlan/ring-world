// Zero-allocation procedural wildlife AudioWorklet synthesizer (`docs/design/25-audio.md`).
// Synthesizes bird syrinx chirps, dawn chorus layers, insect stridulation, soaring glider
// cries, and ground herd grazing/lowing in pure TS with zero allocations during `render`.
import { ringSeedToAudioSeed } from '../ambience/params.ts';
import {
  clamp01,
  clampFinite,
  safeSampleRate,
  TptSvf,
  TWO_PI,
  writeConstantPowerPan,
  XorShift32,
} from '../soundscape/dsp.ts';
import type { FaunaCallKind } from './protocol.ts';
import {
  computeFaunaActivityWeights,
  emptyFaunaActivityWeights,
  emptyFaunaAudioParams,
  type FaunaAudioParams,
  mergeFaunaAudioParams,
} from './types.ts';
import { FAUNA_WASM_MAX_CHUNK, getFaunaWasmRuntime } from './wasm/index.ts';

const CHIRP_SLOTS = 4;
const GLIDER_SLOTS = 2;
const HERD_SLOTS = 2;
const PEAK_CEILING = 0.85;

// Preallocated chirp slot buffers (flat SoA typed arrays for cache efficiency & zero GC)
class ChirpBank {
  readonly active = new Uint8Array(CHIRP_SLOTS);
  readonly phase = new Float64Array(CHIRP_SLOTS);
  readonly harmPhase = new Float64Array(CHIRP_SLOTS);
  readonly freqHz = new Float32Array(CHIRP_SLOTS);
  readonly freqEndHz = new Float32Array(CHIRP_SLOTS);
  readonly env = new Float32Array(CHIRP_SLOTS);
  readonly decay = new Float32Array(CHIRP_SLOTS);
  readonly gainL = new Float32Array(CHIRP_SLOTS);
  readonly gainR = new Float32Array(CHIRP_SLOTS);
  readonly timeS = new Float32Array(CHIRP_SLOTS);
  readonly durS = new Float32Array(CHIRP_SLOTS);
  readonly panScratch = new Float32Array(2);
  nextTimerS = 0.03;

  reset(): void {
    this.active.fill(0);
    this.nextTimerS = 0.03;
  }

  trigger(rng: XorShift32, sr: number, pan: number, intensity: number, mono: boolean): void {
    let slot = 0;
    let lowest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < CHIRP_SLOTS; i++) {
      if (this.active[i] === 0) {
        slot = i;
        break;
      }
      const e = this.env[i] ?? 0;
      if (e < lowest) {
        lowest = e;
        slot = i;
      }
    }
    const fStart = 1850 + rng.nextUnit() * 2600;
    const sweepUp = rng.nextUnit() > 0.45 ? 1.28 : 0.74;
    const dur = 0.055 + rng.nextUnit() * 0.09;
    this.active[slot] = 1;
    this.phase[slot] = 0;
    this.harmPhase[slot] = 0;
    this.freqHz[slot] = fStart;
    this.freqEndHz[slot] = fStart * sweepUp;
    this.env[slot] = clampFinite(intensity, 0.1, 1, 0.7);
    this.decay[slot] = Math.exp(-3.4 / Math.max(8, dur * sr));
    this.timeS[slot] = 0;
    this.durS[slot] = dur;
    writeConstantPowerPan(pan, mono, this.panScratch, 0);
    this.gainL[slot] = this.panScratch[0] ?? Math.SQRT1_2;
    this.gainR[slot] = this.panScratch[1] ?? Math.SQRT1_2;
  }
}

class GliderBank {
  readonly active = new Uint8Array(GLIDER_SLOTS);
  readonly phase = new Float64Array(GLIDER_SLOTS);
  readonly subPhase = new Float64Array(GLIDER_SLOTS);
  readonly freqHz = new Float32Array(GLIDER_SLOTS);
  readonly freqEndHz = new Float32Array(GLIDER_SLOTS);
  readonly timeS = new Float32Array(GLIDER_SLOTS);
  readonly durS = new Float32Array(GLIDER_SLOTS);
  readonly gain = new Float32Array(GLIDER_SLOTS);
  readonly gainL = new Float32Array(GLIDER_SLOTS);
  readonly gainR = new Float32Array(GLIDER_SLOTS);
  readonly panScratch = new Float32Array(2);
  nextTimerS = 0.06;

  reset(): void {
    this.active.fill(0);
    this.nextTimerS = 0.06;
  }

  trigger(rng: XorShift32, pan: number, intensity: number, mono: boolean): void {
    let slot = -1;
    let oldest = 0;
    let maxTime = -1;
    for (let i = 0; i < GLIDER_SLOTS; i++) {
      if (this.active[i] === 0) {
        slot = i;
        break;
      }
      const t = this.timeS[i] ?? 0;
      if (t > maxTime) {
        maxTime = t;
        oldest = i;
      }
    }
    if (slot < 0) slot = oldest;
    const baseHz = 960 + rng.nextUnit() * 480;
    this.active[slot] = 1;
    this.phase[slot] = 0;
    this.subPhase[slot] = 0;
    this.freqHz[slot] = baseHz;
    this.freqEndHz[slot] = baseHz * 0.56;
    this.timeS[slot] = 0;
    this.durS[slot] = 0.34 + rng.nextUnit() * 0.32;
    this.gain[slot] = clampFinite(intensity, 0.1, 1, 0.75);
    writeConstantPowerPan(pan, mono, this.panScratch, 0);
    this.gainL[slot] = this.panScratch[0] ?? Math.SQRT1_2;
    this.gainR[slot] = this.panScratch[1] ?? Math.SQRT1_2;
  }
}

class HerdBank {
  readonly active = new Uint8Array(HERD_SLOTS);
  readonly phase = new Float64Array(HERD_SLOTS);
  readonly freqHz = new Float32Array(HERD_SLOTS);
  readonly timeS = new Float32Array(HERD_SLOTS);
  readonly durS = new Float32Array(HERD_SLOTS);
  readonly gain = new Float32Array(HERD_SLOTS);
  readonly gainL = new Float32Array(HERD_SLOTS);
  readonly gainR = new Float32Array(HERD_SLOTS);
  readonly panScratch = new Float32Array(2);
  nextTimerS = 0.08;

  reset(): void {
    this.active.fill(0);
    this.nextTimerS = 0.08;
  }

  trigger(rng: XorShift32, pan: number, intensity: number, mono: boolean): void {
    let slot = -1;
    let oldest = 0;
    let maxTime = -1;
    for (let i = 0; i < HERD_SLOTS; i++) {
      if (this.active[i] === 0) {
        slot = i;
        break;
      }
      const t = this.timeS[i] ?? 0;
      if (t > maxTime) {
        maxTime = t;
        oldest = i;
      }
    }
    if (slot < 0) slot = oldest;
    this.active[slot] = 1;
    this.phase[slot] = 0;
    this.freqHz[slot] = 115 + rng.nextUnit() * 65;
    this.timeS[slot] = 0;
    this.durS[slot] = 0.38 + rng.nextUnit() * 0.35;
    this.gain[slot] = clampFinite(intensity, 0.1, 1, 0.7);
    writeConstantPowerPan(pan, mono, this.panScratch, 0);
    this.gainL[slot] = this.panScratch[0] ?? Math.SQRT1_2;
    this.gainR[slot] = this.panScratch[1] ?? Math.SQRT1_2;
  }
}

export class FaunaVoice {
  readonly #sr: number;
  readonly #invSr: number;
  readonly #rng: XorShift32;
  readonly #params: FaunaAudioParams;
  readonly #weights = emptyFaunaActivityWeights();

  readonly #chirps = new ChirpBank();
  readonly #gliders = new GliderBank();
  readonly #herds = new HerdBank();

  readonly #insectBpA = new TptSvf();
  readonly #insectBpB = new TptSvf();
  readonly #shelterLpL = new TptSvf();
  readonly #shelterLpR = new TptSvf();
  readonly #panScratch = new Float32Array(2);

  #insectPulsePhase = 0;
  #insectSubPhase = 0;
  #insectsWereActive = false;
  #wasMono = false;
  #smoothEnv = 0;
  #lastCutoffHz = -1;
  #totalCalls = 0;

  constructor(
    sampleRate: number,
    seed: number | bigint,
    initialParams: Readonly<FaunaAudioParams>,
  ) {
    this.#sr = safeSampleRate(sampleRate);
    this.#invSr = 1 / this.#sr;
    this.#rng = new XorShift32(ringSeedToAudioSeed(seed));
    this.#params = mergeFaunaAudioParams(emptyFaunaAudioParams(), initialParams);
    this.#insectBpA.set(4200, 3.8, this.#sr);
    this.#insectBpB.set(5950, 4.4, this.#sr);
    this.#shelterLpL.set(14000, Math.SQRT1_2, this.#sr);
    this.#shelterLpR.set(14000, Math.SQRT1_2, this.#sr);
    this.#lastCutoffHz = 14000;
  }

  get activeVoices(): number {
    let count = 0;
    for (let i = 0; i < CHIRP_SLOTS; i++) {
      if (this.#chirps.active[i] !== 0) count++;
    }
    for (let i = 0; i < GLIDER_SLOTS; i++) {
      if (this.#gliders.active[i] !== 0) count++;
    }
    for (let i = 0; i < HERD_SLOTS; i++) {
      if (this.#herds.active[i] !== 0) count++;
    }
    if (this.#weights.insectMix > 0.02) count++;
    return count;
  }

  get totalCalls(): number {
    return this.#totalCalls;
  }

  triggerCall(kind: FaunaCallKind, pan = 0, intensity = 0.75): void {
    const safePan = this.#params.mono ? 0 : clampFinite(pan, -1, 1, 0);
    const safeInt = clampFinite(intensity, 0.05, 1, 0.75);
    this.#totalCalls++;
    if (kind === 'bird') {
      this.#chirps.trigger(this.#rng, this.#sr, safePan, safeInt, this.#params.mono);
    } else if (kind === 'glider') {
      this.#gliders.trigger(this.#rng, safePan, safeInt, this.#params.mono);
    } else {
      this.#herds.trigger(this.#rng, safePan, safeInt, this.#params.mono);
    }
  }

  /**
   * Renders `frames` stereo samples into `left` and optional `right`.
   * Zero allocations, strict vacuum silence (`=== 0`), and denormal-flushed filters.
   */
  render(
    left: Float32Array,
    right: Float32Array | null,
    frames: number,
    params: Readonly<FaunaAudioParams>,
  ): void {
    if (
      !(left instanceof Float32Array) ||
      (right !== null && !(right instanceof Float32Array)) ||
      !Number.isFinite(frames) ||
      frames <= 0
    ) {
      return;
    }
    const n = Math.min(Math.floor(frames), left.length, right ? right.length : left.length);
    if (n <= 0) return;

    mergeFaunaAudioParams(this.#params, params);
    const w = computeFaunaActivityWeights(this.#params, this.#weights);
    const blockDt = n * this.#invSr;

    if (w.envScale <= 0) {
      this.#smoothEnv = 0;
      this.#insectsWereActive = false;
      this.#wasMono = false;
      this.#chirps.reset();
      this.#gliders.reset();
      this.#herds.reset();
      this.#insectBpA.reset();
      this.#insectBpB.reset();
      this.#shelterLpL.reset();
      this.#shelterLpR.reset();
      for (let i = 0; i < n; i++) {
        left[i] = 0;
        if (right) right[i] = 0;
      }
      return;
    }

    // Update shelter/submersion filter cutoff smoothly once per block when altered.
    const shelterFrac = clamp01(this.#params.shelter);
    const subFrac = clamp01(this.#params.submerged);
    const targetCut = Math.max(
      180,
      Math.min(15500, 15500 * (1 - 0.92 * shelterFrac) * (1 - 0.96 * subFrac)),
    );
    if (Math.abs(targetCut - this.#lastCutoffHz) > 25) {
      this.#lastCutoffHz = targetCut;
      this.#shelterLpL.set(targetCut, Math.SQRT1_2, this.#sr);
      this.#shelterLpR.set(targetCut, Math.SQRT1_2, this.#sr);
    }

    // Autonomous stochastic wildlife triggers per block based on ecology + light phase.
    if (w.birdMix > 0.02) {
      this.#chirps.nextTimerS -= blockDt * (0.6 + 2.2 * w.birdMix) * w.dawnBoost;
      if (this.#chirps.nextTimerS <= 0) {
        const birdPan = this.#rng.next() * 0.85;
        this.triggerCall('bird', birdPan, 0.35 + 0.55 * w.birdMix);
        this.#chirps.nextTimerS = 0.14 + this.#rng.nextUnit() * 0.55;
      }
    }

    if (w.gliderMix > 0.04) {
      this.#gliders.nextTimerS -= blockDt * (0.2 + 0.7 * w.gliderMix);
      if (this.#gliders.nextTimerS <= 0) {
        this.triggerCall('glider', this.#params.gliderPan, 0.4 + 0.55 * w.gliderMix);
        this.#gliders.nextTimerS = 0.85 + this.#rng.nextUnit() * 1.4;
      }
    }

    if (w.herdMix > 0.05) {
      this.#herds.nextTimerS -= blockDt * (0.2 + 0.65 * w.herdMix);
      if (this.#herds.nextTimerS <= 0) {
        this.triggerCall('herd', this.#params.herdPan, 0.35 + 0.5 * w.herdMix);
        this.#herds.nextTimerS = 0.75 + this.#rng.nextUnit() * 1.3;
      }
    }

    writeConstantPowerPan(this.#params.herdPan, this.#params.mono, this.#panScratch, 0);
    const herdFloorL = (this.#panScratch[0] ?? Math.SQRT1_2) * w.herdMix * 0.06;
    const herdFloorR = (this.#panScratch[1] ?? Math.SQRT1_2) * w.herdMix * 0.06;

    const envStep = 1 - Math.exp(-blockDt / 0.04);
    this.#smoothEnv += (w.envScale - this.#smoothEnv) * envStep;
    const gainScale = this.#smoothEnv;

    const insectGain = w.insectMix * 0.11;
    if (insectGain > 0.001) {
      this.#insectsWereActive = true;
    } else if (this.#insectsWereActive) {
      this.#insectBpA.reset();
      this.#insectBpB.reset();
      this.#insectsWereActive = false;
    }

    const mono = this.#params.mono;
    if (mono && !this.#wasMono) {
      this.#shelterLpR.reset();
    }
    this.#wasMono = mono;

    if (
      this.#renderWasm(
        left,
        right,
        n,
        gainScale,
        insectGain,
        herdFloorL,
        herdFloorR,
        w.herdMix,
        mono,
      )
    ) {
      return;
    }

    for (let i = 0; i < n; i++) {
      let sumL = 0;
      let sumR = 0;

      // 1. Bird syrinx chirps
      for (let s = 0; s < CHIRP_SLOTS; s++) {
        if (this.#chirps.active[s] === 0) continue;
        const t = (this.#chirps.timeS[s] ?? 0) + this.#invSr;
        const dur = this.#chirps.durS[s] ?? 0.08;
        if (t >= dur) {
          this.#chirps.active[s] = 0;
          continue;
        }
        this.#chirps.timeS[s] = t;
        const frac = t / dur;
        const f0 = this.#chirps.freqHz[s] ?? 2200;
        const f1 = this.#chirps.freqEndHz[s] ?? 2800;
        const hz = f0 + (f1 - f0) * frac;
        const ph = (this.#chirps.phase[s] ?? 0) + TWO_PI * hz * this.#invSr;
        const hPh = (this.#chirps.harmPhase[s] ?? 0) + TWO_PI * hz * 2.02 * this.#invSr;
        this.#chirps.phase[s] = ph >= TWO_PI ? ph - TWO_PI : ph;
        this.#chirps.harmPhase[s] = hPh >= TWO_PI ? hPh - TWO_PI : hPh;

        const attack = Math.min(1, frac * 7);
        const env = (this.#chirps.env[s] ?? 0) * (this.#chirps.decay[s] ?? 0.99);
        this.#chirps.env[s] = env;
        const sig = (Math.sin(ph) * 0.8 + Math.sin(hPh) * 0.25) * attack * env * 0.28;
        sumL += sig * (this.#chirps.gainL[s] ?? Math.SQRT1_2);
        sumR += sig * (this.#chirps.gainR[s] ?? Math.SQRT1_2);
      }

      // 2. Glider soaring cries
      for (let s = 0; s < GLIDER_SLOTS; s++) {
        if (this.#gliders.active[s] === 0) continue;
        const t = (this.#gliders.timeS[s] ?? 0) + this.#invSr;
        const dur = this.#gliders.durS[s] ?? 0.45;
        if (t >= dur) {
          this.#gliders.active[s] = 0;
          continue;
        }
        this.#gliders.timeS[s] = t;
        const frac = t / dur;
        const f0 = this.#gliders.freqHz[s] ?? 1050;
        const f1 = this.#gliders.freqEndHz[s] ?? 620;
        const hz = f0 + (f1 - f0) * frac * frac;
        const ph = (this.#gliders.phase[s] ?? 0) + TWO_PI * hz * this.#invSr;
        const sph = (this.#gliders.subPhase[s] ?? 0) + TWO_PI * hz * 1.5 * this.#invSr;
        this.#gliders.phase[s] = ph >= TWO_PI ? ph - TWO_PI : ph;
        this.#gliders.subPhase[s] = sph >= TWO_PI ? sph - TWO_PI : sph;

        const env = Math.sin(Math.PI * frac) * (this.#gliders.gain[s] ?? 0.7);
        const sig = (Math.sin(ph) * 0.75 + Math.sin(sph) * 0.22) * env * 0.34;
        sumL += sig * (this.#gliders.gainL[s] ?? Math.SQRT1_2);
        sumR += sig * (this.#gliders.gainR[s] ?? Math.SQRT1_2);
      }

      // 3. Herd lowing formants + gentle grazing rustle
      const noise = this.#rng.next();
      for (let s = 0; s < HERD_SLOTS; s++) {
        if (this.#herds.active[s] === 0) continue;
        const t = (this.#herds.timeS[s] ?? 0) + this.#invSr;
        const dur = this.#herds.durS[s] ?? 0.45;
        if (t >= dur) {
          this.#herds.active[s] = 0;
          continue;
        }
        this.#herds.timeS[s] = t;
        const frac = t / dur;
        const hz = (this.#herds.freqHz[s] ?? 140) * (1 - 0.18 * frac);
        const ph = (this.#herds.phase[s] ?? 0) + TWO_PI * hz * this.#invSr;
        this.#herds.phase[s] = ph >= TWO_PI ? ph - TWO_PI : ph;

        const env = Math.sin(Math.PI * frac) * (this.#herds.gain[s] ?? 0.65);
        const sig = (Math.sin(ph) * 0.7 + Math.sin(ph * 2) * 0.25 + noise * 0.08) * env * 0.24;
        sumL += sig * (this.#herds.gainL[s] ?? Math.SQRT1_2);
        sumR += sig * (this.#herds.gainR[s] ?? Math.SQRT1_2);
      }
      if (w.herdMix > 0.05) {
        sumL += noise * herdFloorL;
        sumR += noise * herdFloorR;
      }

      // 4. Nocturnal / twilight insect stridulation
      if (insectGain > 0.001) {
        this.#insectPulsePhase += TWO_PI * 24 * this.#invSr;
        if (this.#insectPulsePhase >= TWO_PI) this.#insectPulsePhase -= TWO_PI;
        this.#insectSubPhase += TWO_PI * 33 * this.#invSr;
        if (this.#insectSubPhase >= TWO_PI) this.#insectSubPhase -= TWO_PI;
        const gateA = 0.5 + 0.5 * Math.sin(this.#insectPulsePhase);
        const gateB = 0.5 + 0.5 * Math.sin(this.#insectSubPhase);
        const bandA = this.#insectBpA.stepBand(noise) * gateA * gateA;
        const bandB = this.#insectBpB.stepBand(noise) * gateB * gateB;
        const insL = (bandA * 0.7 + bandB * 0.45) * insectGain;
        const insR = mono ? insL : (bandA * 0.45 + bandB * 0.7) * insectGain;
        sumL += insL;
        sumR += insR;
      }

      // Downmix both channels before filtering in mono mode so right-panned calls are preserved.
      if (mono) {
        const mid = (sumL + sumR) * 0.5;
        sumL = mid;
        sumR = mid;
      }

      // Apply shelter/air filtering, master gain scaling, and soft ceiling limiter.
      const outL = Math.tanh(this.#shelterLpL.stepLow(sumL * gainScale) * 1.1) * PEAK_CEILING;
      if (right) {
        const outR = mono
          ? outL
          : Math.tanh(this.#shelterLpR.stepLow(sumR * gainScale) * 1.1) * PEAK_CEILING;
        left[i] = Number.isFinite(outL) ? outL : 0;
        right[i] = Number.isFinite(outR) ? outR : 0;
      } else {
        const monoSum = mono
          ? outL
          : (outL + Math.tanh(this.#shelterLpR.stepLow(sumR * gainScale) * 1.1) * PEAK_CEILING) *
            0.5;
        left[i] = Number.isFinite(monoSum) ? monoSum : 0;
      }
    }

    this.#insectBpA.flush();
    this.#insectBpB.flush();
    this.#shelterLpL.flush();
    this.#shelterLpR.flush();
  }

  #renderWasm(
    left: Float32Array,
    right: Float32Array | null,
    count: number,
    gainScale: number,
    insectGain: number,
    herdFloorL: number,
    herdFloorR: number,
    herdMix: number,
    mono: boolean,
  ): boolean {
    const rt = getFaunaWasmRuntime();
    if (!rt) return false;

    const u32 = rt.u32;
    const i32 = rt.i32;
    const f32 = rt.f32;
    const f64 = rt.f64;

    u32[0] = this.#rng.rng;
    f64[1] = this.#invSr;
    f64[2] = gainScale;
    f64[3] = insectGain;
    f64[4] = herdFloorL;
    f64[5] = herdFloorR;
    f64[6] = herdMix;
    f64[7] = this.#insectPulsePhase;
    f64[8] = this.#insectSubPhase;

    const bpA = this.#insectBpA;
    f64[10] = bpA.ic1;
    f64[11] = bpA.ic2;
    f64[12] = bpA.a1;
    f64[13] = bpA.a2;
    f64[14] = bpA.a3;

    const bpB = this.#insectBpB;
    f64[15] = bpB.ic1;
    f64[16] = bpB.ic2;
    f64[17] = bpB.a1;
    f64[18] = bpB.a2;
    f64[19] = bpB.a3;

    const lpL = this.#shelterLpL;
    f64[20] = lpL.ic1;
    f64[21] = lpL.ic2;
    f64[22] = lpL.a1;
    f64[23] = lpL.a2;
    f64[24] = lpL.a3;

    const lpR = this.#shelterLpR;
    f64[25] = lpR.ic1;
    f64[26] = lpR.ic2;
    f64[27] = lpR.a1;
    f64[28] = lpR.a2;
    f64[29] = lpR.a3;

    const chirps = this.#chirps;
    for (let s = 0; s < CHIRP_SLOTS; s++) {
      const b4 = 64 + s * 16;
      const on = chirps.active[s] ?? 0;
      i32[b4] = on;
      if (on !== 0) {
        const b8 = 32 + s * 8;
        f32[b4 + 1] = chirps.timeS[s] ?? 0;
        f64[b8 + 1] = chirps.phase[s] ?? 0;
        f64[b8 + 2] = chirps.harmPhase[s] ?? 0;
        f32[b4 + 6] = chirps.freqHz[s] ?? 2200;
        f32[b4 + 7] = chirps.freqEndHz[s] ?? 2800;
        f32[b4 + 8] = chirps.env[s] ?? 0;
        f32[b4 + 9] = chirps.decay[s] ?? 0.99;
        f32[b4 + 10] = chirps.gainL[s] ?? Math.SQRT1_2;
        f32[b4 + 11] = chirps.gainR[s] ?? Math.SQRT1_2;
        f32[b4 + 12] = chirps.durS[s] ?? 0.08;
      }
    }

    const gliders = this.#gliders;
    for (let s = 0; s < GLIDER_SLOTS; s++) {
      const b4 = 128 + s * 16;
      const on = gliders.active[s] ?? 0;
      i32[b4] = on;
      if (on !== 0) {
        const b8 = 64 + s * 8;
        f32[b4 + 1] = gliders.timeS[s] ?? 0;
        f64[b8 + 1] = gliders.phase[s] ?? 0;
        f64[b8 + 2] = gliders.subPhase[s] ?? 0;
        f32[b4 + 6] = gliders.freqHz[s] ?? 1050;
        f32[b4 + 7] = gliders.freqEndHz[s] ?? 620;
        f32[b4 + 8] = gliders.durS[s] ?? 0.45;
        f32[b4 + 9] = gliders.gain[s] ?? 0.7;
        f32[b4 + 10] = gliders.gainL[s] ?? Math.SQRT1_2;
        f32[b4 + 11] = gliders.gainR[s] ?? Math.SQRT1_2;
      }
    }

    const herds = this.#herds;
    for (let s = 0; s < HERD_SLOTS; s++) {
      const b4 = 160 + s * 16;
      const on = herds.active[s] ?? 0;
      i32[b4] = on;
      if (on !== 0) {
        const b8 = 80 + s * 8;
        f32[b4 + 1] = herds.timeS[s] ?? 0;
        f64[b8 + 1] = herds.phase[s] ?? 0;
        f32[b4 + 4] = herds.freqHz[s] ?? 140;
        f32[b4 + 5] = herds.durS[s] ?? 0.45;
        f32[b4 + 6] = herds.gain[s] ?? 0.65;
        f32[b4 + 7] = herds.gainL[s] ?? Math.SQRT1_2;
        f32[b4 + 8] = herds.gainR[s] ?? Math.SQRT1_2;
      }
    }

    const hr = right !== null ? 1 : 0;
    const mn = mono ? 1 : 0;
    if (count === 128 && rt.exports.renderBlock(128, hr, mn) === 128) {
      left.set(rt.outL128);
      if (right) right.set(rt.outR128);
    } else {
      const outL = rt.outL;
      const outR = rt.outR;
      let done = 0;
      while (done < count) {
        const chunk = Math.min(FAUNA_WASM_MAX_CHUNK, count - done);
        if (rt.exports.renderBlock(chunk, hr, mn) !== chunk) return false;
        for (let i = 0; i < chunk; i++) {
          left[done + i] = outL[i] as number;
          if (right) right[done + i] = outR[i] as number;
        }
        done += chunk;
      }
    }

    this.#rng.rng = u32[0] ?? this.#rng.rng;
    this.#insectPulsePhase = f64[7] ?? 0;
    this.#insectSubPhase = f64[8] ?? 0;

    bpA.ic1 = f64[10] ?? 0;
    bpA.ic2 = f64[11] ?? 0;
    bpB.ic1 = f64[15] ?? 0;
    bpB.ic2 = f64[16] ?? 0;
    lpL.ic1 = f64[20] ?? 0;
    lpL.ic2 = f64[21] ?? 0;
    lpR.ic1 = f64[25] ?? 0;
    lpR.ic2 = f64[26] ?? 0;

    for (let s = 0; s < CHIRP_SLOTS; s++) {
      if ((chirps.active[s] ?? 0) === 0) continue;
      const b4 = 64 + s * 16;
      const on = i32[b4] ?? 0;
      chirps.active[s] = on;
      if (on !== 0) {
        const b8 = 32 + s * 8;
        chirps.timeS[s] = f32[b4 + 1] ?? 0;
        chirps.phase[s] = f64[b8 + 1] ?? 0;
        chirps.harmPhase[s] = f64[b8 + 2] ?? 0;
        chirps.env[s] = f32[b4 + 8] ?? 0;
      }
    }

    for (let s = 0; s < GLIDER_SLOTS; s++) {
      if ((gliders.active[s] ?? 0) === 0) continue;
      const b4 = 128 + s * 16;
      const on = i32[b4] ?? 0;
      gliders.active[s] = on;
      if (on !== 0) {
        const b8 = 64 + s * 8;
        gliders.timeS[s] = f32[b4 + 1] ?? 0;
        gliders.phase[s] = f64[b8 + 1] ?? 0;
        gliders.subPhase[s] = f64[b8 + 2] ?? 0;
      }
    }

    for (let s = 0; s < HERD_SLOTS; s++) {
      if ((herds.active[s] ?? 0) === 0) continue;
      const b4 = 160 + s * 16;
      const on = i32[b4] ?? 0;
      herds.active[s] = on;
      if (on !== 0) {
        const b8 = 80 + s * 8;
        herds.timeS[s] = f32[b4 + 1] ?? 0;
        herds.phase[s] = f64[b8 + 1] ?? 0;
      }
    }
    return true;
  }
}
