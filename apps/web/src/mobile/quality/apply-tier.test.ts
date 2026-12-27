import {
  FRAME_INTERVAL_METRIC,
  GPU_FRAME_METRIC,
  type MainToRender,
  type ObsRecord,
} from '@arcward/core';
import { obs, type Sink } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../../app.ts';
import {
  applyLowTierDesktopGovernor,
  applyTier,
  DYNRES_BACKING_MIN_SCALE,
  REFRESH_PROBE_FRAMES,
  REFRESH_REPROBE_MS,
} from './apply-tier.ts';
import { configureTier, type TierEnv } from './configure.ts';
import { createResolutionGovernor } from './governor.ts';

function makeDoc(): {
  doc: Document;
  visibilityState: 'visible' | 'hidden';
  setVisibility(next: 'visible' | 'hidden'): void;
} {
  const target = new EventTarget();
  let visibilityState: 'visible' | 'hidden' = 'visible';
  const doc = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    get visibilityState() {
      return visibilityState;
    },
  } as unknown as Document;
  return {
    doc,
    get visibilityState() {
      return visibilityState;
    },
    setVisibility(next) {
      visibilityState = next;
      target.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

function makeFakeEnv(doc: Document, nowRef: { now: number }): TierEnv {
  return {
    coarsePointer: true,
    forced: false,
    fixedScale: false,
    hasWebGPU: true,
    search: '',
    href: 'https://arcward.app/r/amber-hollow',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148',
    doc,
    dpr: () => 3,
    now: () => nowRef.now,
    later: (fn) => fn(),
  };
}

function makeFakeApp(flags?: readonly string[]): {
  app: App;
  sinks: Sink[];
  sent: MainToRender[];
} {
  const sinks: Sink[] = [];
  const sent: MainToRender[] = [];
  const app = {
    quality: 'low',
    ...(flags ? { flags } : {}),
    hub: {
      addSink: (s: Sink) => sinks.push(s),
      removeSink: (s: Sink) => {
        const idx = sinks.indexOf(s);
        if (idx >= 0) sinks.splice(idx, 1);
      },
    },
    resizeBacking: (width: number, height: number, dpr: number) =>
      sent.push({ v: 1, type: 'resize', width, height, dpr }),
  } as unknown as App;
  return { app, sinks, sent };
}

function histRecord(t: number, p95: number, count = 120): Extract<ObsRecord, { k: 'hist' }> {
  return {
    k: 'hist',
    n: FRAME_INTERVAL_METRIC,
    th: 'render',
    t,
    count,
    p50: p95,
    p95,
    p99: p95,
    max: p95,
  };
}

describe('desktop Low GPU headroom (#7366)', () => {
  function setup(usesGpuTime = true, preset: 'low' | 'medium' = 'low') {
    const now = { now: 0 };
    const env = { ...makeFakeEnv(makeDoc().doc, now), coarsePointer: false };
    const { app, sinks, sent } = makeFakeApp();
    const boot: AppOptions = {
      canvas: { getBoundingClientRect: () => ({ width: 884, height: 983 }) } as HTMLCanvasElement,
      message: {} as HTMLElement,
    };
    Object.assign(app, { qualityPreset: preset });
    const stop = applyLowTierDesktopGovernor(app, boot, env);
    const write = (...records: ObsRecord[]) => sinks[0]?.write(records, {} as never);
    write({
      k: 'event',
      n: 'render.tier-heavy',
      th: 'render',
      t: 0,
      d: {
        tier: 'laptop',
        scale: 0.6,
        gpuMs: usesGpuTime ? 9.9 : 0,
        statMs: 9.9,
        budgetMs: 8,
        usesGpuTime,
        streak: 2,
      },
    });
    const window = (gpuMs: number, count = 75, offset = 0) => {
      now.now += 5000;
      write(histRecord(now.now, 16.7), {
        ...histRecord(now.now + offset, gpuMs, count),
        n: 'gpu.frame',
      });
    };
    window(24.5); // startup / prior tier
    return { window, write, sent, stop, now };
  }

  it('reduces both pixel grids at 60 fps, holds near budget and follows the dynres floor', () => {
    const { window, write, sent, stop } = setup();
    expect(sent).toHaveLength(0);
    window(11.7);
    expect(sent).toEqual([expect.objectContaining({ type: 'resize', dpr: 1.1 })]);
    window(7.8);
    expect(sent).toHaveLength(1);
    window(11.7);
    expect(sent[1]).toMatchObject({ dpr: 0.8 });
    window(20);
    expect(sent).toHaveLength(2);
    write({ k: 'event', n: 'render.dynres', th: 'render', t: 26000, d: { from: 0.6, to: 0.65 } });
    window(20);
    expect(sent).toHaveLength(2);
    stop?.();
  });

  it('withholds 60 Hz recovery credit when GPU windows disappear after a downshift', () => {
    let tick: FrameRequestCallback = () => {};
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      tick = cb;
      return 1;
    });
    const { window, write, sent, stop, now } = setup();
    try {
      for (let i = 0; i <= REFRESH_PROBE_FRAMES; i++) tick(i * 16.67);
      window(11.7);
      expect(sent[0]).toMatchObject({ dpr: 1.1 });
      now.now += 5000;
      write(histRecord(now.now, 16.7)); // no GPU summary
      window(4, 1); // too sparse
      window(4, 75, -5000); // stale
      expect(sent).toHaveLength(1);
      now.now += 5000;
      write(histRecord(now.now, 25)); // slow intervals still step down
      expect(sent[1]).toMatchObject({ dpr: 1 });
      window(4); // matched headroom restores probing
      expect(sent[2]).toMatchObject({ dpr: 1.1 });
    } finally {
      stop?.();
      vi.unstubAllGlobals();
    }
  });

  it('does not engage on a delayed Low event at Medium (also legacy low)', () => {
    const { window, sent, stop } = setup(true, 'medium');
    window(12);
    expect(sent).toHaveLength(0);
    stop?.();
  });

  it('only probes up with enough GPU headroom for the larger grid on a 60 Hz display', () => {
    let now = 0;
    const governor = createResolutionGovernor({
      maxScale: 1.5,
      refreshMs: 16.67,
      now: () => now,
    });
    expect(governor.observe(16.7, 5000, 11.7 / 8)).toBe(1.1);
    now += 5000;
    expect(governor.observe(16.7, 5000, 6 / 8)).toBeUndefined();
    now += 5000;
    expect(governor.observe(16.7, 5000, 4 / 8)).toBe(1.2);
  });

  it('ignores stale or sparse GPU summaries, recovered dynres and interval-only floor reports', () => {
    for (const timed of [true, false]) {
      const { window, write, sent, stop } = setup(timed);
      window(12, 75, -5000);
      window(12, 1);
      if (timed)
        write({
          k: 'event',
          n: 'render.dynres',
          th: 'render',
          t: 16000,
          d: { from: 0.6, to: 0.65 },
        });
      window(12);
      expect(sent).toHaveLength(0);
      stop?.();
    }
  });
});

