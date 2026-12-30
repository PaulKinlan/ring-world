// mobile-quality-tier in a real page: the start rule, the unsupported screen (no WebGPU,
// no adapter, lost device) and the governor driving `resize` from `render.interval`.
import { FRAME_INTERVAL_METRIC, type MainToRender, type ObsRecord } from '@arcward/core';
import type { Sink } from '@arcward/obs';
import { obs, setTelemetry } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../../app.ts';
import { readBrowserSmartQualityEnv, resolveQualityPresetStart } from '../../quality.ts';
import { type Skeleton, startSkeleton } from '../../skeleton/wire.ts';
import {
  applyLowTierDesktopGovernor,
  applyTier,
  configureTier,
  refreshFromIntervals,
  type TierEnv,
} from './tier.ts';
import { browserInfo, classifyFatal, UNSUPPORTED_ID } from './unsupported.ts';

const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const HREF = 'https://arcward.app/r/tessaly-dawn?s=12';

function env(over: Partial<TierEnv> = {}): TierEnv {
  return {
    coarsePointer: true,
    forced: false,
    fixedScale: false,
    hasWebGPU: true,
    search: '',
    href: HREF,
    userAgent: ANDROID_CHROME,
    doc: document,
    dpr: () => 3,
    now: () => 0,
    later: (fn) => fn(),
    ...over,
  };
}

function bootOpts(): AppOptions {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:400px;height:200px';
  document.body.append(canvas);
  return { canvas, message: document.createElement('div') };
}

let sk: Skeleton | undefined;
beforeEach(() => setTelemetry(false));
afterEach(() => {
  sk?.stop();
  sk = undefined;
  document.body.replaceChildren();
});

