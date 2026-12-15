// Bare-boot benchmark suite for `@arcward/worldgen` Hero Landmark site queries (#6569, #5376).
//
// Models `arrival-sightline.ts` widening (`2,400 -> 6,000 -> 12,000 m`, clamped to
// `HERO_LANDMARK_MAX_QUERY_RADIUS_M = 8,000 m`) and repeated warm queries from `first-light`.
import type { RingPos, RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { expect, test } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { registerAllWorldGenerators } from '../generators/registry.ts';
import { clearHeroLandmarkCacheForTest, heroLandmarksNear } from './index.ts';

registerAllWorldGenerators();

const BENCH_OPTS = { time: 45, warmupTime: 10 } as const;
const SMALL_SPEC: RingSpec = ringSpecFromName('amber-hollow', presets.small).spec;

let sink = 0;

function pickAnchorPos(): { readonly pos: RingPos; readonly found: number } {
  const ctx = ringContext(SMALL_SPEC);
  let bestPos: RingPos = { ts0: Math.floor(ctx.tilesAround0 * 0.25), s: 12.5, u: 0, h: 10 };
  let bestCount = 0;
  for (let step = 0; step < 64; step++) {
    const ts0 = Math.floor(((step + 0.5) / 64) * ctx.tilesAround0);
    const candidate: RingPos = { ts0, s: 12.5, u: 0, h: 10 };
    const found = heroLandmarksNear(ctx, candidate, 8_000, 16);
    if (found.length > bestCount) {
      bestPos = candidate;
      bestCount = found.length;
      if (bestCount >= 6) break;
    }
  }
  return { pos: bestPos, found: bestCount };
}

test('landmarks: heroLandmarksNear warm & widening (2.4k -> 6k -> 12k)', async ({ bench }) => {
  const { pos, found } = pickAnchorPos();
  expect(found).toBeGreaterThanOrEqual(1);

  const ctx = ringContext(SMALL_SPEC);
  // Warm underlying province/terrain caches and landmark cell cache.
  sink += heroLandmarksNear(ctx, pos, 2_400, 12).length;
  sink += heroLandmarksNear(ctx, pos, 6_000, 16).length;
  sink += heroLandmarksNear(ctx, pos, 12_000, 16).length;

  const r = await bench.compare(
    bench('heroLandmarksNear(2400m warm) pure-ts', () => {
      sink += heroLandmarksNear(ctx, pos, 2_400, 12).length;
    }),
    bench('heroLandmarksNear(6000m warm) pure-ts', () => {
      sink += heroLandmarksNear(ctx, pos, 6_000, 16).length;
    }),
    bench('heroLandmarksNear(8000m warm) pure-ts', () => {
      sink += heroLandmarksNear(ctx, pos, 8_000, 16).length;
    }),
    bench('heroLandmarksNear(widen 2.4k->6k->12k warm) pure-ts', () => {
      sink += heroLandmarksNear(ctx, pos, 2_400, 12).length;
      sink += heroLandmarksNear(ctx, pos, 6_000, 16).length;
      sink += heroLandmarksNear(ctx, pos, 12_000, 16).length;
    }),
    bench('heroLandmarksNear(widen 2.4k->6k->12k cold-cells) pure-ts', () => {
      clearHeroLandmarkCacheForTest(ctx);
      sink += heroLandmarksNear(ctx, pos, 2_400, 12).length;
      sink += heroLandmarksNear(ctx, pos, 6_000, 16).length;
      sink += heroLandmarksNear(ctx, pos, 12_000, 16).length;
    }),
    BENCH_OPTS,
  );

  for (const name of [
    'heroLandmarksNear(2400m warm) pure-ts',
    'heroLandmarksNear(6000m warm) pure-ts',
    'heroLandmarksNear(8000m warm) pure-ts',
    'heroLandmarksNear(widen 2.4k->6k->12k warm) pure-ts',
    'heroLandmarksNear(widen 2.4k->6k->12k cold-cells) pure-ts',
  ] as const) {
    const us = r.get(name).latency.mean * 1000;
    console.log(`worldgen-landmarks\t${name.padEnd(52)}\tts ${us.toFixed(2).padStart(8)} us`);
  }
  expect(Number.isFinite(sink)).toBe(true);
});
