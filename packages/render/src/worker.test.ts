import {
  FRAME_BUDGET_MS,
  type ObsPortMessage,
  type ObsRecord,
  PROTOCOL_VERSION,
  type RenderPass,
  type RingSpec,
  type WorkerScope,
} from '@arcward/core';
import { flushObs, initObs, obs, stopObs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from './debug/ring.ts';
import { NoWebGpuError } from './device/device.ts';
import { FramePacingController, PACING_METRIC_EVENT } from './frame/pacing.ts';
import { Renderer } from './frame/renderer.ts';
import { RENDER_DYNRES_EVENT, RENDER_TIER_HEAVY_EVENT, ResolvePass } from './resolve/pass.ts';
import {
  baseGpuBudgetForQuality,
  startRenderWorker,
  wireResolvePacing,
  wireResolveTierTelemetry,
  wireTerrainGroundSamplers,
} from './worker.ts';

function makeFakeScope() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const posted: unknown[] = [];
  const transfers: unknown[][] = [];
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
      posted.push(msg);
      if (transfer) transfers.push(transfer);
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
    transfers,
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
    const errors = vi.spyOn(obs, 'error');
    const destroySpy = vi.spyOn(Renderer.prototype, 'destroy');
    const startSpy = vi
      .spyOn(Renderer.prototype, 'start')
      .mockRejectedValueOnce(new NoWebGpuError('GPU start exploded'));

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

      expect(errors).toHaveBeenCalledWith('GPU setup failed', { kind: 'render.fatal' });
      errors.mockRestore();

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
    expect(wireTerrainGroundSamplers([heroMock as unknown as RenderPass])).toBe(false);
    expect(heroMock.setGroundSampler).not.toHaveBeenCalled();

    // When both passes are mounted, HeroLandmarksPass delegates directly to TerrainPass.sampleResidentHeight.
    expect(
      wireTerrainGroundSamplers([
        terrainMock as unknown as RenderPass,
        heroMock as unknown as RenderPass,
      ]),
    ).toBe(true);
    expect(heroMock.setGroundSampler).toHaveBeenCalledTimes(1);
    expect(injected).not.toBeNull();
    if (!injected) throw new Error('expected wired ground sampler');
    const fn = injected as (r: RingSpec, ts0: number, s: number, u: number) => number | null;
    expect(fn(ring, 2, 10, 5)).toBe(157.5);
    expect(fn(ring, 99, 10, 5)).toBeNull();
    terrainMock.sampleResidentHeight.mockReturnValueOnce(Number.NaN);
    expect(fn(ring, 2, 10, 5)).toBeNull();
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
      onView() {
        protoCalled++;
      },
      onStop() {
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

  it.each([
    { gpuMs: 18, steps: 5, streak: 2 },
    { gpuMs: 20, steps: 1, streak: 1 },
  ])('flushes dynres and tier-heavy at $gpuMs ms', async ({ gpuMs, steps, streak }) => {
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
      // Allow only the expected steps and confirmation windows, plus setup frames.
      for (let f = 0; f < (steps + streak) * 30 + 10; f++) {
        resolvePass.frameHooks.gpuSample(gpuMs);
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
      expect(dynresEvents).toHaveLength(steps);
      expect(heavyEvents).toHaveLength(1);
      expect(heavyEvents[0]).toMatchObject({
        k: 'event',
        n: 'render.tier-heavy',
        th: 'render',
        d: {
          tier: 'hero',
          scale: 0.75,
          gpuMs,
          budgetMs: 12,
          usesGpuTime: true,
          streak,
        },
      });
    } finally {
      stopObs();
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('wires 120 Hz FramePacingController into startRenderWorker rAF loop, obs render.pacing events, and ResolvePass GPU budget (#4574)', async () => {
    expect(baseGpuBudgetForQuality('high')).toBe(FRAME_BUDGET_MS.gpuHero);
    expect(baseGpuBudgetForQuality('low')).toBe(FRAME_BUDGET_MS.gpu);

    const resolvePass = new ResolvePass();
    const pacingChanges: number[] = [];
    const pacingCheck = new FramePacingController({
      tierGpuBudgetMs: FRAME_BUDGET_MS.gpuHero,
      onRateChange: (c) => {
        resolvePass.setGpuBudgetMs(c.gpuBudgetMs);
        pacingChanges.push(c.gpuBudgetMs);
      },
    });
    expect(wireResolvePacing([resolvePass as unknown as RenderPass], pacingCheck)).toBe(
      resolvePass,
    );
    expect(wireResolvePacing([], pacingCheck)).toBeNull();
    resolvePass.frameHooks.internalScale('hero', 8.333);
    expect(resolvePass.dynamicResolution?.budgetMs).toBe(12);

    // Feed 120 Hz rAFs with 6 ms GPU + 2 ms CPU = 8 ms (> 85% * 8.33 ms = 7.08 ms):
    // learned-refresh tightens ResolvePass to 6.5 ms, then over-budget restores 12 ms at half-rate.
    let pT = 0;
    for (let i = 0; i < 31; i++) {
      pacingCheck.beginRaf(pT);
      pT += 8.333;
    }
    expect(resolvePass.dynamicResolution?.budgetMs).toBe(6.5);
    resolvePass.frameHooks.gpuSample(6);
    for (let i = 0; i < 16; i++) {
      pacingCheck.beginRaf(pT);
      pacingCheck.recordCpuSample(2, pT);
      pT += 8.333;
    }
    expect(pacingCheck.divider).toBe(2);
    expect(resolvePass.dynamicResolution?.budgetMs).toBe(FRAME_BUDGET_MS.gpuHero);
    expect(pacingChanges).toEqual([6.5, 12]);

    const scope = makeFakeScope() as ReturnType<typeof makeFakeScope> & {
      requestAnimationFrame: (cb: (t: number) => void) => number;
      cancelAnimationFrame: (id: number) => void;
    };
    let nextRafId = 1;
    let queuedRaf: ((t: number) => void) | null = null;
    let notifyRafScheduled: (() => void) | null = null;
    scope.requestAnimationFrame = (cb: (t: number) => void) => {
      queuedRaf = cb;
      const notify = notifyRafScheduled;
      notifyRafScheduled = null;
      notify?.();
      return nextRafId++;
    };
    scope.cancelAnimationFrame = () => {
      queuedRaf = null;
    };

    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    const received: ObsRecord[] = [];
    let resolveBarrier: (() => void) | undefined;
    obsCh.port1.onmessage = (ev: MessageEvent<ObsPortMessage | { __barrier?: boolean }>) => {
      if (ev.data && typeof ev.data === 'object' && '__barrier' in ev.data) {
        resolveBarrier?.();
        return;
      }
      if (ev.data && typeof ev.data === 'object' && 'records' in ev.data) {
        received.push(...ev.data.records);
      }
    };

    let frameCpuMs = 4.0;
    let drawCalls = 0;

    const firstRafReady = new Promise<void>((resolve) => {
      notifyRafScheduled = resolve;
    });

    const startSpy = vi.spyOn(Renderer.prototype, 'start').mockResolvedValueOnce({
      info: { vendor: 'test', architecture: 'test', device: '', description: '' },
      features: [],
    } as never);
    const frameSpy = vi.spyOn(Renderer.prototype, 'frame').mockImplementation(function (
      this: Renderer,
    ) {
      drawCalls++;
      this.stats.lastCpuMs = frameCpuMs;
    });
    const resizeSpy = vi.spyOn(Renderer.prototype, 'resize').mockImplementation(() => {});
    const setQualitySpy = vi.spyOn(Renderer.prototype, 'setQuality').mockImplementation(() => {});
    const destroySpy = vi.spyOn(Renderer.prototype, 'destroy').mockImplementation(() => {});

    const handle = startRenderWorker(scope as unknown as WorkerScope);
    try {
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'high',
          flags: [],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: snapCh.port2,
          obs: obsCh.port2,
        },
      });
      await firstRafReady;

      const stepRaf = (t: number): boolean => {
        const cb = queuedRaf;
        queuedRaf = null;
        if (!cb) return false;
        const before = drawCalls;
        cb(t);
        return drawCalls > before;
      };

      // Initial resize sets baseline dims without resetting refresh probe.
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'resize', width: 800, height: 600, dpr: 1 },
      });

      // Phase 1: 31 rAF callbacks at 8.333 ms (120 Hz) with 4 ms load -> learned-refresh full 120 fps.
      let t = 0;
      for (let i = 0; i < 31; i++) {
        expect(stepRaf(t)).toBe(true);
        t += 8.333;
      }

      // Phase 2: jump load to 9.0 ms (> 85% of 8.333 ms = 7.08 ms) -> switches to steady half-rate (60 fps).
      frameCpuMs = 9.0;
      for (let i = 0; i < 16; i++) {
        stepRaf(t);
        t += 8.333;
      }
      // Dynamic resolution and rotation both change cost, not display cadence.
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'resize', width: 800, height: 600, dpr: 0.8 },
      });
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'resize', width: 600, height: 800, dpr: 0.8 },
      });
      const beforeHalf = drawCalls;
      for (let i = 0; i < 20; i++) {
        stepRaf(t);
        t += 8.333;
      }
      // Exactly 10 draws across 20 120 Hz rAF callbacks -> steady 60 fps half-rate.
      expect(drawCalls - beforeHalf).toBe(10);

      // Phase 3: drop load to 3.0 ms (<= 70% of 8.333 ms = 5.83 ms) across > 3 s -> recovers full 120 Hz.
      frameCpuMs = 3.0;
      for (let i = 0; i < 420; i++) {
        stepRaf(t);
        t += 8.333;
      }
      const beforeFull = drawCalls;
      for (let i = 0; i < 10; i++) {
        expect(stepRaf(t)).toBe(true);
        t += 8.333;
      }
      expect(drawCalls - beforeFull).toBe(10);

      // Phase 4: moving to a 60 Hz display yields sustained 16.67 ms deltas (low-refresh).
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'resize', width: 1280, height: 720, dpr: 2 },
      });
      for (let i = 0; i < 31; i++) {
        expect(stepRaf(t)).toBe(true);
        t += 16.67;
      }

      // Quality change updates tier budget without throwing.
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'setQuality', quality: 'low' },
      });
      expect(setQualitySpy).toHaveBeenCalledWith('low');

      flushObs();
      await new Promise<void>((resolve) => {
        resolveBarrier = resolve;
        obsCh.port2.postMessage({ __barrier: true });
      });

      const pacingEvents = received.filter(
        (r): r is Extract<ObsRecord, { k: 'event' }> =>
          r.k === 'event' && r.n === PACING_METRIC_EVENT,
      );
      expect(pacingEvents.map((e) => e.d?.reason)).toEqual([
        'learned-refresh',
        'over-budget',
        'headroom-recovered',
        'low-refresh',
      ]);
      expect(pacingEvents[0]).toMatchObject({
        k: 'event',
        n: 'render.pacing',
        th: 'render',
        d: {
          mode: 'full',
          divider: 1,
          targetFps: 120,
          gpuBudgetMs: 6.5,
          reason: 'learned-refresh',
        },
      });
      expect(pacingEvents[1]).toMatchObject({
        d: { mode: 'half', divider: 2, targetFps: 60, gpuBudgetMs: 12, reason: 'over-budget' },
      });
      expect(pacingEvents[2]).toMatchObject({
        d: {
          mode: 'full',
          divider: 1,
          targetFps: 120,
          gpuBudgetMs: 6.5,
          reason: 'headroom-recovered',
        },
      });
      expect(pacingEvents[3]).toMatchObject({
        d: { mode: 'full', divider: 1, targetFps: 60, gpuBudgetMs: 12, reason: 'low-refresh' },
      });
    } finally {
      handle.stop();
      stopObs();
      startSpy.mockRestore();
      frameSpy.mockRestore();
      resizeSpy.mockRestore();
      setQualitySpy.mockRestore();
      destroySpy.mockRestore();
      obsCh.port1.close();
      obsCh.port2.close();
      snapCh.port1.close();
      snapCh.port2.close();
    }
  });

  it('wires ?flags=hiz-cull, taau-reactive, and froxel-volumetrics into Renderer.nextGen inside startRenderWorker (#5376)', async () => {
    const runWithFlags = async (flags: string[]) => {
      const scope = makeFakeScope();
      const startSpy = vi.spyOn(Renderer.prototype, 'start').mockResolvedValueOnce({
        adapter: { info: {} },
        device: {},
        info: { vendor: 'test', architecture: 'test', device: 'test', description: 'test' },
        features: ['shader-f16'],
        timestamps: true,
      } as unknown as Awaited<ReturnType<Renderer['start']>>);
      const destroySpy = vi.spyOn(Renderer.prototype, 'destroy').mockImplementation(() => {});
      const snapCh = new MessageChannel();
      const obsCh = new MessageChannel();
      const handle = startRenderWorker(scope as unknown as WorkerScope);
      try {
        scope.dispatch('message', {
          data: {
            v: PROTOCOL_VERSION,
            type: 'init',
            canvas: {} as OffscreenCanvas,
            quality: 'high',
            flags,
            dpr: 1,
            snapshots: { input: null, view: null },
            worldgen: [],
            snapshotPort: snapCh.port2,
            obs: obsCh.port2,
          },
        });
        await new Promise((r) => setTimeout(r, 20));
        expect(handle.renderer).not.toBeNull();
        return {
          hizOcclusion: handle.renderer?.nextGen.hizOcclusion,
          reactiveMask: handle.renderer?.nextGen.reactiveMask,
          rcasSharpness: handle.renderer?.nextGen.rcasSharpness,
          froxelVolumetrics: handle.renderer?.nextGen.froxelVolumetrics,
        };
      } finally {
        handle.stop();
        startSpy.mockRestore();
        destroySpy.mockRestore();
        obsCh.port1.close();
        obsCh.port2.close();
        snapCh.port1.close();
        snapCh.port2.close();
      }
    };

    expect(await runWithFlags([])).toEqual({
      hizOcclusion: false,
      reactiveMask: false,
      rcasSharpness: 0,
      froxelVolumetrics: false,
    });

    const enabled = await runWithFlags(['hiz-cull', 'taau-reactive', 'froxel-volumetrics']);
    expect(enabled.hizOcclusion).toBe(true);
    expect(enabled.reactiveMask).toBe(true);
    expect(enabled.rcasSharpness).toBeCloseTo(0.55, 6);
    expect(enabled.froxelVolumetrics).toBe(true);
  });

  it('stopAsync() destroys an in-flight Renderer during start() and awaits destroyAsync() (#5942)', async () => {
    const scope = makeFakeScope();
    let resolveStart!: (gpu: Awaited<ReturnType<Renderer['start']>>) => void;
    let resolveDestroy!: () => void;
    const startSpy = vi.spyOn(Renderer.prototype, 'start').mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveStart = res;
        }),
    );
    const destroyAsyncSpy = vi.spyOn(Renderer.prototype, 'destroyAsync').mockImplementationOnce(
      () =>
        new Promise<void>((res) => {
          resolveDestroy = res;
        }),
    );
    const snapCh = new MessageChannel();
    const obsCh = new MessageChannel();
    const handle = startRenderWorker(scope as unknown as WorkerScope);
    try {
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
      expect(handle.renderer).toBeNull();
      let settled = false;
      const stopped = handle.stopAsync?.().then(() => {
        settled = true;
      });
      expect(destroyAsyncSpy).toHaveBeenCalledTimes(1);
      await Promise.resolve();
      expect(settled).toBe(false);
      resolveDestroy();
      await stopped;
      expect(settled).toBe(true);
      resolveStart({
        adapter: { info: {} },
        device: { destroy() {} },
        info: {},
        features: [],
        timestamps: false,
      } as unknown as Awaited<ReturnType<Renderer['start']>>);
      await Promise.resolve();
    } finally {
      startSpy.mockRestore();
      destroyAsyncSpy.mockRestore();
      stopObs();
      obsCh.port1.close();
      obsCh.port2.close();
      snapCh.port1.close();
      snapCh.port2.close();
    }
  });
});

