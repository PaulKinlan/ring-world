// Atlas system: tracks visited sectors, checks cached nearby features for arrival, and emits
// throttled `atlas` snapshots when `?flags=sim-atlas` is active (M1.6, design 20).
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import type { System } from '../core/types.ts';
import { stepAtlas } from './state.ts';

/** Runs after movement (100) and survey (200) so discoveries and snapshots flush on the same tick. */
export const system: System = {
  name: 'atlas',
  order: 210,
  tick(world) {
    stepAtlas(world);
  },
};
