import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { baseHeightAt, evalBaseHeightNormalised, octavesForLevel } from './layers.ts';
import { generateTile } from './tile.ts';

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
});
