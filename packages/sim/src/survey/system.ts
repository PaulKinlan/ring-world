// Survey system: on the rising edge of the survey input (E / pad X), casts against the
// terrain or the arch overhead and queues a `survey` message for main (20, PR 8).
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import { INPUT_BUTTONS } from '@arcward/core';
import type { System, TickInput } from '../core/types.ts';
import { activeWater, SIM_WATER_FLAG, sharedRingContext } from '../water/state.ts';
import { surveyView } from './survey.ts';

function isPressed(input: TickInput, bit: number): boolean {
  return (input.cur.buttons & bit) !== 0 && (input.prev.buttons & bit) === 0;
}

/** Survey pointer system (order 200, runs after movement systems so it surveys the new view). */
export const system: System = {
  name: 'survey',
  order: 200,
  tick(world) {
    if (!world.ring || world.path) return;
    if (!isPressed(world.input, INPUT_BUTTONS.survey)) return;
    const ctx = sharedRingContext(world.ring);
    const water = world.flags.has(SIM_WATER_FLAG) ? activeWater(world) : null;
    const result = surveyView(ctx, world.view, water);
    world.outbox.push({ v: 1, type: 'survey', ...result });
  },
};
