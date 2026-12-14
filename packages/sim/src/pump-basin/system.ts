// Flag-gated sim system (`?flags=pump-basin`, order 45 before `water` order 50 and `player` order 200).
// Dormant worlds pay 0 allocations and 0 global scans; active worlds wrap only the single bounded basin.
import type { Ground, RingPos, RingSpec, Water } from '@arcward/core';
import { ringNowS } from '../clock/clock.ts';
import type { System, World } from '../core/types.ts';
import { EYE_HEIGHT_M, isFiniteRingPos, isValidCircumference } from '../player/capsule.ts';
import { getPlayerGround, setPlayerGround } from '../player/system.ts';
import { FLOAT_FEET_DEPTH_M, SWIM_DEPTH_M } from '../water/controller.ts';
import { activeWater, setWorldWater } from '../water/state.ts';
import { isInsidePumpBasinBounds, shortestSignedDeltaS } from './basin.ts';
import { createPumpBasinController, type PumpBasinController } from './log.ts';
import {
  PUMP_BASIN_FLAG,
  type PumpBasinSnapshot,
  type PumpBasinStepOutcome,
  type PumpBasinView,
} from './types.ts';

interface WorldPumpRuntime {
  spec: RingSpec;
  baseGround: Ground;
  baseWater: Water | null;
  seenGround: Ground;
  seenWater: Water | null;
  ctrl: PumpBasinController;
  pendingSnapshot: unknown;
}

const runtimes = new WeakMap<World, WorldPumpRuntime>();
const wrappedGrounds = new WeakSet<Ground>();
const wrappedWaters = new WeakSet<Water>();

function isWorldObject(world: World | null | undefined): world is World {
  return world != null && typeof world === 'object' && !Array.isArray(world);
}

function buildWrappedController(
  spec: RingSpec,
  baseGround: Ground,
  baseWater: Water | null,
  pendingSnapshot?: unknown,
): PumpBasinController {
  const ctrl = createPumpBasinController(spec, { baseGround, baseWater });
  if (pendingSnapshot !== undefined && pendingSnapshot !== null) {
    ctrl.importSnapshot(pendingSnapshot);
  }
  wrappedGrounds.add(ctrl.ground);
  wrappedWaters.add(ctrl.water);
  return ctrl;
}

function detachIfPresent(world: World): void {
  const rt = runtimes.get(world);
  if (!rt) return;
  const curGround = world.ring ? getPlayerGround(world, world.ring) : null;
  if (curGround && wrappedGrounds.has(curGround)) {
    setPlayerGround(world, rt.baseGround);
  }
  const curWater = activeWater(world);
  if (curWater && wrappedWaters.has(curWater)) {
    setWorldWater(world, rt.baseWater);
  }
  runtimes.delete(world);
}

function ensurePumpRuntime(world: World): WorldPumpRuntime | null {
  if (!isWorldObject(world) || !world.flags?.has(PUMP_BASIN_FLAG) || !world.ring) {
    return null;
  }
  const spec = world.ring;
  if (!isValidCircumference(spec.circumferenceM)) return null;

  let rt = runtimes.get(world);
  const currentGround = getPlayerGround(world, spec);
  const currentWater = activeWater(world);

  if (!rt || rt.spec !== spec) {
    const baseGround = wrappedGrounds.has(currentGround)
      ? (rt?.baseGround ?? currentGround)
      : currentGround;
    const baseWater =
      currentWater && wrappedWaters.has(currentWater) ? (rt?.baseWater ?? null) : currentWater;
    const ctrl = buildWrappedController(spec, baseGround, baseWater, rt?.pendingSnapshot);
    rt = {
      spec,
      baseGround,
      baseWater,
      seenGround: ctrl.site.supported ? ctrl.ground : currentGround,
      seenWater: ctrl.site.supported ? ctrl.water : currentWater,
      ctrl,
      pendingSnapshot: undefined,
    };
    runtimes.set(world, rt);
    if (ctrl.site.supported) {
      setPlayerGround(world, ctrl.ground);
      setWorldWater(world, ctrl.water);
    }
    return rt;
  }

  // O(1) pointer fast-path: skip re-resolving unless ground or water was externally swapped.
  if (currentGround === rt.seenGround && currentWater === rt.seenWater) {
    return rt;
  }

  const groundSwapped = !wrappedGrounds.has(currentGround);
  const waterSwapped = currentWater !== null && !wrappedWaters.has(currentWater);
  if (groundSwapped || waterSwapped) {
    if (groundSwapped) rt.baseGround = currentGround;
    if (waterSwapped) rt.baseWater = currentWater;
    const saved = rt.ctrl.exportSnapshot();
    const ctrl = buildWrappedController(spec, rt.baseGround, rt.baseWater, saved);
    rt.ctrl = ctrl;
    rt.seenGround = ctrl.site.supported ? ctrl.ground : rt.baseGround;
    rt.seenWater = ctrl.site.supported ? ctrl.water : rt.baseWater;
    if (ctrl.site.supported) {
      setPlayerGround(world, ctrl.ground);
      setWorldWater(world, ctrl.water);
    }
  }
  return rt;
}

