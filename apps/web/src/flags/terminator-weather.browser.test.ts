import type { RingPos, SimToMain } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringSpecFromName } from '@arcward/ringspec';
import { AUDIO_SOUNDSCAPE_CUE_EVENT, type AudioCaptionCue } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import {
  attachTerminatorWeather,
  type TerminatorWeatherController,
} from '../weather-terminator/boot.ts';
import flag, { TERMINATOR_WEATHER_FLAG } from './terminator-weather.ts';

let activeCtrl: TerminatorWeatherController | null = null;
let activeCleanup: (() => void) | undefined;

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  activeCleanup?.();
  activeCleanup = undefined;
});

function makeBrowserApp(initialPos: RingPos, initialTimeS: number) {
  const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
  const viewListeners = new Set<(m: Extract<SimToMain, { type: 'view' }>) => void>();
  let pos = { ...initialPos };
  let timeS = initialTimeS;
  let tick = 1_200;

  const app = {
    spec,
    sim: {
      on(type: string, cb: (m: unknown) => void) {
        if (type === 'view') {
          const typed = cb as (m: Extract<SimToMain, { type: 'view' }>) => void;
          viewListeners.add(typed);
          return () => viewListeners.delete(typed);
        }
        return () => {};
      },
      send() {},
    },
    readLiveView: () => ({ tick, pos, look: [0, 0] as [number, number] }),
    readCurrentView: () => ({
      pos,
      look: [0, 0] as [number, number],
      timeS,
      mode: 'walk' as const,
    }),
    onRingChange: () => () => {},
  } as unknown as App;

  const update = (nextPos: RingPos, nextTimeS: number) => {
    pos = { ...nextPos };
    timeS = nextTimeS;
    tick += 60;
    for (const cb of viewListeners) {
      cb({
        v: 1,
        type: 'view',
        pos,
        look: [0, 0],
        timeS,
        mode: 'walk',
      } as Extract<SimToMain, { type: 'view' }>);
    }
  };

  return { app, spec, update, viewListeners };
}

describe('?flags=terminator-weather browser DOM & lazy dynamic import (#1106 PR 2/2)', () => {
  it('emits real DOM directional captions for dawn mist & dusk gusts and dynamically loads via flag.apply()', async () => {
    expect(flag.name).toBe(TERMINATOR_WEATHER_FLAG);

    const basePos: RingPos = { ts0: 15, s: 40, u: 0, h: 6 };
    const probeSpec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const dawnT = timeForDayFraction(probeSpec, 1_000, 0.25);
    const duskT = timeForDayFraction(probeSpec, 1_000, 0.75);

    const { app, spec, update, viewListeners } = makeBrowserApp(basePos, dawnT);
    const received: AudioCaptionCue[] = [];
    const onCue = (ev: Event) => {
      received.push((ev as CustomEvent<AudioCaptionCue>).detail);
    };
    document.addEventListener(AUDIO_SOUNDSCAPE_CUE_EVENT, onCue);

    try {
      let nowMs = 5_000;
      activeCtrl = attachTerminatorWeather(app, {
        pollMs: 0,
        nowMs: () => nowMs,
        climateProvider: (_spec, _sNorm, _uNorm, out) => {
          out.rainMm = 1_900;
          out.tempC = 11;
          out.wetness = 0.82;
        },
      });

      const dawn = activeCtrl.evaluateNow();
      expect(dawn?.phase).toBe('dawn');
      expect(received).toHaveLength(1);
      expect(received[0]?.label).toBe('Dawn mist rising');

      nowMs += 2_000;
      update({ ts0: 15, s: 40, u: spec.widthM * 0.48, h: 6 }, duskT);
      const dusk = activeCtrl.evaluateNow();
      expect(dusk?.phase).toBe('dusk');
      expect(received).toHaveLength(2);
      expect(received[1]?.label).toBe('Dusk cooling gusts');
      expect(received[1]?.direction).toBe('right');

      activeCtrl.stop();
      activeCtrl = null;
      expect(viewListeners.size).toBe(0);

      // Verify lazy dynamic import lifecycle through `flag.apply(app)`.
      activeCleanup = flag.apply?.(app) as (() => void) | undefined;
      expect(typeof activeCleanup).toBe('function');
      const deadline = Date.now() + 3_000;
      while (viewListeners.size === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(viewListeners.size).toBe(1);
      activeCleanup?.();
      activeCleanup = undefined;
      expect(viewListeners.size).toBe(0);
    } finally {
      document.removeEventListener(AUDIO_SOUNDSCAPE_CUE_EVENT, onCue);
    }
  });
});
