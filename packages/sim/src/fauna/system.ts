// Auto-discovered Layer-5 local fauna steering sim system (`order: 228`, strictly after
// `ecology` `226`). Completely inert (`0.000 ms`, zero allocations) unless `?flags=fauna`
// is enabled on `world.flags`.
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import type { System } from '../core/types.ts';
import { stepFauna } from './state.ts';

/** Local `< 400 m` boid & terrain-conforming locomotion system (`order: 228`). */
export const system: System = {
  name: 'fauna',
  order: 228,
  tick(world, dtS) {
    stepFauna(world, dtS);
  },
};
