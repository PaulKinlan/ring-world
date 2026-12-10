// Regression guard for #2840, #2967, #2928 & #3000:
// Every registered world generator must preserve exact coarse-LOD `wrappedTs` on non-power-of-two
// cylinder circumferences (e.g. `cylinderPresets.islandThree`, `tilesAround0 = 320` at `level = 7`,
// `step = 128`, `ts = 2` -> `baseSM = 16,384 m`, NOT aliased onto `ts = 0`), while still wrapping
// cleanly at divisible coarse levels (`level = 6`, `step = 64`, `320 / 64 = 5`, `ts = 5 === ts = 0`).
import { DEFAULT_WORLD_GENERATOR, TILE_HEIGHT_SAMPLES } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { evalBaseHeightNormalised, octavesForLevel } from '../terrain/layers.ts';
import { carvePoint } from '../water/carve/valley.ts';
import { listWorldGenerators } from './registry.ts';

describe('Non-PoT cylinder coarse-LOD wrappedTs parity across all registered generators (#2840, #2967, #2928, #3000)', () => {
  const islandThreeBase = ringSpecFromName(
    'nonpot-cylinder-probe',
    cylinderPresets.islandThree,
  ).spec;
  const generators = listWorldGenerators();

  it('registers at least 20 built-in generators and verifies islandThree tilesAround0 === 320', () => {
    expect(generators.length).toBeGreaterThanOrEqual(20);
    const ctx = ringContext(islandThreeBase);
    expect(ctx.tilesAround0).toBe(320);
    expect(ctx.tilesAround0 % (1 << 7)).not.toBe(0);
    expect(ctx.tilesAround0 % (1 << 6)).toBe(0);
  });

  for (const gen of generators) {
    it(`${gen.id}: preserves islandThree L7 ts=2 (baseSM=16,384 m) tile-vs-pointwise parity & L6 ts=5 wrap`, () => {
      const cylCtx = ringContext({ ...islandThreeBase, generator: gen.id });
      expect(cylCtx.tilesAround0).toBe(320);

      // Level 7 -> step = 128; 320 % 128 === 64 !== 0, so ts = 2 MUST stay at ts0 = 256 (16,384 m).
      const tileTs0 = gen.generateTile(cylCtx, { level: 7, ts: 0, tu: 0 });
      const tileTs2 = gen.generateTile(cylCtx, { level: 7, ts: 2, tu: 0 });
      const oct7 = octavesForLevel(7);

      // Check multiple interior columns across the tile (col 0 -> ts0=256, col 8 -> ts0=272, etc.).
      const stride = TILE_HEIGHT_SAMPLES; // 67 (1-sample apron on each side)
      const step = 1 << 7; // 128
      const dxM = (step * 64) / 64; // 128 m per sample -> 2 L0 tiles per sample
      for (const col of [0, 8, 16, 24]) {
        const sampleH = tileTs2.heights[1 * stride + (col + 1)] ?? 0;
        const ts0 = 256 + col * (dxM / 64);
        const expectedH =
          gen.id === DEFAULT_WORLD_GENERATOR
            ? carvePoint(
                cylCtx,
                ts0,
                0,
                0,
                evalBaseHeightNormalised(cylCtx, ts0, 0, 0, oct7),
                false,
                null,
              )
            : gen.heightAt(cylCtx, ts0, 0, 0, oct7);
        expect(Math.abs(sampleH - expectedH)).toBeLessThan(0.05);
      }

      // Confirm tileTs2 is genuinely distinct from tileTs0 (not aliased back to ts = 0).
      let maxDiff = 0;
      for (let i = 0; i < tileTs2.heights.length; i++) {
        const d = Math.abs((tileTs2.heights[i] ?? 0) - (tileTs0.heights[i] ?? 0));
        if (d > maxDiff) maxDiff = d;
      }
      expect(maxDiff).toBeGreaterThan(1e-2);

      // Level 6 -> step = 64; 320 % 64 === 0, so ts = 5 wraps identically to ts = 0.
      const tileL6A = gen.generateTile(cylCtx, { level: 6, ts: 0, tu: 0 });
      const tileL6B = gen.generateTile(cylCtx, { level: 6, ts: 5, tu: 0 });
      expect(tileL6B.heights).toEqual(tileL6A.heights);
    });
  }
});
