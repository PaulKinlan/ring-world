// Where rivers cross province borders, decided at ring scale (design 35, "Province borders
// are fixed first, never blended"). A crossing is a pure function of the ring and the two
// province ids: both provinces compute it from the same canonical pair, bit for bit.
import { floorMod } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { type RingContext, SEA_LEVEL_M } from '../../context/ring-context.ts';
import {
  coarseHeightAtUnits,
  crossingPointUnits,
  outflowDischarge,
  outflowEphemeral,
  provinceNode,
  unitS,
  unitU,
} from './province.ts';

/**
 * Margin, as a share of the height step between the two provinces, that keeps a crossing's
 * bed strictly between their representative heights. Every province's inflows then sit above
 * its representative height and its outflow below it, so heights fall along every path
 * through the province graph without either side looking further than the pair.
 */
export const CROSSING_MARGIN = 0.05;

export interface Crossing {
  /** Province the river leaves. */
  readonly from: number;
  /** Province the river enters. */
  readonly to: number;
  /** Position along the ring, metres, wrapped into `[0, circumference)`. */
  readonly sM: number;
  /** Position across the ring, metres from the centre line. */
  readonly uM: number;
  /** Bed height at the border, metres above the datum. */
  readonly heightM: number;
  /** Ring-scale discharge through the crossing, m³/s. */
  readonly dischargeM3s: number;
  /** Whether the crossing river is dry most of the time (carries < 50% perennial water). */
  readonly ephemeral: boolean;
}

/**
 * The crossing where the river of `from` leaves into `to`, or null when `from` does not
 * drain into `to`. Symmetric: `crossingBetween(ctx, a, b)` equals `crossingBetween(ctx, b, a)`.
 */
export function crossingBetween(ctx: RingContext, idA: number, idB: number): Crossing | null {
  if (!ctx?.spec || !Number.isInteger(idA) || idA < 0 || !Number.isInteger(idB) || idB < 0) {
    return null;
  }
  const circ = ctx.spec.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return null;
  const a = provinceNode(ctx, idA);
  const b = provinceNode(ctx, idB);
  let from: number;
  let to: number;
  if (a.down === idB) {
    from = idA;
    to = idB;
  } else if (b.down === idA) {
    from = idB;
    to = idA;
  } else {
    return null;
  }
  const up = provinceNode(ctx, from);
  const dn = provinceNode(ctx, to);
  const p = crossingPointUnits(ctx, from, to);
  if (!p) return null;
  // The ground at the border (builder layout and rim, no local terrain), kept inside the
  // pair's height interval.
  const dnFloor = Math.max(dn.repM, SEA_LEVEL_M);
  const step = Math.max(0, up.repM - dnFloor);
  const lo = (dn.sea ? SEA_LEVEL_M : dn.repM) + CROSSING_MARGIN * step;
  const hi = up.repM - CROSSING_MARGIN * step;
  const minH = Math.min(lo, hi);
  const maxH = Math.max(lo, hi);
  const rawH = coarseHeightAtUnits(ctx, p.x, p.y);
  const heightM = Number.isFinite(rawH) ? clamp(rawH, minH, maxH) : minH;
  const sM = floorMod(p.x * unitS(ctx), circ);
  return {
    from,
    to,
    sM,
    uM: p.y * unitU(ctx),
    heightM,
    dischargeM3s: outflowDischarge(ctx, from),
    ephemeral: outflowEphemeral(ctx, from),
  };
}

/** The crossings of one province: rivers flowing in (sorted by source id) and the one out. */
export function provinceCrossings(
  ctx: RingContext,
  id: number,
): { inflows: Crossing[]; outflow: Crossing | null } {
  if (!ctx?.spec || !Number.isInteger(id) || id < 0) {
    return { inflows: [], outflow: null };
  }
  const node = provinceNode(ctx, id);
  const inflows: Crossing[] = [];
  for (const nb of node.neighbours) {
    if (provinceNode(ctx, nb).down !== id) continue;
    const c = crossingBetween(ctx, nb, id);
    if (c) inflows.push(c);
  }
  const outflow = node.down >= 0 ? crossingBetween(ctx, id, node.down) : null;
  return { inflows, outflow };
}
