// Unit tests verifying live web flag wiring for Wave 41 showstoppers:
// - `?flags=sky-riders` (Refs #2786, `SkyRidersPass`, order 236)
// - `?flags=craft-sonic-cone` (Refs #2787, `CraftSonicConePass`, order 347)
import { parseFlags, type RenderPass, type RingSpec, type WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import type { UiCraftState } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import { clearCraftTelemetry, publishCraftTelemetry } from '../craft/bridge.ts';
import { attachCraftSonicCone, buildSonicConeStateSample } from '../craft-sonic-cone/boot.ts';
import {
  attachCraftSonicConeRenderBridge,
  CRAFT_SONIC_CONE_PORT_KEY,
  createCraftSonicConeSender,
  sanitizeSonicConeCraft,
} from '../craft-sonic-cone/render-bridge.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachSkyRiders } from '../sky-riders/boot.ts';
import {
  attachSkyRidersRenderBridge,
  createSkyRidersSender,
  SKY_RIDERS_DEFAULT_DRAW_DIST_M,
  SKY_RIDERS_MAX_DRAW_DIST_M,
  SKY_RIDERS_MIN_DRAW_DIST_M,
  SKY_RIDERS_PORT_KEY,
  sanitizeSkyRidersConfig,
} from '../sky-riders/render-bridge.ts';
import { collectRenderWorkerBridgeAttachers } from '../workers/render-bridges.ts';
import craftSonicConeFlag, { CRAFT_SONIC_CONE_FLAG } from './craft-sonic-cone.ts';
import skyRidersFlag, { SKY_RIDERS_FLAG } from './sky-riders.ts';

function makeFakePortPair() {
  const listeners1 = new Set<(ev: MessageEvent<unknown>) => void>();
  const listeners2 = new Set<(ev: MessageEvent<unknown>) => void>();
  let closed1 = false;
  let closed2 = false;

  const port1 = {
    postMessage(data: unknown) {
      if (closed1 || closed2) return;
      for (const fn of [...listeners2]) fn({ data } as MessageEvent<unknown>);
    },
    addEventListener(type: string, fn: (ev: MessageEvent<unknown>) => void) {
      if (type === 'message') listeners1.add(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent<unknown>) => void) {
      if (type === 'message') listeners1.delete(fn);
    },
    start() {},
    close() {
      closed1 = true;
      listeners1.clear();
    },
  } as unknown as MessagePort;

  const port2 = {
    postMessage(data: unknown) {
      if (closed1 || closed2) return;
      for (const fn of [...listeners1]) fn({ data } as MessageEvent<unknown>);
    },
    addEventListener(type: string, fn: (ev: MessageEvent<unknown>) => void) {
      if (type === 'message') listeners2.add(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent<unknown>) => void) {
      if (type === 'message') listeners2.delete(fn);
    },
    start() {},
    close() {
      closed2 = true;
      listeners2.clear();
    },
  } as unknown as MessagePort;

  return {
    port1,
    port2,
    isClosed1: () => closed1,
    isClosed2: () => closed2,
  };
}

function makeWorkerScope(): Pick<WorkerScope, 'addEventListener'> & {
  emit(data: unknown): void;
} {
  const listeners = new Set<(ev: MessageEvent<unknown>) => void>();
  return {
    addEventListener(type: string, fn: (ev: MessageEvent<unknown>) => void) {
      if (type === 'message') listeners.add(fn);
    },
    emit(data: unknown) {
      for (const fn of [...listeners]) fn({ data } as MessageEvent<unknown>);
    },
  } as unknown as Pick<WorkerScope, 'addEventListener'> & { emit(data: unknown): void };
}

function makeFakeApp(spec: RingSpec) {
  const ringListeners = new Set<(next: { spec: RingSpec }) => void>();
  let pos = { ts0: 0, s: 120, u: 0, h: 85 };

  const app = {
    spec,
    readCurrentView: () => ({
      pos,
      look: [0, 0] as const,
      timeS: 0,
      mode: 'fly' as const,
    }),
    onRingChange: (fn: (next: { spec: RingSpec }) => void) => {
      ringListeners.add(fn);
      return () => {
        ringListeners.delete(fn);
      };
    },
  } as unknown as App;

  return {
    app,
    setPos(next: { ts0: number; s: number; u: number; h: number }) {
      pos = next;
    },
    emitRing(nextSpec: RingSpec) {
      (app as { spec: RingSpec }).spec = nextSpec;
      for (const fn of [...ringListeners]) fn({ spec: nextSpec });
    },
  };
}

function makeCraftTelemetry(overrides: Partial<UiCraftState> = {}): UiCraftState {
  return {
    tier: 'flycycle',
    mounted: true,
    speedMps: 240,
    velS: 240,
    velU: 0,
    velH: 0,
    altAglM: 80,
    energy: 0.9,
    boostActive: true,
    overWater: false,
    grounded: false,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0.12,
    reducedMotion: false,
    ...overrides,
  };
}

describe('?flags=sky-riders and ?flags=craft-sonic-cone flag registration & bare / dormancy', () => {
  it('parses both flags cleanly, discovers them via allFlags(), and keeps both strictly off bare / defaults', () => {
    const parsedSingleA = parseFlags('?flags=sky-riders');
    const parsedSingleB = parseFlags('?flags=craft-sonic-cone');
    const parsedBoth = parseFlags('?flags=sky-riders,craft-sonic-cone');

    expect(parsedSingleA.has(SKY_RIDERS_FLAG)).toBe(true);
    expect(parsedSingleB.has(CRAFT_SONIC_CONE_FLAG)).toBe(true);
    expect(parsedBoth.has(SKY_RIDERS_FLAG)).toBe(true);
    expect(parsedBoth.has(CRAFT_SONIC_CONE_FLAG)).toBe(true);

    const registered = allFlags();
    const byName = new Map(registered.map((f) => [f.name, f]));
    expect(byName.get(SKY_RIDERS_FLAG)).toBe(skyRidersFlag);
    expect(byName.get(CRAFT_SONIC_CONE_FLAG)).toBe(craftSonicConeFlag);

    const activated = flagsOn(parsedBoth, registered);
    expect(activated.filter((f) => !f.defaultEnabled).map((f) => f.name)).toEqual([
      CRAFT_SONIC_CONE_FLAG,
      SKY_RIDERS_FLAG,
    ]);

    // Strictly OFF by default on bare `/` (0 extra cold-boot JS or GPU cost).
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(SKY_RIDERS_FLAG);
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(CRAFT_SONIC_CONE_FLAG);

    const bareDefaults = resolveSkeletonDefaultFlags(parseFlags(''));
    expect(bareDefaults).not.toContain(SKY_RIDERS_FLAG);
    expect(bareDefaults).not.toContain(CRAFT_SONIC_CONE_FLAG);

    const bareActive = flagsOn(bareDefaults, registered);
    expect(bareActive.some((f) => f.name === SKY_RIDERS_FLAG)).toBe(false);
    expect(bareActive.some((f) => f.name === CRAFT_SONIC_CONE_FLAG)).toBe(false);
  });

  it('auto-discovers both render bridges in workers/render-bridges.ts', () => {
    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers).toContain(attachSkyRidersRenderBridge);
    expect(attachers).toContain(attachCraftSonicConeRenderBridge);
  });

  it('transfers dedicated MessagePorts to the render worker on configure() and cleans up cleanly on teardown', () => {
    for (const { flag, key } of [
      { flag: skyRidersFlag, key: SKY_RIDERS_PORT_KEY },
      { flag: craftSonicConeFlag, key: CRAFT_SONIC_CONE_PORT_KEY },
    ]) {
      const posted: Array<{ msg: Record<string, unknown>; transfer: unknown[] }> = [];
      const fakeRenderWorker = {
        postMessage(msg: Record<string, unknown>, transfer: unknown[] = []) {
          posted.push({ msg, transfer });
        },
      } as unknown as Worker;
      const fakeSimWorker = { postMessage: vi.fn() } as unknown as Worker;

      const opts: AppOptions = {
        canvas: {} as HTMLCanvasElement,
        message: {} as HTMLElement,
        workers: (kind) => (kind === 'render' ? fakeRenderWorker : fakeSimWorker),
      };

      const unconfigure = flag.configure?.(opts);
      expect(typeof unconfigure).toBe('function');

      // Calling workers('sim', 0) must not post the render port; calling workers('render', 0) transfers it once.
      opts.workers?.('sim', 0);
      expect(posted).toHaveLength(0);

      opts.workers?.('render', 0);
      opts.workers?.('render', 0);
      expect(posted).toHaveLength(1);
      expect(posted[0]?.msg[key]).toBe(true);
      expect(posted[0]?.transfer).toHaveLength(1);

      unconfigure?.();
    }
  });
});

