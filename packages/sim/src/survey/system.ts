// Survey system: on the rising edge of the survey input (E / pad X), casts against the
// terrain or the arch overhead and queues a `survey` message for main (20, PR 8).
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import { INPUT_BUTTONS, type RingSpec } from '@arcward/core';
import { type RingContext, ringContext } from '@arcward/worldgen';
import type { System, TickInput } from '../core/types.ts';
import { surveyView } from './survey.ts';

const contextCache = new WeakMap<RingSpec, RingContext>();

function isPressed(input: TickInput, bit: number): boolean {
  return (input.cur.buttons & bit) !== 0 && (input.prev.buttons & bit) === 0;
}

function getRingContext(spec: RingSpec): RingContext {
  let ctx = contextCache.get(spec);
  if (!ctx) {
    ctx = ringContext(spec);
    contextCache.set(spec, ctx);
  }
  return ctx;
}

/** Survey pointer system (order 200, runs after movement systems so it surveys the new view). */
export const system: System = {
  name: 'survey',
  order: 200,
  tick(world) {
    if (!world.ring || world.path) return;
    if (!isPressed(world.input, INPUT_BUTTONS.survey)) return;
    const ctx = getRingContext(world.ring);
    const result = surveyView(ctx, world.view);
    world.outbox.push({ v: 1, type: 'survey', ...result });
  },
};
