// Tests first for deterministic Hero Landmark sites in @arcward/worldgen
// (docs/tasks/worldgen-hero-landmark-sites.md, #5375).
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { groundAndWaterAt, heightAt } from '../terrain/layers.ts';
import { emptyWaterInfo } from '../water/carve/valley.ts';
import {
  clearHeroLandmarkCacheForTest,
  HERO_LANDMARK_CELL_CACHE_LIMIT,
  HERO_LANDMARK_SITE_CELL_M,
  type HeroLandmarkSite,
  heroLandmarkCacheSizeForTest,
  heroLandmarksNear,
  isHeroLandmarkPosInOneillWindow,
  nearestHeroLandmark,
  resolveHeroLandmarkBandPairs,
} from './index.ts';

function hashU32Ref(xIn: number): number {
  let x = xIn >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function seedToU32Ref(seed: bigint): number {
  const lo = Number(seed & 0xffffffffn) >>> 0;
  const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
  return hashU32Ref(lo ^ Math.imul(hi, 0x9e3779b1));
}

function cellHashRef(seedU32: number, cellS: number, cellU: number, salt: number): number {
  const hs = Math.imul(cellS | 0, 0x9e3779b1) >>> 0;
  const hu = Math.imul(cellU | 0, 0x85ebca77) >>> 0;
  const hSalt = Math.imul(salt >>> 0, 0xc2b2ae3d) >>> 0;
  return hashU32Ref((seedU32 ^ hs ^ hu ^ hSalt) >>> 0);
}

describe('worldgen hero landmark sites (#5375)', () => {
  it('is deterministic by RingSpec seed and matches HeroLandmarksPass coordinate/hash parity', () => {
    const spec = ringSpecFromName('hero-parity-bishop', presets.bishop).spec;
    const ctx = ringContext(spec);
    const origin: RingPos = { ts0: 12, s: 24, u: 0, h: 10 };

    const a = heroLandmarksNear(ctx, origin, 4_500, 64);
    const b = heroLandmarksNear(ctx, origin, 4_500, 64);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(0);

    // Check sorted ascending by distanceM and verify HeroLandmarksPass hash/coordinate parity.
    const cellsAround = Math.max(1, Math.round(spec.circumferenceM / HERO_LANDMARK_SITE_CELL_M));
    const actualCellS = spec.circumferenceM / cellsAround;
    const seedU32 = seedToU32Ref(spec.seed);

    for (let i = 0; i < a.length; i++) {
      const site = a[i] as HeroLandmarkSite;
      if (i > 0) {
        expect(site.distanceM).toBeGreaterThanOrEqual((a[i - 1] as HeroLandmarkSite).distanceM);
      }
      const spawnU = (cellHashRef(seedU32, site.cellS, site.cellU, 11) & 0x00ffffff) / 16_777_216;
      expect(spawnU).toBeLessThan(0.24);
      const jx = (cellHashRef(seedU32, site.cellS, site.cellU, 23) & 0x00ffffff) / 16_777_216;
      const jy = (cellHashRef(seedU32, site.cellS, site.cellU, 37) & 0x00ffffff) / 16_777_216;
      const expectedWorldS = floorMod(
        (site.cellS + 0.12 + jx * 0.76) * actualCellS,
        spec.circumferenceM,
      );
      const expectedWorldU = (site.cellU + 0.12 + jy * 0.76) * HERO_LANDMARK_SITE_CELL_M;
      const siteAbsS = floorMod(site.pos.ts0 * TILE_BASE_M + site.pos.s, spec.circumferenceM);
      expect(siteAbsS).toBeCloseTo(expectedWorldS, 6);
      expect(site.pos.u).toBeCloseTo(expectedWorldU, 6);

      const arch = cellHashRef(seedU32, site.cellS, site.cellU, 53) % 3;
      expect(site.archetype).toBe(arch);
      expect(site.kind).toBe(arch === 0 ? 'monolith' : arch === 1 ? 'portal' : 'spire');

      const info = emptyWaterInfo();
      const groundH = groundAndWaterAt(ctx, site.pos.ts0, site.pos.s, site.pos.u, info);
      expect(info.kind).toBe(0);
      expect(groundH).toBeGreaterThan(ctx.waterLevelM + 1.8);
      expect(site.pos.h).toBeCloseTo(groundH, 6);

      // Steep slopes > 0.68 are excluded.
      const hN = heightAt(ctx, site.pos.ts0, site.pos.s + 32, site.pos.u);
      const hS = heightAt(ctx, site.pos.ts0, site.pos.s - 32, site.pos.u);
      const hE = heightAt(ctx, site.pos.ts0, site.pos.s, site.pos.u + 32);
      const hW = heightAt(ctx, site.pos.ts0, site.pos.s, site.pos.u - 32);
      const maxSlope = Math.max(Math.abs(hN - hS) / 64, Math.abs(hE - hW) / 64);
      expect(maxSlope).toBeLessThanOrEqual(0.68);
    }

    expect(nearestHeroLandmark(ctx, origin, 4_500)).toEqual(a[0]);
  });

  it('wraps seamlessly across s = 0 / C on small, bishop, and great rings', () => {
    let nonEmptySeamPresets = 0;
    for (const presetName of ['small', 'bishop', 'great'] as const) {
      const spec = ringSpecFromName(`hero-wrap-${presetName}`, presets[presetName]).spec;
      const ctx = ringContext(spec);
      const maxTs0 = Math.floor(spec.circumferenceM / TILE_BASE_M);
      // Scan across u at s = 0 so at least one preset exercises live landmarks straddling the seam.
      let testU = 0;
      for (let probeU = -32_000; probeU <= 32_000; probeU += 4_000) {
        if (heroLandmarksNear(ctx, { ts0: 0, s: 10, u: probeU, h: 0 }, 3_600, 16).length > 0) {
          testU = probeU;
          break;
        }
      }
      const atZero: RingPos = { ts0: 0, s: 10, u: testU, h: 0 };
      const acrossSeam: RingPos = { ts0: maxTs0, s: 10, u: testU, h: 0 };
      const nearEnd: RingPos = { ts0: maxTs0 - 1, s: 32, u: testU, h: 0 };

      const listA = heroLandmarksNear(ctx, atZero, 3_600, 16);
      const listB = heroLandmarksNear(ctx, acrossSeam, 3_600, 16);
      expect(listA).toEqual(listB);
      if (listA.length > 0) nonEmptySeamPresets += 1;

      const seamSites = heroLandmarksNear(ctx, nearEnd, 3_600, 16);
      for (const site of seamSites) {
        const ds = Math.abs(deltaPosS(nearEnd, site.pos, spec.circumferenceM));
        expect(ds).toBeLessThanOrEqual(3_600 + 1e-6);
      }
    }
    expect(nonEmptySeamPresets).toBeGreaterThanOrEqual(1);
  });

  it('excludes O Neill Option B skylight bays for explicit bands and omitted bands on oneill-banded-v1', () => {
    const bandedExplicit = ringSpecFromName('hero-banded-6', cylinderPresets.bandedCylinder).spec;
    const bandedOmitted = {
      ...bandedExplicit,
      bands: undefined,
      generator: '  oneill-banded-v1  ',
    };
    expect(resolveHeroLandmarkBandPairs(bandedExplicit)).toBe(3);
    expect(resolveHeroLandmarkBandPairs(bandedOmitted)).toBe(3);

    const ctxExplicit = ringContext(bandedExplicit);
    const ctxOmitted = ringContext(bandedOmitted);
    const listExplicit = heroLandmarksNear(ctxExplicit, { ts0: 0, s: 0, u: 0, h: 0 }, 4_500, 32);
    const listOmitted = heroLandmarksNear(ctxOmitted, { ts0: 0, s: 0, u: 0, h: 0 }, 4_500, 32);
    expect(listExplicit.length).toBeGreaterThan(0);
    expect(listOmitted).toEqual(listExplicit);

    for (const site of listExplicit) {
      expect(isHeroLandmarkPosInOneillWindow(bandedExplicit, site.pos, 32)).toBe(false);
    }

    const optionASpec = ringSpecFromName('hero-option-a', cylinderPresets.closedCylinder).spec;
    expect(resolveHeroLandmarkBandPairs(optionASpec)).toBe(0);
    const optionACtx = ringContext(optionASpec);
    expect(
      heroLandmarksNear(optionACtx, { ts0: 0, s: 0, u: 0, h: 0 }, 4_500, 16).length,
    ).toBeGreaterThan(0);
  });

  it('excludes underwater sites and tolerates extreme ts0 = 1e305 and non-finite inputs', () => {
    const floodedSpec = ringSpecFromName('hero-ocean', {
      ...presets.small,
      oceanFraction: 1,
    }).spec;
    const floodedCtx = ringContext(floodedSpec);
    expect(heroLandmarksNear(floodedCtx, { ts0: 0, s: 0, u: 0, h: 0 }, 4_500, 32)).toEqual([]);
    expect(nearestHeroLandmark(floodedCtx, { ts0: 0, s: 0, u: 0, h: 0 }, 4_500)).toBeNull();

    const spec = ringSpecFromName('hero-extreme', presets.bishop).spec;
    const ctx = ringContext(spec);
    const extreme = heroLandmarksNear(ctx, { ts0: 1e305, s: 1e308, u: 0, h: 0 }, 2_400, 16);
    for (const site of extreme) {
      expect(Number.isFinite(site.distanceM)).toBe(true);
      expect(Number.isFinite(site.pos.h)).toBe(true);
      expect(Number.isFinite(site.yawRad)).toBe(true);
    }

    expect(heroLandmarksNear(ctx, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, 2_400, 16)).toEqual([]);
    expect(heroLandmarksNear(ctx, { ts0: 0, s: 0, u: Number.POSITIVE_INFINITY, h: 0 })).toEqual([]);
    expect(heroLandmarksNear(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, -50, 8)).toEqual([]);
    expect(heroLandmarksNear(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, 2_400, 0)).toEqual([]);
  });

  it('meets < 0.5 ms budget for a 2,400 m heroLandmarksNear query', async () => {
    const spec = ringSpecFromName('hero-budget-great', presets.great).spec;
    const ctx = ringContext(spec);
    const maxTs0 = Math.max(1, Math.floor(spec.circumferenceM / TILE_BASE_M));
    let probePos: RingPos = { ts0: 42, s: 18, u: 120, h: 10 };
    let warm: HeroLandmarkSite[] = [];
    for (let step = 0; step < 256; step++) {
      const ts0 = Math.floor((step / 256) * maxTs0);
      const candidate: RingPos = { ts0, s: 18, u: 120, h: 10 };
      const found = heroLandmarksNear(ctx, candidate, 2_400, 32);
      if (found.length > warm.length) {
        probePos = candidate;
        warm = found;
        if (warm.length >= 2) break;
      }
    }
    expect(warm.length).toBeGreaterThanOrEqual(1);

    const budget = await measureBudget(() => {
      heroLandmarksNear(ctx, probePos, 2_400, 32);
    });
    console.log(
      `[landmarks-perf] heroLandmarksNear(2400m): found=${warm.length}, raw=${budget.ms.toFixed(4)} ms norm=${budget.normalisedMs.toFixed(4)} ms (budget 0.5 ms, factor=${budget.runnerFactor.toFixed(2)})`,
    );
    // Real budget < 0.5 ms; 10x CI cap = 5.0 ms (AGENTS.md rule 9).
    expect(budget.normalisedMs).toBeLessThan(5.0);
  });

  it('matches uncached results bit-exactly across widening, shifted, seam, and Option B queries', () => {
    const assertBitExact = (
      actual: readonly HeroLandmarkSite[],
      expected: readonly HeroLandmarkSite[],
    ) => {
      expect(actual.length).toBe(expected.length);
      for (let i = 0; i < expected.length; i++) {
        const a = actual[i] as HeroLandmarkSite;
        const b = expected[i] as HeroLandmarkSite;
        expect(a.id).toBe(b.id);
        expect(Object.is(a.cellS, b.cellS)).toBe(true);
        expect(Object.is(a.cellU, b.cellU)).toBe(true);
        expect(a.archetype).toBe(b.archetype);
        expect(a.kind).toBe(b.kind);
        expect(Object.is(a.pos.ts0, b.pos.ts0)).toBe(true);
        expect(Object.is(a.pos.s, b.pos.s)).toBe(true);
        expect(Object.is(a.pos.u, b.pos.u)).toBe(true);
        expect(Object.is(a.pos.h, b.pos.h)).toBe(true);
        expect(Object.is(a.scale, b.scale)).toBe(true);
        expect(Object.is(a.heightScale, b.heightScale)).toBe(true);
        expect(Object.is(a.yawRad, b.yawRad)).toBe(true);
        expect(Object.is(a.distanceM, b.distanceM)).toBe(true);
      }
    };

    const specs = [
      ringSpecFromName('amber-hollow', presets.small).spec,
      ringSpecFromName('hero-cache-bishop', presets.bishop).spec,
      ringSpecFromName('hero-cache-banded', cylinderPresets.bandedCylinder).spec,
    ];

    for (const spec of specs) {
      const cachedCtx = ringContext(spec);
      const maxTs0 = Math.floor(spec.circumferenceM / TILE_BASE_M);
      const anchors: RingPos[] = [
        { ts0: 18, s: 12.5, u: 0, h: 10 },
        { ts0: 36, s: 41.25, u: 1_150, h: 10 },
        { ts0: maxTs0 - 1, s: 55, u: -640, h: 0 },
      ];
      const radii = [2_400, 6_000, 12_000, 8_000];

      for (const anchor of anchors) {
        let prevSize = heroLandmarkCacheSizeForTest(cachedCtx);
        for (const radius of radii) {
          const got = heroLandmarksNear(cachedCtx, anchor, radius, 64);
          const nextSize = heroLandmarkCacheSizeForTest(cachedCtx);
          expect(nextSize).toBeGreaterThanOrEqual(prevSize);
          prevSize = nextSize;

          const freshCtx = ringContext(spec);
          const expected = heroLandmarksNear(freshCtx, anchor, radius, 64);
          assertBitExact(got, expected);
        }
        // Repeated query with the same anchor & max radius must not grow the cache.
        const beforeRepeat = heroLandmarkCacheSizeForTest(cachedCtx);
        const repeated = heroLandmarksNear(cachedCtx, anchor, 8_000, 64);
        expect(heroLandmarkCacheSizeForTest(cachedCtx)).toBe(beforeRepeat);
        const freshAfter = ringContext(spec);
        assertBitExact(repeated, heroLandmarksNear(freshAfter, anchor, 8_000, 64));
      }

      // Only spawn-passing cells inside the disk are cached (well under 3 * 625 = 1,875 grid cells).
      expect(heroLandmarkCacheSizeForTest(cachedCtx)).toBeGreaterThan(0);
      expect(heroLandmarkCacheSizeForTest(cachedCtx)).toBeLessThan(600);
    }
  });

  it('isolates distinct RingContexts, caller mutations, and caches rejected terrain cells', () => {
    const specA = ringSpecFromName('hero-parity-bishop', presets.bishop).spec;
    const specB = ringSpecFromName('hero-iso-b', presets.bishop).spec;
    const ctxA1 = ringContext(specA);
    const ctxA2 = ringContext(specA);
    const ctxB = ringContext(specB);
    const origin: RingPos = { ts0: 12, s: 24, u: 0, h: 10 };

    const fromA1 = heroLandmarksNear(ctxA1, origin, 8_000, 32);
    expect(fromA1.length).toBeGreaterThan(0);
    expect(heroLandmarkCacheSizeForTest(ctxA1)).toBeGreaterThan(0);
    expect(heroLandmarkCacheSizeForTest(ctxA2)).toBe(0);
    expect(heroLandmarkCacheSizeForTest(ctxB)).toBe(0);

    const fromB = heroLandmarksNear(ctxB, origin, 8_000, 32);
    expect(fromB).not.toEqual(fromA1);

    // Clearing one context leaves other contexts intact.
    const sizeB = heroLandmarkCacheSizeForTest(ctxB);
    clearHeroLandmarkCacheForTest(ctxA1);
    expect(heroLandmarkCacheSizeForTest(ctxA1)).toBe(0);
    expect(heroLandmarkCacheSizeForTest(ctxB)).toBe(sizeB);

    // Caller mutation of returned site/pos objects must not poison the cache.
    const baseline = heroLandmarksNear(ctxA2, origin, 8_000, 32);
    const first = baseline[0] as HeroLandmarkSite;
    const savedH = first.pos.h;
    const savedScale = first.scale;
    (first.pos as { h: number }).h = -999_999;
    (first as { scale: number }).scale = -42;

    const afterMutation = heroLandmarksNear(ctxA2, origin, 8_000, 32);
    expect((afterMutation[0] as HeroLandmarkSite).pos.h).toBe(savedH);
    expect((afterMutation[0] as HeroLandmarkSite).scale).toBe(savedScale);
    expect(afterMutation).not.toBe(baseline);

    // Rejected cells on a fully flooded ring are cached as negative entries.
    const flooded = ringContext(
      ringSpecFromName('hero-iso-flood', { ...presets.small, oceanFraction: 1 }).spec,
    );
    expect(heroLandmarksNear(flooded, { ts0: 0, s: 0, u: 0, h: 0 }, 8_000, 16)).toEqual([]);
    const floodedCount = heroLandmarkCacheSizeForTest(flooded);
    expect(floodedCount).toBeGreaterThan(0);
    expect(heroLandmarksNear(flooded, { ts0: 0, s: 0, u: 0, h: 0 }, 8_000, 16)).toEqual([]);
    expect(heroLandmarkCacheSizeForTest(flooded)).toBe(floodedCount);
  });

  it('bounds the per-context cell cache at HERO_LANDMARK_CELL_CACHE_LIMIT and stays bit-exact after eviction', () => {
    const spec = ringSpecFromName('hero-evict-small', presets.small).spec;
    const ctx = ringContext(spec);
    const stepM = 18_000;
    const maxCols = Math.max(1, Math.floor(spec.circumferenceM / stepM));
    const maxRows = Math.max(1, Math.floor((spec.widthM * 0.4) / stepM));

    let firstPopulatedAnchor: RingPos | null = null;
    let firstPopulatedBefore: HeroLandmarkSite[] = [];
    let extraQueriesAfterLimit = 0;
    let totalSitesSeen = 0;
    outer: for (let r = -maxRows; r <= maxRows; r++) {
      for (let c = 0; c < maxCols; c++) {
        const sAbs = c * stepM + 12;
        const pos: RingPos = {
          ts0: Math.floor(sAbs / TILE_BASE_M),
          s: sAbs % TILE_BASE_M,
          u: r * stepM,
          h: 10,
        };
        const found = heroLandmarksNear(ctx, pos, 8_000, 64);
        totalSitesSeen += found.length;
        const size = heroLandmarkCacheSizeForTest(ctx);
        expect(size).toBeLessThanOrEqual(HERO_LANDMARK_CELL_CACHE_LIMIT);
        if (
          firstPopulatedAnchor === null &&
          found.length > 0 &&
          size < HERO_LANDMARK_CELL_CACHE_LIMIT
        ) {
          firstPopulatedAnchor = pos;
          firstPopulatedBefore = found;
        }
        if (size === HERO_LANDMARK_CELL_CACHE_LIMIT) {
          extraQueriesAfterLimit++;
          // Push well past the cap so the earliest populated anchor's cells are evicted.
          if (extraQueriesAfterLimit >= 20) break outer;
        }
      }
    }

    expect(extraQueriesAfterLimit).toBe(20);
    expect(totalSitesSeen).toBeGreaterThan(0);
    expect(firstPopulatedAnchor).not.toBeNull();
    expect(heroLandmarkCacheSizeForTest(ctx)).toBe(HERO_LANDMARK_CELL_CACHE_LIMIT);

    // Re-querying the earliest populated anchor after eviction matches both pre-eviction and fresh results.
    const anchor = firstPopulatedAnchor as RingPos;
    const firstAfter = heroLandmarksNear(ctx, anchor, 8_000, 64);
    expect(firstAfter).toEqual(firstPopulatedBefore);
    expect(firstAfter).toEqual(heroLandmarksNear(ringContext(spec), anchor, 8_000, 64));
    expect(heroLandmarkCacheSizeForTest(ctx)).toBe(HERO_LANDMARK_CELL_CACHE_LIMIT);
  });
});
