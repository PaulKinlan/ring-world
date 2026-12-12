import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { registerAllWorldGenerators } from '../generators/registry.ts';
import { emptyWaterInfo } from '../water/carve/valley.ts';
import { groundFor } from './ground.ts';
import {
  baseHeightAt,
  evalBaseHeightNormalised,
  evalRimHeight,
  evalRimScale,
  groundAndWaterAt,
  heightAt,
  materialAt,
  octavesForLevel,
  omittedOctaveBound,
  sampleCoarse,
  snowLineForUAbs,
} from './layers.ts';
import { generateTile, generateTileTs } from './tile.ts';

describe('baseHeightAt', () => {
  const ctx = ringContext(ringSpecFromName('amber-hollow', presets.small).spec);

  it('matches evalBaseHeightNormalised at full detail and normalises wrapping coordinates', () => {
    expect(baseHeightAt(ctx, 10, 12.5, 420)).toBe(
      evalBaseHeightNormalised(ctx, 10, 12.5, 420, TERRAIN_OCTAVES),
    );
    // Overflow past TILE_BASE_M (64 m) carries into ts0.
    expect(baseHeightAt(ctx, 10, 76.5, 420)).toBe(baseHeightAt(ctx, 11, 12.5, 420));
    // Negative s and negative ts0 wrap cleanly around the ring.
    expect(baseHeightAt(ctx, 0, -4, -150)).toBe(baseHeightAt(ctx, ctx.tilesAround0 - 1, 60, -150));
    expect(baseHeightAt(ctx, -1, 60, -150)).toBe(baseHeightAt(ctx, ctx.tilesAround0 - 1, 60, -150));
  });

  it('stays deterministic without reading any water carving state', () => {
    const fresh = ringContext(ringSpecFromName('amber-hollow', presets.great).spec);
    const a = baseHeightAt(fresh, 123, 7.25, 0);
    const b = baseHeightAt(fresh, 123, 7.25, 0);
    expect(a).toBe(b);
    expect(Number.isFinite(a)).toBe(true);
  });

  it('guards NaN octavesForLevel and non-integer generateTile coordinates (#641)', () => {
    expect(octavesForLevel(Number.NaN)).toBe(0);
    expect(octavesForLevel(Number.POSITIVE_INFINITY)).toBe(0);
    expect(octavesForLevel(Number.NEGATIVE_INFINITY)).toBe(TERRAIN_OCTAVES);
    expect(() => generateTile(ctx, { level: 0, ts: Number.NaN, tu: 0 })).toThrow(RangeError);
    expect(() => generateTile(ctx, { level: 0, ts: 0.5, tu: 0 })).toThrow(RangeError);
    expect(() => generateTile(ctx, { level: 0, ts: 0, tu: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    );
  });

  it('guards carry overflow, non-finite inputs, rim/coarse NaN, and degenerate contexts (#2016)', () => {
    // Huge ts0 + carry (1.79e308 + 1.56e306 > MAX_VALUE) must not overflow to Infinity -> NaN.
    expect(Number.isFinite(baseHeightAt(ctx, 1.79e308, 1e308, 0))).toBe(true);
    expect(Number.isFinite(heightAt(ctx, 1.79e308, 1e308, 0))).toBe(true);
    const info = emptyWaterInfo();
    expect(Number.isFinite(groundAndWaterAt(ctx, 1.79e308, 1e308, 0, info))).toBe(true);

    // materialAt normalises large s before ±1 m central differences so s + 1 === s does not lose slope.
    const bigS = 2 ** 53;
    const wrappedTs0 = (bigS / 64) % ctx.tilesAround0;
    expect(materialAt(ctx, 0, bigS, 420)).toBe(materialAt(ctx, wrappedTs0, 0, 420));

    // Non-finite coordinates must not return NaN.
    expect(
      Number.isFinite(baseHeightAt(ctx, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN)),
    ).toBe(true);
    expect(Number.isFinite(heightAt(ctx, Number.NEGATIVE_INFINITY, Number.NaN, Number.NaN))).toBe(
      true,
    );
    expect(Number.isFinite(materialAt(ctx, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN))).toBe(
      true,
    );

    // Rim & snowline helpers must guard NaN and Infinity.
    expect(evalRimScale(Number.NaN)).toBe(0);
    expect(evalRimScale(Number.POSITIVE_INFINITY)).toBe(1);
    expect(Number.isFinite(evalRimHeight(0.9, Number.NaN))).toBe(true);
    expect(snowLineForUAbs(Number.NaN)).toBe(1100);
    expect(snowLineForUAbs(Number.POSITIVE_INFINITY)).toBe(650);

    // sampleCoarse must guard non-finite sNorm/uNorm.
    const coarse = sampleCoarse(ctx, Number.POSITIVE_INFINITY, Number.NaN);
    expect(Number.isFinite(coarse.heightM)).toBe(true);
    expect(coarse.albedo.every((c) => Number.isFinite(c) && c >= 0 && c <= 1)).toBe(true);

    // Null or degenerate RingContext / TileKey must throw RangeError, not TypeError or emit NaN.
    const badCtx = { ...ctx, tilesAround0: 0 } as RingContext;
    const nanCtx = { ...ctx, invHalfWidthM: Number.NaN } as RingContext;
    expect(() => baseHeightAt(badCtx, 0, 0, 0)).toThrow(RangeError);
    expect(() => omittedOctaveBound(null as unknown as RingContext, 4)).toThrow(RangeError);
    expect(() => sampleCoarse(null as unknown as RingContext, 0, 0)).toThrow(RangeError);
    expect(() => generateTile(null as unknown as RingContext, { level: 0, ts: 0, tu: 0 })).toThrow(
      RangeError,
    );
    expect(() => generateTile(ctx, null as unknown as Parameters<typeof generateTile>[1])).toThrow(
      RangeError,
    );
    expect(() => generateTile(badCtx, { level: 0, ts: 0, tu: 0 })).toThrow(RangeError);
    expect(() => generateTileTs(nanCtx, { level: 0, ts: 0, tu: 0 })).toThrow(RangeError);
  });

  it('dispatches through resolveNonDefaultGenerator for O’Neill and custom generators (#5497)', () => {
    registerAllWorldGenerators();

    const specs = [
      ringSpecFromName('amber-hollow', cylinderPresets.islandThree).spec,
      ringSpecFromName('amber-hollow', { ...cylinderPresets.bandedCylinder, bands: undefined })
        .spec,
      ringSpecFromName('amber-hollow', { ...presets.small, generator: 'coral-atoll-v1' }).spec,
      ringSpecFromName('amber-hollow', { ...presets.small, generator: 'basalt-columns-v1' }).spec,
    ];

    const coords: ReadonlyArray<readonly [number, number, number]> = [
      [0, 12.5, 0],
      [7, 31.25, 250],
      [19, 48, -180],
    ];

    for (const spec of specs) {
      const custom = resolveNonDefaultGenerator(spec);
      expect(custom).not.toBeNull();
      const customCtx = ringContext(spec);
      const ground = groundFor(customCtx);
      let differedFromRingV1 = false;

      for (const [ts0, s, u] of coords) {
        const base = baseHeightAt(customCtx, ts0, s, u);
        const full = heightAt(customCtx, ts0, s, u);
        const groundH = ground.heightAt(ts0, s, u);
        expect(base).toBe(full);
        expect(base).toBe(groundH);
        const ringV1Base = evalBaseHeightNormalised(customCtx, ts0, s, u, TERRAIN_OCTAVES);
        if (Math.abs(base - ringV1Base) > 1e-3) differedFromRingV1 = true;
      }
      expect(differedFromRingV1).toBe(true);
    }
  });
});
