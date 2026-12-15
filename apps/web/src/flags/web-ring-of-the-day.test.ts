import { ringOfTheDay } from '@arcward/address';
import { parseFlags } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import { lastDayArrival } from '../ring-of-the-day/route.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import {
  resolveSkeletonDefaultFlags,
  SKELETON_DEFAULT_FLAGS,
  startSkeleton,
} from '../skeleton/wire.ts';
import flag, { RING_OF_THE_DAY_FLAG } from './web-ring-of-the-day.ts';

afterEach(async () => {
  vi.useRealTimers();
  await vi.dynamicImportSettled();
});

function bootOptions(pathname: string, search = '', hash = '') {
  const writes: string[] = [];
  const opts = {
    location: { pathname, search, hash },
    history: {
      state: { kept: true },
      replaceState: (_s: unknown, _t: string, url: string) => {
        writes.push(url);
      },
    },
  } as unknown as AppOptions;
  return { opts, writes };
}

describe('?flags=ring-of-the-day', () => {
  it('is registered once, for its task, and is off unless asked for', () => {
    expect(RING_OF_THE_DAY_FLAG).toBe('ring-of-the-day');
    expect(flag.name).toBe('ring-of-the-day');
    expect(flag.task).toBe('web-ring-of-the-day');
    expect(flag.defaultEnabled).not.toBe(true);
    const all = allFlags();
    expect(all.filter((f) => f.name === RING_OF_THE_DAY_FLAG)).toHaveLength(1);
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(RING_OF_THE_DAY_FLAG);

    // Flag off (a bare link, with every default): the card's code is never started.
    const defaults = resolveSkeletonDefaultFlags(new Set());
    expect(flagsOn(defaults, all).some((f) => f.name === RING_OF_THE_DAY_FLAG)).toBe(false);
    const asked = parseFlags('?flags=ring-of-the-day');
    expect(flagsOn([...asked, ...defaults], all).some((f) => f.name === RING_OF_THE_DAY_FLAG)).toBe(
      true,
    );
    expect(
      flagsOn(['ring-of-the-day', 'no-ring-of-the-day'], all).some(
        (f) => f.name === RING_OF_THE_DAY_FLAG,
      ),
    ).toBe(false);
  });

  it('leaves an ordinary ring link alone', () => {
    const { opts, writes } = bootOptions('/r/amber-hollow', '?flags=ring-of-the-day');
    const before = opts.location;
    const off = flag.configure?.(opts);
    expect(off).toBeUndefined();
    expect(opts.location).toBe(before);
    expect(writes).toEqual([]);
    expect(lastDayArrival()).toBeUndefined();
  });

  it('turns /day/today into the day ring address before boot, each side of midnight UTC', () => {
    vi.useFakeTimers();
    for (const [instant, date] of [
      ['2026-12-11T23:59:59.999Z', '2026-12-11'],
      ['2026-12-12T00:00:00.000Z', '2026-12-12'],
    ] as const) {
      vi.setSystemTime(new Date(instant));
      const { opts, writes } = bootOptions('/day/today', '?flags=ring-of-the-day');
      const off = flag.configure?.(opts);
      const daily = ringOfTheDay(date);
      expect(opts.location).toEqual({
        pathname: `/r/${daily.ring}`,
        search: `?class=${daily.address.overrides.ringClass}&flags=ring-of-the-day`,
        hash: `#day=${date}`,
      });
      // The address bar is rewritten in place, keeping the history state: no reload.
      expect(writes).toEqual([
        `/r/${daily.ring}?class=${daily.address.overrides.ringClass}&flags=ring-of-the-day#day=${date}`,
      ]);
      expect(lastDayArrival()?.date).toBe(date);
      expect(typeof off).toBe('function');
      off?.();
      expect(lastDayArrival()).toBeUndefined();
    }
  });

  it('answers a future date with today and remembers why, for the card to say', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T10:00:00Z'));
    const { opts, writes } = bootOptions('/day/2027-01-01', '?flags=ring-of-the-day');
    const off = flag.configure?.(opts);
    expect(opts.location?.pathname).toBe(`/r/${ringOfTheDay('2026-12-11').ring}`);
    expect(opts.location?.hash).toBe('#day=2026-12-11');
    expect(writes).toHaveLength(1);
    expect(lastDayArrival()).toMatchObject({
      date: '2026-12-11',
      asked: '2027-01-01',
      refused: 'future',
    });
    off?.();
  });

  it('still opens the ring when the address bar cannot be rewritten', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T10:00:00Z'));
    const { opts } = bootOptions('/day/2026-12-11');
    (opts.history as unknown as { replaceState: () => void }).replaceState = () => {
      throw new DOMException('opaque origin', 'SecurityError');
    };
    const off = flag.configure?.(opts);
    expect(opts.location?.pathname).toBe(`/r/${ringOfTheDay('2026-12-11').ring}`);
    off?.();
  });

  it('apply can be stopped at once, or after its code has loaded, without leaving anything', async () => {
    const app = { flags: [], address: { ring: 'amber-hollow' } } as unknown as App;
    const stopNow = flag.apply?.(app);
    expect(typeof stopNow).toBe('function');
    stopNow?.();
    stopNow?.();
    await vi.dynamicImportSettled();
  });

  it('auto-enables ring-of-the-day for /day/today, /day/<date>, and #day= links without ?flags=ring-of-the-day (#6504)', async () => {
    vi.resetModules();
    const { needsOptInConfigurePreload } = await import('../skeleton/flag-manifest.ts');
    expect(needsOptInConfigurePreload('', '/day/today', '')).toBe(true);
    expect(needsOptInConfigurePreload('', '/day/2026-12-15', '')).toBe(true);
    expect(needsOptInConfigurePreload('', '/r/starlight', '#day=2026-12-15')).toBe(true);
    expect(needsOptInConfigurePreload('', '/', '')).toBe(false);
    expect(needsOptInConfigurePreload('?flags=no-ring-of-the-day', '/day/today', '')).toBe(false);
    expect(
      needsOptInConfigurePreload('?flags=-ring-of-the-day', '/r/starlight', '#day=2026-12-15'),
    ).toBe(false);

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T10:00:00Z'));
    const daily = ringOfTheDay('2026-12-11');
    const capturedOpts: AppOptions[] = [];
    const sk = startSkeleton(
      {
        ...bootOptions('/day/today', '').opts,
        canvas: {} as HTMLCanvasElement,
        message: {} as HTMLElement,
      },
      [flag],
      {
        startApp: (opts) => {
          capturedOpts.push(opts);
          return {
            address: { ring: daily.ring, overrides: {}, flags: [] },
            flags: [],
            started: Promise.resolve(false),
            stop() {},
          } as unknown as App;
        },
      },
    );
    expect(sk.flags.some((f) => f.name === RING_OF_THE_DAY_FLAG)).toBe(true);
    expect(capturedOpts[0]?.location?.pathname).toBe(`/r/${daily.ring}`);
    expect(capturedOpts[0]?.location?.hash).toBe('#day=2026-12-11');
    sk.stop();
  });
});
