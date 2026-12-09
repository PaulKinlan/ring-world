// Auto-discovered Expedition Field Journal sim system (`order: 224`, after `echo-stones`).
// Strictly behind `?flags=field-journal`; O(1) zero-allocation no-op when absent.
import type { System } from '../core/types.ts';
import { stepFieldJournal } from './state.ts';

export const system: System = {
  name: 'field-journal',
  order: 224,
  tick(world) {
    stepFieldJournal(world);
  },
};
