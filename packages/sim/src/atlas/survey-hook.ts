// Zero-worldgen hook so core `survey/system.ts` notifies `atlas` only when loaded & enabled.
import type { RingPos, RingSpec, SimToMain, SurveyResult } from '@arcward/core';
import type { View, World } from '../core/types.ts';

/** Feature flag enabling the sim atlas system (`?flags=sim-atlas`). */
export const SIM_ATLAS_FLAG = 'sim-atlas';

/**
 * Flag for landmarks alone, on by default through `arch-flight` (design 80): they are recorded when
 * the player reaches or surveys them nearby. A survey of the arch does not look for one, because the
 * first look at a far sector takes the sim 50 to 200 ms.
 */
export const ATLAS_REACH_FLAG = 'atlas-reach';

/** True when either atlas flag is on. */
export function atlasFlagOn(flags: ReadonlySet<string> | null | undefined): boolean {
  return Boolean(flags?.has?.(SIM_ATLAS_FLAG) || flags?.has?.(ATLAS_REACH_FLAG));
}

type AtlasSurveyHook = (
  world: World,
  ring: RingSpec,
  result: SurveyResult,
  hitPos: RingPos,
  hitDistM: number,
  view: Pick<View, 'pos' | 'yaw' | 'pitch'>,
) => Extract<SimToMain, { type: 'discovery' }> | null;

let activeHook: AtlasSurveyHook | null = null;

/** Registers the atlas survey feature-snap implementation once `atlas/state.ts` loads. */
export function registerAtlasSurveyHook(hook: AtlasSurveyHook): void {
  activeHook = hook;
}

/** Invokes the registered atlas survey hook when an atlas flag is on. */
export function invokeAtlasSurveyHook(
  world: World,
  ring: RingSpec,
  result: SurveyResult,
  hitPos: RingPos,
  hitDistM: number,
  view: Pick<View, 'pos' | 'yaw' | 'pitch'>,
): Extract<SimToMain, { type: 'discovery' }> | null {
  if (!activeHook || !atlasFlagOn(world?.flags)) return null;
  if (result.kind === 'arch' && !world.flags.has(SIM_ATLAS_FLAG)) return null;
  return activeHook(world, ring, result, hitPos, hitDistM, view);
}
