// Real-DOM tests for ring time in the page (`web-ring-real-time`, #5070, design 61): the boot
// messages, the preview mark with "Return to now", the first arrival, and upcoming times that
// survive a reload.
import type { MainToSim, RingPos, SimToMain } from '@arcward/core';
import { ringTimeS } from '@arcward/sim';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type App, startApp, type WorkerFactory } from '../app.ts';
import { attachUpcoming, UPCOMING_STYLE_ID } from '../upcoming/boot.ts';
import { ringSpecFromName } from '../world.ts';
import { ARRIVED_STORAGE_KEY, resetArrivalForTests } from './arrival.ts';
import {
  attachRingRealTime,
  PREVIEW_TEXT,
  RETURN_TEXT,
  RING_TIME_EVENT,
  RING_TIME_STYLE_ID,
  type RingTimeDetail,
} from './boot.ts';

// Friday 11 December 2026, 20:30:00 UTC.
const T0 = Date.UTC(2026, 11, 11, 20, 30, 0);
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.getElementById(RING_TIME_STYLE_ID)?.remove();
  document.getElementById(UPCOMING_STYLE_ID)?.remove();
  resetArrivalForTests();
});

type ViewMsg = Extract<SimToMain, { type: 'view' }>;

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}
const SEEN = { [ARRIVED_STORAGE_KEY]: '{"v":1,"firstMs":1}' };

function harness(opts: { arrived?: boolean; linkHadTime?: boolean; raf?: boolean } = {}) {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
  const sent: MainToSim[] = [];
  const viewHandlers = new Set<(m: ViewMsg) => void>();
  const frames: (() => void)[] = [];
  const state = { now: T0 };
  const storage = memory(opts.arrived === false ? {} : SEEN);
  const pos: RingPos = { ts0: 10, s: 5, u: 0, h: 101.65 };
  const app = {
    spec,
    ringRealTime: true,
    flags: [],
    sim: {
      send: (m: MainToSim) => void sent.push(m),
      on: (_type: 'view', fn: (m: ViewMsg) => void) => {
        viewHandlers.add(fn);
        return () => viewHandlers.delete(fn);
      },
    },
  } as unknown as App;
  const events: RingTimeDetail[] = [];
  const onEvent = (ev: Event) => void events.push((ev as CustomEvent<RingTimeDetail>).detail);
  window.addEventListener(RING_TIME_EVENT, onEvent);
  cleanups.push(() => window.removeEventListener(RING_TIME_EVENT, onEvent));
  const c = attachRingRealTime(app, {
    now: () => state.now,
    storage,
    linkHadTime: opts.linkHadTime === true,
    raf: opts.raf ? (cb) => void frames.push(cb) : null,
    reducedMotion: false,
    arrivalPreviewMaxMs: 60_000,
  });
  cleanups.push(() => c.stop());
  /** What the sim would send: ring time now, and the time on show `offsetS` away from it. */
  const view = (offsetS: number, previewing = offsetS !== 0): void => {
    const ringNowS = ringTimeS(spec, state.now);
    const m: ViewMsg = {
      v: 1,
      type: 'view',
      pos,
      look: [0, 0],
      timeS: ringNowS + offsetS,
      mode: 'walk',
      ringNowS,
      previewing,
    };
    for (const fn of [...viewHandlers]) fn(m);
  };
  const types = () => sent.map((m) => m.type);
  return { app, c, spec, sent, types, view, state, frames, storage, events, viewHandlers };
}

