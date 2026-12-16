import { deltaPosS, type Ground } from '@arcward/core';
import { expect, it } from 'vitest';
import { stepWorld, TICK_HZ } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import { createWorld, setRing, teleport } from '../core/world.ts';
import { createHeightFieldGround, EYE_HEIGHT_M } from '../player/capsule.ts';
import { getPlayerState, setPlayerGround } from '../player/system.ts';
import { boardShoreHull, leaveShoreHull, setWorldWater, shoreHull } from './public.ts';

const berth = { ts0: 0, s: 0, u: 0, h: 99 };
const shore = { ...berth, u: -4, h: 0.3 + EYE_HEIGHT_M };
const skiff = 'craft/hydro-skiff';
const cat = 'craft/catamaran-sailer';
function rig(depth = 3) {
  const w = createWorld([]);
  const ring = testRing();
  setRing(w, ring, shore, [0, 0]);
  const ground = createHeightFieldGround(
    (_t, _s, u) => (u <= -3.4 ? 0.3 : -depth),
    ring.circumferenceM,
  );
  setPlayerGround(w, ground);
  setWorldWater(w, {
    waterAt(t, s, u) {
      const depthM = -ground.heightAt(t, s, u);
      return {
        kind: depthM > 0 ? 'sea' : 'none',
        depthM: Math.max(0, depthM),
        surfaceM: 0,
        flowS: 5,
        flowU: 2,
      };
    },
  });
  const systems = discoverSystems();
  const consumed = { x: 0, y: 0 };
  function run(ticks: number, moveY = 0, moveX = 0) {
    for (let i = 0; i < ticks; i++) stepWorld(w, systems, input({ moveY, moveX }), consumed);
  }
  return { w, ground, run, C: ring.circumferenceM };
}

it('checks both hull drafts and rejects a shallow corner even with a deep centre', () => {
  expect(boardShoreHull(rig(0.5).w, cat, berth, 0)).toBe(false);
  for (const [id, depth, draft] of [
    [skiff, 0.5, 0.3],
    [cat, 5, 0.45],
  ] as const) {
    const { w } = rig(depth);
    expect(boardShoreHull(w, id, berth, 0)).toBe(true);
    expect(shoreHull(w)?.pos.h).toBeCloseTo(-draft);
  }
  const { w, ground } = rig();
  const height = ground.heightAt;
  ground.heightAt = (t, s, u) => (s > 3.5 && u > 1.6 ? -0.1 : height(t, s, u));
  expect(boardShoreHull(w, skiff, berth, 0)).toBe(false);
  expect(w.view.pos).toEqual(shore);
});

it('drives the occupied view across the seam, brakes, reverses home and stays moored in current', () => {
  const { w, run, C } = rig();
  expect(boardShoreHull(w, skiff, berth, Math.PI)).toBe(true);
  run(1, 1);
  const first = shoreHull(w)!.speedMps;
  run(TICK_HZ - 1, 1);
  const out = shoreHull(w)!;
  expect(first).toBeGreaterThan(0);
  expect(out.speedMps).toBeGreaterThan(first);
  expect(out.pos.ts0).toBeGreaterThan(0);
  expect(w.view.pos.s).toBe(out.pos.s);
  expect(deltaPosS(out.pos, out.wake!.pos, C)).toBeCloseTo(3.6);
  expect(leaveShoreHull(w)).toBe(false);
  run(TICK_HZ);
  expect(shoreHull(w)!.speedMps).toBe(0);
  run(TICK_HZ, -1);
  run(TICK_HZ);
  expect(deltaPosS(shoreHull(w)!.pos, berth, C)).toBeCloseTo(0);
  expect(leaveShoreHull(w)).toBe(true);
  const moored = shoreHull(w);
  expect(moored).toMatchObject({ moored: true, speedMps: 0, wake: null });
  run(TICK_HZ * 10);
  expect(shoreHull(w)).toEqual(moored);
  expect(w.view.pos.h).toBeCloseTo(shore.h);
  expect(getPlayerState(w)?.grounded).toBe(true);
});

it('stops before shore, suppresses wake and allows retreat', () => {
  const { w, run } = rig();
  expect(boardShoreHull(w, skiff, berth, 0)).toBe(true);
  run(TICK_HZ * 3, 1, -1);
  const stopped = shoreHull(w)!;
  expect(stopped).toMatchObject({ grounded: true, speedMps: 0, wake: null });
  expect(stopped.pos.u).toBeGreaterThan(-1.7);
  run(5, -1);
  expect(shoreHull(w)!.pos.u).toBeGreaterThan(stopped.pos.u);
});

it('refuses blocked gangway, missing support and flooded return without dropping the occupant', () => {
  const { w, ground } = rig();
  expect(boardShoreHull(w, skiff, berth, 0)).toBe(true);
  const eye = { ...w.view.pos };
  for (const sweepCapsule of [
    (from) => ({ pos: from, hitNormal: [0, 1, 0] }),
    (_from, to) => ({ pos: to }),
  ] as Ground['sweepCapsule'][]) {
    setPlayerGround(w, { ...ground, sweepCapsule });
    expect(leaveShoreHull(w)).toBe(false);
  }
  setPlayerGround(w, ground);
  setWorldWater(w, {
    waterAt: () => ({ kind: 'sea', depthM: 1, surfaceM: 1, flowS: 0, flowU: 0 }),
  });
  expect(leaveShoreHull(w)).toBe(false);
  expect(shoreHull(w)?.moored).toBe(false);
  expect(w.view.pos).toEqual(eye);
});

it('does not reclaim a teleported player or carry a hull to another ring', () => {
  const { w, run } = rig();
  expect(boardShoreHull(w, cat, berth, 0)).toBe(true);
  teleport(w, shore, [0, 0]);
  run(1);
  expect(shoreHull(w)?.moored).toBe(true);
  expect(w.view.pos.u).toBe(-4);
  setRing(w, testRing(), shore, [0, 0]);
  expect(shoreHull(w)).toBeNull();
});
