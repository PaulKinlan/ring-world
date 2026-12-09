// Auto-discovered Ringworld under-floor tube & rim transit sim system (`order: 128`,
// strictly after `thermals` at `125` and before `survey` at `200`).
// Completely inert (`0.000 ms`, zero allocations) unless `?flags=transit` is active.
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import type { System } from '../core/types.ts';
import { stepTransit } from './state.ts';
import { TRANSIT_SYSTEM_ORDER } from './types.ts';

/** Under-floor tube & rim-wall transit runtime system (`order: 128`). */
export const system: System = {
  name: 'transit',
  order: TRANSIT_SYSTEM_ORDER,
  tick(world, dtS) {
    stepTransit(world, dtS);
  },
};
