import { CIRC_QUANTUM_M, deltaPosS, type Ground, type RingPos, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { createFlatGround, createHeightFieldGround, MAX_WALKABLE_SLOPE_RAD } from './capsule.ts';
import { resolvePlacement, safePlacement } from './place.ts';

const C = 16 * CIRC_QUANTUM_M;

function signedS(ts0: number, s: number): number {
  return deltaPosS({ ts0: 0, s: 0, u: 0, h: 0 }, { ts0, s, u: 0, h: 0 }, C);
}

describe('safePlacement', () => {
  it('keeps requested alt= height in flight when clear above ground and water', () => {
    const ground = createFlatGround(C, 20);
    const target: RingPos = { ts0: 5, s: 12, u: -30, h: 0 };

    const res = resolvePlacement(ground, target, { altM: 120, circumferenceM: C });
    expect(res.mode).toBe('fly');
    expect(res.exact).toBe(true);
    expect(res.pos).toEqual({ ts0: 5, s: 12, u: -30, h: 120 });

    const pos = safePlacement(ground, target, { altM: 120, circumferenceM: C });
    expect(pos.h).toBe(120);
  });

  it('keeps requested alt= in flight over ocean when above water level', () => {
    const ocean = createFlatGround(C, -50);
    const target: RingPos = { ts0: 1, s: 10, u: 0, h: 0 };
    const res = resolvePlacement(ocean, target, { altM: 80, circumferenceM: C });
    expect(res.mode).toBe('fly');
    expect(res.pos.h).toBe(80);
  });

  it('falls back to ground when alt= is below ground or below water', () => {
    const ground = createFlatGround(C, 50);
    const target: RingPos = { ts0: 2, s: 8, u: 4, h: 0 };

    const belowGround = resolvePlacement(ground, target, { altM: 25, circumferenceM: C });
    expect(belowGround.mode).toBe('walk');
    expect(belowGround.pos.h).toBeCloseTo(50, 6);
    expect(belowGround.pos.ts0).toBe(2);
    expect(belowGround.pos.s).toBeCloseTo(8, 6);
    expect(belowGround.pos.u).toBeCloseTo(4, 6);

    const atGround = safePlacement(ground, target, { altM: 50, circumferenceM: C });
    expect(atGround.h).toBeCloseTo(50, 6);

    // Underwater alt= over an ocean near a shore falls back to dry land.
    const coast = createHeightFieldGround((ts0, s) => {
      const x = signedS(ts0, s);
      return x < 10 ? -20 : 12;
    }, C);
    const underWater = resolvePlacement(
      coast,
      { ts0: 0, s: 2, u: 0, h: 0 },
      {
        altM: -5,
        circumferenceM: C,
      },
    );
    expect(underWater.mode).toBe('walk');
    expect(underWater.pos.h).toBeGreaterThan(0);
    expect(signedS(underWater.pos.ts0, underWater.pos.s)).toBeGreaterThanOrEqual(10);
  });

  it('skips excavated candidates until the capsule finds support', () => {
    const flat = createFlatGround(C, 15);
    const dug: Ground = {
      heightAt: flat.heightAt,
      sweepCapsule: (from, to, radius, height) =>
        to.s < 10 ? { pos: to } : flat.sweepCapsule(from, to, radius, height),
    };
    const target = { ts0: 0, s: 8, u: 0, h: 0 };
    expect(resolvePlacement(dug, target, { circumferenceM: C })).toEqual({
      mode: 'walk',
      exact: false,
      pos: { ...target, s: 10, h: 15 },
    });
  });

  it('moves out of water to nearest dry walkable ground', () => {
    // Sea for s < 15 (h = -10), dry flat beach for s >= 15 (h = 5).
    const coast = createHeightFieldGround((ts0, s) => (signedS(ts0, s) < 15 ? -10 : 5), C);
    const target: RingPos = { ts0: 0, s: 5, u: 0, h: 0 };

    const pos = safePlacement(coast, target, { circumferenceM: C });
    expect(pos.h).toBeGreaterThan(0);
    expect(signedS(pos.ts0, pos.s)).toBeGreaterThanOrEqual(15);
  });

  it('moves off slopes too steep to stand on (> 45 deg) onto walkable ground', () => {
    // Steep 70-degree cliff between s = -20 and s = 20, flat plateau at s >= 20.
    const steep = Math.tan((70 * Math.PI) / 180);
    const cliff = createHeightFieldGround((ts0, s) => {
      const x = signedS(ts0, s);
      if (x < 20) return 50 + x * steep;
      return 50 + 20 * steep;
    }, C);

    const target: RingPos = { ts0: 0, s: 10, u: 0, h: 0 };
    const pos = safePlacement(cliff, target, { circumferenceM: C });
    const placedS = signedS(pos.ts0, pos.s);
    expect(placedS).toBeGreaterThanOrEqual(20);
    // Verify slope at placed spot is walkable.
    const eps = 0.5;
    const dh = Math.abs(
      cliff.heightAt(pos.ts0, pos.s + eps, pos.u) - cliff.heightAt(pos.ts0, pos.s - eps, pos.u),
    );
    expect(dh / (2 * eps)).toBeLessThanOrEqual(Math.tan(MAX_WALKABLE_SLOPE_RAD) + 1e-4);
  });

  it('searches cleanly across the s = 0 wrap seam', () => {
    // Water everywhere except dry plateau just past s = 0 (at ts0 = 0, s in [2, 30]).
    const wrapIsland = createHeightFieldGround((ts0, s) => {
      const x = signedS(ts0, s);
      return x >= 2 && x <= 30 ? 8 : -15;
    }, C);
    const lastTs0 = C / TILE_BASE_M - 1;
    const target: RingPos = { ts0: lastTs0, s: TILE_BASE_M - 4, u: 0, h: 0 };

    const pos = safePlacement(wrapIsland, target, { circumferenceM: C });
    expect(pos.ts0).toBe(0);
    expect(pos.s).toBeGreaterThanOrEqual(2);
    expect(pos.s).toBeLessThan(TILE_BASE_M);
    expect(pos.h).toBeCloseTo(8, 3);
  });

  it('works without circumferenceM option and falls back to clear flight if all ocean or all cliff', () => {
    const dry = createFlatGround(C, 10);
    const pos = safePlacement(dry, { ts0: 3, s: 70, u: 1, h: 0 }, {});
    expect(pos.ts0).toBe(4);
    expect(pos.s).toBeCloseTo(6, 9);
    expect(pos.h).toBeCloseTo(10, 6);

    const allOcean = createFlatGround(C, -100);
    const oceanFallback = resolvePlacement(
      allOcean,
      { ts0: 0, s: 10, u: 0, h: 0 },
      {
        circumferenceM: C,
        maxSearchRadiusM: 16,
      },
    );
    expect(oceanFallback.mode).toBe('fly');
    expect(oceanFallback.exact).toBe(false);
    expect(oceanFallback.pos.h).toBeGreaterThan(0);

    const steep = Math.tan((70 * Math.PI) / 180);
    const allCliff = createHeightFieldGround((ts0, s) => 50 + signedS(ts0, s) * steep, C);
    const cliffFallback = resolvePlacement(
      allCliff,
      { ts0: 0, s: 10, u: 0, h: 0 },
      {
        circumferenceM: C,
        maxSearchRadiusM: 16,
      },
    );
    expect(cliffFallback.mode).toBe('fly');
    expect(cliffFallback.exact).toBe(false);
    expect(cliffFallback.pos.h).toBeGreaterThan(allCliff.heightAt(0, 10, 0));
  });

  it('handles non-finite maxSearchRadiusM and waterLevelM without hanging or emitting NaN (#581)', () => {
    const allOcean = createFlatGround(C, -100);
    const res = resolvePlacement(
      allOcean,
      { ts0: 0, s: 10, u: 0, h: 0 },
      {
        circumferenceM: C,
        maxSearchRadiusM: Number.POSITIVE_INFINITY,
        waterLevelM: Number.NaN,
      },
    );
    expect(res.mode).toBe('fly');
    expect(Number.isFinite(res.pos.s)).toBe(true);
    expect(Number.isFinite(res.pos.u)).toBe(true);
    expect(Number.isFinite(res.pos.h)).toBe(true);
  });

  it('guards non-finite target, circumferenceM, widthM, maxSlopeRad, and capsule dimensions (#845)', () => {
    const flatLand = createFlatGround(C, 12);
    const res = resolvePlacement(
      flatLand,
      { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NaN, h: Number.NEGATIVE_INFINITY },
      {
        circumferenceM: Number.NaN,
        widthM: Number.NaN,
        maxSlopeRad: Number.NaN,
        capsuleRadiusM: -1,
        capsuleHeightM: 0,
      },
    );
    expect(res.mode).toBe('walk');
    expect(Number.isFinite(res.pos.ts0)).toBe(true);
    expect(Number.isFinite(res.pos.s)).toBe(true);
    expect(Number.isFinite(res.pos.u)).toBe(true);
    expect(res.pos.h).toBeCloseTo(12, 6);

    // Out-of-range maxSlopeRad (>= pi/2 or <= 0) falls back to default slope rather than rejecting land.
    const badSlope = resolvePlacement(
      flatLand,
      { ts0: 0, s: 10, u: 500, h: 0 },
      {
        circumferenceM: C,
        widthM: 100,
        maxSlopeRad: Math.PI,
      },
    );
    expect(badSlope.mode).toBe('walk');
    expect(Math.abs(badSlope.pos.u)).toBeLessThanOrEqual(50);
  });

  it('rejects non-finite sweep hits/normals and avoids NaN in fallback flight probes (#967)', () => {
    const infNormalGround: Ground = {
      heightAt: () => 5,
      sweepCapsule: () => ({
        pos: { ts0: 0, s: 10, u: 0, h: 5 },
        hitNormal: [Number.POSITIVE_INFINITY, 0, Number.POSITIVE_INFINITY],
      }),
    };
    const infRes = resolvePlacement(
      infNormalGround,
      { ts0: 0, s: 10, u: 0, h: 0 },
      { circumferenceM: C, maxSearchRadiusM: 0 },
    );
    expect(infRes.mode).toBe('fly');
    expect(Number.isFinite(infRes.pos.h)).toBe(true);

    const nanHitGround: Ground = {
      heightAt: () => 5,
      sweepCapsule: () => ({
        pos: { ts0: 0, s: 10, u: 0, h: Number.NaN },
        hitNormal: [0, 0, 1],
      }),
    };
    const nanRes = resolvePlacement(
      nanHitGround,
      { ts0: 0, s: 10, u: 0, h: 0 },
      { circumferenceM: C, maxSearchRadiusM: 0 },
    );
    expect(nanRes.mode).toBe('fly');
    expect(Number.isFinite(nanRes.pos.ts0)).toBe(true);
    expect(Number.isFinite(nanRes.pos.s)).toBe(true);
    expect(Number.isFinite(nanRes.pos.u)).toBe(true);
    expect(Number.isFinite(nanRes.pos.h)).toBe(true);
  });

  it('bounds huge finite maxSearchRadiusM, extreme target.ts0, and overflowing fallback sweep heights (#1790)', () => {
    let heightCalls = 0;
    const allOcean: Ground = {
      heightAt: () => {
        heightCalls++;
        return -50;
      },
      sweepCapsule: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: Number.MAX_VALUE },
        hitNormal: [0, 0, 1],
      }),
    };
    const res = resolvePlacement(
      allOcean,
      { ts0: 1e308, s: 1e308, u: 1e308, h: 0 },
      {
        circumferenceM: C,
        maxSearchRadiusM: 1e308,
      },
    );
    expect(res.mode).toBe('fly');
    expect(Number.isFinite(res.pos.ts0)).toBe(true);
    expect(Number.isFinite(res.pos.s)).toBe(true);
    expect(Number.isFinite(res.pos.u)).toBe(true);
    expect(Number.isFinite(res.pos.h)).toBe(true);
    // Bounded doubling search never spins thousands of rings on 1e308 maxSearchRadiusM.
    expect(heightCalls).toBeLessThan(6000);
  });

  it('guards nullish opts/target/ground and throwing ground/water queries cleanly', () => {
    const nullRes = resolvePlacement(
      null as unknown as Ground,
      null as unknown as RingPos,
      null as unknown as Parameters<typeof resolvePlacement>[2],
    );
    expect(nullRes.mode).toBe('fly');
    expect(Number.isFinite(nullRes.pos.h)).toBe(true);

    const throwingGround: Ground = {
      heightAt() {
        throw new Error('heightAt failed');
      },
      sweepCapsule() {
        throw new Error('sweepCapsule failed');
      },
    };
    const throwingWater = {
      waterAt() {
        throw new Error('waterAt failed');
      },
    };
    const res = resolvePlacement(
      throwingGround,
      { ts0: 0, s: 10, u: 0, h: 0 },
      { circumferenceM: C, maxSearchRadiusM: 4, water: throwingWater },
    );
    expect(res.mode).toBe('fly');
    expect(Number.isFinite(res.pos.h)).toBe(true);
  });
});
