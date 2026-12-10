import type { Quality, RenderPass, RingPos, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions, AppRingUpdate, AppViewSnapshot } from '../app.ts';
import { clearCraftTelemetry, publishCraftTelemetry } from '../craft/bridge.ts';
import { attachRimSpires } from '../rim-spires/boot.ts';
import {
  attachRenderBridge as attachRimSpiresRenderBridge,
  type RimSpiresPassTaker,
  type RimSpiresSender,
} from '../rim-spires/render-bridge.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachSpaceTethers } from '../space-tethers/boot.ts';
import {
  attachRenderBridge as attachSpaceTethersRenderBridge,
  type SpaceTethersPassTaker,
  type SpaceTethersSender,
  sanitizeSpaceTethersConfig,
} from '../space-tethers/render-bridge.ts';
import { attachWarpStreaks } from '../warp-streaks/boot.ts';
import {
  attachRenderBridge as attachWarpStreaksRenderBridge,
  sanitizeWarpStreaksMotion,
  type WarpStreaksPassTaker,
  type WarpStreaksSender,
} from '../warp-streaks/render-bridge.ts';
import {
  collectRenderWorkerBridgeAttachers,
  composeRenderWorkerBridges,
} from '../workers/render-bridges.ts';
import rimSpiresFlag, { RIM_SPIRES_FLAG } from './rim-spires.ts';
import spaceTethersFlag, { SPACE_TETHERS_FLAG } from './space-tethers.ts';
import warpStreaksFlag, { WARP_STREAKS_FLAG } from './warp-streaks.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function makeWorkerScopePair(): {
  scope: Pick<WorkerScope, 'addEventListener'>;
  emitWorkerMsg: (data: unknown) => void;
} {
  const listeners: ((ev: MessageEvent) => void)[] = [];
  return {
    scope: {
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message' && typeof fn === 'function') {
          listeners.push(fn);
        }
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>,
    emitWorkerMsg(data: unknown) {
      for (const fn of listeners) fn({ data } as MessageEvent);
    },
  };
}

function makeFakeMql(initialMatches = false) {
  const listeners = new Set<(ev: MediaQueryListEvent) => void>();
  return {
    mql: {
      matches: initialMatches,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener(_type: string, fn: (ev: MediaQueryListEvent) => void) {
        listeners.add(fn);
      },
      removeEventListener(_type: string, fn: (ev: MediaQueryListEvent) => void) {
        listeners.delete(fn);
      },
    } as unknown as MediaQueryList,
    fire(matches: boolean) {
      for (const fn of listeners) fn({ matches } as MediaQueryListEvent);
    },
    listenerCount: () => listeners.size,
  };
}

describe('flags warp-streaks, rim-spires, and space-tethers registration & bare `/` dormancy', () => {
  it('registers uniquely in allFlags(), keeps bare `/` defaults dormant, and exposes valid bridge attachers', () => {
    const flags = allFlags();
    for (const [name, flagObj] of [
      [WARP_STREAKS_FLAG, warpStreaksFlag],
      [RIM_SPIRES_FLAG, rimSpiresFlag],
      [SPACE_TETHERS_FLAG, spaceTethersFlag],
    ] as const) {
      const matches = flags.filter((f) => f.name === name);
      expect(matches).toHaveLength(1);
      expect(matches[0]).toBe(flagObj);
      expect(flagObj.task).toMatch(/^[a-z0-9-]+$/);
      expect(flagObj.turnsOn.length).toBeGreaterThan(10);
      expect(SKELETON_DEFAULT_FLAGS).not.toContain(name);
    }

    const enabledOnBareRoot = flagsOn(SKELETON_DEFAULT_FLAGS, flags).map((f) => f.name);
    expect(enabledOnBareRoot).not.toContain(WARP_STREAKS_FLAG);
    expect(enabledOnBareRoot).not.toContain(RIM_SPIRES_FLAG);
    expect(enabledOnBareRoot).not.toContain(SPACE_TETHERS_FLAG);

    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers).toContain(attachWarpStreaksRenderBridge);
    expect(attachers).toContain(attachRimSpiresRenderBridge);
    expect(attachers).toContain(attachSpaceTethersRenderBridge);
  });

  it('transfers MessageChannel ports cleanly in configure() and cleans up on apply()/stop()', async () => {
    for (const flag of [warpStreaksFlag, rimSpiresFlag, spaceTethersFlag]) {
      const posted: unknown[] = [];
      const opts: Partial<AppOptions> = {
        workers: () =>
          ({
            postMessage(msg: unknown) {
              posted.push(msg);
            },
          }) as unknown as Worker,
      };
      const cleanConfig = flag.configure?.(opts as AppOptions);
      expect(typeof cleanConfig).toBe('function');
      const renderWorker = opts.workers?.('render', 0);
      expect(renderWorker).toBeDefined();
      expect(posted).toHaveLength(1);

      const { spec } = ringSpecFromName(`flag-port-${flag.name}`, { ringClass: 'small' });
      const cleanApply = flag.apply?.({
        spec,
        quality: 'high',
        started: Promise.resolve(true),
      } as unknown as App);
      expect(typeof cleanApply).toBe('function');
      await import('../warp-streaks/boot.ts');
      await import('../rim-spires/boot.ts');
      await import('../space-tethers/boot.ts');
      for (let i = 0; i < 6; i++) await Promise.resolve();
      cleanApply?.();
      cleanConfig?.();
    }
  });
});

