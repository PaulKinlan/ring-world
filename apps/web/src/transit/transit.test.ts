import type { MainToSim, RenderPass, RingPos, RingSpec, WorkerScope } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  ensureGeneratorForSpec,
  getTransitLayout,
  hasWorldGenerator,
  ringContext,
  stationById,
  stationsNear,
  unregisterWorldGenerator,
} from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachTransitBoot,
  shouldIgnoreTransitHotkey,
  TRANSIT_HOTKEY_CODE,
  type TransitRenderBridgePayload,
} from './boot.ts';
import {
  clampShadowFlickerHz,
  computePhysicalCarriageSpeedMps,
  computeTransitRidePhase,
  effectiveGravityG,
  formatStationName,
  isWeightlessRegime,
  resolveEffectiveSegmentStates,
  sampleCompressedRidePose,
  TRANSIT_RIDE_ACTION_EVENT,
  TRANSIT_RIDE_EVENT,
  TRANSIT_RIDE_READY_EVENT,
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
  WCAG_MAX_SHADOW_FLICKER_HZ,
  worstSegmentState,
} from './contract.ts';
import { currentPlatform } from './relay-bridge.ts';
import {
  attachTransitRideRenderBridge,
  createTransitRideSender,
  isTransitRidePortMessage,
  type TransitRideRenderTelemetry,
} from './render-bridge.ts';

class FakeEventTarget extends EventTarget {}

function createFakeDoc(
  opts: {
    cleanRoot?: boolean;
    cleanUi?: boolean;
    openDialog?: boolean;
    ownTransitDialog?: boolean;
    activeTag?: string;
  } = {},
): Document {
  const target = new FakeEventTarget();
  const doc = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    activeElement: opts.activeTag ? { tagName: opts.activeTag } : null,
    documentElement: {
      classList: { contains: (cls: string) => cls === 'aw-clean' && Boolean(opts.cleanRoot) },
    },
    querySelector: (selector: string) => {
      if (selector === '.aw-ui.aw-clean') return opts.cleanUi ? {} : null;
      if (selector === 'dialog[open]') return opts.openDialog ? {} : null;
      if (selector === 'dialog.aw-transit-dialog[open]') {
        return opts.ownTransitDialog ? {} : null;
      }
      return null;
    },
  };
  return doc as unknown as Document;
}

function createFakeWin(reducedMotion = false): Window {
  const target = new FakeEventTarget();
  const timers = new Set<ReturnType<typeof setInterval>>();
  return {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    matchMedia: (q: string) => ({
      matches: reducedMotion && q.includes('prefers-reduced-motion'),
    }),
    setInterval: (fn: () => void, ms: number) => {
      const id = setInterval(fn, ms);
      timers.add(id);
      return id;
    },
    clearInterval: (id: ReturnType<typeof setInterval>) => {
      timers.delete(id);
      clearInterval(id);
    },
  } as unknown as Window;
}

function fakeKeyEvent(overrides: Record<string, unknown> = {}): KeyboardEvent {
  return {
    code: TRANSIT_HOTKEY_CODE,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault: () => {},
    ...overrides,
  } as unknown as KeyboardEvent;
}

interface MockAppHarness {
  readonly app: App;
  readonly sentSim: MainToSim[];
  setPos(pos: RingPos): void;
  triggerRingChange(nextSpec: RingSpec): void;
}

