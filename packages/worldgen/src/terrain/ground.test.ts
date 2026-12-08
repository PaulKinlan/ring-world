import { floorMod, type RingPos, TILE_BASE_M, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { createWater } from '../water/index.ts';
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
    // Capsule foot rests at or above center ground `g`, and its lower hemisphere touches the
    // real height field at contact offset `(-ns * r, -nu * r)` without floating or penetrating.
    const r = 0.35;
    expect(hit.pos.h).toBeGreaterThanOrEqual(g - 1e-4);
    const contactG = ground.heightAt(ts0, s - ns * r, u - nu * r);
    expect(hit.pos.h + r * (1 - nh)).toBeCloseTo(contactG, 3);
    for (let a = 0; a < 16; a++) {
      const ang = (a * Math.PI * 2) / 16;
      for (const frac of [0.25, 0.5, 0.75, 0.95]) {
        const d = r * frac;
        const sampleG = ground.heightAt(ts0, s + Math.cos(ang) * d, u + Math.sin(ang) * d);
        const hemiH = hit.pos.h + (r - Math.sqrt(Math.max(0, r * r - d * d)));
        expect(hemiH).toBeGreaterThanOrEqual(sampleG - 2e-3);
      }
    }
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

  it('does not raise a false clearance bump over a convex river bank lip (#399)', () => {
    const { spec } = ringSpecFromName('amber-reach', presets.small);
    const ctx = ringContext(spec);
    const ground = groundFor(ctx);
    const water = createWater(ctx);
    const C = spec.circumferenceM;

    const toRing = (absS: number): [number, number] => {
      const s = floorMod(absS, C);
      const ts0 = Math.floor(s / TILE_BASE_M);
      return [ts0, s - ts0 * TILE_BASE_M];
    };

    // River from #399: amber-reach (small) at s = 10,476,000 m, u = 7,875 m.
    const riverS = 10_476_000;
    const riverU = 7875;
    const [rTs0, rS] = toRing(riverS);
    const wb = water.waterAt(rTs0, rS, riverU);
    const flow = Math.hypot(wb.flowS, wb.flowU);
    expect(wb.kind).toBe('river');

    const nS = -wb.flowU / flow;
    const nU = wb.flowS / flow;
    let edgeD = 0;
    for (; edgeD < 100; edgeD += 0.5) {
      const [t, s] = toRing(riverS + nS * edgeD);
      if (water.waterAt(t, s, riverU + nU * edgeD).kind === 'none') break;
    }

    // Walk across the bank top and over the convex lip toward the water, checking the resting
    // foot height from vertical sweeps at every 0.1 m. The resting foot height must never
    // exceed the highest actual ground anywhere under the capsule's radius (0.35 m).
    const r = 0.35;
    for (let offset = 3.0; offset >= -0.5; offset -= 0.1) {
      const absS = riverS + nS * (edgeD + offset);
      const u = riverU + nU * (edgeD + offset);
      const [ts0, s] = toRing(absS);
      const g = ground.heightAt(ts0, s, u);
      const drop = ground.sweepCapsule({ ts0, s, u, h: g + 2 }, { ts0, s, u, h: g - 2 }, r, 1.8);
      expect(drop.hitNormal).toBeDefined();

      // True upper bound on resting foot height: max actual ground anywhere in the footprint disk.
      let maxFootprintG = g;
      for (let a = 0; a < 16; a++) {
        const ang = (a * Math.PI * 2) / 16;
        for (const frac of [0.25, 0.5, 0.75, 1.0]) {
          const d = r * frac;
          const [t2, s2] = toRing(absS + Math.cos(ang) * d);
          const g2 = ground.heightAt(t2, s2, u + Math.sin(ang) * d);
          if (g2 > maxFootprintG) maxFootprintG = g2;
        }
      }
      expect(drop.pos.h).toBeLessThanOrEqual(maxFootprintG + 1e-3);
    }
  });
});
