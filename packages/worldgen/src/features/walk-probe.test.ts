import { presets, ringSpecFromName, ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { createCarveSet, gatherRegion } from '../water/carve/valley.ts';
import { probeAdjacentWaterM, probeStandableAbs, snapToStandableNear } from './probe.ts';
import { clearSectorFeatureCacheForTest, sectorFeatures } from './sector.ts';
import { getWalkCacheBlockCountForTest, WALK_BLOCK_LIMIT } from './walk-cache.ts';
import {
  probeAdjacentWaterInSet,
  probeStandableInSet,
  snapToStandableNearInSet,
} from './walk-probe.ts';
import { featuresNear } from './walking.ts';
import { setFeaturesWasmDisabledForTest } from './wasm/runtime.ts';

describe('walking feature disk-gather CarveSet parity', () => {
  it('matches probeStandableAbs, snapToStandableNear, and probeAdjacentWaterM bit-for-bit across CarveSet', () => {
    const carveSet = createCarveSet();
    for (const presetName of ['small', 'bishop', 'great'] as const) {
      const { spec } = ringSpecFromName(`walk-inset-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const centerS = presetName === 'great' ? 320_000 : 8_000;
      gatherRegion(ctx, centerS, 1400, -1400, 1400, carveSet);

      for (let i = 0; i < 24; i++) {
        const absS = centerS - 900 + i * 77;
        const u = ((i % 7) - 3) * 180;
        const refProbe = probeStandableAbs(ctx, absS, u);
        const inSetProbe = probeStandableInSet(ctx, carveSet, absS, u);
        expect(inSetProbe).toEqual(refProbe);

        const refSnap = snapToStandableNear(
          ctx,
          absS,
          u,
          centerS - 1100,
          centerS + 1100,
          -1200,
          1200,
          18,
        );
        const inSetSnap = snapToStandableNearInSet(
          ctx,
          carveSet,
          absS,
          u,
          centerS - 1100,
          centerS + 1100,
          -1200,
          1200,
          18,
        );
        expect(inSetSnap).toEqual(refSnap);

        const refWater = probeAdjacentWaterM(ctx, absS, u, 28);
        const inSetWater = probeAdjacentWaterInSet(ctx, carveSet, absS, u, 28);
        expect(Object.is(inSetWater, refWater)).toBe(true);
      }
    }
  });

  it('keeps featuresNear bit-exact across disk-gather misses, seam wraps, and fullRingWalk bounds', () => {
    const smallCtx = ringContext(ringSpecFromName('walk-fn-small', presets.small).spec);
    const greatCtx = ringContext(ringSpecFromName('walk-fn-great', presets.great).spec);
    const queries = [
      { ctx: smallCtx, pos: { ts0: 0, s: 8, u: 0, h: 10 }, r: 1200 },
      { ctx: smallCtx, pos: { ts0: smallCtx.tilesAround0 - 1, s: 48, u: -150, h: 10 }, r: 1000 },
      { ctx: greatCtx, pos: { ts0: 25_000, s: 25, u: 180, h: 10 }, r: 900 },
    ];

    expect(probeStandableInSet(smallCtx, null, 8_000, 0)).toEqual(
      probeStandableAbs(smallCtx, 8_000, 0),
    );

    for (const q of queries) {
      const outA = featuresNear(q.ctx, q.pos, q.r);
      const freshCtx = ringContext(q.ctx.spec);
      const outB = featuresNear(freshCtx, q.pos, q.r);
      expect(outA).toEqual(outB);
    }
  });

  it('keeps WalkBlock & query LRU bit-exact across exact repeat, mutation, shifted disks, seam wraps, and eviction (#6566)', () => {
    const spec = ringSpecFromSeed(0x2026_5637n, 'small', presets.small).spec;
    const warmCtx = ringContext(spec);
    const basePos = { ts0: Math.floor(warmCtx.tilesAround0 * 0.25), s: 12.5, u: 450, h: 35 };

    // Exact repeat + caller mutation safety (mutating returned array must not corrupt cache).
    const first = featuresNear(warmCtx, basePos, 2400);
    const snapshot = first.slice();
    first.reverse();
    first.pop();
    const second = featuresNear(warmCtx, basePos, 2400);
    expect(second).toEqual(snapshot);

    // 10 shifted positions (> QUERY_CACHE_LIMIT = 4) crossing WalkBlock boundaries.
    const shifts = [0, 37, 190, 512, 1024, 2100, 4096, 4200, -120, -2500];
    for (const ds of shifts) {
      const p = { ts0: basePos.ts0, s: basePos.s + ds, u: basePos.u + (ds % 311), h: 35 };
      const warm = featuresNear(warmCtx, p, 1800);
      const cold = featuresNear(ringContext(spec), p, 1800);
      expect(warm).toEqual(cold);
    }

    // Wrap-seam parity with pre-warmed blocks straddling s = 0 / C.
    const seamPositions = [
      { ts0: 0, s: 12, u: 120, h: 10 },
      { ts0: warmCtx.tilesAround0 - 1, s: 52, u: 120, h: 10 },
      { ts0: 0, s: 220, u: -80, h: 10 },
      { ts0: warmCtx.tilesAround0 - 1, s: 4, u: -80, h: 10 },
    ];
    for (const p of seamPositions) {
      expect(featuresNear(warmCtx, p, 1600)).toEqual(featuresNear(ringContext(spec), p, 1600));
    }
    // Second pass hits populated seam blocks.
    for (const p of seamPositions) {
      expect(featuresNear(warmCtx, p, 1600)).toEqual(featuresNear(ringContext(spec), p, 1600));
    }

    // Land-heavy gully-rich seed parity: probeStandableInSet & snapToStandableNearInSet vs ref.
    const landSpec = ringSpecFromSeed(0x2026_9999n, 'small', presets.small).spec;
    const landCtx = ringContext(landSpec);
    const landCenter = Math.floor(landCtx.tilesAround0 * 0.25) * 64 + 12.5;
    const landSet = createCarveSet();
    gatherRegion(landCtx, landCenter, 2200, -1800, 1800, landSet);
    for (let i = 0; i < 120; i++) {
      const s = landCenter - 1800 + i * 31.3;
      const u = ((i % 13) - 6) * 240;
      expect(probeStandableInSet(landCtx, landSet, s, u)).toEqual(probeStandableAbs(landCtx, s, u));
      expect(
        snapToStandableNearInSet(landCtx, landSet, s, u, s - 40, s + 40, -1700, 1700, 18),
      ).toEqual(snapToStandableNear(landCtx, s, u, s - 40, s + 40, -1700, 1700, 18));
      expect(
        Object.is(
          probeAdjacentWaterInSet(landCtx, landSet, s, u, 28),
          probeAdjacentWaterM(landCtx, s, u, 28),
        ),
      ).toBe(true);
    }

    // Full featuresNear WASM vs pure-TS parity on the land-heavy gully-rich seed (#6566).
    const landPos = { ts0: Math.floor(landCtx.tilesAround0 * 0.25), s: 0, u: 450, h: 0 };
    try {
      clearSectorFeatureCacheForTest();
      setFeaturesWasmDisabledForTest(false);
      const landWasm = featuresNear(ringContext(landSpec), landPos, 2400);
      clearSectorFeatureCacheForTest();
      setFeaturesWasmDisabledForTest(true);
      const landTs = featuresNear(ringContext(landSpec), landPos, 2400);
      expect(landWasm).toEqual(landTs);
    } finally {
      setFeaturesWasmDisabledForTest(false);
      clearSectorFeatureCacheForTest();
    }

    // Bounded WalkBlock cache never exceeds WALK_BLOCK_LIMIT even across many distant queries.
    const greatSpec = ringSpecFromName('walk-block-evict-great', presets.great).spec;
    const greatCtx = ringContext(greatSpec);
    for (let i = 0; i < WALK_BLOCK_LIMIT + 32; i++) {
      featuresNear(greatCtx, { ts0: 1000 + i * 128, s: 10, u: 0, h: 0 }, 10);
    }
    expect(getWalkCacheBlockCountForTest(greatCtx)).toBeLessThanOrEqual(WALK_BLOCK_LIMIT);
  });

  it('invalidates sectorFeatures lastCtx cache cleanly on clearSectorFeatureCacheForTest and preserves parity (#6566)', () => {
    const specA = ringSpecFromSeed(0x2026_5637n, 'small', presets.small).spec;
    const ctxA = ringContext(specA);
    clearSectorFeatureCacheForTest();
    const s0 = sectorFeatures(ctxA, 0, 0);
    const s0Cached = sectorFeatures(ctxA, 0, 0);
    expect(s0Cached).toBe(s0);
    clearSectorFeatureCacheForTest();
    const s0Rebuilt = sectorFeatures(ctxA, 0, 0);
    expect(s0Rebuilt).toEqual(s0);
    expect(s0Rebuilt).not.toBe(s0);
    clearSectorFeatureCacheForTest();
  });
});