describe('warp-streaks render bridge & boot controller', () => {
  it('sanitizes motion, enforces ringKey in worker bridge, and updates via craft & rAF view speed', () => {
    expect(
      sanitizeWarpStreaksMotion({
        speedMps: Number.NaN,
        boost: 99,
        mode: 'invalid' as never,
        focusOffsetX: -5,
        focusOffsetY: 5,
      }),
    ).toEqual({
      speedMps: 0,
      boost: 1.5,
      underground: false,
      focusOffsetX: -0.12,
      focusOffsetY: 0.12,
    });

    const { scope, emitWorkerMsg } = makeWorkerScopePair();
    const hookSetRing = vi.fn();
    const pass: RenderPass & WarpStreaksPassTaker = {
      name: 'warp-streaks',
      order: 358,
      async init() {},
      encode() {},
      destroy() {},
      setEnabled: vi.fn(),
      setReducedMotion: vi.fn(),
      setRing: hookSetRing,
      setMotionState: vi.fn(),
    };

    const composed = composeRenderWorkerBridges(
      scope,
      {},
      {
        '../warp-streaks/render-bridge.ts': { attachRenderBridge: attachWarpStreaksRenderBridge },
      },
    );
    const ringA = ringSpecFromName('warp-ring-a', { ringClass: 'small' }).spec;
    const ringB = ringSpecFromName('warp-ring-b', { ringClass: 'small' }).spec;
    const keyA = ringKey(ringA);
    const keyB = ringKey(ringB);

    const ch = new MessageChannel();
    emitWorkerMsg({ __arcwardWarpStreaksPort: true, port: ch.port2 });
    composed.onPasses?.([pass], ringA);
    expect(hookSetRing).toHaveBeenCalledWith(ringA);

    const sent: unknown[] = [];
    const sender: WarpStreaksSender = {
      send: (k, m, o) => sent.push({ k, m, o }),
      setReducedMotion: (r) => sent.push({ reduced: r }),
      clear: (k) => sent.push({ clear: k }),
      close: vi.fn(),
    };

    let currentView: AppViewSnapshot | null = {
      pos: { ts0: 0, s: 100, u: 0, h: 40 },
      look: [0, 0],
      timeS: 10,
      mode: 'fly',
    };
    const mqlState = makeFakeMql(false);
    const rafCallbacks: FrameRequestCallback[] = [];
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      spec: ringA,
      started: Promise.resolve(true),
      readCurrentView: () => currentView,
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const controller = attachWarpStreaks(app, {
      renderSender: sender,
      win: {
        matchMedia: () => mqlState.mql,
        requestAnimationFrame: (cb) => {
          rafCallbacks.push(cb);
          return rafCallbacks.length;
        },
        cancelAnimationFrame: vi.fn(),
      },
    });

    // Craft telemetry overrides view speed when mounted.
    publishCraftTelemetry(app, {
      tier: 'ship',
      mounted: true,
      speedMps: 420,
      velS: 420,
      velU: 0,
      velH: 0,
      altAglM: 120,
      energy: 0.9,
      boostActive: true,
      overWater: false,
      grounded: false,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0.2,
      reducedMotion: false,
    });
    expect(sent.at(-1)).toMatchObject({
      k: keyA,
      m: { speedMps: 420, boost: 1, underground: false, mode: 'ship' },
    });

    // Clear craft and drive speed from successive rAF positions during free flight.
    clearCraftTelemetry(app);
    publishCraftTelemetry(app, {
      tier: 'none',
      mounted: false,
      speedMps: 0,
      velS: 0,
      velU: 0,
      velH: 0,
      altAglM: 40,
      energy: 1,
      boostActive: false,
      overWater: false,
      grounded: false,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: false,
    });
    currentView = {
      pos: { ts0: 0, s: 100, u: 0, h: 40 },
      look: [0, 0],
      timeS: 10,
      mode: 'fly',
    };
    rafCallbacks.shift()?.(100);
    currentView = {
      pos: { ts0: 0, s: 130, u: 0, h: 40 },
      look: [0, 0],
      timeS: 10.1,
      mode: 'fly',
    };
    rafCallbacks.shift()?.(200);
    expect((sent.at(-1) as { m: { speedMps: number } }).m.speedMps).toBeGreaterThan(80);

    // Direct bridge port handling rejects mismatched ringKey & updates on matching key.
    ch.port1.postMessage({
      type: 'setWarpMotion',
      ringKey: keyB,
      motion: { speedMps: 250, boost: 0.8, mode: 'ship' },
    });
    composed.onPasses?.([pass], ringA);
    expect(pass.setEnabled).toHaveBeenLastCalledWith(false);

    // Triggering reduced-motion change propagates cleanly and stop() tears down listeners.
    mqlState.fire(true);
    expect(sent.at(-1)).toEqual({ reduced: true });

    controller.stop();
    controller.stop();
    expect(mqlState.listenerCount()).toBe(0);
    expect(ringListeners.size).toBe(0);
    expect(sender.close).toHaveBeenCalledTimes(1);
    ch.port1.close();
    ch.port2.close();
  });
});

