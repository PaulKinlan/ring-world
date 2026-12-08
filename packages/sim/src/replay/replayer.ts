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
  setMode(world, anchor.mode);
  setFlySpeed(world.fly, anchor.flySpeed);
  setTime(world.clock, anchor.timeS);
  setTimeScale(world.clock, anchor.timeScale ?? 1);
  world.tick = anchor.worldTick;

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
    if (t.mode !== undefined) setMode(world, t.mode);
    if (t.flySpeed !== undefined) setFlySpeed(world.fly, t.flySpeed);

    input.buttons = t.buttons & 0xffff;
    input.moveX = t.moveX / REPLAY_MOVE_QUANT;
    input.moveY = t.moveY / REPLAY_MOVE_QUANT;
    input.lookAccumX += t.dLookX / REPLAY_LOOK_QUANT;
    input.lookAccumY += t.dLookY / REPLAY_LOOK_QUANT;
    input.wheelAccum += t.dWheel / REPLAY_WHEEL_QUANT;
    input.jumpPresses = (input.jumpPresses + t.dJumpPresses) >>> 0;
    input.flyTogglePresses = (input.flyTogglePresses + t.dFlyTogglePresses) >>> 0;
    input.surveyPresses = (input.surveyPresses + t.dSurveyPresses) >>> 0;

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
