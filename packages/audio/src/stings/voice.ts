// Zero-allocation procedural synthesizer for UI cues and ring-seeded earned-moment stings
// (`docs/design/25-audio.md`, #1263).
import { clampFinite, safeSampleRate } from '../soundscape/dsp.ts';
import {
  emptyStingParams,
  isStingKind,
  ringPaletteFromSeed,
  STING_DURATIONS_S,
  type StingKind,
  type StingParams,
  type StingTriggerOptions,
  sanitizeIntensity,
  sanitizeStingParams,
  stingCategory,
} from './types.ts';
import {
  createStingWasmInstance,
  MAX_STING_PARTIALS,
  STING_WASM_CHUNK_FRAMES,
  type StingWasmInstance,
} from './wasm/index.ts';

const TWO_PI = Math.PI * 2;
const MAX_PARTIALS = MAX_STING_PARTIALS;
const DENORMAL_FLOOR = 1e-20;
const PEAK_CEILING = 0.5;
const MIN_STING_SAMPLE_RATE = 8_000;
const MAX_STING_SAMPLE_RATE = 192_000;

function clampStingSampleRate(sr: number): number {
  const safe = safeSampleRate(sr);
  return Math.max(MIN_STING_SAMPLE_RATE, Math.min(MAX_STING_SAMPLE_RATE, safe));
}

function softLimit(x: number): number {
  const ax = Math.abs(x);
  if (ax <= 0.42) return x;
  return Math.tanh(x / PEAK_CEILING) * PEAK_CEILING;
}

/**
 * Deterministic, zero-allocation modal partial synthesizer for UI clicks, survey readouts,
 * waypoint locks, and rare ring-seeded earned-moment stings (`discovery`, `dawn`, `arch-reveal`).
 */
export class StingVoice {
  readonly #sr: number;
  readonly #wasm: StingWasmInstance | null;
  readonly #active: Int32Array;
  readonly #delaySamples: Int32Array;
  readonly #elapsedSamples: Int32Array;
  readonly #attackSamples: Int32Array;
  readonly #releaseRate: Float64Array;
  readonly #phase: Float64Array;
  readonly #phaseInc: Float64Array;
  readonly #amp: Float64Array;
  readonly #panL: Float64Array;
  readonly #panR: Float64Array;
  readonly #shimmerPhase: Float64Array;
  readonly #shimmerInc: Float64Array;
  readonly #shimmerDepth: Float64Array;
  readonly #params: StingParams;
  #activeCategory: 'ui' | 'music' = 'ui';
  #seed: number;

  constructor(sampleRate: number, seed: bigint | number = 0x9e37_79b9) {
    this.#sr = clampStingSampleRate(sampleRate);
    this.#seed = ringPaletteFromSeed(seed).seed;
    this.#params = emptyStingParams();
    this.#wasm = createStingWasmInstance();
    if (this.#wasm !== null) {
      this.#active = this.#wasm.active;
      this.#delaySamples = this.#wasm.delaySamples;
      this.#elapsedSamples = this.#wasm.elapsedSamples;
      this.#attackSamples = this.#wasm.attackSamples;
      this.#releaseRate = this.#wasm.releaseRate;
      this.#phase = this.#wasm.phase;
      this.#phaseInc = this.#wasm.phaseInc;
      this.#amp = this.#wasm.amp;
      this.#panL = this.#wasm.panL;
      this.#panR = this.#wasm.panR;
      this.#shimmerPhase = this.#wasm.shimmerPhase;
      this.#shimmerInc = this.#wasm.shimmerInc;
      this.#shimmerDepth = this.#wasm.shimmerDepth;
    } else {
      this.#active = new Int32Array(MAX_PARTIALS);
      this.#delaySamples = new Int32Array(MAX_PARTIALS);
      this.#elapsedSamples = new Int32Array(MAX_PARTIALS);
      this.#attackSamples = new Int32Array(MAX_PARTIALS);
      this.#releaseRate = new Float64Array(MAX_PARTIALS);
      this.#phase = new Float64Array(MAX_PARTIALS);
      this.#phaseInc = new Float64Array(MAX_PARTIALS);
      this.#amp = new Float64Array(MAX_PARTIALS);
      this.#panL = new Float64Array(MAX_PARTIALS);
      this.#panR = new Float64Array(MAX_PARTIALS);
      this.#shimmerPhase = new Float64Array(MAX_PARTIALS);
      this.#shimmerInc = new Float64Array(MAX_PARTIALS);
      this.#shimmerDepth = new Float64Array(MAX_PARTIALS);
    }
    this.#attackSamples.fill(1);
    this.#releaseRate.fill(0.999);
    this.#panL.fill(Math.SQRT1_2);
    this.#panR.fill(Math.SQRT1_2);
  }

