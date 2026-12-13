// Lazy opt-in sim system for coupled topopolis biosphere & local 96-slot SoA entities
// (`?flags=topopolis-sim`, `order: 54`, strictly after `water` `50`).
// Dormant (`0.000 ms`, zero allocations) when flag is off or on non-topopolis worlds.
import type { System } from '../core/types.ts';
import { stepTopopolisSim } from './state.ts';
import { TOPOPOLIS_SIM_ORDER } from './types.ts';

/** Coupled multi-segment topopolis runtime sim system (`order: 54`). */
export const system: System = {
  name: 'topopolis-sim',
  order: TOPOPOLIS_SIM_ORDER,
  tick(world, dtS) {
    stepTopopolisSim(world, dtS);
  },
};