/**
 * Prevents stranding a returning player loaded inside a basin whose water rose while away:
 * lifts submerged feet safely onto floating depth (`surfaceM - FLOAT_FEET_DEPTH_M`) or bed height
 * without overwriting valid land poses outside the basin.
 */
export function ensureSafeReturningPlayerPos(world: World, ctrl: PumpBasinController): boolean {
  if (!isWorldObject(world) || !ctrl.site.supported || !world.view?.pos) return false;
  const pos = world.view.pos;
  if (!isFiniteRingPos(pos) || world.view.mode !== 'walk') return false;
  const C = ctrl.spec.circumferenceM;
  const absS = pos.ts0 * 64 + pos.s;
  const relS = shortestSignedDeltaS(absS, ctrl.site.centerAbsS, C);
  const relU = pos.u - ctrl.site.centerU;
  if (!isInsidePumpBasinBounds(relS, relU)) return false;

  const bedH = ctrl.ground.heightAt(pos.ts0, pos.s, pos.u);
  if (!Number.isFinite(bedH)) return false;

  const sample = ctrl.water.waterAt(pos.ts0, pos.s, pos.u);
  let targetEyeH = pos.h;
  const minDryEyeH = bedH + EYE_HEIGHT_M;
  if (targetEyeH < minDryEyeH) {
    targetEyeH = minDryEyeH;
  }
  if (sample.kind !== 'none' && sample.depthM > SWIM_DEPTH_M && Number.isFinite(sample.surfaceM)) {
    const floatEyeH = sample.surfaceM - FLOAT_FEET_DEPTH_M + EYE_HEIGHT_M;
    if (targetEyeH < floatEyeH) {
      targetEyeH = floatEyeH;
    }
  }
  if (Math.abs(targetEyeH - pos.h) > 1e-6) {
    pos.h = targetEyeH;
    return true;
  }
  return false;
}

/** Returns live view & controller for `world` when `?flags=pump-basin` is active, else `null`. */
export function getPumpBasinWorldView(world: World): PumpBasinView | null {
  const rt = ensurePumpRuntime(world);
  if (!rt) return null;
  const nowS = ringNowS(world.clock);
  rt.ctrl.stepAt(nowS);
  return rt.ctrl.viewSnapshot(world.view?.pos, nowS);
}

/** Returns underlying world `PumpBasinController` when active, else `null`. */
export function getPumpBasinController(world: World): PumpBasinController | null {
  return ensurePumpRuntime(world)?.ctrl ?? null;
}

/** Performs one engineering repair step on the active world pump at `pos` (default `world.view.pos`). */
export function performPumpBasinStepInWorld(
  world: World,
  pos?: RingPos,
): PumpBasinStepOutcome | null {
  const rt = ensurePumpRuntime(world);
  if (!rt) return null;
  const nowS = ringNowS(world.clock);
  const targetPos = pos ?? world.view?.pos;
  if (!targetPos) return null;
  const outcome = rt.ctrl.performWorkStep(targetPos, nowS);
  rt.ctrl.stepAt(nowS);
  return outcome;
}

/** Imports a persisted snapshot safely into `world`, advancing catch-up and protecting player pose. */
export function importPumpBasinSnapshotInWorld(world: World, raw: unknown): boolean {
  const rt = ensurePumpRuntime(world);
  if (!rt) return false;
  const ok = rt.ctrl.importSnapshot(raw);
  if (!ok) return false;
  const nowS = ringNowS(world.clock);
  rt.ctrl.stepAt(nowS);
  ensureSafeReturningPlayerPos(world, rt.ctrl);
  return true;
}

/** Exports current compact JSON-ready snapshot for `world`, or `null` when untouched. */
export function exportPumpBasinSnapshotInWorld(world: World): PumpBasinSnapshot | null {
  const rt = runtimes.get(world);
  if (!rt) return null;
  return rt.ctrl.exportSnapshot();
}

export const system: System = {
  name: 'pump-basin',
  order: 45,
  tick(world) {
    if (!isWorldObject(world)) return;
    if (!world.flags?.has(PUMP_BASIN_FLAG)) {
      detachIfPresent(world);
      return;
    }
    const rt = ensurePumpRuntime(world);
    if (!rt) return;
    rt.ctrl.stepAt(ringNowS(world.clock));
  },
};