  get sampleRate(): number {
    return this.#sr;
  }

  get usingWasm(): boolean {
    return this.#wasm !== null;
  }

  get activePartials(): number {
    let n = 0;
    const active = this.#active;
    for (let i = 0; i < MAX_PARTIALS; i++) {
      if ((active[i] ?? 0) !== 0) n++;
    }
    return n;
  }

  setSeed(seed: bigint | number): void {
    this.#seed = ringPaletteFromSeed(seed).seed;
  }

  reset(): void {
    this.#active.fill(0);
    this.#amp.fill(0);
    this.#phase.fill(0);
    this.#shimmerPhase.fill(0);
  }

  /**
   * Arms a procedural cue into the fixed 6-partial slot pool with zero heap allocations.
   */
  trigger(kind: StingKind, opts?: StingTriggerOptions | null): number {
    this.reset();
    if (!isStingKind(kind)) return 0;
    const safeOpts: StingTriggerOptions = opts && typeof opts === 'object' ? opts : {};
    this.#activeCategory = stingCategory(kind);
    const seed = safeOpts.seed !== undefined ? safeOpts.seed : this.#seed;
    const palette = ringPaletteFromSeed(seed);
    const pan = clampFinite(safeOpts.pan, -1, 1, 0);
    const intensity = sanitizeIntensity(safeOpts.intensity, 0.7);
    const nyquist = this.#sr * 0.44;

    const active = this.#active;
    const delayArr = this.#delaySamples;
    const elapsedArr = this.#elapsedSamples;
    const attackArr = this.#attackSamples;
    const releaseArr = this.#releaseRate;
    const phaseArr = this.#phase;
    const phaseIncArr = this.#phaseInc;
    const ampArr = this.#amp;
    const panLArr = this.#panL;
    const panRArr = this.#panR;
    const shimmerPhaseArr = this.#shimmerPhase;
    const shimmerIncArr = this.#shimmerInc;
    const shimmerDepthArr = this.#shimmerDepth;

    const arm = (
      idx: number,
      freqHz: number,
      amp: number,
      delayS: number,
      attackS: number,
      tauS: number,
      panOffset: number,
      shimmerHz = 0,
      shimmerDepth = 0,
    ) => {
      if (idx < 0 || idx >= MAX_PARTIALS) return;
      const clampedHz = Math.min(nyquist, Math.max(40, freqHz));
      const panAngle = (clampFinite(pan + panOffset, -1, 1, 0) + 1) * (Math.PI * 0.25);
      active[idx] = 1;
      delayArr[idx] = Math.max(0, Math.round(delayS * this.#sr));
      elapsedArr[idx] = 0;
      attackArr[idx] = Math.max(1, Math.round(attackS * this.#sr));
      releaseArr[idx] = Math.exp(-1 / Math.max(1, tauS * this.#sr));
      phaseArr[idx] = 0;
      phaseIncArr[idx] = (TWO_PI * clampedHz) / this.#sr;
      ampArr[idx] = amp;
      panLArr[idx] = Math.cos(panAngle);
      panRArr[idx] = Math.sin(panAngle);
      shimmerPhaseArr[idx] = idx * 1.1;
      shimmerIncArr[idx] = (TWO_PI * shimmerHz) / this.#sr;
      shimmerDepthArr[idx] = shimmerDepth;
    };

    const noteHz = (degree: number, octave = 0): number => {
      const semi = palette.intervals[degree % palette.intervals.length] ?? 0;
      return palette.rootHz * 2 ** ((semi + octave * 12) / 12);
    };

    if (kind === 'ui-click') {
      // Tactile damped wood/glass click: crisp 1.5 ms attack, fast 6 ms decay.
      const base = 1150 + intensity * 260;
      arm(0, base, 0.24, 0, 0.0012, 0.0045, 0);
      arm(1, base * 2.38, 0.14, 0, 0.0008, 0.0025, 0);
      return STING_DURATIONS_S[kind];
    }

    if (kind === 'survey-tick') {
      // Clean survey readout ping scaled smoothly by signal intensity.
      const base = 660 + intensity * 440;
      arm(0, base, 0.22, 0, 0.002, 0.016, 0);
      arm(1, base * 1.5, 0.11, 0.004, 0.002, 0.014, 0.08);
      return STING_DURATIONS_S[kind];
    }

    if (kind === 'waypoint-lock') {
      // Warm two-step ascending fifth confirmation.
      const f0 = noteHz(0, 1);
      const f1 = f0 * 1.4983; // pure fifth
      arm(0, f0, 0.2, 0, 0.005, 0.07, -0.1);
      arm(1, f0 * 2, 0.08, 0, 0.004, 0.045, -0.1);
      arm(2, f1, 0.22, 0.055, 0.006, 0.095, 0.12);
      arm(3, f1 * 2, 0.09, 0.055, 0.005, 0.06, 0.12);
      return STING_DURATIONS_S[kind];
    }

    if (kind === 'discovery') {
      // Ring-seeded 3-note arpeggiated bell bloom with gentle stereo spread.
      const f0 = noteHz(0, 1);
      const f1 = noteHz(2, 1);
      const f2 = noteHz(4, 1);
      const scale = 0.72 + 0.28 * intensity;
      arm(0, f0, 0.19 * scale, 0.0, 0.014, 0.58, -0.25, 2.2, 0.06);
      arm(1, f0 * 2.0, 0.07 * scale, 0.0, 0.01, 0.32, -0.18);
      arm(2, f1, 0.18 * scale, 0.14, 0.016, 0.62, 0.05, 2.6, 0.07);
      arm(3, f2, 0.2 * scale, 0.29, 0.018, 0.72, 0.28, 3.1, 0.08);
      arm(4, f2 * 2.0, 0.065 * scale, 0.29, 0.014, 0.38, 0.2);
      arm(5, noteHz(0, 0), 0.12 * scale, 0.06, 0.08, 0.78, 0.0, 1.4, 0.05);
      return STING_DURATIONS_S[kind];
    }

    if (kind === 'dawn') {
      // Slow luminous major-9th swell after a long ring night.
      const scale = 0.75 + 0.25 * intensity;
      arm(0, noteHz(0, 0), 0.17 * scale, 0.0, 0.42, 0.95, -0.15, 0.9, 0.07);
      arm(1, noteHz(4, 0), 0.15 * scale, 0.16, 0.46, 0.92, 0.15, 1.1, 0.07);
      arm(2, noteHz(1, 1), 0.13 * scale, 0.34, 0.5, 0.88, -0.28, 1.4, 0.08);
      arm(3, noteHz(2, 1), 0.13 * scale, 0.52, 0.52, 0.85, 0.28, 1.6, 0.08);
      arm(4, noteHz(4, 1), 0.08 * scale, 0.68, 0.48, 0.72, 0.0, 2.1, 0.06);
      return STING_DURATIONS_S[kind];
    }

    // 'arch-reveal': deep root + vast open-fifth shimmer on first high-ground arch view.
    const scale = 0.75 + 0.25 * intensity;
    const root = noteHz(0, -1);
    arm(0, root, 0.19 * scale, 0.0, 0.3, 0.95, 0.0, 0.7, 0.05);
    arm(1, root * 1.5, 0.16 * scale, 0.12, 0.35, 0.92, -0.22, 1.0, 0.06);
    arm(2, root * 2.0, 0.15 * scale, 0.22, 0.38, 0.88, 0.22, 1.2, 0.06);
    arm(3, root * 3.0, 0.12 * scale, 0.36, 0.42, 0.82, -0.32, 1.6, 0.08);
    arm(4, root * 4.0, 0.08 * scale, 0.48, 0.45, 0.72, 0.32, 2.0, 0.08);
    return STING_DURATIONS_S[kind];
  }

  /**
   * Renders `frames` stereo samples with zero allocations. Writes exact `0` when silent or muted.
   */
  render(
    outL: Float32Array,
    outR: Float32Array,
    frames: number,
    params: Readonly<Partial<StingParams>> = this.#params,
  ): void {
    if (
      !(outL instanceof Float32Array) ||
      !(outR instanceof Float32Array) ||
      !Number.isFinite(frames) ||
      frames <= 0
    ) {
      return;
    }
    const count = Math.min(Math.floor(frames), outL.length, outR.length);
    if (count <= 0) return;

    const p = sanitizeStingParams(params, this.#params);
    const catGain = this.#activeCategory === 'ui' ? p.uiGain : p.musicGain;
    if (!(catGain > 0)) {
      this.reset();
      outL.fill(0, 0, count);
      outR.fill(0, 0, count);
      return;
    }
    if (this.activePartials === 0) {
      outL.fill(0, 0, count);
      outR.fill(0, 0, count);
      return;
    }

    const wasm = this.#wasm;
    if (wasm !== null) {
      const monoFlag = p.mono ? 1 : 0;
      const wOutL = wasm.outL;
      const wOutR = wasm.outR;
      let offset = 0;
      while (offset < count) {
        if (offset > 0 && this.activePartials === 0) {
          outL.fill(0, offset, count);
          outR.fill(0, offset, count);
          return;
        }
        const remaining = count - offset;
        const chunk = Math.min(remaining, STING_WASM_CHUNK_FRAMES);
        wasm.renderBlock(chunk, catGain, monoFlag);
        if (chunk === 128) {
          outL.set(wasm.outL128, offset);
          outR.set(wasm.outR128, offset);
        } else if (chunk === 256) {
          outL.set(wasm.outL256, offset);
          outR.set(wasm.outR256, offset);
        } else if (chunk === STING_WASM_CHUNK_FRAMES) {
          outL.set(wOutL, offset);
          outR.set(wOutR, offset);
        } else {
          for (let i = 0; i < chunk; i++) {
            outL[offset + i] = wOutL[i] ?? 0;
            outR[offset + i] = wOutR[i] ?? 0;
          }
        }
        offset += chunk;
      }
      return;
    }

    this.#renderTsFallback(outL, outR, count, catGain, p.mono);
  }

  #renderTsFallback(
    outL: Float32Array,
    outR: Float32Array,
    count: number,
    catGain: number,
    mono: boolean,
  ): void {
    const active = this.#active;
    const delaySamples = this.#delaySamples;
    const elapsedSamples = this.#elapsedSamples;
    const attackSamples = this.#attackSamples;
    const releaseRate = this.#releaseRate;
    const phase = this.#phase;
    const phaseInc = this.#phaseInc;
    const ampArr = this.#amp;
    const panL = this.#panL;
    const panR = this.#panR;
    const shimmerPhase = this.#shimmerPhase;
    const shimmerInc = this.#shimmerInc;
    const shimmerDepth = this.#shimmerDepth;

    for (let i = 0; i < count; i++) {
      let sumL = 0;
      let sumR = 0;
      for (let k = 0; k < MAX_PARTIALS; k++) {
        if ((active[k] ?? 0) === 0) continue;
        const del = delaySamples[k] ?? 0;
        if (del > 0) {
          delaySamples[k] = del - 1;
          continue;
        }
        let elap = elapsedSamples[k] ?? 0;
        const att = attackSamples[k] ?? 1;
        let amp = ampArr[k] ?? 0;
        let env: number;
        if (elap < att) {
          // Raised-cosine click-free attack.
          const frac = elap / att;
          env = 0.5 - 0.5 * Math.cos(Math.PI * frac);
        } else {
          amp *= releaseRate[k] ?? 0.999;
          ampArr[k] = amp;
          env = 1;
        }
        elap++;
        elapsedSamples[k] = elap;

        let mod = 1;
        const sDep = shimmerDepth[k] ?? 0;
        if (sDep > 0) {
          let sPha = shimmerPhase[k] ?? 0;
          mod = 1 + sDep * Math.sin(sPha);
          sPha += shimmerInc[k] ?? 0;
          if (sPha >= TWO_PI) sPha -= TWO_PI;
          shimmerPhase[k] = sPha;
        }

        let pha = phase[k] ?? 0;
        const sample = Math.sin(pha) * amp * env * mod;
        pha += phaseInc[k] ?? 0;
        if (pha >= TWO_PI) pha -= TWO_PI;
        phase[k] = pha;

        sumL += sample * (panL[k] ?? 0);
        sumR += sample * (panR[k] ?? 0);

        if (elap >= att && amp < 1e-5) {
          active[k] = 0;
          ampArr[k] = 0;
        }
      }

      sumL *= catGain;
      sumR *= catGain;
      if (mono) {
        const m = 0.5 * (sumL + sumR);
        sumL = m;
        sumR = m;
      }
      sumL = softLimit(sumL);
      sumR = softLimit(sumR);
      outL[i] = Math.abs(sumL) < DENORMAL_FLOOR ? 0 : sumL;
      outR[i] = Math.abs(sumR) < DENORMAL_FLOOR ? 0 : sumR;
    }
  }
}

/**
 * Renders a full stereo PCM cue offline into two Float32Arrays (for Web Audio `AudioBuffer`
 * one-shot playback with zero idle background CPU).
 */
export function renderStingToBuffers(
  kind: StingKind,
  sampleRate: number,
  params?: Readonly<Partial<StingParams>> | null,
  opts?: StingTriggerOptions | null,
): { readonly left: Float32Array; readonly right: Float32Array; readonly sampleRate: number } {
  const sr = clampStingSampleRate(sampleRate);
  const safeOpts: StingTriggerOptions = opts && typeof opts === 'object' ? opts : {};
  const voice = new StingVoice(sr, safeOpts.seed);
  const durationS = voice.trigger(kind, safeOpts);
  if (!Number.isFinite(durationS) || durationS <= 0) {
    return { left: new Float32Array(0), right: new Float32Array(0), sampleRate: sr };
  }
  const totalFrames = Math.max(1, Math.round(durationS * sr));
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);
  const sanitized = sanitizeStingParams(params ?? {}, emptyStingParams());
  voice.render(left, right, totalFrames, sanitized);
  return { left, right, sampleRate: sr };
}
