// Deterministic Node unit & budget tests for `?flags=weather-precip` synoptic HUD bridge (#1660, #1827).
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  BAROMETER_MIN_HPA,
  WEATHER_PRECIP_HUD_ACTION_EVENT,
  WEATHER_PRECIP_HUD_EVENT,
  WEATHER_PRECIP_HUD_READY_EVENT,
  type WeatherHudDetail,
} from '@arcward/ui';
import { createWeatherSample } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachSynopticWeatherHud, buildSynopticWeatherDetail, hasWeatherFlag } from './hud.ts';

function makeStubEnv(opts: { clean?: boolean; reducedMotion?: boolean } = {}) {
  let clean = opts.clean ?? false;
  let reduced = opts.reducedMotion ?? false;
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const mediaListeners = new Set<() => void>();
  const dispatched: Array<{ type: string; detail: unknown }> = [];

  const doc = {
    documentElement: {
      classList: {
        contains: (cls: string) => clean && cls === 'aw-clean',
      },
    },
    querySelector: (sel: string) => (clean && sel === '.aw-ui.aw-clean' ? {} : null),
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      dispatched.push({ type: ev.type, detail: ev.detail });
      const set = docListeners.get(ev.type);
      if (set) for (const fn of set) fn(ev);
      return true;
    },
  };

  const win = {
    matchMedia: () => ({
      get matches() {
        return reduced;
      },
      addEventListener(type: string, fn: () => void) {
        if (type === 'change') mediaListeners.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        if (type === 'change') mediaListeners.delete(fn);
      },
    }),
  };

  return {
    doc,
    win,
    dispatched,
    mediaListeners,
    setClean(next: boolean) {
      clean = next;
    },
    setReduced(next: boolean) {
      reduced = next;
      for (const fn of mediaListeners) fn();
    },
  };
}

