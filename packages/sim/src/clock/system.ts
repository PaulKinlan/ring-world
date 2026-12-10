import type { System } from '../core/types.ts';
import { advanceClock } from './clock.ts';

/** Runs first, so every later system sees this tick's game time. */
export const system: System = {
  name: 'clock',
  order: 0,
  tick(world, dtS) {
    if (!world?.clock) return;
    advanceClock(world.clock, dtS);
  },
};
