import type { OverviewData } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { CELL_IN, CELL_LAKE, CELL_RIVER, type WaterNetwork } from '../water/network/tree.ts';
import {
  addNetworkToOverview,
  applyInlandWater,
  createOverviewInlandWater,
  overviewProvinceOrder,
} from './inland-water.ts';

const ctx = ringContext(ringSpecFromName('amber-reach', presets.small).spec);
const W = 64;
const H = 8;
const texelS = ctx.spec.circumferenceM / W;
const texelU = ctx.spec.widthM / H;

/** A network of 1 km cells inside texel (0, 0): a lake over the first `lakeCells`, a river beside it. */
function net(
  lakeCells: number,
  riverWidthM: number,
  originS = 0,
  level = -50,
  id = 7,
): WaterNetwork {
  const cellM = 1024;
  const nx = Math.floor(texelS / cellM);
  const ny = Math.floor(texelU / cellM);
  const n = nx * ny;
  const flags = new Uint8Array(n);
  const lakeIndex = new Uint16Array(n).fill(0xffff);
  const widthM = new Float32Array(n);
  const levelM = new Float32Array(n).fill(level);
  for (let c = 0; c < n; c++) {
    if (c < lakeCells) {
      flags[c] = CELL_IN | CELL_LAKE;
      lakeIndex[c] = 0;
    } else {
      flags[c] = CELL_IN | CELL_RIVER;
      widthM[c] = riverWidthM;
    }
  }
  return {
    provinceId: id,
    originS,
    originU: -ctx.spec.widthM / 2,
    cellM,
    nx,
    ny,
    flags,
    lakeIndex,
    widthM,
    levelM,
    lakes: [
      {
        levelM: -50,
        areaM2: 0,
        maxDepthM: 1,
        outletCell: -1,
        cellCount: lakeCells,
        flags: 0,
        polygon: new Float32Array(),
      },
    ],
  } as unknown as WaterNetwork;
}

function land(): OverviewData {
  return {
    ringKey: ctx.ringKey,
    width: W,
    height: H,
    rows: [0, H],
    albedo: new Uint8Array(W * H * 4),
    heights: new Float32Array(W * H).fill(100),
  };
}

describe('inland water on the overview', () => {
  it('turns a texel to water once lakes and channels cover half of it', () => {
    const cells = Math.floor(texelS / 1024) * Math.floor(texelU / 1024);
    const w = createOverviewInlandWater(ctx, W, H);
    expect(addNetworkToOverview(ctx, w, net(Math.floor(cells * 0.3), 10))).toEqual([0, 1]);
    const a = land();
    expect(applyInlandWater(w, a)).toBe(false);

    const w2 = createOverviewInlandWater(ctx, W, H);
    addNetworkToOverview(ctx, w2, net(Math.ceil(cells * 0.75), 10));
    const b = land();
    expect(applyInlandWater(w2, b)).toBe(true);
    expect(b.albedo[3]).toBe(255);
    expect(b.heights[0]).toBe(-50);
    expect(b.albedo[7]).toBe(0); // the next texel along is untouched
    // The same province twice adds nothing.
    expect(addNetworkToOverview(ctx, w2, net(cells, 10))).toBeNull();
  });

  it('counts a cell by its overlap with each texel, not by its centre', () => {
    const cells = Math.floor(texelS / 1024) * Math.floor(texelU / 1024);
    const w = createOverviewInlandWater(ctx, W, H);
    // 80% of a texel's worth of lake, straddling the border between texels 0 and 1 (s wraps).
    addNetworkToOverview(ctx, w, net(Math.ceil(cells * 0.8), 0, -texelS / 2));
    const a = land();
    // Each side holds about 40%: neither turns to water.
    expect(applyInlandWater(w, a)).toBe(false);
    const total = Array.from(w.coverM2).reduce((x, y) => x + y, 0);
    expect(total).toBeCloseTo(Math.ceil(cells * 0.8) * 1024 * 1024, -3);
  });

  it('lets a later, lower lake lower a texel already stamped', () => {
    const cells = Math.floor(texelS / 1024) * Math.floor(texelU / 1024);
    const w = createOverviewInlandWater(ctx, W, H);
    addNetworkToOverview(ctx, w, net(cells, 0, 0, 80, 1));
    const a = land();
    expect(applyInlandWater(w, a)).toBe(true);
    expect(a.heights[0]).toBe(80);
    addNetworkToOverview(ctx, w, net(1, 0, 0, 20, 2));
    expect(applyInlandWater(w, a)).toBe(true);
    expect(a.heights[0]).toBe(20);
    expect(applyInlandWater(w, a)).toBe(false);
  });

  it('lists every province once, nearest first', () => {
    const order = overviewProvinceOrder(ctx, ctx.spec.circumferenceM * 0.5);
    expect(new Set(order).size).toBe(order.length);
    expect(order.length).toBe(ctx.provincePeriodS * 6);
    expect(Math.floor((order[0] as number) / 8)).toBe(Math.floor(ctx.provincePeriodS / 2));
  });
});
