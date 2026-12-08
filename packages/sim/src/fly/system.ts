import { INPUT_BUTTONS } from '@arcward/core';
import type { System } from '../core/types.ts';
import { applyWheel, flyStep, pressed } from './fly.ts';

/**
 * The debug fly camera. Available with `?flags=fly` (which also starts in fly mode):
 * the fly toggle switches between fly and walk. The wheel always sets fly speed.
 */
export const system: System = {
  name: 'fly',
  order: 100,
  tick(world, dtS) {
    const { input, view, fly, ring } = world;
    applyWheel(fly, input.cur.wheelAccum - input.prev.wheelAccum);
    if (world.flags.has('fly') && pressed(input, INPUT_BUTTONS.flyToggle)) {
      view.mode = view.mode === 'fly' ? 'walk' : 'fly';
    }
    if (!ring || world.path || view.mode !== 'fly') return;
    flyStep(view, fly, input, ring.circumferenceM, dtS);
  },
};
