import { INPUT_BUTTONS } from '@arcward/core';
import { discretePressCount } from '../core/input.ts';
import type { System } from '../core/types.ts';
import { applyWheel, flyStep } from './fly.ts';

/**
 * The debug fly camera. The fly toggle flips between fly and walk once per discrete press
 * (always available in M1, decision `2026-12-08-fly-camera-controls`); `?flags=fly` only
 * starts in fly mode. The wheel always sets fly speed.
 */
export const system: System = {
  name: 'fly',
  order: 100,
  tick(world, dtS) {
    const { input, view, fly, ring } = world;
    applyWheel(fly, input.cur.wheelAccum - input.prev.wheelAccum);
    // Odd parity honours multiple rapid presses recorded within a single 60 Hz tick.
    if ((discretePressCount(input, INPUT_BUTTONS.flyToggle, 'flyTogglePresses') & 1) === 1) {
      view.mode = view.mode === 'fly' ? 'walk' : 'fly';
    }
    if (!ring || world.path || view.mode !== 'fly') return;
    flyStep(view, fly, input, ring.circumferenceM, dtS);
  },
};
