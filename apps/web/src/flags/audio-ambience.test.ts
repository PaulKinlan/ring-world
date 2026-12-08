import type { RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';

const startAmbienceMock = vi.fn();

vi.mock('@arcward/audio', () => ({
  DEFAULT_AIR_THICKNESS_M: 30_000,
  windStrength: () => 0.5,
  airDensityScale: (density: number, h: number, airM: number) => {
    if (density <= 0 || airM <= 0 || h >= airM) return 0;
    const f = Math.max(0, h / airM);
    return (1 - f) * Math.sqrt(density);
  },
  startAmbienceAudio: (...args: unknown[]) => startAmbienceMock(...args),
}));

import flag, { computeSlabThicknessM } from './audio-ambience.ts';

function fakeEnv() {
  const listeners = new Map<string, Set<() => void>>();
  const win = {
    addEventListener(type: string, fn: () => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    },
  };
  const contexts: { resume: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[] = [];
  class FakeAudioContext {
    resume = vi.fn().mockResolvedValue(undefined);
    close = vi.fn().mockResolvedValue(undefined);
    constructor() {
      contexts.push(this);
    }
  }
  vi.stubGlobal('window', win);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  return { win, contexts };
}

function fakeApp(spec: Partial<RingSpec>, getView: () => LiveViewPose | null): App {
  return {
    spec: {
      seed: 7n,
      gravityG: 1,
      rimWallHeightM: 200_000,
      oceanFraction: 0.5,
      atmosphere: { density: 1, tintRGB: [0.2, 0.4, 1], haze: 0.16 },
      ...spec,
    } as RingSpec,
    readLiveView: getView,
  } as unknown as App;
}

describe('audio-ambience flag', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    startAmbienceMock.mockReset();
  });

  it('derives slab thickness from gravity and rim-wall height matching sky/geometry', () => {
    expect(computeSlabThicknessM(undefined, 30_000)).toBe(30_000);
    expect(
      computeSlabThicknessM(
        {
          gravityG: 1,
          rimWallHeightM: 200_000,
          atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
        },
        30_000,
      ),
    ).toBe(0);
    expect(
      computeSlabThicknessM(
        {
          gravityG: 0.5,
          rimWallHeightM: 200_000,
          atmosphere: { density: 1, tintRGB: [0, 0, 0], haze: 0.1 },
        },
        30_000,
      ),
    ).toBe(60_000);
    expect(
      computeSlabThicknessM(
        {
          gravityG: 0.01,
          rimWallHeightM: 50_000,
          atmosphere: { density: 1, tintRGB: [0, 0, 0], haze: 0.1 },
        },
        30_000,
      ),
    ).toBe(47_500);
  });

  it('creates and resumes AudioContext synchronously on gesture and retains last params when readLiveView returns null', async () => {
    vi.useFakeTimers();
    const { win, contexts } = fakeEnv();
    let pose: LiveViewPose | null = {
      tick: 1,
      pos: { ts0: 0, s: 0, u: 0, h: 65_000 },
      look: [0, 0],
    };
    const setParams = vi.fn();
    const setWindOverride = vi.fn();
    const stop = vi.fn();
    startAmbienceMock.mockReturnValue({
      ready: Promise.resolve(),
      setParams,
      setWindOverride,
      stop,
    });

    const dispose = flag.apply?.(fakeApp({ gravityG: 0.5, rimWallHeightM: 200_000 }, () => pose));
    win.dispatch('pointerdown');
    // Synchronous Safari gesture unlock before any microtask / dynamic import resolution.
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.resume).toHaveBeenCalledOnce();

    await vi.waitFor(() => expect(setParams).toHaveBeenCalledTimes(1));
    expect(setParams).toHaveBeenLastCalledWith(
      expect.objectContaining({ airDensity: 0, airThicknessM: 60_000 }),
    );

    // Contended seqlock returning null must not overwrite the attenuated high-altitude state.
    pose = null;
    vi.advanceTimersByTime(300);
    expect(setParams).toHaveBeenCalledTimes(1);
    expect(setWindOverride).toHaveBeenCalledTimes(1);

    dispose?.();
    expect(stop).toHaveBeenCalledOnce();
    expect(contexts[0]?.close).toHaveBeenCalledOnce();
  });

  it('stops handle, closes AudioContext, and skips polling if ready rejects', async () => {
    vi.useFakeTimers();
    const { win, contexts } = fakeEnv();
    const setParams = vi.fn();
    const setWindOverride = vi.fn();
    const stop = vi.fn();
    startAmbienceMock.mockReturnValue({
      ready: Promise.reject(new Error('worklet load failed')),
      setParams,
      setWindOverride,
      stop,
    });

    flag.apply?.(fakeApp({}, () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 0 }, look: [0, 0] })));
    win.dispatch('keydown');

    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(contexts[0]?.close).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(500);
    expect(setParams).not.toHaveBeenCalled();
    expect(setWindOverride).not.toHaveBeenCalled();
  });
});
