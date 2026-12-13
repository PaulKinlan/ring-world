// Regression tests for #245:
// 1. ui-onboarding-and-privacy replaces the walking-skeleton hint and #skeleton-status bar
//    without suppressing NO_FRAME_MESSAGE, boot warnings, or renderer fatal errors.
// 2. buildNavigationUrl preserves both ?telemetry= and ?q= when switching rings or classes.
import { PROTOCOL_VERSION } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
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
          pathname: '/r/amber-hollow/ba-bil',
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
          pathname: '/r/amber-hollow/ba-bil',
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
          pathname: '/r/amber-hollow/ba-bil',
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
            pathname: '/r/amber-hollow/ba-bil',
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
      // The flag mounts @arcward/ui after a dynamic import and exposes no ready signal, so wait
      // for the panel. Alone this takes well under 100 ms; under a loaded CI run (many packages'
      // browser tests at once) it took over the old 600 ms poll (#343). This is a readiness
      // wait, not a budget: the 15 s limit only stops a real hang.
      const t0 = Date.now();
      const hud = await vi.waitFor(
        () => {
          const el = document.querySelector<HTMLElement>('[data-panel="perf-hud"]');
          if (!el) throw new Error('perf-hud panel not mounted yet');
          return el;
        },
        { timeout: 15_000, interval: 5 },
      );
      console.info(`perf-hud mounted ${Date.now() - t0} ms after first frame (dev: ${dev})`);
      expect(hud).not.toBeNull();
      expect(hud?.hidden).toBe(expectedHidden);
      const removeSink = vi.spyOn(sk.app.hub, 'removeSink');
      sk.stop();
      expect(document.querySelector('#arcward-ui')).toBeNull();
      expect(removeSink.mock.calls.filter(([sink]) => sink.name === 'ui-perf-report')).toHaveLength(
        1,
      );
      removeSink.mockRestore();
      sk = undefined;
      document.body.replaceChildren();
    };

    await checkDev(false, true);
    await checkDev(true, false);
  });
});

