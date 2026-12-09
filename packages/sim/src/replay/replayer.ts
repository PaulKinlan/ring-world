// Headless deterministic crash replay runner (`replayCrashTrace`, #181).
import { emptyInputState } from '@arcward/core';
import { setTime, setTimeScale } from '../clock/clock.ts';
import { copyInput, type LookConsumed, stepWorld, TICK_S } from '../core/sim.ts';
import { createWorld, setMode, setRing } from '../core/world.ts';
import { setFlySpeed } from '../fly/fly.ts';
import {
  type CrashReplayResult,
  type CrashReplayTick,
  type CrashReplayTrace,
  REPLAY_LOOK_QUANT,
  REPLAY_MOVE_QUANT,
  REPLAY_WHEEL_QUANT,
  type ReplayCrashTraceOptions,
  type SystemsFactory,
} from './types.ts';

/**
 * Re-initializes a fresh `World` from `trace.anchor` and deterministically steps `stepWorld`
 * across every recorded tick in `trace.ticks`, returning the final world, position, look, and
 * tick count.
 */
export function replayCrashTrace(
  trace: CrashReplayTrace,
  systemsFactory: SystemsFactory,
  options: ReplayCrashTraceOptions = {},
): CrashReplayResult {
  const { anchor, ticks } = trace;
  const world = createWorld(options.flags ?? []);
  const systems = systemsFactory();

  setRing(world, anchor.spec, anchor.spawn, anchor.look);
  setMode(world, anchor.mode === 'fly' ? 'fly' : 'walk');
  setFlySpeed(world.fly, Number.isFinite(anchor.flySpeed) ? anchor.flySpeed : 1);
  setTime(world.clock, Number.isFinite(anchor.timeS) ? anchor.timeS : 0);
  setTimeScale(
    world.clock,
    anchor.timeScale !== undefined && Number.isFinite(anchor.timeScale) ? anchor.timeScale : 1,
  );
  world.tick = Number.isFinite(anchor.worldTick) ? Math.max(0, Math.trunc(anchor.worldTick)) : 0;

  const consumed: LookConsumed = {
    x: Number.isFinite(anchor.consumedX) ? anchor.consumedX : 0,
    y: Number.isFinite(anchor.consumedY) ? anchor.consumedY : 0,
  };

  // Prime `world.input` from anchor baselines so tick 0 deltas are not swallowed by `stepWorld`.
  const input = emptyInputState();
  input.buttons = (anchor.initialButtons ?? 0) & 0xffff;
  input.lookAccumX = consumed.x;
  input.lookAccumY = consumed.y;
  world.input.primed = true;
  copyInput(input, world.input.cur);
  copyInput(input, world.input.prev);

  options.onWorldInit?.(world);

  for (let i = 0; i < ticks.length; i++) {
    const t = ticks[i] as CrashReplayTick;
    if (t.mode !== undefined) setMode(world, t.mode === 'fly' ? 'fly' : 'walk');
    if (t.flySpeed !== undefined && Number.isFinite(t.flySpeed)) setFlySpeed(world.fly, t.flySpeed);

    input.buttons = t.buttons & 0xffff;
    input.moveX = Number.isFinite(t.moveX) ? t.moveX / REPLAY_MOVE_QUANT : 0;
    input.moveY = Number.isFinite(t.moveY) ? t.moveY / REPLAY_MOVE_QUANT : 0;
    if (Number.isFinite(t.dLookX)) {
      const nextX = input.lookAccumX + t.dLookX / REPLAY_LOOK_QUANT;
      if (Number.isFinite(nextX)) input.lookAccumX = nextX;
    }
    if (Number.isFinite(t.dLookY)) {
      const nextY = input.lookAccumY + t.dLookY / REPLAY_LOOK_QUANT;
      if (Number.isFinite(nextY)) input.lookAccumY = nextY;
    }
    if (Number.isFinite(t.dWheel)) {
      const nextW = input.wheelAccum + t.dWheel / REPLAY_WHEEL_QUANT;
      if (Number.isFinite(nextW)) input.wheelAccum = nextW;
    }
    input.jumpPresses = (input.jumpPresses + (t.dJumpPresses >>> 0)) >>> 0;
    input.flyTogglePresses = (input.flyTogglePresses + (t.dFlyTogglePresses >>> 0)) >>> 0;
    input.surveyPresses = (input.surveyPresses + (t.dSurveyPresses >>> 0)) >>> 0;

    const dtS = t.dtS !== undefined && Number.isFinite(t.dtS) && t.dtS > 0 ? t.dtS : TICK_S;
    stepWorld(world, systems, input, consumed, dtS);
  }

  return {
    world,
    finalPos: {
      ts0: world.view.pos.ts0,
      s: world.view.pos.s,
      u: world.view.pos.u,
      h: world.view.pos.h,
    },
    finalLook: [world.view.yaw, world.view.pitch],
    ticksReplayed: ticks.length,
  };
}