function makeFakeApp(initialName = 'amber-reach') {
  let spec = ringSpecFromName(initialName).spec;
  let timeS = 0;
  let ringListener: ((next: AppRingUpdate) => void) | null = null;

  const app = {
    get spec() {
      return spec;
    },
    flags: ['weather-precip'],
    readLiveView: () => ({
      tick: 2,
      pos: { ts0: 0, s: 25, u: -10, h: 12 },
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 25, u: -10, h: 12 },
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
    swapRing(name: string) {
      spec = ringSpecFromName(name).spec;
      ringListener?.({
        spec,
        address: {
          ring: name,
          overrides: {},
          flags: ['weather-precip'],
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

describe('weather/hud synoptic barometer bridge (#1660, #1827)', () => {
  it('sanitizes non-finite samples, derives squall/approaching/vacuum states, and clamps bounds', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const badSample = createWeatherSample();
    badSample.airDensity = Number.NaN;
    badSample.precipRate = 99;
    badSample.windS_mps = Number.POSITIVE_INFINITY;
    badSample.windU_mps = Number.NaN;
    badSample.stormCellDistM = -50;
    badSample.tempC = 999;

    const vacuumFallback = buildSynopticWeatherDetail(
      spec,
      { ts0: 0, s: 0, u: 0, h: 10 },
      badSample,
      null,
    );
    expect(vacuumFallback.frontPhase).toBe('vacuum');
    expect(vacuumFallback.pressureHpa).toBe(BAROMETER_MIN_HPA);
    expect(vacuumFallback.windSpeedMps).toBe(0);
    expect(vacuumFallback.precipRate).toBe(0);

    const stormSample = createWeatherSample();
    stormSample.airDensity = 1.22;
    stormSample.precipKind = 'rain';
    stormSample.precipRate = 0.85;
    stormSample.windS_mps = -12;
    stormSample.windU_mps = 12;
    stormSample.cloudCover = 0.92;
    stormSample.visibilityM = 900;
    stormSample.stormCellDistM = 3_500;
    stormSample.tempC = 14;

    const calmAhead = createWeatherSample();
    calmAhead.airDensity = 1.22;
    calmAhead.precipKind = 'none';
    calmAhead.precipRate = 0;
    calmAhead.cloudCover = 0.2;
    calmAhead.stormCellDistM = 40_000;

    const squall = buildSynopticWeatherDetail(
      spec,
      { ts0: 0, s: 10, u: 5, h: 20 },
      stormSample,
      calmAhead,
    );
    expect(squall.frontPhase).toBe('squall');
    expect(squall.precipKind).toBe('rain');
    expect(squall.pressureHpa).toBeLessThan(1005);
    expect(squall.windDirDeg).toBeGreaterThanOrEqual(0);
    expect(squall.windDirDeg).toBeLessThan(360);
    expect(squall.forecastSummary).toBe('Rain Squall');
  });

  it('replays READY events, handles scan-front/toggle-mute actions, respects Clean View & reduced-motion, swaps rings, and cleans up on stop()', () => {
    const env = makeStubEnv({ clean: false, reducedMotion: false });
    const { app, swapRing } = makeFakeApp('amber-reach');

    const ctrl = attachSynopticWeatherHud(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      intervalMs: 0,
    });

    const initial = env.dispatched.find((e) => e.type === WEATHER_PRECIP_HUD_EVENT)
      ?.detail as WeatherHudDetail;
    expect(initial.active).toBe(true);
    expect(initial.visible).toBe(true);
    expect(Number.isFinite(initial.pressureHpa)).toBe(true);
    expect(ctrl.reducedMotion).toBe(false);

    // Late UI mount replay emits current telemetry immediately.
    const countBeforeReady = env.dispatched.filter(
      (e) => e.type === WEATHER_PRECIP_HUD_EVENT,
    ).length;
    env.doc.dispatchEvent({ type: WEATHER_PRECIP_HUD_READY_EVENT });
    expect(
      env.dispatched.filter((e) => e.type === WEATHER_PRECIP_HUD_EVENT).length,
    ).toBeGreaterThan(countBeforeReady);

    // Mute and scan actions synchronize controller & UI state cleanly.
    env.doc.dispatchEvent({
      type: WEATHER_PRECIP_HUD_ACTION_EVENT,
      detail: { action: 'toggle-mute', muted: true },
    });
    expect(ctrl.muted).toBe(true);
    expect((env.dispatched.at(-1)?.detail as WeatherHudDetail | undefined)?.alertsMuted).toBe(true);

    const preScan = env.dispatched.length;
    env.doc.dispatchEvent({
      type: WEATHER_PRECIP_HUD_ACTION_EVENT,
      detail: { action: 'scan-front', muted: true },
    });
    expect(env.dispatched.length).toBeGreaterThan(preScan);

    // Clean View (.aw-clean) and reduced-motion changes are respected cleanly.
    env.setClean(true);
    expect(ctrl.visible).toBe(false);
    const cleanSnap = ctrl.sampleNow();
    expect(cleanSnap?.visible).toBe(false);
    env.setClean(false);
    expect(ctrl.visible).toBe(true);

    env.setReduced(true);
    expect(ctrl.reducedMotion).toBe(true);

    // Ring swap re-samples immediately for the new ring.
    const preSwapCount = env.dispatched.filter((e) => e.type === WEATHER_PRECIP_HUD_EVENT).length;
    swapRing('verdant-halo');
    expect(
      env.dispatched.filter((e) => e.type === WEATHER_PRECIP_HUD_EVENT).length,
    ).toBeGreaterThan(preSwapCount);

    // Stop tears down DOM/media listeners and emits active: false, visible: false.
    ctrl.stop();
    const stoppedDetail = [...env.dispatched]
      .reverse()
      .find((e) => e.type === WEATHER_PRECIP_HUD_EVENT)?.detail as WeatherHudDetail;
    expect(stoppedDetail.active).toBe(false);
    expect(stoppedDetail.visible).toBe(false);
    expect(env.mediaListeners.size).toBe(0);

    const afterStopEvents = env.dispatched.filter(
      (e) => e.type === WEATHER_PRECIP_HUD_EVENT,
    ).length;
    env.doc.dispatchEvent({ type: WEATHER_PRECIP_HUD_READY_EVENT });
    env.doc.dispatchEvent({
      type: WEATHER_PRECIP_HUD_ACTION_EVENT,
      detail: { action: 'scan-front', muted: false },
    });
    expect(env.dispatched.filter((e) => e.type === WEATHER_PRECIP_HUD_EVENT).length).toBe(
      afterStopEvents,
    );
  });

  it('samples synoptic weather well inside 0.5 ms per-poll CPU budget', async () => {
    const { app, setTimeS } = makeFakeApp('amber-reach');
    const env = makeStubEnv();
    const ctrl = attachSynopticWeatherHud(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      intervalMs: 0,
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
    console.info(
      `[web-weather-hud] sampleNow=${perPollMs.toFixed(5)} ms/poll (budget 0.50 ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    ctrl.stop();
    // Real budget <= 0.50 ms/poll; Rule-9 10x CI limit = 5.0 ms.
    expect(perPollMs).toBeLessThan(5.0);
  });

  it('guards stub docs lacking querySelector, throwing matchMedia, non-finite intervalMs, and isolated stop()', () => {
    const { app } = makeFakeApp('amber-reach');
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    // Minimal stub document without querySelector must NOT evaluate as Clean View!
    const stubDocNoQs = {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent(ev: { type: string; detail?: unknown }) {
        dispatched.push({ type: ev.type, detail: ev.detail });
        return true;
      },
    } as unknown as Document;
    const throwingWin = {
      matchMedia() {
        throw new Error('matchMedia unavailable');
      },
    } as unknown as Window;
    const origOffRing = app.onRingChange;
    (app as { onRingChange?: unknown }).onRingChange = (fn: (next: AppRingUpdate) => void) => {
      origOffRing?.(fn);
      return () => {
        throw new Error('offRing boom');
      };
    };

    const ctrl = attachSynopticWeatherHud(app, {
      doc: stubDocNoQs,
      win: throwingWin,
      intervalMs: Number.POSITIVE_INFINITY,
    });
    expect(ctrl.visible).toBe(true);
    expect(ctrl.reducedMotion).toBe(false);
    expect(ctrl.getLatest()?.visible).toBe(true);

    // Throwing offRing must not block deactivation event dispatch in stop().
    expect(() => ctrl.stop()).not.toThrow();
    const last = dispatched.at(-1)?.detail as WeatherHudDetail | undefined;
    expect(last?.active).toBe(false);
  });

  it('suppresses the duplicate bottom-left ui-weather-hud panel when ?flags=weather is also active (#2835)', () => {
    const env = makeStubEnv();
    const { app } = makeFakeApp('amber-reach');
    (app as { flags: readonly string[] }).flags = ['weather', 'weather-precip'];
    expect(hasWeatherFlag(app)).toBe(true);

    const ctrl = attachSynopticWeatherHud(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      intervalMs: 0,
    });
    expect(ctrl.visible).toBe(false);
    const first = env.dispatched.find((e) => e.type === WEATHER_PRECIP_HUD_EVENT)
      ?.detail as WeatherHudDetail;
    expect(first.active).toBe(false);
    expect(first.visible).toBe(false);

    // Late UI shell mount READY replay must keep the duplicate panel hidden.
    env.doc.dispatchEvent({ type: WEATHER_PRECIP_HUD_READY_EVENT });
    const replayed = env.dispatched.at(-1)?.detail as WeatherHudDetail;
    expect(replayed.active).toBe(false);
    expect(replayed.visible).toBe(false);
    ctrl.stop();

    // Explicit opt-out restores standalone visibility.
    const standalone = attachSynopticWeatherHud(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      intervalMs: 0,
      dedupeWithWeatherFlag: false,
    });
    expect(standalone.visible).toBe(true);
    const standaloneDetail = env.dispatched.at(-1)?.detail as WeatherHudDetail | undefined;
    expect(standaloneDetail?.active).toBe(true);
    standalone.stop();
  });
});
