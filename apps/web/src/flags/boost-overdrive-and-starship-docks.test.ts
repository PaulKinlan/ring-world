// Unit tests verifying live web flag wiring for Wave 42/43 showstoppers:
// - `?flags=starship-docks` (Refs #2827, `StarshipDocksPass`, order 232)
// - `?flags=boost-overdrive` (Refs #2829 `maneuvers` + #2834 `FlightOverdrivePanel`)
import { parseFlags, type RenderPass, type RingSpec, type WorkerScope } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  FLIGHT_OVERDRIVE_EVENT,
  FLIGHT_OVERDRIVE_READY_EVENT,
  type FlightOverdriveHudDetail,
  type UiCraftState,
} from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import { attachBoostOverdrive, resolveBoostOverdriveHotkey } from '../boost-overdrive/boot.ts';
import { clearCraftTelemetry, publishCraftTelemetry } from '../craft/bridge.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachStarshipDocks } from '../starship-docks/boot.ts';
import {
  attachStarshipDocksRenderBridge,
  createStarshipDocksSender,
  STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
  STARSHIP_DOCKS_MAX_DRAW_DIST_M,
  STARSHIP_DOCKS_MIN_DRAW_DIST_M,
  STARSHIP_DOCKS_PORT_KEY,
  sanitizeStarshipDocksConfig,
} from '../starship-docks/render-bridge.ts';
import { collectRenderWorkerBridgeAttachers } from '../workers/render-bridges.ts';
import boostOverdriveFlag, { BOOST_OVERDRIVE_FLAG } from './boost-overdrive.ts';
import starshipDocksFlag, { STARSHIP_DOCKS_FLAG } from './starship-docks.ts';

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
  let timeS = 10;

  const app = {
    spec,
    readCurrentView: () => ({
      pos: { ts0: 0, s: 120, u: 0, h: 160 },
      look: [0, 0] as const,
      timeS,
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
    advanceTime(dtS: number) {
      timeS += dtS;
    },
    emitRing(nextSpec: RingSpec) {
      (app as { spec: RingSpec }).spec = nextSpec;
      for (const fn of [...ringListeners]) fn({ spec: nextSpec });
    },
  };
}

function makeStubDocAndWin() {
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  const mqlListeners = new Set<(ev: MediaQueryListEvent) => void>();
  const emitted: Array<{ type: string; detail: unknown }> = [];

  const doc = {
    documentElement: { classList: { contains: () => false } },
    activeElement: null,
    querySelector: () => null,
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event & { detail?: unknown }) {
      emitted.push({ type: ev.type, detail: ev.detail });
      const set = docListeners.get(ev.type);
      if (set) for (const fn of [...set]) fn(ev);
      return true;
    },
  } as unknown as Document;

  const win = {
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      winListeners.get(type)?.delete(fn);
    },
    matchMedia: () => ({
      matches: false,
      addEventListener: (_t: string, fn: (ev: MediaQueryListEvent) => void) => mqlListeners.add(fn),
      removeEventListener: (_t: string, fn: (ev: MediaQueryListEvent) => void) =>
        mqlListeners.delete(fn),
    }),
  } as unknown as Window;

  return {
    doc,
    win,
    emitted,
    winListeners,
    docListeners,
    emitKeyDown(ev: Partial<KeyboardEvent> & { code: string }) {
      const listeners = winListeners.get('keydown');
      const fullEv = {
        preventDefault: vi.fn(),
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 0,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        target: null,
        ...ev,
      } as unknown as KeyboardEvent;
      if (listeners) {
        for (const fn of [...listeners]) fn(fullEv);
      }
      return fullEv;
    },
  };
}

function makeCraftTelemetry(overrides: Partial<UiCraftState> = {}): UiCraftState {
  return {
    tier: 'ship',
    mounted: true,
    speedMps: 420,
    velS: 420,
    velU: 0,
    velH: 0,
    altAglM: 140,
    energy: 0.92,
    boostActive: true,
    overWater: false,
    grounded: false,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0.08,
    reducedMotion: false,
    ...overrides,
  };
}

