import { INPUT_BUTTONS } from '@arcward/core';
import type { System } from '../core/types.ts';
import { applyWheel, flyStep, pressed } from './fly.ts';

/**
 * The debug fly camera. The fly toggle switches between fly and walk on its rising edge
 * (always available in M1, decision `2026-12-08-fly-camera-controls`); `?flags=fly` only
 * starts in fly mode. The wheel always sets fly speed.
 */
export const system: System = {
  name: 'fly',
  order: 100,
  tick(world, dtS) {
    const { input, view, fly, ring } = world;
    applyWheel(fly, input.cur.wheelAccum - input.prev.wheelAccum);
    if (pressed(input, INPUT_BUTTONS.flyToggle)) {
      view.mode = view.mode === 'fly' ? 'walk' : 'fly';
    }
    if (!ring || world.path || view.mode !== 'fly') return;
    flyStep(view, fly, input, ring.circumferenceM, dtS);
  },
};
