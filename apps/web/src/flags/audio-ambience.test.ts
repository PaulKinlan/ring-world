import type { RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

const startAmbienceMock = vi.fn();
const windStrengthMock = vi.fn((_h: number, _speedMps: number) => 0.5);

vi.mock('@arcward/audio', () => ({
  DEFAULT_AIR_THICKNESS_M: 30_000,
  windStrength: (h: number, speedMps: number) => windStrengthMock(h, speedMps),
  airDensityScale: (density: number, h: number, airM: number) => {
    if (density <= 0 || airM <= 0 || h >= airM) return 0;
    const f = Math.max(0, h / airM);
    return (1 - f) * Math.sqrt(density);
  },
  startAmbienceAudio: (...args: unknown[]) => startAmbienceMock(...args),
}));

import {
  AUDIO_A11Y_CHANGE_EVENT,
  AUDIO_A11Y_STORAGE_KEY,
  AUDIO_SOUNDSCAPE_STATE_EVENT,
} from '../audio/a11y-bridge.ts';
import { AMBIENCE_BASE_VOLUME, AMBIENCE_WITH_SOUNDSCAPE_VOLUME } from '../audio/ambience-boot.ts';
import flag, { computeSlabThicknessM } from './audio-ambience.ts';
import { AUDIO_DIRECTOR_ACTIVE_ATTR } from './audio-director.ts';

function fakeEnv(storedA11y?: Record<string, unknown>) {
  const listeners = new Map<string, Set<() => void>>();
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const win = {
    localStorage: {
      getItem: (key: string) =>
        key === AUDIO_A11Y_STORAGE_KEY && storedA11y ? JSON.stringify(storedA11y) : null,
    },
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
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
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
  vi.stubGlobal('document', doc);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  return { win, doc, docListeners, contexts };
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
    windStrengthMock.mockClear();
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

  it('guards non-finite slab thickness / pose values and preserves speed across the s = 0 wrap seam', async () => {
    expect(
      computeSlabThicknessM(
        {
          gravityG: Number.NaN,
          rimWallHeightM: Number.NaN,
          atmosphere: { density: 1, tintRGB: [0, 0, 0], haze: 0.1 },
        },
        30_000,
      ),
    ).toBe(30_000);
    expect(
      computeSlabThicknessM(
        {
          gravityG: 1,
          rimWallHeightM: 200_000,
          atmosphere: { density: Number.NaN, tintRGB: [0, 0, 0], haze: 0 },
        },
        30_000,
      ),
    ).toBe(0);
    expect(computeSlabThicknessM(undefined, Number.NaN)).toBe(0);

    vi.useFakeTimers();
    const { win } = fakeEnv();
    const C = 262_144; // 4096 tiles * 64 m
    const tiles = C / 64;
    let pose: LiveViewPose = {
      tick: 1,
      pos: { ts0: tiles - 1, s: 60, u: 0, h: 10 },
      look: [0, 0],
    };
    const setParams = vi.fn();
    const setWindOverride = vi.fn();
    startAmbienceMock.mockReturnValue({
      ready: Promise.resolve(),
      setParams,
      setWindOverride,
      stop: vi.fn(),
    });

    const dispose = flag.apply?.(fakeApp({ circumferenceM: C }, () => pose));
    win.dispatch('pointerdown');
    await vi.waitFor(() => expect(setParams).toHaveBeenCalledTimes(1));

    // Step 10 m across the s = 0 seam in 100 ms -> speed should be ~100 m/s, not dropped to 0.
    pose = { tick: 2, pos: { ts0: 0, s: 6, u: 0, h: 10 }, look: [0, 0] };
    vi.advanceTimersByTime(100);
    expect(setParams).toHaveBeenCalledTimes(2);
    const lastSpeed = windStrengthMock.mock.calls.at(-1)?.[1] ?? 0;
    expect(lastSpeed).toBeGreaterThan(50);

    // Non-finite pose must be ignored rather than pushing NaN into AudioParams.
    pose = { tick: 3, pos: { ts0: 0, s: 6, u: 0, h: Number.NaN }, look: [0, 0] };
    vi.advanceTimersByTime(100);
    expect(setParams).toHaveBeenCalledTimes(2);

    dispose?.();
  });

  it('tracks personal-ship speeds (>10 km/s) and resets previous pose on ring hot-swap (#1243)', async () => {
    vi.useFakeTimers();
    const { win } = fakeEnv();
    const ringListeners: (() => void)[] = [];
    const unsubscribe = vi.fn(() => {
      ringListeners.length = 0;
    });
    let pose: LiveViewPose = {
      tick: 1,
      pos: { ts0: 0, s: 0, u: 0, h: 100 },
      look: [0, 0],
    };
    const setParams = vi.fn();
    const setWindOverride = vi.fn();
    startAmbienceMock.mockReturnValue({
      ready: Promise.resolve(),
      setParams,
      setWindOverride,
      stop: vi.fn(),
    });
    const app = {
      ...fakeApp({ circumferenceM: 10_000_000 }, () => pose),
      onRingChange: vi.fn((fn: () => void) => {
        ringListeners.push(fn);
        return unsubscribe;
      }),
    } as unknown as App;

    const dispose = flag.apply?.(app);
    win.dispatch('pointerdown');
    await vi.waitFor(() => expect(setParams).toHaveBeenCalledTimes(1));

    // Move 1500 m in 100 ms (15 km/s personal ship) -> must not be dropped to 0.
    pose = { tick: 2, pos: { ts0: 0, s: 1500, u: 0, h: 100 }, look: [0, 0] };
    vi.advanceTimersByTime(100);
    expect(windStrengthMock.mock.calls.at(-1)?.[1] ?? 0).toBeGreaterThan(10_000);

    // Switch rings -> prevPos resets so jump to new ring spawn produces 0 m/s, not a bogus spike.
    for (const fn of ringListeners) fn();
    pose = { tick: 3, pos: { ts0: 0, s: 2500, u: 0, h: 100 }, look: [0, 0] };
    vi.advanceTimersByTime(100);
    expect(windStrengthMock.mock.calls.at(-1)?.[1]).toBe(0);

    dispose?.();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('hydrates and live-syncs ?flags=a11y-settings monoAudio and ambienceGain (#1537)', async () => {
    vi.useFakeTimers();
    const { win, doc, docListeners } = fakeEnv({
      monoAudio: true,
      ambienceGain: 0.5,
      effectsGain: 1,
      uiGain: 1,
    });
    const setParams = vi.fn();
    const setVolume = vi.fn();
    const setWindOverride = vi.fn();
    startAmbienceMock.mockReturnValue({
      ready: Promise.resolve(),
      setParams,
      setVolume,
      setWindOverride,
      stop: vi.fn(),
    });

    const dispose = flag.apply?.(
      fakeApp({}, () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] })),
    );
    win.dispatch('pointerdown');
    await vi.waitFor(() => expect(startAmbienceMock).toHaveBeenCalledOnce());

    expect(startAmbienceMock).toHaveBeenCalledWith(
      expect.anything(),
      null,
      expect.objectContaining({
        volume: AMBIENCE_BASE_VOLUME * 0.5,
        initialParams: expect.objectContaining({ mono: true }),
      }),
    );

    doc.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
        detail: { monoAudio: false, ambienceGain: 0.25, effectsGain: 1, uiGain: 1 },
      }),
    );
    expect(setVolume).toHaveBeenLastCalledWith(AMBIENCE_BASE_VOLUME * 0.25);
    expect(setParams).toHaveBeenLastCalledWith({ mono: false });

    dispose?.();
    expect(docListeners.get(AUDIO_A11Y_CHANGE_EVENT)?.size ?? 0).toBe(0);
    expect(docListeners.get(AUDIO_SOUNDSCAPE_STATE_EVENT)?.size ?? 0).toBe(0);
  });

  it('keeps ambient base volume subtle and ducks further when audio-soundscape is active (#5231)', async () => {
    expect(AMBIENCE_BASE_VOLUME).toBeGreaterThan(0);
    expect(AMBIENCE_BASE_VOLUME).toBeLessThanOrEqual(0.2);
    expect(AMBIENCE_WITH_SOUNDSCAPE_VOLUME).toBeLessThan(AMBIENCE_BASE_VOLUME);
    expect(AMBIENCE_WITH_SOUNDSCAPE_VOLUME).toBeLessThanOrEqual(0.1);

    vi.useFakeTimers();
    const { win, doc, docListeners } = fakeEnv();
    const setParams = vi.fn();
    const setVolume = vi.fn();
    startAmbienceMock.mockReturnValue({
      ready: Promise.resolve(),
      setParams,
      setVolume,
      setWindOverride: vi.fn(),
      stop: vi.fn(),
    });

    const appWithFlag = {
      ...fakeApp({}, () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] })),
      flags: ['audio-ambience', 'audio-soundscape'],
    } as unknown as App;
    const disposeFlagged = flag.apply?.(appWithFlag);
    win.dispatch('pointerdown');
    await vi.waitFor(() => expect(startAmbienceMock).toHaveBeenCalledTimes(1));
    expect(startAmbienceMock).toHaveBeenLastCalledWith(
      expect.anything(),
      null,
      expect.objectContaining({ volume: AMBIENCE_WITH_SOUNDSCAPE_VOLUME }),
    );
    disposeFlagged?.();

    // Without app.flags, live AUDIO_SOUNDSCAPE_STATE_EVENT ducks and unducks smoothly.
    startAmbienceMock.mockClear();
    setVolume.mockClear();
    const disposeLive = flag.apply?.(
      fakeApp({}, () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] })),
    );
    win.dispatch('pointerdown');
    await vi.waitFor(() => expect(startAmbienceMock).toHaveBeenCalledTimes(1));
    expect(startAmbienceMock).toHaveBeenLastCalledWith(
      expect.anything(),
      null,
      expect.objectContaining({ volume: AMBIENCE_BASE_VOLUME }),
    );

    doc.dispatchEvent(new CustomEvent(AUDIO_SOUNDSCAPE_STATE_EVENT, { detail: { active: true } }));
    expect(setVolume).toHaveBeenLastCalledWith(AMBIENCE_WITH_SOUNDSCAPE_VOLUME);

    doc.dispatchEvent(new CustomEvent(AUDIO_SOUNDSCAPE_STATE_EVENT, { detail: { active: false } }));
    expect(setVolume).toHaveBeenLastCalledWith(AMBIENCE_BASE_VOLUME);

    // Suppress redundant ambience completely when BOTH audio-soundscape and audio-director are active (#6305).
    doc.dispatchEvent(new CustomEvent(AUDIO_SOUNDSCAPE_STATE_EVENT, { detail: { active: true } }));
    expect(setVolume).toHaveBeenLastCalledWith(AMBIENCE_WITH_SOUNDSCAPE_VOLUME);
    doc.dispatchEvent(
      new CustomEvent('arcward:audio-director-status', { detail: { active: true } }),
    );
    expect(setVolume).toHaveBeenLastCalledWith(0);
    doc.dispatchEvent(
      new CustomEvent('arcward:audio-director-status', { detail: { active: false } }),
    );
    expect(setVolume).toHaveBeenLastCalledWith(AMBIENCE_WITH_SOUNDSCAPE_VOLUME);

    disposeLive?.();
    expect(docListeners.get(AUDIO_SOUNDSCAPE_STATE_EVENT)?.size ?? 0).toBe(0);
    expect(docListeners.get('arcward:audio-director-status')?.size ?? 0).toBe(0);

    // Static bare `/` default flags containing both soundscape & director never even allocate worklets.
    startAmbienceMock.mockClear();
    const appAllThree = {
      ...fakeApp({}, () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] })),
      flags: ['audio-ambience', 'audio-soundscape', 'audio-director'],
    } as unknown as App;
    expect(flag.apply?.(appAllThree)).toBeUndefined();
    win.dispatch('pointerdown');
    await vi.dynamicImportSettled();
    expect(startAmbienceMock).not.toHaveBeenCalled();
    expect(AUDIO_DIRECTOR_ACTIVE_ATTR).toBe('data-arcward-audio-director');
  });
});
