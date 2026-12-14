// Per-tick M5 Survival Death step & system (`order: 231`, strictly after `survival` 230).
// Zero allocations per tick when no one is dying.
import type { System, World } from '../core/types.ts';
import { getSurvivalState, survivalEnabled } from '../survival/public.ts';
import { dropPackOnDeath } from './death.ts';
import { getOrCreateDeathRuntime, syncDeathRuntimeRing } from './runtime.ts';

/** Handles blackout pack drops once per `needsRespawn` edge; allocation-free while alive. */
export function stepSurvivalDeath(world: World): void {
  if (!survivalEnabled(world)) return;
  const rt = getOrCreateDeathRuntime(world);
  syncDeathRuntimeRing(rt, world);
  const surv = getSurvivalState(world);
  if (!surv.needsRespawn) {
    rt.handledCurrentBlackout = false;
    return;
  }
  if (!rt.handledCurrentBlackout) {
    dropPackOnDeath(world);
  }
}

export const system: System = {
  name: 'survival-death',
  order: 231,
  tick(world: World): void {
    stepSurvivalDeath(world);
  },
};
