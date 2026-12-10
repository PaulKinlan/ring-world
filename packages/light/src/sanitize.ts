// Shared zero-allocation finite/positive input sanitizers for @arcward/light (#826).

import type { RingSpec } from '@arcward/core';
import { dhypot, dsqrt, fract } from '@arcward/detmath';
import { MIN_ALPHA_RAD, TWO_PI } from './constants.ts';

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

/** Computes finite `num / den` (`> 0` denominator), returning `fallback` on overflow (`±Infinity`). */
export function safeRatio(num: number, den: number, fallback = 0): number {
  const ratio = num / den;
  return Number.isFinite(ratio) ? ratio : fallback;
}

/** Computes `num / den` guaranteed finite after float32 uniform packing (`Math.fround`). */
export function safeF32Ratio(num: number, den: number, fallback = 0): number {
  const ratio = num / den;
  return Number.isFinite(Math.fround(ratio)) ? ratio : fallback;
}

/** Computes `(0.5 * widthM) / radiusM` safely for float32 GPU uniforms across degenerate inputs. */
export function safeHalfWidthOverR(spec: RingSpec): number {
  return safeF32Ratio(0.5 * safeNonNeg(spec.widthM), safeRadiusM(spec.radiusM), 0);
}

/**
 * Normalizes `(vx, -u / radiusM, vz)` into `out` without allocating or collapsing to `[0, 0, 0]`
 * when `(u / radiusM)^2` overflows float64. Keeps fast `dsqrt` bits for `|u / radiusM| <= 1e100`.
 */
export function writeLocalSunDir(
  vx: number,
  u: number,
  radiusM: number,
  vz: number,
  out: [number, number, number],
): void {
  const safeVx = safeFinite(vx, 0);
  const safeVz = safeFinite(vz, 0);
  const uOverR = safeFinite(u, 0) / safeRadiusM(radiusM);
  if (!Number.isFinite(uOverR)) {
    out[0] = 0;
    out[1] = uOverR > 0 ? -1 : 1;
    out[2] = 0;
    return;
  }
  const vy = -uOverR;
  const len =
    Math.abs(uOverR) > 1e100
      ? dhypot(vy, dhypot(safeVx, safeVz))
      : dsqrt(Math.max(1e-12, safeVx * safeVx + vy * vy + safeVz * safeVz));
  const invLen = 1 / len;
  out[0] = safeVx === 0 ? 0 : safeVx * invLen + 0;
  out[1] = vy * invLen + 0;
  out[2] = safeVz === 0 ? 0 : safeVz * invLen + 0;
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
