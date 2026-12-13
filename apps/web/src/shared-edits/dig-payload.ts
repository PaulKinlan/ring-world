import type { RingPos } from '@arcward/core';
import type { DigEditPayload } from './types.ts';

/** Allowed dig brush radius bounds in metres, matching the collector validator. */
export const SHARED_EDIT_MIN_DIG_RADIUS_M = 0.2;
export const SHARED_EDIT_MAX_DIG_RADIUS_M = 3.0;

/** Match the collector's precision, including canonical positive zero for negative heights. */
function roundThousandths(n: number): number {
  const rounded = Math.round(n * 1_000) / 1_000;
  return rounded === 0 ? 0 : rounded;
}

export function validateDigPayload(
  pos: RingPos,
  radiusM: unknown,
  strength: unknown,
  targetHM: unknown,
): { ok: true; value: DigEditPayload } | { ok: false; error: string } {
  if (
    typeof radiusM !== 'number' ||
    !Number.isFinite(radiusM) ||
    radiusM < SHARED_EDIT_MIN_DIG_RADIUS_M ||
    radiusM > SHARED_EDIT_MAX_DIG_RADIUS_M
  ) {
    return {
      ok: false,
      error: `dig radius must be between ${SHARED_EDIT_MIN_DIG_RADIUS_M} and ${SHARED_EDIT_MAX_DIG_RADIUS_M} m`,
    };
  }
  if (
    typeof strength !== 'number' ||
    !Number.isFinite(strength) ||
    strength < 0.05 ||
    strength > 1
  ) {
    return { ok: false, error: 'dig strength must be within [0.05, 1.0]' };
  }
  if (
    targetHM !== undefined &&
    (typeof targetHM !== 'number' || !Number.isFinite(targetHM) || Math.abs(targetHM) > 1e7)
  ) {
    return { ok: false, error: 'dig targetHM must be a finite number within ±1e7 m' };
  }
  return {
    ok: true,
    value: {
      pos,
      radiusM: roundThousandths(radiusM),
      strength: roundThousandths(strength),
      ...(targetHM !== undefined ? { targetHM: roundThousandths(targetHM) } : {}),
    },
  };
}
