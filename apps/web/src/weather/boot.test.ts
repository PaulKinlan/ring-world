import type {
  StartWeatherOptions,
  ThunderArrivalEvent,
  WeatherAudioHandle,
  WeatherParams,
} from '@arcward/audio';
import type { RenderPass, WorkerScope } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { AUDIO_A11Y_CHANGE_EVENT, AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import {
  attachWeatherHud,
  shouldIgnoreWeatherHotkey,
  WEATHER_AUDIO_BASE_VOLUME,
  WEATHER_FLASH_EVENT,
  WEATHER_HUD_EVENT,
  type WeatherFlashDetail,
} from './boot.ts';
import {
  attachWeatherRenderBridge,
  WEATHER_PORT_FLAG,
  type WeatherRenderSample,
} from './render-bridge.ts';

function makeFakeApp(initialName = 'amber-arc') {
  let spec = ringSpecFromName(initialName).spec;
  let timeS = 0;
  let h = 12;
  let ringListener: ((next: AppRingUpdate) => void) | null = null;
  const app = {
    get spec() {
      return spec;
    },
    flags: ['weather'],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 12, u: 0, h },
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 12, u: 0, h },
      look: [0, 0] as const,
      timeS,
      mode: 'walk' as const,
    }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    setTimeS(next: number) {
      timeS = next;
    },
    setHeight(next: number) {
      h = next;
    },
    swapRing(name: string) {
      spec = ringSpecFromName(name).spec;
      ringListener?.({
        spec,
        address: {
          ring: name,
          overrides: {},
          flags: ['weather'],
        } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
        timeS,
        mode: 'walk',
        fromClass: 'great',
        toClass: 'great',
        keepView: false,
      });
    },
  };
}

