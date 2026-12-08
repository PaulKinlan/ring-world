// Shared zero-allocation finite/positive input sanitizers for @arcward/light (#826).

import type { RingSpec } from '@arcward/core';
import { fract } from '@arcward/detmath';
import { MIN_ALPHA_RAD, TWO_PI } from './constants.ts';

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

/** Sanitizes `star.angularRadiusRad` so smoothstep edges never collapse or propagate NaN. */
export function safeAlphaRad(angularRadiusRad: number): number {
  return Number.isFinite(angularRadiusRad)
    ? Math.max(angularRadiusRad, MIN_ALPHA_RAD)
    : MIN_ALPHA_RAD;
}

/** Sanitizes ring radius (`> 0`), falling back to `1` m when non-finite or non-positive. */
export function safeRadiusM(radiusM: number): number {
  return safePositive(radiusM, 1);
}

/** Computes `(0.5 * widthM) / radiusM` safely across degenerate or non-finite inputs. */
export function safeHalfWidthOverR(spec: RingSpec): number {
  const halfW = 0.5 * safeNonNeg(spec.widthM);
  const ratio = halfW / safeRadiusM(spec.radiusM);
  return Number.isFinite(ratio) ? ratio : 0;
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
