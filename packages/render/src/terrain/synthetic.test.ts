import { CIRC_QUANTUM_M, TILE_HEIGHT_SAMPLES, TILE_QUADS, tilesAround } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { generateSyntheticTile, syntheticHeightAt } from './synthetic.ts';

describe('synthetic analytic terrain', () => {
  it('agrees bit-for-bit along shared edges and border samples, including across ts = 0', () => {
    const ring = debugRing(4 * CIRC_QUANTUM_M);
    for (const level of [0, 3, 7, 12]) {
      const n = tilesAround(level, ring.circumferenceM);
      // Pair straddling ts = 0 wrap seam: (n - 1) -> 0.
      const west = generateSyntheticTile(ring, 'r', { level, ts: n - 1, tu: 0 });
      const east = generateSyntheticTile(ring, 'r', { level, ts: 0, tu: 0 });

      for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
        const row = gy * TILE_HEIGHT_SAMPLES;
        // West's (64, 65, 66) must match East's (0, 1, 2) bit-for-bit!
        expect(west.heights[row + TILE_QUADS]).toBe(east.heights[row + 0]);
        expect(west.heights[row + TILE_QUADS + 1]).toBe(east.heights[row + 1]);
        expect(west.heights[row + TILE_QUADS + 2]).toBe(east.heights[row + 2]);
      }

      // North-South pair along u: tu = -1 -> tu = 0.
      const south = generateSyntheticTile(ring, 'r', { level, ts: 0, tu: -1 });
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        expect(south.heights[TILE_QUADS * TILE_HEIGHT_SAMPLES + gx]).toBe(
          east.heights[0 * TILE_HEIGHT_SAMPLES + gx],
        );
        expect(south.heights[(TILE_QUADS + 1) * TILE_HEIGHT_SAMPLES + gx]).toBe(
          east.heights[1 * TILE_HEIGHT_SAMPLES + gx],
        );
        expect(south.heights[(TILE_QUADS + 2) * TILE_HEIGHT_SAMPLES + gx]).toBe(
          east.heights[2 * TILE_HEIGHT_SAMPLES + gx],
        );
      }
    }
  });

  it('matches level-0 tile corner samples with syntheticHeightAt', () => {
    const ring = debugRing();
    const tile = generateSyntheticTile(ring, 'r', { level: 0, ts: 7, tu: -2 });
    const hTile = tile.heights[1 * TILE_HEIGHT_SAMPLES + 1];
    const hFn = Math.fround(syntheticHeightAt(ring, 7, 0, -2 * 64, 1));
    expect(hTile).toBe(hFn);
  });
});
