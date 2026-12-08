// Regression tests for #245:
// 1. ui-onboarding-and-privacy replaces the walking-skeleton hint and #skeleton-status bar
//    without suppressing NO_FRAME_MESSAGE, boot warnings, or renderer fatal errors.
// 2. buildNavigationUrl preserves both ?telemetry= and ?q= when switching rings or classes.
import { absS, PROTOCOL_VERSION, type RingPos } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerFactory, WorkerKind } from '../app.ts';
import {
  NO_FRAME_MESSAGE,
  NO_FRAME_MS,
  SKELETON_HINT,
  type Skeleton,
  startSkeleton,
} from '../skeleton/wire.ts';
import uiFlag, { buildNavigationUrl } from './ui-onboarding-and-privacy.ts';

class FakeWorker extends EventTarget {
  readonly kind: WorkerKind;
  readonly messages: unknown[] = [];
  readonly autoFirstFrame: boolean;
  terminated = false;

  constructor(kind: WorkerKind, autoFirstFrame: boolean) {
    super();
    this.kind = kind;
    this.autoFirstFrame = autoFirstFrame;
  }

  emit(data: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }

  postMessage(data: unknown): void {
    this.messages.push(data);
    const m = data as { type?: string };
    if (m.type === 'init' && (this.kind === 'render' || this.kind === 'sim')) {
      queueMicrotask(() => {
        this.emit({
          v: PROTOCOL_VERSION,
          type: 'ready',
          adapter: { vendor: 'test', description: 'fake' },
        });
      });
    }
    if (m.type === 'setRing' && this.kind === 'render' && this.autoFirstFrame) {
      queueMicrotask(() => {
        this.emit({ v: PROTOCOL_VERSION, type: 'firstFrame' });
      });
    }
  }

  terminate(): void {
    this.terminated = true;
  }
}

function makeFakeWorkers(autoFirstFrame = true): {
  workers: WorkerFactory;
  getRender: () => FakeWorker;
  getSim: () => FakeWorker;
} {
  let renderWorker: FakeWorker | undefined;
  let simWorker: FakeWorker | undefined;
  const workers: WorkerFactory = (kind) => {
    const w = new FakeWorker(kind, autoFirstFrame);
    if (kind === 'render') renderWorker = w;
    if (kind === 'sim') simWorker = w;
    return w as unknown as Worker;
  };
  return {
    workers,
    getRender: () => {
      if (!renderWorker) throw new Error('render worker not created');
      return renderWorker;
    },
    getSim: () => {
      if (!simWorker) throw new Error('sim worker not created');
      return simWorker;
    },
  };
}