const stageReady: ObsRecord = {
  k: 'event',
  th: 'render',
  n: 'render.stage1_init',
  t: 0,
  d: { stage: 'stage1b' },
};

describe('mobile startup and paced resolution recovery', () => {
  function setup() {
    const clock = { now: 0 };
    const boot: AppOptions = {
      canvas: { getBoundingClientRect: () => ({ width: 844, height: 390 }) } as HTMLCanvasElement,
      message: {} as HTMLElement,
    };
    const state = configureTier(boot, makeFakeEnv(makeDoc().doc, clock));
    const { app, sinks, sent } = makeFakeApp(['render-hifi']);
    const stop = applyTier(app, state as NonNullable<typeof state>);
    const write = (...records: ObsRecord[]) => sinks[0]?.write(records, {} as never);
    function frame(t: number, ms: number, gpuMs?: number) {
      clock.now = t;
      const hist = histRecord(t, ms);
      if (gpuMs === undefined) write(hist);
      else write(hist, { ...histRecord(t, gpuMs), n: GPU_FRAME_METRIC });
    }
    function pace(refreshMs: number, divider: number, gpuBudgetMs = 8) {
      write({
        k: 'event',
        th: 'render',
        n: 'render.pacing',
        t: clock.now,
        d: { refreshMs, divider, gpuBudgetMs },
      });
    }
    function preset(qualityPreset: 'low' | 'medium' | 'high') {
      Object.assign(app, { qualityPreset, quality: qualityPreset === 'high' ? 'high' : 'low' });
    }
    return { frame, write, pace, preset, sent, boot, stop };
  }

  it.each([
    [8.34, 2, 16.7],
    [16.7, 1, 16.7],
    [8.34, 1, 8.4],
  ] as const)('recovers at %d ms refresh with divider %d', (refresh, divider, interval) => {
    const { write, pace, frame, boot, stop } = setup();
    pace(refresh, divider);
    write(stageReady);
    frame(0, 30);
    frame(5000, 30);
    frame(10000, 30);
    expect(boot.dpr).toBe(1);
    for (let i = 1; i <= 7; i++) frame(10000 + i * 5000, interval);
    expect(boot.dpr).toBe(1.5);
    stop?.();
  });

  it.each([
    ['low', 8, 'high', 7.5, 1.1],
    ['high', 12, 'low', 7.5, 1],
    ['low', 8, 'medium', 6, 1.1],
  ] as const)(
    'uses the current GPU budget after %s (%d ms) changes to %s without a pacing event',
    (from, budget, to, gpuMs, expected) => {
      const { write, pace, preset, frame, boot, stop } = setup();
      write(stageReady);
      frame(0, 30);
      frame(5000, 30);
      frame(10000, 30);
      expect(boot.dpr).toBe(1);
      preset(from);
      pace(16.7, 1, budget);
      preset(to);
      frame(15000, 16.7, gpuMs);
      expect(boot.dpr).toBe(expected);
      stop?.();
    },
  );

  it('keeps the full-rate GPU cap across a preset change until pacing resets', () => {
    const { write, pace, preset, frame, boot, stop } = setup();
    write(stageReady);
    pace(8.34, 1, 6.5);
    frame(0, 30);
    frame(5000, 30);
    preset('high');
    frame(10000, 8.4, 7.5);
    expect(boot.dpr).toBe(1.2);
    write({
      k: 'event',
      th: 'render',
      n: 'render.pacing',
      t: 11000,
      d: { reason: 'reset', divider: 1, refreshMs: 0 },
    });
    frame(15000, 8.4, 7.5);
    expect(boot.dpr).toBe(1.3);
    stop?.();
  });

  it('requires GPU headroom and stops crediting 60 fps on a return to full rate', () => {
    const { write, pace, frame, boot, stop } = setup();
    write(stageReady);
    pace(8.34, 2);
    frame(0, 30);
    frame(5000, 30);
    frame(10000, 16.7, 7);
    expect(boot.dpr).toBe(1.2);
    frame(15000, 16.7, 4);
    expect(boot.dpr).toBe(1.3);
    pace(8.34, 1);
    frame(20000, 16.7, 4);
    expect(boot.dpr).toBe(1.3);
    stop?.();
  });

  it('clears half-rate pacing on a renderer reset before refresh is learned again', () => {
    const { write, pace, frame, boot, stop } = setup();
    write(stageReady);
    pace(8.34, 2);
    frame(0, 30);
    frame(5000, 30);
    write({
      k: 'event',
      th: 'render',
      n: 'render.pacing',
      t: 6000,
      d: { reason: 'reset', divider: 1, refreshMs: 0 },
    });
    frame(10000, 16.7);
    expect(boot.dpr).toBe(1.2);
    stop?.();
  });

  it('preserves the failed-probe hold across pacing changes', () => {
    const { write, pace, frame, boot, stop } = setup();
    write(stageReady);
    pace(8.34, 1);
    frame(0, 30);
    frame(5000, 30);
    frame(10000, 8.4);
    expect(boot.dpr).toBe(1.3);
    frame(15000, 30);
    const afterFailure = boot.dpr;
    pace(8.34, 2);
    frame(20000, 16.7);
    expect(boot.dpr).toBe(afterFailure);
    stop?.();
  });

  it('discards compilation through the window containing stage 1b', () => {
    const { write, frame, sent, stop } = setup();
    frame(6500, 30);
    frame(11700, 30);
    write({ ...stageReady, t: 14600, d: { stage: 'stage1a' } });
    write({ ...stageReady, t: 17200 });
    frame(17200, 30);
    expect(sent).toHaveLength(0);
    frame(22200, 30);
    expect(sent).toHaveLength(1);
    stop?.();
  });

  it('still governs when no stage event arrives', () => {
    const { frame, sent, stop } = setup();
    for (let i = 0; i <= 5; i++) frame(i * 5000, 30);
    expect(sent).toHaveLength(1);
    stop?.();
  });
});

