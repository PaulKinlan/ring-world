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

const TWO_PI = Math.PI * 2;
const MAX_PARTIALS = 6;
const DENORMAL_FLOOR = 1e-20;
const PEAK_CEILING = 0.5;

interface PartialSlot {
  active: boolean;
  delaySamples: number;
  elapsedSamples: number;
  attackSamples: number;
  releaseRate: number;
  phase: number;
  phaseInc: number;
  amp: number;
  panL: number;
  panR: number;
  shimmerPhase: number;
  shimmerInc: number;
  shimmerDepth: number;
}

function makePartialSlot(): PartialSlot {
  return {
    active: false,
    delaySamples: 0,
    elapsedSamples: 0,
    attackSamples: 1,
    releaseRate: 0.999,
    phase: 0,
    phaseInc: 0,
    amp: 0,
    panL: Math.SQRT1_2,
    panR: Math.SQRT1_2,
    shimmerPhase: 0,
    shimmerInc: 0,
    shimmerDepth: 0,
  };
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
  readonly #partials: PartialSlot[];
  readonly #params: StingParams;
  #activeCategory: 'ui' | 'music' = 'ui';
  #seed: number;

  constructor(sampleRate: number, seed: bigint | number = 0x9e37_79b9) {
    this.#sr = safeSampleRate(sampleRate);
    this.#seed = ringPaletteFromSeed(seed).seed;
    this.#params = emptyStingParams();
    this.#partials = [];
    for (let i = 0; i < MAX_PARTIALS; i++) {
      this.#partials.push(makePartialSlot());
    }
  }

  get sampleRate(): number {
    return this.#sr;
  }

  get activePartials(): number {
    let n = 0;
    for (let i = 0; i < MAX_PARTIALS; i++) {
      if (this.#partials[i]?.active) n++;
    }
    return n;
  }

  setSeed(seed: bigint | number): void {
    this.#seed = ringPaletteFromSeed(seed).seed;
  }

  reset(): void {
    for (let i = 0; i < MAX_PARTIALS; i++) {
      const p = this.#partials[i];
      if (!p) continue;
      p.active = false;
      p.amp = 0;
      p.phase = 0;
      p.shimmerPhase = 0;
    }
  }

  /**
   * Arms a procedural cue into the fixed 6-partial slot pool with zero heap allocations.
   */
  trigger(kind: StingKind, opts: StingTriggerOptions = {}): number {
    this.reset();
    if (!isStingKind(kind)) return 0;
    this.#activeCategory = stingCategory(kind);
    const seed = opts.seed !== undefined ? opts.seed : this.#seed;
    const palette = ringPaletteFromSeed(seed);
    const pan = clampFinite(opts.pan, -1, 1, 0);
    const intensity = sanitizeIntensity(opts.intensity, 0.7);
    const nyquist = this.#sr * 0.44;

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
      const slot = this.#partials[idx];
      if (!slot) return;
      const clampedHz = Math.min(nyquist, Math.max(40, freqHz));
      const panAngle = (clampFinite(pan + panOffset, -1, 1, 0) + 1) * (Math.PI * 0.25);
      const gL = Math.cos(panAngle);
      const gR = Math.sin(panAngle);
      slot.active = true;
      slot.delaySamples = Math.max(0, Math.round(delayS * this.#sr));
      slot.elapsedSamples = 0;
      slot.attackSamples = Math.max(1, Math.round(attackS * this.#sr));
      slot.releaseRate = Math.exp(-1 / Math.max(1, tauS * this.#sr));
      slot.phase = 0;
      slot.phaseInc = (TWO_PI * clampedHz) / this.#sr;
      slot.amp = amp;
      slot.panL = gL;
      slot.panR = gR;
      slot.shimmerPhase = idx * 1.1;
      slot.shimmerInc = (TWO_PI * shimmerHz) / this.#sr;
      slot.shimmerDepth = shimmerDepth;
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
    if (!Number.isFinite(frames) || frames <= 0) return;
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

    const mono = p.mono;
    for (let i = 0; i < count; i++) {
      let sumL = 0;
      let sumR = 0;
      for (let k = 0; k < MAX_PARTIALS; k++) {
        const s = this.#partials[k];
        if (!s?.active) continue;
        if (s.delaySamples > 0) {
          s.delaySamples--;
          continue;
        }
        let env: number;
        if (s.elapsedSamples < s.attackSamples) {
          // Raised-cosine click-free attack.
          const frac = s.elapsedSamples / s.attackSamples;
          env = 0.5 - 0.5 * Math.cos(Math.PI * frac);
        } else {
          s.amp *= s.releaseRate;
          env = 1;
        }
        s.elapsedSamples++;

        let mod = 1;
        if (s.shimmerDepth > 0) {
          mod = 1 + s.shimmerDepth * Math.sin(s.shimmerPhase);
          s.shimmerPhase += s.shimmerInc;
          if (s.shimmerPhase >= TWO_PI) s.shimmerPhase -= TWO_PI;
        }

        const sample = Math.sin(s.phase) * s.amp * env * mod;
        s.phase += s.phaseInc;
        if (s.phase >= TWO_PI) s.phase -= TWO_PI;

        sumL += sample * s.panL;
        sumR += sample * s.panR;

        if (s.elapsedSamples >= s.attackSamples && s.amp < 1e-5) {
          s.active = false;
          s.amp = 0;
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
  params: Readonly<Partial<StingParams>> = {},
  opts: StingTriggerOptions = {},
): { readonly left: Float32Array; readonly right: Float32Array; readonly sampleRate: number } {
  const sr = safeSampleRate(sampleRate);
  const voice = new StingVoice(sr, opts.seed);
  const durationS = voice.trigger(kind, opts);
  if (!Number.isFinite(durationS) || durationS <= 0) {
    return { left: new Float32Array(0), right: new Float32Array(0), sampleRate: sr };
  }
  const totalFrames = Math.max(1, Math.round(durationS * sr));
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);
  const sanitized = sanitizeStingParams(params, emptyStingParams());
  const BLOCK = 256;
  const tmpL = new Float32Array(BLOCK);
  const tmpR = new Float32Array(BLOCK);
  for (let offset = 0; offset < totalFrames; offset += BLOCK) {
    const n = Math.min(BLOCK, totalFrames - offset);
    voice.render(tmpL, tmpR, n, sanitized);
    left.set(n === BLOCK ? tmpL : tmpL.subarray(0, n), offset);
    right.set(n === BLOCK ? tmpR : tmpR.subarray(0, n), offset);
  }
  return { left, right, sampleRate: sr };
}
