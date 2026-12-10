import type { RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  attachNotableFeaturesOverlay,
  notableFeatureKindColor,
  safeNotableFeatureDeltaS,
  wrapNotableFeatureAbsS,
} from './boot.ts';
import { clampFeatureLabelPos, computeBadgeRect, OVERLAY_Z_INDEX } from './layout.ts';

describe('worldgen-notable-features — layout, prototype-safe colors, overflow-safe s math & visibility rAF', () => {
  it('clamps label and badge rects without NaN or -0 and keeps z-index below .aw-ui', () => {
    expect(OVERLAY_Z_INDEX).toBeLessThan(10);

    const [lx, ly] = clampFeatureLabelPos(-0, -0, Number.NaN, 320, 240);
    expect(Object.is(lx, -0)).toBe(false);
    expect(Object.is(ly, -0)).toBe(false);
    expect(lx).toBe(8);
    expect(ly).toBe(17);

    const [lxFar, lyFar] = clampFeatureLabelPos(9999, 9999, 100, 320, 240);
    expect(lxFar).toBe(212);
    expect(lyFar).toBe(223);

    const [bx, by, bw, bh] = computeBadgeRect(Number.NaN, Number.NaN, Number.NaN);
    expect(Object.is(bx, -0)).toBe(false);
    expect(Object.is(by, -0)).toBe(false);
    expect(Object.is(bw, -0)).toBe(false);
    expect([bx, by, bw, bh]).toEqual([8, 8, 0, 22]);
  });

  it('rejects prototype keys in notableFeatureKindColor and wraps extreme ts0/s without overflow', () => {
    expect(notableFeatureKindColor('peak')).toBe('#f59e0b');
    expect(notableFeatureKindColor('waterfall')).toBe('#22d3ee');
    expect(notableFeatureKindColor('toString')).toBe('#f8fafc');
    expect(notableFeatureKindColor('constructor')).toBe('#f8fafc');
    expect(notableFeatureKindColor('__proto__')).toBe('#f8fafc');
    expect(notableFeatureKindColor(null)).toBe('#f8fafc');

    const circM = 1_048_576;
    const hugeFrom = { ts0: 1e305, s: 1e308, u: 0, h: 0 };
    const hugeTo = { ts0: -1e305, s: -1e308, u: 0, h: 0 };
    const wrapped = wrapNotableFeatureAbsS(hugeFrom, circM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(circM);
    expect(Object.is(wrapped, -0)).toBe(false);

    const delta = safeNotableFeatureDeltaS(hugeFrom, hugeTo, circM);
    expect(Number.isFinite(delta)).toBe(true);
    expect(Math.abs(delta)).toBeLessThanOrEqual(circM * 0.5);
    expect(Object.is(delta, -0)).toBe(false);

    // Normal wrap-around seam delta remains exact.
    expect(
      safeNotableFeatureDeltaS(
        { ts0: 0, s: circM - 10, u: 0, h: 0 },
        { ts0: 0, s: 15, u: 0, h: 0 },
        circM,
      ),
    ).toBe(25);
    expect(wrapNotableFeatureAbsS([] as never, circM)).toBe(0);
    expect(safeNotableFeatureDeltaS([] as never, hugeTo, circM)).toBe(0);
    expect(safeNotableFeatureDeltaS(hugeFrom, hugeTo, 0)).toBe(0);
  });

  it('guards nullish/array spec, pauses rAF when hidden, and isolates throwing teardown hooks', () => {
    const fakeOverlay = {
      width: 0,
      height: 0,
      style: { left: '', top: '', width: '', height: '' },
      getContext: () => null,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 180 }),
    } as unknown as HTMLCanvasElement;

    expect(
      attachNotableFeaturesOverlay(
        { spec: [] as unknown as RingSpec } as unknown as App,
        undefined,
        fakeOverlay,
      ),
    ).toBeUndefined();
    expect(
      attachNotableFeaturesOverlay(null as unknown as App, undefined, fakeOverlay),
    ).toBeUndefined();

    const listeners = new Map<string, Set<() => void>>();
    let hidden = false;
    const ownerDoc = {
      get hidden() {
        return hidden;
      },
      addEventListener(type: string, fn: () => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
        throw new Error('remove listener failed');
      },
    };
    const rafQueue: Array<() => void> = [];
    let nextId = 1;
    const cancelRaf = vi.fn();
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafQueue.push(() => cb(0));
      return nextId++;
    }) as typeof globalThis.requestAnimationFrame;
    globalThis.cancelAnimationFrame =
      cancelRaf as unknown as typeof globalThis.cancelAnimationFrame;

    try {
      let offRingCalls = 0;
      const app = {
        spec: { radiusM: 100_000, circumferenceM: 628_318 } as RingSpec,
        onRingChange: () => () => {
          offRingCalls++;
          throw new Error('offRing failed');
        },
        readLiveView: () => {
          throw new Error('liveView failed');
        },
      } as unknown as App;
      const overlay = {
        ...fakeOverlay,
        ownerDocument: ownerDoc,
      } as unknown as HTMLCanvasElement;

      const handle = attachNotableFeaturesOverlay(app, undefined, overlay);
      expect(handle).toBeDefined();
      expect(rafQueue).toHaveLength(1);

      // Hide tab: cancels pending rAF and suppresses rescheduling while hidden.
      hidden = true;
      for (const fn of listeners.get('visibilitychange') ?? []) fn();
      expect(cancelRaf).toHaveBeenCalledTimes(1);
      const hiddenLen = rafQueue.length;
      rafQueue[0]?.();
      expect(rafQueue).toHaveLength(hiddenLen);

      // Show tab: resumes rAF loop cleanly.
      hidden = false;
      for (const fn of listeners.get('visibilitychange') ?? []) fn();
      expect(rafQueue).toHaveLength(hiddenLen + 1);

      // dispose() is idempotent and isolates throwing cleanup callbacks.
      expect(() => handle?.dispose()).not.toThrow();
      expect(() => handle?.dispose()).not.toThrow();
      expect(offRingCalls).toBe(1);
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancel;
    }
  });
});