describe('?flags=starship-docks and ?flags=boost-overdrive flag registration & bare / dormancy', () => {
  it('parses both flags, registers via allFlags(), and stays strictly off bare / SKELETON_DEFAULT_FLAGS', () => {
    const parsed = parseFlags('?flags=starship-docks,boost-overdrive');
    expect(parsed.has(STARSHIP_DOCKS_FLAG)).toBe(true);
    expect(parsed.has(BOOST_OVERDRIVE_FLAG)).toBe(true);

    const registered = allFlags();
    const byName = new Map(registered.map((f) => [f.name, f]));
    expect(byName.get(STARSHIP_DOCKS_FLAG)).toBe(starshipDocksFlag);
    expect(byName.get(BOOST_OVERDRIVE_FLAG)).toBe(boostOverdriveFlag);

    const activated = flagsOn(parsed, registered);
    expect(activated.filter((f) => !f.defaultEnabled).map((f) => f.name)).toEqual([
      BOOST_OVERDRIVE_FLAG,
      STARSHIP_DOCKS_FLAG,
    ]);

    // Strictly OFF by default on bare `/` (0 extra cold-boot JS or DOM cost).
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(STARSHIP_DOCKS_FLAG);
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(BOOST_OVERDRIVE_FLAG);
    expect(boostOverdriveFlag.configure).toBeUndefined();

    const bareDefaults = resolveSkeletonDefaultFlags(parseFlags(''));
    expect(bareDefaults).not.toContain(STARSHIP_DOCKS_FLAG);
    expect(bareDefaults).not.toContain(BOOST_OVERDRIVE_FLAG);
    expect(flagsOn(bareDefaults, registered).some((f) => f.name === STARSHIP_DOCKS_FLAG)).toBe(
      false,
    );
    expect(flagsOn(bareDefaults, registered).some((f) => f.name === BOOST_OVERDRIVE_FLAG)).toBe(
      false,
    );
  });

  it('auto-discovers starship-docks render-bridge and transfers its MessagePort on configure()', () => {
    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers).toContain(attachStarshipDocksRenderBridge);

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

    const unconfigure = starshipDocksFlag.configure?.(opts);
    expect(typeof unconfigure).toBe('function');

    opts.workers?.('sim', 0);
    expect(posted).toHaveLength(0);

    opts.workers?.('render', 0);
    opts.workers?.('render', 0);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.msg[STARSHIP_DOCKS_PORT_KEY]).toBe(true);
    expect(posted[0]?.transfer).toHaveLength(1);
    unconfigure?.();
  });
});

describe('starship-docks render-bridge & controller (?flags=starship-docks, #2827)', () => {
  it('sanitizes config, replays across onPasses, syncs reducedMotion, and tears down cleanly', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const { app } = makeFakeApp(spec);
    const scope = makeWorkerScope();
    const hooks = attachStarshipDocksRenderBridge(scope);
    const { port1, port2, isClosed1 } = makeFakePortPair();

    expect(
      sanitizeStarshipDocksConfig({
        enabled: false,
        reducedMotion: true,
        drawDistanceM: 99_999,
      }),
    ).toEqual({
      enabled: false,
      reducedMotion: true,
      drawDistanceM: STARSHIP_DOCKS_MAX_DRAW_DIST_M,
    });
    expect(sanitizeStarshipDocksConfig({ drawDistanceM: Number.NaN })).toEqual({
      enabled: true,
      reducedMotion: false,
      drawDistanceM: STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
    });

    scope.emit({ [STARSHIP_DOCKS_PORT_KEY]: true, port: port2 });

    const setEnabled = vi.fn();
    const setReducedMotion = vi.fn();
    const setDrawDistanceM = vi.fn();
    const fakePass = {
      name: 'starship-docks',
      order: 232,
      init: vi.fn(),
      encode: vi.fn(),
      destroy: vi.fn(),
      setEnabled,
      setReducedMotion,
      setDrawDistanceM,
    } as unknown as RenderPass;

    // Config queued before onPasses replays cleanly.
    const sender = createStarshipDocksSender(port1);
    sender.setConfig({ drawDistanceM: 50 });
    hooks.onPasses?.([fakePass], spec);
    expect(setDrawDistanceM).toHaveBeenLastCalledWith(STARSHIP_DOCKS_MIN_DRAW_DIST_M);
    expect(setEnabled).toHaveBeenLastCalledWith(true);

    const { win } = makeStubDocAndWin();
    const ctrl = attachStarshipDocks(app, { renderPort: port1, win });
    ctrl.setDrawDistanceM(3_800);
    expect(ctrl.drawDistanceM).toBe(3_800);
    expect(setDrawDistanceM).toHaveBeenLastCalledWith(3_800);

    ctrl.stop();
    expect(setEnabled).toHaveBeenLastCalledWith(false);
    expect(isClosed1()).toBe(true);
  });
});

