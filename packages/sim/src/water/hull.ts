// Local, opt-in displacement craft. Heading follows sim yaw (+s towards +u), not mesh yaw.
import type { Ground, RingPos, RingSpec } from '@arcward/core';
import { wrapAngle } from '../core/look.ts';
import { wrapPos } from '../core/pos.ts';
import type { World } from '../core/types.ts';
import { isCraftControllingView, isGliderControllingView } from '../craft/control.ts';
import { EYE_HEIGHT_M } from '../player/geom.ts';
import {
  activeWater,
  isSimWaterPosInOneillWindow,
  isSimWaterVacuumRing,
  resetWaterIfPresent,
  waterEnabled,
} from './state.ts';

// Conservative rectangles around both pontoons; keel-to-waterline offsets match the berths.
export const hulls = {
  'craft/hydro-skiff': { halfLength: 3.6, halfBeam: 1.7, draft: 0.3 },
  'craft/catamaran-sailer': { halfLength: 5.2, halfBeam: 2.8, draft: 0.45 },
} as const;
export type ShoreModel = keyof typeof hulls;
export interface Hull {
  ring: RingSpec;
  model: ShoreModel;
  pos: RingPos;
  yaw: number;
  shore: RingPos;
  berth: RingPos;
  speedMps: number;
  moored: boolean;
  grounded: boolean;
}
export const boats = new WeakMap<World, Hull>();

export function currentHull(world: World) {
  const hull = boats.get(world);
  if (hull && hull.ring !== world.ring) {
    boats.delete(world);
    return undefined;
  }
  return hull;
}

export function canControl(world: World) {
  return (
    world.ring &&
    waterEnabled(world) &&
    !isSimWaterVacuumRing(world.ring) &&
    !world.path &&
    world.view.mode === 'walk' &&
    !isCraftControllingView(world) &&
    !isGliderControllingView(world)
  );
}

export function deckHeight(hull: Hull) {
  return hull.pos.h + hulls[hull.model].draft + 0.6;
}

export function onDeck(world: World, hull: Hull): boolean {
  const eye = world.view.pos;
  const { pos } = hull;
  return (
    !!canControl(world) &&
    eye.ts0 === pos.ts0 &&
    eye.s === pos.s &&
    eye.u === pos.u &&
    eye.h === deckHeight(hull) + EYE_HEIGHT_M
  );
}

// A level sea plane displaces a fixed draft. Check the centre and a <=1 m grid
// including the rotated corners. Fail closed on missing water or edited terrain.
export function floatHull(
  world: World,
  ground: Ground,
  hull: Hull,
  pos: RingPos,
  yaw: number,
): boolean {
  const water = activeWater(world);
  if (!water) return false;
  const { halfLength, halfBeam, draft } = hulls[hull.model];
  const rows = Math.ceil(halfLength),
    cols = Math.ceil(halfBeam);
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  const p = { ...pos };
  try {
    const surface = water.waterAt(pos.ts0, pos.s, pos.u).surfaceM;
    if (!Number.isFinite(surface)) return false;
    for (let i = -rows; i <= rows; i++)
      for (let j = -cols; j <= cols; j++) {
        const along = (i * halfLength) / rows,
          across = (j * halfBeam) / cols;
        p.ts0 = pos.ts0;
        p.s = pos.s + c * along - s * across;
        p.u = pos.u + s * along + c * across;
        wrapPos(p, hull.ring.circumferenceM);
        if (Math.abs(p.u) >= hull.ring.widthM / 2 || isSimWaterPosInOneillWindow(hull.ring, p))
          return false;
        const sample = water.waterAt(p.ts0, p.s, p.u);
        if (
          sample.kind !== 'sea' ||
          sample.surfaceM !== surface ||
          !Number.isFinite(sample.depthM) ||
          sample.depthM < draft + 0.1
        )
          return false;
        const bed = ground.heightAt(p.ts0, p.s, p.u);
        if (!Number.isFinite(bed) || surface - bed < draft + 0.1) return false;
      }
    pos.h = surface - draft;
    return true;
  } catch {
    return false;
  }
}

function axis(value: number) {
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

/** True instead of a walk/swim step, never in addition to it. */
export function stepShoreHull(
  world: World,
  dt: number,
  getGround: (world: World, ring: RingSpec) => Ground,
): boolean {
  const hull = currentHull(world);
  if (!hull || hull.moored) return false;
  const eye = world.view.pos;
  const { pos, ring } = hull;
  if (!onDeck(world, hull)) {
    hull.moored = true;
    hull.speedMps = 0;
    return false;
  }
  resetWaterIfPresent(world);
  const { moveY, moveX } = world.input.cur;
  const target = axis(moveY) * 6;
  const speed = hull.speedMps;
  const braking = speed * target < 0 || Math.abs(target) < Math.abs(speed);
  // Even an oversized tick cannot advance the keel by more than 20 cm.
  const seconds = Math.min(dt, 1 / 30);
  const limit = (braking ? 5 : 2.5) * seconds;
  const nextSpeed = speed + Math.max(-limit, Math.min(limit, target - speed));
  const turn = axis(moveX) * seconds;
  const yaw = wrapAngle(hull.yaw + turn);
  const distance = nextSpeed * seconds;
  const next = wrapPos(
    { ...pos, s: pos.s + distance * Math.cos(yaw), u: pos.u + distance * Math.sin(yaw) },
    ring.circumferenceM,
  );
  const ground = getGround(world, ring);
  if (!floatHull(world, ground, hull, next, yaw)) {
    hull.speedMps = 0;
    hull.grounded = true;
    return true;
  }
  hull.grounded = false;
  hull.pos = next;
  hull.yaw = yaw;
  hull.speedMps = nextSpeed;
  Object.assign(eye, next, { h: deckHeight(hull) + EYE_HEIGHT_M });
  world.view.yaw = wrapAngle(world.view.yaw + turn);
  return true;
}

/** Detached render data. Wake starts at the trailing end and points against travel. */
export function shoreHull(world: World) {
  const hull = currentHull(world);
  if (!hull) return null;
  const { pos, yaw, speedMps, moored, grounded, model } = hull;
  const { halfLength, draft } = hulls[model];
  const aft = -Math.sign(speedMps);
  const s = aft * Math.cos(yaw),
    u = aft * Math.sin(yaw);
  const wake =
    speedMps === 0
      ? null
      : {
          pos: wrapPos(
            { ...pos, s: pos.s + s * halfLength, u: pos.u + u * halfLength, h: pos.h + draft },
            hull.ring.circumferenceM,
          ),
          s,
          u,
        };
  return { model, pos: { ...pos }, yaw, speedMps, moored, grounded, wake };
}
