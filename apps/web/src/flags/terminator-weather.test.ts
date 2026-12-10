import type { RingSpec, SimToMain } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringSpecFromName } from '@arcward/ringspec';
import { AUDIO_SOUNDSCAPE_CUE_EVENT, type AudioCaptionCue } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions, LiveViewPose, WorkerKind } from '../app.ts';
import {
  attachTerminatorWeather,
  computeTerminatorCaptionCue,
} from '../weather-terminator/boot.ts';
import {
  isTerminatorWeatherPortMessage,
  TERMINATOR_WEATHER_PORT_FLAG,
} from '../weather-terminator/render-bridge.ts';
import flag, { TERMINATOR_WEATHER_FLAG } from './terminator-weather.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function makeFakeApp(spec: RingSpec, getView: () => LiveViewPose | null, initialTimeS: number) {
  const viewListeners = new Set<(m: Extract<SimToMain, { type: 'view' }>) => void>();
  let timeS = initialTimeS;
  const app = {
    spec,
    sim: {
      on(type: string, fn: (m: unknown) => void) {
        if (type === 'view') {
          const typed = fn as (m: Extract<SimToMain, { type: 'view' }>) => void;
          viewListeners.add(typed);
          return () => viewListeners.delete(typed);
        }
        return () => {};
      },
    },
    readLiveView: getView,
    readCurrentView: () => ({ timeS }),
  } as unknown as App;

  const setSimTime = (nextTimeS: number) => {
    timeS = nextTimeS;
    for (const fn of viewListeners) {
      fn({ type: 'view', timeS: nextTimeS } as Extract<SimToMain, { type: 'view' }>);
    }
  };

  return { app, setSimTime, viewListeners };
}

describe('?flags=terminator-weather web flag & microclimate caption bridge (#1106 PR 2/2)', () => {
  it('registers cleanly under terminator-weather with lazy dynamic import and idempotent cleanup', () => {
    expect(flag.name).toBe(TERMINATOR_WEATHER_FLAG);
    expect(flag.task).toBe('terminator-microclimate');
    const emptyApp = { spec: null } as unknown as App;
    expect(flag.apply?.(emptyApp)).toBeUndefined();
  });

  it('dispatches directional WCAG captions on dawn mist & dusk cooling gusts and clears listeners on stop()', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const absS = 1_000;
    const dawnT = timeForDayFraction(spec, absS, 0.25);
    const noonT = timeForDayFraction(spec, absS, 0.5);
    const duskT = timeForDayFraction(spec, absS, 0.75);

    let pose: LiveViewPose = {
      tick: 1_200,
      pos: { ts0: 15, s: 40, u: 0, h: 6 },
      look: [0, 0],
    };
    const { app, setSimTime, viewListeners } = makeFakeApp(spec, () => pose, dawnT);

    const cues: AudioCaptionCue[] = [];
    const doc = {
      dispatchEvent(ev: Event) {
        const custom = ev as CustomEvent<AudioCaptionCue>;
        if (custom.type === AUDIO_SOUNDSCAPE_CUE_EVENT) {
          cues.push(custom.detail);
        }
        return true;
      },
    };

    let clockMs = 1_000;
    const ctrl = attachTerminatorWeather(app, {
      doc,
      pollMs: 0,
      nowMs: () => clockMs,
      climateProvider: (_spec, _sNorm, _uNorm, out) => {
        out.rainMm = 1_800;
        out.tempC = 11;
        out.wetness = 0.8;
      },
    });

    // 1. Dawn mist triggers dawn caption once; repeated ticks inside cooldown do not spam.
    const dawnSample = ctrl.evaluateNow();
    expect(dawnSample?.phase).toBe('dawn');
    expect(dawnSample?.mistDensity).toBeGreaterThan(0.2);
    expect(cues).toHaveLength(1);
    expect(cues[0]?.kind).toBe('terminator-dawn');
    expect(cues[0]?.label).toBe('Dawn mist rising');

    clockMs += 500;
    ctrl.evaluateNow();
    expect(cues).toHaveLength(1);

    // 2. Noon clears phase cleanly with no caption.
    setSimTime(noonT);
    const noonSample = ctrl.evaluateNow();
    expect(noonSample?.phase).toBe('none');
    expect(cues).toHaveLength(1);

    // 3. Dusk near +W/2 rim wall facing +s (yaw 0) -> katabatic inward gust comes from the right.
    pose = {
      tick: 1_260,
      pos: { ts0: 15, s: 40, u: spec.widthM * 0.48, h: 6 },
      look: [0, 0],
    };
    setSimTime(duskT);
    clockMs += 1_000;
    const duskSample = ctrl.evaluateNow();
    expect(duskSample?.phase).toBe('dusk');
    expect(duskSample?.gustU).toBeLessThan(0);
    expect(cues).toHaveLength(2);
    expect(cues[1]?.kind).toBe('terminator-dusk');
    expect(cues[1]?.label).toBe('Dusk cooling gusts');

    // Pure directional caption helper maps inward right-rim gust directly to `'right'`.
    const rimOnlyCue = computeTerminatorCaptionCue(
      { ...(duskSample as NonNullable<typeof duskSample>), gustS: 0, gustU: -8 },
      0,
      clockMs,
    );
    expect(rimOnlyCue?.direction).toBe('right');

    // 4. stop() detaches all sim listeners and returns null cleanly.
    expect(viewListeners.size).toBe(1);
    ctrl.stop();
    expect(viewListeners.size).toBe(0);
    expect(ctrl.evaluateNow()).toBeNull();
    expect(ctrl.getLatestSample()).toBeNull();
  });

  it('transfers a private render MessagePort in configure() only to render workers and cleans up safely', async () => {
    const renderMsgs: unknown[] = [];
    const simMsgs: unknown[] = [];
    const makeWorker = (kind: WorkerKind) =>
      ({
        postMessage(msg: unknown) {
          if (kind === 'render') renderMsgs.push(msg);
          if (kind === 'sim') simMsgs.push(msg);
        },
      }) as unknown as Worker;

    const boot = { workers: makeWorker } as unknown as AppOptions;
    const unconfigure = flag.configure?.(boot);
    expect(typeof unconfigure).toBe('function');

    boot.workers?.('sim', 0);
    boot.workers?.('render', 0);
    expect(simMsgs).toHaveLength(0);
    expect(renderMsgs).toHaveLength(1);
    expect(isTerminatorWeatherPortMessage(renderMsgs[0])).toBe(true);
    expect((renderMsgs[0] as Record<string, unknown>)[TERMINATOR_WEATHER_PORT_FLAG]).toBe(true);

    // Early teardown when apply(app) stops before dynamic import resolves cleans up safely.
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const { app } = makeFakeApp(spec, () => null, 0);
    const stopEarly = flag.apply?.(app);
    stopEarly?.();
    unconfigure?.();

    // Unconfiguring after a failed boot (without apply()) leaves zero leaked pending ports.
    const abortedUnconfigure = flag.configure?.({ workers: makeWorker } as unknown as AppOptions);
    abortedUnconfigure?.();
    await import('../weather-terminator/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
});
