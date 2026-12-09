// Auto-discovered Resonance Echo-Stones sim system (`order: 222`, after `cairns` / `artifacts` /
// `markings`). Gated behind `?flags=echo-stones`; O(1) zero-allocation no-op when absent or empty.
import type { System } from '../core/types.ts';
import { stepEchoStones } from './state.ts';

export const system: System = {
  name: 'echo-stones',
  order: 222,
  tick(world) {
    stepEchoStones(world);
  },
};
