// One fixed step of the simulation, with no timers and no ports: the worker drives it,
// and tests drive it directly. Same inputs, same ticks, same world.
import { type InputState, SIM_TICK_HZ } from '@arcward/core';
import { applyLook } from './look.ts';
import { stepPath } from './path.ts';
import type { System, World } from './types.ts';
import { copyPos } from './world.ts';

/** The fixed tick, from core (60 Hz). */
export const TICK_HZ = SIM_TICK_HZ;
export const TICK_S = 1 / TICK_HZ;

export function copyInput(from: InputState, to: InputState): void {
  if (!from || typeof from !== 'object' || !to || typeof to !== 'object') return;
  to.buttons = from.buttons;
  to.timeMs = from.timeMs;
  to.moveX = from.moveX;
  to.moveY = from.moveY;
  to.lookAccumX = from.lookAccumX;
  to.lookAccumY = from.lookAccumY;
  to.wheelAccum = from.wheelAccum;
  to.jumpPresses = from.jumpPresses;
  to.flyTogglePresses = from.flyTogglePresses;
  to.surveyPresses = from.surveyPresses;
}

/** Look totals already folded into yaw and pitch (written to the view snapshot). */
export interface LookConsumed {
  x: number;
  y: number;
}

/**
 * Runs one tick with `input` as the latest input state:
 * 1. the previous position is kept for interpolation;
 * 2. new look input turns the view (unless a path is playing);
 * 3. a scripted path, if any, places the view;
 * 4. every system runs in order.
 */
export function stepWorld(
  world: World,
  systems: readonly System[],
  input: InputState,
  consumed: LookConsumed,
  dtS: number = TICK_S,
): void {
  if (
    !world ||
    typeof world !== 'object' ||
    !world.view?.pos ||
    !world.view?.prev ||
    !world.input?.cur ||
    !world.input?.prev ||
    !input ||
    typeof input !== 'object'
  ) {
    return;
  }
  const { view } = world;
  const hasConsumed = consumed !== null && typeof consumed === 'object';
  copyPos(view.pos, view.prev);
  if (!world.input.primed) {
    world.input.primed = true;
    copyInput(input, world.input.cur);
    if (hasConsumed) {
      if (Number.isFinite(input.lookAccumX)) consumed.x = input.lookAccumX;
      if (Number.isFinite(input.lookAccumY)) consumed.y = input.lookAccumY;
    }
  }
  copyInput(world.input.cur, world.input.prev);
  copyInput(input, world.input.cur);

  const prevX = hasConsumed && Number.isFinite(consumed.x) ? consumed.x : 0;
  const prevY = hasConsumed && Number.isFinite(consumed.y) ? consumed.y : 0;
  const rawDx = Number.isFinite(input.lookAccumX) ? input.lookAccumX - prevX : 0;
  const rawDy = Number.isFinite(input.lookAccumY) ? input.lookAccumY - prevY : 0;
  const dx = Number.isFinite(rawDx) ? rawDx : 0;
  const dy = Number.isFinite(rawDy) ? rawDy : 0;
  if (hasConsumed) {
    if (Number.isFinite(input.lookAccumX)) consumed.x = input.lookAccumX;
    if (Number.isFinite(input.lookAccumY)) consumed.y = input.lookAccumY;
  }
  const safeDtS = Number.isFinite(dtS) && dtS > 0 ? dtS : 0;
  if (world.path) stepPath(world, safeDtS);
  else if (dx !== 0 || dy !== 0) applyLook(view.yaw, view.pitch, dx, dy, view);

  if (Array.isArray(systems)) {
    for (let i = 0; i < systems.length; i++) {
      const sys = systems[i];
      if (sys && typeof sys.tick === 'function') sys.tick(world, safeDtS);
    }
  }
  if (world.path?.done) world.path = null;
  world.tick = Number.isFinite(world.tick) ? world.tick + 1 : 1;
}
