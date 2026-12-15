// Zero-worldgen hook so core `survey/system.ts` notifies `atlas` only when loaded & enabled.
import type { RingPos, RingSpec, SimToMain, SurveyResult } from '@arcward/core';
import type { View, World } from '../core/types.ts';

/** Feature flag enabling the sim atlas system (`?flags=sim-atlas`). */
export const SIM_ATLAS_FLAG = 'sim-atlas';

export type AtlasSurveyHook = (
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

/** Invokes the registered atlas survey hook when `?flags=sim-atlas` is enabled. */
export function invokeAtlasSurveyHook(
  world: World,
  ring: RingSpec,
  result: SurveyResult,
  hitPos: RingPos,
  hitDistM: number,
  view: Pick<View, 'pos' | 'yaw' | 'pitch'>,
): Extract<SimToMain, { type: 'discovery' }> | null {
  if (!world?.flags?.has?.(SIM_ATLAS_FLAG) || !activeHook) return null;
  return activeHook(world, ring, result, hitPos, hitDistM, view);
}