let sk: Skeleton | undefined;
beforeEach(() => setTelemetry(false));
afterEach(() => {
  vi.useRealTimers();
  sk?.stop();
  sk = undefined;
  document.body.replaceChildren();
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

describe('buildNavigationUrl (#245)', () => {
  const origin = 'https://arcward.app';

  it('preserves ?q=low|high and ?telemetry=off|on across class/world navigations', () => {
    expect(
      buildNavigationUrl(
        '/r/amber-hollow?class=great&flags=render-sky',
        '?q=low&flags=render-sky',
        origin,
      ),
    ).toBe('/r/amber-hollow?class=great&flags=render-sky&q=low');

    expect(
      buildNavigationUrl(
        '/r/other-ring?flags=render-sky#top',
        '?telemetry=off&q=LOW&flags=render-sky',
        origin,
      ),
    ).toBe('/r/other-ring?flags=render-sky&telemetry=off&q=low#top');
  });

  it('does not override explicit ?q= or ?telemetry= on destination and ignores invalid values', () => {
    expect(
      buildNavigationUrl('/r/other-ring?q=high&telemetry=on', '?q=low&telemetry=off', origin),
    ).toBe('/r/other-ring?q=high&telemetry=on');
    expect(buildNavigationUrl('/r/other-ring', '?q=ultra&telemetry=maybe', origin)).toBe(
      '/r/other-ring',
    );
  });
});

describe('walking-skeleton HUD suppression when @arcward/ui flag is active (#245)', () => {
  function mountDom(): { canvas: HTMLCanvasElement; message: HTMLDivElement } {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:320px;height:200px';
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);
    return { canvas, message };
  }

  it('suppresses SKELETON_HINT and #skeleton-status when ui-onboarding-and-privacy is enabled', async () => {
    expect(uiFlag.replacesSkeletonHud).toBe(true);
    const { canvas, message } = mountDom();
    const { workers } = makeFakeWorkers(true);

    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow',
          search: '?flags=ui-onboarding-and-privacy',
          hash: '',
        },
        history: { state: null, replaceState: () => {} },
        workers,
        hasWebGPU: true,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [uiFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);
    await sk.app.firstFrame;
    await flushMicrotasks();

    expect(document.getElementById('skeleton-status')).toBeNull();
    expect(message.hidden).toBe(true);
    expect(message.textContent).not.toBe(SKELETON_HINT);
  });

  it('still shows NO_FRAME_MESSAGE after NO_FRAME_MS and clears it on firstFrame without showing SKELETON_HINT', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { canvas, message } = mountDom();
    const { workers, getRender } = makeFakeWorkers(false);

    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow',
          search: '?flags=ui-onboarding-and-privacy',
          hash: '',
        },
        history: { state: null, replaceState: () => {} },
        workers,
        hasWebGPU: true,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [uiFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);
    expect(document.getElementById('skeleton-status')).toBeNull();
    expect(message.hidden).toBe(true);

    await vi.advanceTimersByTimeAsync(NO_FRAME_MS + 10);
    expect(message.hidden).toBe(false);
    expect(message.dataset.kind).toBe('warning');
    expect(message.textContent).toBe(NO_FRAME_MESSAGE);

    getRender().emit({ v: PROTOCOL_VERSION, type: 'firstFrame' });
    await sk.app.firstFrame;
    await flushMicrotasks();

    expect(message.hidden).toBe(true);
    expect(message.textContent).not.toBe(SKELETON_HINT);
  });

  it('keeps boot warnings and renderer fatal errors visible when ui-onboarding-and-privacy is enabled', async () => {
    const { canvas, message } = mountDom();
    const { workers, getRender } = makeFakeWorkers(true);

    // Invalid sector triggers a boot warning on `message`.
    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow/not-a-valid-sector-name/0,0',
          search: '?flags=ui-onboarding-and-privacy',
          hash: '',
        },
        history: { state: null, replaceState: () => {} },
        workers,
        hasWebGPU: true,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [uiFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);
    await sk.app.firstFrame;
    await flushMicrotasks();

    expect(message.hidden).toBe(false);
    expect(message.dataset.kind).toBe('warning');
    expect(message.textContent).not.toBe(SKELETON_HINT);

    // Renderer fatal message still surfaces on `message`.
    getRender().emit({ v: PROTOCOL_VERSION, type: 'fatal', reason: 'device lost' });
    await flushMicrotasks();

    expect(message.hidden).toBe(false);
    expect(message.dataset.kind).toBe('error');
    expect(message.textContent).toContain('device lost');
  });

  it('still shows SKELETON_HINT and #skeleton-status when the overlay is switched off', async () => {
    const { canvas, message } = mountDom();
    const { workers } = makeFakeWorkers(true);

    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow',
          search: '?flags=no-ui-onboarding-and-privacy',
          hash: '',
        },
        history: { state: null, replaceState: () => {} },
        workers,
        hasWebGPU: true,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [uiFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);
    await sk.app.firstFrame;
    await flushMicrotasks();

    expect(document.getElementById('skeleton-status')).not.toBeNull();
    expect(message.hidden).toBe(false);
    expect(message.textContent).toBe(SKELETON_HINT);
  });

  it('respects opts.dev (hides perf-hud on dev:false, shows it on dev:true)', async () => {
    const checkDev = async (dev: boolean, expectedHidden: boolean) => {
      const { canvas, message } = mountDom();
      const { workers } = makeFakeWorkers(true);
      sk = startSkeleton(
        {
          canvas,
          message,
          location: {
            pathname: '/r/amber-hollow',
            search: '?flags=ui-onboarding-and-privacy',
            hash: '',
          },
          history: { state: null, replaceState: () => {} },
          workers,
          hasWebGPU: true,
          telemetry: false,
          dev,
          reload: null,
          genWorkers: 1,
        },
        [uiFlag],
      );
      expect(sk.app.dev).toBe(dev);
      expect(await sk.app.started).toBe(true);
      await sk.app.firstFrame;
      await flushMicrotasks();
      for (let i = 0; i < 40 && !document.querySelector('[data-panel="perf-hud"]'); i++) {
        await new Promise((r) => setTimeout(r, 15));
      }
      const hud = document.querySelector<HTMLElement>('[data-panel="perf-hud"]');
      expect(hud).not.toBeNull();
      expect(hud?.hidden).toBe(expectedHidden);
      sk.stop();
      sk = undefined;
      document.body.replaceChildren();
    };

    await checkDev(false, true);
    await checkDev(true, false);
  });
});

