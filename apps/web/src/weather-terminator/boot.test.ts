// Unit, seam-wrap, non-finite hardening, and Rule-9 budget tests for `?flags=terminator-weather`
// (`apps/web/src/weather-terminator/boot.ts`, #1106, #1873).
import {
  parseFlags,
  type RenderPass,
  type RingSpec,
  type SimToMain,
  type WorkerScope,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { createTerminatorMicroclimateSample } from '@arcward/sim';
import { AUDIO_SOUNDSCAPE_CUE_EVENT, type AudioCaptionCue } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate, LiveViewPose } from '../app.ts';
import { TERMINATOR_WEATHER_FLAG } from '../flags/terminator-weather.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachTerminatorWeather, computeTerminatorCaptionCue } from './boot.ts';
import {
  attachTerminatorWeatherRenderBridge,
  TERMINATOR_WEATHER_PORT_FLAG,
} from './render-bridge.ts';

function makeStubApp(initialSpec: RingSpec | undefined, initialTimeS = 0) {
  let spec = initialSpec;
  let timeS = initialTimeS;
  let pose: LiveViewPose | null = {
    tick: 100,
    pos: { ts0: 0, s: 10, u: 0, h: 6 },
    look: [0, 0],
  };
  const viewListeners = new Set<(m: Extract<SimToMain, { type: 'view' }>) => void>();
  const repairListeners = new Set<
    (m: { type: 'artificialRepairs'; repairedMask: number }) => void
  >();
  const ringListeners = new Set<(u: AppRingUpdate) => void>();

  const app = {
    get spec() {
      return spec;
    },
    sim: {
      on(type: string, fn: (m: unknown) => void) {
        if (type === 'view') {
          const typed = fn as (m: Extract<SimToMain, { type: 'view' }>) => void;
          viewListeners.add(typed);
          return () => viewListeners.delete(typed);
        }
        if (type === 'artificialRepairs') {
          const typed = fn as (m: { type: 'artificialRepairs'; repairedMask: number }) => void;
          repairListeners.add(typed);
          return () => repairListeners.delete(typed);
        }
        return () => {};
      },
    },
    readLiveView: () => pose,
    readCurrentView: () => ({ timeS }),
    onRingChange: (fn: (u: AppRingUpdate) => void) => {
      ringListeners.add(fn);
      return () => ringListeners.delete(fn);
    },
  } as unknown as App;

  return {
    app,
    viewListeners,
    repairListeners,
    ringListeners,
    setPose(next: LiveViewPose | null) {
      pose = next;
    },
    setSpec(next: RingSpec | undefined) {
      spec = next;
    },
    setSimTime(nextTimeS: number) {
      timeS = nextTimeS;
      for (const fn of viewListeners) {
        fn({ type: 'view', timeS: nextTimeS } as Extract<SimToMain, { type: 'view' }>);
      }
    },
    emitRepairs(repairedMask: number) {
      for (const fn of repairListeners) {
        fn({ type: 'artificialRepairs', repairedMask });
      }
    },
    swapRing(nextSpec: RingSpec, nextTimeS = 0) {
      spec = nextSpec;
      timeS = nextTimeS;
      for (const fn of ringListeners) {
        fn({
          spec: nextSpec,
          timeS: nextTimeS,
          spawn: { ts0: 0, s: 0, u: 0, h: 0 },
          look: [0, 0],
          mode: 'walk',
          fromClass: 'small',
          toClass: 'small',
          keepView: false,
        } as unknown as AppRingUpdate);
      }
    },
  };
}