describe('applyTier double-downscale floor and ProMotion refresh re-probe (#6424)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('prevents compounding 0.30x double-downscaling by flooring DPR at 0.8 when DynamicResolution is active', () => {
    const nowRef = { now: 0 };
    const { doc } = makeDoc();
    const boot: AppOptions = {
      canvas: { getBoundingClientRect: () => ({ width: 844, height: 390 }) } as HTMLCanvasElement,
      message: {} as HTMLElement,
    };
    const state = configureTier(boot, makeFakeEnv(doc, nowRef));
    const { app, sinks, sent } = makeFakeApp(['render-hifi', 'taa']);
    const off = applyTier(app, state as NonNullable<typeof state>);
    const sink = sinks[0] as Sink;

    sink.write([stageReady, histRecord(0, 16.7)], {} as never);
    for (let i = 1; i <= 5; i++) {
      nowRef.now = i * 5000;
      sink.write([histRecord(nowRef.now, 150)], {} as never);
    }

    const resizes = sent
      .filter((m): m is Extract<MainToRender, { type: 'resize' }> => m.type === 'resize')
      .map((m) => m.dpr);
    expect(resizes).toEqual([DYNRES_BACKING_MIN_SCALE]);
    expect(boot.dpr).toBe(DYNRES_BACKING_MIN_SCALE);

    off?.();
    state?.dispose();
  });

  it('lifts an already-floored DPR to 0.8 as soon as render.dynres confirms internal scaling is active', () => {
    const nowRef = { now: 0 };
    const { doc } = makeDoc();
    const boot: AppOptions = {
      canvas: { getBoundingClientRect: () => ({ width: 844, height: 390 }) } as HTMLCanvasElement,
      message: {} as HTMLElement,
    };
    const state = configureTier(boot, makeFakeEnv(doc, nowRef));
    // App flags omitted (simulates harness without flag array): starts at legacy 0.5 floor.
    const { app, sinks, sent } = makeFakeApp();
    const off = applyTier(app, state as NonNullable<typeof state>);
    const sink = sinks[0] as Sink;

    sink.write([stageReady, histRecord(0, 250)], {} as never);
    for (let i = 1; i <= 4; i++) {
      nowRef.now = i * 5000;
      sink.write([histRecord(nowRef.now, 33.3)], {} as never);
    }
    expect(boot.dpr).toBe(0.5);

    sink.write(
      [
        {
          k: 'event',
          n: 'render.dynres',
          th: 'render',
          t: 21_000,
          d: { tier: 'low', from: 0.75, to: 0.68, gpuMs: 9, statMs: 9, budgetMs: 8 },
        },
      ],
      {} as never,
    );
    expect(boot.dpr).toBe(DYNRES_BACKING_MIN_SCALE);
    expect((sent.at(-1) as Extract<MainToRender, { type: 'resize' }>).dpr).toBe(
      DYNRES_BACKING_MIN_SCALE,
    );

    off?.();
    state?.dispose();
  });

  it('re-probes display refresh on visibility resume and periodic cadence so 120 -> 60 Hz ProMotion phones recover cleanly', () => {
    const nowRef = { now: 0 };
    const { doc, setVisibility } = makeDoc();
    const pending = new Map<number, FrameRequestCallback>();
    const cancelled: number[] = [];
    let nextId = 1;
    let framePeriodMs = 8.333; // 120 Hz ProMotion at startup
    let rAfClock = 0;

    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      cancelled.push(id);
      pending.delete(id);
    });

    const driveProbe = () => {
      for (let i = 0; i <= REFRESH_PROBE_FRAMES; i++) {
        const entry = pending.entries().next();
        if (entry.done) break;
        const [id, cb] = entry.value;
        pending.delete(id);
        rAfClock += framePeriodMs;
        cb(rAfClock);
      }
    };

    const refreshEvents: number[] = [];
    const spy = vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      if (name === 'quality.refresh') {
        refreshEvents.push((data as { ms: number }).ms);
      }
    });

    const boot: AppOptions = {
      canvas: { getBoundingClientRect: () => ({ width: 844, height: 390 }) } as HTMLCanvasElement,
      message: {} as HTMLElement,
    };
    const state = configureTier(boot, makeFakeEnv(doc, nowRef));
    const { app, sinks, sent } = makeFakeApp(['render-hifi']);
    const off = applyTier(app, state as NonNullable<typeof state>);
    try {
      const sink = sinks[0] as Sink;

      // Boot probe sees 120 Hz (8.33 ms): upBelowMs stays at 14 ms.
      driveProbe();
      expect(refreshEvents).toEqual([8.33]);
      expect(pending.size).toBe(0);

      // Slow spike drops DPR from 1.5 -> 0.8.
      sink.write([stageReady, histRecord(0, 16.7)], {} as never);
      nowRef.now = 5000;
      sink.write([histRecord(nowRef.now, 150)], {} as never);
      expect(boot.dpr).toBe(0.8);

      // Device switches to 60 Hz cadence (16.7 ms); while 120 Hz threshold is stale, 16.7 ms cannot climb.
      framePeriodMs = 16.67;
      nowRef.now = 10_000;
      sink.write([histRecord(nowRef.now, 16.7)], {} as never);
      expect(boot.dpr).toBe(0.8);

      // Periodic re-probe kicks in at REFRESH_REPROBE_MS (15_000 ms), sees 16.67 ms, and updates upBelowMs.
      nowRef.now = REFRESH_REPROBE_MS;
      sink.write([histRecord(nowRef.now, 16.7)], {} as never);
      expect(pending.size).toBe(1);
      driveProbe();
      expect(refreshEvents).toEqual([8.33, 16.67]);

      // Next 60 Hz window climbs +0.1 cleanly (0.8 -> 0.9)!
      nowRef.now = 20_000;
      sink.write([histRecord(nowRef.now, 16.7)], {} as never);
      expect(boot.dpr).toBe(0.9);
      expect(
        sent.filter((m) => m.type === 'resize').map((m) => (m as { dpr: number }).dpr),
      ).toEqual([0.8, 0.9]);

      // Visibility resume starts a new probe cleanly; unchanged 60 Hz (< 0.5 ms diff) skips obs spam.
      setVisibility('hidden');
      setVisibility('visible');
      expect(pending.size).toBe(1);
      driveProbe();
      expect(refreshEvents).toEqual([8.33, 16.67]);

      // Hiding or disposing cancels an in-flight probe cleanly.
      nowRef.now = 40_000;
      sink.write([histRecord(nowRef.now, 16.7)], {} as never);
      expect(pending.size).toBe(1);
      setVisibility('hidden');
      expect(pending.size).toBe(0);
      expect(cancelled.length).toBeGreaterThanOrEqual(1);
    } finally {
      off?.();
      state?.dispose();
      spy.mockRestore();
    }
  });

  it('keeps legacy 0.5 floor when ?flags=no-render-hifi disables DynamicResolution', () => {
    const nowRef = { now: 0 };
    const { doc } = makeDoc();
    const boot: AppOptions = {
      canvas: { getBoundingClientRect: () => ({ width: 844, height: 390 }) } as HTMLCanvasElement,
      message: {} as HTMLElement,
    };
    const state = configureTier(boot, makeFakeEnv(doc, nowRef));
    const { app, sinks } = makeFakeApp(['no-render-hifi']);
    const off = applyTier(app, state as NonNullable<typeof state>);
    const sink = sinks[0] as Sink;

    sink.write([stageReady, histRecord(0, 250)], {} as never);
    for (let i = 1; i <= 4; i++) {
      nowRef.now = i * 5000;
      sink.write([histRecord(nowRef.now, 33.3)], {} as never);
    }
    expect(boot.dpr).toBe(0.5);

    off?.();
    state?.dispose();
  });

  it('shrinks cleanly below 0.8 when device DPR ceiling drops (e.g. 50% browser zoom)', () => {
    const nowRef = { now: 0 };
    let currentDpr = 3;
    const { doc } = makeDoc();
    const boot: AppOptions = {
      canvas: { getBoundingClientRect: () => ({ width: 844, height: 390 }) } as HTMLCanvasElement,
      message: {} as HTMLElement,
    };
    const state = configureTier(boot, {
      ...makeFakeEnv(doc, nowRef),
      dpr: () => currentDpr,
    });
    const { app, sinks } = makeFakeApp(['render-hifi']);
    const off = applyTier(app, state as NonNullable<typeof state>);
    const sink = sinks[0] as Sink;

    sink.write([histRecord(0, 16.7)], {} as never);
    currentDpr = 0.5;
    nowRef.now = 5000;
    sink.write([histRecord(nowRef.now, 16.7)], {} as never);
    expect(boot.dpr).toBe(0.5);

    off?.();
    state?.dispose();
  });
});
