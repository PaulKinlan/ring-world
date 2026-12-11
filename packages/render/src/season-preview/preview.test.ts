// Node tests for `SeasonPreview` (#4949, docs/tasks/render-season-preview.md).
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { EcologyPass } from '../ecology/pass.ts';
import {
  computeEcologyBlendInto,
  type EcologyFieldState,
  type EcologyVisualBlend,
} from '../ecology/types.ts';
import { WeatherPass } from '../weather/pass.ts';
import type { WeatherRenderSample } from '../weather/types.ts';
import {
  blendEcologySeasonState,
  blendWeatherSeasonSample,
  createSetterChannel,
  ecologySeasonChannel,
  weatherSeasonChannel,
} from './channel.ts';
import { SeasonPreview } from './preview.ts';
import type { SeasonChannel, SeasonSlot } from './types.ts';

const DAYS = 360;

function ecologyAt(day: number): EcologyFieldState {
  const phase = (day / DAYS) * 360;
  return {
    totalProducer: 0.5 + 0.3 * Math.sin((phase * Math.PI) / 180),
    totalConsumer: 0.4,
    damage: 0.1,
    growthScale: 1 + 0.5 * Math.sin((phase * Math.PI) / 180),
    wetnessScale: 1,
    seasonPhaseDeg: phase,
  };
}

function weatherAt(day: number): WeatherRenderSample {
  const phase = day / DAYS;
  const winter = phase > 0.6 && phase < 0.9;
  return {
    precipKind: winter ? 'snow' : 'rain',
    precipRate: winter ? 0.8 : 0.2,
    windS_mps: 3,
    windU_mps: 1,
    cloudCover: 0.5,
    visibilityM: 20_000,
    stormCellDistM: 50_000,
    seasonPhase: phase,
    tempC: 14 + 12 * Math.sin(phase * 2 * Math.PI),
    airDensity: 1.2,
  };
}

/** A stand-in pass: remembers every value its setter was given. */
function fakeTarget<S>() {
  const calls: (S | null)[] = [];
  return {
    calls,
    current: null as S | null,
    set(v: S | null) {
      this.current = v;
      calls.push(v);
    },
  };
}

function blendOf(state: EcologyFieldState | null): EcologyVisualBlend {
  const out: EcologyVisualBlend = {
    sporeGain: 0,
    bloomGain: 0,
    mistGain: 0,
    stressMix: 0,
    seasonSin: 0,
    seasonCos: 1,
    pulseHz: 0,
    driftScale: 1,
  };
  return { ...computeEcologyBlendInto(debugRing(), 0.8, 1, 2, state, false, null, out) };
}

function prepareAll(preview: SeasonPreview, days: readonly number[]): void {
  for (const d of days) preview.prepare(d);
  let guard = 0;
  while (preview.pump() && guard++ < 10_000);
}

