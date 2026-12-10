import {
  type ObsPortMessage,
  type ObsRecord,
  PROTOCOL_VERSION,
  type RenderPass,
  type RingSpec,
  type WorkerScope,
} from '@arcward/core';
import { flushObs, initObs, stopObs } from '@arcward/obs';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from './debug/ring.ts';
import { Renderer } from './frame/renderer.ts';
import { RENDER_DYNRES_EVENT, RENDER_TIER_HEAVY_EVENT, ResolvePass } from './resolve/pass.ts';
import {
  startRenderWorker,
  wireResolveTierTelemetry,
  wireTerrainGroundSamplers,
} from './worker.ts';

function makeFakeScope() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const posted: unknown[] = [];
  const scope = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn);
    },
    postMessage(msg: unknown) {
      posted.push(msg);
    },
    dispatch(type: string, ev: unknown) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
    posted,
  };
  return scope;
}

describe('startRenderWorker lifecycle and double-init guards (#724)', () => {
  it('ignores duplicate init while start() is pending, removes message listener on stop(), and suppresses post-stop hooks/fatal', async () => {
    const scope = makeFakeScope();
    let onInitCalls = 0;
    let onRingCalls = 0;

    const handle = startRenderWorker(scope as unknown as WorkerScope, {
      onInit() {
        onInitCalls++;
      },
      onRing() {
        onRingCalls++;
      },
    });
    expect(scope.listenerCount('message')).toBe(1);

    const snapCh = new MessageChannel();
    const obsCh = new MessageChannel();
    const initMsg = {
      v: PROTOCOL_VERSION,
      type: 'init',
      canvas: {} as OffscreenCanvas,
      quality: 'low',
      flags: [],
      dpr: 1,
      snapshots: { input: null, view: null },
      worldgen: [],
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    };

    // Two back-to-back init messages before r.start() resolves must only run init() once.
    scope.dispatch('message', { data: initMsg });
    scope.dispatch('message', { data: initMsg });
    expect(onInitCalls).toBe(1);

    // Stopping while init() is in flight removes message listener and suppresses fatal/onRing.
    handle.stop();
    expect(scope.listenerCount('message')).toBe(0);

    // Let async r.start() rejection settle (no WebGPU in Node): must not post fatal after stop().
    await new Promise((r) => setTimeout(r, 20));
    expect(scope.posted.some((m) => (m as { type?: string }).type === 'fatal')).toBe(false);

    scope.dispatch('message', { data: { v: PROTOCOL_VERSION, type: 'setRing', spec: {} } });
    expect(onRingCalls).toBe(0);

    snapCh.port1.close();
    snapCh.port2.close();
    obsCh.port1.close();
    obsCh.port2.close();
  });

  it('destroys renderer, closes snapshotPort, detaches listeners, and ignores post-fatal messages when start() fails (#926)', async () => {
    const scope = makeFakeScope();
    let onRingCalls = 0;
    const destroySpy = vi.spyOn(Renderer.prototype, 'destroy');
    const startSpy = vi
      .spyOn(Renderer.prototype, 'start')
      .mockRejectedValueOnce(new Error('GPU start exploded'));

    let portListeners = 0;
    let portClosed = false;
    const fakeSnapPort = {
      addEventListener() {
        portListeners++;
      },
      removeEventListener() {
        portListeners--;
      },
      start() {},
      close() {
        portClosed = true;
      },
    } as unknown as MessagePort;
    const obsCh = new MessageChannel();

    try {
      const handle = startRenderWorker(scope as unknown as WorkerScope, {
        onRing() {
          onRingCalls++;
        },
      });

      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'low',
          flags: [],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: fakeSnapPort,
          obs: obsCh.port2,
        },
      });
      // Queue an early message while start() is pending.
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'resize', width: 320, height: 180, dpr: 1 },
      });

      await new Promise((r) => setTimeout(r, 20));

      expect(destroySpy).toHaveBeenCalledTimes(1);
      expect(portListeners).toBe(0);
      expect(portClosed).toBe(true);
      expect(scope.listenerCount('message')).toBe(0);
      expect(scope.posted).toEqual([
        { v: PROTOCOL_VERSION, type: 'fatal', reason: 'GPU start exploded' },
      ]);

      // Post-fatal messages must be ignored without invoking onRing or buffering into early.
      scope.dispatch('message', { data: { v: PROTOCOL_VERSION, type: 'setRing', spec: {} } });
      expect(onRingCalls).toBe(0);
      expect(handle.renderer).toBeNull();
      handle.stop();
    } finally {
      startSpy.mockRestore();
      destroySpy.mockRestore();
      obsCh.port1.close();
      obsCh.port2.close();
    }
  });

  it('catches pre-start init failures (e.g. view.listen throw) without unhandled rejections and posts fatal (#926)', async () => {
    const scope = makeFakeScope();
    let portClosed = false;
    const brokenSnapPort = {
      addEventListener() {
        throw new Error('snapshot port detached');
      },
      removeEventListener() {},
      start() {},
      close() {
        portClosed = true;
      },
    } as unknown as MessagePort;
    const obsCh = new MessageChannel();

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const handle = startRenderWorker(scope as unknown as WorkerScope);
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'low',
          flags: [],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: brokenSnapPort,
          obs: obsCh.port2,
        },
      });

      await new Promise((r) => setTimeout(r, 20));

      expect(unhandled).toEqual([]);
      expect(portClosed).toBe(true);
      expect(scope.listenerCount('message')).toBe(0);
      expect(scope.posted).toEqual([
        { v: PROTOCOL_VERSION, type: 'fatal', reason: 'snapshot port detached' },
      ]);
      handle.stop();
    } finally {
      process.off('unhandledRejection', onUnhandled);
      obsCh.port1.close();
      obsCh.port2.close();
    }
  });

  it('closes transferred snapshotPort if hooks.onInit calls stop() synchronously (#926)', async () => {
    const scope = makeFakeScope();
    let portClosed = false;
    let listened = false;
    const fakeSnapPort = {
      addEventListener() {
        listened = true;
      },
      removeEventListener() {},
      start() {},
      close() {
        portClosed = true;
      },
    } as unknown as MessagePort;
    const obsCh = new MessageChannel();

    try {
      let handle!: ReturnType<typeof startRenderWorker>;
      handle = startRenderWorker(scope as unknown as WorkerScope, {
        onInit() {
          handle.stop();
        },
      });
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'low',
          flags: [],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: fakeSnapPort,
          obs: obsCh.port2,
        },
      });

      await new Promise((r) => setTimeout(r, 20));

      expect(listened).toBe(false);
      expect(portClosed).toBe(true);
      expect(scope.listenerCount('message')).toBe(0);
      expect(scope.posted).toEqual([]);
    } finally {
      obsCh.port1.close();
      obsCh.port2.close();
    }
  });

  it('isolates throwing destroy()/stopViewListen() during init failure and stop() (#1907)', async () => {
    const scope = makeFakeScope();
    const startSpy = vi
      .spyOn(Renderer.prototype, 'start')
      .mockRejectedValueOnce(new Error('adapter lost'));
    const destroySpy = vi.spyOn(Renderer.prototype, 'destroy').mockImplementation(() => {
      throw new Error('destroy boom');
    });

    let portClosed = false;
    const fakeSnapPort = {
      addEventListener() {},
      removeEventListener() {
        throw new Error('removeListener boom');
      },
      start() {},
      close() {
        portClosed = true;
      },
    } as unknown as MessagePort;
    const obsCh = new MessageChannel();

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const handle = startRenderWorker(scope as unknown as WorkerScope);
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'low',
          flags: [],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: fakeSnapPort,
          obs: obsCh.port2,
        },
      });

      await new Promise((r) => setTimeout(r, 20));

      expect(unhandled).toEqual([]);
      expect(destroySpy).toHaveBeenCalledTimes(1);
      expect(portClosed).toBe(true);
      expect(scope.listenerCount('message')).toBe(0);
      expect(scope.posted).toEqual([
        { v: PROTOCOL_VERSION, type: 'fatal', reason: 'adapter lost' },
      ]);
      expect(() => handle.stop()).not.toThrow();
    } finally {
      process.off('unhandledRejection', onUnhandled);
      startSpy.mockRestore();
      destroySpy.mockRestore();
      obsCh.port1.close();
      obsCh.port2.close();
    }
  });

  it('isolates apply() throws during early drain, coalesces early state, slices captureFrame subarrays & guards tick() post-stop (#1907)', async () => {
    const rafQueue: Array<(t: number) => void> = [];
    const posted: Array<{ msg: unknown; transfer?: unknown[] }> = [];
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const scope = {
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
      postMessage(msg: unknown, transfer?: unknown[]) {
        posted.push({ msg, transfer });
      },
      requestAnimationFrame(cb: (t: number) => void) {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame() {},
      dispatch(type: string, ev: unknown) {
        for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
      },
    };

    const resizeCalls: Array<[number, number, number]> = [];
    const frameTimes: number[] = [];
    let stopOnNextFrame = false;
    let handle!: ReturnType<typeof startRenderWorker>;

    const startSpy = vi.spyOn(Renderer.prototype, 'start').mockResolvedValueOnce({
      info: { vendor: 'test', architecture: '', device: '', description: '' },
      features: [],
    } as never);
    const resizeSpy = vi
      .spyOn(Renderer.prototype, 'resize')
      .mockImplementation((w: number, h: number, dpr: number) => {
        resizeCalls.push([w, h, dpr]);
      });
    const setQualitySpy = vi.spyOn(Renderer.prototype, 'setQuality').mockImplementation(() => {
      throw new Error('bad quality');
    });
    const setRingSpy = vi.spyOn(Renderer.prototype, 'setRing').mockImplementation(() => {});
    const frameSpy = vi.spyOn(Renderer.prototype, 'frame').mockImplementation((t?: number) => {
      if (t !== undefined) frameTimes.push(t);
      if (stopOnNextFrame) handle.stop();
    });
    const captureSpy = vi
      .spyOn(Renderer.prototype, 'captureOneShot')
      .mockImplementationOnce(() => {
        throw new Error('sync capture fail');
      })
      .mockResolvedValueOnce({
        width: 1,
        height: 1,
        rgba: new Uint8Array(new Uint8Array([9, 9, 10, 20, 30, 255, 8, 8]).buffer, 2, 4),
      });
    const destroySpy = vi.spyOn(Renderer.prototype, 'destroy').mockImplementation(() => {});

    const snapCh = new MessageChannel();
    const obsCh = new MessageChannel();

    try {
      handle = startRenderWorker(scope as unknown as WorkerScope);
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'low',
          flags: [],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: snapCh.port2,
          obs: obsCh.port2,
        },
      });

      // Queue early messages: repeated resize (should coalesce), stale repairs before setRing,
      // throwing setQuality (must NOT abort remaining early drain or scheduleFrame), and sync-throwing captureFrame.
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'resize', width: 100, height: 100, dpr: 1 },
      });
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'resize', width: 640, height: 360, dpr: 2 },
      });
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'setArtificialRepairs', repairedMask: 0xff },
      });
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'setRing', spec: {} },
      });
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'setQuality', quality: 'high' },
      });
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'captureFrame', id: 'cap-sync' },
      });

      await new Promise((r) => setTimeout(r, 20));

      expect(resizeCalls).toEqual([[640, 360, 2]]);
      expect(setRingSpy).toHaveBeenCalledTimes(1);
      expect(setQualitySpy).toHaveBeenCalledTimes(1);
      expect(handle.renderer?.uniforms.artificialRepairs).toBe(0);
      expect(rafQueue.length).toBe(1);
      expect(
        posted.some(
          (p) =>
            (p.msg as { type?: string; id?: string; error?: string }).type === 'capturedFrame' &&
            (p.msg as { id?: string }).id === 'cap-sync' &&
            (p.msg as { error?: string }).error === 'sync capture fail',
        ),
      ).toBe(true);

      // Subarray rgba in captureFrame must slice before transferring ArrayBuffer.
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'captureFrame', id: 'cap-sub' },
      });
      await new Promise((r) => setTimeout(r, 20));
      const subReply = posted.find((p) => (p.msg as { id?: string }).id === 'cap-sub');
      expect(subReply).toBeDefined();
      if (!subReply) throw new Error('expected cap-sub reply');
      const subBuf = (subReply.msg as { rgba: ArrayBuffer }).rgba;
      expect(subBuf.byteLength).toBe(4);
      expect([...new Uint8Array(subBuf)]).toEqual([10, 20, 30, 255]);

      // Non-finite RAF timestamp is replaced with finite performance.now().
      const cb1 = rafQueue.shift() as (t: number) => void;
      cb1(Number.NaN);
      expect(frameTimes.length).toBe(1);
      expect(Number.isFinite(frameTimes[0])).toBe(true);
      expect(rafQueue.length).toBe(1);

      // Synchronous stop() inside renderer.frame() must NOT throw on renderer.firstFrameMs or schedule next frame.
      stopOnNextFrame = true;
      const cb2 = rafQueue.shift() as (t: number) => void;
      expect(() => cb2(32)).not.toThrow();
      expect(handle.renderer).toBeNull();
      expect(rafQueue.length).toBe(0);
    } finally {
      startSpy.mockRestore();
      resizeSpy.mockRestore();
      setQualitySpy.mockRestore();
      setRingSpy.mockRestore();
      frameSpy.mockRestore();
      captureSpy.mockRestore();
      destroySpy.mockRestore();
      snapCh.port1.close();
      snapCh.port2.close();
      obsCh.port1.close();
      obsCh.port2.close();
    }
  });

  it('wires HeroLandmarksPass.setGroundSampler to TerrainPass.sampleResidentHeight when both exist (#3153)', () => {
    const ring = debugRing();
    let injected: ((r: RingSpec, ts0: number, s: number, u: number) => number | null) | null = null;
    const terrainMock = {
      name: 'terrain',
      sampleResidentHeight: vi.fn((ts0: number, s: number, u: number) =>
        ts0 === 2 ? 142.5 + s + u : null,
      ),
    };
    const heroMock = {
      name: 'hero-landmarks',
      setGroundSampler: vi.fn(
        (fn: ((r: RingSpec, ts0: number, s: number, u: number) => number | null) | null) => {
          injected = fn;
        },
      ),
    };

    // Standalone HeroLandmarksPass without TerrainPass leaves its default sampler untouched.
    wireTerrainGroundSamplers([heroMock as unknown as RenderPass]);
    expect(heroMock.setGroundSampler).not.toHaveBeenCalled();

    // When both passes are mounted, HeroLandmarksPass delegates directly to TerrainPass.sampleResidentHeight.
    wireTerrainGroundSamplers([
      terrainMock as unknown as RenderPass,
      heroMock as unknown as RenderPass,
    ]);
    expect(heroMock.setGroundSampler).toHaveBeenCalledTimes(1);
    expect(injected).not.toBeNull();
    if (!injected) throw new Error('expected wired ground sampler');
    const fn = injected as (r: RingSpec, ts0: number, s: number, u: number) => number | null;
    expect(fn(ring, 2, 10, 5)).toBe(157.5);
    expect(fn(ring, 99, 10, 5)).toBeNull();
    expect(terrainMock.sampleResidentHeight).toHaveBeenCalledWith(2, 10, 5);
    expect(terrainMock.sampleResidentHeight).toHaveBeenCalledWith(99, 10, 5);
  });

  it('guards nullish/prototype hooks, non-array passes, malformed init flags/snapshots, queued captureFrame on fatal, and throwing rAF', async () => {
    // Non-array passes and throwing setGroundSampler do not throw.
    expect(() => wireTerrainGroundSamplers(null as unknown as RenderPass[])).not.toThrow();
    expect(() =>
      wireTerrainGroundSamplers([
        { name: 'terrain', sampleResidentHeight: () => 0 } as unknown as RenderPass,
        {
          name: 'hero-landmarks',
          setGroundSampler() {
            throw new Error('hook boom');
          },
        } as unknown as RenderPass,
      ]),
    ).not.toThrow();

    // Prototype-inherited hooks are ignored; nullish hooks & nullish events do not throw.
    let protoCalled = 0;
    const protoHooks = Object.create({
      onInit() {
        protoCalled++;
      },
      onRing() {
        protoCalled++;
      },
      onPasses() {
        protoCalled++;
      },
    });
    const scope = makeFakeScope();
    const startSpy = vi
      .spyOn(Renderer.prototype, 'start')
      .mockRejectedValueOnce(new Error('device unavailable'));
    const destroySpy = vi.spyOn(Renderer.prototype, 'destroy').mockImplementation(() => {});
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    try {
      const handle = startRenderWorker(scope as unknown as WorkerScope, protoHooks);
      expect(() => scope.dispatch('message', null)).not.toThrow();
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'low',
          flags: null,
          dpr: 1,
          snapshots: null,
          worldgen: [],
          snapshotPort: snapCh.port2,
          obs: obsCh.port2,
        },
      });
      // Queue an early captureFrame before start() rejects: must receive error reply instead of hanging.
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'captureFrame', id: 'cap-fatal', scale: Number.NaN },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(protoCalled).toBe(0);
      expect(scope.posted).toEqual([
        {
          v: PROTOCOL_VERSION,
          type: 'capturedFrame',
          id: 'cap-fatal',
          width: 0,
          height: 0,
          rgba: null,
          error: 'device unavailable',
        },
        { v: PROTOCOL_VERSION, type: 'fatal', reason: 'device unavailable' },
      ]);
      handle.stop();

      // Null hooks + throwing rAF falls back cleanly to unref'd setTimeout and filters non-finite captureFrame args.
      const capturedOpts: Array<{ scale?: number; maxDim?: number }> = [];
      const rafScope = {
        ...makeFakeScope(),
        requestAnimationFrame() {
          throw new Error('rAF unavailable');
        },
      };
      startSpy.mockResolvedValueOnce({
        info: { vendor: 'test', architecture: '', device: '', description: '' },
        features: [],
      } as never);
      const capSpy = vi
        .spyOn(Renderer.prototype, 'captureOneShot')
        .mockImplementation(async (opts) => {
          capturedOpts.push(opts ?? {});
          return { width: 1, height: 1, rgba: new Uint8Array([1, 2, 3, 255]) };
        });
      const frameSpy = vi.spyOn(Renderer.prototype, 'frame').mockImplementation(() => {});
      const obsCh2 = new MessageChannel();
      const snapCh2 = new MessageChannel();
      try {
        const h2 = startRenderWorker(
          rafScope as unknown as WorkerScope,
          null as unknown as Parameters<typeof startRenderWorker>[1],
        );
        rafScope.dispatch('message', {
          data: {
            v: PROTOCOL_VERSION,
            type: 'init',
            canvas: {} as OffscreenCanvas,
            quality: 'low',
            flags: ['debug-grid', 42],
            dpr: 1,
            snapshots: { input: null, view: null },
            worldgen: [],
            snapshotPort: snapCh2.port2,
            obs: obsCh2.port2,
          },
        });
        await new Promise((r) => setTimeout(r, 25));
        rafScope.dispatch('message', {
          data: {
            v: PROTOCOL_VERSION,
            type: 'captureFrame',
            id: 'cap-san',
            scale: Number.NaN,
            maxDim: -5,
          },
        });
        await new Promise((r) => setTimeout(r, 10));
        expect(capturedOpts).toEqual([{}]);
        h2.stop();
      } finally {
        capSpy.mockRestore();
        frameSpy.mockRestore();
        obsCh2.port1.close();
        obsCh2.port2.close();
        snapCh2.port1.close();
        snapCh2.port2.close();
      }
    } finally {
      startSpy.mockRestore();
      destroySpy.mockRestore();
      obsCh.port1.close();
      obsCh.port2.close();
      snapCh.port1.close();
      snapCh.port2.close();
    }
  });

  it('wires ResolvePass tier-heavy hook to flush render.dynres and render.tier-heavy events over obs port (#4573)', async () => {
    const ch = new MessageChannel();
    const received: ObsRecord[] = [];
    let resolveBarrier: (() => void) | undefined;
    ch.port2.onmessage = (ev: MessageEvent<ObsPortMessage | { __barrier?: boolean }>) => {
      if (ev.data && typeof ev.data === 'object' && '__barrier' in ev.data) {
        resolveBarrier?.();
        return;
      }
      if (ev.data && typeof ev.data === 'object' && 'records' in ev.data) {
        received.push(...ev.data.records);
      }
    };
    initObs({ thread: 'render', port: ch.port1, dev: false });
    try {
      const resolvePass = new ResolvePass();
      wireResolveTierTelemetry([resolvePass as unknown as RenderPass], () => flushObs());
      // Drive hero dynres over budget (20 ms > 12 ms) through 5 steps to floor (0.75) + 2 floor checks.
      for (let f = 0; f < 220; f++) {
        resolvePass.frameHooks.gpuSample(20);
        resolvePass.frameHooks.internalScale('hero', 16.7);
      }
      // Flush any trailing barrier over the same MessagePort to observe delivery without sleeps.
      await new Promise<void>((resolve) => {
        resolveBarrier = resolve;
        ch.port1.postMessage({ __barrier: true });
      });

      const dynresEvents = received.filter((r) => r.k === 'event' && r.n === RENDER_DYNRES_EVENT);
      const heavyEvents = received.filter(
        (r) => r.k === 'event' && r.n === RENDER_TIER_HEAVY_EVENT,
      );
      expect(dynresEvents).toHaveLength(5);
      expect(heavyEvents).toHaveLength(1);
      expect(heavyEvents[0]).toMatchObject({
        k: 'event',
        n: 'render.tier-heavy',
        th: 'render',
        d: {
          tier: 'hero',
          scale: 0.75,
          gpuMs: 20,
          budgetMs: 12,
          usesGpuTime: true,
          streak: 2,
        },
      });
    } finally {
      stopObs();
      ch.port1.close();
      ch.port2.close();
    }
  });
});
