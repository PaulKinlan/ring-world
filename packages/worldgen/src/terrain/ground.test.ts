import { type RingPos, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { groundFor } from './ground.ts';
import { heightAt } from './layers.ts';

describe('groundFor', () => {
  it('matches heightAt and stops a falling capsule at ground contact with unit normal', () => {
    const { spec } = ringSpecFromName('ground-small', presets.small);
    const ctx = ringContext(spec);
    const ground = groundFor(ctx);

    const ts0 = 42;
    const s = 13.5;
    const u = 1200;
    const g = ground.heightAt(ts0, s, u);
    expect(g).toBe(heightAt(ctx, ts0, s, u));

    const from: RingPos = { ts0, s, u, h: g + 10 };
    const to: RingPos = { ts0, s, u, h: g - 5 };
    const hit = ground.sweepCapsule(from, to, 0.35, 1.8);

    expect(hit.hitNormal).toBeDefined();
    if (!hit.hitNormal) throw new Error('unreachable');
    const [ns, nu, nh] = hit.hitNormal;
    expect(Math.hypot(ns, nu, nh)).toBeCloseTo(1, 10);
    expect(nh).toBeGreaterThan(0);
    // Capsule foot rests on or slightly above g (by r*(1/nh - 1) on a slope).
    const expectedFoot = g + 0.35 * (1 / nh - 1);
    expect(hit.pos.h).toBeCloseTo(expectedFoot, 3);
  });

  it('allows jumping upward from ground contact and unobstructed sweeps in air', () => {
    const { spec } = ringSpecFromName('ground-jump', presets.tuned);
    const ctx = ringContext(spec);
    const ground = groundFor(ctx);

    const g = ground.heightAt(5, 10, 0);
    // Free-air sweep above terrain has no hitNormal.
    const air = ground.sweepCapsule(
      { ts0: 5, s: 10, u: 0, h: g + 50 },
      { ts0: 5, s: 12, u: 1, h: g + 49 },
      0.35,
      1.8,
    );
    expect(air.hitNormal).toBeUndefined();
    expect(air.pos.s).toBeCloseTo(12, 10);
    expect(air.pos.h).toBeCloseTo(g + 49, 10);

    // Jumping upward from resting on the ground moves freely without sticking at t = 0.
    const landed = ground.sweepCapsule(
      { ts0: 5, s: 10, u: 0, h: g + 2 },
      { ts0: 5, s: 10, u: 0, h: g - 1 },
      0.35,
      1.8,
    );
    const jump = ground.sweepCapsule(
      landed.pos,
      { ...landed.pos, h: landed.pos.h + 1.2 },
      0.35,
      1.8,
    );
    expect(jump.hitNormal).toBeUndefined();
    expect(jump.pos.h).toBeCloseTo(landed.pos.h + 1.2, 6);
  });

  it('sweeps cleanly across the s = 0 wrap boundary without jumping', () => {
    const { spec } = ringSpecFromName('ground-wrap', presets.great);
    const ctx = ringContext(spec);
    const ground = groundFor(ctx);
    const count0 = tilesAround(0, spec.circumferenceM);

    const from: RingPos = { ts0: count0 - 1, s: 63.5, u: 0, h: 5000 };
    const to: RingPos = { ts0: 0, s: 0.5, u: 0, h: 5000 };
    const res = ground.sweepCapsule(from, to, 0.35, 1.8);
    expect(res.hitNormal).toBeUndefined();
    expect(res.pos.ts0).toBe(0);
    expect(res.pos.s).toBeCloseTo(0.5, 10);

    // Drop right on the wrap seam s = 63.9 -> s = 0.1.
    const gWrap = ground.heightAt(0, 0, 0);
    const drop = ground.sweepCapsule(
      { ts0: count0 - 1, s: 63.9, u: 0, h: gWrap + 3 },
      { ts0: 0, s: 0.1, u: 0, h: gWrap - 3 },
      0.35,
      1.8,
    );
    expect(drop.hitNormal).toBeDefined();
    expect(drop.pos.ts0 === count0 - 1 || drop.pos.ts0 === 0).toBe(true);
  });

  it('stops against both rim walls at u = ±(widthM / 2 - radiusM)', () => {
    const { spec } = ringSpecFromName('ground-rim', presets.bishop);
    const ctx = ringContext(spec);
    const ground = groundFor(ctx);
    const halfW = spec.widthM * 0.5;
    const r = 0.4;

    const north = ground.sweepCapsule(
      { ts0: 0, s: 10, u: halfW - 2, h: 10_000 },
      { ts0: 0, s: 10, u: halfW + 5, h: 10_000 },
      r,
      1.8,
    );
    expect(north.hitNormal).toEqual([0, -1, 0]);
    expect(north.pos.u).toBeCloseTo(halfW - r, 6);

    const south = ground.sweepCapsule(
      { ts0: 0, s: 10, u: -halfW + 2, h: 10_000 },
      { ts0: 0, s: 10, u: -halfW - 5, h: 10_000 },
      r,
      1.8,
    );
    expect(south.hitNormal).toEqual([0, 1, 0]);
    expect(south.pos.u).toBeCloseTo(-halfW + r, 6);
  });

  it('recovers an embedded capsule cleanly whether stationary or sweeping upward', () => {
    const { spec } = ringSpecFromName('ground-embed', presets.small);
    const ctx = ringContext(spec);
    const ground = groundFor(ctx);
    const g = ground.heightAt(0, 20, 0);

    // Zero-length sweep while embedded lifts back onto the surface.
    const stationary = ground.sweepCapsule(
      { ts0: 0, s: 20, u: 0, h: g - 2 },
      { ts0: 0, s: 20, u: 0, h: g - 2 },
      0.35,
      1.8,
    );
    expect(stationary.hitNormal).toBeDefined();
    expect(stationary.pos.h).toBeGreaterThanOrEqual(g - 1e-4);

    // Upward sweep starting 2 m below ground and ending 1.9 m below ground resolves initial
    // penetration and makes upward progress instead of staying stuck underground.
    const upward = ground.sweepCapsule(
      { ts0: 0, s: 20, u: 0, h: g - 2 },
      { ts0: 0, s: 20, u: 0, h: g - 1.9 },
      0.35,
      1.8,
    );
    expect(upward.pos.h).toBeGreaterThanOrEqual(g + 0.05);
  });
});