describe('sky-riders render-bridge & controller (?flags=sky-riders, #2786)', () => {
  it('sanitizes config, forwards reducedMotion/drawDistanceM/enabled to SkyRidersPass, and replays across onPasses', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const scope = makeWorkerScope();
    const hooks = attachSkyRidersRenderBridge(scope);
    const { port1, port2, isClosed1 } = makeFakePortPair();

    scope.emit({ [SKY_RIDERS_PORT_KEY]: true, port: port2 });

    expect(
      sanitizeSkyRidersConfig({
        enabled: false,
        reducedMotion: true,
        drawDistanceM: 99_999,
      }),
    ).toEqual({
      enabled: false,
      reducedMotion: true,
      drawDistanceM: SKY_RIDERS_MAX_DRAW_DIST_M,
    });
    expect(sanitizeSkyRidersConfig({ drawDistanceM: Number.NaN })).toEqual({
      enabled: true,
      reducedMotion: false,
      drawDistanceM: SKY_RIDERS_DEFAULT_DRAW_DIST_M,
    });

    const setEnabled = vi.fn();
    const setReducedMotion = vi.fn();
    const setDrawDistanceM = vi.fn();
    const fakePass = {
      name: 'sky-riders',
      order: 236,
      init: vi.fn(),
      encode: vi.fn(),
      destroy: vi.fn(),
      setEnabled,
      setReducedMotion,
      setDrawDistanceM,
    } as unknown as RenderPass;

    // Config sent before onPasses must replay once passes attach.
    const sender = createSkyRidersSender(port1);
    sender.setConfig({ enabled: true, reducedMotion: true, drawDistanceM: 120 });

    hooks.onPasses?.([fakePass], spec);
    expect(setReducedMotion).toHaveBeenLastCalledWith(true);
    expect(setDrawDistanceM).toHaveBeenLastCalledWith(SKY_RIDERS_MIN_DRAW_DIST_M);
    expect(setEnabled).toHaveBeenLastCalledWith(true);

    // Clear disables pass cleanly.
    sender.clear();
    expect(setEnabled).toHaveBeenLastCalledWith(false);
    sender.close();
    expect(isClosed1()).toBe(true);
  });

  it('syncs prefers-reduced-motion live and tears down cleanly via attachSkyRiders', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const { app } = makeFakeApp(spec);
    const { port1, port2, isClosed1 } = makeFakePortPair();
    const scope = makeWorkerScope();
    const hooks = attachSkyRidersRenderBridge(scope);

    const setEnabled = vi.fn();
    const setReducedMotion = vi.fn();
    const setDrawDistanceM = vi.fn();
    const fakePass = {
      name: 'sky-riders',
      order: 236,
      init: vi.fn(),
      encode: vi.fn(),
      destroy: vi.fn(),
      setEnabled,
      setReducedMotion,
      setDrawDistanceM,
    } as unknown as RenderPass;

    scope.emit({ [SKY_RIDERS_PORT_KEY]: true, port: port2 });
    hooks.onPasses?.([fakePass], spec);

    const mqlListeners = new Set<(ev: MediaQueryListEvent) => void>();
    const fakeWin = {
      matchMedia: () => ({
        matches: false,
        addEventListener: (_t: string, fn: (ev: MediaQueryListEvent) => void) =>
          mqlListeners.add(fn),
        removeEventListener: (_t: string, fn: (ev: MediaQueryListEvent) => void) =>
          mqlListeners.delete(fn),
      }),
    } as unknown as Window;

    const ctrl = attachSkyRiders(app, { renderPort: port1, win: fakeWin });
    expect(ctrl.enabled).toBe(true);
    expect(ctrl.reducedMotion).toBe(false);
    expect(setEnabled).toHaveBeenLastCalledWith(true);
    expect(setReducedMotion).toHaveBeenLastCalledWith(false);

    for (const fn of mqlListeners) fn({ matches: true } as MediaQueryListEvent);
    expect(ctrl.reducedMotion).toBe(true);
    expect(setReducedMotion).toHaveBeenLastCalledWith(true);

    ctrl.setDrawDistanceM(3_200);
    expect(ctrl.drawDistanceM).toBe(3_200);
    expect(setDrawDistanceM).toHaveBeenLastCalledWith(3_200);

    ctrl.stop();
    expect(setEnabled).toHaveBeenLastCalledWith(false);
    expect(isClosed1()).toBe(true);
    expect(mqlListeners.size).toBe(0);
  });
});