describe('startRenderWorker captureForSidekick wiring (#6455)', () => {
  function fakeWebpBlob(): Blob {
    const bytes = new Uint8Array(24);
    bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
    return new Blob([bytes], { type: 'image/webp' });
  }

  function stubOffscreenWebp(): void {
    vi.stubGlobal(
      'ImageData',
      class FakeImageData {
        readonly data: Uint8ClampedArray;
        readonly width: number;
        readonly height: number;
        constructor(data: Uint8ClampedArray, width: number, height: number) {
          this.data = data;
          this.width = width;
          this.height = height;
        }
      },
    );
    vi.stubGlobal(
      'OffscreenCanvas',
      class FakeOffscreenCanvas {
        getContext() {
          return { putImageData() {} };
        }
        async convertToBlob() {
          return fakeWebpBlob();
        }
      },
    );
  }

  function mockRendererStart() {
    return vi.spyOn(Renderer.prototype, 'start').mockResolvedValueOnce({
      adapter: { info: {} },
      device: { destroy() {} },
      info: {},
      features: [],
      timestamps: false,
    } as unknown as Awaited<ReturnType<Renderer['start']>>);
  }

  it.each([
    { flags: ['sidekick'] },
    { flags: ['sidekick-build'] },
    { flags: ['sidekick', 'sidekick-build'] },
  ])('gates build views through delivery with $flags', async ({ flags }) => {
    stubOffscreenWebp();
    mockRendererStart();
    vi.spyOn(Renderer.prototype, 'destroy').mockImplementation(() => {});
    const frame = { width: 256, height: 128, rgba: new Uint8Array(256 * 128 * 4) };
    const capture = vi.spyOn(Renderer.prototype, 'captureOneShot').mockResolvedValue(frame);
    const scope = makeFakeScope();
    const handle = startRenderWorker(scope as unknown as WorkerScope);
    const snap = new MessageChannel();
    const telemetry = new MessageChannel();
    const send = (data: object) =>
      scope.dispatch('message', { data: { v: PROTOCOL_VERSION, ...data } });
    const spec = debugRing();
    const solo = { solo: true, pathname: '/' };
    const setRing = (buildCaptureContext?: typeof solo) =>
      send({ type: 'setRing', spec, buildCaptureContext });
    const request = (id: number, key = ringKey(spec)) =>
      send({
        type: 'captureSidekickBuild',
        id,
        ringKey: key,
        job: { id: 'build', phase: 'checking', partsPlaced: 1 },
        parts: [{ ts0: 0, s: 1, u: 2, h: 3, radius: 1 }],
      });
    const wait = (check: () => void) => vi.waitFor(check, { interval: 1 });
    const denied = (id: number) =>
      expect(scope.posted).toContainEqual({
        v: PROTOCOL_VERSION,
        type: 'sidekickBuildCapture',
        id,
        webps: null,
      });
    try {
      send({
        type: 'init',
        flags,
        quality: 'low',
        dpr: 1,
        canvas: { width: 800, height: 400 },
        snapshots: { input: null, view: null },
        worldgen: [],
        snapshotPort: snap.port2,
        obs: telemetry.port2,
      });
      request(0);
      await wait(() => expect(handle.renderer).not.toBeNull());
      denied(0);
      setRing(solo);
      request(1, 'wrong-key');
      setRing();
      request(2);
      setRing({ solo: false, pathname: '/' });
      request(3);
      setRing({ solo: true, pathname: '/w/shared' });
      request(4);
      await wait(() => [1, 2, 3, 4].forEach(denied));
      expect(capture).not.toHaveBeenCalled();
      setRing(solo);
      request(5);
      if (flags.length === 1) {
        await wait(() => denied(5));
        expect(capture).not.toHaveBeenCalled();
        return;
      }
      // A same-key replacement must revoke the old request even after returning to solo.
      setRing();
      setRing(solo);
      await wait(() => denied(5));
      // Denied after the capture module loads, before any view is read back.
      expect(capture).not.toHaveBeenCalled();
      capture.mockResolvedValueOnce(frame).mockImplementationOnce(async () => {
        setRing({ solo: false, pathname: '/w/shared' });
        return frame;
      });
      request(6);
      request(7);
      await wait(() => {
        denied(6);
        denied(7);
      });
      expect(capture).toHaveBeenCalledTimes(2);
      expect(scope.transfers).toHaveLength(0);
      setRing(solo);
      request(8);
      await wait(() => expect(scope.transfers).toHaveLength(1));
      expect(capture).toHaveBeenCalledTimes(4);
      expect(capture).toHaveBeenLastCalledWith({ scale: 1, maxDim: 256 }, expect.any(Function));
      const { webps } = scope.posted.at(-1) as { webps: ArrayBuffer[] };
      expect(scope.posted.at(-1)).toMatchObject({ type: 'sidekickBuildCapture', id: 8 });
      expect(webps).toEqual([expect.any(ArrayBuffer), expect.any(ArrayBuffer)]);
      expect(webps[0]).not.toBe(webps[1]);
      expect(scope.transfers[0]?.[0]).toBe(webps[0]);
      expect(scope.transfers[0]?.[1]).toBe(webps[1]);
      const received = structuredClone(webps, { transfer: scope.transfers[0] as ArrayBuffer[] });
      expect(received.map((webp) => webp.byteLength)).toEqual([24, 24]);
      expect(webps.map((webp) => webp.byteLength)).toEqual([0, 0]);
    } finally {
      handle.stop();
      stopObs();
      for (const channel of [snap, telemetry]) {
        channel.port1.close();
        channel.port2.close();
      }
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it('answers captureForSidekick with WebP sidekickCapture reply + transfer and tracks setQuality tier', async () => {
    stubOffscreenWebp();
    const scope = makeFakeScope();
    const startSpy = mockRendererStart();
    const destroySpy = vi.spyOn(Renderer.prototype, 'destroy').mockImplementation(() => {});
    const captureSpy = vi
      .spyOn(Renderer.prototype, 'captureOneShot')
      .mockImplementation(async ({ maxDim } = {}) => {
        const w = maxDim ?? 384;
        const h = 216;
        return { width: w, height: h, rgba: new Uint8Array(new ArrayBuffer(w * h * 4)) };
      });
    const setQualitySpy = vi.spyOn(Renderer.prototype, 'setQuality').mockImplementation(() => {});
    const setOutputRangeSpy = vi
      .spyOn(Renderer.prototype, 'setOutputRange')
      .mockImplementation(() => {});
    const snapCh = new MessageChannel();
    const obsCh = new MessageChannel();
    const handle = startRenderWorker(scope as unknown as WorkerScope);

    try {
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'high',
          preset: 'medium',
          flags: ['sidekick'],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: snapCh.port2,
          obs: obsCh.port2,
        },
      });
      await vi.waitFor(() => expect(handle.renderer).not.toBeNull());

      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'captureForSidekick',
          id: 42,
          maxDim: 512,
          hideAuthoredBy: 'none',
        },
      });
      await vi.waitFor(() =>
        expect(scope.posted.some((m) => (m as { type?: string }).type === 'sidekickCapture')).toBe(
          true,
        ),
      );

      expect(captureSpy).toHaveBeenNthCalledWith(1, { scale: 1, maxDim: 384 });
      const firstReply = scope.posted.find(
        (m): m is { v: number; type: 'sidekickCapture'; id: number; webp: ArrayBuffer } =>
          (m as { type?: string }).type === 'sidekickCapture',
      );
      expect(firstReply?.id).toBe(42);
      expect(firstReply?.webp).toBeInstanceOf(ArrayBuffer);
      expect(scope.transfers).toContainEqual([firstReply?.webp]);

      // Updating quality/preset dynamically clamps subsequent captureForSidekick requests to low (256 px).
      scope.dispatch('message', {
        data: { v: PROTOCOL_VERSION, type: 'setQuality', quality: 'low', preset: 'low' },
      });
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'captureForSidekick',
          id: 43,
          maxDim: 512,
          hideAuthoredBy: 'none',
        },
      });
      await vi.waitFor(() => expect(captureSpy).toHaveBeenCalledTimes(2));
      await vi.waitFor(() =>
        expect(
          scope.posted.filter((m) => (m as { type?: string }).type === 'sidekickCapture'),
        ).toHaveLength(2),
      );
      expect(captureSpy).toHaveBeenNthCalledWith(2, { scale: 1, maxDim: 256 });
    } finally {
      handle.stop();
      vi.unstubAllGlobals();
      startSpy.mockRestore();
      destroySpy.mockRestore();
      captureSpy.mockRestore();
      setQualitySpy.mockRestore();
      setOutputRangeSpy.mockRestore();
      stopObs();
      obsCh.port1.close();
      obsCh.port2.close();
      snapCh.port1.close();
      snapCh.port2.close();
    }
  });

  it('requires the flag and a guarded draw before returning shared-world captures', async () => {
    const scope = makeFakeScope();
    const startSpy = mockRendererStart();
    const destroySpy = vi.spyOn(Renderer.prototype, 'destroy').mockImplementation(() => {});
    const captureSpy = vi.spyOn(Renderer.prototype, 'captureOneShot');
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const snapCh = new MessageChannel();
    const obsCh = new MessageChannel();
    const handle = startRenderWorker(scope as unknown as WorkerScope);

    try {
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
      await vi.waitFor(() => expect(handle.renderer).not.toBeNull());

      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'captureForSidekick',
          id: 10,
          maxDim: 384,
          hideAuthoredBy: 'none',
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(captureSpy).not.toHaveBeenCalled();
      expect(scope.posted.some((m) => (m as { type?: string }).type === 'sidekickCapture')).toBe(
        false,
      );
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      handle.stop();
      startSpy.mockRestore();
      destroySpy.mockRestore();
      captureSpy.mockRestore();
      stopObs();
      obsCh.port1.close();
      obsCh.port2.close();
      snapCh.port1.close();
      snapCh.port2.close();
    }

    // A renderer ignoring the pre-draw guard must not release pixels.
    stubOffscreenWebp();
    const scope2 = makeFakeScope();
    const startSpy2 = mockRendererStart();
    const destroySpy2 = vi.spyOn(Renderer.prototype, 'destroy').mockImplementation(() => {});
    const frame = { width: 2, height: 2, rgba: new Uint8Array(16) };
    const captureSpy2 = vi.spyOn(Renderer.prototype, 'captureOneShot').mockResolvedValueOnce(frame);
    const snapCh2 = new MessageChannel();
    const obsCh2 = new MessageChannel();
    const handle2 = startRenderWorker(scope2 as unknown as WorkerScope);
    try {
      scope2.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'high',
          flags: ['sidekick'],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: snapCh2.port2,
          obs: obsCh2.port2,
        },
      });
      await vi.waitFor(() => expect(handle2.renderer).not.toBeNull());

      scope2.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'captureForSidekick',
          id: 11,
          maxDim: 384,
          hideAuthoredBy: 'others',
        },
      });
      await vi.waitFor(() => expect(captureSpy2).toHaveBeenCalledOnce());
      const { BuildingPass } = await import('./building/pass.ts');
      const pass = new BuildingPass();
      let filtered = false;
      captureSpy2.mockImplementationOnce(async (_, guard) => {
        const restore = guard?.([pass]);
        filtered = pass.authoredVisibility.onlyLocal;
        restore?.();
        return frame;
      });
      scope2.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'captureForSidekick',
          id: 12,
          maxDim: 384,
          hideAuthoredBy: 'others',
        },
      });
      await vi.waitFor(() =>
        expect(scope2.posted).toContainEqual(
          expect.objectContaining({ type: 'sidekickCapture', id: 12 }),
        ),
      );
      expect(scope2.posted).not.toContainEqual(
        expect.objectContaining({ type: 'sidekickCapture', id: 11 }),
      );
      expect(filtered).toBe(true);
      expect(pass.authoredVisibility.onlyLocal).toBe(false);
    } finally {
      handle2.stop();
      vi.unstubAllGlobals();
      startSpy2.mockRestore();
      destroySpy2.mockRestore();
      captureSpy2.mockRestore();
      stopObs();
      obsCh2.port1.close();
      obsCh2.port2.close();
      snapCh2.port1.close();
      snapCh2.port2.close();
    }
  });

  it('enforces single-flight captureForSidekick and suppresses replies after stop()', async () => {
    stubOffscreenWebp();
    const scope = makeFakeScope();
    const startSpy = mockRendererStart();
    const destroySpy = vi.spyOn(Renderer.prototype, 'destroy').mockImplementation(() => {});
    let resolveCap!: (val: {
      width: number;
      height: number;
      rgba: Uint8Array<ArrayBuffer>;
    }) => void;
    const captureSpy = vi.spyOn(Renderer.prototype, 'captureOneShot').mockImplementation(
      () =>
        new Promise((res) => {
          resolveCap = res;
        }),
    );
    const snapCh = new MessageChannel();
    const obsCh = new MessageChannel();
    const handle = startRenderWorker(scope as unknown as WorkerScope);

    try {
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'high',
          flags: ['sidekick'],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: snapCh.port2,
          obs: obsCh.port2,
        },
      });
      await vi.waitFor(() => expect(handle.renderer).not.toBeNull());

      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'captureForSidekick',
          id: 21,
          maxDim: 384,
          hideAuthoredBy: 'none',
        },
      });
      // Concurrent request while #21 is in flight is rejected without invoking captureOneShot twice.
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'captureForSidekick',
          id: 22,
          maxDim: 384,
          hideAuthoredBy: 'none',
        },
      });
      await vi.waitFor(() => expect(captureSpy).toHaveBeenCalledTimes(1));

      // Stop worker before captureOneShot resolves: late resolution must NOT post sidekickCapture.
      handle.stop();
      resolveCap({ width: 256, height: 144, rgba: new Uint8Array(new ArrayBuffer(256 * 144 * 4)) });
      await new Promise((r) => setTimeout(r, 20));
      expect(scope.posted.some((m) => (m as { type?: string }).type === 'sidekickCapture')).toBe(
        false,
      );
    } finally {
      handle.stop();
      vi.unstubAllGlobals();
      startSpy.mockRestore();
      destroySpy.mockRestore();
      captureSpy.mockRestore();
      stopObs();
      obsCh.port1.close();
      obsCh.port2.close();
      snapCh.port1.close();
      snapCh.port2.close();
    }
  });

  it('invokes own onView only when view.tick > 0 advances and invokes onStop once (#6558)', async () => {
    const scope = makeFakeScope() as ReturnType<typeof makeFakeScope> & {
      requestAnimationFrame: (cb: (t: number) => void) => number;
      cancelAnimationFrame: () => void;
    };
    let queuedRaf: ((t: number) => void) | null = null;
    scope.requestAnimationFrame = (cb) => {
      queuedRaf = cb;
      return 1;
    };
    scope.cancelAnimationFrame = () => {
      queuedRaf = null;
    };
    const startSpy = vi.spyOn(Renderer.prototype, 'start').mockResolvedValueOnce({
      adapter: { isFallbackAdapter: false, info: {} },
      info: {},
      features: [],
      device: {},
    } as never);
    const frameSpy = vi.spyOn(Renderer.prototype, 'frame').mockImplementation(() => {});
    const destroySpy = vi.spyOn(Renderer.prototype, 'destroy').mockImplementation(() => {});
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    const errSpy = vi.spyOn(obs, 'error').mockImplementation(() => {});
    const seenTicks: number[] = [];
    let stopCount = 0;
    const handle = startRenderWorker(scope as unknown as WorkerScope, {
      onView(v) {
        seenTicks.push(v.tick);
        if (v.tick === 2) throw new Error('onView boom');
      },
      onStop() {
        stopCount++;
      },
    });
    try {
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: {} as OffscreenCanvas,
          quality: 'low',
          flags: [],
          dpr: 1,
          snapshots: null,
          worldgen: [],
          snapshotPort: snapCh.port2,
          obs: obsCh.port2,
        },
      });
      await vi.waitFor(() => expect(handle.renderer).not.toBeNull());
      const r = handle.renderer as Renderer;
      const runRaf = (t: number) => {
        const fn = queuedRaf;
        queuedRaf = null;
        fn?.(t);
      };
      // tick 0 ignored.
      r.view.tick = 0;
      runRaf(16);
      expect(seenTicks).toEqual([]);
      // tick 1 fires once; repeated tick 1 is deduplicated.
      r.view.tick = 1;
      runRaf(32);
      runRaf(48);
      expect(seenTicks).toEqual([1]);
      // tick 2 throws inside hook but worker isolates it and keeps scheduling.
      r.view.tick = 2;
      runRaf(64);
      expect(seenTicks).toEqual([1, 2]);
      expect(errSpy).toHaveBeenCalledWith(expect.any(Error), { kind: 'render.onView' });
      expect(queuedRaf).not.toBeNull();
      // stop() invokes onStop exactly once.
      handle.stop();
      handle.stop();
      expect(stopCount).toBe(1);
    } finally {
      handle.stop();
      startSpy.mockRestore();
      frameSpy.mockRestore();
      destroySpy.mockRestore();
      errSpy.mockRestore();
      obsCh.port1.close();
      obsCh.port2.close();
      snapCh.port1.close();
      snapCh.port2.close();
    }
  });

  it('tears down rAF loop, listeners, snapshotPort, and renderer when onFatal fires after start() (#7221)', () =>
    checkFatalLosses(
      'destroyed',
      'Device was destroyed.',
      'GPU device lost 4 times; last: destroyed Device was destroyed.',
    ));

  it('keeps the initial instance loss when replacement devices report destruction (#7407)', () =>
    checkFatalLosses(
      'unknown',
      'A valid external Instance reference no longer exists.',
      'GPU device lost 4 times; first: unknown A valid external Instance reference no longer exists. (last: destroyed Device was destroyed.)',
    ));

  async function checkFatalLosses(
    firstReason: GPUDeviceLostReason,
    firstMessage: string,
    expected: string,
  ) {
    const scope = makeFakeScope() as ReturnType<typeof makeFakeScope> & {
      requestAnimationFrame: (cb: (t: number) => void) => number;
      cancelAnimationFrame: (id: number) => void;
    };
    let nextRafId = 1;
    const rafQueue = new Map<number, (t: number) => void>();
    const cancelledRafIds: number[] = [];
    scope.requestAnimationFrame = (cb) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    };
    scope.cancelAnimationFrame = (id) => {
      cancelledRafIds.push(id);
      rafQueue.delete(id);
    };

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

    let onRingCalls = 0;
    let stopCount = 0;
    let deviceNum = 0;
    const lostTriggers: Array<(info: GPUDeviceLostInfo) => void> = [];
    const fakeGpu = {
      requestAdapter: async () => ({
        isFallbackAdapter: true,
        features: new Set<string>(),
        limits: { maxTextureDimension2D: 4096 },
        info: { vendor: 'google', architecture: '', device: '', description: 'SwiftShader' },
        requestDevice: async () => {
          deviceNum++;
          let resolveLost: ((info: GPUDeviceLostInfo) => void) | undefined;
          const lost = new Promise<GPUDeviceLostInfo>((res) => {
            resolveLost = res;
          });
          lostTriggers.push((info) => resolveLost?.(info));
          return {
            features: new Set<string>(),
            limits: { maxTextureDimension2D: 4096 },
            lost,
            addEventListener() {},
            removeEventListener() {},
            pushErrorScope() {},
            popErrorScope: async () => null,
            createBuffer: () => ({ destroy() {} }),
            createBindGroupLayout: () => ({}),
            createShaderModule: () => ({}),
            createPipelineLayout: () => ({}),
            createRenderPipeline: () => ({}),
            createSampler: () => ({}),
            createBindGroup: () => ({}),
            createTexture: () => ({
              width: 320,
              height: 180,
              createView: () => ({}),
              destroy() {},
            }),
            createCommandEncoder: () => ({
              beginRenderPass: () => ({
                setPipeline() {},
                setBindGroup() {},
                draw() {},
                end() {},
              }),
              finish: () => ({}),
            }),
            queue: {
              writeBuffer() {},
              submit() {},
            },
            destroy() {
              resolveLost?.({
                reason: 'destroyed',
                message: 'Device was destroyed.',
              } as GPUDeviceLostInfo);
            },
          };
        },
      }),
      getPreferredCanvasFormat: () => 'bgra8unorm',
    } as unknown as GPU;

    const fakeCanvas = {
      width: 320,
      height: 180,
      getContext: (kind: string) =>
        kind === 'webgpu'
          ? {
              configure() {},
              unconfigure() {},
              getConfiguration: () => ({ format: 'bgra8unorm' }),
              getCurrentTexture: () => ({
                width: 320,
                height: 180,
                createView: () => ({}),
              }),
            }
          : null,
    } as unknown as OffscreenCanvas;

    const origGpuDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, 'gpu');
    Object.defineProperty(globalThis.navigator, 'gpu', {
      configurable: true,
      value: fakeGpu,
    });
    const errSpy = vi.spyOn(obs, 'error').mockImplementation(() => {});
    const handle = startRenderWorker(scope as unknown as WorkerScope, {
      onRing() {
        onRingCalls++;
      },
      onStop() {
        stopCount++;
      },
    });

    try {
      scope.dispatch('message', {
        data: {
          v: PROTOCOL_VERSION,
          type: 'init',
          canvas: fakeCanvas,
          quality: 'low',
          flags: [],
          dpr: 1,
          snapshots: { input: null, view: null },
          worldgen: [],
          snapshotPort: fakeSnapPort,
          obs: obsCh.port2,
        },
      });
      await vi.waitFor(() => expect(handle.renderer).not.toBeNull(), { interval: 1 });
      expect(rafQueue.size).toBe(1);
      expect(scope.listenerCount('message')).toBe(1);
      expect(portClosed).toBe(false);

      // Trigger 4 consecutive device losses (recoveries 1..3 + fatal 4th loss).
      for (let i = 0; i < 4; i++) {
        await vi.waitFor(() => expect(lostTriggers.length).toBe(i + 1), { interval: 1 });
        lostTriggers[i]?.({
          reason: i === 0 ? firstReason : 'destroyed',
          message: i === 0 ? firstMessage : 'Device was destroyed.',
        } as GPUDeviceLostInfo);
      }

      await vi.waitFor(
        () =>
          expect(scope.posted.some((m) => (m as { type?: string }).type === 'fatal')).toBe(true),
        { interval: 1 },
      );
      const fatals = scope.posted.filter(
        (m) => (m as { type?: string }).type === 'fatal',
      ) as Array<{
        type: 'fatal';
        reason: string;
      }>;
      expect(fatals).toHaveLength(1);
      expect(fatals[0]?.reason).toBe(expected);
      expect(deviceNum).toBe(4);
      expect(handle.renderer).toBeNull();
      expect(rafQueue.size).toBe(0);
      expect(cancelledRafIds.length).toBeGreaterThanOrEqual(1);
      expect(scope.listenerCount('message')).toBe(0);
      expect(portListeners).toBe(0);
      expect(portClosed).toBe(true);

      // Post-fatal messages are ignored without invoking onRing or rescheduling rAF.
      scope.dispatch('message', { data: { v: PROTOCOL_VERSION, type: 'setRing', spec: {} } });
      expect(onRingCalls).toBe(0);
      expect(rafQueue.size).toBe(0);

      // Host teardown via stop() still invokes onStop cleanly once.
      handle.stop();
      expect(stopCount).toBe(1);
    } finally {
      handle.stop();
      errSpy.mockRestore();
      if (origGpuDesc) {
        Object.defineProperty(globalThis.navigator, 'gpu', origGpuDesc);
      } else {
        Reflect.deleteProperty(globalThis.navigator, 'gpu');
      }
      obsCh.port1.close();
      obsCh.port2.close();
    }
  }
});
