// Unit tests for apps/web/src/craft/lookahead.ts (#1101, Refs #331).
import type { CraftTelemetry, GenJob, GenResult } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import {
  attachCraftLookaheadRenderBridge,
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

  it('guards extreme velocity/currentS overflow, throwing cancel/onComplete, and disabled state cleanup (#1911)', async () => {
    const C = 1_000_000;
    // 1. Extreme finite velocity (1e200) and extreme currentS (1e308) remain finite in [0, C).
    const hugeVelFocus = computePredictiveFocusS(
      1000,
      makeTelemetry({ tier: 'ship', velS: 1e200, velU: 0 }),
      C,
      true,
    );
    expect(Number.isFinite(hugeVelFocus)).toBe(true);
    expect(hugeVelFocus).toBeGreaterThanOrEqual(0);
    expect(hugeVelFocus).toBeLessThan(C);
    expect(hugeVelFocus).toBeCloseTo(1000 + 24_000, 6);

    const hugeSFocus = computePredictiveFocusS(
      1e308,
      makeTelemetry({ tier: 'flycycle', velS: 500, velU: 0 }),
      C,
      true,
    );
    expect(Number.isFinite(hugeSFocus)).toBe(true);
    expect(hugeSFocus).toBeGreaterThanOrEqual(0);
    expect(hugeSFocus).toBeLessThan(C);

    // 2. Throwing onComplete does not produce unhandled rejection; throwing pool.cancel still clears all state;
    // disabling clears completed cache so re-enabling can re-prefetch cleanly.
    const resolvers: Array<(r: GenResult) => void> = [];
    let cancelCalls = 0;
    const pool: CraftPrefetchPool = {
      submit() {
        const id = resolvers.length + 1;
        const result = new Promise<GenResult>((resolve) => resolvers.push(resolve));
        return { id, result };
      },
      cancel() {
        cancelCalls++;
        if (cancelCalls === 1) throw new Error('cancel error');
      },
    };
    const ctrl = new CraftPrefetchController();
    const req0 = { key: { level: 3, ts: 1, tu: 0 }, forwardM: 100 };
    const reqs = [req0, { key: { level: 3, ts: 2, tu: 0 }, forwardM: 200 }];
    expect(
      ctrl.sync(pool, 'ring-x', reqs, true, () => {
        throw new Error('listener boom');
      }),
    ).toBe(2);

    // Completing job 0 with throwing onComplete succeeds without unhandled rejection.
    resolvers[0]?.({ kind: 'genTile' } as unknown as GenResult);
    await Promise.resolve();
    expect(ctrl.stats.completed).toBe(1);

    // Reset isolates throwing cancel() and clears inFlight.
    expect(() => ctrl.reset(pool)).not.toThrow();
    expect(ctrl.stats.inFlight).toBe(0);

    // After disabling with 0 inFlight, completed cache is cleared so re-enabling dispatches again.
    expect(ctrl.sync(pool, 'ring-x', [req0], true)).toBe(1);
    resolvers[2]?.({ kind: 'genTile' } as unknown as GenResult);
    await Promise.resolve();
    expect(ctrl.stats.inFlight).toBe(0);
    ctrl.sync(pool, 'ring-x', [], false);
    expect(ctrl.sync(pool, 'ring-x', [req0], true)).toBe(1);
  });

  it('isolates throwing pool.cancel()/submit() in sync(), guards non-array requests/null keys, and isolates throwing bridge targets', () => {
    let nextId = 1;
    let cancelAttempts = 0;
    const pool: CraftPrefetchPool = {
      submit(job) {
        const id = nextId++;
        if (job.kind === 'genTile' && job.key.ts === 99) {
          throw new Error('submit boom');
        }
        return {
          id,
          result: new Promise<GenResult>(() => {}),
        };
      },
      cancel() {
        cancelAttempts++;
        throw new Error('sync cancel boom');
      },
    };
    const ctrl = new CraftPrefetchController();
    const reqA = { key: { level: 3, ts: 1, tu: 0 }, forwardM: 100 };
    const reqB = { key: { level: 3, ts: 2, tu: 0 }, forwardM: 200 };
    const reqThrow = { key: { level: 3, ts: 99, tu: 0 }, forwardM: 300 };
    expect(ctrl.sync(pool, 'ring-g', [reqA, reqB], true)).toBe(2);

    // Non-array requests and null markResident key do not crash.
    expect(() => ctrl.markResident('ring-g', null as never)).not.toThrow();
    expect(() => ctrl.sync(pool, 'ring-g', null as never, true)).not.toThrow();
    expect(ctrl.stats.inFlight).toBe(0);

    // Throwing pool.cancel() during corridor shift and throwing pool.submit() stay isolated.
    expect(ctrl.sync(pool, 'ring-g', [reqA], true)).toBe(1);
    expect(ctrl.sync(pool, 'ring-g', [reqThrow, reqB], true)).toBe(1);
    expect(cancelAttempts).toBeGreaterThanOrEqual(2);
    expect(ctrl.stats.inFlight).toBe(1);

    // attachCraftLookaheadRenderBridge guards nullish scope/target and throwing target consumer.
    expect(() => attachCraftLookaheadRenderBridge(null as never, null as never)()).not.toThrow();
    const listeners: Array<(ev: MessageEvent) => void> = [];
    const detach = attachCraftLookaheadRenderBridge(
      {
        addEventListener(_t, fn) {
          listeners.push(fn);
        },
        removeEventListener() {
          throw new Error('detach fault');
        },
      },
      {
        setCraftLookaheadTelemetry() {
          throw new Error('target fault');
        },
      },
    );
    expect(() =>
      listeners[0]?.({ data: { type: 'setRing', spec: {} } } as MessageEvent),
    ).not.toThrow();
    expect(() => detach()).not.toThrow();
  });
});
