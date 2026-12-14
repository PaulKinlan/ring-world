import { plantSpecies } from '@arcward/content';
import { CIRC_QUANTUM_M, floorMod, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  CELL_SIZE_M,
  CELL_WRAP_COUNT,
  CELL_WRAP_U_COUNT,
  CELLS_PER_HA,
  cellClumpNoise,
  computeFadeFactor,
  computeGridFrameInto,
  createGridFrame,
  effectiveCellDensity,
  evalCellSample,
  GROUNDCOVER_RANGE_M,
  groundCoverOneillBandPairCount,
  hashCell2D,
  hashToUnit,
  isGroundCoverPosInOneillWindow,
  isGroundCoverSpanStrictlyInOneillWindow,
  MAX_GROUNDCOVER_SPEED_MPS,
  TILE_WINDOW_SIDE,
  wrapWorldCellS,
} from './cell.ts';

describe('groundcover cell hash, invariance, fade, and density', () => {
  it('produces identical world cell hashes and blade geometry regardless of camera motion or rebase', () => {
    const greatRing = debugRing(9.6e11);
    const C = greatRing.circumferenceM;

    // Pick a fixed real-world cell near a great-ring seam & across floating-origin rebases.
    const targetTs0 = 1_234_567;
    const targetRelCellInTileS = 100; // 50.0 m into targetTs0 (within 30 m of all test cameras)
    const targetCellU = -45;
    const targetWrapS = wrapWorldCellS(targetTs0, targetRelCellInTileS * CELL_SIZE_M);

    const cameras = [
      // Close behind the target cell, origin = camera tile
      {
        cam: { ts0: targetTs0, s: 42.2, u: -20.1, h: 12 },
        origin: { absS: targetTs0 * TILE_BASE_M, u: 0 },
      },
      // Crossed into the next 64 m tile, floating origin rebased +1000 m away
      {
        cam: { ts0: targetTs0 + 1, s: 2.9, u: -18.3, h: 12 },
        origin: { absS: (targetTs0 + 16) * TILE_BASE_M + 12.5, u: 500 },
      },
      // Just ahead of the target cell in the same tile
      {
        cam: { ts0: targetTs0, s: 58.4, u: -22.8, h: 12 },
        origin: { absS: (targetTs0 - 20) * TILE_BASE_M, u: -300 },
      },
    ];

    const grid = createGridFrame();
    let baseline: ReturnType<typeof evalCellSample> | null = null;

    for (const view of cameras) {
      computeGridFrameInto(view.cam, view.origin, C, 0, 0, 1.2, 16 / 9, 'low', 10, true, grid);
      expect(grid.enabled).toBe(true);

      // Compute relative cell offset from this frame's 3x3 table corner back to our fixed cell.
      const tableS0Cells = grid.tableTileTs0 * 128;
      const targetS0Cells = targetTs0 * 128 + targetRelCellInTileS;
      const relCellS = targetS0Cells - tableS0Cells;
      const relCellU = targetCellU - grid.tableTileTu * 128;

      expect(relCellS).toBeGreaterThanOrEqual(0);
      expect(relCellS).toBeLessThan(TILE_WINDOW_SIDE * 128);
      expect(relCellU).toBeGreaterThanOrEqual(0);
      expect(relCellU).toBeLessThan(TILE_WINDOW_SIDE * 128);

      const cs = floorMod(grid.tableWrapCellS + relCellS, CELL_WRAP_COUNT);
      const cu = floorMod(grid.tableWrapCellU + relCellU, CELL_WRAP_U_COUNT);
      expect(cs).toBe(targetWrapS);

      const sample = evalCellSample({
        wrapCellS: cs,
        cellU: cu,
        relCellS,
        relCellU,
        camDs: grid.camDs,
        camDu: grid.camDu,
        tableOriginDs: grid.tableOriginDs,
        tableOriginDu: grid.tableOriginDu,
        maxRangeM: grid.maxRangeM,
        densityPerHa: 22_000,
        clumping: 0.55,
        slopeTan: 0.1,
        slopeMaxDeg: 35,
        heightM: 40,
        altitudeMinM: 0,
        altitudeMaxM: 500,
        materialAllowed: true,
      });

      if (!baseline) {
        baseline = sample;
      } else {
        expect(sample.cellS).toBe(baseline.cellS);
        expect(sample.cellU).toBe(baseline.cellU);
        expect(sample.jitterS).toBe(baseline.jitterS);
        expect(sample.jitterU).toBe(baseline.jitterU);
        expect(sample.spawnDraw).toBe(baseline.spawnDraw);
        expect(sample.effectiveDensity).toBe(baseline.effectiveDensity);
        expect(sample.angleRad).toBe(baseline.angleRad);
        expect(sample.heightU).toBe(baseline.heightU);
        expect(sample.tintU).toBe(baseline.tintU);
        expect(sample.speciesPickU).toBe(baseline.speciesPickU);
        expect(sample.visible).toBe(baseline.visible);
      }
    }
  });

  it('wraps cell hashes seamlessly across the s = 0 ring boundary', () => {
    const orbitalRing = debugRing();
    const C = orbitalRing.circumferenceM;
    const totalTiles = C / TILE_BASE_M;
    const lastTileTs0 = totalTiles - 1;

    // Step across tile (lastTileTs0 -> 0): cells at end of last tile & start of tile 0
    // wrap seamlessly without discontinuities.
    expect(wrapWorldCellS(lastTileTs0, 0)).toBe(
      floorMod(wrapWorldCellS(0, 0) - 128, CELL_WRAP_COUNT),
    );
    expect(CIRC_QUANTUM_M / CELL_SIZE_M).toBe(CELL_WRAP_COUNT);
  });

  it('fades smoothly to zero over the outer 25% of range for both low and high quality', () => {
    for (const quality of ['low', 'high'] as const) {
      const range = GROUNDCOVER_RANGE_M[quality];
      const fadeStart = range * 0.75;
      expect(computeFadeFactor(0, range)).toBe(1);
      expect(computeFadeFactor(fadeStart * 0.5, range)).toBe(1);
      expect(computeFadeFactor(fadeStart, range)).toBe(1);
      const mid = computeFadeFactor((fadeStart + range) * 0.5, range);
      expect(mid).toBeCloseTo(0.5, 6);
      expect(computeFadeFactor(range, range)).toBe(0);
      expect(computeFadeFactor(range + 5, range)).toBe(0);
    }
    expect(GROUNDCOVER_RANGE_M.low).toBe(30);
    expect(GROUNDCOVER_RANGE_M.high).toBe(90);
  });

  it('matches each @arcward/content groundcover species density over a large uniform patch', () => {
    const covers = plantSpecies().filter((s) => s.kind === 'groundcover');
    expect(covers.length).toBeGreaterThanOrEqual(4);

    // 200 x 200 cells = 40,000 cells = 1 hectare (multiple coarse 16-cell clump periods)
    const side = 200;
    for (const sp of covers) {
      let spawned = 0;
      let totalEff = 0;
      const expectedProb = sp.densityPerHa / CELLS_PER_HA;
      for (let u = 0; u < side; u++) {
        for (let s = 0; s < side; s++) {
          const clump = cellClumpNoise(s + 1000, u + 2000);
          const eff = effectiveCellDensity(sp.densityPerHa, sp.clumping, clump);
          totalEff += eff;
          const draw = hashToUnit(hashCell2D(s + 1000, u + 2000, 37));
          if (draw < eff) spawned++;
        }
      }
      const meanEff = totalEff / (side * side);
      const observedDensity = spawned / (side * side);
      expect(meanEff, `${sp.id} expected eff density`).toBeCloseTo(expectedProb, 2);
      expect(Math.abs(observedDensity - expectedProb), `${sp.id} observed density`).toBeLessThan(
        0.025,
      );
    }
  });

  it('respects material, slope, and altitude habitat constraints and cuts off above 50 m/s', () => {
    const base = {
      wrapCellS: 512,
      cellU: 128,
      camDs: 0.25,
      camDu: 0.25,
      tableOriginDs: 0,
      tableOriginDu: 0,
      maxRangeM: 30,
      densityPerHa: 40_000, // force spawnDraw check pass when eligible
      clumping: 0,
      slopeTan: 0.1,
      slopeMaxDeg: 30,
      heightM: 50,
      altitudeMinM: 1,
      altitudeMaxM: 600,
      materialAllowed: true,
    };

    expect(evalCellSample(base).visible).toBe(true);
    expect(evalCellSample({ ...base, materialAllowed: false }).visible).toBe(false);
    expect(evalCellSample({ ...base, slopeTan: 0.9 }).visible).toBe(false);
    expect(evalCellSample({ ...base, heightM: 0.5 }).visible).toBe(false);
    expect(evalCellSample({ ...base, heightM: 700 }).visible).toBe(false);

    const grid = createGridFrame();
    const cam = { ts0: 5, s: 12, u: 8, h: 10 };
    const origin = { absS: 5 * TILE_BASE_M, u: 0 };
    computeGridFrameInto(
      cam,
      origin,
      debugRing().circumferenceM,
      0,
      0,
      1.2,
      16 / 9,
      'high',
      35,
      true,
      grid,
    );
    expect(grid.maxRangeM).toBe(90);
    expect(grid.fadeStartM).toBeCloseTo(67.5, 6);

    computeGridFrameInto(
      cam,
      origin,
      debugRing().circumferenceM,
      0,
      0,
      1.2,
      16 / 9,
      'high',
      42.5,
      true,
      grid,
    );
    expect(grid.enabled).toBe(true);
    expect(grid.maxRangeM).toBeGreaterThan(20);
    expect(grid.maxRangeM).toBeLessThan(70);
    expect(grid.fadeStartM).toBeLessThan(grid.maxRangeM * 0.5);

    computeGridFrameInto(
      cam,
      origin,
      debugRing().circumferenceM,
      0,
      0,
      1.2,
      16 / 9,
      'low',
      MAX_GROUNDCOVER_SPEED_MPS,
      true,
      grid,
    );
    expect(grid.enabled).toBe(true);
    expect(grid.instanceCount).toBeGreaterThan(0);
    expect(grid.maxRangeM).toBeLessThan(5);
    expect(grid.fadeStartM).toBe(0);

    computeGridFrameInto(
      cam,
      origin,
      debugRing().circumferenceM,
      0,
      0,
      1.2,
      16 / 9,
      'low',
      MAX_GROUNDCOVER_SPEED_MPS + 0.1,
      true,
      grid,
    );
    expect(grid.enabled).toBe(false);
    expect(grid.instanceCount).toBe(0);
  });

  it('guards non-finite inputs across fade, density, and grid framing', () => {
    expect(computeFadeFactor(Number.NaN, 30)).toBe(0);
    expect(computeFadeFactor(10, Number.NaN)).toBe(0);
    expect(computeFadeFactor(10, 0)).toBe(0);
    expect(effectiveCellDensity(Number.NaN, 0.5, 0.5)).toBe(0);
    expect(effectiveCellDensity(20_000, Number.NaN, Number.NaN)).toBeCloseTo(0.5, 6);

    const grid = createGridFrame();
    const C = debugRing().circumferenceM;
    computeGridFrameInto(
      { ts0: Number.NaN, s: 0, u: 0, h: 0 },
      { absS: 0, u: 0 },
      C,
      0,
      0,
      1.2,
      16 / 9,
      'low',
      0,
      true,
      grid,
    );
    expect(grid.enabled).toBe(false);
    expect(grid.instanceCount).toBe(0);

    computeGridFrameInto(
      { ts0: 5, s: 12, u: 8, h: 10 },
      { absS: 5 * TILE_BASE_M, u: 0 },
      C,
      0,
      0,
      1.2,
      16 / 9,
      'low',
      Number.NaN,
      true,
      grid,
    );
    expect(grid.enabled).toBe(false);
  });

  it('detects spans strictly inside O’Neill Option B window strips without clipping land or boundaries', () => {
    const C = 20_480;
    expect(isGroundCoverSpanStrictlyInOneillWindow(4_000, 4_180, C, 0)).toBe(false);
    expect(isGroundCoverSpanStrictlyInOneillWindow(1_000, 1_180, C, 3)).toBe(false);
    expect(isGroundCoverSpanStrictlyInOneillWindow(4_000, 4_180, C, 3)).toBe(true);
    expect(isGroundCoverSpanStrictlyInOneillWindow(-300, -120, C, 3)).toBe(true);
    expect(isGroundCoverSpanStrictlyInOneillWindow(3_350, 3_530, C, 3)).toBe(false);
    expect(isGroundCoverSpanStrictlyInOneillWindow(6_750, 6_930, C, 3)).toBe(false);
    expect(isGroundCoverSpanStrictlyInOneillWindow(Number.NaN, 4_180, C, 3)).toBe(false);

    // Defaulted oneill-banded-v1 (ends: 'caps', omitted bands) resolves to 3 pairs (3L+3W),
    // while open rings & Option A stay 0; multi-tile RingPos wraps across circumferenceM cleanly.
    const defaultedOptionB = {
      ...debugRing(),
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: C,
      ends: 'caps' as const,
      generator: 'oneill-banded-v1' as const,
    };
    const optionA = { ...defaultedOptionB, bands: 1, generator: 'oneill-habitat-v1' as const };
    expect(groundCoverOneillBandPairCount(debugRing())).toBe(0);
    expect(groundCoverOneillBandPairCount(optionA)).toBe(0);
    expect(groundCoverOneillBandPairCount({ ...defaultedOptionB, bands: 6 })).toBe(3);
    expect(groundCoverOneillBandPairCount({ ...defaultedOptionB, bands: 3 })).toBe(3);
    expect(groundCoverOneillBandPairCount(defaultedOptionB)).toBe(3);
    expect(
      groundCoverOneillBandPairCount({
        ends: 'caps',
        bands: Number.NaN,
        generator: ' Oneill-Banded-V1 ',
      }),
    ).toBe(3);

    expect(isGroundCoverPosInOneillWindow(defaultedOptionB, { ts0: 16, s: 0 })).toBe(false);
    expect(isGroundCoverPosInOneillWindow(defaultedOptionB, { ts0: 64, s: 0 })).toBe(true);
    expect(isGroundCoverPosInOneillWindow(defaultedOptionB, { ts0: 384, s: 0 })).toBe(true);
    // Exact float64 multiple of tilesPerRing (320) whose ts0 * 64 overflows to Infinity.
    const hugeExactMultiple = 5 * 2 ** 1018;
    expect(Number.isFinite(hugeExactMultiple)).toBe(true);
    expect(Number.isFinite(hugeExactMultiple * TILE_BASE_M)).toBe(false);
    expect(
      isGroundCoverPosInOneillWindow(defaultedOptionB, { ts0: hugeExactMultiple, s: 4_096 }),
    ).toBe(true);
    expect(
      isGroundCoverPosInOneillWindow(defaultedOptionB, { ts0: hugeExactMultiple, s: 1_024 }),
    ).toBe(false);
    expect(isGroundCoverPosInOneillWindow(optionA, { ts0: 64, s: 0 })).toBe(false);
  });
});
