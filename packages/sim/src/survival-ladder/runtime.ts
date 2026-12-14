// Per-World state for the survival ladder (#5966): the rung reached (latched, never falls),
// when each rung was reached, illness, and the transit stations repaired with a kit.
import type { RingSpec } from '@arcward/core';
import { ringNowS } from '../clock/public.ts';
import type { World } from '../core/types.ts';
import { getExistingCampRuntime } from '../survival-camps/runtime.ts';

export interface LadderRuntime {
  /** Highest rung reached, `0` before the first evaluation while survival is on. */
  reached: number;
  /** Minutes in survival when rung `i` was reached (index 1..6), NaN while not reached. */
  readonly reachedAtMin: Float64Array;
  /** Fallback survival start (s) when no camp runtime has one yet. */
  startS: number | null;
  illUntilS: number;
  illSeverity: 0 | 1 | 2;
  arrivalGranted: boolean;
  everRepaired: boolean;
  stationsRing: RingSpec | null;
  readonly stations: Set<string>;
}

const runtimes = new WeakMap<World, LadderRuntime>();

export function getLadderRuntime(world: World): LadderRuntime {
  let rt = runtimes.get(world);
  if (!rt) {
    rt = {
      reached: 0,
      reachedAtMin: new Float64Array(7).fill(Number.NaN),
      startS: null,
      illUntilS: 0,
      illSeverity: 0,
      arrivalGranted: false,
      everRepaired: false,
      stationsRing: world.ring,
      stations: new Set(),
    };
    runtimes.set(world, rt);
  }
  return rt;
}

/** Repaired stations belong to a ring, like the relay state in `transit/relay.ts`. */
export function repairedStations(world: World, rt: LadderRuntime): Set<string> {
  if (rt.stationsRing !== world.ring) {
    rt.stationsRing = world.ring;
    rt.stations.clear();
  }
  return rt.stations;
}

export function ladderNowS(world: World): number {
  const t = ringNowS(world.clock);
  return Number.isFinite(t) ? t : 0;
}

/**
 * Minutes in survival, on the same clock as `survival.camp_made` (camp runtime start and active
 * time), or from this module's own start when no camp runtime exists yet.
 */
export function minutesInSurvival(world: World, rt: LadderRuntime): number {
  const now = ladderNowS(world);
  const camp = getExistingCampRuntime(world);
  let elapsedS: number;
  if (camp && camp.survivalStartS !== null) {
    elapsedS = Math.max(camp.accumulatedActiveS, now - camp.survivalStartS);
  } else {
    if (rt.startS === null) rt.startS = now;
    elapsedS = now - rt.startS;
  }
  return Math.round((Math.max(0, elapsedS) / 60) * 100) / 100;
}
