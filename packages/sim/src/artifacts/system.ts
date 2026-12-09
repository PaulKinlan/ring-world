// Auto-discovered physical artifacts sim system (`order: 216`, strictly after `cairns` at `215`).
// Gated behind `?flags=physical-artifacts`; O(1) zero-allocation no-op when disabled or 0 drifting bottles.
import type { System } from '../core/types.ts';
import { stepArtifacts } from './state.ts';

export const system: System = {
  name: 'artifacts',
  order: 216,
  tick(world, dtS) {
    stepArtifacts(world, dtS);
  },
};
