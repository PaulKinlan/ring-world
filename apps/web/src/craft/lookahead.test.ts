// Unit tests for apps/web/src/craft/lookahead.ts (#1101, Refs #331).
import type { CraftTelemetry, GenJob, GenResult } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import {
  CRAFT_PREFETCH_MAX_PER_TICK,
  CraftPrefetchController,
  type CraftPrefetchPool,
  computePredictiveFocusS,
} from './lookahead.ts';

function makeTelemetry(overrides: Partial<CraftTelemetry> = {}): CraftTelemetry {
  return {
    tier: 'ship',
    mounted: true,
    speedMps: 400,
    velS: 400,
    velU: 0,
    velH: 0,
    altAglM: 120,
    energy: 1,
    boostActive: false,
    overWater: false,
    grounded: false,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
    ...overrides,
  };
}

function makeFakePool() {
  let nextId = 1;
  const submitted: Array<{
    id: number;
    job: GenJob;
    priority: number;
    resolve: (r: GenResult) => void;
  }> = [];
  const cancelled: number[] = [];
  const pool: CraftPrefetchPool = {
    submit(job, priority) {
      const id = nextId++;
      let resolve!: (r: GenResult) => void;
      const result = new Promise<GenResult>((res) => {
        resolve = res;
      });
      submitted.push({ id, job, priority, resolve });
      return { id, result };
    },
    cancel(id) {
      cancelled.push(id);
    },
  };
  return { pool, submitted, cancelled };
}

describe('computePredictiveFocusS (#1101)', () => {
  const CIRC = 6_400_000;

  it('returns exact currentS when disabled, unmounted, idle, or non-finite', () => {
    expect(computePredictiveFocusS(1234.5, makeTelemetry(), CIRC, false)).toBe(1234.5);
    expect(computePredictiveFocusS(1234.5, makeTelemetry({ tier: 'none' }), CIRC, true)).toBe(
      1234.5,
    );
    expect(
      computePredictiveFocusS(1234.5, makeTelemetry({ velS: 10, speedMps: 10 }), CIRC, true),
    ).toBe(1234.5);
    expect(computePredictiveFocusS(Number.NaN, makeTelemetry(), CIRC, true)).toBeNaN();
  });

  it('shifts focus forward along velS and wraps cleanly across the s = 0 seam', () => {
    // 400 m/s * 6 s = +2400 m -> wraps from (CIRC - 500) to 1900 m.
    const next = computePredictiveFocusS(CIRC - 500, makeTelemetry({ velS: 400 }), CIRC, true);
    expect(next).toBeCloseTo(1900, 3);

    // Anti-spinward wrap across 0.
    const back = computePredictiveFocusS(500, makeTelemetry({ velS: -400 }), CIRC, true);
    expect(back).toBeCloseTo(CIRC - 1900, 3);
  });
});

describe('CraftPrefetchController (#1101)', () => {
  it('caps per-tick submissions, deduplicates resident tiles, and cancels stale jobs on heading change or disable', async () => {
    const { pool, submitted, cancelled } = makeFakePool();
    const ctrl = new CraftPrefetchController();

    const batch = Array.from({ length: 6 }, (_, i) => ({
      key: { level: 3, ts: 10 + i, tu: 0 },
      forwardM: (i + 1) * 500,
    }));

    // Disabled -> 0 submissions.
    expect(ctrl.sync(pool, 'ring-a', batch, false)).toBe(0);
    expect(submitted).toHaveLength(0);

    // Enabled -> capped at CRAFT_PREFETCH_MAX_PER_TICK (4).
    expect(ctrl.sync(pool, 'ring-a', batch, true)).toBe(CRAFT_PREFETCH_MAX_PER_TICK);
    expect(submitted).toHaveLength(CRAFT_PREFETCH_MAX_PER_TICK);
    expect(ctrl.stats.inFlight).toBe(CRAFT_PREFETCH_MAX_PER_TICK);

    // Completing job 0 invokes onComplete and deduplicates future syncs.
    const onComplete = vi.fn();
    expect(ctrl.sync(pool, 'ring-a', batch, true, onComplete)).toBe(2);
    submitted[0]?.resolve({ kind: 'genTile' } as unknown as GenResult);
    await Promise.resolve();
    expect(ctrl.stats.completed).toBe(1);

    // Reversing heading cancels all now-stale in-flight corridor jobs cleanly.
    const reversed = [{ key: { level: 3, ts: 90, tu: 0 }, forwardM: 500 }];
    expect(ctrl.sync(pool, 'ring-a', reversed, true)).toBe(1);
    expect(cancelled.length).toBeGreaterThanOrEqual(5);

    // Ring switch cancels remaining in-flight jobs.
    const prevCancelled = cancelled.length;
    expect(ctrl.sync(pool, 'ring-b', reversed, true)).toBe(1);
    expect(cancelled.length).toBe(prevCancelled + 1);

    // Disabling cancels cleanly.
    ctrl.sync(pool, 'ring-b', reversed, false);
    expect(ctrl.stats.inFlight).toBe(0);
  });
});
