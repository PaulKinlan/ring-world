// Minimal shared finite and object guards for @arcward/light clock and sanitizers (#826).

import { fract } from '@arcward/detmath';
import { TWO_PI } from './constants.ts';

/** Returns true for non-null, non-array plain objects. */
export function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** Returns `value` if finite, otherwise `fallback`. */
export function safeFinite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

/** Returns `value` if finite and strictly positive, otherwise `fallback`. */
export function safePositive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Returns `value` clamped to `[0, +Infinity)` if finite, otherwise `0`. */
export function safeNonNeg(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** Computes finite `num / den` (`> 0` denominator), returning `fallback` on overflow (`±Infinity`). */
export function safeRatio(num: number, den: number, fallback = 0): number {
  const ratio = num / den;
  return Number.isFinite(ratio) ? ratio : fallback;
}

/** Wraps `x` into `[0, 1)` when finite; returns `0` for `NaN`/`±Infinity`. */
export function safeFract(x: number): number {
  return Number.isFinite(x) ? fract(x) : 0;
}

/** Computes fractional cycle phase `fract(timeS / dayLengthS + phaseRad / 2pi)` safely. */
export function safeDayFrac(timeS: number, dayLengthS: number, phaseRad: number): number {
  const t = safeFinite(timeS, 0);
  const phase = safeFinite(phaseRad, 0);
  if (Number.isFinite(dayLengthS) && dayLengthS > 0) {
    return safeFract(t / dayLengthS + phase / TWO_PI);
  }
  return safeFract(phase / TWO_PI);
}