describe('SeasonPreview', () => {
  it('show(d, d, 0) gives the pass exactly the normal state for today', () => {
    const today = 100;
    const eco = fakeTarget<EcologyFieldState>();
    const wx = fakeTarget<WeatherRenderSample>();
    const preview = new SeasonPreview({
      daysPerYear: DAYS,
      channels: [
        createSetterChannel({
          name: 'ecology',
          target: eco,
          method: 'set',
          sample: ecologyAt,
          blend: blendEcologySeasonState,
          create: () => ({}),
        }),
        createSetterChannel({
          name: 'weather',
          target: wx,
          method: 'set',
          sample: weatherAt,
          blend: blendWeatherSeasonSample,
          create: () => ({ ...weatherAt(0) }),
        }),
      ],
    });
    // The normal frame: the bridges push today's state.
    eco.set(ecologyAt(today));
    wx.set(weatherAt(today));
    const normalBlend = blendOf(eco.current);

    prepareAll(preview, [today]);
    expect(preview.ready(today)).toBe(true);
    expect(preview.show(today, today, 0)).toBe(true);

    expect(eco.current).toEqual(ecologyAt(today));
    expect(wx.current).toEqual(weatherAt(today));
    // Same inputs, so the same uniforms.
    expect(blendOf(eco.current)).toEqual(normalBlend);
  });

  it('leaving the preview puts back every normal state, also one that arrived meanwhile', () => {
    const eco = fakeTarget<EcologyFieldState>();
    const wx = fakeTarget<WeatherRenderSample>();
    const ecoCh = createSetterChannel({
      name: 'ecology',
      target: eco,
      method: 'set',
      sample: ecologyAt,
      blend: blendEcologySeasonState,
      create: () => ({}),
    });
    const wxCh = createSetterChannel({
      name: 'weather',
      target: wx,
      method: 'set',
      sample: weatherAt,
      blend: blendWeatherSeasonSample,
      create: () => ({ ...weatherAt(0) }),
    });
    const preview = new SeasonPreview({ daysPerYear: DAYS, channels: [ecoCh, wxCh] });
    const normalEco = ecologyAt(10);
    eco.set(normalEco);
    // Weather never pushed anything: its normal state is "none".

    prepareAll(preview, [180, 195]);
    expect(preview.show(180, 195, 0.4)).toBe(true);
    expect(preview.active).toBe(true);
    expect(eco.current).not.toEqual(normalEco);
    expect(wx.current).not.toBeNull();

    // A bridge pushes while the preview is up: held, not drawn.
    const later = ecologyAt(11);
    eco.set(later);
    expect(eco.current).not.toEqual(later);
    expect(ecoCh.normal).toBe(later);
    expect(ecoCh.holding).toBe(true);

    preview.leave();
    expect(preview.active).toBe(false);
    expect(eco.current).toBe(later);
    expect(wx.current).toBeNull();

    // After leaving, pushes go straight through again.
    eco.set(normalEco);
    expect(eco.current).toBe(normalEco);
  });

  it('works on the real passes, and dispose() removes the wrapper', () => {
    const ecology = new EcologyPass();
    const weather = new WeatherPass();
    const protoEco = ecology.setEcologyState;
    const ecoCh = ecologySeasonChannel(ecology, ecologyAt);
    const wxCh = weatherSeasonChannel(weather, weatherAt);
    expect(ecology.setEcologyState).not.toBe(protoEco);
    const preview = new SeasonPreview({ daysPerYear: DAYS, channels: [ecoCh, wxCh] });
    ecology.setEcologyState(ecologyAt(5));
    prepareAll(preview, [90, 105]);
    expect(preview.show(90, 105, 0.5)).toBe(true);
    preview.leave();
    preview.destroy();
    expect(ecology.setEcologyState).toBe(protoEco);
    expect(Object.hasOwn(weather, 'setWeatherSample')).toBe(false);
  });

  it('refuses to show a day that is not prepared, and changes nothing', () => {
    const eco = fakeTarget<EcologyFieldState>();
    const preview = new SeasonPreview({
      daysPerYear: DAYS,
      channels: [
        createSetterChannel({
          name: 'ecology',
          target: eco,
          method: 'set',
          sample: ecologyAt,
          blend: blendEcologySeasonState,
          create: () => ({}),
        }),
      ],
    });
    prepareAll(preview, [0]);
    expect(preview.ready(15)).toBe(false);
    expect(preview.show(0, 15, 0.5)).toBe(false);
    expect(preview.active).toBe(false);
    expect(eco.calls).toHaveLength(0);
  });

  it('wraps days round the year', () => {
    const eco = fakeTarget<EcologyFieldState>();
    const preview = new SeasonPreview({
      daysPerYear: DAYS,
      channels: [
        createSetterChannel({
          name: 'ecology',
          target: eco,
          method: 'set',
          sample: ecologyAt,
          blend: blendEcologySeasonState,
          create: () => ({}),
        }),
      ],
    });
    prepareAll(preview, [0, 345]);
    expect(preview.ready(360)).toBe(true);
    expect(preview.ready(-15)).toBe(true);
    // 345 -> 0 goes forward over the year end: the phase passes 352.5, not 172.5.
    expect(preview.show(345, 360, 0.5)).toBe(true);
    expect(eco.current?.seasonPhaseDeg).toBeCloseTo(352.5, 6);
  });

  it('spreads preparation over frames: one slice never runs past its budget by more than one step', () => {
    let nowMs = 0;
    const steps: number[] = [];
    // A slow channel: 40 steps of 3 ms each for one keyframe (120 ms in all).
    const slow: SeasonChannel<number> = {
      name: 'slow',
      prepare(day: number, slot: SeasonSlot<number>, deadlineMs: number): boolean {
        let done = (slot.work as number | undefined) ?? 0;
        while (done < 40) {
          nowMs += 3;
          done++;
          steps.push(day);
          if (nowMs >= deadlineMs) break;
        }
        slot.work = done;
        if (done < 40) return false;
        slot.state = day;
        return true;
      },
      show() {},
      restore() {},
    };
    const preview = new SeasonPreview({
      daysPerYear: DAYS,
      channels: [slow],
      now: () => nowMs,
      sliceBudgetMs: 2,
    });
    preview.prepare(30);
    preview.prepare(30); // asking twice queues once
    let frames = 0;
    let worstSlice = 0;
    for (;;) {
      const before = nowMs;
      const more = preview.pump();
      worstSlice = Math.max(worstSlice, nowMs - before);
      frames++;
      nowMs += 14; // the rest of the frame
      if (!more) break;
    }
    expect(preview.ready(30)).toBe(true);
    expect(steps).toHaveLength(40);
    expect(frames).toBe(40);
    expect(worstSlice).toBeLessThanOrEqual(3);
    expect(preview.stats.lastPrepareMs).toBe(120);
    expect(preview.stats.maxSliceMs).toBe(3);
    expect(preview.stats.prepared).toBe(1);
  });

  it('with reduced motion the fade is a step between keyframes', () => {
    const eco = fakeTarget<EcologyFieldState>();
    const preview = new SeasonPreview({
      daysPerYear: DAYS,
      channels: [
        createSetterChannel({
          name: 'ecology',
          target: eco,
          method: 'set',
          sample: ecologyAt,
          blend: blendEcologySeasonState,
          create: () => ({}),
        }),
      ],
    });
    preview.setReducedMotion(true);
    prepareAll(preview, [0, 15]);
    preview.show(0, 15, 0.3);
    expect(eco.current).toEqual(ecologyAt(0));
    preview.show(0, 15, 0.7);
    expect(eco.current).toEqual(ecologyAt(15));
  });

  it('invalidate() drops keyframes but keeps showing nothing new until prepared again', () => {
    const eco = fakeTarget<EcologyFieldState>();
    const preview = new SeasonPreview({
      daysPerYear: DAYS,
      channels: [
        createSetterChannel({
          name: 'ecology',
          target: eco,
          method: 'set',
          sample: ecologyAt,
          blend: blendEcologySeasonState,
          create: () => ({}),
        }),
      ],
    });
    prepareAll(preview, [0, 15]);
    preview.invalidate();
    expect(preview.ready(0)).toBe(false);
    expect(preview.show(0, 15, 0.5)).toBe(false);
  });

  it('keeps at most maxKeyframes, never dropping the pair on screen', () => {
    const eco = fakeTarget<EcologyFieldState>();
    const preview = new SeasonPreview({
      daysPerYear: DAYS,
      maxKeyframes: 3,
      channels: [
        createSetterChannel({
          name: 'ecology',
          target: eco,
          method: 'set',
          sample: ecologyAt,
          blend: blendEcologySeasonState,
          create: () => ({}),
        }),
      ],
    });
    prepareAll(preview, [0, 15]);
    preview.show(0, 15, 0.5);
    prepareAll(preview, [30, 45, 60]);
    expect(preview.ready(0)).toBe(true);
    expect(preview.ready(15)).toBe(true);
    expect(preview.ready(60)).toBe(true);
    expect(preview.ready(30)).toBe(false);
  });

  it('a source that has no answer yet keeps the keyframe pending', () => {
    const eco = fakeTarget<EcologyFieldState>();
    let have = false;
    const preview = new SeasonPreview({
      daysPerYear: DAYS,
      channels: [
        createSetterChannel({
          name: 'ecology',
          target: eco,
          method: 'set',
          sample: (d) => (have ? ecologyAt(d) : undefined),
          blend: blendEcologySeasonState,
          create: () => ({}),
        }),
      ],
    });
    preview.prepare(40);
    expect(preview.pump()).toBe(true);
    expect(preview.ready(40)).toBe(false);
    have = true;
    expect(preview.pump()).toBe(false);
    expect(preview.ready(40)).toBe(true);
  });

  it('showing is cheap on the CPU', async () => {
    const ecology = new EcologyPass();
    const weather = new WeatherPass();
    const preview = new SeasonPreview({
      daysPerYear: DAYS,
      channels: [
        ecologySeasonChannel(ecology, ecologyAt),
        weatherSeasonChannel(weather, weatherAt),
      ],
    });
    prepareAll(preview, [0, 15]);
    const N = 20_000;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) preview.show(0, 15, (i % 100) / 100);
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const perShowMs = budget.normalisedMs / N;
    console.info(
      `season preview show: raw ${((budget.ms / N) * 1000).toFixed(2)} µs, normalised ${(perShowMs * 1000).toFixed(2)} µs`,
    );
    // Budget 0.02 ms a call; the test fails only at ten times that (AGENTS.md rule 9).
    expect(perShowMs).toBeLessThan(0.2);
  });
});
