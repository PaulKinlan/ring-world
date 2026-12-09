import type { SimToMain } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringSpecFromName } from '@arcward/ringspec';
import { createTerminatorMicroclimateSample } from '@arcward/sim';
import { AUDIO_SOUNDSCAPE_CUE_EVENT, type AudioCaptionCue } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import { attachTerminatorWeather, computeTerminatorCaptionCue } from './boot.ts';

describe('apps/web/src/weather-terminator/boot hardening (#2038)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sanitizes NaN/Infinity fields in computeTerminatorCaptionCue', () => {
    const sample = createTerminatorMicroclimateSample();
    sample.phase = 'dawn';
    sample.mistDensity = 0.5;
    sample.dewGlint = Number.NaN;
    sample.gustS = Number.NaN;
    sample.gustU = Number.POSITIVE_INFINITY;

    const cue = computeTerminatorCaptionCue(sample, Number.NaN, Number.NaN);
    expect(cue).not.toBeNull();
    expect(cue?.kind).toBe('terminator-dawn');
    expect(cue?.pan).toBe(0);
    expect(cue?.intensity).toBe(0.5);
    expect(cue?.tsMs).toBe(0);
    expect(computeTerminatorCaptionCue(null as never, 0, 0)).toBeNull();
  });

  it('sanitizes pollMs & backward/throwing nowMs, wraps extreme ts0, falls back on throwing climateProvider & isolates stop() (#2038)', () => {
    vi.useFakeTimers();
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const dawnT = timeForDayFraction(spec, 0, 0.25);

    let pose: LiveViewPose = {
      tick: 10,
      pos: { ts0: 1e308, s: 0, u: 0, h: 10 },
      look: null as unknown as [number, number],
    };
    const ringListeners = new Set<(next: unknown) => void>();
    const viewListeners = new Set<(m: Extract<SimToMain, { type: 'view' }>) => void>();

    const app = {
      spec,
      sim: {
        on(type: string, fn: (m: unknown) => void) {
          if (type === 'view') {
            const typed = fn as (m: Extract<SimToMain, { type: 'view' }>) => void;
            viewListeners.add(typed);
            return () => {
              viewListeners.delete(typed);
            };
          }
          return () => {
            throw new Error('offRepairs failed');
          };
        },
      },
      readLiveView: () => pose,
      readCurrentView: () => ({ timeS: dawnT }),
      onRingChange(cb: (next: unknown) => void) {
        ringListeners.add(cb);
        return () => {
          ringListeners.delete(cb);
        };
      },
    } as unknown as App;

    const cues: AudioCaptionCue[] = [];
    const doc = {
      dispatchEvent(ev: Event) {
        const custom = ev as CustomEvent<AudioCaptionCue>;
        if (custom.type === AUDIO_SOUNDSCAPE_CUE_EVENT) cues.push(custom.detail);
        return true;
      },
    };

    let clock: number | 'throw' = 10_000;
    // pollMs = Infinity must clamp to default 250 ms (not spin at 1 ms).
    const ctrl = attachTerminatorWeather(app, {
      doc,
      pollMs: Number.POSITIVE_INFINITY,
      nowMs: () => {
        if (clock === 'throw') throw new Error('clock boom');
        return clock;
      },
      climateProvider() {
        throw new Error('climate provider boom');
      },
    });

    // Initial evaluation ran at attach with extreme ts0 = 1e308, null look, and throwing climateProvider.
    const latest = ctrl.getLatestSample();
    expect(latest).not.toBeNull();
    expect(Number.isFinite(latest?.mistDensity ?? Number.NaN)).toBe(true);

    // Move to absS = 0 (exact dawn for dawnT) with null look — triggers 1st dawn caption after 250 ms poll.
    pose = {
      tick: 11,
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
      look: null as unknown as [number, number],
    };
    const cuesBeforeDawn = cues.length;
    vi.advanceTimersByTime(100);
    expect(cues.length).toBe(cuesBeforeDawn);
    vi.advanceTimersByTime(150);
    expect(cues.length).toBe(cuesBeforeDawn + 1);

    // Inside cooldown at forward clock -> no duplicate; backward clock jump allows new caption on next poll.
    clock = 10_500;
    vi.advanceTimersByTime(250);
    expect(cues.length).toBe(cuesBeforeDawn + 1);
    clock = 5_000;
    vi.advanceTimersByTime(250);
    expect(cues.length).toBe(cuesBeforeDawn + 2);

    // Throwing clock must not crash evaluateNow().
    clock = 'throw';
    expect(() => ctrl.evaluateNow()).not.toThrow();

    // Nullish onRingChange payload must not crash, and valid ring switch resets caption cooldown.
    clock = 5_500;
    pose = { tick: 12, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] };
    for (const cb of ringListeners) {
      expect(() => cb(null)).not.toThrow();
      cb({ timeS: dawnT });
    }
    const countBefore = cues.length;
    ctrl.evaluateNow();
    expect(cues.length).toBe(countBefore + 1);

    // Throwing offRepairs disposer must NOT prevent offRing or timer cleanup in stop().
    expect(() => ctrl.stop()).not.toThrow();
    expect(viewListeners.size).toBe(0);
    expect(ringListeners.size).toBe(0);
  });
});
