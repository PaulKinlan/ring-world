// Zero-allocation procedural synthesizer for UI cues and ring-seeded earned-moment stings
// (`docs/design/25-audio.md`, #1263), backed by shared `dsp-wasm/modal-simd`.
import {
  MODAL_ARR_ACTIVE,
  MODAL_F32_CEIL,
  MODAL_F32_KNEE,
  MODAL_F32_MASTER_ALPHA,
  MODAL_F32_MASTER_ENV,
  MODAL_F32_MASTER_TGT,
  MODAL_I32_MONO,
  MODAL_I32_QUAD_COUNT,
  type ModalSimdInstance,
} from '../dsp-wasm/modal-simd/index.ts';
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
  createStingTsInstance,
  createStingWasmInstance,
  MAX_STING_PARTIALS,
  STING_WASM_CHUNK_FRAMES,
} from './wasm/index.ts';

const TWO_PI = Math.PI * 2;
const MAX_PARTIALS = MAX_STING_PARTIALS;
const MIN_STING_SAMPLE_RATE = 8_000;
const MAX_STING_SAMPLE_RATE = 192_000;

function clampStingSampleRate(sr: number): number {
  const safe = safeSampleRate(sr);
  return Math.max(MIN_STING_SAMPLE_RATE, Math.min(MAX_STING_SAMPLE_RATE, safe));
}

export class StingVoice {
  readonly #sr: number;
  readonly #kernel: ModalSimdInstance;
  readonly #params: StingParams;
  #activeCategory: 'ui' | 'music' = 'ui';
  #seed: number;

  constructor(sampleRate: number, seed: bigint | number = 0x9e37_79b9) {
    this.#sr = clampStingSampleRate(sampleRate);
    this.#seed = ringPaletteFromSeed(seed).seed;
    this.#params = emptyStingParams();
    this.#kernel = createStingWasmInstance() ?? createStingTsInstance();
    this.#configureKernel();
  }

  #configureKernel(): void {
    const k = this.#kernel;
    k.i32[MODAL_I32_QUAD_COUNT] = 2;
    k.f32[MODAL_F32_KNEE] = 0.42;
    k.f32[MODAL_F32_CEIL] = 0.5;
    k.f32[MODAL_F32_MASTER_ALPHA] = 1;
  }

  get sampleRate(): number {
    return this.#sr;
  }

  get usingWasm(): boolean {
    return this.#kernel.usingWasm;
  }

  get activePartials(): number {
    let n = 0;
    const i32 = this.#kernel.i32;
    for (let i = 0; i < MAX_PARTIALS; i++) {
      if ((i32[MODAL_ARR_ACTIVE + i] ?? 0) !== 0) n++;
    }
    return n;
  }

  setSeed(seed: bigint | number): void {
    this.#seed = ringPaletteFromSeed(seed).seed;
  }

  reset(): void {
    this.#kernel.reset();
    this.#configureKernel();
  }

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
    const k = this.#kernel;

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
      k.setSlot(idx, {
        active: true,
        delaySamples: Math.max(0, Math.round(delayS * this.#sr)),
        elapsedSamples: 0,
        attackSamples: Math.max(1, Math.round(attackS * this.#sr)),
        phaseTurns: 0,
        phaseIncTurns: clampedHz / this.#sr,
        sweepMul: 1,
        env: amp,
        decayMul: Math.exp(-1 / Math.max(1, tauS * this.#sr)),
        targetAmp: -1,
        panL: Math.cos(panAngle),
        panR: Math.sin(panAngle),
        shimmerPhaseTurns: (idx * 1.1) / TWO_PI,
        shimmerIncTurns: shimmerHz / this.#sr,
        shimmerDepth,
      });
    };

    const noteHz = (degree: number, octave = 0): number => {
      const semi = palette.intervals[degree % palette.intervals.length] ?? 0;
      return palette.rootHz * 2 ** ((semi + octave * 12) / 12);
    };

    if (kind === 'ui-click') {
      const base = 1150 + intensity * 260;
      arm(0, base, 0.24, 0, 0.0012, 0.0045, 0);
      arm(1, base * 2.38, 0.14, 0, 0.0008, 0.0025, 0);
      return STING_DURATIONS_S[kind];
    }
    if (kind === 'survey-tick') {
      const base = 660 + intensity * 440;
      arm(0, base, 0.22, 0, 0.002, 0.016, 0);
      arm(1, base * 1.5, 0.11, 0.004, 0.002, 0.014, 0.08);
      return STING_DURATIONS_S[kind];
    }
    if (kind === 'waypoint-lock') {
      const f0 = noteHz(0, 1);
      const f1 = f0 * 1.4983;
      arm(0, f0, 0.2, 0, 0.005, 0.07, -0.1);
      arm(1, f0 * 2, 0.08, 0, 0.004, 0.045, -0.1);
      arm(2, f1, 0.22, 0.055, 0.006, 0.095, 0.12);
      arm(3, f1 * 2, 0.09, 0.055, 0.005, 0.06, 0.12);
      return STING_DURATIONS_S[kind];
    }
    if (kind === 'discovery') {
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
      const scale = 0.75 + 0.25 * intensity;
      arm(0, noteHz(0, 0), 0.17 * scale, 0.0, 0.42, 0.95, -0.15, 0.9, 0.07);
      arm(1, noteHz(4, 0), 0.15 * scale, 0.16, 0.46, 0.92, 0.15, 1.1, 0.07);
      arm(2, noteHz(1, 1), 0.13 * scale, 0.34, 0.5, 0.88, -0.28, 1.4, 0.08);
      arm(3, noteHz(2, 1), 0.13 * scale, 0.52, 0.52, 0.85, 0.28, 1.6, 0.08);
      arm(4, noteHz(4, 1), 0.08 * scale, 0.68, 0.48, 0.72, 0.0, 2.1, 0.06);
      return STING_DURATIONS_S[kind];
    }
    const scale = 0.75 + 0.25 * intensity;
    const root = noteHz(0, -1);
    arm(0, root, 0.19 * scale, 0.0, 0.3, 0.95, 0.0, 0.7, 0.05);
    arm(1, root * 1.5, 0.16 * scale, 0.12, 0.35, 0.92, -0.22, 1.0, 0.06);
    arm(2, root * 2.0, 0.15 * scale, 0.22, 0.38, 0.88, 0.22, 1.2, 0.06);
    arm(3, root * 3.0, 0.12 * scale, 0.36, 0.42, 0.82, -0.32, 1.6, 0.08);
    arm(4, root * 4.0, 0.08 * scale, 0.48, 0.45, 0.72, 0.32, 2.0, 0.08);
    return STING_DURATIONS_S[kind];
  }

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

    const k = this.#kernel;
    k.i32[MODAL_I32_MONO] = p.mono ? 1 : 0;
    k.f32[MODAL_F32_MASTER_ENV] = catGain;
    k.f32[MODAL_F32_MASTER_TGT] = catGain;
    k.f32[MODAL_F32_MASTER_ALPHA] = 1;

    let offset = 0;
    while (offset < count) {
      if (offset > 0 && this.activePartials === 0) {
        outL.fill(0, offset, count);
        outR.fill(0, offset, count);
        return;
      }
      const remaining = count - offset;
      const chunk = Math.min(remaining, STING_WASM_CHUNK_FRAMES);
      k.renderBlock(chunk);
      if (chunk === 128) {
        outL.set(k.outL128, offset);
        outR.set(k.outR128, offset);
      } else {
        outL.set(k.outL.subarray(0, chunk), offset);
        outR.set(k.outR.subarray(0, chunk), offset);
      }
      offset += chunk;
    }
  }
}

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
