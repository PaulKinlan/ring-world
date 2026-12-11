// Where a journey's herd is at any time (idea G8, design 58). Needs only the journey: the sim
// and the page ask this every frame without a ring context.
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { dsin } from '@arcward/detmath';
import type { Journey, JourneyHerd, JourneyStage } from './types.ts';

/** How far the animals range around the herd's centre while gathered at a stage, metres. */
export const HERD_GATHERED_SPREAD_M = 250;
/** The most the herd strings out, halfway between two stages, metres. */
export const HERD_TRAVEL_SPREAD_M = 900;

function assertJourney(journey: Journey, who: string): void {
  if (
    !journey ||
    typeof journey !== 'object' ||
    !Array.isArray(journey.stages) ||
    journey.stages.length === 0 ||
    !(journey.circumferenceM > 0)
  ) {
    throw new RangeError(`${who}: not a journey`);
  }
}

/** The stage whose window holds `timeS`, or -1. */
export function journeyStageAt(journey: Journey, timeS: number): number {
  assertJourney(journey, 'journeyStageAt');
  if (!Number.isFinite(timeS)) return -1;
  for (const stage of journey.stages) {
    if (timeS >= stage.startS && timeS <= stage.endS) return stage.index;
  }
  return -1;
}

function at(stage: JourneyStage): JourneyHerd {
  const { ts0, s, u, h } = stage.pos;
  return { pos: { ts0, s, u, h }, spreadM: HERD_GATHERED_SPREAD_M, stageIndex: stage.index };
}

/**
 * Where the herd is at ring time `timeS`: at a stage for the whole of that stage's window, and
 * walking straight to the next one in between. Before the journey's year it waits at the first
 * stage; after it, it stays at the last. Pure.
 */
export function herdAt(journey: Journey, timeS: number): JourneyHerd {
  assertJourney(journey, 'herdAt');
  const stages = journey.stages;
  const first = stages[0] as JourneyStage;
  const last = stages[stages.length - 1] as JourneyStage;
  if (!Number.isFinite(timeS) || timeS <= first.endS) return at(first);
  if (timeS >= last.startS) return at(last);
  for (let i = 1; i < stages.length; i++) {
    const a = stages[i - 1] as JourneyStage;
    const b = stages[i] as JourneyStage;
    if (timeS > b.endS) continue;
    if (timeS >= b.startS) return at(b);
    const gap = b.startS - a.endS;
    const f = gap > 0 ? (timeS - a.endS) / gap : 1;
    const C = journey.circumferenceM;
    const along = a.pos.ts0 * TILE_BASE_M + a.pos.s + deltaPosS(a.pos, b.pos, C) * f;
    const wrapped = floorMod(along, C);
    let ts0 = Math.floor(wrapped / TILE_BASE_M);
    let s = wrapped - ts0 * TILE_BASE_M;
    if (s < 0) s = 0;
    if (s >= TILE_BASE_M) {
      s = 0;
      ts0 += 1;
    }
    if (ts0 * TILE_BASE_M >= C) ts0 = 0;
    const pos: RingPos = {
      ts0,
      s,
      u: a.pos.u + (b.pos.u - a.pos.u) * f,
      h: a.pos.h + (b.pos.h - a.pos.h) * f,
    };
    const strung = dsin(Math.PI * Math.min(1, Math.max(0, f)));
    return {
      pos,
      spreadM: HERD_GATHERED_SPREAD_M + (HERD_TRAVEL_SPREAD_M - HERD_GATHERED_SPREAD_M) * strung,
      stageIndex: -1,
    };
  }
  return at(last);
}
