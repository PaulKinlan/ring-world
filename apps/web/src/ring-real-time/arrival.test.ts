// The arrival record, the address rule and the flag file of web-ring-real-time (#5070).
import { afterEach, describe, expect, it } from 'vitest';
import type { AppOptions } from '../app.ts';
import flag, { RING_REAL_TIME_FLAG } from '../flags/web-ring-real-time.ts';
import { SAVE_SPECS } from '../save-registry/stores.ts';
import { addressFromView, ringSpecFromName, tAt } from '../world.ts';
import {
  ARRIVED_STORAGE_KEY,
  arrivedBeforeThisLoad,
  markArrived,
  resetArrivalForTests,
  skipArrivalTime,
} from './arrival.ts';

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

afterEach(() => resetArrivalForTests());

describe('arrival record', () => {
  it('a first visit is remembered, and the answer for this page load does not change', () => {
    const storage = memory();
    expect(arrivedBeforeThisLoad(storage)).toBe(false);
    expect(markArrived(1_800_000_000_123.6, storage)).toBe(true);
    expect(JSON.parse(storage.data.get(ARRIVED_STORAGE_KEY) ?? '')).toEqual({
      v: 1,
      firstMs: 1_800_000_000_124,
    });
    // Still "first arrival" for everything that asks during this load.
    expect(arrivedBeforeThisLoad(storage)).toBe(false);
    resetArrivalForTests();
    // The next load.
    expect(arrivedBeforeThisLoad(storage)).toBe(true);
    markArrived(5, storage);
    expect(JSON.parse(storage.data.get(ARRIVED_STORAGE_KEY) ?? '').firstMs).toBe(1_800_000_000_124);
  });

  it('marking first still leaves this load a first arrival', () => {
    const storage = memory();
    markArrived(1, storage);
    expect(arrivedBeforeThisLoad(storage)).toBe(false);
  });

  it('a shared world never jumps to its own dawn, not even on a first arrival', () => {
    const storage = memory();
    expect(skipArrivalTime({ ringRealTime: true, address: {} }, storage)).toBe(false);
    expect(skipArrivalTime({ ringRealTime: true, address: { shared: true } }, storage)).toBe(true);
  });

  it('blocked storage reads as "been here before": the ring opens at now', () => {
    expect(arrivedBeforeThisLoad(null)).toBe(true);
    resetArrivalForTests();
    const broken = {
      getItem(): string | null {
        throw new Error('blocked');
      },
      setItem(): void {
        throw new Error('blocked');
      },
    };
    expect(arrivedBeforeThisLoad(broken)).toBe(true);
    expect(markArrived(1, broken)).toBe(false);
    expect(markArrived(1, null)).toBe(false);
  });

  it('first light keeps its arrival time unless the ring keeps real time and you have been before', () => {
    const fresh = memory();
    expect(skipArrivalTime({ ringRealTime: true }, fresh)).toBe(false);
    resetArrivalForTests();
    const seen = memory({ [ARRIVED_STORAGE_KEY]: '{"v":1,"firstMs":1}' });
    expect(skipArrivalTime({ ringRealTime: true }, seen)).toBe(true);
    // Flag off: first light behaves exactly as before, whatever is stored.
    expect(skipArrivalTime({ ringRealTime: false }, seen)).toBe(false);
    expect(skipArrivalTime({}, seen)).toBe(false);
    expect(skipArrivalTime(undefined, seen)).toBe(false);
  });

  it('is registered in the save registry under its key', () => {
    const spec = SAVE_SPECS.find((s) => s.name === 'arrived');
    expect(spec?.locations).toEqual([{ area: 'local', name: ARRIVED_STORAGE_KEY }]);
  });
});

describe('addressFromView in ring time', () => {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
  const base = { ring: 'amber-hollow', overrides: {}, flags: [] };
  const view = {
    pos: { ts0: 10, s: 5, u: 0, h: 2 },
    look: [0.1, 0] as [number, number],
    timeS: 30_000_500,
  };

  it('keeps t when the view has no ring time (the flag is off)', () => {
    const a = addressFromView(spec, base, view);
    expect(a.t).toBeCloseTo(tAt(spec, view.pos, view.timeS), 9);
  });

  it('leaves t out at now, and keeps it for a preview', () => {
    const atNow = addressFromView(spec, base, { ...view, ringNowS: view.timeS, previewing: false });
    expect('t' in atNow).toBe(false);
    expect(atNow.sector).toBeDefined();
    const preview = addressFromView(spec, base, {
      ...view,
      ringNowS: view.timeS - 900,
      previewing: true,
    });
    expect(preview.t).toBeCloseTo(tAt(spec, view.pos, view.timeS), 9);
  });
});

describe('flag ring-real-time', () => {
  it('is off by default and only sets the boot option', () => {
    expect(flag.name).toBe(RING_REAL_TIME_FLAG);
    expect(flag.name).toBe('ring-real-time');
    expect(flag.task).toBe('web-ring-real-time');
    expect(flag.defaultEnabled).not.toBe(true);
    const opts = { location: { pathname: '/r/x', search: '?t=0.5', hash: '' } } as AppOptions;
    flag.configure?.(opts);
    expect(opts.ringRealTime).toBe(true);
  });
});