describe('ring time mark (?flags=ring-real-time)', () => {
  it('is hidden at now and says nothing', () => {
    const h = harness();
    h.view(0);
    expect(h.c.element.hidden).toBe(true);
    expect(h.c.previewing).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it('shows "Previewing another time" with one button, and Return to now leaves the preview', () => {
    const h = harness();
    h.view(1_200);
    expect(h.c.element.hidden).toBe(false);
    expect(h.c.element.getAttribute('role')).toBe('status');
    expect(h.c.element.querySelector('span')?.textContent).toBe(PREVIEW_TEXT);
    const buttons = h.c.element.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toBe(RETURN_TEXT);
    expect(getComputedStyle(h.c.element).position).toBe('fixed');
    expect(h.events.at(-1)?.previewing).toBe(true);

    buttons[0]?.click();
    expect(h.types()).toEqual(['returnToNow']);
    expect(h.c.element.hidden).toBe(true);
    expect(h.c.previewing).toBe(false);
    expect(h.events.at(-1)?.previewing).toBe(false);
    // The sim agrees on its next view: nothing more happens.
    h.view(0);
    expect(h.types()).toEqual(['returnToNow']);
    expect(h.events).toHaveLength(2);
  });

  it('a pause is a preview from the moment it is pressed', () => {
    const h = harness();
    h.view(0, true);
    expect(h.c.element.hidden).toBe(false);
  });

  it('runs the sky back to now over a second or so, then tells the sim', () => {
    const h = harness({ raf: true });
    const offsetS = 900;
    h.view(offsetS);
    h.c.returnToNow();
    expect(h.types()).toEqual(['setTimeScale']);
    const shown: number[] = [];
    for (let i = 0; i < 200 && h.frames.length > 0; i++) {
      h.state.now += 100;
      h.frames.shift()?.();
      const last = h.sent.at(-1);
      if (last?.type === 'setTime') shown.push(last.timeS - ringTimeS(h.spec, h.state.now));
    }
    // Every step is closer to now than the one before, and it ends with returnToNow.
    expect(shown.length).toBeGreaterThan(5);
    for (let i = 1; i < shown.length; i++) {
      expect(shown[i]).toBeLessThan(shown[i - 1] as number);
    }
    expect(shown[0]).toBeLessThan(offsetS);
    expect(shown.at(-1)).toBeGreaterThan(0);
    expect(h.types().at(-1)).toBe('returnToNow');
    expect(h.c.element.hidden).toBe(true);
    // A second press while nothing is previewed does nothing new.
    const before = h.sent.length;
    h.c.returnToNow();
    expect(h.types().slice(before)).toEqual(['returnToNow']);
  });

  it('a preview more than a day away goes back at once', () => {
    const h = harness({ raf: true });
    h.view(40 * 86_400);
    h.c.returnToNow();
    expect(h.types()).toEqual(['returnToNow']);
    expect(h.frames).toHaveLength(0);
  });

  it('the first arrival keeps first light unmarked, then eases to now when its steps are done', () => {
    const h = harness({ arrived: false });
    expect(h.c.arrivalPreview).toBe(true);
    h.view(600);
    expect(h.c.previewing).toBe(true);
    expect(h.c.element.hidden).toBe(true);
    // The visit is remembered as soon as the ring is running.
    expect(h.storage.data.has(ARRIVED_STORAGE_KEY)).toBe(true);
    window.dispatchEvent(new CustomEvent('arcward:first-light', { detail: { step: 'look' } }));
    expect(h.sent).toEqual([]);
    window.dispatchEvent(new CustomEvent('arcward:first-light', { detail: { step: 'complete' } }));
    expect(h.types()).toEqual(['returnToNow']);
    expect(h.c.arrivalPreview).toBe(false);
    // From here on a preview is the player's own and is marked.
    h.view(0);
    h.view(300);
    expect(h.c.element.hidden).toBe(false);
  });

  it('a link with a time is a marked preview even on a first arrival', () => {
    const h = harness({ arrived: false, linkHadTime: true });
    expect(h.c.arrivalPreview).toBe(false);
    h.view(600);
    expect(h.c.element.hidden).toBe(false);
  });

  it('stop removes the mark and its listeners', () => {
    const h = harness();
    h.view(60);
    h.c.stop();
    expect(document.querySelector('.aw-ring-time')).toBeNull();
    expect(h.viewHandlers.size).toBe(0);
  });
});

describe('upcoming times in ring time', () => {
  function upcoming(now: () => number, viewTimeS: number) {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const pos: RingPos = { ts0: 10, s: 5, u: 0, h: 101.65 };
    const storage = memory();
    const app = {
      spec,
      ringRealTime: true,
      flags: ['weather', 'ecology'],
      sim: { send() {} },
      // What is on screen: deliberately nothing like ring time (a paused preview).
      readCurrentView: () => ({
        pos,
        look: [0, 0] as const,
        timeS: viewTimeS,
        mode: 'walk' as const,
      }),
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      exitPointerLock() {},
    } as unknown as App;
    const c = attachUpcoming(app, {
      now,
      storage,
      tickMs: 0,
      rateSampleMs: 0,
      locale: 'en-GB',
      timeZone: 'UTC',
    });
    cleanups.push(() => c.stop());
    document.querySelector<HTMLButtonElement>('.aw-upcoming [data-action="watch-here"]')?.click();
    return c;
  }

  it('two loads a minute apart show the same real time for the next eclipse', async () => {
    const first = upcoming(() => T0, 1_000);
    await first.refresh();
    const a = first.lines.find((l) => l.kind === 'eclipse' && !l.inProgress);
    expect(a?.startMs).not.toBeNull();
    first.stop();
    document.querySelector('.aw-upcoming')?.remove();

    // The reload: a minute later, and the screen shows some other time altogether.
    const second = upcoming(() => T0 + 60_000, 987_654);
    await second.refresh();
    const b = second.lines.find((l) => l.kind === 'eclipse' && !l.inProgress);
    expect(b?.startMs).not.toBeNull();
    // The small ring's day is 75 minutes; unless the eclipse began inside that minute, it is
    // the same one at the same moment.
    if (a?.startMs && b?.startMs && a.startMs > T0 + 60_000) {
      expect(Math.abs(b.startMs - a.startMs)).toBeLessThan(1_000);
      expect(b.when.split(' · ')[1]).toBe(a.when.split(' · ')[1]);
    }
    // Never the paused-clock wording.
    for (const l of [...first.lines, ...second.lines]) {
      expect(l.when).not.toBe('when time runs again');
      expect(l.startMs).not.toBeNull();
    }
  });
});

class FakeWorker {
  readonly sent: unknown[] = [];
  readonly kind: string;
  constructor(kind: string) {
    this.kind = kind;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  postMessage(msg: unknown): void {
    this.sent.push(msg);
  }
  terminate(): void {}
}

describe('boot in ring time', () => {
  async function boot(search: string, ringRealTime: boolean | undefined, shared = false) {
    const workers: FakeWorker[] = [];
    const factory: WorkerFactory = (kind) => {
      const w = new FakeWorker(kind);
      workers.push(w);
      return w as unknown as Worker;
    };
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    document.body.append(canvas, message);
    const urls: string[] = [];
    const app = startApp({
      canvas,
      message,
      location: { pathname: `/${shared ? 'w' : 'r'}/kulnon-berosrus/ba-bil`, search, hash: '' },
      history: { state: null, replaceState: (_s, _t, url) => void urls.push(String(url)) },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
      ...(ringRealTime === undefined ? {} : { ringRealTime }),
    });
    cleanups.push(() => {
      app.stop();
      canvas.remove();
      message.remove();
    });
    expect(await app.started).toBe(true);
    const sim = workers.find((w) => w.kind === 'sim');
    const types = (sim?.sent ?? [])
      .map((m) => (m as { type?: string }).type)
      .filter((t) => t === 'setRing' || t === 'setTime' || t === 'setClockMode');
    return { app, types, sim, urls };
  }

  it('with the option off nothing changes: setRing then setTime, no clock mode', async () => {
    for (const option of [undefined, false]) {
      const { app, types } = await boot('?class=small', option);
      expect(types).toEqual(['setRing', 'setTime']);
      expect(app.ringRealTime).toBe(false);
    }
  });

  it('calibrates the page and worker together only in shared real time', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(null, {
          headers: { Date: new Date(Date.now() + 60_000).toUTCString() },
        }),
    );
    vi.stubGlobal('fetch', fetch);
    cleanups.push(() => vi.unstubAllGlobals());
    const solo = attachRingRealTime((await boot('?class=small', true)).app);
    cleanups.push(() => solo.stop());
    await boot('?class=small', false, true);
    expect(fetch).not.toHaveBeenCalled();
    const { app, sim } = await boot('?class=small', true, true);
    const shared = attachRingRealTime(app);
    cleanups.push(() => shared.stop());
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const sample = sim?.sent.find((m) => Object.hasOwn(m as object, '__arcwardServerOffsetMs')) as {
      __arcwardServerOffsetMs: number;
    };
    expect(sample.__arcwardServerOffsetMs).toBeGreaterThan(58_000);
    expect(app.ringNowMs?.()).toBeCloseTo(Date.now() + sample.__arcwardServerOffsetMs, -2);
  });

  it('a link with no time opens at now: real mode and no setTime', async () => {
    const before = Date.now();
    const { app, types, sim } = await boot('?class=small', true);
    expect(types).toEqual(['setRing', 'setClockMode']);
    expect(app.ringRealTime).toBe(true);
    const mode = sim?.sent.find((m) => (m as { type?: string }).type === 'setClockMode') as {
      mode: string;
      nowMs: number;
    };
    expect(mode.mode).toBe('real');
    expect(mode.nowMs).toBeGreaterThanOrEqual(before);
    expect(mode.nowMs).toBeLessThanOrEqual(Date.now());
  });

  it('a link with a time opens previewing it: real mode, then setTime', async () => {
    const { types } = await boot('?class=small&t=0.25', true);
    expect(types).toEqual(['setRing', 'setClockMode', 'setTime']);
  });

  it('a shared world opens at now whatever time its link has', async () => {
    const { app, types } = await boot('?class=small&t=0.25', true, true);
    expect(app.address.shared).toBe(true);
    expect(app.address.t).toBeUndefined();
    expect(types).toEqual(['setRing', 'setClockMode']);
  });
});
