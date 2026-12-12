// Planted groves on the arch (#5133, decision 2026-12-11-groves-mark-the-arch): a full-grown
// grove marks its texel in a copy of the band; the base band is never changed.
import { type OverviewData, type Planting, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  GROVE_FULL_S,
  type GrovePos,
  groveFit,
  groveLineages,
  overviewSize,
  ringContext,
} from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { withArchGroves } from './arch-groves.ts';

const { spec } = ringSpecFromName('amber-hollow', presets.small) as { spec: RingSpec };
const ctx = ringContext(spec);
const [width, height] = overviewSize(spec);

function flatBand(rows: readonly [number, number]): OverviewData {
  const n = (rows[1] - rows[0]) * width;
  const albedo = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) albedo.set([140, 120, 90, 0], i * 4);
  return { ringKey: ctx.ringKey, width, height, rows, albedo, heights: new Float32Array(n) };
}

/** The best-fitting tree on a lattice of places. */
function bestPlanting(): Planting {
  let best: { p: Planting; score: number } | null = null;
  const trees = groveLineages(ctx).filter((l) => l.isTree);
  for (let i = 0; i < 120 && (!best || best.score < 0.95); i++) {
    const pos: GrovePos = {
      ts0: Math.floor(((i * 0.618034) % 1) * ctx.tilesAround0),
      s: 17,
      u: (((i * 0.3819) % 1) * 1.2 - 0.6) * ctx.halfWidthM,
    };
    for (const l of trees) {
      const score = groveFit(ctx, l, pos).score;
      if (!best || score > best.score) {
        best = { p: { id: `g${i}`, speciesIndex: l.speciesIndex, pos, plantedAtS: 0 }, score };
      }
    }
  }
  if (!best) throw new Error('no tree');
  return best.p;
}

describe('withArchGroves', () => {
  const p = bestPlanting();
  const x = Math.floor(((p.pos.ts0 * TILE_BASE_M + p.pos.s) / spec.circumferenceM) * width);
  const y = Math.floor(((p.pos.u + ctx.halfWidthM) / spec.widthM) * height);

  it('marks the texel of a full-grown grove in a copy and leaves the band alone', () => {
    const band = flatBand([0, height]);
    const before = band.albedo.slice();
    const out = withArchGroves(ctx, band, [p], GROVE_FULL_S * 2);
    expect(out).not.toBe(band);
    expect(band.albedo).toEqual(before);
    let changed = 0;
    for (let i = 0; i < out.albedo.length; i += 4) {
      if (out.albedo[i] !== before[i] || out.albedo[i + 1] !== before[i + 1]) changed++;
      expect(out.albedo[i + 3]).toBe(before[i + 3]);
    }
    expect(changed).toBeGreaterThan(0);
    const o = (y * width + x) * 4;
    expect([...out.albedo.subarray(o, o + 3)]).not.toEqual([140, 120, 90]);
    expect(out.heights).toBe(band.heights);
  });

  it('gives the band itself with no groves, a seedling, or a band of other rows', () => {
    const band = flatBand([0, height]);
    expect(withArchGroves(ctx, band, [], GROVE_FULL_S)).toBe(band);
    expect(withArchGroves(ctx, band, [p], 60)).toBe(band);
    const other = y >= height / 2 ? flatBand([0, 1]) : flatBand([height - 1, height]);
    expect(withArchGroves(ctx, other, [p], GROVE_FULL_S * 2)).toBe(other);
  });
});
