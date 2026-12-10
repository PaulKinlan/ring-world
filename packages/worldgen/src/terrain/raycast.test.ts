import {
  deltaPosS,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tilesAround,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import { heightAt, materialAt } from './layers.ts';
import { raycastGround } from './raycast.ts';

/**
 * Independent brute-force fine marcher used as ground truth to verify `raycastGround`
 * does not tunnel through ridges or miss hits from 2 m to 100 km altitude.
 */
function bruteForceMarch(
  ctx: RingContext,
  from: RingPos,
  dir: readonly [number, number, number],
  maxDistM: number,
  stepM: number,
): { hit: boolean; distM: number } {
  const c = ctx.spec.circumferenceM;
  const start = normalisePos(from, c);
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  const ds = dir[0] / len;
  const du = dir[1] / len;
  const dh = dir[2] / len;

  const evalAt = (t: number): number => {
    const p = normalisePos(
      { ts0: start.ts0, s: start.s + ds * t, u: start.u + du * t, h: start.h + dh * t },
      c,
    );
    return p.h - heightAt(ctx, p.ts0, p.s, p.u);
  };

  if (evalAt(0) <= 0) return { hit: true, distM: 0 };

  // Start brute-force right above maxPossibleHeightM so 100 km altitude rays stay fast in test.
  let t0 = 0;
  if (start.h > ctx.maxPossibleHeightM + 100 && dh < 0) {
    t0 = Math.max(0, (ctx.maxPossibleHeightM + 100 - start.h) / dh);
  }
  let tPrev = t0;
  for (let t = t0 + stepM; t <= maxDistM; t += stepM) {
    if (evalAt(t) <= 0) {
      let lo = tPrev;
      let hi = t;
      for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) * 0.5;
        if (evalAt(mid) > 0) lo = mid;
        else hi = mid;
      }
      return { hit: true, distM: hi };
    }
    tPrev = t;
  }
  if (evalAt(maxDistM) <= 0) {
    let lo = tPrev;
    let hi = maxDistM;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) * 0.5;
      if (evalAt(mid) > 0) lo = mid;
      else hi = mid;
    }
    return { hit: true, distM: hi };
  }
  return { hit: false, distM: 0 };
}