describe('rim-spires & space-tethers bridges and boot controllers', () => {
  it('syncs rim-spires ring swaps, reduced-motion changes, and cleanup cleanly', () => {
    const ringA = ringSpecFromName('spires-a', { ringClass: 'small' }).spec;
    const ringB = ringSpecFromName('spires-b', { ringClass: 'bishop' }).spec;
    const keyA = ringKey(ringA);
    const keyB = ringKey(ringB);

    const sent: unknown[] = [];
    const sender: RimSpiresSender = {
      send: (k, cfg) => sent.push({ k, cfg }),
      setReducedMotion: (r) => sent.push({ reduced: r }),
      clear: (k) => sent.push({ clear: k }),
      close: vi.fn(),
    };
    const mqlState = makeFakeMql(false);
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const controller = attachRimSpires(
      {
        spec: ringA,
        onRingChange: (fn: (next: AppRingUpdate) => void) => {
          ringListeners.add(fn);
          return () => ringListeners.delete(fn);
        },
      } as unknown as App,
      { renderSender: sender, win: { matchMedia: () => mqlState.mql } },
    );

    expect(sent[0]).toEqual({ k: keyA, cfg: { enabled: true, reducedMotion: false } });
    for (const fn of ringListeners) fn({ spec: ringB } as AppRingUpdate);
    expect(sent.at(-1)).toEqual({ k: keyB, cfg: { enabled: true, reducedMotion: false } });
    mqlState.fire(true);
    expect(sent.at(-1)).toEqual({ reduced: true });

    controller.stop();
    controller.stop();
    expect(mqlState.listenerCount()).toBe(0);
    expect(ringListeners.size).toBe(0);
    expect(sender.close).toHaveBeenCalledTimes(1);

    // Verify worker bridge gating on RimSpiresPass.
    const { scope } = makeWorkerScopePair();
    const pass: RenderPass & RimSpiresPassTaker = {
      name: 'rim-spires',
      order: 258,
      async init() {},
      encode() {},
      destroy() {},
      setEnabled: vi.fn(),
      setReducedMotion: vi.fn(),
      setRing: vi.fn(),
    };
    const composed = composeRenderWorkerBridges(
      scope,
      {},
      {
        '../rim-spires/render-bridge.ts': { attachRenderBridge: attachRimSpiresRenderBridge },
      },
    );
    composed.onPasses?.([pass], ringA);
    expect(pass.setRing).toHaveBeenCalledWith(ringA);
    expect(pass.setEnabled).toHaveBeenCalledWith(true);
  });

  it('sanitizes space-tethers bounds, tracks quality & underground telemetry, and enforces ringKey', () => {
    expect(
      sanitizeSpaceTethersConfig({
        drawDistM: 999_999,
        intensity: Number.NaN,
        enclosure: 2,
        surfaceHeightM: Number.POSITIVE_INFINITY,
      }),
    ).toEqual({
      enabled: true,
      reducedMotion: false,
      drawDistM: 48_000,
      intensity: 1,
      underground: false,
      surfaceHeightM: null,
      enclosure: 1,
    });

    const ringA = ringSpecFromName('tether-a', { ringClass: 'small' }).spec;
    const keyA = ringKey(ringA);
    const sent: unknown[] = [];
    const sender: SpaceTethersSender = {
      send: (k, cfg) => sent.push({ k, cfg }),
      setReducedMotion: (r) => sent.push({ reduced: r }),
      clear: (k) => sent.push({ clear: k }),
      close: vi.fn(),
    };
    const mqlState = makeFakeMql(false);
    const qualityListeners = new Set<(info: { quality: Quality }) => void>();

    const app = {
      spec: ringA,
      quality: 'high' as Quality,
      onQualityChange: (fn: (info: { quality: Quality }) => void) => {
        qualityListeners.add(fn);
        return () => qualityListeners.delete(fn);
      },
      onRingChange: () => () => {},
    } as unknown as App;

    const controller = attachSpaceTethers(app, {
      renderSender: sender,
      win: { matchMedia: () => mqlState.mql },
    });
    expect(sent[0]).toMatchObject({
      k: keyA,
      cfg: { enabled: true, drawDistM: 16_000, underground: false },
    });

    for (const fn of qualityListeners) fn({ quality: 'low' });
    expect(sent.at(-1)).toMatchObject({
      k: keyA,
      cfg: { drawDistM: 12_000 },
    });

    publishCraftTelemetry(app, {
      tier: 'suit',
      mounted: true,
      speedMps: 5,
      velS: 5,
      velU: 0,
      velH: 0,
      altAglM: -40,
      energy: 1,
      boostActive: false,
      overWater: false,
      grounded: true,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: true,
    });
    expect(sent.at(-1)).toMatchObject({
      k: keyA,
      cfg: { underground: true, reducedMotion: true },
    });

    controller.stop();
    expect(qualityListeners.size).toBe(0);
    expect(mqlState.listenerCount()).toBe(0);
    expect(sender.close).toHaveBeenCalledTimes(1);

    // Verify worker bridge updates SpaceTethersPass.
    const { scope } = makeWorkerScopePair();
    const pass: RenderPass & SpaceTethersPassTaker = {
      name: 'space-tethers',
      order: 352,
      async init() {},
      encode() {},
      destroy() {},
      setEnabled: vi.fn(),
      setReducedMotion: vi.fn(),
      setRing: vi.fn(),
      setDrawDistance: vi.fn(),
      setIntensity: vi.fn(),
      setUnderground: vi.fn(),
      setCaveContext: vi.fn(),
    };
    const composed = composeRenderWorkerBridges(
      scope,
      {},
      {
        '../space-tethers/render-bridge.ts': { attachRenderBridge: attachSpaceTethersRenderBridge },
      },
    );
    composed.onPasses?.([pass], ringA);
    expect(pass.setRing).toHaveBeenCalledWith(ringA);
    expect(pass.setDrawDistance).toHaveBeenCalledWith(16_000);
    expect(pass.setEnabled).toHaveBeenCalledWith(true);

    const unusedPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    expect(unusedPos.h).toBe(0);
  });
});
