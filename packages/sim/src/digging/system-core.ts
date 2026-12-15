// Core digging ECS entry point (zero `@arcward/worldgen` imports for cold `sim-boot`, #6362).
import type { System } from '../core/types.ts';
import { runDiggingTick } from './runtime-core.ts';

/**
 * Digging simulation system (order 105, strictly before `player` at 110).
 * Untouched `/r/...` worlds and disabled worlds pay O(1) zero-allocation steady-state cost (< 1 µs).
 */
export const system: System = {
  name: 'digging',
  order: 105,
  tick(world) {
    runDiggingTick(world);
  },
};
