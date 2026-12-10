import { type RingPos, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { groundFor, groundFromHeight } from './ground.ts';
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
    // Capsule foot rests at or above g and satisfies exact 3D hemisphere contact z + r * (nh - 1).
    const zContact = ground.heightAt(ts0, s - 0.35 * ns, u - 0.35 * nu);
    expect(hit.pos.h).toBeGreaterThanOrEqual(g - 1e-4);
    expect(hit.pos.h).toBeCloseTo(zContact + 0.35 * (nh - 1), 3);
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

  it('matches analytic tangent clearance on planar slopes, rolls convex bank lips without lift, and stops cleanly on vertical walls', () => {
    const C = 16 * 64;
    const halfW = 1000;
    const flatHeight = 4;

    // 1. Uniform planar tilted slope (0.6 m/m along +s): exact foot = g + r * (1 / nh - 1).
    const planar = groundFromHeight(C, halfW, (ts0, s) => (ts0 * 64 + s) * 0.6);
    const gPlanar = planar.heightAt(0, 10, 0);
    const planarHit = planar.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: gPlanar + 5 },
      { ts0: 0, s: 10, u: 0, h: gPlanar - 2 },
      0.35,
      1.8,
    );
    expect(planarHit.hitNormal).toBeDefined();
    if (!planarHit.hitNormal) throw new Error('unreachable');
    const planarNh = planarHit.hitNormal[2];
    expect(planarNh).toBeCloseTo(1 / Math.hypot(0.6, 1), 4);
    expect(planarHit.pos.h).toBeCloseTo(gPlanar + 0.35 * (1 / planarNh - 1), 3);

    // 2. Convex bank lip (flat top at 4 m -> -0.8 m/m downward slope for s > 20):
    // horizontal sweeps approaching and crossing s = 20 must never lift above 4 m or block.
    const lip = groundFromHeight(C, halfW, (ts0, s) => {
      const x = ts0 * 64 + s;
      return x <= 20 ? flatHeight : flatHeight - (x - 20) * 0.8;
    });
    for (let x = 19.4; x <= 20.02; x += 0.02) {
      const hit = lip.sweepCapsule(
        { ts0: 0, s: x, u: 0, h: flatHeight },
        { ts0: 0, s: x + 0.025, u: 0, h: flatHeight },
        0.35,
        1.8,
      );
      expect(hit.pos.h).toBeLessThanOrEqual(flatHeight + 1e-4);
      expect(hit.pos.s - x).toBeGreaterThan(0.024);
      expect(hit.hitNormal).toBeUndefined();
    }

    // 3. Vertical cliff wall (2 m step at s >= 3): approaching from outside the 0.35 m radius
    // detects contact right at s = 2.65 with zero lift and vertical wall normal (nh = 0).
    const wall = groundFromHeight(C, halfW, (ts0, s) => (ts0 * 64 + s >= 3 ? 2 : 0));
    const wallApproach = wall.sweepCapsule(
      { ts0: 0, s: 2.6, u: 0, h: 0 },
      { ts0: 0, s: 2.7, u: 0, h: 0 },
      0.35,
      1.8,
    );
    expect(wallApproach.hitNormal).toBeDefined();
    expect(wallApproach.hitNormal?.[2]).toBeCloseTo(0, 6);
    expect(wallApproach.pos.h).toBeCloseTo(0, 6);
    expect(wallApproach.pos.s).toBeCloseTo(2.65, 2);
    expect(wallApproach.pos.s).toBeLessThanOrEqual(2.651);

    const wallHit = wall.sweepCapsule(
      { ts0: 0, s: 2.7, u: 0, h: 0 },
      { ts0: 0, s: 2.9, u: 0, h: 0 },
      0.35,
      1.8,
    );
    expect(wallHit.hitNormal).toBeDefined();
    expect(wallHit.hitNormal?.[2]).toBeCloseTo(0, 6);
    expect(wallHit.pos.h).toBeCloseTo(0, 6);
    expect(wallHit.pos.s).toBeLessThanOrEqual(2.701);

    // 4. Diagonal vertical wall (s + u >= 6 * SQRT1_2): forward outer probe stops outside wall.
    const diagWall = groundFromHeight(C, halfW, (ts0, s, u) =>
      (ts0 * 64 + s + u) * Math.SQRT1_2 >= 3 ? 2 : 0,
    );
    const diagFrom = { ts0: 0, s: 2.55 * Math.SQRT1_2, u: 2.55 * Math.SQRT1_2, h: 0 };
    const diagTo = { ts0: 0, s: 2.75 * Math.SQRT1_2, u: 2.75 * Math.SQRT1_2, h: 0 };
    const diagHit = diagWall.sweepCapsule(diagFrom, diagTo, 0.35, 1.8);
    expect(diagHit.hitNormal).toBeDefined();
    expect(diagHit.hitNormal?.[2]).toBeCloseTo(0, 6);
    expect(diagHit.pos.h).toBeCloseTo(0, 6);
    expect((diagHit.pos.s + diagHit.pos.u) * Math.SQRT1_2).toBeLessThanOrEqual(2.651);
  });

  it('never escapes rim walls during penetration recovery and guards non-finite inputs (#641)', () => {
    const C = 16 * 64;
    const halfW = 1000;
    const r = 0.4;
    const uLimit = halfW - r;
    // Vertical cliff facing +u at u <= 999.25 right beside the north rim wall (uLimit = 999.6).
    const cliffNearRim = groundFromHeight(C, halfW, (_ts0, _s, u) => (u <= 999.25 ? 2 : 0));

    // Embedded in the cliff while sweeping outward toward the rim (target within uLimit):
    // lateral penetration push + sweep must clamp cleanly to uLimit instead of escaping past it.
    const pushedWithin = cliffNearRim.sweepCapsule(
      { ts0: 0, s: 10, u: 999.4, h: 0 },
      { ts0: 0, s: 10, u: 999.55, h: 0 },
      r,
      1.8,
    );
    expect(pushedWithin.pos.u).toBeLessThanOrEqual(uLimit + 1e-9);
    expect(pushedWithin.hitNormal).toEqual([0, -1, 0]);

    // Embedded in the cliff while sweeping beyond uLimit: recomputed tMax must clamp to uLimit.
    const pushedPast = cliffNearRim.sweepCapsule(
      { ts0: 0, s: 10, u: 999.45, h: 0 },
      { ts0: 0, s: 10, u: 999.9, h: 0 },
      r,
      1.8,
    );
    expect(pushedPast.pos.u).toBeLessThanOrEqual(uLimit + 1e-9);
    expect(pushedPast.hitNormal).toEqual([0, -1, 0]);

    // Stationary recovery near the rim wall also stays within [-uLimit, uLimit].
    const cliffAtRim = groundFromHeight(C, halfW, (_ts0, _s, u) => (u <= 999.4 ? 2 : 0));
    const stationary = cliffAtRim.sweepCapsule(
      { ts0: 0, s: 10, u: 999.5, h: 0 },
      { ts0: 0, s: 10, u: 999.5, h: 0 },
      r,
      1.8,
    );
    expect(stationary.pos.u).toBeLessThanOrEqual(uLimit + 1e-9);

    // Non-finite `to`, `from`, or `radiusM` never teleport to NaN/Infinity.
    const flat = groundFromHeight(C, halfW, () => 5);
    const badTo = flat.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: 10 },
      { ts0: 0, s: Number.NaN, u: 0, h: 10 },
      0.35,
      1.8,
    );
    expect(badTo.pos).toEqual({ ts0: 0, s: 10, u: 0, h: 10 });

    const badFrom = flat.sweepCapsule(
      { ts0: 0, s: 10, u: Number.POSITIVE_INFINITY, h: 10 },
      { ts0: 0, s: 12, u: 0, h: 10 },
      0.35,
      1.8,
    );
    expect(Number.isFinite(badFrom.pos.u)).toBe(true);
    expect(Number.isFinite(badFrom.pos.h)).toBe(true);

    const badRadius = flat.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: 10 },
      { ts0: 0, s: 12, u: 0, h: 10 },
      Number.NaN,
      1.8,
    );
    expect(badRadius.pos).toEqual({ ts0: 0, s: 12, u: 0, h: 10 });
  });

  it('guards huge finite sweep deltas against norm overflow and NaN/Infinity positions (#899)', () => {
    const C = 262_144;
    const halfW = 1000;
    const r = 0.35;
    const uLimit = halfW - r;
    const flat = groundFromHeight(C, halfW, () => 5);

    // Opposing 1e308 finite endpoints overflow `du = to.u - from.u` and `dh = to.h - from.h` to Infinity.
    const opposing = flat.sweepCapsule(
      { ts0: 0, s: 10, u: -1e308, h: -1e308 },
      { ts0: 0, s: 10, u: 1e308, h: 1e308 },
      r,
      1.8,
    );
    expect(Number.isFinite(opposing.pos.ts0)).toBe(true);
    expect(Number.isFinite(opposing.pos.s)).toBe(true);
    expect(Number.isFinite(opposing.pos.u)).toBe(true);
    expect(Number.isFinite(opposing.pos.h)).toBe(true);
    expect(Math.abs(opposing.pos.u)).toBeLessThanOrEqual(uLimit + 1e-9);

    // Pure vertical opposing extremes (`dh = Infinity`) must stay finite.
    const vertExtreme = flat.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: -1e308 },
      { ts0: 0, s: 10, u: 0, h: 1e308 },
      r,
      1.8,
    );
    expect(Number.isFinite(vertExtreme.pos.h)).toBe(true);

    // Huge finite `du = 1e200` (where `du * du` overflows float64) hitting a wall before the rim
    // must still march cleanly and stop at the wall instead of skipping the march loop with NaN steps.
    const wallAt50 = groundFromHeight(C, halfW, (_ts0, _s, u) => (u >= 50 ? 20 : 0));
    const hugeOutward = wallAt50.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: 1 },
      { ts0: 0, s: 10, u: 1e200, h: 1 },
      r,
      1.8,
    );
    expect(Number.isFinite(hugeOutward.pos.u)).toBe(true);
    expect(hugeOutward.pos.u).toBeLessThanOrEqual(50);
    expect(hugeOutward.hitNormal).toBeDefined();

    // Starting on the rim boundary with huge finite `du = 1e200` (`tMax = 0`, `dist = 1e200`)
    // must return a finite position clamped at `uLimit` without `Infinity * 0 = NaN`.
    const onRimHuge = flat.sweepCapsule(
      { ts0: 0, s: 10, u: uLimit, h: 10 },
      { ts0: 0, s: 10, u: 1e200, h: 10 },
      r,
      1.8,
    );
    expect(Number.isFinite(onRimHuge.pos.u)).toBe(true);
    expect(Number.isFinite(onRimHuge.pos.h)).toBe(true);
    expect(onRimHuge.pos.u).toBeCloseTo(uLimit, 6);
  });

  it('guards nullish from/to, degenerate dims, extreme ts0 overflow, and NaN height samplers (#1917)', () => {
    const flat = groundFromHeight(262_144, 500, () => 0);

    // 1. Nullish from / to never throw.
    const nullFrom = flat.sweepCapsule(
      null as unknown as RingPos,
      { ts0: 0, s: 10, u: 0, h: 5 },
      0.35,
      1.8,
    );
    expect(Number.isFinite(nullFrom.pos.s)).toBe(true);

    const nullTo = flat.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: 5 },
      null as unknown as RingPos,
      0.35,
      1.8,
    );
    expect(Number.isFinite(nullTo.pos.s)).toBe(true);

    // 2. Degenerate circumferenceM <= 0 / halfWidthM < 0 never produce NaN.
    const badGround = groundFromHeight(0, -10, () => 0);
    const badHit = badGround.sweepCapsule(
      { ts0: 1, s: 5, u: 2, h: 10 },
      { ts0: 1, s: 6, u: 2, h: 10 },
      0.35,
      1.8,
    );
    expect(Number.isFinite(badHit.pos.ts0)).toBe(true);
    expect(Number.isFinite(badHit.pos.s)).toBe(true);

    // 3. Extreme finite ts0 (1e308) stays strictly finite across sweepCapsule.
    const extHit = flat.sweepCapsule(
      { ts0: 1e308, s: 10, u: 0, h: 5 },
      { ts0: 1e308, s: 12, u: 0, h: 5 },
      0.35,
      1.8,
    );
    expect(Number.isFinite(extHit.pos.ts0)).toBe(true);
    expect(Number.isFinite(extHit.pos.s)).toBe(true);
    expect(Number.isFinite(extHit.pos.h)).toBe(true);

    // 4. Non-finite height sampler never poisons returned pos or hitNormal with NaN.
    const nanGround = groundFromHeight(262_144, 500, () => Number.NaN);
    const nanHit = nanGround.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: 5 },
      { ts0: 0, s: 12, u: 0, h: 3 },
      0.35,
      1.8,
    );
    expect(Number.isFinite(nanHit.pos.s)).toBe(true);
    expect(Number.isFinite(nanHit.pos.h)).toBe(true);
  });

  it('reports accurate local slope normals across concave valleys, small ridge crests, and gentle slopes (#4785)', () => {
    const C = 16 * 64;
    const halfW = 1000;
    const r = 0.35;

    // 1. Concave V-valley crease where +-rOuter straddles the trough and inverts the wide gradient:
    // behind x = -0.2 slopes up steeply (-0.4 m/m), ahead of x = -0.2 rises gently (+0.105 m/m).
    const valley = groundFromHeight(C, halfW, (ts0, s) => {
      const x = ts0 * 64 + s - 10;
      return x < -0.2 ? 10 - 0.4 * (x + 0.2) : 10 + 0.105 * (x + 0.2);
    });
    const gVal = valley.heightAt(0, 10, 0);
    const valHit = valley.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: gVal + 0.002 },
      { ts0: 0, s: 10.08, u: 0, h: gVal + 0.002 },
      r,
      1.8,
    );
    expect(valHit.hitNormal).toBeDefined();
    // Must see the real +0.105 uphill slope ahead (ns ~ -0.104), never flat [0,0,1] or inverted ns > 0.
    expect(valHit.hitNormal?.[0] ?? 0).toBeLessThan(-0.07);
    expect(valHit.hitNormal?.[2] ?? 0).toBeGreaterThan(0.95);

    // 2. Small ridge crest/bump at +0.2 m along pure cardinal -u whose +-rOuter cardinals sit lower:
    // forward cardinal mid-radius probe must detect the bump and report its tilted normal.
    const bump = groundFromHeight(C, halfW, (_ts0, _s, u) => {
      const d = u + 0.2;
      return 10 + 0.08 * Math.exp(-(d * d) / (2 * 0.14 * 0.14));
    });
    const gBump = bump.heightAt(0, 10, 0);
    const bumpHit = bump.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: gBump + 0.002 },
      { ts0: 0, s: 10, u: -0.08, h: gBump + 0.002 },
      r,
      1.8,
    );
    expect(bumpHit.hitNormal).toBeDefined();
    expect(bumpHit.hitNormal?.[1] ?? 0).toBeGreaterThan(0.08);
    expect(bumpHit.hitNormal?.[2] ?? 0).toBeGreaterThan(0.9);

    // 3. Very gentle 0.3-degree slope (tan = 0.005) must still report its tilted normal instead of [0,0,1].
    const gentle = groundFromHeight(C, halfW, (ts0, s) => (ts0 * 64 + s) * 0.005);
    const gGentle = gentle.heightAt(0, 10, 0);
    const gentleHit = gentle.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: gGentle + 1 },
      { ts0: 0, s: 10, u: 0, h: gGentle - 1 },
      r,
      1.8,
    );
    expect(gentleHit.hitNormal).toBeDefined();
    expect(gentleHit.hitNormal?.[0] ?? 0).toBeLessThan(-0.003);
    expect(gentleHit.hitNormal?.[2] ?? 0).toBeGreaterThan(0.9999);
  });
});
