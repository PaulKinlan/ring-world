// Water system (task `sim-water`, order 50: after the clock, before fly and the player).
// Samples `waterAt` under the player each tick and stores the result in the world's
// `WaterState`; the controller's water hook (`water/controller.ts`) reads it.
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import type { System } from '../core/types.ts';
import {
  activeWater,
  dryWaterState,
  getWaterState,
  isSurfaceWater,
  SIM_WATER_FLAG,
} from './state.ts';

export const system: System = {
  name: 'water',
  order: 50,
  tick(world) {
    const state = getWaterState(world);
    // Fly mode and scripted paths ignore water; so does a world without the flag.
    if (
      !world.flags.has(SIM_WATER_FLAG) ||
      !world.ring ||
      world.path ||
      world.view.mode !== 'walk'
    ) {
      if (state.kind !== 'none' || state.mode !== 'dry') dryWaterState(state);
      return;
    }
    const water = activeWater(world);
    const pos = world.view.pos;
    const sample = water?.waterAt(pos.ts0, pos.s, pos.u);
    if (!sample || !isSurfaceWater(sample.kind) || !(sample.depthM > 0)) {
      dryWaterState(state);
      return;
    }
    state.kind = sample.kind;
    state.surfaceM = sample.surfaceM;
    state.depthM = sample.depthM;
    state.flowS = Number.isFinite(sample.flowS) ? sample.flowS : 0;
    state.flowU = Number.isFinite(sample.flowU) ? sample.flowU : 0;
    // `feetDepthM` and `mode` are set by the controller, which knows where the feet are.
  },
};