describe('configureTier', () => {
  it('changes nothing on a fine-pointer device without the flag', () => {
    const boot = bootOpts();
    const before = { ...boot };
    expect(configureTier(boot, env({ coarsePointer: false }))).toBeUndefined();
    expect(boot).toEqual(before);
  });

  it('starts a phone at low quality unless the link says ?q=', () => {
    const a = bootOpts();
    configureTier(a, env());
    expect(a.quality).toBe('low');
    expect(a.genWorkers).toBe(1);
    const b = bootOpts();
    configureTier(b, env({ search: '?q=high' }));
    expect(b.quality).toBeUndefined();
    expect(b.genWorkers).toBeUndefined();
    const c = bootOpts();
    configureTier(c, env({ coarsePointer: false, forced: true }));
    expect(c.quality).toBeUndefined();
    expect(c.genWorkers).toBeUndefined();
  });

  it('shows the unsupported screen, naming Chrome on Android and the link, when navigator.gpu is absent', async () => {
    configureTier(bootOpts(), env({ hasWebGPU: false }));
    const el = await vi.waitFor(() => {
      const node = document.getElementById(UNSUPPORTED_ID);
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(el.dataset.reason).toBe('no-webgpu');
    expect(el.textContent).toContain('Chrome 121');
    expect(el.textContent).toContain('Android');
    expect((el.querySelector('input') as HTMLInputElement).value).toBe(HREF);
    const box = el.getBoundingClientRect();
    expect(box.width).toBe(innerWidth);
    expect(box.height).toBe(innerHeight);
  });

  it('explains a null adapter on current Android without promising a browser setting', async () => {
    const fake = new EventTarget() as Worker;
    const boot = bootOpts();
    boot.workers = () => fake;
    const state = configureTier(boot, env());
    boot.workers?.('render', 0);
    fake.dispatchEvent(
      new MessageEvent('message', {
        data: { v: 1, type: 'fatal', reason: 'no WebGPU adapter' },
      }),
    );
    await vi.waitFor(() => expect(document.getElementById(UNSUPPORTED_ID)).not.toBeNull());
    const screen = document.getElementById(UNSUPPORTED_ID) as HTMLElement;
    expect(screen.matches('dialog:modal')).toBe(true);
    expect(screen.contains(document.activeElement)).toBe(true);
    expect(screen.textContent).toContain('navigator.gpu');
    expect(screen.textContent).toContain('returned no graphics adapter');
    expect(screen.textContent).toContain('another device');
    expect(screen.textContent).not.toMatch(/chrome:\/\/flags|Chrome 121/);
    expect(screen.querySelector('input')?.value).toBe(HREF);
    screen.style.height = '180px';
    expect(screen.querySelector('h1')?.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    state?.dispose();
    expect(document.getElementById(UNSUPPORTED_ID)).toBeNull();
  });

  it('distinguishes worker startup failures from loss during recovery', async () => {
    for (const [reason, kind] of [
      ['WebGPU is not available in this worker', 'worker-unavailable'],
      ['Failed to execute requestAdapter on GPU', 'adapter-request'],
      ['no WebGPU device', 'device-create'],
      ['requestDevice: unsupported required limit or feature', 'device-create'],
      ['canvas has no webgpu context', 'canvas-context'],
      ["Failed to execute 'configure' on 'GPUCanvasContext'", 'canvas-context'],
      ['GPU device could not be recreated: no WebGPU adapter', 'device-lost'],
      ['GPU device lost 3 times; last: unknown', 'device-lost'],
      ['GPU device could not be recreated: OperationError', 'device-lost'],
    ] as const) {
      document.body.replaceChildren();
      const fake = new EventTarget() as Worker;
      const boot = bootOpts();
      boot.workers = () => fake;
      configureTier(boot, env());
      boot.workers?.('render', 0);
      const events = vi.spyOn(obs, 'event');
      fake.dispatchEvent(new MessageEvent('message', { data: { v: 1, type: 'fatal', reason } }));
      expect(events).toHaveBeenCalledWith('quality.unsupported', { reason: kind });
      events.mockRestore();
      await vi.waitFor(() => {
        const screen = document.getElementById(UNSUPPORTED_ID);
        expect(screen?.dataset.reason).toBe(kind);
        expect(screen?.textContent).not.toContain('returned no graphics adapter');
      });
    }
  });

  it('leaves other renderer failures to the page', () => {
    const fake = new EventTarget() as Worker;
    const boot = bootOpts();
    boot.workers = () => fake;
    configureTier(boot, env());
    boot.workers?.('render', 0);
    fake.dispatchEvent(
      new MessageEvent('message', { data: { v: 1, type: 'fatal', reason: 'shader failed' } }),
    );
    expect(document.getElementById(UNSUPPORTED_ID)).toBeNull();
  });

  it('end to end: a forced page with no WebGPU shows the screen over the boot message', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    document.body.append(canvas, message);
    sk = startSkeleton({
      canvas,
      message,
      hasWebGPU: false,
      location: { pathname: '/r/tessaly-dawn', search: '?flags=mobile-quality-tier', hash: '' },
      history: { state: null, replaceState: () => {} },
      telemetry: false,
      reload: null,
    });
    expect(await sk.app.started).toBe(false);
    await vi.waitFor(() => {
      expect(document.getElementById(UNSUPPORTED_ID)?.dataset.reason).toBe('no-webgpu');
    });
    // Stopping the skeleton removes the unsupported screen cleanly (#613).
    sk.stop();
    sk = undefined;
    expect(document.getElementById(UNSUPPORTED_ID)).toBeNull();
  });

  it('dispose() cancels pending no-webgpu microtask and detaches worker fatal listener (#613)', async () => {
    const fake = new EventTarget() as Worker;
    const boot = bootOpts();
    boot.workers = () => fake;
    let deferred: (() => void) | undefined;
    const state = configureTier(
      boot,
      env({
        hasWebGPU: false,
        later: (fn) => {
          deferred = fn;
        },
      }),
    );
    boot.workers?.('render', 0);
    state?.dispose();
    deferred?.();
    fake.dispatchEvent(
      new MessageEvent('message', {
        data: { v: 1, type: 'fatal', reason: 'no WebGPU adapter' },
      }),
    );
    await Promise.resolve();
    expect(document.getElementById(UNSUPPORTED_ID)).toBeNull();
  });

  it('end to end: a desktop page without the flag is unchanged', async () => {
    const canvas = document.createElement('canvas');
    const message = document.createElement('div');
    document.body.append(canvas, message);
    sk = startSkeleton({
      canvas,
      message,
      hasWebGPU: false,
      location: { pathname: '/r/tessaly-dawn', search: '', hash: '' },
      history: { state: null, replaceState: () => {} },
      telemetry: false,
      reload: null,
    });
    expect(await sk.app.started).toBe(false);
    await Promise.resolve();
    expect(document.getElementById(UNSUPPORTED_ID)).toBeNull();
    // With four-tier-quality graduated to default-on (#4603), bare desktop `/` uses the smart
    // GPU default (e.g. `medium` -> base `'low'` on Apple Silicon, `'high'` on discrete GPUs),
    // while `?flags=no-four-tier-quality` restores legacy `'high'`.
    const expected = resolveQualityPresetStart('', readBrowserSmartQualityEnv(), {
      smartDefaultEnabled: true,
    });
    expect(sk.app.quality).toBe(expected.quality);
    sk.stop();
    sk = startSkeleton({
      canvas,
      message,
      hasWebGPU: false,
      location: { pathname: '/r/tessaly-dawn', search: '?flags=no-four-tier-quality', hash: '' },
      history: { state: null, replaceState: () => {} },
      telemetry: false,
      reload: null,
    });
    expect(await sk.app.started).toBe(false);
    expect(sk.app.quality).toBe('high');
  });
});

describe('applyTier', () => {
  function fakeApp(): {
    app: App;
    sinks: Sink[];
    sent: MainToRender[];
    emitQualityChange(quality: 'low' | 'high'): void;
  } {
    const sinks: Sink[] = [];
    const sent: MainToRender[] = [];
    const qualityListeners = new Set<(info: { quality: 'low' | 'high' }) => void>();
    const app = {
      quality: 'low',
      hub: {
        addSink: (s: Sink) => sinks.push(s),
        removeSink: (s: Sink) => sinks.splice(sinks.indexOf(s), 1),
      },
      resizeBacking: (width: number, height: number, dpr: number) =>
        sent.push({ v: 1, type: 'resize', width, height, dpr }),
      onQualityChange: (fn: (info: { quality: 'low' | 'high' }) => void) => {
        qualityListeners.add(fn);
        return () => qualityListeners.delete(fn);
      },
    } as unknown as App;
    return {
      app,
      sinks,
      sent,
      emitQualityChange(quality) {
        (app as { quality: string }).quality = quality;
        for (const listener of [...qualityListeners]) {
          listener({ quality });
        }
      },
    };
  }
  const stageReady: ObsRecord = {
    k: 'event',
    th: 'render',
    n: 'render.stage1_init',
    t: 0,
    d: { stage: 'stage1b' },
  };
  const hist = (t: number, p95: number, count = 150): ObsRecord => ({
    k: 'hist',
    n: FRAME_INTERVAL_METRIC,
    th: 'render',
    t,
    count,
    p50: p95,
    p95,
    p99: p95,
    max: p95,
  });

  it('steps the canvas scale down from the low-quality cap when frames are slow, one resize each', () => {
    let now = 0;
    const boot = bootOpts();
    const state = configureTier(boot, env({ now: () => now }));
    const { app, sinks, sent } = fakeApp();
    const off = applyTier(app, state as NonNullable<typeof state>);
    expect(sinks).toHaveLength(1);
    const sink = sinks[0] as Sink;
    // The first window only starts the clock (boot stalls are not the frame rate).
    sink.write([stageReady, hist(0, 250)], {} as never);
    expect(sent).toHaveLength(0);
    for (let i = 1; i <= 4; i++) {
      now = i * 5000;
      sink.write([hist(now, 33.3)], {} as never);
    }
    const resizes = sent.filter((m) => m.type === 'resize');
    expect(resizes.map((m) => (m as { dpr: number }).dpr)).toEqual([1.2, 0.9, 0.7, 0.5]);
    expect((resizes[0] as { width: number }).width).toBe(400);
    expect(boot.dpr).toBe(0.5);
    // A paused window (few frames) is not counted as a measure.
    now = 25_000;
    sink.write([hist(now, 33.3, 3)], {} as never);
    expect(sent).toHaveLength(4);
    off?.();
    expect(sinks).toHaveLength(0);
  });

  it('follows a devicePixelRatio change with the same quality', () => {
    let now = 0;
    let dpr = 3;
    const boot = bootOpts();
    const state = configureTier(boot, env({ now: () => now, dpr: () => dpr }));
    const { app, sinks, sent } = fakeApp();
    applyTier(app, state as NonNullable<typeof state>);
    const sink = sinks[0] as Sink;
    sink.write([hist(0, 16.7)], {} as never);
    dpr = 1.25;
    now = 5000;
    sink.write([hist(now, 16.7)], {} as never);
    expect(sent.map((m) => (m as { dpr: number }).dpr)).toEqual([1.25]);
    expect(boot.dpr).toBe(1.25);
  });

  it('?scale=fixed keeps the resolution still', () => {
    const state = configureTier(bootOpts(), env({ fixedScale: true }));
    const { app, sinks } = fakeApp();
    expect(applyTier(app, state as NonNullable<typeof state>)).toBeUndefined();
    expect(sinks).toHaveLength(0);
  });

  it('stops sending resizes once a mid-session fatal marks the session unsupported (#613)', () => {
    let now = 0;
    const fake = new EventTarget() as Worker;
    const boot = bootOpts();
    boot.workers = () => fake;
    const state = configureTier(boot, env({ now: () => now })) as NonNullable<
      ReturnType<typeof configureTier>
    >;
    boot.workers?.('render', 0);
    const { app, sinks, sent } = fakeApp();
    const off = applyTier(app, state);
    const sink = sinks[0] as Sink;
    sink.write([stageReady, hist(0, 33.3)], {} as never);
    // Mid-session device loss triggers unsupported; subsequent histograms must not emit resizes.
    fake.dispatchEvent(
      new MessageEvent('message', {
        data: { v: 1, type: 'fatal', reason: 'GPU device lost 3 times' },
      }),
    );
    expect(state.unsupported).toBe('device-lost');
    now = 5000;
    sink.write([hist(now, 33.3)], {} as never);
    expect(sent).toEqual([]);
    off?.();
    state.dispose();
    expect(document.getElementById(UNSUPPORTED_ID)).toBeNull();
  });

  it('ignores NaN render.interval timestamps without poisoning lastT, resets on backward jump, and guards non-string helpers (#2051)', () => {
    expect(refreshFromIntervals(null as unknown as number[])).toBeUndefined();
    expect(browserInfo(null as unknown as string)).toEqual({ android: false, ios: false });
    expect(classifyFatal(undefined as unknown as string)).toBeUndefined();

    let now = 0;
    const boot = bootOpts();
    const state = configureTier(boot, env({ now: () => now })) as NonNullable<
      ReturnType<typeof configureTier>
    >;
    const { app, sinks, sent } = fakeApp();
    const off = applyTier(app, state);
    const sink = sinks[0] as Sink;

    // Seed clock at t=0, then feed NaN timestamp — must NOT poison lastT!
    sink.write([stageReady, hist(0, 33.3)], {} as never);
    sink.write([hist(Number.NaN, 33.3)], {} as never);
    now = 5000;
    sink.write([hist(now, 33.3)], {} as never);
    expect(sent).toHaveLength(1);
    expect((sent[0] as { dpr: number }).dpr).toBe(1.2);

    // Backward timestamp resets recent windows instead of stepping immediately.
    now = 1000;
    sink.write([hist(now, 33.3)], {} as never);
    expect(sent).toHaveLength(1);

    // Idempotent teardown.
    off?.();
    off?.();
    state.dispose();
    state.dispose();
    expect(sinks).toHaveLength(0);
  });

  it('engages resolution governor on desktop only when on low quality and render.tier-heavy confirms low/laptop floor (#4573)', () => {
    let now = 0;
    const boot = bootOpts();
    const { app, sinks, sent, emitQualityChange } = fakeApp();
    (app as { quality: string }).quality = 'high';
    const desktopEnv = env({ coarsePointer: false, forced: false, now: () => now });
    expect(configureTier(boot, desktopEnv)).toBeUndefined();

    const off = applyLowTierDesktopGovernor(app, boot, desktopEnv);
    expect(sinks).toHaveLength(1);
    const sink = sinks[0] as Sink;

    // While on high, slow intervals and hero heavy events do not engage the low-tier governor.
    sink.write(
      [
        {
          k: 'event',
          n: 'render.tier-heavy',
          th: 'render',
          t: 0,
          d: {
            tier: 'hero',
            scale: 0.75,
            gpuMs: 20,
            statMs: 20,
            budgetMs: 12,
            usesGpuTime: true,
            streak: 2,
          },
        },
        hist(0, 33.3),
      ],
      {} as never,
    );
    now = 5000;
    sink.write([hist(now, 33.3)], {} as never);
    expect(sent).toHaveLength(0);

    // Switch to low and send render.tier-heavy for low tier -> governor engages and steps DPR down.
    emitQualityChange('low');
    const lowHeavy = {
      k: 'event' as const,
      n: 'render.tier-heavy',
      th: 'render' as const,
      t: 5500,
      d: {
        tier: 'low',
        scale: 0.6,
        gpuMs: 11,
        statMs: 11,
        budgetMs: 8,
        usesGpuTime: true,
        streak: 2,
      },
    };
    sink.write([lowHeavy], {} as never);
    sink.write([hist(6000, 33.3)], {} as never);
    now = 11000;
    sink.write([hist(now, 33.3)], {} as never);
    expect(sent.filter((m) => m.type === 'resize').map((m) => (m as { dpr: number }).dpr)).toEqual([
      1.2,
    ]);
    expect(boot.dpr).toBe(1.2);

    // Switching back to high restores boot.dpr, emits a resize at high's DPR cap (2x), and disarms.
    emitQualityChange('high');
    expect(boot.dpr).toBeUndefined();
    expect(Object.hasOwn(boot, 'dpr')).toBe(false);
    expect(sent.filter((m) => m.type === 'resize').map((m) => (m as { dpr: number }).dpr)).toEqual([
      1.2, 2,
    ]);

    // Slow intervals while back on high do not re-engage or downgrade DPR.
    sink.write([hist(12000, 33.3)], {} as never);
    now = 17000;
    sink.write([hist(now, 33.3)], {} as never);
    expect(sent.filter((m) => m.type === 'resize')).toHaveLength(2);

    // Re-entering low later re-arms from low's full 1.5 ceiling rather than stale 1.2.
    emitQualityChange('low');
    sink.write([{ ...lowHeavy, t: 17500 }], {} as never);
    sink.write([hist(18000, 33.3)], {} as never);
    now = 23000;
    sink.write([hist(now, 33.3)], {} as never);
    expect(sent.filter((m) => m.type === 'resize').map((m) => (m as { dpr: number }).dpr)).toEqual([
      1.2, 2, 1.2,
    ]);

    off?.();
    expect(sinks).toHaveLength(0);
    expect(boot.dpr).toBeUndefined();
    expect(Object.hasOwn(boot, 'dpr')).toBe(false);
  });

  it('defers mild 20..26 ms phone DPR shrinks while DynamicResolution is stepping, then engages on render.tier-heavy (#6297)', () => {
    let now = 0;
    const boot = bootOpts();
    const state = configureTier(boot, env({ now: () => now }));
    const { app, sinks, sent } = fakeApp();
    const off = applyTier(app, state as NonNullable<typeof state>);
    const sink = sinks[0] as Sink;

    sink.write([stageReady, hist(0, 16.7)], {} as never);
    // render.dynres shows DynamicResolution actively scaling internally (0.75 -> 0.70, not yet at floor).
    sink.write(
      [
        {
          k: 'event',
          n: 'render.dynres',
          th: 'render',
          t: 1000,
          d: {
            tier: 'low',
            from: 0.75,
            to: 0.7,
            gpuMs: 9,
            statMs: 9,
            budgetMs: 8,
            usesGpuTime: true,
          },
        },
      ],
      {} as never,
    );
    for (let i = 1; i <= 2; i++) {
      now = i * 5000;
      sink.write([hist(now, 23)], {} as never);
    }
    expect(sent.filter((m) => m.type === 'resize')).toEqual([]);

    // Once render.tier-heavy confirms DynamicResolution reached its floor, DPR steps down cleanly.
    sink.write(
      [
        {
          k: 'event',
          n: 'render.tier-heavy',
          th: 'render',
          t: 10500,
          d: {
            tier: 'low',
            scale: 0.6,
            gpuMs: 11,
            statMs: 11,
            budgetMs: 8,
            usesGpuTime: true,
            streak: 2,
          },
        },
      ],
      {} as never,
    );
    now = 15000;
    sink.write([hist(now, 23)], {} as never);
    expect(sent.filter((m) => m.type === 'resize').map((m) => (m as { dpr: number }).dpr)).toEqual([
      1.4,
    ]);
    off?.();
    state?.dispose();
  });
});
