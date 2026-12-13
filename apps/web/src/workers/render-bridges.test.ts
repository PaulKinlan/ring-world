import type { RenderPass, WorkerScope } from '@arcward/core';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { createFaunaRenderSender, type FaunaRenderBatch } from '../fauna/render-bridge.ts';
import { createRimAuroraSender } from '../rim-aurora/render-bridge.ts';
import { createSkyTrailsSender } from '../sky-trails/render-bridge.ts';
import { createThermalPlumesSender } from '../thermal-plumes/render-bridge.ts';
import { createWarpStreaksSender } from '../warp-streaks/render-bridge.ts';
import { createWeatherRenderSender } from '../weather/render-bridge.ts';
import {
  collectRenderWorkerBridgeAttachers,
  collectRenderWorkerBridgeLoaders,
  composeLazyRenderWorkerBridges,
  composeRenderWorkerBridges,
  PORT_FLAG_TO_BRIDGE_PATH,
  resolveBridgePathForPortMessage,
} from './render-bridges.ts';

describe('workers/render-bridges import.meta.glob auto-discovery (#1494)', () => {
  it('discovers all existing ../*/render-bridge.ts adapters with zero missing hooks', () => {
    const attachers = collectRenderWorkerBridgeAttachers();
    // Covers caves-lighting, fauna, system-space, transit, world-markings (+ any future bridges).
    expect(attachers.length).toBeGreaterThanOrEqual(5);
    for (const fn of attachers) {
      expect(typeof fn).toBe('function');
    }
  });

  it('rejects malformed render-bridge modules missing an attach*RenderBridge export', () => {
    expect(() =>
      collectRenderWorkerBridgeAttachers({
        '../broken/render-bridge.ts': { unrelatedHelper: () => {} },
      }),
    ).toThrow(/attachRenderBridge/);
  });

  it('composes discovered bridges atop baseHooks preserving onInit, onRing, and onPasses', () => {
    const events: string[] = [];
    const scopeListeners: EventListener[] = [];
    const scope = {
      addEventListener(_type: string, fn: EventListener) {
        scopeListeners.push(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const baseHooks: RenderWorkerHooks = {
      onInit: vi.fn(() => events.push('base:init')),
      onRing: vi.fn(() => events.push('base:ring')),
      onPasses: vi.fn(() => events.push('base:passes')),
    };

    const composed = composeRenderWorkerBridges(scope, baseHooks);
    expect(scopeListeners).toHaveLength(1);

    const { spec } = ringSpecFromName('bridge-glob-test', { ringClass: 'small' });
    composed.onInit?.({} as Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]);
    composed.onRing?.(spec);
    composed.onPasses?.([] as readonly RenderPass[], spec);

    expect(events).toEqual(['base:init', 'base:ring', 'base:passes']);
    expect(baseHooks.onInit).toHaveBeenCalledTimes(1);
    expect(baseHooks.onRing).toHaveBeenCalledTimes(1);
    expect(baseHooks.onPasses).toHaveBeenCalledTimes(1);
  });

  it('guards nullish modules/baseHooks, ignores inherited attachRenderBridge, and isolates throwing or nullish bridges (#2087)', () => {
    expect(
      collectRenderWorkerBridgeAttachers(
        null as unknown as Readonly<Record<string, Readonly<Record<string, unknown>>>>,
      ),
    ).toEqual([]);

    // Inherited attachRenderBridge on prototype must not bypass own-property check.
    const proto = { attachRenderBridge: () => ({}) };
    const inheritedMod = Object.create(proto) as Record<string, unknown>;
    expect(() =>
      collectRenderWorkerBridgeAttachers({
        '../inherited/render-bridge.ts': inheritedMod,
      }),
    ).toThrow(/attachRenderBridge/);

    const events: string[] = [];
    const scope = {
      addEventListener() {},
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const baseHooks: RenderWorkerHooks = {
      onInit: () => events.push('base:init'),
    };

    const composed = composeRenderWorkerBridges(scope, baseHooks, {
      '../01-good/render-bridge.ts': {
        attachRenderBridge: (_s: unknown, prev: RenderWorkerHooks = {}) => ({
          ...prev,
          onInit: (d: Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]) => {
            prev.onInit?.(d);
            events.push('good1:init');
          },
        }),
      },
      '../02-throws/render-bridge.ts': {
        attachRenderBridge: () => {
          throw new Error('bridge exploded');
        },
      },
      '../03-nullish/render-bridge.ts': {
        attachRenderBridge: () => undefined as unknown as RenderWorkerHooks,
      },
      '../04-after/render-bridge.ts': {
        attachRenderBridge: (_s: unknown, prev: RenderWorkerHooks = {}) => ({
          ...prev,
          onInit: (d: Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]) => {
            prev.onInit?.(d);
            events.push('good4:init');
          },
        }),
      },
    });

    composed.onInit?.({} as Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]);
    expect(events).toEqual(['base:init', 'good1:init', 'good4:init']);

    // Nullish baseHooks does not crash composition.
    const fromNullBase = composeRenderWorkerBridges(
      scope,
      null as unknown as RenderWorkerHooks,
      {},
    );
    expect(fromNullBase).toEqual({});

    // Array modules, array module entries, array baseHooks, and bridges returning arrays are rejected cleanly.
    expect(
      collectRenderWorkerBridgeAttachers([
        { attachRenderBridge: () => ({}) },
      ] as unknown as Readonly<Record<string, Readonly<Record<string, unknown>>>>),
    ).toEqual([]);
    expect(
      collectRenderWorkerBridgeAttachers({
        '../array-mod/render-bridge.ts': [] as unknown as Readonly<Record<string, unknown>>,
      }),
    ).toEqual([]);
    const arrayComposed = composeRenderWorkerBridges(scope, [] as unknown as RenderWorkerHooks, {
      '../01-arr/render-bridge.ts': {
        attachRenderBridge: () => [] as unknown as RenderWorkerHooks,
      },
      '../02-ok/render-bridge.ts': {
        attachRenderBridge: (_s: unknown, prev: RenderWorkerHooks = {}) => ({
          ...prev,
          onInit: () => events.push('after-array:init'),
        }),
      },
    });
    expect(Array.isArray(arrayComposed)).toBe(false);
    arrayComposed.onInit?.({} as Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]);
    expect(events).toContain('after-array:init');
  });

  it('lazy bridge loader imports zero modules on bare /, loads only activated flag on port handoff, and replays lifecycle', async () => {
    const loaders = collectRenderWorkerBridgeLoaders();
    expect(loaders.length).toBeGreaterThanOrEqual(40);
    // Every mapped PORT_FLAG_TO_BRIDGE_PATH entry resolves to a real discovered bridge chunk.
    const loaderPaths = new Set(loaders.map(([p]) => p));
    for (const mappedPath of Object.values(PORT_FLAG_TO_BRIDGE_PATH)) {
      expect(loaderPaths.has(mappedPath)).toBe(true);
    }

    const fakePort = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      start: vi.fn(),
      close: vi.fn(),
    } as unknown as MessagePort;
    expect(resolveBridgePathForPortMessage({ __arcwardFaunaPort: true, port: fakePort })).toBe(
      '../fauna/render-bridge.ts',
    );
    expect(
      resolveBridgePathForPortMessage(
        { __arcwardFutureSignalPort: true, port: fakePort },
        { '../future-signal/render-bridge.ts': async () => ({}) },
      ),
    ).toBe('../future-signal/render-bridge.ts');
    expect(resolveBridgePathForPortMessage({ __arcwardFaunaPort: true, port: null })).toBeNull();
    expect(
      resolveBridgePathForPortMessage(
        Object.assign(Object.create({ __arcwardFaunaPort: true }), { port: fakePort }),
      ),
    ).toBeNull();

    const scopeListeners: EventListener[] = [];
    const scope = {
      addEventListener(type: string, fn: EventListener) {
        if (type === 'message') scopeListeners.push(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const events: string[] = [];
    const faunaLoader = vi.fn(async () => ({
      attachFaunaRenderBridge(subScope: Pick<WorkerScope, 'addEventListener'>): RenderWorkerHooks {
        subScope.addEventListener('message', (ev) => {
          const data = (ev as MessageEvent<{ __arcwardFaunaPort?: boolean }>).data;
          if (data?.__arcwardFaunaPort) events.push('fauna:port-bound');
        });
        return {
          onInit: () => events.push('fauna:init'),
          onRing: () => events.push('fauna:ring'),
          onPasses: () => events.push('fauna:passes'),
        };
      },
    }));
    const weatherLoader = vi.fn(async () => ({
      attachWeatherRenderBridge(): RenderWorkerHooks {
        events.push('weather:should-not-load');
        return {};
      },
    }));

    const lazyHooks = composeLazyRenderWorkerBridges(
      scope,
      {
        onInit: () => events.push('base:init'),
        onRing: () => events.push('base:ring'),
        onPasses: () => events.push('base:passes'),
      },
      {
        '../fauna/render-bridge.ts': faunaLoader,
        '../weather/render-bridge.ts': weatherLoader,
      },
    );

    // Only ONE single scope listener installed (instead of 44) and ZERO loaders invoked on bare /.
    expect(scopeListeners).toHaveLength(1);
    const { spec } = ringSpecFromName('lazy-bridge-test', { ringClass: 'small' });
    lazyHooks.onInit?.({} as Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]);
    lazyHooks.onRing?.(spec);
    lazyHooks.onPasses?.([] as readonly RenderPass[], spec);
    scopeListeners[0]?.({ data: { v: 1, type: 'frame' } } as MessageEvent);

    expect(faunaLoader).not.toHaveBeenCalled();
    expect(weatherLoader).not.toHaveBeenCalled();
    expect(events).toEqual(['base:init', 'base:ring', 'base:passes']);

    // Port handoff for fauna lazily loads ONLY fauna, replays init/ring/passes, and binds port.
    scopeListeners[0]?.({
      data: { __arcwardFaunaPort: true, port: fakePort },
    } as MessageEvent);
    await vi.waitFor(() => {
      expect(events).toContain('fauna:port-bound');
    });
    expect(faunaLoader).toHaveBeenCalledTimes(1);
    expect(weatherLoader).not.toHaveBeenCalled();
    expect(events).toEqual([
      'base:init',
      'base:ring',
      'base:passes',
      'fauna:init',
      'fauna:ring',
      'fauna:passes',
      'fauna:port-bound',
    ]);

    // Subsequent ring swaps forward to the activated fauna bridge without re-importing.
    lazyHooks.onRing?.(spec);
    expect(events.at(-1)).toBe('fauna:ring');
    expect(faunaLoader).toHaveBeenCalledTimes(1);
  });

  it('forwards and replays RenderWorkerHooks.onSeasonLook in composeLazyRenderWorkerBridges with error isolation (#5258)', async () => {
    const scopeListeners: EventListener[] = [];
    const scope = {
      addEventListener(type: string, fn: EventListener) {
        if (type === 'message') scopeListeners.push(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;

    const fakePort = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      start: vi.fn(),
      close: vi.fn(),
    } as unknown as MessagePort;

    type Target = Parameters<NonNullable<RenderWorkerHooks['onSeasonLook']>>[0];
    const target1: Target = { setSeasonLook: vi.fn() };
    const target2: Target = { setSeasonLook: vi.fn() };
    const seen: Array<{ who: string; target: Target }> = [];
    const order: string[] = [];

    const seasonLoader = vi.fn(async () => ({
      attachSeasonLookRenderBridge(
        subScope: Pick<WorkerScope, 'addEventListener'>,
      ): RenderWorkerHooks {
        subScope.addEventListener('message', () => {
          order.push('season:port');
        });
        return {
          onPasses: () => order.push('season:passes'),
          onSeasonLook: (t: Target) => {
            order.push('season:look');
            seen.push({ who: 'season', target: t });
          },
        };
      },
    }));

    const throwingLoader = vi.fn(async () => ({
      attachThrowingRenderBridge(): RenderWorkerHooks {
        return {
          onSeasonLook: () => {
            throw new Error('bridge onSeasonLook exploded');
          },
        };
      },
    }));

    const baseOnSeasonLook = vi.fn((t: Target) => {
      seen.push({ who: 'base', target: t });
      if (t === target2) throw new Error('base onSeasonLook exploded');
    });

    const lazyHooks = composeLazyRenderWorkerBridges(
      scope,
      { onSeasonLook: baseOnSeasonLook },
      {
        '../throwing/render-bridge.ts': throwingLoader,
        '../season-look/render-bridge.ts': seasonLoader,
      },
    );

    const { spec } = ringSpecFromName('lazy-season-look-test', { ringClass: 'small' });
    lazyHooks.onPasses?.([] as readonly RenderPass[], spec);
    lazyHooks.onSeasonLook?.(target1);
    expect(seen).toEqual([{ who: 'base', target: target1 }]);
    expect(seasonLoader).not.toHaveBeenCalled();

    // Activate throwing bridge first, then season-look bridge via auto-resolved kebab slug.
    scopeListeners[0]?.({ data: { __arcwardThrowingPort: true, port: fakePort } } as MessageEvent);
    scopeListeners[0]?.({
      data: { __arcwardSeasonLookPort: true, port: fakePort },
    } as MessageEvent);

    await vi.waitFor(() => {
      expect(order).toContain('season:port');
    });
    expect(order).toEqual(['season:passes', 'season:look', 'season:port']);
    expect(seen).toEqual([
      { who: 'base', target: target1 },
      { who: 'season', target: target1 },
    ]);

    // Subsequent onSeasonLook isolates both base and throwing sibling failures.
    lazyHooks.onSeasonLook?.(target2);
    expect(seen).toEqual([
      { who: 'base', target: target1 },
      { who: 'season', target: target1 },
      { who: 'base', target: target2 },
      { who: 'season', target: target2 },
    ]);
  });

  it('sends zero-copy ArrayBuffer Transferables across all 6 high-frequency render bridges and caches fauna species', () => {
    type CapturedPost = { payload: Record<string, unknown>; transfer: Transferable[] | undefined };
    const makeCapturePort = () => {
      const calls: CapturedPost[] = [];
      const port = {
        postMessage(payload: Record<string, unknown>, transfer?: Transferable[]) {
          calls.push({ payload, transfer });
        },
        close() {},
      } as unknown as MessagePort;
      return { port, calls };
    };

    // 1. Fauna: single contiguous ArrayBuffer transfer + species cached after first send.
    const faunaCap = makeCapturePort();
    const faunaSender = createFaunaRenderSender(faunaCap.port);
    const species = [
      {
        id: 0,
        bodyPlan: 'grazer' as const,
        bodyLengthM: 1.8,
        shoulderHeightM: 1.1,
        cruiseSpeedMps: 4.5,
        baseRgb: [0.4, 0.3, 0.2] as const,
        accentRgb: [0.8, 0.7, 0.6] as const,
      },
    ];
    const batch: FaunaRenderBatch = {
      ringKey: 'ring:fauna',
      count: 2,
      ts0: new Float64Array([10, 11]),
      s: new Float32Array([12, 24]),
      u: new Float64Array([100, -100]),
      h: new Float32Array([5, 6]),
      yawRad: new Float32Array([0.5, 1.5]),
      velS: new Float32Array([1, 2]),
      velU: new Float32Array([0, 0]),
      gaitPhase: new Float32Array([0.2, 0.8]),
      speciesId: new Uint16Array([0, 0]),
      species,
    };
    faunaSender.send(batch);
    faunaSender.send(batch);
    expect(faunaCap.calls).toHaveLength(2);
    expect(faunaCap.calls[0]?.payload.type).toBe('setBatchPacked');
    expect(faunaCap.calls[0]?.transfer).toHaveLength(1);
    expect(faunaCap.calls[0]?.transfer?.[0]).toBeInstanceOf(ArrayBuffer);
    expect(faunaCap.calls[0]?.payload.species).toBe(species);
    // Second steady-state frame omits unchanged species array!
    expect(faunaCap.calls[1]?.payload.species).toBeUndefined();
    expect(faunaCap.calls[1]?.transfer).toHaveLength(1);

    // 2. Weather: packed transferable buffer.
    const weatherCap = makeCapturePort();
    createWeatherRenderSender(weatherCap.port).send('ring:wx', {
      precipKind: 'rain',
      precipRate: 0.72,
      windS_mps: 12,
      windU_mps: -3,
      cloudCover: 0.8,
      visibilityM: 2500,
      stormCellDistM: Number.POSITIVE_INFINITY,
      seasonPhase: 0.25,
      tempC: 16.5,
      airDensity: 1.0,
    });
    expect(weatherCap.calls[0]?.payload.type).toBe('setWeatherPacked');
    expect(weatherCap.calls[0]?.transfer).toHaveLength(1);
    expect(weatherCap.calls[0]?.transfer?.[0]).toBeInstanceOf(ArrayBuffer);

    // 3. Thermal Plumes: packed transferable buffer.
    const tpCap = makeCapturePort();
    createThermalPlumesSender(tpCap.port).send('ring:tp', [
      {
        pos: { ts0: 5, s: 12, u: 30, h: 40 },
        radiusM: 32,
        heightM: 240,
        peakLiftMps: 6,
        kind: 'spire',
      },
    ]);
    expect(tpCap.calls[0]?.payload.type).toBe('setPlumesPacked');
    expect(tpCap.calls[0]?.transfer).toHaveLength(1);

    // 4. Sky Trails: packed transferable buffer.
    const stCap = makeCapturePort();
    createSkyTrailsSender(stCap.port).send('ring:st', [
      {
        pos: { ts0: 1, s: 2, u: 3, h: 400 },
        tanS: 1,
        tanU: 0,
        tanH: 0,
        lengthM: 2000,
        widthM: 18,
        curveU: 10,
        intensity: 1,
        kind: 'glider',
      },
    ]);
    expect(stCap.calls[0]?.payload.type).toBe('setSkyTrailsPacked');
    expect(stCap.calls[0]?.transfer).toHaveLength(1);

    // 5. Warp Streaks: packed Float32Array transferable buffer (28 bytes).
    const wsCap = makeCapturePort();
    createWarpStreaksSender(wsCap.port).send('ring:ws', {
      speedMps: 450,
      boost: 1,
      mode: 'ship',
    });
    expect(wsCap.calls[0]?.payload.type).toBe('setWarpMotionPacked');
    expect(wsCap.calls[0]?.payload.data).toBeInstanceOf(Float32Array);
    expect(wsCap.calls[0]?.transfer).toHaveLength(1);
    expect((wsCap.calls[0]?.transfer?.[0] as ArrayBuffer | undefined)?.byteLength).toBe(28);

    // 6. Rim Aurora: packed transferable buffer.
    const raCap = makeCapturePort();
    createRimAuroraSender(raCap.port).send(
      'ring:ra',
      [
        {
          pos: { ts0: 2, s: 10, u: 500, h: 1200 },
          spanS: 3200,
          ribbonHeightM: 1600,
          baseAltitudeM: 1400,
          intensity: 0.9,
          palette: 'emerald-teal',
        },
      ],
      { skyLight: 0.1, eclipseBoost: 0.4, activityLevel: 0.8 },
    );
    expect(raCap.calls[0]?.payload.type).toBe('setAuroraPacked');
    expect(raCap.calls[0]?.transfer).toHaveLength(1);
  });

  it('multiplexes composeRenderWorkerBridges onto one EventTarget listener without MaxListenersExceededWarning (#5784)', () => {
    const warnings: Error[] = [];
    const proc = (
      globalThis as {
        process?: {
          on?: (ev: string, fn: (w: Error) => void) => void;
          off?: (ev: string, fn: (w: Error) => void) => void;
        };
      }
    ).process;
    const onWarn = (w: Error): void => {
      if (w.name === 'MaxListenersExceededWarning') warnings.push(w);
    };
    proc?.on?.('warning', onWarn);
    try {
      const target = new EventTarget();
      composeRenderWorkerBridges(target as unknown as WorkerScope, {});
      expect(warnings).toEqual([]);

      const multiTarget = new EventTarget();
      const seen: string[] = [];
      composeRenderWorkerBridges(
        multiTarget as unknown as WorkerScope,
        {},
        {
          '../01-throws/render-bridge.ts': {
            attachRenderBridge(s: Pick<WorkerScope, 'addEventListener'>): RenderWorkerHooks {
              s.addEventListener('message', () => {
                throw new Error('listener boom');
              });
              return {};
            },
          },
          '../02-once/render-bridge.ts': {
            attachRenderBridge(s: Pick<WorkerScope, 'addEventListener'>): RenderWorkerHooks {
              (
                s as unknown as {
                  addEventListener: (
                    type: string,
                    fn: (ev: MessageEvent) => void,
                    opts?: AddEventListenerOptions,
                  ) => void;
                }
              ).addEventListener('message', (ev) => seen.push(`once:${String(ev.data)}`), {
                once: true,
              });
              return {};
            },
          },
          '../03-obj/render-bridge.ts': {
            attachRenderBridge(s: Pick<WorkerScope, 'addEventListener'>): RenderWorkerHooks {
              (
                s as unknown as {
                  addEventListener: (
                    type: string,
                    obj: { handleEvent: (ev: MessageEvent) => void },
                  ) => void;
                }
              ).addEventListener('message', {
                handleEvent: (ev) => seen.push(`obj:${String(ev.data)}`),
              });
              return {};
            },
          },
        },
      );
      multiTarget.dispatchEvent(new MessageEvent('message', { data: 'a' }));
      multiTarget.dispatchEvent(new MessageEvent('message', { data: 'b' }));
      expect(seen).toEqual(['once:a', 'obj:a', 'obj:b']);
    } finally {
      proc?.off?.('warning', onWarn);
    }
  });
});
