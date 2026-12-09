// Auto-discovered Ringworld Shadow-Square Terminator Microclimate sim system (`order: 224`,
// strictly after `echo-stones` `222`). Completely inert (`0.000 ms`, zero allocations) unless
// `?flags=terminator-weather` is present in `world.flags`.
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import type { System } from '../core/types.ts';
import { stepTerminatorWeather } from './state.ts';

/** Shadow-Square Terminator Microclimate sim system (`order: 224`). */
export const system: System = {
  name: 'weather-terminator',
  order: 224,
  tick(world) {
    stepTerminatorWeather(world);
  },
};
