// Sim-only handoff. Not an action on static model instances or a shared occupancy grant.
import { deltaPosS, type Ground, type RingPos } from '@arcward/core';
import { wrapAngle } from '../core/look.ts';
import { wrapPos } from '../core/pos.ts';
import type { World } from '../core/types.ts';
import { teleport } from '../core/world.ts';
import {
  CAPSULE_HEIGHT_M,
  CAPSULE_RADIUS_M,
  EYE_HEIGHT_M,
  isFiniteRingPos,
  isValidCircumference,
  MIN_WALKABLE_NORMAL_H,
} from '../player/capsule.ts';
import { getPlayerGround } from '../player/system.ts';
import {
  boats,
  canControl,
  currentHull,
  deckHeight,
  floatHull,
  type Hull,
  hulls,
  onDeck,
  type ShoreModel,
} from './hull.ts';
import { activeWater, isSimWaterPosInOneillWindow, resetWaterIfPresent } from './state.ts';

// Only return to the verified departure contact, not a free placement search
// (which can relocate hundreds of metres or silently switch to flight).
function shoreContact(world: World, ground: Ground, hull: Hull): RingPos | null {
  const { pos, ring, shore } = hull;
  const C = ring.circumferenceM;
  const distance = (a: RingPos, b: RingPos) => Math.hypot(deltaPosS(a, b, C), a.u - b.u);
  const deck = deckHeight(hull);
  const ds = deltaPosS(pos, shore, C);
  const du = shore.u - pos.u;
  const c = Math.cos(hull.yaw),
    s = Math.sin(hull.yaw);
  const { halfLength, halfBeam } = hulls[hull.model];
  const gap = Math.hypot(
    Math.max(0, Math.abs(ds * c + du * s) - halfLength),
    Math.max(0, Math.abs(du * c - ds * s) - halfBeam),
  );
  // At most one metre off the mooring and a five-metre gangway from hull to shore.
  if (
    distance(pos, hull.berth) > 1 ||
    gap > 5 ||
    gap < CAPSULE_RADIUS_M ||
    Math.abs(shore.h - deck) > 1 ||
    Math.abs(shore.u) + CAPSULE_RADIUS_M >= ring.widthM / 2 ||
    isSimWaterPosInOneillWindow(ring, shore)
  )
    return null;
  try {
    const water = activeWater(world)?.waterAt(shore.ts0, shore.s, shore.u);
    if (water?.kind !== 'none' || water.depthM !== 0) return null;
    const h = ground.heightAt(shore.ts0, shore.s, shore.u);
    if (!Number.isFinite(h) || Math.abs(h - shore.h) > 0.1) return null;
    const above = Math.max(deck, h) + 0.1;
    const start = { ...pos, h: deck };
    const end = { ...shore, h: above };
    const path = ground.sweepCapsule(start, end, CAPSULE_RADIUS_M, CAPSULE_HEIGHT_M);
    if (
      path.hitNormal ||
      !isFiniteRingPos(path.pos) ||
      distance(path.pos, end) > 0.001 ||
      Math.abs(path.pos.h - above) > 0.001
    )
      return null;
    const hit = ground.sweepCapsule(
      end,
      { ...shore, h: h - 0.1 },
      CAPSULE_RADIUS_M,
      CAPSULE_HEIGHT_M,
    );
    const n = hit.hitNormal;
    if (
      !n ||
      !(n[2] / Math.hypot(...n) >= MIN_WALKABLE_NORMAL_H) ||
      !isFiniteRingPos(hit.pos) ||
      distance(hit.pos, shore) > 0.001 ||
      Math.abs(hit.pos.h - h) > 0.1
    )
      return null;
    return hit.pos;
  } catch {
    return null;
  }
}

/** Start or resume the world's local hull from a nearby dry shore. Input h is ignored. */
export function boardShoreHull(
  world: World,
  model: ShoreModel,
  berth: RingPos,
  yaw: number,
): boolean {
  const ring = world.ring;
  if (
    !ring ||
    !isValidCircumference(ring.circumferenceM) ||
    !canControl(world) ||
    !isFiniteRingPos(berth) ||
    !Number.isFinite(yaw) ||
    !isFiniteRingPos(world.view.pos) ||
    !Object.hasOwn(hulls, model)
  )
    return false;
  const previous = currentHull(world);
  if (previous && (!previous.moored || previous.model !== model)) return false;
  const shore = { ...world.view.pos, h: world.view.pos.h - EYE_HEIGHT_M };
  const anchor = wrapPos({ ...berth }, ring.circumferenceM);
  const hull: Hull = {
    ring,
    model,
    berth: anchor,
    pos: previous ? { ...previous.pos } : { ...anchor },
    yaw: previous?.yaw ?? wrapAngle(yaw),
    shore,
    speedMps: 0,
    grounded: false,
    moored: false,
  };
  const ground = getPlayerGround(world, ring);
  if (!floatHull(world, ground, hull, hull.pos, hull.yaw) || !shoreContact(world, ground, hull))
    return false;
  boats.set(world, hull);
  teleport(world, { ...hull.pos, h: deckHeight(hull) + EYE_HEIGHT_M }, [hull.yaw, 0]);
  resetWaterIfPresent(world);
  return true;
}

/** Atomic: a failed contact leaves the stopped player aboard, able to manoeuvre. */
export function leaveShoreHull(world: World): boolean {
  const hull = currentHull(world);
  if (!hull || hull.moored || hull.speedMps !== 0 || !onDeck(world, hull)) return false;
  const contact = shoreContact(world, getPlayerGround(world, hull.ring), hull);
  if (!contact) return false;
  hull.moored = true;
  teleport(world, { ...contact, h: contact.h + EYE_HEIGHT_M }, [world.view.yaw, world.view.pitch]);
  resetWaterIfPresent(world);
  return true;
}
