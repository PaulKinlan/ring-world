import type {
  StartWeatherOptions,
  ThunderArrivalEvent,
  WeatherAudioHandle,
  WeatherParams,
} from '@arcward/audio';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachWeatherHud, shouldIgnoreWeatherHotkey, WEATHER_HUD_EVENT } from './boot.ts';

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
    const cleanDoc = (clean: boolean, modal = false) =>
      ({
        activeElement: null,
        documentElement: {
          classList: { contains: (c: string) => clean && c === 'aw-clean' },
        },
        querySelector: (sel: string) => {
          if (modal && sel.includes('dialog')) return {};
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
});
