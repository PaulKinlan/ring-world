// Tests for #6618:
// 1. Bit-exact parity between `@arcward/core`-only `canStandExactly` and `@arcward/sim`'s `resolvePlacement`.
// 2. Frame-0 `gen0` sideband pre-warm (`__arcwardStartViewWarm`) & dynamic import deduplication.
// 3. Non-blocking `app.started` / `boot.started` + `app.ringReady` synchronization in `startApp`,
//    `app-atlas-store`, and `bench/harness`.
import { fromAbsS, type Ground, type RingPos, type WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import { cylinderPresets, presets } from '@arcward/ringspec';
import { resolvePlacement } from '@arcward/sim';
import { groundFor, registerAllWorldGenerators, ringContext } from '@arcward/worldgen';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type App, startApp, type WorkerFactory } from '../app.ts';
import { runBench } from '../bench/harness.ts';
import type { BenchSceneConfig } from '../bench/types.ts';
import appAtlasStoreFlag from '../flags/app-atlas-store.ts';
import appSectorLinkLandingFlag from '../flags/app-sector-link-landing.ts';
import firstLightFlag from '../flags/first-light.ts';
import webFirstLapFlag from '../flags/web-first-lap.ts';
import { seedWorkerIfReady } from '../skeleton/lazy-detmath-seed.ts';
import { startBareRingView } from '../skeleton/worldgen-pool-spawn.ts';
import { withStartViewSidebandScope } from '../workers/start-view-sideband.ts';
import { buildRing, sectorOf, timeForT } from '../world.ts';
import { canStandExactly } from './start-view-placement.ts';
import { openStartForRing } from './start-view-search.ts';
import type {
  StartViewSidebandRequest,
  StartViewSidebandResponse,
  StartViewSidebandWarmRequest,
} from './start-view-worker.ts';

function simStandsExactly(
  ground: Ground,
  target: RingPos,
  opts: Parameters<typeof resolvePlacement>[2] = {},
): boolean {
  const placed = resolvePlacement(ground, target, opts);
  return placed.exact && placed.mode === 'walk';
}

class FakeWorker {
  readonly kind: string;
  readonly index: number;
  readonly sent: unknown[] = [];
  terminated = false;
  private readonly listeners = new Map<string, Set<EventListener>>();

  constructor(kind: string, index: number) {
    this.kind = kind;
    this.index = index;
  }

  postMessage(msg: unknown): void {
    this.sent.push(msg);
  }

  addEventListener(type: string, fn: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: EventListener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatch(type: string, event: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(event as Event);
    }
  }

  terminate(): void {
    this.terminated = true;
  }
}