describe('craft-sonic-cone mapper, render-bridge & controller (?flags=craft-sonic-cone, #2787)', () => {
  it('stays dormant on unmounted, suit, low-speed, or vacuum frames and wraps cleanly across s = 0 / C when boosting', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const posNearSeam = { ts0: Math.floor(spec.circumferenceM / 64) - 1, s: 60, u: 0, h: 120 };

    // Unmounted / suit / slow flycycle -> dormant 0-draw tier='none'.
    expect(buildSonicConeStateSample(spec, posNearSeam, null).active).toBe(false);
    expect(
      buildSonicConeStateSample(spec, posNearSeam, makeCraftTelemetry({ mounted: false })).active,
    ).toBe(false);
    expect(
      buildSonicConeStateSample(spec, posNearSeam, makeCraftTelemetry({ tier: 'suit' })).active,
    ).toBe(false);
    expect(
      buildSonicConeStateSample(
        spec,
        posNearSeam,
        makeCraftTelemetry({ speedMps: 60, velS: 60, boostActive: false }),
      ).active,
    ).toBe(false);

    // Vacuum world -> dormant 0-draw fast-skip.
    const airless: RingSpec = {
      ...spec,
      atmosphere: { ...spec.atmosphere, density: 0 },
    };
    expect(buildSonicConeStateSample(airless, posNearSeam, makeCraftTelemetry()).active).toBe(
      false,
    );

    // Boosting ship near ring seam wraps apex cleanly past s = C -> ts0 = 0.
    const boostingShip = buildSonicConeStateSample(
      spec,
      posNearSeam,
      makeCraftTelemetry({ tier: 'ship', speedMps: 420, velS: 420, boostActive: true }),
    );
    expect(boostingShip.active).toBe(true);
    expect(boostingShip.craft.tier).toBe('ship');
    expect(boostingShip.craft.craftScaleM).toBe(2.2);
    expect(boostingShip.craft.boostIntensity).toBeGreaterThan(0.9);
    expect(boostingShip.craft.pos.ts0).toBe(0);
    expect(boostingShip.craft.pos.s).toBeGreaterThanOrEqual(0);
    expect(boostingShip.craft.pos.s).toBeLessThan(64);
  });

  it('streams live craft telemetry to CraftSonicConePass, drops stale ring keys, and resets cleanly on stop()', () => {
    const { spec: ringA } = ringSpecFromName('amber-reach');
    const { spec: ringB } = ringSpecFromName('opal-haven');
    const { app, emitRing } = makeFakeApp(ringA);
    const { port1, port2, isClosed1 } = makeFakePortPair();
    const scope = makeWorkerScope();
    const hooks = attachCraftSonicConeRenderBridge(scope);

    const setCraftState = vi.fn();
    const setActive = vi.fn();
    const setReducedMotion = vi.fn();
    const fakePass = {
      name: 'craft-sonic-cone',
      order: 347,
      init: vi.fn(),
      encode: vi.fn(),
      destroy: vi.fn(),
      setCraftState,
      setActive,
      setReducedMotion,
    } as unknown as RenderPass;

    scope.emit({ [CRAFT_SONIC_CONE_PORT_KEY]: true, port: port2 });
    hooks.onPasses?.([fakePass], ringA);

    // Sanitizer rejects NaN/invalid payloads safely.
    expect(
      sanitizeSonicConeCraft({ tier: 'ship', pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 } }).tier,
    ).toBe('none');

    const ctrl = attachCraftSonicCone(app, { renderPort: port1 });
    // Before craft mounts, pass stays dormant.
    expect(setActive).toHaveBeenLastCalledWith(false);

    // Live boosting flycycle telemetry activates CraftSonicConePass immediately.
    publishCraftTelemetry(app, makeCraftTelemetry({ tier: 'flycycle', speedMps: 310, velS: 310 }));
    expect(setActive).toHaveBeenLastCalledWith(true);
    expect(setCraftState).toHaveBeenLastCalledWith(
      expect.objectContaining({
        tier: 'flycycle',
        speedMps: 310,
      }),
    );

    // Stale ring key updates are rejected by the bridge.
    const sender = createCraftSonicConeSender(port1);
    const callsBeforeStale = setCraftState.mock.calls.length;
    sender.send(ringKey(ringB), {
      tier: 'ship',
      pos: { ts0: 0, s: 10, u: 0, h: 50 },
      velS: 500,
      velU: 0,
      velH: 0,
      boostIntensity: 1.2,
    });
    expect(setCraftState.mock.calls.length).toBe(callsBeforeStale);

    // Switching ring replays dormant state until new telemetry arrives.
    hooks.onRing?.(ringB);
    emitRing(ringB);
    expect(setActive).toHaveBeenLastCalledWith(true);

    clearCraftTelemetry(app);
    ctrl.stop();
    expect(setActive).toHaveBeenLastCalledWith(false);
    expect(isClosed1()).toBe(true);
  });
});