describe('fly speed presets and debug transport hops (#327)', () => {
  function mountDom(): { canvas: HTMLCanvasElement; message: HTMLDivElement } {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:320px;height:200px';
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);
    return { canvas, message };
  }

  async function waitForModePanel(): Promise<HTMLElement> {
    return vi.waitFor(
      () => {
        const el = document.querySelector<HTMLElement>('[data-panel="mode"]');
        if (!el) throw new Error('waiting for @arcward/ui mount');
        return el;
      },
      { interval: 5 },
    );
  }

  it('sends MainToSim setFlySpeed and debugHop directly without wheel-notch resets or client teleport math (#432)', async () => {
    const { canvas, message } = mountDom();
    const { workers, getSim } = makeFakeWorkers(true);

    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow/ba-bil',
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
    const modePanel = await waitForModePanel();

    const sim = getSim();
    const adjustSpy = vi.spyOn(sk.app, 'adjustSpeed');

    sim.messages.length = 0;
    modePanel.querySelector<HTMLButtonElement>('button[data-speed-log10="3"]')?.click();
    modePanel.querySelector<HTMLButtonElement>('button[data-speed-log10="6"]')?.click();
    modePanel.querySelector<HTMLButtonElement>('button[data-speed-log10="1"]')?.click();
    expect(adjustSpy).not.toHaveBeenCalled();
    expect(sim.messages).toEqual([
      { v: PROTOCOL_VERSION, type: 'setFlySpeed', speedLog10: 3 },
      { v: PROTOCOL_VERSION, type: 'setFlySpeed', speedLog10: 6 },
      { v: PROTOCOL_VERSION, type: 'setFlySpeed', speedLog10: 1 },
    ]);

    sim.messages.length = 0;
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="up-200m"]')?.click();
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="up-5km"]')?.click();
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="orbit-50km"]')?.click();
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="fwd-10km"]')?.click();
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="fwd-500km"]')?.click();
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="ground"]')?.click();
    expect(sim.messages).toEqual([
      { v: PROTOCOL_VERSION, type: 'debugHop', kind: 'offset', dh: 200 },
      { v: PROTOCOL_VERSION, type: 'debugHop', kind: 'offset', dh: 5_000 },
      { v: PROTOCOL_VERSION, type: 'debugHop', kind: 'altitude', altM: 50_000 },
      { v: PROTOCOL_VERSION, type: 'debugHop', kind: 'offset', ds: 10_000 },
      { v: PROTOCOL_VERSION, type: 'debugHop', kind: 'offset', ds: 500_000 },
      { v: PROTOCOL_VERSION, type: 'debugHop', kind: 'ground' },
    ]);
  });

  it('calls app.input.releaseAll() without window blur when the phone menu opens (#416)', async () => {
    const realMatchMedia = window.matchMedia.bind(window);
    await page.viewport(844, 390);
    window.matchMedia = ((query: string) => {
      if (query.replace(/\s/g, '') === '(pointer:coarse)') {
        const fake = new EventTarget() as MediaQueryList;
        Object.defineProperties(fake, { matches: { get: () => true }, media: { value: query } });
        return fake;
      }
      return realMatchMedia(query);
    }) as typeof window.matchMedia;

    try {
      const { canvas, message } = mountDom();
      const { workers } = makeFakeWorkers(true);
      sk = startSkeleton(
        {
          canvas,
          message,
          location: {
            pathname: '/r/amber-hollow/ba-bil',
            search: '?flags=ui-onboarding-and-privacy,ui-mobile-layout,input-touch-and-drag-look',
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
      const menuBtn = await vi.waitFor(
        () => {
          const el = document.querySelector<HTMLButtonElement>('.aw-menu-btn');
          if (!el) throw new Error('waiting for mobile-menu button');
          return el;
        },
        { interval: 5 },
      );
      const input = sk.app.input;
      if (!input) throw new Error('expected app.input');
      const releaseSpy = vi.spyOn(input, 'releaseAll');
      let blurs = 0;
      const onBlur = () => blurs++;
      window.addEventListener('blur', onBlur);

      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }));
      input.setVirtualAction('jump', true);
      menuBtn.click();
      window.removeEventListener('blur', onBlur);

      expect(blurs).toBe(0);
      expect(releaseSpy).toHaveBeenCalledTimes(1);
    } finally {
      window.matchMedia = realMatchMedia;
      await page.viewport(1280, 720);
    }
  });

  it('forwards repairArtificialSegment clicks to sim and artificialRepairs masks to render (#264)', async () => {
    const { canvas, message } = mountDom();
    const { workers, getSim, getRender } = makeFakeWorkers(true);
    sk = startSkeleton(
      {
        canvas,
        message,
        location: {
          pathname: '/r/amber-hollow/ba-bil',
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
    await waitForModePanel();

    getSim().emit({
      v: PROTOCOL_VERSION,
      type: 'survey',
      kind: 'sky',
      distanceM: 120_000_000,
      artificial: {
        segmentIndex: 6,
        segmentNumber: 7,
        fault: 'dead',
        health: 0.1,
        conditionPct: 25,
        offAxisM: 120,
        repaired: false,
      },
    });

    const repairBtn = await vi.waitFor(
      () => {
        const btn = document.querySelector<HTMLButtonElement>('.aw-repair-btn');
        if (!btn || btn.hidden) throw new Error('waiting for Repair segment button');
        return btn;
      },
      { timeout: 2_000, interval: 5 },
    );
    repairBtn.click();
    await flushMicrotasks();

    expect(getSim().messages).toContainEqual({
      v: PROTOCOL_VERSION,
      type: 'repairArtificialSegment',
      segmentIndex: 6,
    });

    getSim().emit({
      v: PROTOCOL_VERSION,
      type: 'artificialRepairs',
      repairedMask: 1 << 6,
    });
    await flushMicrotasks();

    expect(getRender().messages).toContainEqual({
      v: PROTOCOL_VERSION,
      type: 'setArtificialRepairs',
      repairedMask: 1 << 6,
    });
  });
});
