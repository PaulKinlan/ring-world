// Pure time-to-dawn query for the stop-at-camp prompt (design 75, #5962).
import { absS, floorMod, type RingPos, type RingSpec } from '@arcward/core';
import { dayFractionAt, dayLengthS } from '@arcward/light';
import { DAWN_DAY_FRACTION } from './types.ts';

function isValidPos(pos: Readonly<RingPos> | null | undefined): pos is Readonly<RingPos> {
  return (
    pos != null &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Computes simulated seconds remaining from `nowS` until the next local dawn (`0.25` day
 * fraction by default) at `pos` on `spec` across squares, orbital, and artificial light schemes.
 */
export function timeToDawnS(
  spec: RingSpec,
  nowS: number,
  pos: Readonly<RingPos>,
  dawnFraction = DAWN_DAY_FRACTION,
): number {
  if (!spec || typeof spec !== 'object' || !isValidPos(pos)) return 0;
  const dayS = dayLengthS(spec);
  if (!Number.isFinite(dayS) || dayS <= 0) return 0;
  const safeNow = Number.isFinite(nowS) ? nowS : 0;
  const posAbsS = absS(pos);
  if (!Number.isFinite(posAbsS)) return 0;
  const curFrac = dayFractionAt(spec, posAbsS, safeNow);
  if (!Number.isFinite(curFrac)) return 0;
  const targetFrac = floorMod(Number.isFinite(dawnFraction) ? dawnFraction : DAWN_DAY_FRACTION, 1);
  let deltaFrac = floorMod(targetFrac - curFrac, 1);
  if (deltaFrac > 1 - 1e-12) {
    deltaFrac = 0;
  }
  const result = deltaFrac * dayS;
  return Number.isFinite(result) && result >= 0 ? result : 0;
}
