// 0-ULP parity, exception-safety, reset, and Rule-9 seam-query budget tests
// for the 4x4 (16-slot) sliding-window CarveSet point cache (#5376, Design 64).
import { BUDGETS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../../context/ring-context.ts';
import {
  clearCarveSet,
  createPointBlockCache,
  POINT_BLOCK_M,
  type PointBlockCache,
} from './point-cache.ts';
import {
  carveInSet,
  carvePoint,
  createCarveSet,
  emptyWaterInfo,
  gatherRegion,
  resetPointCache,
} from './valley.ts';

function singleSlotReferenceCarvePoint(
  cache: {
    ctx: RingContext | null;
    ts0: number;
    ub: number;
    set: ReturnType<typeof createCarveSet>;
  },
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  base: number,
  gullies: boolean,
  info: ReturnType<typeof emptyWaterInfo>,
): number {
  const ub = Math.floor(u / POINT_BLOCK_M);
  if (cache.ctx !== ctx || cache.ts0 !== ts0 || cache.ub !== ub) {
    cache.ctx = null;
    gatherRegion(
      ctx,
      ts0 * POINT_BLOCK_M + POINT_BLOCK_M * 0.5,
      POINT_BLOCK_M * 0.5,
      ub * POINT_BLOCK_M,
      (ub + 1) * POINT_BLOCK_M,
      cache.set,
    );
    cache.ctx = ctx;
    cache.ts0 = ts0;
    cache.ub = ub;
  }
  return carveInSet(cache.set, ts0 * POINT_BLOCK_M + s, u, base, gullies, info);
}

describe('water/carve/point-cache (#5376 Design 64 hill-climb)', () => {
  it('matches single-slot reference to 0 ULP (Object.is) across all 5 ring classes and 64m seams', () => {
    resetPointCache();
    const refState = {
      ctx: null as RingContext | null,
      ts0: Number.NaN,
      ub: Number.NaN,
      set: createCarveSet(),
    };
    const gotInfo = emptyWaterInfo();
    const wantInfo = emptyWaterInfo();

    for (const presetName of ['small', 'bishop', 'great', 'orbital', 'firstLight'] as const) {
      const preset = presets[presetName];
      if (!preset) continue;
      const ctx = ringContext(ringSpecFromName('amber-reach', preset).spec);
      const baseTs0 = presetName === 'great' ? 70_000_000_000 : 10;
      const halfSpan = Math.min(ctx.halfWidthM, 256);

      for (let i = 0; i < 64; i++) {
        const ts0 = baseTs0 + (i % 4);
        const s = i % 2 === 0 ? 0.05 + (i % 5) * 0.2 : 63.95 - (i % 5) * 0.2;
        const u = ((i * 37.5) % (halfSpan * 2)) - halfSpan;
        const base = -15 + (i % 30) * 1.25;
        const gullies = i % 3 !== 0;

        const got = carvePoint(ctx, ts0, s, u, base, gullies, gotInfo);
        const want = singleSlotReferenceCarvePoint(
          refState,
          ctx,
          ts0,
          s,
          u,
          base,
          gullies,
          wantInfo,
        );
        expect(Object.is(got, want), `${presetName}#${i} height`).toBe(true);
        expect(Object.is(gotInfo.kind, wantInfo.kind), `${presetName}#${i} kind`).toBe(true);
        expect(Object.is(gotInfo.surfaceM, wantInfo.surfaceM), `${presetName}#${i} surfaceM`).toBe(
          true,
        );
        expect(Object.is(gotInfo.flowS, wantInfo.flowS), `${presetName}#${i} flowS`).toBe(true);
        expect(Object.is(gotInfo.flowU, wantInfo.flowU), `${presetName}#${i} flowU`).toBe(true);
      }
    }
  });

  it('invalidates cleanly on reset and clears slot tag if gatherBlock throws', () => {
    const ctx = ringContext(ringSpecFromName('amber-reach', presets.small).spec);
    let gatherCalls = 0;
    let shouldThrow = false;
    const cache: PointBlockCache = createPointBlockCache(
      createCarveSet,
      (c, sMid, halfS, u0, u1, set) => {
        gatherCalls++;
        if (shouldThrow) throw new Error('synthetic gather failure');
        gatherRegion(c, sMid, halfS, u0, u1, set);
      },
    );

    const first = cache.get(ctx, 10, 50);
    expect(cache.get(ctx, 11, 50)).not.toBe(first);
    expect(cache.get(ctx, 10, 50)).toBe(first);
    expect(gatherCalls).toBe(2);

    shouldThrow = true;
    expect(() => cache.get(ctx, 10, -20)).toThrow('synthetic gather failure');
    shouldThrow = false;
    // Failed gather must not poison slot with stale/partial state on retry.
    const recovered = cache.get(ctx, 10, -20);
    expect(recovered.ctx).toBe(ctx);
    expect(gatherCalls).toBe(4);

    cache.reset();
    cache.get(ctx, 10, 50);
    expect(gatherCalls).toBe(5);
  });

  it('keeps empty-set fast-exit bit-exact with full carveInSet and meets Rule-9 seam budget', async () => {
    const ctx = ringContext(ringSpecFromName('great-noon-walk').spec);
    const emptySet = createCarveSet();
    emptySet.ctx = ctx;
    const info = emptyWaterInfo();
    expect(Object.is(carveInSet(emptySet, 100, 50, -5, true, info), -5)).toBe(true);
    expect(info.surfaceM).toBe(ctx.waterLevelM);
    expect(Object.is(carveInSet(emptySet, 100, 50, 250, true, info), 250)).toBe(true);
    expect(Number.isNaN(info.surfaceM)).toBe(true);

    // Warm the 4x4 seam neighborhood before budget sampling.
    carvePoint(ctx, 10, 63.95, 50, 10, true, null);
    carvePoint(ctx, 11, 0.05, 50, 10, true, null);

    let sink = 0;
    const iters = 4_000;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          sink += carvePoint(ctx, 10 + (i & 1), (i & 1) !== 0 ? 0.05 : 63.95, 50, 10, true, null);
        }
      },
      { rounds: 6, warmups: 1 },
    );
    const normUs = (m.normalisedMs * 1000) / iters;
    expect(Number.isFinite(sink)).toBe(true);
    expect(normUs).toBeLessThan(BUDGETS.heightAtUs * 10);
  });

  it('clearCarveSet and ring switches release prior RingContext and fineGridBuf refs (#6076)', () => {
    const ctxGreat = ringContext(ringSpecFromName('amber-reach', presets.great).spec);
    const ctxSmall = ringContext(ringSpecFromName('amber-reach', presets.small).spec);

    const directSet = createCarveSet();
    gatherRegion(ctxGreat, 128, 128, -64, 64, directSet);
    expect(directSet.ctx).toBe(ctxGreat);
    expect(directSet.fineGrid).not.toBeNull();
    expect(directSet.fineGridBuf.blocks.length).toBeGreaterThan(0);

    clearCarveSet(directSet);
    expect(directSet.ctx).toBeNull();
    expect(directSet.provinces).toHaveLength(0);
    expect(directSet.fineGrid).toBeNull();
    expect(directSet.fineGridBuf.blocks).toHaveLength(0);
    expect(directSet.fineGridBuf.cols).toBe(0);
    expect(directSet.fineGridBuf.rows).toBe(0);

    const cache = createPointBlockCache(createCarveSet, gatherRegion, clearCarveSet);
    const slot0 = cache.get(ctxGreat, 10, 50);
    const slot1 = cache.get(ctxGreat, 11, 50);
    expect(slot0.ctx).toBe(ctxGreat);
    expect(slot1.ctx).toBe(ctxGreat);

    // Switching to another RingContext must immediately clear all stale slots from the prior ring.
    const slotB = cache.get(ctxSmall, 12, 50);
    expect(slotB.ctx).toBe(ctxSmall);
    expect(slot0.ctx).toBeNull();
    expect(slot0.provinces).toHaveLength(0);
    expect(slot0.fineGrid).toBeNull();
    expect(slot0.fineGridBuf.blocks).toHaveLength(0);
    expect(slot1.ctx).toBeNull();
    expect(slot1.provinces).toHaveLength(0);
    expect(slot1.fineGrid).toBeNull();
    expect(slot1.fineGridBuf.blocks).toHaveLength(0);
  });
});
