// Node tests for the render-worker side of the year scrub (#4950).
import { createSeasonLook, type RenderPass, type RingSpec, type SeasonLook } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { resolveBridgePathForPortMessage } from '../workers/render-bridges-lazy.ts';
import { keyframeOffsets } from './model.ts';
import {
  attachRenderBridge,
  ecologyForKeyframe,
  sanitizeYearKeyframes,
  sanitizeYearWeather,
  YEAR_SCRUB_PORT_FLAG,
  type YearKeyframe,
  type YearScrubPayload,
} from './render-bridge.ts';

const RING = {} as RingSpec;

function frames(): YearKeyframe[] {
  return keyframeOffsets().map((offsetDeg) => ({
    offsetDeg,
    phaseDeg: (40 + offsetDeg) % 360,
    growthScale: 1 + 0.5 * Math.sin(((40 + offsetDeg) * Math.PI) / 180),
    wetnessScale: 1,
    weather: {
      precipKind: offsetDeg >= 180 ? 'snow' : 'rain',
      precipRate: 0.5,
      windS_mps: 1,
      windU_mps: 0,
      cloudCover: 0.4,
      visibilityM: 10_000,
      stormCellDistM: 1e6,
      seasonPhase: ((40 + offsetDeg) % 360) / 360,
      tempC: 10,
      airDensity: 1.2,
    },
  }));
}

function setup() {
  const eco = {
    name: 'ecology',
    state: null as Record<string, unknown> | null,
    setEcologyState(s: Record<string, unknown> | null) {
      this.state = s;
    },
  };
  const wx = {
    name: 'weather',
    sample: null as Record<string, unknown> | null,
    setWeatherSample(s: Record<string, unknown> | null) {
      this.sample = s;
    },
  };
  let listener: ((e: MessageEvent) => void) | null = null;
  const scope = {
    addEventListener(_t: string, fn: (e: MessageEvent) => void) {
      listener = fn;
    },
  };
  const hooks = attachRenderBridge(scope as never, {});
  const port = { onmessage: null as ((e: MessageEvent) => void) | null };
  (listener as unknown as (e: MessageEvent) => void)({
    data: { __arcwardYearScrubPort: true, port },
  } as MessageEvent);
  const send = (payload: YearScrubPayload): void =>
    port.onmessage?.({ data: payload } as MessageEvent);
  hooks.onPasses?.([eco, wx] as unknown as RenderPass[], RING);
  return { eco, wx, send, hooks };
}