function makeFakeCanvas(): HTMLCanvasElement {
  return {
    transferControlToOffscreen: () => ({ width: 320, height: 200 }),
    getBoundingClientRect: () => ({ width: 320, height: 200 }),
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLCanvasElement;
}

function makeFakeMessage(): HTMLElement {
  return { textContent: '', dataset: {}, hidden: true } as unknown as HTMLElement;
}

function installNodeDomStubs(): () => void {
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevAdd = globalThis.addEventListener;
  const prevRemove = globalThis.removeEventListener;
  const prevResizeObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  const prevMatchMedia = (globalThis as { matchMedia?: unknown }).matchMedia;

  const doc = {
    cookie: '',
    hidden: false,
    visibilityState: 'visible',
    pointerLockElement: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    innerWidth: 320,
    innerHeight: 200,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };

  Object.defineProperty(globalThis, 'window', { value: win, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  Object.defineProperty(globalThis, 'addEventListener', { value: () => {}, configurable: true });
  Object.defineProperty(globalThis, 'removeEventListener', {
    value: () => {},
    configurable: true,
  });
  Object.defineProperty(globalThis, 'ResizeObserver', {
    value: class {
      observe(): void {}
      disconnect(): void {}
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'matchMedia', { value: win.matchMedia, configurable: true });

  return () => {
    const restore = (key: string, prev: unknown) => {
      if (prev === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, { value: prev, configurable: true });
    };
    restore('window', prevWin);
    restore('document', prevDoc);
    restore('addEventListener', prevAdd);
    restore('removeEventListener', prevRemove);
    restore('ResizeObserver', prevResizeObserver);
    restore('matchMedia', prevMatchMedia);
  };
}

describe('canStandExactly parity with @arcward/sim resolvePlacement (#6618)', () => {
  beforeAll(() => {
    registerAllWorldGenerators();
  });

  it('passes identical sweepCapsule geometry and matches resolvePlacement across synthetic edge cases', () => {
    const sweepArgsSim: Array<{ from: RingPos; to: RingPos; r: number; h: number }> = [];
    const sweepArgsFast: Array<{ from: RingPos; to: RingPos; r: number; h: number }> = [];

    const mkGround = (
      heightFn: (ts0: number, s: number, u: number) => number,
      sweepFn: (
        from: RingPos,
        to: RingPos,
        r: number,
        h: number,
      ) => ReturnType<Ground['sweepCapsule']>,
    ): Ground => ({
      heightAt: heightFn,
      sweepCapsule: sweepFn,
    });

    // Verify exact capsule radius/height and sweep interval match resolvePlacement verbatim.
    const spySim = mkGround(
      () => 12,
      (from, to, r, h) => {
        sweepArgsSim.push({ from: { ...from }, to: { ...to }, r, h });
        return { pos: { ...to, h: 12 }, hitNormal: [0, 0, 1] };
      },
    );
    const spyFast = mkGround(
      () => 12,
      (from, to, r, h) => {
        sweepArgsFast.push({ from: { ...from }, to: { ...to }, r, h });
        return { pos: { ...to, h: 12 }, hitNormal: [0, 0, 1] };
      },
    );
    const probePos: RingPos = { ts0: 3, s: 12, u: 5000, h: 0 };
    const probeOpts = { circumferenceM: 4096, widthM: 1000, waterLevelM: 0 };
    expect(canStandExactly(spyFast, probePos, probeOpts)).toBe(
      simStandsExactly(spySim, probePos, probeOpts),
    );
    expect(sweepArgsFast).toEqual(sweepArgsSim);

    const cases: Array<{
      readonly label: string;
      readonly ground: Ground;
      readonly target: RingPos;
      readonly opts: Parameters<typeof canStandExactly>[2];
      readonly expected: boolean;
    }> = [
      {
        label: 'flat dry ground',
        ground: mkGround(
          () => 10,
          (_f, to) => ({ pos: { ...to, h: 10 }, hitNormal: [0, 0, 1] }),
        ),
        target: { ts0: 0, s: 10, u: 0, h: 0 },
        opts: { circumferenceM: 4096, widthM: 2000, waterLevelM: 0 },
        expected: true,
      },
      {
        label: 'exact sea level rejected',
        ground: mkGround(
          () => 0,
          (_f, to) => ({ pos: { ...to, h: 0 }, hitNormal: [0, 0, 1] }),
        ),
        target: { ts0: 0, s: 10, u: 0, h: 0 },
        opts: { circumferenceM: 4096, widthM: 2000, waterLevelM: 0 },
        expected: false,
      },
      {
        label: 'submerged ground rejected',
        ground: mkGround(
          () => -5,
          (_f, to) => ({ pos: { ...to, h: -5 }, hitNormal: [0, 0, 1] }),
        ),
        target: { ts0: 0, s: 10, u: 0, h: 0 },
        opts: { circumferenceM: 4096, widthM: 2000, waterLevelM: 0 },
        expected: false,
      },
      {
        label: 'slope just under 45 deg accepted',
        ground: mkGround(
          (ts0, s) => 20 + (ts0 * 64 + s) * 0.99,
          (_f, to) => ({ pos: { ...to, h: 20 }, hitNormal: [0, 0, 1] }),
        ),
        target: { ts0: 1, s: 10, u: 0, h: 0 },
        opts: { circumferenceM: 4096, widthM: 2000, waterLevelM: 0 },
        expected: true,
      },
      {
        label: 'slope over 45 deg rejected',
        ground: mkGround(
          (ts0, s) => 20 + (ts0 * 64 + s) * 1.05,
          (_f, to) => ({ pos: { ...to, h: 20 }, hitNormal: [0, 0, 1] }),
        ),
        target: { ts0: 1, s: 10, u: 0, h: 0 },
        opts: { circumferenceM: 4096, widthM: 2000, waterLevelM: 0 },
        expected: false,
      },
      {
        label: 'steep overhang hitNormal rejected',
        ground: mkGround(
          () => 25,
          (_f, to) => ({ pos: { ...to, h: 25 }, hitNormal: [0.9, 0, 0.435] }),
        ),
        target: { ts0: 0, s: 8, u: 0, h: 0 },
        opts: { circumferenceM: 4096, widthM: 2000, waterLevelM: 0 },
        expected: false,
      },
      {
        label: 'zero-length hitNormal rejected',
        ground: mkGround(
          () => 25,
          (_f, to) => ({ pos: { ...to, h: 25 }, hitNormal: [0, 0, 0] }),
        ),
        target: { ts0: 0, s: 8, u: 0, h: 0 },
        opts: { circumferenceM: 4096, widthM: 2000, waterLevelM: 0 },
        expected: false,
      },
      {
        label: 'sweep hit below waterLevelM rejected',
        ground: mkGround(
          () => 25,
          (_f, to) => ({ pos: { ...to, h: -0.2 }, hitNormal: [0, 0, 1] }),
        ),
        target: { ts0: 0, s: 8, u: 0, h: 0 },
        opts: { circumferenceM: 4096, widthM: 2000, waterLevelM: 0 },
        expected: false,
      },
      {
        label: 'sweep without hitNormal rejected even at the sampled height',
        ground: mkGround(
          () => 15,
          (_f, to) => ({ pos: { ...to, h: 15 } }),
        ),
        target: { ts0: 0, s: 8, u: 0, h: 0 },
        opts: { circumferenceM: 4096, widthM: 2000, waterLevelM: 0 },
        expected: false,
      },
      {
        label: 'throwing heightAt rejected',
        ground: mkGround(
          () => {
            throw new Error('boom');
          },
          (_f, to) => ({ pos: to }),
        ),
        target: { ts0: 0, s: 8, u: 0, h: 0 },
        opts: { circumferenceM: 4096, widthM: 2000, waterLevelM: 0 },
        expected: false,
      },
      {
        label: 'throwing sweepCapsule rejected',
        ground: mkGround(
          () => 15,
          () => {
            throw new Error('sweep boom');
          },
        ),
        target: { ts0: 0, s: 8, u: 0, h: 0 },
        opts: { circumferenceM: 4096, widthM: 2000, waterLevelM: 0 },
        expected: false,
      },
      {
        label: 'seam wrap across s=0 with non-integer ts0',
        ground: mkGround(
          () => 18,
          (_f, to) => ({ pos: { ...to, h: 18 }, hitNormal: [0, 0, 1] }),
        ),
        target: { ts0: -0.5, s: -0.25, u: 0, h: 0 },
        opts: { circumferenceM: 4096, widthM: 2000, waterLevelM: 0 },
        expected: true,
      },
      {
        label: 'no circumferenceM carry branch',
        ground: mkGround(
          () => 12,
          (_f, to) => ({ pos: { ...to, h: 12 }, hitNormal: [0, 0, 1] }),
        ),
        target: { ts0: 0, s: 64.5, u: 0, h: 0 },
        opts: { waterLevelM: 0 },
        expected: true,
      },
    ];

    for (const c of cases) {
      const fast = canStandExactly(c.ground, c.target, c.opts);
      const sim = simStandsExactly(c.ground, c.target, c.opts);
      expect(fast, `${c.label} vs sim`).toBe(sim);
      expect(fast, `${c.label} expected`).toBe(c.expected);
    }

    // Invalid ground returns false cleanly without throwing.
    expect(canStandExactly(null as unknown as Ground, { ts0: 0, s: 0, u: 0, h: 0 })).toBe(false);
  });

  it('short-circuits immediately on submerged ground instead of running a 16-ring fallback search', () => {
    let fastHeights = 0;
    let fastSweeps = 0;
    const fastGround: Ground = {
      heightAt: () => {
        fastHeights++;
        return -10;
      },
      sweepCapsule: (_f, to) => {
        fastSweeps++;
        return { pos: to };
      },
    };
    let simHeights = 0;
    const simGround: Ground = {
      heightAt: () => {
        simHeights++;
        return -10;
      },
      sweepCapsule: (_f, to) => ({ pos: to }),
    };
    const opts = { circumferenceM: 65_536, widthM: 4096, waterLevelM: 0 };
    const pos: RingPos = { ts0: 0, s: 12, u: 0, h: 0 };
    expect(canStandExactly(fastGround, pos, opts)).toBe(false);
    expect(simStandsExactly(simGround, pos, opts)).toBe(false);
    expect(fastHeights).toBe(1);
    expect(fastSweeps).toBe(0);
    expect(simHeights).toBeGreaterThan(50);
  });

  it('matches resolvePlacement across 200+ procedural terrain samples on ring classes and capped habitats', () => {
    const rings = [
      buildRing('amber-hollow', presets.small ?? {}).spec,
      buildRing('amber-hollow', presets.great ?? {}).spec,
      buildRing('amber-hollow', presets.bishop ?? {}).spec,
      buildRing('tavu-mirel', presets.tuned ?? {}).spec,
      buildRing('amber-hollow', { ...cylinderPresets.bandedCylinder, bands: undefined }).spec,
    ];
    let checked = 0;
    let accepted = 0;
    for (const spec of rings) {
      const ctx = ringContext(spec);
      const ground = groundFor(ctx);
      const opts = {
        circumferenceM: spec.circumferenceM,
        widthM: spec.widthM,
        waterLevelM: ctx.waterLevelM,
      };
      const chosen = openStartForRing(spec, fromAbsS(0, spec.circumferenceM, 0, 0));
      expect(canStandExactly(ground, { ...chosen.pos, h: 0 }, opts)).toBe(true);
      expect(simStandsExactly(ground, { ...chosen.pos, h: 0 }, opts)).toBe(true);
      checked++;
      accepted++;
      for (let i = 0; i < 48; i++) {
        const s = ((i * 733) % Math.min(spec.circumferenceM, 40_000)) - 200;
        const u = ((i % 7) - 3) * Math.min(spec.widthM * 0.14, 1800);
        const target = fromAbsS(s, spec.circumferenceM, u, 0);
        const fast = canStandExactly(ground, target, opts);
        const sim = simStandsExactly(ground, target, opts);
        expect(fast, `${spec.name}/${spec.ringClass} i=${i} s=${s} u=${u}`).toBe(sim);
        checked++;
        if (fast) accepted++;
      }
    }
    expect(checked).toBe(245);
    expect(accepted).toBeGreaterThanOrEqual(20);
    expect(accepted).toBeLessThan(checked);
  });
});

describe('gen0 start-view sideband pre-warm (#6618)', () => {
  beforeAll(() => {
    registerAllWorldGenerators();
  });

  it('intercepts __arcwardStartViewWarm without leaking to worldgen listeners and serves identical results', async () => {
    const scopeListeners = new Set<EventListener>();
    const posted: unknown[] = [];
    const innerSeen: unknown[] = [];

    const scope = {
      addEventListener(type: string, listener: EventListener) {
        if (type === 'message') scopeListeners.add(listener);
      },
      removeEventListener(type: string, listener: EventListener) {
        if (type === 'message') scopeListeners.delete(listener);
      },
      postMessage(msg: unknown) {
        posted.push(msg);
      },
    } as unknown as WorkerScope;

    const handle = withStartViewSidebandScope(scope, (wrappedScope) => {
      wrappedScope.addEventListener('message', (ev) => {
        innerSeen.push((ev as MessageEvent).data);
      });
      return { stop() {} };
    });

    const emit = (data: unknown): { stoppedImmediate: boolean } => {
      let stoppedImmediate = false;
      const ev = {
        data,
        stopImmediatePropagation() {
          stoppedImmediate = true;
        },
      };
      for (const fn of [...scopeListeners]) fn(ev as unknown as Event);
      return { stoppedImmediate };
    };

    const { spec } = buildRing('amber-hollow', {
      ...cylinderPresets.bandedCylinder,
      bands: undefined,
    });
    const warmReq: StartViewSidebandWarmRequest = { __arcwardStartViewWarm: true, spec };
    expect(emit(warmReq).stoppedImmediate).toBe(true);
    expect(emit({ __arcwardStartViewWarm: true }).stoppedImmediate).toBe(true);
    expect(innerSeen).toEqual([]);
    expect(posted).toEqual([]);

    // Non-sideband worldgen message still flows to inner listeners untouched.
    emit({ v: 1, type: 'ping' });
    expect(innerSeen).toEqual([{ v: 1, type: 'ping' }]);

    const from = fromAbsS(0, spec.circumferenceM, 0, 0);
    const req: StartViewSidebandRequest = {
      __arcwardStartView: true,
      id: 7,
      spec,
      from,
    };
    expect(emit(req).stoppedImmediate).toBe(true);
    await vi.waitFor(() => {
      expect(posted).toHaveLength(1);
    });
    const reply = posted[0] as StartViewSidebandResponse;
    expect(reply.__arcwardStartViewResult).toBe(true);
    expect(reply.id).toBe(7);
    expect(reply.ok).toBe(true);
    if (reply.ok) {
      expect(reply.view).toEqual(openStartForRing(spec, from));
    }

    // After stop(), warm & search messages are ignored cleanly.
    handle.stop();
    expect(scopeListeners.size).toBe(0);
    emit(warmReq);
    expect(posted).toHaveLength(1);
  });

  it('startBareRingView posts warm hint synchronously to gen0Host and tolerates postMessage errors', async () => {
    const { spec } = buildRing('amber-hollow', presets.small ?? {});
    const place = { pos: fromAbsS(0, spec.circumferenceM, 0, 0), look: [0, 0] as [number, number] };
    const sent: unknown[] = [];
    const host = {
      postMessage(msg: unknown) {
        sent.push(msg);
      },
      addEventListener() {},
      removeEventListener() {},
    } as unknown as Worker;

    const launch = startBareRingView({
      spec,
      place,
      hasExplicitLook: false,
      gen0Host: host,
      isCancelled: () => true,
      onPlace: () => {},
      onError: () => {},
    });
    // Warm hint must be posted synchronously before any await!
    expect(sent).toEqual([{ __arcwardStartViewWarm: true, spec }]);
    launch.cancel();
    await launch.done;

    const throwingHost = {
      postMessage() {
        throw new Error('closed');
      },
      addEventListener() {},
      removeEventListener() {},
    } as unknown as Worker;
    const launch2 = startBareRingView({
      spec,
      place,
      hasExplicitLook: false,
      gen0Host: throwingHost,
      isCancelled: () => true,
      onPlace: () => {},
      onError: () => {},
    });
    launch2.cancel();
    await launch2.done;
  });
});

describe('non-blocking boot.started & app.ringReady synchronization (#6618)', () => {
  let cleanupDom: (() => void) | undefined;

  afterEach(async () => {
    await vi.dynamicImportSettled();
    cleanupDom?.();
    cleanupDom = undefined;
    vi.restoreAllMocks();
  });

  it('resolves app.started and emits boot.started before a pending bare-ring gen0 search finishes, and resolves ringReady on reply', async () => {
    cleanupDom = installNodeDomStubs();
    const workers: FakeWorker[] = [];
    const factory: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      workers.push(w);
      // Register gen0 as a real host so startBareRingView routes via gen0 sideband.
      if (kind === 'worldgen' && index === 0) {
        return seedWorkerIfReady(w as unknown as Worker, true);
      }
      return w as unknown as Worker;
    };

    const eventSpy = vi.spyOn(obs, 'event');
    const app = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/', search: '', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });

    const gen0 = workers.find((w) => w.kind === 'worldgen' && w.index === 0) as FakeWorker;
    const simW = workers.find((w) => w.kind === 'sim') as FakeWorker;

    // Frame-0 warm hint arrives synchronously on gen0!
    expect(
      gen0.sent.some(
        (m) => (m as { __arcwardStartViewWarm?: unknown })?.__arcwardStartViewWarm === true,
      ),
    ).toBe(true);

    // app.started resolves BEFORE gen0 replies to __arcwardStartView!
    expect(await app.started).toBe(true);
    expect(eventSpy.mock.calls.some(([name]) => name === 'boot.started')).toBe(true);

    let ringReadyResolved = false;
    void app.ringReady?.then(() => {
      ringReadyResolved = true;
    });

    // Wait for start-view-client to post its sideband search request to gen0.
    await vi.waitFor(() => {
      expect(
        gen0.sent.some((m) => (m as { __arcwardStartView?: unknown })?.__arcwardStartView === true),
      ).toBe(true);
    });
    expect(ringReadyResolved).toBe(false);
    expect(simW.sent.some((m) => (m as { type?: string })?.type === 'setRing')).toBe(false);

    // Reply from gen0 -> sim receives setRing and app.ringReady resolves!
    const req = gen0.sent.find(
      (m) => (m as { __arcwardStartView?: unknown })?.__arcwardStartView === true,
    ) as StartViewSidebandRequest;
    const reply: StartViewSidebandResponse = {
      __arcwardStartViewResult: true,
      id: req.id,
      ok: true,
      view: { pos: { ts0: 2, s: 12, u: 5, h: 18 }, look: [0.4, 0.08], horizonRad: 0.02 },
    };
    gen0.dispatch('message', { data: reply });

    await app.ringReady;
    expect(ringReadyResolved).toBe(true);
    const setRings = simW.sent.filter(
      (m) => (m as { type?: string })?.type === 'setRing',
    ) as Array<{
      spawn: RingPos;
    }>;
    expect(setRings).toHaveLength(1);
    expect(setRings[0]?.spawn.ts0).toBe(2);

    app.stop();
  });

  it('does not post __arcwardStartViewWarm on sector links and resolves ringReady immediately', async () => {
    cleanupDom = installNodeDomStubs();
    const workers: FakeWorker[] = [];
    const factory: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      workers.push(w);
      if (kind === 'worldgen' && index === 0) {
        return seedWorkerIfReady(w as unknown as Worker, true);
      }
      return w as unknown as Worker;
    };

    const app = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/r/amber-hollow/basne-gen', search: '', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });

    const gen0 = workers.find((w) => w.kind === 'worldgen' && w.index === 0) as FakeWorker;
    expect(
      gen0.sent.some(
        (m) => (m as { __arcwardStartViewWarm?: unknown })?.__arcwardStartViewWarm === true,
      ),
    ).toBe(false);
    await app.ringReady;
    expect(await app.started).toBe(true);
    app.stop();
  });

  it('ignores late gen0 start-view replies after updateRing() hot-swap and resolves ringReady on stop()', async () => {
    cleanupDom = installNodeDomStubs();
    const workers: FakeWorker[] = [];
    const factory: WorkerFactory = (kind, index) => {
      const w = new FakeWorker(kind, index);
      workers.push(w);
      if (kind === 'worldgen' && index === 0) {
        return seedWorkerIfReady(w as unknown as Worker, true);
      }
      return w as unknown as Worker;
    };

    const app = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/r/amber-hollow', search: '?class=great', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });

    const gen0 = workers.find((w) => w.kind === 'worldgen' && w.index === 0) as FakeWorker;
    const simW = workers.find((w) => w.kind === 'sim') as FakeWorker;

    await vi.waitFor(() => {
      expect(
        gen0.sent.some((m) => (m as { __arcwardStartView?: unknown })?.__arcwardStartView === true),
      ).toBe(true);
    });
    const req = gen0.sent.find(
      (m) => (m as { __arcwardStartView?: unknown })?.__arcwardStartView === true,
    ) as StartViewSidebandRequest;

    const { spec: bishopSpec, corrected } = buildRing('amber-hollow', { ringClass: 'bishop' });
    const bishopSpawn = { ts0: 9, s: 4, u: 12, h: 0 };
    app.updateRing?.({
      spec: bishopSpec,
      address: { ring: 'amber-hollow', overrides: corrected, flags: [], t: 0.35 },
      spawn: bishopSpawn,
      look: [0.1, 0.05],
      timeS: timeForT(bishopSpec, bishopSpawn, 0.35),
      mode: 'walk',
      fromClass: 'great',
      toClass: 'bishop',
      keepView: true,
    });
    await app.ringReady;

    // Late stale reply from gen0 must never send a second setRing.
    gen0.dispatch('message', {
      data: {
        __arcwardStartViewResult: true,
        id: req.id,
        ok: true,
        view: { pos: { ts0: 1, s: 1, u: 0, h: 10 }, look: [0, 0], horizonRad: 0.01 },
      },
    });
    await new Promise((r) => setTimeout(r, 10));
    const setRings = simW.sent.filter(
      (m) => (m as { type?: string })?.type === 'setRing',
    ) as Array<{
      spec: { ringClass: string };
    }>;
    expect(setRings).toHaveLength(1);
    expect(setRings[0]?.spec.ringClass).toBe('bishop');
    app.stop();

    // Calling stop() while start-view is pending resolves ringReady without hanging.
    const app2 = startApp({
      canvas: makeFakeCanvas(),
      message: makeFakeMessage(),
      location: { pathname: '/', search: '', hash: '' },
      history: { state: null, replaceState: () => {} },
      workers: factory,
      hasWebGPU: true,
      sharedMemory: false,
      genWorkers: 1,
      telemetry: false,
      reload: null,
    });
    app2.stop();
    await app2.ringReady;
  });

  it('defers app-atlas-store loadAtlas and bench followPath until app.ringReady resolves', async () => {
    const { spec } = buildRing('amber-hollow', presets.small ?? {});
    const sent: unknown[] = [];
    let pathDoneHandler: (() => void) | undefined;
    let resolveRingReady!: () => void;
    const ringReady = new Promise<void>((r) => {
      resolveRingReady = r;
    });

    const stubApp = {
      spec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      hub: {
        ctx: { gpu: 'stub' },
        addSink: () => {},
        removeSink: () => {},
        flush: () => {},
      },
      started: Promise.resolve(true),
      ringReady,
      firstFrame: Promise.resolve(12),
      setQuality: () => {},
      sim: {
        on(type: string, fn: () => void) {
          if (type === 'pathDone') pathDoneHandler = fn;
          return () => {};
        },
        send(msg: unknown) {
          sent.push(msg);
          if ((msg as { type?: string })?.type === 'followPath') {
            queueMicrotask(() => pathDoneHandler?.());
          }
        },
      },
      render: undefined,
    } as unknown as App;

    // 1. app-atlas-store must wait for ringReady before posting loadAtlas.
    const detachAtlas = appAtlasStoreFlag.apply?.(stubApp);
    // 2. runBench must wait for ringReady before posting followPath even though started & firstFrame resolved.
    const scene: BenchSceneConfig = {
      id: 'stub-scene',
      address: '/r/amber-hollow',
      quality: 'low',
      durationS: 0.05,
      keyframes: [{ atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] }],
    };
    const bench = runBench(stubApp, scene, { settleMs: 0, firstFrameTimeoutMs: 500 });

    await new Promise((r) => setTimeout(r, 25));
    expect(sent).toEqual([]);

    resolveRingReady();
    await bench.promise;
    await vi.waitFor(() => {
      expect(sent.some((m) => (m as { type?: string })?.type === 'loadAtlas')).toBe(true);
      expect(sent.some((m) => (m as { type?: string })?.type === 'followPath')).toBe(true);
    });
    detachAtlas?.();
  });

  it('defers first-light, web-first-lap, and sector-link-landing until app.ringReady settles and reads placed lastView', async () => {
    const { spec } = buildRing('amber-hollow', presets.small ?? {});
    const placeholderPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    const placedPos: RingPos = { ts0: 7, s: 18, u: 14, h: 22 };
    let currentPos: RingPos = placeholderPos;
    let readCount = 0;
    const sent: unknown[] = [];
    let resolveRingReady!: () => void;
    const ringReady = new Promise<void>((r) => {
      resolveRingReady = r;
    });

    let livePose: { tick: number; pos: RingPos; look: readonly [number, number] } | null = null;
    let simViewListener: ((msg: unknown) => void) | null = null;
    const stubApp = {
      spec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      flags: ['first-light', 'first-lap'],
      started: Promise.resolve(true),
      ringReady,
      readCurrentView: () => {
        readCount++;
        return { pos: currentPos, look: [0.3, 0.05] as const, timeS: 1000, mode: 'walk' as const };
      },
      readLiveView: () => livePose,
      sim: {
        on(type: string, fn: (msg: unknown) => void) {
          if (type === 'view') simViewListener = fn;
          return () => {
            if (simViewListener === fn) simViewListener = null;
          };
        },
        send(msg: unknown) {
          sent.push(msg);
        },
      },
    } as unknown as App;

    const firstLapBoot = await import('../first-lap/boot.ts');
    const firstLapSpy = vi.spyOn(firstLapBoot, 'attachFirstLap').mockReturnValue({
      stop() {},
      setVisible() {},
    } as unknown as ReturnType<typeof firstLapBoot.attachFirstLap>);

    // Bare ring link: app-sector-link-landing stays a no-op (#6356).
    expect(appSectorLinkLandingFlag.apply?.(stubApp)).toBeUndefined();
    // Sector link: app-sector-link-landing waits for ringReady before running.
    const validSector = sectorOf(spec, fromAbsS(0, spec.circumferenceM, 0, 0)).sector;
    const sectorStub = {
      ...stubApp,
      address: { ring: 'amber-hollow', sector: validSector, overrides: {}, flags: [] },
    } as unknown as App;
    const detachSectorLanding = appSectorLinkLandingFlag.apply?.(sectorStub);
    expect(typeof detachSectorLanding).toBe('function');

    const detachFirstLight = firstLightFlag.apply?.(stubApp);
    const detachFirstLap = webFirstLapFlag.apply?.(stubApp);

    // None of these flags may read the stale s=0 placeholder or send sim messages while ringReady is pending.
    await new Promise((r) => setTimeout(r, 25));
    expect(readCount).toBe(0);
    expect(firstLapSpy).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    detachSectorLanding?.();

    // Once startBareRingView -> sendRing updates lastView and resolves ringReady, both mount.
    // First Light waits for the first grounded sim 'view' before emitting arrival teleport (#6641).
    currentPos = placedPos;
    resolveRingReady();

    await vi.waitFor(() => {
      expect(readCount).toBeGreaterThanOrEqual(1);
      expect(firstLapSpy).toHaveBeenCalledTimes(1);
      expect(simViewListener).not.toBeNull();
    });
    expect(sent.some((m) => (m as { type?: string })?.type === 'teleport')).toBe(false);
    livePose = { tick: 1, pos: placedPos, look: [0.3, 0.05] };
    (simViewListener as ((msg: unknown) => void) | null)?.({
      pos: placedPos,
      look: [0.3, 0.05],
      mode: 'walk',
    });
    const teleport = sent.find((m) => (m as { type?: string })?.type === 'teleport') as {
      pos: RingPos;
    };
    expect(teleport?.pos).toEqual(placedPos);

    detachFirstLight?.();
    detachFirstLap?.();
  });

  it('skips first-light arrival teleport when user keydown occurs before mount completes (#6618)', async () => {
    const keyListeners = new Set<(e: Event) => void>();
    const prevWin = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, 'window', {
      value: {
        addEventListener(type: string, fn: () => void) {
          if (type === 'keydown') keyListeners.add(fn);
        },
        removeEventListener(type: string, fn: () => void) {
          if (type === 'keydown') keyListeners.delete(fn);
        },
      },
      configurable: true,
    });
    try {
      const { spec } = buildRing('amber-hollow', presets.small ?? {});
      const sent: unknown[] = [];
      let resolveRingReady!: () => void;
      const ringReady = new Promise<void>((r) => {
        resolveRingReady = r;
      });
      const stubApp = {
        spec,
        address: { ring: 'amber-hollow', overrides: {}, flags: [] },
        flags: ['first-light'],
        started: Promise.resolve(true),
        ringReady,
        readCurrentView: () => ({
          pos: { ts0: 2, s: 12, u: 5, h: 18 },
          look: [0.3, 0.05] as const,
          timeS: 1000,
          mode: 'walk' as const,
        }),
        readLiveView: () => null,
        sim: {
          on: () => () => {},
          send(msg: unknown) {
            sent.push(msg);
          },
        },
      } as unknown as App;

      const detach = firstLightFlag.apply?.(stubApp);
      // Simulate player pressing KeyW while ringReady / lazy mount is pending.
      expect(keyListeners.size).toBe(1);
      for (const fn of [...keyListeners]) fn(new Event('keydown'));
      expect(keyListeners.size).toBe(0);

      resolveRingReady();
      await vi.dynamicImportSettled();
      await new Promise((r) => setTimeout(r, 25));

      expect(sent.some((m) => (m as { type?: string })?.type === 'teleport')).toBe(false);
      expect(sent.some((m) => (m as { type?: string })?.type === 'setTime')).toBe(false);
      detach?.();
    } finally {
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true });
    }
  });
});
