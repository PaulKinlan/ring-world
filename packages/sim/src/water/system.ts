// Water system (task `sim-water`, order 50: after the clock, before fly and the player).
// Samples `waterAt` under the player each tick and stores the result in the world's
// `WaterState`; the controller's water hook (`water/controller.ts`) reads it.
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import type { System } from '../core/types.ts';
import { isCraftControllingView, isGliderControllingView } from '../craft/control.ts';
import { isFiniteRingPos, isValidCircumference } from '../player/capsule.ts';
import {
  activeWater,
  dryWaterState,
  isSimWaterPosInOneillWindow,
  isSimWaterVacuumRing,
  isSurfaceWater,
  resetWaterIfPresent,
  syncWaterStateForRing,
  waterEnabled,
} from './state.ts';

export const system: System = {
  name: 'water',
  order: 50,
  tick(world) {
    if (!world || typeof world !== 'object') return;
    // Fly mode, scripted paths, mounted craft/glider flight, and invalid/disabled rings ignore surface water.
    if (
      !waterEnabled(world) ||
      !world.ring ||
      !isValidCircumference(world.ring.circumferenceM) ||
      world.path ||
      !world.view?.pos ||
      world.view.mode !== 'walk' ||
      isCraftControllingView(world) ||
      isGliderControllingView(world)
    ) {
      resetWaterIfPresent(world);
      return;
    }
    const state = syncWaterStateForRing(world, world.ring);
    const pos = world.view.pos;
    if (
      !isFiniteRingPos(pos) ||
      isSimWaterVacuumRing(world.ring) ||
      isSimWaterPosInOneillWindow(world.ring, pos)
    ) {
      dryWaterState(state);
      return;
    }
    const water = activeWater(world);
    let sample: ReturnType<NonNullable<typeof water>['waterAt']> | undefined;
    try {
      sample = water?.waterAt(pos.ts0, pos.s, pos.u);
    } catch {
      dryWaterState(state);
      return;
    }
    if (
      !sample ||
      !isSurfaceWater(sample.kind) ||
      !Number.isFinite(sample.depthM) ||
      !(sample.depthM > 0) ||
      !Number.isFinite(sample.surfaceM)
    ) {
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