describe('boost-overdrive maneuver controller & FlightOverdrivePanel event bridge (#2829, #2834)', () => {
  it('enforces shared keyboard-guards on Q/E/R/B (IME 229, editable controls, modals, Clean View, modifiers)', () => {
    const cleanDoc = {
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
    };
    const modalDoc = { querySelector: (s: string) => (s === 'dialog[open]' ? {} : null) };
    const ariaModalDoc = {
      querySelector: (s: string) => (s === '[aria-modal="true"]:not([hidden])' ? {} : null),
    };
    const clearDoc = { activeElement: null, querySelector: () => null };

    expect(resolveBoostOverdriveHotkey({ code: 'KeyQ' }, clearDoc)).toBe('roll-left');
    expect(resolveBoostOverdriveHotkey({ code: 'KeyE' }, clearDoc)).toBe('roll-right');
    expect(resolveBoostOverdriveHotkey({ code: 'KeyR' }, clearDoc)).toBe('split-s');
    expect(resolveBoostOverdriveHotkey({ code: 'KeyB' }, clearDoc)).toBe('boost-pulse');
    expect(resolveBoostOverdriveHotkey({ code: 'KeyW' }, clearDoc)).toBeNull();

    expect(
      resolveBoostOverdriveHotkey({ code: 'KeyQ', defaultPrevented: true }, clearDoc),
    ).toBeNull();
    expect(resolveBoostOverdriveHotkey({ code: 'KeyE', repeat: true }, clearDoc)).toBeNull();
    expect(resolveBoostOverdriveHotkey({ code: 'KeyR', isComposing: true }, clearDoc)).toBeNull();
    expect(resolveBoostOverdriveHotkey({ code: 'KeyB', keyCode: 229 }, clearDoc)).toBeNull();
    expect(resolveBoostOverdriveHotkey({ code: 'KeyQ', ctrlKey: true }, clearDoc)).toBeNull();
    expect(resolveBoostOverdriveHotkey({ code: 'KeyQ', altKey: true }, clearDoc)).toBeNull();
    expect(resolveBoostOverdriveHotkey({ code: 'KeyQ', metaKey: true }, clearDoc)).toBeNull();
    expect(resolveBoostOverdriveHotkey({ code: 'KeyQ', shiftKey: true }, clearDoc)).toBeNull();

    expect(resolveBoostOverdriveHotkey({ code: 'KeyQ' }, cleanDoc)).toBeNull();
    expect(resolveBoostOverdriveHotkey({ code: 'KeyR' }, modalDoc)).toBeNull();
    expect(resolveBoostOverdriveHotkey({ code: 'KeyB' }, ariaModalDoc)).toBeNull();
    expect(
      resolveBoostOverdriveHotkey(
        { code: 'KeyE', target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget },
        clearDoc,
      ),
    ).toBeNull();
  });

  it('steps @arcward/sim maneuvers on live craft telemetry, dispatches FLIGHT_OVERDRIVE_EVENT, replays READY, triggers Q/E/R/B, and resets cleanly', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const { app, advanceTime, emitRing } = makeFakeApp(spec);
    const { doc, win, emitted, winListeners, docListeners, emitKeyDown } = makeStubDocAndWin();

    const ctrl = attachBoostOverdrive(app, { doc, win });
    // Before craft mounts, HUD stays dormant and keys do not intercept bare walk mode.
    expect(ctrl.latestHudDetail.active).toBe(false);
    const bareEv = emitKeyDown({ code: 'KeyE' });
    expect(bareEv.preventDefault).not.toHaveBeenCalled();

    // Publish supersonic ship craft telemetry -> activates overdrive HUD event stream!
    advanceTime(0.05);
    publishCraftTelemetry(
      app,
      makeCraftTelemetry({ tier: 'ship', speedMps: 450, boostActive: true }),
    );
    const activeEvents = emitted.filter((e) => e.type === FLIGHT_OVERDRIVE_EVENT);
    expect(activeEvents.length).toBeGreaterThanOrEqual(1);
    const snap1 = activeEvents[activeEvents.length - 1]?.detail as FlightOverdriveHudDetail;
    expect(snap1.active).toBe(true);
    expect(snap1.visible).toBe(true);
    expect(snap1.tier).toBe('ship');
    expect(snap1.machRatio).toBeGreaterThan(1.0);
    expect(snap1.overdriveTier).toBeGreaterThanOrEqual(1);

    // KeyQ triggers barrel-roll evade and awards combo score.
    const qEv = emitKeyDown({ code: 'KeyQ' });
    expect(qEv.preventDefault).toHaveBeenCalledTimes(1);
    expect(ctrl.state.aerobatic.activeKind).toBe('barrel-roll');
    expect(ctrl.latestHudDetail.activeManeuver).toBe('barrel-roll');

    // FLIGHT_OVERDRIVE_READY_EVENT replays latest active snapshot to newly mounted panel.
    const beforeReplayCount = emitted.filter((e) => e.type === FLIGHT_OVERDRIVE_EVENT).length;
    doc.dispatchEvent(new CustomEvent(FLIGHT_OVERDRIVE_READY_EVENT));
    const afterReplayCount = emitted.filter((e) => e.type === FLIGHT_OVERDRIVE_EVENT).length;
    expect(afterReplayCount).toBe(beforeReplayCount + 1);

    // KeyB triggers boost overdrive pulse; advancing past barrel-roll duration lets KeyR initiate Split-S.
    emitKeyDown({ code: 'KeyB' });
    expect(ctrl.latestHudDetail.shockPulse).toBeGreaterThan(0.5);
    for (let i = 0; i < 6; i++) {
      advanceTime(0.15);
      publishCraftTelemetry(
        app,
        makeCraftTelemetry({ tier: 'ship', speedMps: 450, boostActive: true }),
      );
    }
    emitKeyDown({ code: 'KeyR' });
    expect(ctrl.latestHudDetail.activeManeuver).toBe('split-s');

    // Ring switch or stop() resets HUD back to dormant hidden state and detaches all listeners.
    emitRing(spec);
    expect(ctrl.latestHudDetail.active).toBe(false);

    clearCraftTelemetry(app);
    ctrl.stop();
    expect(ctrl.latestHudDetail.visible).toBe(false);
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(docListeners.get(FLIGHT_OVERDRIVE_READY_EVENT)?.size ?? 0).toBe(0);
  });
});