describe('weather-terminator/boot (#1106, #1873)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is on with a bare link since 2026-12-11, off on a low-quality start and with no-terminator-weather', () => {
    expect(SKELETON_DEFAULT_FLAGS).toContain(TERMINATOR_WEATHER_FLAG);
    const bareFlags = resolveSkeletonDefaultFlags(parseFlags(''));
    expect(bareFlags).toContain(TERMINATOR_WEATHER_FLAG);
    const active = flagsOn(bareFlags, allFlags());
    expect(active.some((f) => f.name === TERMINATOR_WEATHER_FLAG)).toBe(true);
    expect(resolveSkeletonDefaultFlags(parseFlags(''), { lowStart: true })).not.toContain(
      TERMINATOR_WEATHER_FLAG,
    );
    expect(resolveSkeletonDefaultFlags(parseFlags('?flags=no-terminator-weather'))).not.toContain(
      TERMINATOR_WEATHER_FLAG,
    );
  });

  it('hardens computeTerminatorCaptionCue against none phase, infinite/NaN gusts, and yaw panning', () => {
    const sample = createTerminatorMicroclimateSample();
    sample.phase = 'none';
    expect(computeTerminatorCaptionCue(sample, 0, 100)).toBeNull();

    sample.phase = 'dusk';
    sample.gustS = Number.POSITIVE_INFINITY;
    sample.gustU = 0;
    sample.gustMps = Number.NaN;
    sample.audioGustLevel = Number.POSITIVE_INFINITY;
    sample.mistDensity = Number.NaN;
    const infCue = computeTerminatorCaptionCue(sample, Number.NaN, Number.NaN);
    expect(infCue).not.toBeNull();
    expect(infCue?.pan).toBe(0);
    expect(infCue?.direction).toBe('center');
    expect(infCue?.intensity).toBe(1);
    expect(infCue?.tsMs).toBe(0);

    // Facing +s (yaw 0): wind toward -u (+right rim blowing inward) produces right pan (> 0.25).
    sample.gustS = 0;
    sample.gustU = -8;
    sample.gustMps = 8;
    expect(computeTerminatorCaptionCue(sample, 0, 500)?.direction).toBe('right');
    // Turning 180 deg (-s) puts the same incoming wind on the left.
    expect(computeTerminatorCaptionCue(sample, Math.PI, 500)?.direction).toBe('left');
  });

  it('guards null/non-finite poses, degenerate ring dimensions, and non-finite climate outputs', () => {
    const validSpec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const stub = makeStubApp(undefined);
    let nowVal = Number.NaN;
    const cues: AudioCaptionCue[] = [];
    const doc = {
      dispatchEvent(ev: Event) {
        if (ev.type === AUDIO_SOUNDSCAPE_CUE_EVENT) {
          cues.push((ev as CustomEvent<AudioCaptionCue>).detail);
        }
        return true;
      },
    };

    const ctrl = attachTerminatorWeather(stub.app, {
      doc,
      pollMs: 0,
      nowMs: () => nowVal,
      climateProvider: (_spec, _s, _u, out) => {
        out.rainMm = 500;
        out.tempC = Number.NaN;
        out.wetness = Number.POSITIVE_INFINITY;
      },
    });

    // Missing spec -> null.
    expect(ctrl.evaluateNow()).toBeNull();
    expect(ctrl.getLatestSample()).toBeNull();

    // Degenerate circumference/width -> null.
    stub.setSpec({ ...validSpec, circumferenceM: 0 });
    expect(ctrl.evaluateNow()).toBeNull();
    stub.setSpec({ ...validSpec, widthM: Number.NaN });
    expect(ctrl.evaluateNow()).toBeNull();

    // Non-finite view pose -> null.
    stub.setSpec(validSpec);
    stub.setPose(null);
    expect(ctrl.evaluateNow()).toBeNull();
    stub.setPose({ tick: 1, pos: { ts0: 0, s: Number.NaN, u: 0, h: 5 }, look: [0, 0] });
    expect(ctrl.evaluateNow()).toBeNull();

    // Valid pose at dawn clamps NaN/Infinity climate fields & NaN nowMs cleanly.
    const dawnT = timeForDayFraction(validSpec, 0, 0.25);
    stub.setSimTime(dawnT);
    stub.setPose({ tick: 2, pos: { ts0: 0, s: 10, u: 0, h: 6 }, look: [Number.NaN, 0] });
    const s = ctrl.evaluateNow();
    expect(s).not.toBeNull();
    expect(s?.phase).toBe('dawn');
    expect(Number.isFinite(s?.mistDensity)).toBe(true);
    expect(cues).toHaveLength(1);
    expect(cues[0]?.tsMs).toBe(0);

    // Repeating inside cooldown suppresses duplicate caption; advancing past 12 s emits again.
    nowVal = 1_000;
    ctrl.evaluateNow();
    nowVal = 11_999;
    ctrl.evaluateNow();
    expect(cues).toHaveLength(1);
    nowVal = 12_000;
    ctrl.evaluateNow();
    expect(cues).toHaveLength(2);

    ctrl.stop();
  });

  it('wraps climate distance cleanly across s = 0, isolates ring swaps & artificialRepairs, and cleans up timer on stop()', () => {
    vi.useFakeTimers();
    const specA = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const specB = ringSpecFromName('verdant-halo', {
      ringClass: 'small',
      light: 'artificial',
    }).spec;
    const dawnA = timeForDayFraction(specA, 0, 0.25);

    const stub = makeStubApp(specA, dawnA);
    let climateCalls = 0;
    const cues: AudioCaptionCue[] = [];
    const doc = {
      dispatchEvent(ev: Event) {
        if (ev.type === AUDIO_SOUNDSCAPE_CUE_EVENT) {
          cues.push((ev as CustomEvent<AudioCaptionCue>).detail);
        }
        return true;
      },
    };

    // Place just before the s = 0 seam (C - 10 m).
    stub.setPose({
      tick: 1,
      pos: { ts0: 0, s: specA.circumferenceM - 10, u: 0, h: 6 },
      look: [0, 0],
    });
    const ctrl = attachTerminatorWeather(stub.app, {
      doc,
      pollMs: 250,
      climateProvider: (_spec, _s, _u, out) => {
        climateCalls++;
        out.rainMm = 1_800;
        out.tempC = 12;
        out.wetness = 0.8;
      },
    });
    expect(climateCalls).toBe(1);
    expect(ctrl.getLatestSample()).not.toBeNull();

    // Stepping 20 m across the s = 0 seam (to +10 m) is inside CLIMATE_REFRESH_M (250 m) -> no redundant rebuild.
    stub.setPose({ tick: 2, pos: { ts0: 0, s: 10, u: 0, h: 6 }, look: [0, 0] });
    vi.advanceTimersByTime(250);
    expect(climateCalls).toBe(1);

    // Stepping 300 m past seam refreshes climate cleanly.
    stub.setPose({ tick: 3, pos: { ts0: 0, s: 310, u: 0, h: 6 }, look: [0, 0] });
    vi.advanceTimersByTime(250);
    expect(climateCalls).toBe(2);

    // Malformed artificialRepairs does not corrupt state; ring swap clears latest sample & climate cache.
    stub.emitRepairs(Number.NaN);
    stub.emitRepairs(0b1111_1111);
    const noonB = timeForDayFraction(specB, 0, 0.5);
    stub.swapRing(specB, noonB);
    expect(ctrl.getLatestSample()).toBeNull();
    vi.advanceTimersByTime(250);
    expect(climateCalls).toBe(3);

    // Idempotent stop detaches every sim/ring listener and stops interval ticks.
    ctrl.stop();
    ctrl.stop();
    expect(stub.viewListeners.size).toBe(0);
    expect(stub.repairListeners.size).toBe(0);
    expect(stub.ringListeners.size).toBe(0);
    expect(ctrl.getLatestSample()).toBeNull();
    const cuesAtStop = cues.length;
    vi.advanceTimersByTime(2_000);
    expect(cues.length).toBe(cuesAtStop);
  });

  it('evaluates microclimate well inside 0.5 ms per-poll CPU budget', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const dawnT = timeForDayFraction(spec, 0, 0.25);
    const stub = makeStubApp(spec, dawnT);
    const ctrl = attachTerminatorWeather(stub.app, {
      doc: null,
      pollMs: 0,
      climateProvider: (_s, _sn, _un, out) => {
        out.rainMm = 1_500;
        out.tempC = 12;
        out.wetness = 0.7;
      },
    });

    const N = 200;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          stub.setSimTime(dawnT + i * 5);
          ctrl.evaluateNow();
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const perCallMs = m.normalisedMs / N;
    console.info(
      `[web-weather-terminator] evaluateNow=${perCallMs.toFixed(5)} ms/poll (budget 0.50 ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    ctrl.stop();
    // Real budget <= 0.50 ms/poll; Rule-9 10x CI limit = 5.0 ms.
    expect(perCallMs).toBeLessThan(5.0);
  });

  it('streams live artificialRepairs over renderPort to TerminatorWeatherPass, resets on ring swap, and clears on stop()', async () => {
    const specA = ringSpecFromName('amber-reach', {
      ringClass: 'small',
      light: 'artificial',
    }).spec;
    const specB = ringSpecFromName('verdant-halo', {
      ringClass: 'small',
      light: 'artificial',
    }).spec;
    const stub = makeStubApp(specA, timeForDayFraction(specA, 0, 0.25));

    const scope = new EventTarget();
    const hooks = attachTerminatorWeatherRenderBridge(scope as unknown as WorkerScope, {});
    const masks: number[] = [];
    const pass: RenderPass & { setRepairedMask(mask: number): void } = {
      name: 'weather-terminator',
      order: 325,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setRepairedMask(mask: number) {
        masks.push(mask);
      },
    };
    hooks.onPasses?.([pass], specA);
    expect(masks).toEqual([0]);

    const channel = new MessageChannel();
    let portDeliveries = 0;
    const onPortMsg = (): void => {
      portDeliveries++;
    };
    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { [TERMINATOR_WEATHER_PORT_FLAG]: true, port: channel.port2 },
      }),
    );
    channel.port2.addEventListener('message', onPortMsg);

    const waitNextPort = async (expected = 1): Promise<void> => {
      const target = portDeliveries + expected;
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThanOrEqual(target), {
        interval: 1,
        timeout: 5_000,
      });
    };

    try {
      const ctrl = attachTerminatorWeather(stub.app, {
        doc: null,
        pollMs: 0,
        renderPort: channel.port1,
      });
      await waitNextPort(1);
      expect(masks).toEqual([0, 0]);

      // Redundant identical mask (0) and malformed NaN masks are ignored cleanly.
      stub.emitRepairs(0);
      stub.emitRepairs(Number.NaN);
      await Promise.resolve();
      await new Promise<void>((r) => queueMicrotask(r));
      expect(masks).toEqual([0, 0]);

      // Real repair updates TerminatorWeatherPass.setRepairedMask over the MessagePort.
      const beforeRepair = portDeliveries;
      stub.emitRepairs(0b1011);
      stub.emitRepairs(0b1011);
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThan(beforeRepair), {
        interval: 1,
        timeout: 5_000,
      });
      expect(masks).toEqual([0, 0, 0b1011]);

      // Ring swap clears specA and resets mask to 0 on specB cleanly.
      const beforeSwap = portDeliveries;
      stub.swapRing(specB, timeForDayFraction(specB, 0, 0.5));
      hooks.onRing?.(specB);
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThanOrEqual(beforeSwap + 2), {
        interval: 1,
        timeout: 5_000,
      });
      expect(masks.at(-1)).toBe(0);

      // Repairs on specB stream cleanly, then stop() clears mask to 0 and closes the port.
      const beforeRepairsB = portDeliveries;
      stub.emitRepairs(0b0101);
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThan(beforeRepairsB), {
        interval: 1,
        timeout: 5_000,
      });
      expect(masks.at(-1)).toBe(0b0101);

      const beforeStop = portDeliveries;
      ctrl.stop();
      await vi.waitFor(() => expect(portDeliveries).toBeGreaterThan(beforeStop), {
        interval: 1,
        timeout: 5_000,
      });
      expect(masks.at(-1)).toBe(0);
    } finally {
      channel.port2.removeEventListener('message', onPortMsg);
      channel.port2.close();
    }
  });

  it('wraps extreme ts0 = 1e305 without NaN and isolates prototype-inherited sim payloads & throwing hooks', async () => {
    const { wrapTerminatorAbsS } = await import('./boot.ts');
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const wrapped = wrapTerminatorAbsS({ ts0: 1e305, s: 12.5, u: 0, h: 6 }, spec.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(spec.circumferenceM);

    const stub = makeStubApp(spec, timeForDayFraction(spec, 0, 0.25));
    stub.setPose({
      tick: 200,
      pos: { ts0: 1e305, s: 12.5, u: 0, h: 6 },
      look: undefined as unknown as [number, number],
    });
    const ctrl = attachTerminatorWeather(stub.app, {
      doc: {
        dispatchEvent: () => {
          throw new Error('caption listener boom');
        },
      },
      pollMs: 0,
      climateProvider: () => {
        throw new Error('climate provider boom');
      },
    });
    // Prototype-inherited view / artificialRepairs messages must be ignored.
    for (const fn of stub.viewListeners) {
      fn(Object.create({ type: 'view', timeS: 99_999 }));
    }
    for (const fn of stub.repairListeners) {
      fn(Object.create({ type: 'artificialRepairs', repairedMask: 0xffff }));
    }
    const sample = ctrl.evaluateNow();
    expect(sample).not.toBeNull();
    expect(Number.isFinite(sample?.mistDensity ?? Number.NaN)).toBe(true);
    expect(() => ctrl.stop()).not.toThrow();
  });
});