describe('year-scrub render bridge', () => {
  it('is found by the render worker from the port message', () => {
    const { port1, port2 } = new MessageChannel();
    expect(resolveBridgePathForPortMessage({ [YEAR_SCRUB_PORT_FLAG]: true, port: port2 })).toBe(
      '../year-scrub/render-bridge.ts',
    );
    port1.close();
    port2.close();
  });

  it('shows a day of the year on the passes and gives the normal state back on leave', () => {
    const { eco, wx, send } = setup();
    const normalEco = { totalProducer: 0.7, seasonPhaseDeg: 40, growthScale: 1.2 };
    const normalWx = { ...frames()[0]?.weather, precipRate: 0.1 };
    eco.setEcologyState(normalEco);
    wx.setWeatherSample(normalWx);

    send({ type: 'keyframes', frames: frames() });
    send({ type: 'show', offsetDeg: 195, reducedMotion: false });
    expect(eco.state?.seasonPhaseDeg).toBeCloseTo(235, 6);
    expect(eco.state?.totalProducer).toBe(0.7);
    expect(wx.sample?.precipKind).toBe('snow');

    // The page's own bridges keep pushing; the picture keeps the previewed day.
    const later = { ...normalEco, totalProducer: 0.8 };
    eco.setEcologyState(later);
    expect(eco.state?.seasonPhaseDeg).toBeCloseTo(235, 6);

    send({ type: 'leave' });
    expect(eco.state).toBe(later);
    expect(wx.sample).toBe(normalWx);
  });

  it('day 0 is today exactly', () => {
    const { eco, wx, send } = setup();
    const normalEco = { totalProducer: 0.7, seasonPhaseDeg: 40, growthScale: 1.2 };
    const normalWx = { ...frames()[0]?.weather, precipRate: 0.1 };
    eco.setEcologyState(normalEco);
    wx.setWeatherSample(normalWx);
    send({ type: 'keyframes', frames: frames() });
    send({ type: 'show', offsetDeg: 0, reducedMotion: false });
    expect(eco.state).toBe(normalEco);
    expect(wx.sample).toBe(normalWx);
  });

  it('with reduced motion shows the nearer keyframe, not a mix', () => {
    const { eco, send } = setup();
    eco.setEcologyState({ seasonPhaseDeg: 40, growthScale: 1 });
    send({ type: 'keyframes', frames: frames() });
    send({ type: 'show', offsetDeg: 100, reducedMotion: true });
    expect(eco.state?.seasonPhaseDeg).toBeCloseTo(145, 6); // 105 past today, not 100
  });

  it('does nothing before keyframes arrive, and forgets them on a new ring', () => {
    const { eco, send, hooks } = setup();
    const normal = { seasonPhaseDeg: 40 };
    eco.setEcologyState(normal);
    send({ type: 'show', offsetDeg: 90, reducedMotion: false });
    expect(eco.state).toBe(normal);
    send({ type: 'keyframes', frames: frames() });
    send({ type: 'show', offsetDeg: 90, reducedMotion: false });
    expect(eco.state).not.toBe(normal);
    hooks.onRing?.(RING);
    expect(eco.state).toBe(normal);
    send({ type: 'show', offsetDeg: 90, reducedMotion: false });
    expect(eco.state).toBe(normal);
  });

  it('checks what arrives over the port', () => {
    expect(sanitizeYearWeather(null)).toBeNull();
    const w = sanitizeYearWeather({ precipKind: 'lava', precipRate: 9, tempC: Number.NaN });
    expect(w?.precipKind).toBe('none');
    expect(w?.precipRate).toBe(1);
    expect(w?.tempC).toBe(14);
    const map = sanitizeYearKeyframes([
      { offsetDeg: 14.9, phaseDeg: 400, growthScale: -1, wetnessScale: 'x', weather: 7 },
      { offsetDeg: Number.NaN },
      'junk',
    ]);
    expect([...map.keys()]).toEqual([15]);
    expect(map.get(15)).toMatchObject({ phaseDeg: 40, growthScale: 0, wetnessScale: 1 });
    expect(map.get(15)?.weather).toBeNull();
    expect(sanitizeYearKeyframes('no').size).toBe(0);
  });

  it('builds a day from the season alone when the ecology has no state yet', () => {
    const f = frames()[6] as YearKeyframe;
    expect(ecologyForKeyframe(null, frames()[0], f)).toEqual({
      seasonPhaseDeg: f.phaseDeg,
      growthScale: f.growthScale,
      wetnessScale: f.wetnessScale,
    });
  });

  it('does not forward seasonLook during dial preview when seasonLookEnabled is false (#5717)', () => {
    const { eco, wx, send, hooks } = setup();
    const setSeasonLook = vi.fn((_look: SeasonLook | null) => {});
    hooks.onSeasonLook?.({ setSeasonLook });

    const winterLook: SeasonLook = { ...createSeasonLook(), leaf: 0.1, snow: 0.9, dry: 0.4 };
    const withSeasonFrames: YearKeyframe[] = frames().map((f) => ({
      ...f,
      seasonLook: winterLook,
    }));

    // Disabled (`?flags=no-season-look`): ecology & weather still scrub, seasonLook stays untouched.
    send({ type: 'keyframes', frames: withSeasonFrames, seasonLookEnabled: false });
    send({ type: 'show', offsetDeg: 90, reducedMotion: false });
    expect(eco.state?.seasonPhaseDeg).toBeCloseTo(130, 6);
    expect(wx.sample).not.toBeNull();
    expect(setSeasonLook).not.toHaveBeenCalled();
    send({ type: 'leave' });
    expect(setSeasonLook).not.toHaveBeenCalled();

    // Enabled (default): seasonLook updates cleanly during dial preview.
    send({ type: 'keyframes', frames: withSeasonFrames, seasonLookEnabled: true });
    send({ type: 'show', offsetDeg: 90, reducedMotion: false });
    expect(setSeasonLook).toHaveBeenCalled();
    expect(setSeasonLook.mock.calls.at(-1)?.[0]?.snow).toBeCloseTo(0.9, 6);
  });
});