describe('fly speed presets and debug transport hops (#327)', () => {
  it('routes fly speed preset chips through app.adjustSpeed and cancels superseded timers', async () => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:320px;height:200px';
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);
    const { workers } = makeFakeWorkers(true);

    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow',
          search: '?flags=ui-onboarding-and-privacy',
          hash: '',
        },
        history: { state: null, replaceState: () => {} },
        workers,
        hasWebGPU: true,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [uiFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);
    const modePanel = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-panel="mode"]');
      if (!el) throw new Error('waiting for @arcward/ui mount');
      return el;
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const adjustSpy = vi.spyOn(sk.app, 'adjustSpeed');
    const flyBtn = [...modePanel.querySelectorAll('button')].find((b) => b.textContent === 'Fly');
    flyBtn?.click();

    // Selecting 1 km/s (log10 = 3) resets -24 notches, then is superseded by 100 km/s (log10 = 5).
    modePanel.querySelector<HTMLButtonElement>('button[data-speed-log10="3"]')?.click();
    modePanel.querySelector<HTMLButtonElement>('button[data-speed-log10="5"]')?.click();
    expect(adjustSpy.mock.calls).toEqual([[-24], [-24]]);

    await vi.advanceTimersByTimeAsync(60);
    expect(adjustSpy.mock.calls).toEqual([[-24], [-24], [20]]);

    // Max preset (1,000 km/s, log10 = 6) applies +24 directly with no deferred reset.
    adjustSpy.mockClear();
    modePanel.querySelector<HTMLButtonElement>('button[data-speed-log10="6"]')?.click();
    expect(adjustSpy.mock.calls).toEqual([[24]]);
  });

  it('sends setMode and teleport messages for altitude, spinward, and ground debug hops', async () => {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:320px;height:200px';
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);
    const { workers, getSim } = makeFakeWorkers(true);

    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow',
          search: '?flags=ui-onboarding-and-privacy',
          hash: '',
        },
        history: { state: null, replaceState: () => {} },
        workers,
        hasWebGPU: true,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [uiFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);
    const modePanel = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-panel="mode"]');
      if (!el) throw new Error('waiting for @arcward/ui mount');
      return el;
    });

    const sim = getSim();
    const setRingMsg = sim.messages.find(
      (m): m is { type: 'setRing'; spawn: RingPos } => (m as { type?: string }).type === 'setRing',
    );
    const drySpawn = setRingMsg?.spawn as RingPos;
    expect(drySpawn).toBeDefined();

    sim.emit({
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: { ts0: 10, s: 100, u: 25, h: 12 },
      look: [0.4, -0.1],
      timeS: 0,
      mode: 'fly',
    });

    const sent = () => sim.messages as Array<{ type: string; mode?: string; pos?: RingPos }>;

    sim.messages.length = 0;
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="up-200m"]')?.click();
    expect(sent().map((m) => m.type)).toEqual(['setMode', 'teleport']);
    expect(sent()[1]).toMatchObject({ pos: { ts0: 10, s: 100, u: 25, h: 212 }, look: [0.4, -0.1] });

    sim.messages.length = 0;
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="orbit-50km"]')?.click();
    expect(sent()[1]).toMatchObject({ pos: { h: 50_000 }, look: [0.4, -0.1] });

    const beforeFwdS = absS({ ts0: 10, s: 100, u: 25, h: 50_000 });
    sim.messages.length = 0;
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="fwd-10km"]')?.click();
    expect(sent()[0]).toMatchObject({ type: 'setMode', mode: 'fly' });
    expect(sent()[1]).toMatchObject({ type: 'teleport', look: [0.4, -0.1] });
    expect(absS(sent()[1]?.pos as RingPos) - beforeFwdS).toBe(10_000);
    expect(sent()[1]?.pos).toMatchObject({ u: 25, h: 50_000 });

    // Position 50 km above the ring's dry landing spawn so resolvePlacement snaps back to walk mode.
    sim.emit({
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: { ...drySpawn, h: 50_000 },
      look: [0.4, -0.1],
      timeS: 0,
      mode: 'fly',
    });
    sim.messages.length = 0;
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="ground"]')?.click();
    await vi.waitFor(() => {
      expect(sent().some((m) => m.type === 'teleport')).toBe(true);
    });
    expect(sent().map((m) => m.type)).toEqual(['teleport', 'setMode']);
    expect(sent()[0]?.pos?.h).toBeLessThan(10_000);
    expect(sent()[1]).toMatchObject({ type: 'setMode', mode: 'walk' });
  });
});
