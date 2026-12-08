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
      // The flag mounts @arcward/ui after a dynamic import and exposes no ready signal, so wait
      // for the panel. Alone this takes well under 100 ms; under a loaded CI run (many packages'
      // browser tests at once) it took over the old 600 ms poll (#343). This is a readiness
      // wait, not a budget: the 15 s limit only stops a real hang.
      const t0 = performance.now();
      const hud = await vi.waitFor(
        () => {
          const el = document.querySelector<HTMLElement>('[data-panel="perf-hud"]');
          if (!el) throw new Error('perf-hud panel not mounted yet');
          return el;
        },
        { timeout: 15_000, interval: 20 },
      );
      console.info(
        `perf-hud mounted ${(performance.now() - t0).toFixed(0)} ms after first frame (dev: ${dev})`,
      );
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
  function mountDom(): { canvas: HTMLCanvasElement; message: HTMLDivElement } {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:320px;height:200px';
    const message = document.createElement('div');
    message.hidden = true;
    document.body.append(canvas, message);
    return { canvas, message };
  }

  async function waitForModePanel(): Promise<HTMLElement> {
    return vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-panel="mode"]');
      if (!el) throw new Error('waiting for @arcward/ui mount');
      return el;
    });
  }

  it('waits for 2 confirmed shared ViewSnapshot ticks before committing fly speed presets and coalesces rapid clicks', async () => {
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
    const modePanel = await waitForModePanel();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    let liveTick = 10;
    vi.spyOn(sk.app, 'readLiveView').mockImplementation(() => ({
      tick: liveTick,
      pos: { ts0: 10, s: 0, u: 0, h: 100 },
      look: [0, 0],
    }));
    const adjustSpy = vi.spyOn(sk.app, 'adjustSpeed');

    // Selecting 1 km/s (log10=3) emits -24 once; rapid follow-ups (including 1,000 km/s) reuse it.
    modePanel.querySelector<HTMLButtonElement>('button[data-speed-log10="3"]')?.click();
    modePanel.querySelector<HTMLButtonElement>('button[data-speed-log10="5"]')?.click();
    modePanel.querySelector<HTMLButtonElement>('button[data-speed-log10="6"]')?.click();
    expect(adjustSpy.mock.calls).toEqual([[-24]]);

    // Elapsed wall time without 2 tick advances must NOT emit the upward step.
    await vi.advanceTimersByTimeAsync(500);
    expect(adjustSpy.mock.calls).toEqual([[-24]]);
    liveTick = 11;
    await vi.advanceTimersByTimeAsync(100);
    expect(adjustSpy.mock.calls).toEqual([[-24]]);

    // Advancing to tick 12 confirms the -24 reset was consumed and emits +24.
    liveTick = 12;
    await vi.advanceTimersByTimeAsync(20);
    expect(adjustSpy.mock.calls).toEqual([[-24], [24]]);

    // Immediately requesting 10 m/s (log10=1) before +24 is drained resets by -(24 + 24) = -48.
    adjustSpy.mockClear();
    modePanel.querySelector<HTMLButtonElement>('button[data-speed-log10="1"]')?.click();
    expect(adjustSpy.mock.calls).toEqual([[-48]]);
    liveTick = 14;
    await vi.advanceTimersByTimeAsync(20);
    expect(adjustSpy.mock.calls).toEqual([[-48], [4]]);
  });

  it('waits for 2 sim view messages before committing fly speed presets in copy-fallback mode', async () => {
    const { canvas, message } = mountDom();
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
        sharedMemory: false,
        telemetry: false,
        reload: null,
        genWorkers: 1,
      },
      [uiFlag],
    );

    expect(await sk.app.started).toBe(true);
    expect(await sk.applied).toBe(true);
    expect(sk.app.readLiveView()).toBeNull();
    const modePanel = await waitForModePanel();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const adjustSpy = vi.spyOn(sk.app, 'adjustSpeed');
    modePanel.querySelector<HTMLButtonElement>('button[data-speed-log10="3"]')?.click();
    expect(adjustSpy.mock.calls).toEqual([[-24]]);

    await vi.advanceTimersByTimeAsync(500);
    const emitView = () =>
      getSim().emit({
        v: PROTOCOL_VERSION,
        type: 'view',
        pos: { ts0: 10, s: 0, u: 0, h: 100 },
        look: [0, 0],
        timeS: 0,
        mode: 'fly',
      });
    emitView();
    expect(adjustSpy.mock.calls).toEqual([[-24]]);
    emitView();
    expect(adjustSpy.mock.calls).toEqual([[-24], [12]]);
  });

  it('resolves debug hops from the live per-tick ViewSnapshot pose instead of stale view messages', async () => {
    const { canvas, message } = mountDom();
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
    const modePanel = await waitForModePanel();

    const sim = getSim();
    const setRingMsg = sim.messages.find(
      (m): m is { type: 'setRing'; spawn: RingPos } => (m as { type?: string }).type === 'setRing',
    );
    const drySpawn = setRingMsg?.spawn as RingPos;
    expect(drySpawn).toBeDefined();

    // Emit a stale 500 ms `view` message far behind the live shared ViewSnapshot pose.
    sim.emit({
      v: PROTOCOL_VERSION,
      type: 'view',
      pos: { ts0: 1, s: 0, u: 0, h: 12 },
      look: [0, 0],
      timeS: 0,
      mode: 'fly',
    });
    let livePose = {
      tick: 40,
      pos: { ts0: 10, s: 100, u: 25, h: 12 },
      look: [0.4, -0.1] as readonly [number, number],
    };
    vi.spyOn(sk.app, 'readLiveView').mockImplementation(() => livePose);

    const sent = () => sim.messages as Array<{ type: string; mode?: string; pos?: RingPos }>;

    sim.messages.length = 0;
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="up-200m"]')?.click();
    expect(sent().map((m) => m.type)).toEqual(['setMode', 'teleport']);
    expect(sent()[1]).toMatchObject({ pos: { ts0: 10, s: 100, u: 25, h: 212 }, look: [0.4, -0.1] });

    // Back-to-back hop on the same tick builds on the optimistic teleport target (212 + 5,000).
    sim.messages.length = 0;
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="up-5km"]')?.click();
    expect(sent()[1]).toMatchObject({
      pos: { ts0: 10, s: 100, u: 25, h: 5212 },
      look: [0.4, -0.1],
    });

    // Once sim advances >= 2 ticks, hops read the updated live snapshot instead of pendingTeleport.
    livePose = {
      tick: 45,
      pos: { ts0: 20, s: 500, u: -40, h: 50_000 },
      look: [1.1, 0.2],
    };
    const beforeFwdS = absS(livePose.pos);
    sim.messages.length = 0;
    modePanel.querySelector<HTMLButtonElement>('button[data-hop="fwd-10km"]')?.click();
    expect(sent()[0]).toMatchObject({ type: 'setMode', mode: 'fly' });
    expect(sent()[1]).toMatchObject({ type: 'teleport', look: [1.1, 0.2] });
    expect(absS(sent()[1]?.pos as RingPos) - beforeFwdS).toBe(10_000);
    expect(sent()[1]?.pos).toMatchObject({ u: -40, h: 50_000 });

    // Ground hop resolves live pose 50 km above dry spawn and teleports before switching to walk.
    livePose = {
      tick: 50,
      pos: { ...drySpawn, h: 50_000 },
      look: [0.4, -0.1],
    };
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
