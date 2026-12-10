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
  MAX_REPLAY_BUFFER_CAPACITY,
  REPLAY_LOOK_QUANT,
  REPLAY_MOVE_QUANT,
  REPLAY_WHEEL_QUANT,
  type ReplayCrashTraceOptions,
  type SystemsFactory,
} from './types.ts';

function clampPressDelta(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return v >= 255 ? 255 : Math.trunc(v);
}

function clampMoveAxis(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const scaled = v / REPLAY_MOVE_QUANT;
  return Math.max(-1, Math.min(1, scaled));
}

/**
 * Re-initializes a fresh `World` from `trace.anchor` and deterministically steps `stepWorld`
 * across every recorded tick in `trace.ticks`, returning the final world, position, look, and
 * tick count.
 */
export function replayCrashTrace(
  trace: CrashReplayTrace,
  systemsFactory: SystemsFactory,
  options?: ReplayCrashTraceOptions | null,
): CrashReplayResult {
  if (
    !trace ||
    typeof trace !== 'object' ||
    Array.isArray(trace) ||
    !trace.anchor ||
    typeof trace.anchor !== 'object' ||
    Array.isArray(trace.anchor) ||
    !trace.anchor.spec ||
    typeof trace.anchor.spec !== 'object' ||
    Array.isArray(trace.anchor.spec)
  ) {
    throw new TypeError('replayCrashTrace requires a valid CrashReplayTrace with anchor.spec');
  }
  const spec = trace.anchor.spec;
  if (
    !Number.isFinite(spec.radiusM) ||
    !(spec.radiusM > 0) ||
    !Number.isFinite(spec.widthM) ||
    !(spec.widthM > 0) ||
    !Number.isFinite(spec.circumferenceM) ||
    !(spec.circumferenceM > 0)
  ) {
    throw new RangeError(
      'replayCrashTrace requires positive finite anchor.spec radiusM, widthM, and circumferenceM',
    );
  }
  if (typeof systemsFactory !== 'function') {
    throw new TypeError('replayCrashTrace requires a systemsFactory function');
  }
  const safeOptions: ReplayCrashTraceOptions =
    options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const { anchor } = trace;
  const ticks = Array.isArray(trace.ticks) ? trace.ticks : [];
  if (ticks.length > MAX_REPLAY_BUFFER_CAPACITY) {
    throw new RangeError(
      `replayCrashTrace tick count (${ticks.length}) exceeds limit (${MAX_REPLAY_BUFFER_CAPACITY})`,
    );
  }
  const world = createWorld(safeOptions.flags ?? []);
  const rawSystems = systemsFactory();
  const systems = Array.isArray(rawSystems) ? rawSystems : [];

  const spawn = anchor.spawn;
  const look = anchor.look;
  const safeSpawn = {
    ts0: spawn && Number.isFinite(spawn.ts0) ? spawn.ts0 : 0,
    s: spawn && Number.isFinite(spawn.s) ? spawn.s : 0,
    u: spawn && Number.isFinite(spawn.u) ? spawn.u : 0,
    h: spawn && Number.isFinite(spawn.h) ? spawn.h : 0,
  };
  const safeLook: readonly [number, number] = [
    look && Number.isFinite(look[0]) ? look[0] : 0,
    look && Number.isFinite(look[1]) ? look[1] : 0,
  ];
  setRing(world, anchor.spec, safeSpawn, safeLook);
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
  input.buttons =
    anchor.initialButtons !== undefined && Number.isFinite(anchor.initialButtons)
      ? (anchor.initialButtons >>> 0) & 0xffff
      : 0;
  input.lookAccumX = consumed.x;
  input.lookAccumY = consumed.y;
  world.input.primed = true;
  copyInput(input, world.input.cur);
  copyInput(input, world.input.prev);

  if (typeof safeOptions.onWorldInit === 'function') {
    safeOptions.onWorldInit(world);
  }

  let ticksReplayed = 0;
  for (let i = 0; i < ticks.length; i++) {
    const t = ticks[i] as CrashReplayTick | null | undefined;
    if (!t || typeof t !== 'object') continue;
    ticksReplayed++;
    if (t.mode !== undefined) setMode(world, t.mode === 'fly' ? 'fly' : 'walk');
    if (t.flySpeed !== undefined && Number.isFinite(t.flySpeed)) setFlySpeed(world.fly, t.flySpeed);

    input.buttons = Number.isFinite(t.buttons) ? (t.buttons >>> 0) & 0xffff : 0;
    input.moveX = clampMoveAxis(t.moveX);
    input.moveY = clampMoveAxis(t.moveY);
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
    input.jumpPresses = (input.jumpPresses + clampPressDelta(t.dJumpPresses)) >>> 0;
    input.flyTogglePresses = (input.flyTogglePresses + clampPressDelta(t.dFlyTogglePresses)) >>> 0;
    input.surveyPresses = (input.surveyPresses + clampPressDelta(t.dSurveyPresses)) >>> 0;

    const dtS =
      t.dtS !== undefined && Number.isFinite(t.dtS) && t.dtS > 0 ? Math.min(10, t.dtS) : TICK_S;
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
    ticksReplayed,
  };
}