function createMockApp(initialSpec: RingSpec, initialPos: RingPos): MockAppHarness {
  let activePos = initialPos;
  const sentSim: MainToSim[] = [];
  const ringListeners = new Set<(next: AppRingUpdate) => void>();

  const app = {
    spec: initialSpec,
    flags: ['transit'],
    sim: {
      send(msg: MainToSim) {
        sentSim.push(msg);
      },
    },
    exitPointerLock: () => {},
    readLiveView: () => ({ tick: 1, pos: activePos, look: [0, 0] as const }),
    readCurrentView: () => ({
      pos: activePos,
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
    onRingChange: (listener: (next: AppRingUpdate) => void) => {
      ringListeners.add(listener);
      return () => ringListeners.delete(listener);
    },
  } as unknown as App;

  return {
    app,
    sentSim,
    setPos(pos: RingPos) {
      activePos = pos;
    },
    triggerRingChange(nextSpec: RingSpec) {
      const update: AppRingUpdate = {
        spec: nextSpec,
        address: { name: nextSpec.name } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 12 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: initialSpec.ringClass,
        toClass: nextSpec.ringClass,
        keepView: false,
      };
      for (const l of ringListeners) l(update);
    },
  };
}

describe('transit/contract + keyboard guards (#1355)', () => {
  it('clamps shadow flicker strictly below 3 Hz WCAG threshold and zeroes under reduced motion', () => {
    expect(WCAG_MAX_SHADOW_FLICKER_HZ).toBe(2.5);
    expect(clampShadowFlickerHz(14, false)).toBe(2.5);
    expect(clampShadowFlickerHz(1.2, false)).toBe(1.2);
    expect(clampShadowFlickerHz(2.0, true)).toBe(0);
    expect(clampShadowFlickerHz(Number.NaN, false)).toBe(0);
  });

  it('models tube ~1g gravity vs anti-spinward rim-express weightlessness', () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const tubeSpeed = computePhysicalCarriageSpeedMps(spec, 'spinward', false, 0, 0.5);
    const tubeG = effectiveGravityG(spec, tubeSpeed, 0);
    expect(tubeG).toBeGreaterThanOrEqual(0.75);

    const rimSpeed = computePhysicalCarriageSpeedMps(spec, 'anti-spinward', true, 120_000, 0.5);
    const rimAntiSpinG = effectiveGravityG(spec, rimSpeed, 120_000);
    expect(isWeightlessRegime(rimAntiSpinG)).toBe(true);
    expect(rimAntiSpinG).toBe(0);
  });

  it('guards KeyZ hotkey against editable controls, modifiers, clean-view, and foreign modals', () => {
    expect(shouldIgnoreTransitHotkey(fakeKeyEvent(), createFakeDoc())).toBe(false);
    expect(
      shouldIgnoreTransitHotkey(
        fakeKeyEvent(),
        createFakeDoc({ openDialog: true, ownTransitDialog: true }),
      ),
    ).toBe(false);

    expect(shouldIgnoreTransitHotkey(fakeKeyEvent({ code: 'KeyT' }), createFakeDoc())).toBe(true);
    expect(shouldIgnoreTransitHotkey(fakeKeyEvent({ repeat: true }), createFakeDoc())).toBe(true);
    expect(shouldIgnoreTransitHotkey(fakeKeyEvent({ ctrlKey: true }), createFakeDoc())).toBe(true);
    expect(shouldIgnoreTransitHotkey(fakeKeyEvent({ shiftKey: true }), createFakeDoc())).toBe(true);
    expect(shouldIgnoreTransitHotkey(fakeKeyEvent(), createFakeDoc({ activeTag: 'INPUT' }))).toBe(
      true,
    );
    expect(
      shouldIgnoreTransitHotkey(
        fakeKeyEvent({ target: { isContentEditable: true } }),
        createFakeDoc(),
      ),
    ).toBe(true);
    expect(shouldIgnoreTransitHotkey(fakeKeyEvent(), createFakeDoc({ cleanRoot: true }))).toBe(
      true,
    );
    expect(shouldIgnoreTransitHotkey(fakeKeyEvent(), createFakeDoc({ cleanUi: true }))).toBe(true);
    expect(
      shouldIgnoreTransitHotkey(
        fakeKeyEvent(),
        createFakeDoc({ openDialog: true, ownTransitDialog: false }),
      ),
    ).toBe(true);
  });
});

describe('transit/boot end-to-end controller (#1355)', () => {
  it('refreshes a stationary cold alpine spawn without exposing the fallback FOM hub', async () => {
    const generator = 'alpine-fjord-v1';
    const { spec } = ringSpecFromName(
      'umber-reach',
      { ringClass: 'orbital', generator },
      { classAtmosphere: true },
    );
    const warm = hasWorldGenerator(generator);
    unregisterWorldGenerator(generator);
    const harness = createMockApp(spec, { ts0: 107742586, s: 9, u: -483771, h: 94 });
    const boot = attachTransitBoot(harness.app, {
      doc: createFakeDoc(),
      win: createFakeWin(),
      intervalMs: 0,
    });
    try {
      const fom = () => boot.getSnapshot().stations?.find((s) => s.id === 'st:290:0');
      expect(fom()).toBeUndefined();
      await vi.waitFor(() => expect(fom()?.kind).toBe('buried-undercroft'));
    } finally {
      boot.stop();
      if (warm) await ensureGeneratorForSpec(spec);
      else unregisterWorldGenerator(generator);
    }
  });

  it('publishes once a second at rest but detects movement at the normal polling cadence', () => {
    const pos = { ts0: 0, s: 0, u: 0, h: 12 };
    const harness = createMockApp(ringSpecFromName('amber-arc').spec, pos);
    const doc = createFakeDoc();
    const win = createFakeWin();
    vi.useFakeTimers();
    try {
      const boot = attachTransitBoot(harness.app, { doc, win });
      const publish = vi.fn();
      doc.addEventListener(TRANSIT_RIDE_EVENT, publish);
      vi.advanceTimersByTime(1000);
      expect(publish).toHaveBeenCalledTimes(1);
      harness.setPos({ ...pos, s: 100 });
      vi.advanceTimersByTime(100);
      expect(publish).toHaveBeenCalledTimes(2);
      boot.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('discovers stations by strict proximity, replays on ready, and toggles selector via KeyZ', () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const ctx = ringContext(spec);
    const layout = getTransitLayout(ctx);
    const searchRadiusM = Math.hypot(layout.cellSpanS * 1.5, ctx.halfWidthM + 1000);
    const nearby = stationsNear(ctx, { ts0: 0, s: 0, u: 0, h: 12 }, searchRadiusM);
    const first = nearby[0];
    if (!first) throw new Error('expected nearby transit stations on amber-arc');
    expect(nearby.length).toBeGreaterThan(1);
    const farAwayPos: RingPos = {
      ts0: first.surfacePos.ts0 + 20,
      s: 0,
      u: 1000,
      h: first.surfacePos.h + 50,
    };

    const doc = createFakeDoc();
    const win = createFakeWin(false);
    const events: TransitRidePanelDetail[] = [];
    doc.addEventListener(TRANSIT_RIDE_EVENT, (ev) => {
      events.push((ev as CustomEvent<TransitRidePanelDetail>).detail);
    });

    const harness = createMockApp(spec, farAwayPos);
    const boot = attachTransitBoot(harness.app, {
      doc,
      win,
      intervalMs: 0,
      strictProximityOnly: true,
    });

    // Strict proximity away from hubs unlocks zero stations initially.
    const initial = boot.getSnapshot();
    expect(initial.active).toBe(true);
    expect((initial.stations ?? []).some((s) => s.unlocked)).toBe(false);

    // Move right beside the first station -> proximity unlocks it cleanly.
    const targetPos = first.kind === 'buried-undercroft' ? first.vaultPos : first.surfacePos;
    harness.setPos(targetPos);
    boot.tick(0.1);
    expect(boot.getSnapshot().stations?.some((s) => s.id === first.id && s.unlocked)).toBe(true);

    // Panel late-mount READY replay + KeyZ toggle.
    const countBeforeReady = events.length;
    doc.dispatchEvent(new CustomEvent(TRANSIT_RIDE_READY_EVENT));
    expect(events.length).toBe(countBeforeReady + 1);

    const pressKeyZ = () => {
      const ev = new Event('keydown', { cancelable: true });
      Object.assign(ev, {
        code: TRANSIT_HOTKEY_CODE,
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      });
      win.dispatchEvent(ev);
    };

    pressKeyZ();
    expect(boot.getSnapshot().openDialog).toBe(true);
    pressKeyZ();
    expect(boot.getSnapshot().openDialog).toBe(false);

    boot.stop();
    expect(boot.getSnapshot().active).toBe(false);
  });

  it('tracks the visited platform, boards a rim express and returns to the tube hub on foot', () => {
    const spec = ringSpecFromName(
      'umber-reach',
      { ringClass: 'orbital', generator: 'ring-v1' },
      { classAtmosphere: true },
    ).spec;
    const ctx = ringContext(spec);
    const hub = stationById(ctx, 'st:290:0');
    const rim = stationById(ctx, 'st:292:2');
    if (!hub || !rim) throw new Error('Missing express stations');
    const harness = createMockApp(spec, hub.surfacePos);
    const doc = createFakeDoc();
    const boot = attachTransitBoot(harness.app, { doc, win: createFakeWin(), intervalMs: 0 });
    const platform = () => currentPlatform(harness.app, spec);
    expect(platform()?.timetable.lineClass).toBe('tube');
    harness.setPos(rim.surfacePos);
    boot.tick(0.1);
    expect(platform()?.timetable.lineClass).toBe('rim-wall');
    const send = (detail: TransitRideActionDetail) =>
      doc.dispatchEvent(new CustomEvent(TRANSIT_RIDE_ACTION_EVENT, { detail }));
    for (const [from, to, direction] of [
      [hub, rim, 'spinward'],
      [rim, hub, 'antispin'],
    ] as const) {
      harness.setPos(from.surfacePos);
      boot.tick(0.1);
      expect(platform()?.station.id).toBe(from.id);
      const ids = { fromId: from.id, toId: to.id };
      send({ action: 'select-station', stationId: to.id });
      if (boot.getSnapshot().routePreview?.brokenHops) send({ action: 'repair-segment', ...ids });
      const preview = boot.getSnapshot().routePreview;
      expect(preview?.rimTerminal).toBe(true);
      expect(preview?.direction).toBe(direction);
      send({ action: 'board-route', ...ids, direction });
      expect(platform()?.ride?.direction).toBe(direction);
      expect(boot.getSnapshot().ride?.totalDurationS).toBe(preview?.compressedRideS);
      for (let i = 0; i < 30 && platform()?.ride; i++) boot.tick(1);
      expect(platform()?.station.id).toBe(to.id);
      expect(platform()?.ride).toBeNull();
    }
    expect(harness.sentSim.at(-2)).toMatchObject({ type: 'setMode', mode: 'walk' });
    expect(harness.sentSim.at(-1)).toMatchObject({
      type: 'teleport',
      pos: { ...hub.surfacePos, h: hub.surfacePos.h + 1.7 },
    });
    boot.stop();
    expect(platform()).toBeUndefined();
  });

  it('repairs degraded/broken routes, runs compressed ride telemetry & teleport, respects reduced motion, and clears on ring switch', () => {
    const wreckedSpec = { ...ringSpecFromName('amber-arc').spec, condition: 'wrecked' as const };
    const ctx = ringContext(wreckedSpec);
    const layout = getTransitLayout(ctx);
    const searchRadiusM = Math.hypot(layout.cellSpanS * 1.5, ctx.halfWidthM + 1000);
    const nearby = stationsNear(ctx, { ts0: 0, s: 0, u: 0, h: 12 }, searchRadiusM);
    const origin = nearby[0];
    const dest = nearby[1];
    if (!origin || !dest) throw new Error('expected origin and destination transit stations');
    expect(nearby.length).toBeGreaterThanOrEqual(2);

    const doc = createFakeDoc();
    const win = createFakeWin(true);
    const renderPayloads: (TransitRenderBridgePayload | null)[] = [];
    const harness = createMockApp(wreckedSpec, origin.surfacePos);

    const boot = attachTransitBoot(harness.app, {
      doc,
      win,
      intervalMs: 0,
      onRenderTelemetry: (p) => renderPayloads.push(p),
    });

    const snap0 = boot.getSnapshot();
    const preview0 = snap0.routePreview;
    expect(preview0).toBeDefined();

    // Select `dest` explicitly and repair if needed before boarding.
    doc.dispatchEvent(
      new CustomEvent<TransitRideActionDetail>(TRANSIT_RIDE_ACTION_EVENT, {
        detail: { action: 'select-station', stationId: dest.id },
      }),
    );
    const previewSelected = boot.getSnapshot().routePreview;
    expect(previewSelected?.toId).toBe(dest.id);

    if (previewSelected && previewSelected.brokenHops > 0) {
      doc.dispatchEvent(
        new CustomEvent<TransitRideActionDetail>(TRANSIT_RIDE_ACTION_EVENT, {
          detail: {
            action: 'repair-segment',
            fromId: previewSelected.fromId,
            toId: previewSelected.toId,
          },
        }),
      );
      expect(boot.getSnapshot().routePreview?.brokenHops).toBe(0);
    }

    const fromId = boot.getSnapshot().currentStationId ?? origin.id;
    doc.dispatchEvent(
      new CustomEvent<TransitRideActionDetail>(TRANSIT_RIDE_ACTION_EVENT, {
        detail: {
          action: 'board-route',
          fromId,
          toId: dest.id,
          direction: previewSelected?.direction ?? 'spinward',
        },
      }),
    );

    const ridingSnap = boot.getSnapshot();
    expect(ridingSnap.ride).toBeTruthy();
    expect(ridingSnap.ride?.shadowFlickerHz).toBe(0); // prefers-reduced-motion active!
    expect(renderPayloads.some((p) => p?.phase === 'riding' && p.flicker.flickerHz === 0)).toBe(
      true,
    );

    // Reduced motion publishes boarding but skips the camera sweep entirely.
    expect(harness.sentSim.some((m) => m.type === 'teleport')).toBe(false);
    boot.tick(0.05);
    expect(harness.sentSim.filter((m) => m.type === 'teleport')).toHaveLength(1);
    expect(boot.getSnapshot().ride).toBeNull();
    expect(boot.getSnapshot().currentStationId).toBe(dest.id);
    expect(renderPayloads.at(-1)).toBeNull();
    expect(harness.sentSim.some((m) => m.type === 'teleport')).toBe(true);

    // Verify smooth endpoint sampling accuracy against @arcward/sim kinematics.
    const posOut: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    const lookOut = { yaw: 0, pitch: 0 };
    sampleCompressedRidePose(
      wreckedSpec,
      origin.surfacePos,
      dest.surfacePos,
      0,
      origin.surfacePos.h,
      dest.surfacePos.h,
      origin.vaultPos.h,
      dest.vaultPos.h,
      false,
      posOut,
      lookOut,
    );
    expect(posOut.h).toBeCloseTo(origin.surfacePos.h + 1.7, 3);
    sampleCompressedRidePose(
      wreckedSpec,
      origin.surfacePos,
      dest.surfacePos,
      1,
      origin.surfacePos.h,
      dest.surfacePos.h,
      origin.vaultPos.h,
      dest.vaultPos.h,
      false,
      posOut,
      lookOut,
    );
    expect(posOut.h).toBeCloseTo(dest.surfacePos.h + 1.7, 3);

    // Trigger ring change -> aborts ride cleanly & switches ring context.
    doc.dispatchEvent(
      new CustomEvent<TransitRideActionDetail>(TRANSIT_RIDE_ACTION_EVENT, {
        detail: { action: 'select-station', stationId: origin.id },
      }),
    );
    harness.triggerRingChange(ringSpecFromName('birch-hollow').spec);
    expect(boot.getSnapshot().active).toBe(true);
    expect(boot.getSnapshot().ride).toBeNull();

    boot.stop();
  });

  it('stays cleanly within CPU polling budget via measureBudget', async () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const harness = createMockApp(spec, { ts0: 0, s: 0, u: 0, h: 12 });
    const doc = createFakeDoc();
    const win = createFakeWin(false);
    const boot = attachTransitBoot(harness.app, { doc, win, intervalMs: 0 });

    // Real CPU budget <= 0.15 ms per poll; 10x CI ceiling = 1.5 ms per Rule 9.
    const measured = await measureBudget(
      () => {
        boot.tick(0.05);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    console.info(
      `transit-boot-poll: raw=${measured.ms.toFixed(4)} ms norm=${measured.normalisedMs.toFixed(4)} ms factor=${measured.runnerFactor.toFixed(2)}`,
    );
    expect(measured.normalisedMs).toBeLessThan(0.15 * 10);
    boot.stop();
  });

  it('bridges ride telemetry to render pass takers over MessageChannel and clears on ring change', async () => {
    const specA = ringSpecFromName('amber-arc').spec;
    const specB = ringSpecFromName('birch-hollow').spec;
    const rkA = ringKey(specA);
    const scope = new FakeEventTarget();
    const received: (Omit<TransitRideRenderTelemetry, 'reducedMotion'> | null)[] = [];
    const reducedStates: boolean[] = [];

    const mockPass = {
      name: 'transit-ride',
      order: 245,
      init: async () => {},
      encode: () => {},
      destroy: () => {},
      setRideTelemetry(t: Omit<TransitRideRenderTelemetry, 'reducedMotion'> | null) {
        received.push(t);
      },
      setReducedMotion(r: boolean) {
        reducedStates.push(r);
      },
    } as unknown as RenderPass;

    const hooks = attachTransitRideRenderBridge(
      scope as unknown as Pick<WorkerScope, 'addEventListener'>,
    );
    const channel = new MessageChannel();
    expect(isTransitRidePortMessage({ __arcwardTransitRidePort: true, port: channel.port2 })).toBe(
      true,
    );
    expect(isTransitRidePortMessage({ __arcwardTransitRidePort: false })).toBe(false);

    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { __arcwardTransitRidePort: true, port: channel.port2 },
      }),
    );

    hooks.onPasses?.([mockPass], specA);
    expect(received.at(-1)).toBeNull();

    const sender = createTransitRideSender(channel.port1);
    sender.send(rkA, {
      phase: 'riding',
      direction: 'anti-spinward',
      isRimExpress: true,
      progress: 0.5,
      visualSpeedMps: 900_000,
      effectiveG: 0,
      weightless: true,
      altitudeM: 120_000,
      flicker: {
        sunVisible: 1,
        dayNightTransitionsPerS: 10,
        flickerHz: 2.5,
        bandPhase: 0.25,
        safePulseGain: 0.5,
        epilepsySafeClamped: true,
      },
      reducedMotion: true,
    });

    await vi.waitFor(
      () => {
        expect(reducedStates.at(-1)).toBe(true);
        expect(received.at(-1)?.phase).toBe('riding');
      },
      { interval: 1 },
    );

    // Ring switch resets cached active ride cleanly.
    hooks.onRing?.(specB);
    expect(received.at(-1)).toBeNull();

    sender.close();
    channel.port2.close();
  });

  it('wires departure, live maglev telemetry, arrival chime, and teardown cleanly through attachTransitBoot', () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const ctx = ringContext(spec);
    const layout = getTransitLayout(ctx);
    const searchRadiusM = Math.hypot(layout.cellSpanS * 1.5, ctx.halfWidthM + 1000);
    const nearby = stationsNear(ctx, { ts0: 0, s: 0, u: 0, h: 12 }, searchRadiusM);
    const origin = nearby[0];
    const dest = nearby[1];
    if (!origin || !dest) throw new Error('expected at least two transit stations');

    const doc = createFakeDoc();
    const win = createFakeWin(false);
    const harness = createMockApp(spec, origin.surfacePos);

    let ctxClosed = false;
    const audioCalls = { creates: 0, cues: [] as string[], updates: 0, stops: 0 };
    const boot = attachTransitBoot(harness.app, {
      doc,
      win,
      intervalMs: 0,
      enableAudio: true,
      createAudioContext: () =>
        ({
          state: 'running',
          resume: vi.fn(async () => {}),
          close: vi.fn(async () => {
            ctxClosed = true;
          }),
        }) as unknown as BaseAudioContext,
      createAudioHandle: (_c, opts) => {
        audioCalls.creates += 1;
        return {
          ready: Promise.resolve(),
          output: null,
          underruns: null,
          active: false,
          setActive() {},
          setVolume() {},
          setParams() {},
          stats: async () => ({ blocks: 0, activeTriggers: 0, totalTriggers: 0, underruns: null }),
          applySnapshot(snap) {
            if (snap.ride?.phase === 'riding') audioCalls.updates += 1;
          },
          triggerCue(kind, pan = 0, intensity = 0.85, stationKind) {
            audioCalls.cues.push(kind);
            opts.onCue?.({
              kind,
              pan,
              intensity,
              direction: 'center',
              stationKind,
              caption: kind,
            });
          },
          stop() {
            audioCalls.stops += 1;
          },
        };
      },
    });

    // Zero audio controller allocation before first gesture.
    expect(audioCalls.creates).toBe(0);
    win.dispatchEvent(new Event('pointerdown'));
    expect(audioCalls.creates).toBe(1);

    doc.dispatchEvent(
      new CustomEvent<TransitRideActionDetail>(TRANSIT_RIDE_ACTION_EVENT, {
        detail: {
          action: 'board-route',
          fromId: origin.id,
          toId: dest.id,
          direction: 'spinward',
        },
      }),
    );
    for (let i = 0; i < 30 && boot.getSnapshot().ride !== null; i++) {
      boot.tick(1.0);
    }

    expect(audioCalls.cues).toContain('departure-chime');
    expect(audioCalls.cues).toContain('arrival-chime');
    expect(audioCalls.updates).toBeGreaterThan(0);

    boot.stop();
    expect(audioCalls.stops).toBe(1);
    expect(ctxClosed).toBe(true);
  });

  it('defers full trunk scan with progressiveTrunkScan and flushes immediately when opening dialog (#1578)', async () => {
    const spec = ringSpecFromName('amber-arc').spec;
    const doc = createFakeDoc();
    const win = createFakeWin(false);
    const harness = createMockApp(spec, { ts0: 0, s: 0, u: 0, h: 12 });
    const boot = attachTransitBoot(harness.app, {
      doc,
      win,
      intervalMs: 0,
      progressiveTrunkScan: true,
    });

    // Initial synchronous hydrate succeeds cleanly with active HUD state.
    const initial = boot.getSnapshot();
    expect(initial.active).toBe(true);
    expect(initial.openDialog).toBe(false);

    // Opening the selector immediately flushes any remaining candidate stations for display.
    doc.dispatchEvent(
      new CustomEvent(TRANSIT_RIDE_ACTION_EVENT, { detail: { action: 'open-selector' } }),
    );
    const opened = boot.getSnapshot();
    expect(opened.openDialog).toBe(true);
    expect((opened.stations ?? []).length).toBeGreaterThan(1);

    boot.stop();
    await new Promise((r) => setTimeout(r, 5));
  });

  it('guards contract helpers, hotkey IME/Shadow DOM/aria-modal, and render-bridge port dedupe', async () => {
    expect(computeTransitRidePhase(Number.NaN, false)).toBe('boarding');
    expect(resolveEffectiveSegmentStates(null as unknown as { hops: [] }, new Set())).toEqual([]);
    expect(worstSegmentState(null as unknown as [])).toBe('intact');

    const badSpec = {
      circumferenceM: 0,
      light: { kind: 'squares', plates: { count: Number.NaN } },
    } as unknown as RingSpec;
    const station = {
      id: 'st:0:0',
      kind: 'surface-hub' as const,
      nameSeed: 1,
      surfacePos: { ts0: 0, s: -0, u: 0, h: 0 },
      vaultPos: { ts0: 0, s: 0, u: 0, h: -20 },
      lineIds: [],
      accessibleFromSurface: true,
    };
    const formatted = formatStationName(badSpec, station);
    expect(formatted).not.toContain('NaN');
    expect(formatted).toContain('(0 km)');

    const makeModalDoc = (visible: boolean) =>
      ({
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        querySelector: (sel: string) =>
          sel === '[aria-modal="true"]:not([hidden])' && visible ? {} : null,
      }) as unknown as Document;

    expect(
      shouldIgnoreTransitHotkey(
        {
          code: TRANSIT_HOTKEY_CODE,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: true,
          target: null,
        } as KeyboardEvent,
        makeModalDoc(false),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreTransitHotkey(
        {
          code: TRANSIT_HOTKEY_CODE,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          defaultPrevented: false,
          composedPath: () => [{ tagName: 'INPUT', type: 'search' } as unknown as EventTarget],
          target: { tagName: 'SHADOW-HOST' } as unknown as EventTarget,
        } as unknown as KeyboardEvent,
        makeModalDoc(false),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreTransitHotkey(
        {
          code: TRANSIT_HOTKEY_CODE,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          defaultPrevented: false,
          target: null,
        } as KeyboardEvent,
        makeModalDoc(true),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreTransitHotkey(
        {
          code: TRANSIT_HOTKEY_CODE,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          defaultPrevented: false,
          target: null,
        } as KeyboardEvent,
        makeModalDoc(false),
      ),
    ).toBe(false);

    expect(isTransitRidePortMessage([])).toBe(false);
    const scope = new FakeEventTarget();
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    let calls = 0;
    const pass = {
      name: 'transit-ride',
      order: 325,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setRideTelemetry(t: unknown) {
        if (t !== null) calls++;
      },
    } as unknown as RenderPass;
    const hooks = attachTransitRideRenderBridge(scope as unknown as WorkerScope);
    hooks.onPasses?.([pass], spec);
    const ch = new MessageChannel();
    const sender = createTransitRideSender(ch.port1);
    scope.dispatchEvent(
      new MessageEvent('message', { data: { __arcwardTransitRidePort: true, port: ch.port2 } }),
    );
    scope.dispatchEvent(
      new MessageEvent('message', { data: { __arcwardTransitRidePort: true, port: ch.port2 } }),
    );
    calls = 0;
    sender.send(ringKey(spec), {
      phase: 'riding',
      direction: 'spinward',
      isRimExpress: false,
      progress: 0.5,
      visualSpeedMps: 200,
      effectiveG: 1,
      weightless: false,
      altitudeM: 12,
      flicker: {
        sunVisible: 1,
        dayNightTransitionsPerS: 0,
        flickerHz: 0,
        bandPhase: 0,
        safePulseGain: 1,
        epilepsySafeClamped: false,
      },
      reducedMotion: false,
    } as TransitRideRenderTelemetry);
    await vi.waitFor(() => expect(calls).toBe(1), { interval: 1 });
    expect(() => hooks.onRing?.(null as unknown as RingSpec)).not.toThrow();
    expect(() =>
      hooks.onPasses?.(null as unknown as readonly RenderPass[], null as unknown as RingSpec),
    ).not.toThrow();
    sender.close();
    ch.port2.close();
  });

  it('enforces v4 overflow-safe wrap/delta, prototype-safe bridge/actions, closed-context audio & .aw-clean guards', async () => {
    const { MAX_TRANSIT_STATION_ID_CHARS, safeTransitDeltaS, TRANSIT_V3_CSS, wrapTransitPosAbsS } =
      await import('./boot.ts');
    const { TRANSIT_RIDE_MAX_RING_KEY_CHARS } = await import('./render-bridge.ts');
    const { createTransitAudioBridge } = await import('./audio.ts');

    // Overflow-safe ts0 = 1e305 wrap and non-quantized circumference delta stay finite without throwing.
    const nonQuantCirc = 12_345;
    const wrappedHuge = wrapTransitPosAbsS({ ts0: 1e305, s: 15, u: 0, h: 0 }, nonQuantCirc);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(nonQuantCirc);
    expect(
      safeTransitDeltaS(
        { ts0: 0, s: 12_300, u: 0, h: 0 },
        { ts0: 0, s: 55, u: 0, h: 0 },
        nonQuantCirc,
      ),
    ).toBeCloseTo(100, 6);

    // Bridge rejects prototype-inherited port handoff, non-finite telemetry, and oversized ringKeys.
    const scopeListeners = new Map<string, Set<(ev: MessageEvent) => void>>();
    const portListeners = new Set<(ev: MessageEvent) => void>();
    const fakePort = {
      addEventListener: (_t: string, fn: (ev: MessageEvent) => void) => portListeners.add(fn),
      removeEventListener: (_t: string, fn: (ev: MessageEvent) => void) => portListeners.delete(fn),
      start: () => {},
      close: () => {},
    } as unknown as MessagePort;
    let setCalls = 0;
    const hooks = attachTransitRideRenderBridge({
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        let s = scopeListeners.get(type);
        if (!s) {
          s = new Set();
          scopeListeners.set(type, s);
        }
        s.add(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>);
    const { spec } = ringSpecFromName('amber-reach');
    hooks.onPasses?.(
      [
        {
          name: 'transit-ride',
          order: 330,
          init: async () => {},
          setRing: () => {},
          encode: () => {},
          destroy: () => {},
          setRideTelemetry: () => {
            setCalls += 1;
          },
        } as unknown as RenderPass,
      ],
      spec,
    );
    setCalls = 0;
    for (const fn of scopeListeners.get('message') ?? []) {
      fn({
        data: Object.create({ __arcwardTransitRidePort: true, port: fakePort }),
      } as MessageEvent);
    }
    expect(portListeners.size).toBe(0);
    for (const fn of scopeListeners.get('message') ?? []) {
      fn({ data: { __arcwardTransitRidePort: true, port: fakePort } } as MessageEvent);
    }
    for (const fn of portListeners) {
      fn({
        data: {
          type: 'setRide',
          ringKey: 'k'.repeat(TRANSIT_RIDE_MAX_RING_KEY_CHARS + 1),
          telemetry: {
            phase: 'riding',
            direction: 'spinward',
            progress: 0.5,
            visualSpeedMps: 100,
            effectiveG: 1,
            altitudeM: 10,
            flicker: { sunVisible: 1 },
          },
        },
      } as MessageEvent);
      fn({
        data: {
          type: 'setRide',
          ringKey: ringKey(spec),
          telemetry: {
            phase: 'riding',
            direction: 'spinward',
            progress: Number.NaN,
            visualSpeedMps: 100,
            effectiveG: 1,
            altitudeM: 10,
            flicker: { sunVisible: 1 },
          },
        },
      } as MessageEvent);
    }
    expect(setCalls).toBe(0);

    // Closed AudioContext never constructs a worklet handle; throwing worklet methods are isolated.
    let createdCount = 0;
    const closedAudio = createTransitAudioBridge({
      spec,
      doc: null,
      win: null,
      enableAudio: true,
      createAudioContext: () => ({ state: 'closed' }) as unknown as BaseAudioContext,
      createAudioHandle: () => {
        createdCount += 1;
        return null;
      },
    });
    closedAudio.unlock();
    closedAudio.syncIdle({ ts0: 0, s: 0, u: 0, h: 0 });
    expect(createdCount).toBe(0);
    closedAudio.stop();

    // Bare .aw-clean selector suppresses KeyZ hotkey, and mobile/forced-colors CSS contracts hold.
    const bareCleanDoc = {
      activeElement: null,
      querySelector: (s: string) => (s === '.aw-clean' ? {} : null),
    } as unknown as Document;
    expect(
      shouldIgnoreTransitHotkey(
        {
          code: 'KeyZ',
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: false,
          keyCode: 90,
          target: null,
        } as unknown as KeyboardEvent,
        bareCleanDoc,
      ),
    ).toBe(true);
    expect(MAX_TRANSIT_STATION_ID_CHARS).toBe(128);
    expect(TRANSIT_V3_CSS).toContain('overscroll-behavior: contain;');
    expect(TRANSIT_V3_CSS).toContain('max-height: max(220px, calc(100dvh - 32px));');
  });
});