describe('raycastGround', () => {
  it('matches brute-force marching from 2 m to 100 km above ground', () => {
    const { spec } = ringSpecFromName('ray-test-great', presets.great);
    const ctx = ringContext(spec);
    const count0 = tilesAround(0, spec.circumferenceM);

    const cases: {
      label: string;
      ts0: number;
      s: number;
      u: number;
      altAboveGroundM: number;
      dir: [number, number, number];
      maxDistM: number;
      bruteStepM: number;
    }[] = [
      {
        label: '2 m above ground, looking down at 30 deg',
        ts0: 12345,
        s: 17.5,
        u: 4200,
        altAboveGroundM: 2,
        dir: [1, 0.2, -0.58],
        maxDistM: 200,
        bruteStepM: 0.2,
      },
      {
        label: '2 m above ground, shallow grazing ray',
        ts0: 54321,
        s: 3.25,
        u: -15000,
        altAboveGroundM: 2,
        dir: [1, 0.4, -0.04],
        maxDistM: 2000,
        bruteStepM: 0.5,
      },
      {
        label: '50 m above ground, diagonal across s = 0 wrap',
        ts0: count0 - 2,
        s: 40,
        u: 1000,
        altAboveGroundM: 50,
        dir: [1, 0.1, -0.25],
        maxDistM: 5000,
        bruteStepM: 0.5,
      },
      {
        label: '500 m above ground, angled downward',
        ts0: 999999,
        s: 10,
        u: 250000,
        altAboveGroundM: 500,
        dir: [0.8, -0.6, -0.35],
        maxDistM: 20_000,
        bruteStepM: 1,
      },
      {
        label: '10 km above ground, steep survey ray',
        ts0: count0 - 10,
        s: 12,
        u: -80000,
        altAboveGroundM: 10_000,
        dir: [0.5, 0.3, -1],
        maxDistM: 40_000,
        bruteStepM: 1,
      },
      {
        label: '100 km above ground, looking down at the ring floor',
        ts0: 777777,
        s: 0.5,
        u: 500000,
        altAboveGroundM: 100_000,
        dir: [0.25, -0.15, -1],
        maxDistM: 150_000,
        bruteStepM: 1,
      },
      {
        label: '100 km above ground, crossing s = 0 negatively',
        ts0: 5,
        s: 2,
        u: 0,
        altAboveGroundM: 100_000,
        dir: [-0.4, 0.1, -1],
        maxDistM: 160_000,
        bruteStepM: 1,
      },
    ];

    for (const tc of cases) {
      const g = heightAt(ctx, tc.ts0, tc.s, tc.u);
      const from: RingPos = { ts0: tc.ts0, s: tc.s, u: tc.u, h: g + tc.altAboveGroundM };
      const res = raycastGround(ctx, from, tc.dir, tc.maxDistM);
      const ref = bruteForceMarch(ctx, from, tc.dir, tc.maxDistM, tc.bruteStepM);

      expect(res.hit, tc.label).toBe(ref.hit);
      if (ref.hit) {
        expect(Math.abs(res.distM - ref.distM), tc.label).toBeLessThan(0.5);
        // Hit point lies on the ground surface and matches materialAt.
        const hitG = heightAt(ctx, res.pos.ts0, res.pos.s, res.pos.u);
        expect(Math.abs(res.pos.h - hitG), tc.label).toBeLessThan(0.05);
        expect(res.material, tc.label).toBe(materialAt(ctx, res.pos.ts0, res.pos.s, res.pos.u));
        // Hit position matches ray equation along wrapped s.
        const len = Math.hypot(tc.dir[0], tc.dir[1], tc.dir[2]);
        const ds = deltaPosS(from, res.pos, spec.circumferenceM);
        expect(Math.abs(ds - (tc.dir[0] / len) * res.distM), tc.label).toBeLessThan(0.01);
        expect(Math.abs(res.pos.u - from.u - (tc.dir[1] / len) * res.distM), tc.label).toBeLessThan(
          0.01,
        );
      }
    }
  });

  it('handles sky misses, underground starts, rim mountains and degenerate inputs', () => {
    const { spec } = ringSpecFromName('ray-edge-small', presets.small);
    const ctx = ringContext(spec);
    const g = heightAt(ctx, 10, 5, 0);

    // Pointing straight up into the sky misses.
    const up = raycastGround(ctx, { ts0: 10, s: 5, u: 0, h: g + 5 }, [0, 0, 1], 100_000);
    expect(up.hit).toBe(false);

    // Above maxPossibleHeightM pointing horizontally misses immediately.
    const highHoriz = raycastGround(
      ctx,
      { ts0: 10, s: 5, u: 0, h: ctx.maxPossibleHeightM + 500 },
      [1, 0, 0],
      100_000,
    );
    expect(highHoriz.hit).toBe(false);

    // Starting underground returns immediate hit at dist 0.
    const below = raycastGround(ctx, { ts0: 10, s: 5, u: 0, h: g - 10 }, [0, 0, -1], 1000);
    expect(below.hit).toBe(true);
    expect(below.distM).toBe(0);
    expect(below.pos.s).toBe(5);

    // Degenerate zero direction or non-positive maxDist misses.
    expect(raycastGround(ctx, { ts0: 10, s: 5, u: 0, h: g + 5 }, [0, 0, 0], 100).hit).toBe(false);
    expect(raycastGround(ctx, { ts0: 10, s: 5, u: 0, h: g + 5 }, [0, 0, -1], 0).hit).toBe(false);

    // Ray down onto high rim spill mountains from 100 km hits cleanly.
    const rimU = spec.widthM * 0.48;
    const rimG = heightAt(ctx, 0, TILE_BASE_M - 1, rimU);
    const rimHit = raycastGround(
      ctx,
      { ts0: 0, s: TILE_BASE_M - 1, u: rimU, h: rimG + 100_000 },
      [0, 0, -1],
      120_000,
    );
    expect(rimHit.hit).toBe(true);
    expect(Math.abs(rimHit.distM - 100_000)).toBeLessThan(0.01);
  });

  it('catches narrow grazing crest hits (< 0.25 m chord) without skipping them', () => {
    const { spec } = ringSpecFromName('ray-graze-small', presets.small);
    const ctx = ringContext(spec);
    // Find a local peak along s in a high-relief region so a horizontal ray skimming
    // just below the crest has a sub-0.25 m chord through the terrain.
    let bestS = 0;
    let bestH = Number.NEGATIVE_INFINITY;
    const ts0 = 120;
    const u = 18_000;
    for (let i = 0; i < 640; i++) {
      const s = i * 0.1;
      const h = heightAt(ctx, ts0, s, u);
      if (h > bestH) {
        bestH = h;
        bestS = s;
      }
    }
    // Refine peak to 0.01 m so we can skim 2 mm below the exact crest.
    let peakS = bestS;
    let peakH = bestH;
    for (let i = -20; i <= 20; i++) {
      const s = bestS + i * 0.01;
      const h = heightAt(ctx, ts0, s, u);
      if (h > peakH) {
        peakH = h;
        peakS = s;
      }
    }
    const startPos: RingPos = { ts0, s: peakS - 20, u, h: peakH - 0.002 };
    const startG = heightAt(ctx, startPos.ts0, startPos.s, startPos.u);
    expect(startPos.h).toBeGreaterThan(startG);

    const res = raycastGround(ctx, startPos, [1, 0, 0], 40);
    const ref = bruteForceMarch(ctx, startPos, [1, 0, 0], 40, 0.01);
    expect(ref.hit).toBe(true);
    expect(res.hit).toBe(true);
    expect(Math.abs(res.distM - ref.distM)).toBeLessThan(0.05);
  });

  it('guards non-finite origin coordinates cleanly without returning NaN hits (#641)', () => {
    const { spec } = ringSpecFromName('ray-nan-small', presets.small);
    const ctx = ringContext(spec);
    for (const bad of [
      { ts0: Number.NaN, s: 0, u: 0, h: 100 },
      { ts0: 0, s: Number.NaN, u: 0, h: 100 },
      { ts0: 0, s: 0, u: Number.POSITIVE_INFINITY, h: 100 },
      { ts0: 0, s: 0, u: 0, h: Number.NEGATIVE_INFINITY },
      { ts0: 0, s: 0, u: 0, h: Number.NaN },
    ]) {
      const res = raycastGround(ctx, bad, [1, 0, -1], 1000);
      expect(res.hit).toBe(false);
      expect(res.distM).toBe(0);
      expect(Number.isFinite(res.pos.ts0)).toBe(true);
      expect(Number.isFinite(res.pos.s)).toBe(true);
      expect(Number.isFinite(res.pos.u)).toBe(true);
      expect(Number.isFinite(res.pos.h)).toBe(true);
    }
  });

  it('normalizes extreme-magnitude non-unit direction vectors without overflow or underflow (#899)', () => {
    const { spec } = ringSpecFromName('ray-scale-small', presets.small);
    const ctx = ringContext(spec);
    const g = heightAt(ctx, 10, 5, 0);
    const from: RingPos = { ts0: 10, s: 5, u: 0, h: g + 50 };

    const ref = raycastGround(ctx, from, [0, 0, -1], 200);
    expect(ref.hit).toBe(true);

    // Huge magnitude (`dir[2]^2` overflows float64) and tiny subnormal-square magnitude
    // (`dir[2]^2` underflows to 0) must still normalize cleanly and match the unit ray.
    for (const dir of [
      [0, 0, -1e200] as const,
      [0, 0, -1e-200] as const,
      [1e200, 0, -2e200] as const,
      [1e-200, 0, -2e-200] as const,
    ]) {
      const unitRef = raycastGround(ctx, from, [dir[0] / Math.abs(dir[2]), 0, -1], 200);
      const res = raycastGround(ctx, from, dir, 200);
      expect(res.hit).toBe(unitRef.hit);
      expect(Math.abs(res.distM - unitRef.distM)).toBeLessThan(1e-6);
    }
  });

  it('guards nullish from/dir, degenerate RingContext, and extreme ts0/maxDistM float64 overflow (#1917)', () => {
    const { spec } = ringSpecFromName('ray-guard-1917', presets.small);
    const ctx = ringContext(spec);

    // 1. Nullish from / dir never throw.
    const nullFrom = raycastGround(ctx, null as unknown as RingPos, [0, 0, -1], 100);
    expect(nullFrom.hit).toBe(false);
    expect(Number.isFinite(nullFrom.pos.s)).toBe(true);

    const nullDir = raycastGround(
      ctx,
      { ts0: 0, s: 10, u: 0, h: 100 },
      null as unknown as readonly [number, number, number],
      100,
    );
    expect(nullDir.hit).toBe(false);

    // 2. Degenerate RingContext dimensions return finite miss without NaN.
    const badCtx = {
      ...ctx,
      tilesAround0: 0,
      spec: { ...ctx.spec, circumferenceM: 0 },
    };
    const badRes = raycastGround(badCtx, { ts0: 1, s: 10, u: 0, h: 100 }, [0, 0, -1], 100);
    expect(badRes.hit).toBe(false);
    expect(Number.isFinite(badRes.pos.ts0)).toBe(true);
    expect(Number.isFinite(badRes.pos.s)).toBe(true);

    // 3. Extreme finite from.ts0 (1e308) & maxDistM (1e308) stay strictly finite.
    const extTs0 = raycastGround(ctx, { ts0: 1e308, s: 10, u: 0, h: 5000 }, [0, 0, -1], 10_000);
    expect(Number.isFinite(extTs0.pos.ts0)).toBe(true);
    expect(Number.isFinite(extTs0.pos.s)).toBe(true);
    expect(Number.isFinite(extTs0.distM)).toBe(true);

    const extDist = raycastGround(
      ctx,
      { ts0: 1, s: 10, u: 0, h: ctx.maxPossibleHeightM + 1000 },
      [1, 0, -1e-295],
      1e308,
    );
    expect(Number.isFinite(extDist.pos.ts0)).toBe(true);
    expect(Number.isFinite(extDist.pos.s)).toBe(true);
    expect(Number.isFinite(extDist.pos.h)).toBe(true);
    expect(Number.isFinite(extDist.distM)).toBe(true);
  });

  it('dispatches all 26 registered world generators accurately (including Option B glass bays and slanted rays)', () => {
    const generators = listWorldGenerators();
    expect(generators.length).toBeGreaterThanOrEqual(26);

    for (const gen of generators) {
      const isCapsOnly =
        gen.id === 'oneill-banded-v1' ||
        gen.id === 'oneill-habitat-v1' ||
        (gen.supportsEnds.length === 1 && gen.supportsEnds[0] === 'caps');
      const base = structuredClone(
        ringSpecFromName(`ray-26gen-${gen.id}`, isCapsOnly ? presets.oneill : presets.small).spec,
      );
      const spec: RingSpec = {
        ...base,
        generator: gen.id,
        ...(gen.id === 'oneill-banded-v1' ? { ends: 'caps', bands: 6 } : {}),
        ...(gen.id === 'oneill-habitat-v1' ? { ends: 'caps', bands: 1 } : {}),
      };
      const ctx = ringContext(spec);
      const ts0 = 4;
      const s = 19.25;
      const u = isCapsOnly ? 60 : 240;
      const expectedH = heightAt(ctx, ts0, s, u);
      const expectedMat = materialAt(ctx, ts0, s, u);

      const hit = raycastGround(ctx, { ts0, s, u, h: expectedH + 40 }, [0, 0, -1], 120);
      expect(hit.hit, gen.id).toBe(true);
      expect(Math.abs(hit.distM - 40), gen.id).toBeLessThan(1e-3);
      expect(Math.abs(hit.pos.h - expectedH), gen.id).toBeLessThan(1e-3);
      expect(hit.material, gen.id).toBe(expectedMat);
    }

    // Dedicated O'Neill Option B glass bay + slanted ray vs brute-force march across a land strip.
    const bandedBase = structuredClone(ringSpecFromName('ray-optb-banded', presets.oneill).spec);
    const bandedSpec: RingSpec = {
      ...bandedBase,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const bandedCtx = ringContext(bandedSpec);
    const c = bandedSpec.circumferenceM;

    // Glass bay center (phase = 0.75): hits recessed -8 m structural glazing with foundation material.
    const winAbsS = (0.75 / 3) * c;
    const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
    const winS = winAbsS - winTs0 * TILE_BASE_M;
    const winH = heightAt(bandedCtx, winTs0, winS, 0);
    expect(winH).toBeLessThan(0);
    const winHit = raycastGround(
      bandedCtx,
      { ts0: winTs0, s: winS, u: 0, h: winH + 30 },
      [0, 0, -1],
      100,
    );
    expect(winHit.hit).toBe(true);
    expect(Math.abs(winHit.pos.h - winH)).toBeLessThan(1e-3);
    expect(winHit.material).toBe(bandedCtx.materialIds.foundation);

    // Slanted ray over Option B land strip matches bruteForceMarch accurately.
    const landAbsS = (0.22 / 3) * c;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    const landS = landAbsS - landTs0 * TILE_BASE_M;
    const landH = heightAt(bandedCtx, landTs0, landS, 120);
    const slantedStart: RingPos = { ts0: landTs0, s: landS, u: 120, h: landH + 35 };
    const slantedDir: readonly [number, number, number] = [0.85, 0.25, -0.45];
    const slantedHit = raycastGround(bandedCtx, slantedStart, slantedDir, 300);
    const slantedRef = bruteForceMarch(bandedCtx, slantedStart, slantedDir, 300, 0.2);
    expect(slantedRef.hit).toBe(true);
    expect(slantedHit.hit).toBe(true);
    expect(Math.abs(slantedHit.distM - slantedRef.distM)).toBeLessThan(0.25);
  });
});
