// Unit tests for apps/web/src/craft/lookahead.ts (#1101, Refs #331).

import type { CraftTelemetry, GenJob, GenResult } from '@arcward/core';
import { PROTOCOL_VERSION } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import {
  attachCraftLookaheadRenderBridge,
  CRAFT_PREFETCH_MAX_PER_TICK,
  CraftPrefetchController,
  type CraftPrefetchPool,
  type CraftPrefetchRequest,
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

  it('guards malformed requests, throwing pool.submit/cancel, invalid keys/telemetry, and attachCraftLookaheadRenderBridge edge cases', async () => {
    // 1. computePredictiveFocusS ignores invalid tier, non-object telemetry, and degenerate circumferenceM.
    expect(
      computePredictiveFocusS(
        100,
        makeTelemetry({ tier: 'hovercraft' as unknown as CraftTelemetry['tier'] }),
        1_000_000,
        true,
      ),
    ).toBe(100);
    expect(computePredictiveFocusS(100, 'bad' as unknown as CraftTelemetry, 1_000_000, true)).toBe(
      100,
    );
    expect(computePredictiveFocusS(100, makeTelemetry(), 0, true)).toBe(100);

    // 2. sync() handles nullish/non-array requests, malformed entries, invalid keys, and throwing cancel()/submit().
    const rejectors: Array<(err: unknown) => void> = [];
    const cancelled: number[] = [];
    let submitMode: 'normal' | 'throw' | 'invalid' | 'reject' = 'normal';
    const pool: CraftPrefetchPool = {
      submit() {
        if (submitMode === 'throw') throw new Error('submit boom');
        if (submitMode === 'invalid') return { id: Number.NaN } as never;
        const id = rejectors.length + 1;
        const result = new Promise<GenResult>((_res, rej) => {
          rejectors.push(rej);
        });
        return { id, result };
      },
      cancel(id) {
        cancelled.push(id);
        throw new Error('cancel boom during sync');
      },
    };
    const ctrl = new CraftPrefetchController();

    // Non-string ringKey / invalid TileKey in markResident / nullish requests safely return 0.
    ctrl.markResident('', { level: 3, ts: 1, tu: 0 });
    expect(ctrl.sync(pool, '', [{ key: { level: 3, ts: 1, tu: 0 }, forwardM: 100 }], true)).toBe(0);
    expect(
      ctrl.sync(pool, 'ring-g', null as unknown as readonly CraftPrefetchRequest[], true),
    ).toBe(0);

    // Mixed valid + malformed request items only dispatch the valid TileKey.
    const mixedReqs = [
      null,
      { key: null, forwardM: 100 },
      { key: { level: -1, ts: 1, tu: 0 }, forwardM: 100 },
      { key: { level: 3, ts: Number.NaN, tu: 0 }, forwardM: 100 },
      { key: { level: 3, ts: 10, tu: 0 }, forwardM: Number.NaN },
    ] as unknown as readonly CraftPrefetchRequest[];
    expect(ctrl.sync(pool, 'ring-g', mixedReqs, true)).toBe(1);
    expect(ctrl.stats.inFlight).toBe(1);

    // Heading reversal triggers throwing pool.cancel in stale cleanup yet still removes stale & submits new job.
    expect(
      ctrl.sync(pool, 'ring-g', [{ key: { level: 3, ts: 20, tu: 0 }, forwardM: 50 }], true),
    ).toBe(1);
    expect(cancelled).toContain(1);
    expect(ctrl.stats.inFlight).toBe(1);

    // Throwing submit() and malformed submit() returns do not corrupt controller state.
    submitMode = 'throw';
    expect(
      ctrl.sync(pool, 'ring-g', [{ key: { level: 3, ts: 30, tu: 0 }, forwardM: 50 }], true),
    ).toBe(0);
    submitMode = 'invalid';
    expect(
      ctrl.sync(pool, 'ring-g', [{ key: { level: 3, ts: 31, tu: 0 }, forwardM: 50 }], true),
    ).toBe(0);

    // Rejected job clears inFlight cleanly without unhandled rejection.
    submitMode = 'reject';
    expect(
      ctrl.sync(pool, 'ring-g', [{ key: { level: 3, ts: 32, tu: 0 }, forwardM: 50 }], true),
    ).toBe(1);
    rejectors[rejectors.length - 1]?.(new Error('worker aborted'));
    await Promise.resolve();
    expect(ctrl.stats.inFlight).toBe(0);

    // 3. attachCraftLookaheadRenderBridge guards invalid args, nullish events, throwing target/remove, and double detach.
    expect(() =>
      attachCraftLookaheadRenderBridge(null as never, { setCraftLookaheadTelemetry: vi.fn() })(),
    ).not.toThrow();
    expect(() =>
      attachCraftLookaheadRenderBridge({ addEventListener: vi.fn() }, null as never)(),
    ).not.toThrow();

    let handler: ((ev: MessageEvent) => void) | undefined;
    let throwTarget = true;
    const seenTelemetry: Array<CraftTelemetry | null> = [];
    const detach = attachCraftLookaheadRenderBridge(
      {
        addEventListener: (_t, fn) => {
          handler = fn;
        },
        removeEventListener: () => {
          throw new Error('scope gone');
        },
      },
      {
        setCraftLookaheadTelemetry(t) {
          if (throwTarget) throw new Error('target error');
          seenTelemetry.push(t);
        },
      },
    );

    // Nullish MessageEvent or throwing target never throws out of listener.
    expect(() => handler?.(null as unknown as MessageEvent)).not.toThrow();
    expect(() =>
      handler?.({
        data: { v: PROTOCOL_VERSION, type: 'setRing' },
      } as unknown as MessageEvent),
    ).not.toThrow();

    throwTarget = false;
    handler?.({ data: { v: PROTOCOL_VERSION, type: 'setRing' } } as unknown as MessageEvent);
    expect(seenTelemetry).toEqual([null]);

    // Idempotent detach isolates throwing removeEventListener and ignores later messages.
    expect(() => {
      detach();
      detach();
    }).not.toThrow();
    handler?.({
      data: { v: PROTOCOL_VERSION, type: 'setCraftState', ...makeTelemetry() },
    } as unknown as MessageEvent);
    expect(seenTelemetry).toEqual([null]);
  });
});
