// Tests for `telescopeView` (idea G4, design 54): the arch telescope's picture fills the
// eyepiece, is centred on the aim, is the carved ground close in and the terrain function
// far out, and stays inside its time budget in a worker.
import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import {
  TELESCOPE_COVER,
  TELESCOPE_VIEW_FINE_SIZE,
  TELESCOPE_VIEW_SIZE,
  type TelescopeView,
  telescopeView,
} from './index.ts';

const amber = ringContext(ringSpecFromName('amber-hollow', {}).spec);
const small = ringContext(ringSpecFromName('telescope-test', presets.small ?? {}).spec);

function texelAbsS(v: TelescopeView, i: number): number {
  const circ = v.tilesAround0 * TILE_BASE_M;
  return (v.origin.ts0 * TILE_BASE_M + v.origin.s + i * v.stepM) % circ;
}

describe('telescopeView', () => {
  it('is centred on the place asked for and exactly as wide as asked, far out', () => {
    const centre = { ts0: 9_000_000, s: 17.5, u: 1_234_567 };
    const v = telescopeView(amber, centre, 2_000_000, 0);
    expect(v.size).toBe(TELESCOPE_VIEW_SIZE);
    expect(v.carved).toBe(false);
    expect(v.widthM).toBeCloseTo(2_000_000, 3);
    expect(v.stepM).toBeCloseTo(2_000_000 / 256, 6);
    // The picture's middle (between texels 127 and 128) is the asked place.
    const mid = (texelAbsS(v, 127) + texelAbsS(v, 128)) / 2;
    expect(mid).toBeCloseTo(centre.ts0 * TILE_BASE_M + centre.s, 0);
    expect(v.origin.u + 127.5 * v.stepM).toBeCloseTo(centre.u, 3);
    expect(v.heights).toHaveLength(256 * 256);
    expect(v.albedo).toHaveLength(256 * 256 * 4);
  });

  it('close in is the carved ground itself, texel for texel', () => {
    const centre = { ts0: 9_000_000, s: 3, u: 40_000 };
    const v = telescopeView(amber, centre, 4_000, 0);
    expect(v.size).toBe(TELESCOPE_VIEW_FINE_SIZE);
    expect(v.carved).toBe(true);
    for (const [i, j] of [
      [0, 0],
      [64, 64],
      [127, 3],
      [10, 120],
    ] as const) {
      const abs = texelAbsS(v, i);
      const ts0 = Math.floor(abs / TILE_BASE_M);
      const h = heightAt(amber, ts0, abs - ts0 * TILE_BASE_M, v.origin.u + j * v.stepM);
      expect(v.heights[j * v.size + i]).toBeCloseTo(h, 2);
    }
  });

  it('shows where the ring ends as off the ring', () => {
    const edge = small.halfWidthM;
    const v = telescopeView(small, { ts0: 100, s: 0, u: edge }, small.halfWidthM, 0);
    expect(v.cover[0]).not.toBe(TELESCOPE_COVER.offRing);
    expect(v.cover[(v.size - 1) * v.size]).toBe(TELESCOPE_COVER.offRing);
  });

  it('gives the same picture for the same request', () => {
    const c = { ts0: 5_000_000, s: 1, u: -300_000 };
    const a = telescopeView(amber, c, 500_000, 100);
    const b = telescopeView(amber, c, 500_000, 100);
    expect(b.heights).toEqual(a.heights);
    expect(b.albedo).toEqual(a.albedo);
    expect(b.cloud).toEqual(a.cloud);
  });

  it('is quick enough for a worker: far views well under a quarter second', async () => {
    let k = 0;
    const budget = await measureBudget(
      () => {
        k++;
        return telescopeView(
          amber,
          { ts0: 1_000_000 + k * 7_919_000, s: 0, u: (k % 4) * 100_000 },
          900_000,
          0,
        ).size;
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );
    // Real budget: about 100 ms a far view in a worker; Rule-9 CI guard 10x would be 1 s, kept at 250 ms normalised.
    expect(budget.normalisedMs).toBeLessThan(250);
  });
});
