// Shared zero-allocation finite/positive input sanitizers for @arcward/light (#826).

import type { RingSpec } from '@arcward/core';
import { dhypot, dsqrt } from '@arcward/detmath';
import { MIN_ALPHA_RAD } from './constants.ts';
import {
  isPlainRecord,
  safeDayFrac,
  safeFinite,
  safeFract,
  safeNonNeg,
  safePositive,
  safeRatio,
} from './guard.ts';

export { isPlainRecord, safeDayFrac, safeFinite, safeFract, safeNonNeg, safePositive, safeRatio };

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
