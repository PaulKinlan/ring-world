// Shared zero-allocation DSP utilities for `@arcward/audio` soundscape modules.

export const TWO_PI = Math.PI * 2;
export const DENORMAL_FLOOR = 1e-20;

/** Clamps `value` into `[min, max]`, returning `fallback` when `value` is non-finite. */
export function clampFinite(
  value: number | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** Clamps to `[0, 1]`; `NaN` or negative inputs collapse to `0`. */
export function clamp01(value: number): number {
  if (!(value > 0)) return 0;
  return Math.min(value, 1);
}

/** Validates an audio sample rate, falling back to `48_000` Hz for non-finite or non-positive values. */
export function safeSampleRate(sampleRate: number): number {
  return Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48_000;
}

/** Zeros subnormal/denormal magnitudes to prevent FPU slowdowns in feedback delay loops and filters. */
export function flushDenormal(x: number): number {
  return Number.isFinite(x) && (x > DENORMAL_FLOOR || x < -DENORMAL_FLOOR) ? x : 0;
}

/** Computes constant-power stereo panning gains `(left, right)` into `out[offset, offset + 1]`. */
export function writeConstantPowerPan(
  pan: number,
  mono: boolean,
  out: Float32Array,
  offset: number,
): void {
  const p = mono ? 0 : clampFinite(pan, -1, 1, 0);
  const angle = (p + 1) * 0.25 * Math.PI;
  const l = Math.cos(angle);
  const r = Math.sin(angle);
  out[offset] = l < 1e-7 ? 0 : l;
  out[offset + 1] = r < 1e-7 ? 0 : r;
}

/** Deterministic allocation-free xorshift32 PRNG producing `[-1, 1)` or `[0, 1)` samples. */
export class XorShift32 {
  rng: number;

  constructor(seed: number) {
    this.rng = seed >>> 0 || 1;
  }

  next(): number {
    let x = this.rng;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rng = x >>> 0;
    return this.rng / 2147483648 - 1;
  }

  nextUnit(): number {
    this.next();
    return this.rng / 4294967296;
  }
}

/** Pre-allocated Zavalishin TPT state-variable filter supporting simultaneous LP and BP taps. */
export class TptSvf {
  ic1 = 0;
  ic2 = 0;
  a1 = 0;
  a2 = 0;
  a3 = 0;

  set(cutoffHz: number, q: number, sampleRate: number): void {
    const sr = safeSampleRate(sampleRate);
    const maxFc = sr * 0.45;
    const minFc = Math.min(20, maxFc);
    const fc = clampFinite(cutoffHz, minFc, maxFc, Math.min(1000, maxFc));
    const safeQ = clampFinite(q, 0.5, 40, Math.SQRT1_2);
    const g = Math.tan((Math.PI * fc) / sr);
    const a1 = 1 / (1 + g * (g + 1 / safeQ));
    this.a1 = a1;
    this.a2 = g * a1;
    this.a3 = g * this.a2;
  }

  /** Evaluates bandpass output for one input sample (allocation-free). */
  stepBand(input: number): number {
    const x = Number.isFinite(input) ? input : 0;
    const v3 = x - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    if (!Number.isFinite(v1) || !Number.isFinite(v2)) {
      this.ic1 = 0;
      this.ic2 = 0;
      return 0;
    }
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    return v1;
  }

  /** Evaluates lowpass output for one input sample (allocation-free). */
  stepLow(input: number): number {
    const x = Number.isFinite(input) ? input : 0;
    const v3 = x - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    if (!Number.isFinite(v1) || !Number.isFinite(v2)) {
      this.ic1 = 0;
      this.ic2 = 0;
      return 0;
    }
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    return v2;
  }

  flush(): void {
    this.ic1 = flushDenormal(this.ic1);
    this.ic2 = flushDenormal(this.ic2);
  }

  reset(): void {
    this.ic1 = 0;
    this.ic2 = 0;
  }
}
