// Auto-discovered frame-sliced whole-ring ecology sim system (`order: 226`, strictly after
// `weather-terminator` `224`). Completely inert (`0.000 ms`, zero allocations) unless
// `?flags=ecology` is present in `world.flags`.
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import type { System } from '../core/types.ts';
import { stepEcologySim } from './state.ts';

/** Frame-sliced whole-ring ecology simulation system (`order: 226`). */
export const system: System = {
  name: 'ecology',
  order: 226,
  tick(world) {
    stepEcologySim(world);
  },
};
