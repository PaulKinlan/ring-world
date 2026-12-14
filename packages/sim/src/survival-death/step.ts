// Per-tick M5 Survival Death step & system (`order: 231`, strictly after `survival` 230).
// Zero allocations per tick when no one is dying.
import { registerDroppedPackViewHook } from '../core/systems-lazy.ts';
import type { System, World } from '../core/types.ts';
import { getSurvivalState, survivalEnabled } from '../survival/public.ts';
import { dropPackOnDeath, getDroppedPackViewMarker } from './death.ts';
import { getOrCreateDeathRuntime, syncDeathRuntimeRing } from './runtime.ts';
import type { DroppedPackMarker } from './types.ts';

let registeredViewHook = false;

/** Attaches a standalone `{ pos }` copy to an outgoing `'view'` payload when a pack is dropped. */
export function attachDroppedPackViewMarker(
  world: World,
  msg: { droppedPack?: DroppedPackMarker },
): void {
  const marker = getDroppedPackViewMarker(world);
  if (marker) {
    msg.droppedPack = {
      pos: { ts0: marker.pos.ts0, s: marker.pos.s, u: marker.pos.u, h: marker.pos.h },
    };
  }
}

/** Handles blackout pack drops once per `needsRespawn` edge; allocation-free while alive. */
export function stepSurvivalDeath(world: World): void {
  if (!registeredViewHook) {
    registeredViewHook = true;
    registerDroppedPackViewHook(attachDroppedPackViewMarker);
  }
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
