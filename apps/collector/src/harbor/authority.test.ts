import { ringSpecFromName } from '@arcward/ringspec';
import { EYE_HEIGHT_M, TICK_HZ } from '@arcward/sim';
import { createWater, groundFor, ringContext } from '@arcward/worldgen';
import { expect, it } from 'vitest';
import { HarborAuthority } from './authority.ts';

const ring = ringSpecFromName(
  'umber-reach',
  { ringClass: 'orbital' },
  { classAtmosphere: true },
).spec;
const ctx = ringContext(ring);
const ground = groundFor(ctx);
const water = createWater(ctx);
const skiff = 'umber-reach:30222';
const cat = 'umber-reach:51907';
function shore(s = 32.5, u = 1219) {
  // Stand the same 0.35 m capsule on the slope, not a point at its centre.
  const h = ground.heightAt(37, s, u);
  const start = { ts0: 37, s, u, h: 0.7 };
  const { pos } = ground.sweepCapsule(start, { ...start, h: h - 0.1 }, 0.35, 1.8);
  return { ...pos, h: pos.h + EYE_HEIGHT_M };
}
function rig(spec = ring) {
  const player = { eye: shore(), speedMps: 0, walking: true };
  const edits = { shallow: false, flooded: false };
  const harbor = new HarborAuthority(
    spec,
    ground,
    {
      waterAt(ts0, s, u) {
        const sample = water.waterAt(ts0, s, u);
        if (edits.shallow && sample.kind === 'sea') return { ...sample, depthM: 0.35 };
        if (edits.flooded && sample.kind === 'none') return { ...sample, kind: 'sea', depthM: 1 };
        return sample;
      },
    },
    (id) => (id === 'unknown' ? null : player),
  );
  return { harbor, player, edits };
}

it('serializes conflicting claims by surveyed berth and authenticated rider, not model or pose', () => {
  const { harbor, player } = rig();
  expect(harbor.board('unknown', skiff)).toBeNull();
  expect(harbor.board('a', 'craft/hydro-skiff')).toBeNull();
  expect(harbor.board('a', cat)).toBeNull();
  const first = harbor.board('a', skiff);
  expect(first).not.toBeNull();
  expect(harbor.board('b', skiff)).toBeNull();
  player.eye = shore(32, 1232);
  expect(harbor.board('a', cat)).toBeNull();
  const second = harbor.board('b', cat);
  expect(second).not.toBeNull();
  expect(harbor.snapshot(cat)?.model).toBe('craft/catamaran-sailer');
  expect(harbor.leave(second)).toEqual(player.eye);
  expect(harbor.leave(first)).toEqual(shore());
});

it('rejects terrain aliases, non-stationary approaches and insufficient keel clearance', () => {
  expect(rig({ ...ring, seed: ring.seed + 1n }).harbor.board('a', skiff)).toBeNull();
  const { harbor, player, edits } = rig();
  for (const speed of [NaN, Infinity, -1, 1]) {
    player.speedMps = speed;
    expect(harbor.board('a', skiff)).toBeNull();
  }
  player.speedMps = 0;
  player.walking = false;
  expect(harbor.board('a', skiff)).toBeNull();
  player.walking = true;
  edits.shallow = true;
  expect(harbor.board('a', skiff)).toBeNull();
  edits.shallow = false;
  expect(harbor.board('b', skiff)).not.toBeNull();
});

it('only server ticks move a craft; failed dismount retains ownership until safe shore contact', () => {
  const { harbor, edits } = rig();
  const seat = harbor.board('a', skiff);
  expect(harbor.steer(seat, NaN, 0)).toBe(false);
  expect(harbor.steer(seat, 0, 2)).toBe(false);
  for (let i = 0; i < 100; i++) expect(harbor.steer(seat, 0, 1)).toBe(true);
  expect(harbor.snapshot(skiff)?.speedMps).toBe(0);
  harbor.tick();
  expect(harbor.snapshot(skiff)?.speedMps).toBeCloseTo(2.5 / TICK_HZ);
  expect(harbor.leave(seat)).toBeNull();
  edits.shallow = true;
  harbor.tick();
  expect(harbor.snapshot(skiff)).toMatchObject({ grounded: true, speedMps: 0 });
  edits.shallow = false;
  edits.flooded = true;
  harbor.steer(seat, 0, 0);
  harbor.tick();
  expect(harbor.leave(seat)).toBeNull();
  expect(harbor.board('b', skiff)).toBeNull();
  edits.flooded = false;
  expect(harbor.leave(seat)).toEqual(shore());
  expect(harbor.board('b', skiff)).not.toBeNull();
  expect(harbor.leave(seat)).toBeNull();
});

it('resumes on the final grace tick and reverses to the original landing', () => {
  const { harbor } = rig();
  const first = harbor.board('a', skiff);
  harbor.steer(first, 0, 1);
  for (let i = 0; i < TICK_HZ / 2; i++) harbor.tick();
  harbor.disconnect(first);
  for (let i = 0; i < 10 * TICK_HZ - 1; i++) harbor.tick();
  const seat = harbor.resume('a');
  expect(harbor.steer(seat, 0, -1)).toBe(true);
  for (let i = 0; i < TICK_HZ / 2; i++) harbor.tick();
  harbor.steer(seat, 0, 0);
  for (let i = 0; i < TICK_HZ / 2; i++) harbor.tick();
  expect(harbor.snapshot(skiff)?.pos.s).toBeCloseTo(38);
  expect(harbor.leave(first)).toBeNull();
  expect(harbor.leave(seat)).toEqual(shore());
});

it('fences stale sockets, brakes during grace and recalls abandoned craft without publishing an offshore spawn', () => {
  const { harbor } = rig();
  const old = harbor.board('a', skiff);
  harbor.steer(old, 0, 1);
  for (let i = 0; i < TICK_HZ; i++) harbor.tick();
  harbor.disconnect(old);
  expect(harbor.steer(old, 0, 1)).toBe(false);
  expect(harbor.resume('b')).toBeNull();
  expect(harbor.board('b', skiff)).toBeNull();
  for (let i = 0; i < TICK_HZ; i++) harbor.tick();
  expect(harbor.snapshot(skiff)?.speedMps).toBe(0);
  const next = harbor.resume('a');
  expect(next).not.toBeNull();
  expect(harbor.resume('a')).toBeNull();
  harbor.disconnect(old);
  expect(harbor.steer(next, 0, 0)).toBe(true);
  expect(harbor.leave(next)).toBeNull(); // stopped, but away from the mooring
  harbor.disconnect(next);
  for (let i = 0; i < 10 * TICK_HZ; i++) harbor.tick();
  expect(harbor.resume('a')).toBeNull();
  expect(harbor.snapshot(skiff)).toBeNull();
  expect(harbor.board('b', skiff)).not.toBeNull();
  expect(harbor.snapshot(skiff)?.pos.s).toBe(38);
});
