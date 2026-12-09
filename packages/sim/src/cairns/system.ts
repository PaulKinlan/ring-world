// Auto-discovered signal cairns sim system (`order: 215`, strictly after `atlas` at `210`).
// Gated behind `?flags=signal-cairns`; O(1) zero-allocation no-op when disabled or empty.
import type { System } from '../core/types.ts';
import { stepCairns } from './state.ts';

export const system: System = {
  name: 'cairns',
  order: 215,
  tick(world) {
    stepCairns(world);
  },
};
