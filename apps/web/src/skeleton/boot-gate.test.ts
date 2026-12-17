// Regression tests for live-prod cold-boot `boot-shell` LoAF elimination (#6695, Refs #5374):
// - Render-fatal short-circuiting & immediate world-bridge teardown while keeping compat-request/crash-replay alive
// - Pre-first-paint world-bridge gating on real default-worker boots
// - Stalled-rAF fallback cap (>= 200 ms), no mid-frame wall-clock budget resets, and high-priority mountLazyFlag yield
// - Secondary worldgen spawn batching (1 worker per yield) and cold-boot dist chunk-closure isolation
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRolldownChunkConfig } from '../../dev/rolldown-chunks.ts';
import type { App } from '../app.ts';
import mainSrc from '../main.ts?raw';
import {
  attachSkeletonStatusMessages,
  createRenderLifecycleGate,
  partitionBootFlags,
} from './boot-gate.ts';
import type { FeatureFlag } from './flag-helpers.ts';
import {
  createBudgetedYieldQueue,
  mountLazyFlag,
  YIELD_ANIMATION_FRAME_FALLBACK_MS,
  yieldAnimationFrame,
} from './frame-yield.ts';
import { NO_FRAME_MESSAGE, NO_FRAME_MS, startSkeleton } from './wire.ts';
import { spawnWorldgenPool } from './worldgen-pool-spawn.ts';

function makeFlag(name: string, events: string[], stopEvents: string[] = []): FeatureFlag {
  return {
    name,
    task: 'test',
    turnsOn: name,
    apply() {
      events.push(`apply:${name}`);
      return () => {
        stopEvents.push(`stop:${name}`);
      };
    },
  };
}

function makeFakeApp() {
  const fatalHandlers = new Set<(m: { reason: string }) => void>();
  let resolveFirstFrame!: () => void;
  const firstFrame = new Promise<void>((resolve) => {
    resolveFirstFrame = resolve;
  });
  const stop = vi.fn();
  const app = {
    started: Promise.resolve(true),
    firstFrame,
    stop,
    flags: [],
    address: { raw: '0-amber-hollow-a', flags: [] },
    render: {
      on(type: string, fn: (m: { reason: string }) => void) {
        if (type === 'fatal') fatalHandlers.add(fn);
        return () => {
          fatalHandlers.delete(fn);
        };
      },
    },
  } as unknown as App;
  return {
    app,
    stop,
    emitFirstFrame: () => resolveFirstFrame(),
    emitFatal: (reason = 'no-adapter') => {
      for (const fn of [...fatalHandlers]) fn({ reason });
    },
    fatalListenerCount: () => fatalHandlers.size,
  };
}

function fakeChannel() {
  return {
    port1: { close: vi.fn() } as unknown as MessagePort,
    port2: { close: vi.fn() } as unknown as MessagePort,
  } as unknown as MessageChannel;
}

function fakeWorker() {
  return {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    postMessage: vi.fn(),
    terminate: vi.fn(),
  } as unknown as Worker;
}

function fakeMessageEl(): HTMLElement {
  return {
    hidden: true,
    textContent: '',
    dataset: {},
  } as unknown as HTMLElement;
}

