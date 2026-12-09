// Auto-discovered world markings sim system (`order: 218`, strictly after `cairns` at `215`).
// Gated behind `?flags=world-markings`; O(1) zero-allocation no-op when disabled or steady-state.
import type { System } from '../core/types.ts';
import { stepMarkings } from './state.ts';

export const system: System = {
  name: 'markings',
  order: 218,
  tick(world) {
    stepMarkings(world);
  },
};