describe('weather/boot (#1369)', () => {
  it('samples synoptic weather, streams unmodified airDensity to WeatherAudioHandle, triggers thunder captions, and resets on ring swap', () => {
    const { app, setHeight, swapRing } = makeFakeApp('verdant-halo');
    const paramPatches: Partial<WeatherParams>[] = [];
    const scheduled: Array<{ dist: number; pan?: number; intensity?: number }> = [];
    let stopCount = 0;
    let onThunder: ((ev: ThunderArrivalEvent) => void) | undefined;

    const createAudio = (_spec: unknown, opts: StartWeatherOptions): WeatherAudioHandle => {
      onThunder = opts.onThunderArrive;
      return {
        ready: Promise.resolve(),
        output: {} as GainNode,
        underruns: 0,
        setVolume() {},
        setParams(patch) {
          paramPatches.push({ ...patch });
        },
        scheduleThunder(distanceM, pan, intensity) {
          scheduled.push({ dist: distanceM, pan, intensity });
        },
        stats: async () => ({
          blocks: 0,
          activeDrops: 0,
          activeThunder: 0,
          pendingThunder: 0,
          totalThunderArrived: 0,
          underruns: 0,
        }),
        stop() {
          stopCount++;
        },
      };
    };

    const ctrl = attachWeatherHud(app, {
      intervalMs: 0,
      createAudio,
    });

    const s0 = ctrl.sampleNow();
    expect(s0).not.toBeNull();
    if (!s0) throw new Error('expected weather snapshot');
    expect(Number.isFinite(s0.tempC)).toBe(true);
    expect(Number.isFinite(s0.windSpeedMps)).toBe(true);
    expect(paramPatches.length).toBeGreaterThan(0);

    // Unmodified surface airDensity + true heightM streamed even at high altitude (#1131 invariant).
    setHeight(15_000);
    ctrl.sampleNow();
    const lastPatch = paramPatches[paramPatches.length - 1];
    expect(lastPatch?.heightM).toBe(15_000);
    expect(lastPatch?.airDensity).toBe(app.spec?.atmosphere.density);

    // On-demand strike schedules delayed thunder and updates caption on arrival.
    expect(ctrl.triggerThunder(2_100, -0.4, 0.9)).toBe(true);
    expect(scheduled[scheduled.length - 1]).toEqual({ dist: 2_100, pan: -0.4, intensity: 0.9 });
    const arrival: ThunderArrivalEvent = {
      kind: 'thunder',
      label: 'Thunderclap',
      direction: 'left',
      pan: -0.4,
      distanceM: 2_100,
      intensity: 0.9,
    };
    onThunder?.(arrival);
    expect(ctrl.sampleNow()?.lastCaption).toEqual(arrival);

    // Ring hot-swap resets ringKey, clears stale caption, and restarts audio handle cleanly.
    const firstKey = s0.ringKey;
    swapRing('lapis-reef');
    const swapped = ctrl.sampleNow();
    expect(swapped?.ringKey).toBeTruthy();
    expect(swapped?.ringKey).not.toBe(firstKey);
    expect(swapped?.lastCaption).toBeNull();
    expect(stopCount).toBe(1);

    // Visibility & idempotent stop.
    expect(ctrl.visible).toBe(true);
    ctrl.toggleVisible();
    expect(ctrl.visible).toBe(false);
    ctrl.setVisible(true);
    expect(ctrl.visible).toBe(true);
    ctrl.stop();
    ctrl.stop();
    expect(stopCount).toBe(2);
    expect(ctrl.sampleNow()).toBeNull();
    expect(ctrl.triggerThunder()).toBe(false);
  });

  it('guards Shift+W hotkey against wrong modifiers, repeats, inputs, modals, and Clean View', () => {
    const cleanDoc = (clean: boolean, modal = false, ariaModal = false) =>
      ({
        activeElement: null,
        documentElement: {
          classList: { contains: (c: string) => clean && c === 'aw-clean' },
        },
        querySelector: (sel: string) => {
          if (modal && sel.includes('dialog')) return {};
          if (ariaModal && sel.includes('aria-modal')) return {};
          if (clean && sel.includes('aw-clean')) return {};
          return null;
        },
      }) as unknown as Document;

    const mkKey = (overrides: Partial<KeyboardEvent> = {}) =>
      ({
        code: 'KeyW',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        target: null,
        ...overrides,
      }) as KeyboardEvent;

    expect(shouldIgnoreWeatherHotkey(mkKey(), cleanDoc(false))).toBe(false);
    expect(shouldIgnoreWeatherHotkey(mkKey({ shiftKey: false }), cleanDoc(false))).toBe(true);
    expect(shouldIgnoreWeatherHotkey(mkKey({ ctrlKey: true }), cleanDoc(false))).toBe(true);
    expect(shouldIgnoreWeatherHotkey(mkKey({ repeat: true }), cleanDoc(false))).toBe(true);
    expect(shouldIgnoreWeatherHotkey(mkKey({ code: 'KeyE' }), cleanDoc(false))).toBe(true);
    expect(shouldIgnoreWeatherHotkey(mkKey(), cleanDoc(true))).toBe(true);
    expect(shouldIgnoreWeatherHotkey(mkKey(), cleanDoc(false, true))).toBe(true);
    expect(shouldIgnoreWeatherHotkey(mkKey(), cleanDoc(false, false, true))).toBe(true);
    expect(shouldIgnoreWeatherHotkey(mkKey({ isComposing: true }), cleanDoc(false))).toBe(true);
    expect(shouldIgnoreWeatherHotkey(mkKey({ keyCode: 229 }), cleanDoc(false))).toBe(true);
    expect(
      shouldIgnoreWeatherHotkey(
        mkKey({
          composedPath: () => {
            throw new Error('synthetic throwing composedPath');
          },
        }),
        cleanDoc(false),
      ),
    ).toBe(false);
    expect(WEATHER_HUD_EVENT).toBe('arcward:weather');
  });

  it('stays well inside its 0.5 ms per-poll CPU budget', {
    retry: 0,
  }, async () => {
    const { app, setTimeS } = makeFakeApp('amber-arc');
    const ctrl = attachWeatherHud(app, {
      intervalMs: 0,
      enableAudio: false,
    });

    const polls = 200;
    let clock = 0;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < polls; i++) {
          clock += 10;
          setTimeS(clock);
          ctrl.sampleNow();
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const perPollMs = m.normalisedMs / polls;
    console.log(
      `web weather HUD poll: ${(perPollMs * 1000).toFixed(1)} us/poll (runner factor ${m.runnerFactor.toFixed(2)})`,
    );
    ctrl.stop();
    // Budget 0.5 ms/poll; fails only at 10x (5.0 ms) per AGENTS.md rule 9.
    expect(perPollMs).toBeLessThan(5.0);
  });

  it('syncs ?flags=a11y-settings rain/thunder gains + mono and forwards thunder captions to WCAG HUD (#1824)', () => {
    const { app } = makeFakeApp('amber-arc');
    const docListeners = new Map<string, Set<(ev: Event) => void>>();
    const docEvents: CustomEvent[] = [];
    const doc = {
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
      dispatchEvent(ev: CustomEvent) {
        docEvents.push(ev);
        for (const fn of [...(docListeners.get(ev.type) ?? [])]) fn(ev);
        return true;
      },
    } as unknown as Document;

    const paramUpdates: Record<string, unknown>[] = [];
    let onThunder: ((ev: ThunderArrivalEvent) => void) | undefined;

    const ctrl = attachWeatherHud(app, {
      doc,
      intervalMs: 0,
      createAudio: (_spec, opts) => {
        onThunder = opts.onThunderArrive;
        return {
          ready: Promise.resolve(),
          output: {} as GainNode,
          underruns: null,
          setVolume: () => {},
          setParams: (p) => paramUpdates.push({ ...p }),
          scheduleThunder: () => true,
          stats: async () => ({
            blocks: 0,
            activeDrops: 0,
            pendingThunder: 0,
            activeThunder: 0,
            totalThunderArrived: 0,
            underruns: null,
          }),
          stop: () => {},
        } as WeatherAudioHandle;
      },
    });

    ctrl.triggerThunder(2_400, -0.5, 0.9);
    doc.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
        detail: { monoAudio: true, ambienceGain: 0.3, effectsGain: 0.6, uiGain: 1 },
      }),
    );
    expect(paramUpdates.at(-1)).toMatchObject({
      rainGain: 0.3,
      thunderGain: 0.6,
      mono: true,
    });

    onThunder?.({
      kind: 'thunder',
      label: 'Distant thunder',
      direction: 'left',
      distanceM: 2_400,
      pan: -0.5,
      intensity: 0.9,
    });
    expect(docEvents.find((e) => e.type === AUDIO_CAPTIONS_CUE_EVENT)?.detail).toMatchObject({
      kind: 'weather-thunder',
      label: 'Distant thunder',
      direction: 'left',
    });

    ctrl.stop();
    expect(docListeners.get(AUDIO_A11Y_CHANGE_EVENT)?.size ?? 0).toBe(0);
  });

  it('streams live WeatherSample snapshots over renderPort into WeatherPass.setWeatherSample, clears on ring swap & stop()', async () => {
    const { app, setTimeS, swapRing } = makeFakeApp('verdant-halo');
    const scope = new EventTarget();
    const hooks = attachWeatherRenderBridge(scope as unknown as WorkerScope, {});

    const received: Array<WeatherRenderSample | null> = [];
    const pass: RenderPass & { setWeatherSample(sample: WeatherRenderSample | null): void } = {
      name: 'weather',
      order: 330,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setWeatherSample(sample) {
        received.push(sample);
      },
    };
    if (!app.spec) throw new Error('expected spec');
    hooks.onPasses?.([pass], app.spec);
    expect(received).toEqual([null]);

    const channel = new MessageChannel();
    let portDeliveries = 0;
    const onPortMsg = (): void => {
      portDeliveries++;
    };
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { [WEATHER_PORT_FLAG]: true, port: channel.port2 },
      }),
    );
    channel.port2.addEventListener('message', onPortMsg);

    const runAndWaitPort = async <T>(emit: () => T): Promise<T> => {
      const target = portDeliveries + 1;
      const res = emit();
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThanOrEqual(target), {
        interval: 1,
        timeout: 5_000,
      });
      return res;
    };

    try {
      const ctrl = await runAndWaitPort(() =>
        attachWeatherHud(app, {
          intervalMs: 0,
          enableAudio: false,
          renderPort: channel.port1,
        }),
      );
      const s1 = await runAndWaitPort(() => ctrl.sampleNow());
      expect(received.at(-1)).toMatchObject({
        precipKind: s1?.precipKind,
        airDensity: s1?.airDensity,
      });

      setTimeS(2400);
      const snap2 = await runAndWaitPort(() => ctrl.sampleNow());
      expect(received.at(-1)?.precipRate).toBeCloseTo(snap2?.precipRate ?? 0, 5);
      expect(received.at(-1)?.tempC).toBeCloseTo(snap2?.tempC ?? 0, 5);

      await runAndWaitPort(() => {
        swapRing('lapis-reef');
        if (app.spec) hooks.onRing?.(app.spec);
      });
      const s3 = await runAndWaitPort(() => ctrl.sampleNow());
      expect(received.at(-1)).toMatchObject({
        precipKind: s3?.precipKind,
        airDensity: s3?.airDensity,
      });

      await runAndWaitPort(() => ctrl.stop());
      expect(received.at(-1)).toBeNull();
    } finally {
      channel.port2.removeEventListener('message', onPortMsg);
      channel.port2.close();
    }
  });

  it('publishes unified synoptic barometer telemetry and fires a clear-sky render + visual flash on Trigger Distant Strike (#2835)', () => {
    const { app } = makeFakeApp('verdant-halo');
    const flashesSent: Array<{ ringKey: string; intensity?: number }> = [];
    const flashEvents: WeatherFlashDetail[] = [];

    const makeFakeEl = (tag: string) => {
      const classes = new Set<string>();
      const attrs = new Map<string, string>();
      const props = new Map<string, string>();
      const children: unknown[] = [];
      let removed = false;
      const el = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        textContent: '',
        hidden: false,
        type: '',
        children,
        get removed() {
          return removed;
        },
        classList: {
          add: (c: string) => classes.add(c),
          remove: (c: string) => classes.delete(c),
          contains: (c: string) => classes.has(c),
        },
        style: {
          setProperty: (k: string, v: string) => props.set(k, v),
          getPropertyValue: (k: string) => props.get(k) ?? '',
        },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        addEventListener: () => {},
        removeEventListener: () => {},
        append: (...nodes: unknown[]) => children.push(...nodes),
        remove: () => {
          removed = true;
        },
      };
      return el;
    };

    const headChildren: ReturnType<typeof makeFakeEl>[] = [];
    const bodyChildren: ReturnType<typeof makeFakeEl>[] = [];
    const head = {
      ...makeFakeEl('head'),
      append: (...nodes: ReturnType<typeof makeFakeEl>[]) => headChildren.push(...nodes),
    };
    const doc = {
      head,
      body: {
        append: (...nodes: ReturnType<typeof makeFakeEl>[]) => bodyChildren.push(...nodes),
      },
      createElement: (tag: string) => makeFakeEl(tag),
      getElementById: (id: string) =>
        headChildren.find((el) => el.id === id && !el.removed) ?? null,
      querySelector: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    } as unknown as Document;

    let reducedMotion = false;
    const win = {
      addEventListener: () => {},
      removeEventListener: () => {},
      matchMedia: () => ({
        get matches() {
          return reducedMotion;
        },
      }),
      dispatchEvent: (ev: CustomEvent<WeatherFlashDetail>) => {
        if (ev.type === WEATHER_FLASH_EVENT) flashEvents.push(ev.detail);
        return true;
      },
    } as unknown as Window;

    const ctrl = attachWeatherHud(app, {
      doc,
      win,
      intervalMs: 0,
      enableAudio: false,
      renderSender: {
        send() {},
        triggerFlash(rk, intensity) {
          flashesSent.push({ ringKey: rk, intensity });
        },
        clear() {},
        close() {},
      },
    });

    const snap = ctrl.sampleNow();
    expect(snap).not.toBeNull();
    expect(Number.isFinite(snap?.pressureHpa)).toBe(true);
    expect(snap?.pressureReadout).toMatch(/hPa/);
    expect(snap?.forecastSummary.length).toBeGreaterThan(0);

    const styleEl = headChildren.find((el) => el.id === 'aw-weather-hud-style');
    expect(styleEl).toBeDefined();
    expect(styleEl?.textContent).not.toContain('!important');
    expect(styleEl?.textContent).toContain('.aw-weather-pill[hidden]');
    expect(styleEl?.textContent).toContain('html.aw-clean .aw-weather-pill');
    expect(styleEl?.textContent).toContain('html.aw-clean .aw-weather-flash');

    const pillEl = bodyChildren.find((el) => el.className === 'aw-weather-pill');
    expect(pillEl).toBeDefined();

    // Distant strike works even with audio disabled and in clear sky: sends GPU flash + activates overlay.
    expect(ctrl.triggerThunder(1_400, 0.25, 0.85)).toBe(true);
    expect(flashesSent).toHaveLength(1);
    expect(flashesSent[0]?.intensity).toBeCloseTo(0.85, 5);
    expect(flashEvents).toHaveLength(1);
    expect(flashEvents[0]?.visualSuppressed).toBe(false);
    expect(flashEvents[0]?.delayS).toBeCloseTo(1_400 / 343, 3);

    const flashEl = bodyChildren.find((el) => el.className === 'aw-weather-flash');
    expect(flashEl).toBeDefined();
    expect(flashEl?.classList.contains('aw-weather-flash-on')).toBe(true);
    expect(pillEl?.classList.contains('aw-weather-strike-pulse')).toBe(true);

    // Immediate second strike inside WCAG 1200 ms window suppresses repeat visual & GPU flash.
    expect(ctrl.triggerThunder(1_400, -0.3, 0.9)).toBe(true);
    expect(flashEvents.at(-1)?.visualSuppressed).toBe(true);
    expect(flashesSent).toHaveLength(1);

    // Under prefers-reduced-motion, GPU flash, visual overlay flash, AND pill border pulse are suppressed.
    pillEl?.classList.remove('aw-weather-strike-pulse');
    flashEl?.classList.remove('aw-weather-flash-on');
    reducedMotion = true;
    expect(ctrl.triggerThunder(-0, -0, 0.9)).toBe(true);
    expect(flashEvents.at(-1)?.visualSuppressed).toBe(true);
    expect(Object.is(flashEvents.at(-1)?.distanceM, -0)).toBe(false);
    expect(Object.is(flashEvents.at(-1)?.pan, -0)).toBe(false);
    expect(flashesSent).toHaveLength(1);
    expect(flashEl?.classList.contains('aw-weather-flash-on')).toBe(false);
    expect(pillEl?.classList.contains('aw-weather-strike-pulse')).toBe(false);

    ctrl.stop();
    expect(flashEl?.removed).toBe(true);
    expect(pillEl?.removed).toBe(true);
    expect(styleEl?.removed).toBe(true);

    // Vacuum ring (and NaN atmosphere density) rejects atmospheric lightning cleanly.
    const { app: vacApp } = makeFakeApp('verdant-halo');
    const baseSpec = vacApp.spec;
    if (!baseSpec) throw new Error('expected spec');
    const vacSpec = {
      ...baseSpec,
      atmosphere: { ...baseSpec.atmosphere, density: 0 },
    };
    Object.defineProperty(vacApp, 'spec', { get: () => vacSpec });
    const vacCtrl = attachWeatherHud(vacApp, { intervalMs: 0, enableAudio: false });
    expect(vacCtrl.triggerThunder(1_400, 0.25, 0.85)).toBe(false);
    vacCtrl.stop();

    const nanSpec = {
      ...baseSpec,
      atmosphere: { ...baseSpec.atmosphere, density: Number.NaN },
    };
    Object.defineProperty(vacApp, 'spec', { get: () => nanSpec });
    const nanCtrl = attachWeatherHud(vacApp, { intervalMs: 0, enableAudio: false });
    expect(nanCtrl.triggerThunder(1_400, 0.25, 0.85)).toBe(false);
    nanCtrl.stop();
  });

  it('suppresses standalone weather audio while audio-director is active without blocking flash events (#6552)', () => {
    const makeDoc = (directorAttr: string | null) => {
      const listeners = new Map<string, Set<EventListener>>();
      let attr = directorAttr;
      const doc = {
        documentElement: {
          getAttribute: (name: string) => (name === 'data-arcward-audio-director' ? attr : null),
          classList: { contains: () => false },
        },
        addEventListener(type: string, fn: EventListener) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(type: string, fn: EventListener) {
          listeners.get(type)?.delete(fn);
        },
        dispatchEvent(ev: Event) {
          for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
          return true;
        },
      } as unknown as Document;
      return {
        doc,
        listeners,
        setAttr: (next: string | null) => {
          attr = next;
        },
      };
    };

    const makeWin = () => {
      const listeners = new Map<string, Set<EventListener>>();
      const dispatched: Event[] = [];
      const win = {
        addEventListener(type: string, fn: EventListener) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(type: string, fn: EventListener) {
          listeners.get(type)?.delete(fn);
        },
        dispatchEvent(ev: Event) {
          dispatched.push(ev);
          for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
          return true;
        },
      } as unknown as Window;
      return { win, dispatched };
    };

    // 1. Active data-arcward-audio-director on boot skips createAudio but still dispatches flash events.
    const { app } = makeFakeApp('verdant-halo');
    const { doc, listeners, setAttr } = makeDoc('on');
    const { win, dispatched } = makeWin();
    let createCount = 0;
    const volumes: number[] = [];
    const paramUpdates: Record<string, unknown>[] = [];
    let thunderCount = 0;
    const createAudio = (): WeatherAudioHandle => {
      createCount++;
      return {
        ready: Promise.resolve(),
        output: {} as GainNode,
        underruns: null,
        setVolume: (v) => volumes.push(v),
        setParams: (p) => paramUpdates.push({ ...p }),
        scheduleThunder: () => {
          thunderCount++;
          return true;
        },
        stats: async () => ({
          blocks: 0,
          activeDrops: 0,
          pendingThunder: 0,
          activeThunder: 0,
          totalThunderArrived: 0,
          underruns: null,
        }),
        stop: () => {},
      } as WeatherAudioHandle;
    };

    const ctrl = attachWeatherHud(app, { doc, win, intervalMs: 0, createAudio });
    expect(createCount).toBe(0);
    expect(ctrl.triggerThunder(1_200, 0.2, 0.8)).toBe(true);
    expect(createCount).toBe(0);
    expect(thunderCount).toBe(0);
    expect(dispatched.some((e) => e.type === WEATHER_FLASH_EVENT)).toBe(true);

    // Turning audio-director off starts standalone weather audio; toggling back on mutes & suppresses thunder.
    setAttr(null);
    doc.dispatchEvent(
      new CustomEvent('arcward:audio-director-status', { detail: { active: false } }),
    );
    expect(createCount).toBe(1);
    ctrl.triggerThunder(1_200, 0.2, 0.8);
    expect(thunderCount).toBe(1);

    doc.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
        detail: { monoAudio: false, ambienceGain: 0.5, effectsGain: 0.8, uiGain: 1 },
      }),
    );
    doc.dispatchEvent(
      new CustomEvent('arcward:audio-director-status', { detail: { active: true } }),
    );
    expect(volumes.at(-1)).toBe(0);
    expect(paramUpdates.at(-1)).toMatchObject({ rainGain: 0, thunderGain: 0 });
    ctrl.triggerThunder(1_200, 0.2, 0.8);
    expect(thunderCount).toBe(1);

    doc.dispatchEvent(
      new CustomEvent('arcward:audio-director-status', { detail: { active: false } }),
    );
    expect(volumes.at(-1)).toBe(WEATHER_AUDIO_BASE_VOLUME);
    expect(paramUpdates.at(-1)).toMatchObject({ rainGain: 0.5, thunderGain: 0.8 });

    ctrl.stop();
    expect(listeners.get('arcward:audio-director-status')?.size ?? 0).toBe(0);

    // 2. app.flags containing 'audio-director' also suppresses standalone audio on attach.
    let flagCreateCount = 0;
    const { app: flagApp } = makeFakeApp('verdant-halo');
    Object.defineProperty(flagApp, 'flags', { value: ['weather', 'audio-director'] });
    const { doc: doc2 } = makeDoc(null);
    const { win: win2 } = makeWin();
    const ctrl2 = attachWeatherHud(flagApp, {
      doc: doc2,
      win: win2,
      intervalMs: 0,
      createAudio: () => {
        flagCreateCount++;
        return createAudio();
      },
    });
    expect(flagCreateCount).toBe(0);
    ctrl2.stop();
  });
});