describe('cold-boot boot-shell LoAF prevention (#6695)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('partitions fatal-safe diagnostics, pre-first-paint core flags, and post-first-paint world bridges', () => {
    const events: string[] = [];
    const flags = [
      'compat-request',
      'crash-replay',
      'ui-onboarding-and-privacy',
      'mobile-shell',
      'mobile-quality-tier',
      'fauna',
      'underground-caves',
      'first-light',
      'contextual-hud',
      'world-screens',
    ].map((n) => makeFlag(n, events));

    const parts = partitionBootFlags(flags);
    expect(parts.fatalSafe.map((f) => f.name)).toEqual(['compat-request', 'crash-replay']);
    expect(parts.corePrePaint.map((f) => f.name)).toEqual([
      'ui-onboarding-and-privacy',
      'mobile-shell',
      'mobile-quality-tier',
    ]);
    expect(parts.postPaintWorld.map((f) => f.name)).toEqual([
      'fauna',
      'underground-caves',
      'first-light',
      'contextual-hud',
      'world-screens',
    ]);
  });

  it.each(['/w/test', '/r/test'])(
    'prioritizes presence only after shared first paint on %s',
    async (pathname) => {
      vi.stubGlobal('location', { pathname });
      const events: string[] = [];
      const stops: string[] = [];
      const fake = makeFakeApp();
      const sk = startSkeleton(
        {
          canvas: {} as HTMLCanvasElement,
          message: fakeMessageEl(),
          hud: false,
          location: { pathname, search: '?flags=fauna,live-presence' } as Location,
        },
        ['fauna', 'live-presence'].map((name) => makeFlag(name, events, stops)),
        { startApp: () => fake.app, gateWorldOnFirstFrame: true },
      );
      await sk.applied;
      expect(events).toEqual([]);
      fake.emitFirstFrame();
      // Drain firstFrame and its gate, but no animation frames or timers.
      await fake.app.firstFrame;
      await Promise.resolve();
      const shared = pathname === '/w/test';
      expect(events).toEqual(shared ? ['apply:live-presence'] : []);
      fake.emitFatal('device-lost');
      expect(stops).toEqual(shared ? ['stop:live-presence'] : []);
      sk.stop();
    },
  );

  it('defers world bridges until app.firstFrame and tears them down on late render.fatal while keeping compat-request alive', async () => {
    const events: string[] = [];
    const stops: string[] = [];
    const fake = makeFakeApp();
    const testFlags = [
      makeFlag('compat-request', events, stops),
      makeFlag('crash-replay', events, stops),
      makeFlag('ui-onboarding-and-privacy', events, stops),
      makeFlag('fauna', events, stops),
      makeFlag('underground-caves', events, stops),
      makeFlag('first-light', events, stops),
      makeFlag('contextual-hud', events, stops),
    ];

    const sk = startSkeleton(
      {
        canvas: {} as HTMLCanvasElement,
        message: fakeMessageEl(),
        hud: false,
        location: {
          search:
            '?flags=compat-request,crash-replay,ui-onboarding-and-privacy,fauna,underground-caves,first-light,contextual-hud',
        } as Location,
      },
      testFlags,
      { startApp: () => fake.app, gateWorldOnFirstFrame: true },
    );

    await expect(sk.applied).resolves.toBe(true);
    // Core UI and diagnostics run before first paint; world bridges stay completely off frame 0.
    expect(events).toEqual([
      'apply:compat-request',
      'apply:crash-replay',
      'apply:ui-onboarding-and-privacy',
    ]);

    // Once firstFrame paints, post-paint world bridges stagger in cleanly.
    fake.emitFirstFrame();
    await vi.waitFor(
      () => {
        expect(events).toContain('apply:contextual-hud');
      },
      { timeout: 2_000 },
    );
    expect(events).toEqual([
      'apply:compat-request',
      'apply:crash-replay',
      'apply:ui-onboarding-and-privacy',
      'apply:fauna',
      'apply:underground-caves',
      'apply:first-light',
      'apply:contextual-hud',
    ]);

    // Late render.fatal tears down world bridges immediately (LIFO) without stopping diagnostics or core UI.
    fake.emitFatal('device-lost');
    expect(stops).toEqual([
      'stop:contextual-hud',
      'stop:first-light',
      'stop:underground-caves',
      'stop:fauna',
    ]);

    sk.stop();
    expect(stops).toContain('stop:compat-request');
    expect(stops).toContain('stop:crash-replay');
    expect(stops).toContain('stop:ui-onboarding-and-privacy');
    expect(fake.fatalListenerCount()).toBe(0);
  });

  it('short-circuits all world bridges and clears NO_FRAME_MS timer when render.fatal fires before firstFrame', async () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const stops: string[] = [];
    const fake = makeFakeApp();
    const message = fakeMessageEl();
    const noFrameEvents: number[] = [];

    const gate = createRenderLifecycleGate(fake.app, () => false);
    const stopStatus = attachSkeletonStatusMessages({
      app: fake.app,
      el: message,
      showHint: true,
      renderGate: gate,
      hint: 'hint',
      noFrameMs: NO_FRAME_MS,
      noFrameMessage: NO_FRAME_MESSAGE,
      onNoFrame: () => noFrameEvents.push(1),
    });

    const testFlags = [
      makeFlag('compat-request', events, stops),
      makeFlag('crash-replay', events, stops),
      makeFlag('fauna', events, stops),
      makeFlag('underground-caves', events, stops),
      makeFlag('first-light', events, stops),
      makeFlag('contextual-hud', events, stops),
    ];

    const sk = startSkeleton(
      {
        canvas: {} as HTMLCanvasElement,
        message,
        hud: false,
        location: {
          search:
            '?flags=compat-request,crash-replay,fauna,underground-caves,first-light,contextual-hud',
        } as Location,
      },
      testFlags,
      { startApp: () => fake.app, gateWorldOnFirstFrame: true },
    );

    // Emit no-adapter render.fatal before firstFrame (and before yieldToMain settles).
    fake.emitFatal('no-adapter');
    await vi.runAllTimersAsync();
    await expect(sk.applied).resolves.toBe(true);

    expect(events).toEqual(['apply:compat-request', 'apply:crash-replay']);
    expect(stops).toEqual([]);
    expect(noFrameEvents).toEqual([]);
    expect(message.textContent).not.toBe(NO_FRAME_MESSAGE);

    // Even a stray late firstFrame cannot wake world bridges after render.fatal.
    fake.emitFirstFrame();
    await vi.runAllTimersAsync();
    expect(events).toEqual(['apply:compat-request', 'apply:crash-replay']);

    stopStatus();
    gate.stop();
    sk.stop();
    expect(stops).toEqual(['stop:crash-replay', 'stop:compat-request']);
  });

  it('does not preempt visible rAF mid-frame at 32 ms in yieldAnimationFrame and keeps safety fallback >= 200 ms', async () => {
    vi.useFakeTimers();
    let rafCb: FrameRequestCallback | undefined;
    const cancelRaf = vi.fn();
    vi.stubGlobal('document', { visibilityState: 'visible' });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCb = cb;
      return 42;
    });
    vi.stubGlobal('cancelAnimationFrame', cancelRaf);
    vi.stubGlobal('scheduler', { yield: () => Promise.resolve() });

    expect(YIELD_ANIMATION_FRAME_FALLBACK_MS).toBeGreaterThanOrEqual(200);

    let settled = false;
    const p = yieldAnimationFrame().then(() => {
      settled = true;
    });

    // Cold-boot frames regularly exceed 32 ms; fallback must not preempt rAF mid-frame.
    await vi.advanceTimersByTimeAsync(120);
    expect(settled).toBe(false);
    expect(cancelRaf).not.toHaveBeenCalled();

    // Natural rAF completion settles cleanly via scheduler.yield().
    rafCb?.(120);
    await p;
    expect(settled).toBe(true);
    expect(cancelRaf).not.toHaveBeenCalled();

    // If rAF genuinely stalls (e.g. occluded window), the safety cap still resolves cleanly.
    let stalledSettled = false;
    const stalled = yieldAnimationFrame().then(() => {
      stalledSettled = true;
    });
    await vi.advanceTimersByTimeAsync(YIELD_ANIMATION_FRAME_FALLBACK_MS);
    await stalled;
    expect(stalledSettled).toBe(true);
    expect(cancelRaf).toHaveBeenCalledWith(42);
  });

  it('does not falsely reset createBudgetedYieldQueue frameWorkMs mid-frame after > 16 ms wall-clock stall', async () => {
    let nowMs = 100;
    let intraYields = 0;
    let frameYields = 0;
    const frameResolvers: Array<() => void> = [];
    const ran: string[] = [];

    const q = createBudgetedYieldQueue({
      budgetMs: 4,
      now: () => nowMs,
      yieldFn: () => {
        intraYields += 1;
        // Simulate 25 ms of browser module eval / style work in the SAME unpainted frame.
        nowMs += 25;
        return Promise.resolve();
      },
      frameYieldFn: () => {
        frameYields += 1;
        return new Promise<void>((resolve) => {
          frameResolvers.push(resolve);
        });
      },
    });

    q.enqueue(
      () => {
        nowMs += 2.5;
        ran.push('job-1');
      },
      { yieldBeforeJob: true },
    );
    q.enqueue(
      () => {
        nowMs += 2.5;
        ran.push('job-2');
      },
      { yieldBeforeJob: true },
    );
    q.enqueue(
      () => {
        nowMs += 1;
        ran.push('job-3');
      },
      { yieldBeforeJob: true },
    );

    for (let i = 0; i < 8; i++) await Promise.resolve();
    // Cumulative 5 ms >= 4 ms budget MUST trigger frameYieldFn despite > 16 ms elapsed wall time.
    expect(ran).toEqual(['job-1', 'job-2']);
    expect(intraYields).toBe(2);
    expect(frameYields).toBe(1);
    expect(q.pendingCount()).toBe(1);

    frameResolvers.shift()?.();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(ran).toEqual(['job-1', 'job-2', 'job-3']);
  });

  it('yields normal and explicit yieldBeforeMount mountLazyFlag callbacks via scheduler.yield() while keeping #6281 high-priority contract', async () => {
    const yieldResolvers: Array<() => void> = [];
    vi.stubGlobal('scheduler', {
      yield: () =>
        new Promise<void>((resolve) => {
          yieldResolvers.push(resolve);
        }),
    });

    const mounted: string[] = [];
    mountLazyFlag(
      () => Promise.resolve('high-yield-mod'),
      (m) => mounted.push(m),
      { priority: 'high', yieldBeforeMount: true },
    );
    mountLazyFlag(
      () => Promise.resolve('normal-mod'),
      (m) => mounted.push(m),
    );
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(mounted).toEqual([]);
    expect(yieldResolvers.length).toBeGreaterThanOrEqual(1);

    while (yieldResolvers.length > 0) {
      yieldResolvers.shift()?.();
      for (let i = 0; i < 4; i++) await Promise.resolve();
    }
    expect(mounted).toEqual(['high-yield-mod', 'normal-mod']);
  });

  it('spawns secondary worldgen workers 1 per yieldToMain slice and defers main.ts housekeeping to yieldAnimationFrame', async () => {
    const yieldResolvers: Array<() => void> = [];
    vi.stubGlobal('scheduler', {
      yield: () =>
        new Promise<void>((resolve) => {
          yieldResolvers.push(resolve);
        }),
    });

    const spawned: number[] = [];
    const live: Worker[] = [];
    const stops: Array<() => void> = [];
    const genCount = 4;
    const ready = spawnWorldgenPool({
      genCount,
      spawnWorker: (i) => {
        spawned.push(i);
        return fakeWorker();
      },
      live,
      stops,
      gens: Array.from({ length: genCount }, fakeChannel),
      obsPorts: Array.from({ length: genCount + 2 }, fakeChannel),
      flags: [],
      isStopped: () => false,
      onWorkerError: () => () => {},
    });

    expect(spawned).toEqual([0]);
    for (let step = 1; step < genCount; step++) {
      await Promise.resolve();
      expect(yieldResolvers).toHaveLength(1);
      yieldResolvers.shift()?.();
      for (let i = 0; i < 3; i++) await Promise.resolve();
      expect(spawned).toHaveLength(step + 1);
    }
    await ready;
    expect(spawned).toEqual([0, 1, 2, 3]);

    expect(mainSrc).toContain(
      'function scheduleBootHousekeeping(): void {\n  void yieldAnimationFrame()',
    );
  });

  it('keeps onboarding-boot, boot-deferred, default-flags-lazy, and gpu-help/panel isolated from heavy chunks', () => {
    const cfg = createRolldownChunkConfig('main');
    const groups = cfg.groups ?? [];
    const matches = (name: string, id: string): boolean => {
      const g = groups.find((entry) => entry.name === name);
      if (!g?.test) return false;
      if (g.test instanceof RegExp) return g.test.test(id);
      if (typeof g.test === 'function') return Boolean(g.test(id));
      return id.includes(g.test);
    };

    expect(matches('boot-shell', '/repo/apps/web/src/skeleton/boot-gate.ts')).toBe(true);
    for (const sharedMod of [
      '/repo/apps/web/src/perf-profiler/model.ts',
      '/repo/apps/web/src/perf-profiler/toggle.ts',
      '/repo/apps/web/src/oneill-cylinder/registry.ts',
      '/repo/apps/web/src/skeleton/spa-ring-nav.ts',
      '/repo/apps/web/src/gpu-help/text.ts',
    ]) {
      expect(matches('boot-shared', sharedMod), `boot-shared should capture ${sharedMod}`).toBe(
        true,
      );
      expect(matches('boot-features', sharedMod), `boot-features must exclude ${sharedMod}`).toBe(
        false,
      );
    }
    for (const worldgenMod of [
      '/repo/apps/web/src/shared-ring-context.ts',
      '/repo/apps/web/src/worldgen-notable-features/layout.ts',
      '/repo/apps/web/src/transit/flavor.ts',
      '/repo/packages/noise/src/lattice.ts',
    ]) {
      expect(matches('boot-shared', worldgenMod), `boot-shared must exclude ${worldgenMod}`).toBe(
        false,
      );
      expect(
        matches('boot-worldgen', worldgenMod),
        `boot-worldgen should capture ${worldgenMod}`,
      ).toBe(true);
    }

    const assetsDir = join(import.meta.dirname, '..', '..', 'dist', 'assets');
    if (!existsSync(assetsDir)) return;
    const jsFiles = readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
    const staticDeps = new Map<string, string[]>();
    for (const file of jsFiles) {
      const src = readFileSync(join(assetsDir, file), 'utf8');
      const deps = new Set<string>();
      for (const m of src.matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g)) {
        if (m[1]) deps.add(m[1]);
      }
      staticDeps.set(file, [...deps]);
    }
    const collectClosure = (root: string): Set<string> => {
      const seen = new Set<string>();
      const queue = [root];
      while (queue.length > 0) {
        const cur = queue.shift();
        if (!cur || seen.has(cur)) continue;
        seen.add(cur);
        for (const dep of staticDeps.get(cur) ?? []) queue.push(dep);
      }
      return seen;
    };

    const gpuHelpPanel = jsFiles.find(
      (f) =>
        f.startsWith('panel-') && readFileSync(join(assetsDir, f), 'utf8').includes('aw-gpu-help'),
    );
    const roots = [
      jsFiles.find((f) => f.startsWith('onboarding-boot-')),
      jsFiles.find((f) => f.startsWith('boot-deferred-')),
      jsFiles.find((f) => f.startsWith('_virtual_arcward-default-flags-lazy-')),
      gpuHelpPanel,
    ];
    const forbidden =
      /^(?:lazy-shared|ui-shared|sim-shared|boot-features|world-features|boot-worldgen|world-worldgen|worldgen-shared|layers)-/;
    for (const root of roots) {
      expect(root).toBeDefined();
      const closure = collectClosure(root as string);
      const leaks = [...closure].filter((chunk) => forbidden.test(chunk));
      expect(leaks, `${root} static closure must not pull heavy chunks`).toEqual([]);
    }
  });
});
