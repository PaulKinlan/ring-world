import type { RingSpec } from '@arcward/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate, LiveViewPose } from '../app.ts';
import {
  AUDIO_A11Y_CHANGE_EVENT,
  AUDIO_A11Y_STORAGE_KEY,
  AUDIO_CAPTIONS_CUE_EVENT,
} from '../audio/a11y-bridge.ts';
import { buildRing } from '../world.ts';
import flag, { AUDIO_STING_CAPTION_EVENT } from './audio-stings.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeSpec(over: Partial<RingSpec> = {}): RingSpec {
  const { spec } = buildRing('amber-hollow', { ringClass: 'tuned' });
  return { ...spec, ...over };
}

function fakeEnv(storedA11y?: Record<string, unknown>) {
  const winListeners = new Map<string, Set<() => void>>();
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const docEvents: CustomEvent[] = [];
  const win = {
    localStorage: {
      getItem: (key: string) =>
        key === AUDIO_A11Y_STORAGE_KEY && storedA11y ? JSON.stringify(storedA11y) : null,
    },
    addEventListener(type: string, fn: () => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatch(type: string) {
      for (const fn of [...(winListeners.get(type) ?? [])]) fn();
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
      docEvents.push(ev);
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  };
  const createdSources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = [];
  const createdBuffers: Float32Array[][] = [];
  const contexts: { resume: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[] = [];
  class FakeAudioContext {
    sampleRate = 48_000;
    state = 'running';
    destination = {};
    createGain = () => ({
      gain: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    });
    createBuffer = (ch: number, len: number) => {
      const channels = Array.from({ length: ch }, () => new Float32Array(len));
      createdBuffers.push(channels);
      return { getChannelData: (i: number) => channels[i] as Float32Array };
    };
    createBufferSource = () => {
      const src = {
        buffer: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null as (() => void) | null,
      };
      createdSources.push(src);
      return src;
    };
    resume = vi.fn().mockResolvedValue(undefined);
    close = vi.fn().mockResolvedValue(undefined);
    constructor() {
      contexts.push(this);
    }
  }
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  return { win, doc, docEvents, docListeners, contexts, createdSources, createdBuffers };
}

async function settleFlagImports(): Promise<void> {
  // Drain nested Promise.all / lazy import microtasks before advancing fake timers.
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(100);
}

describe('audio-stings flag (#1401)', () => {
  const cleanups: Array<() => void> = [];

  beforeAll(async () => {
    // Pre-warm lazy-imported packages before fake timers & parallel load checks run.
    await Promise.all([
      import('@arcward/audio'),
      import('@arcward/light'),
      import('@arcward/worldgen'),
      import('../audio/stings-audio-shim.ts'),
      import('../audio/stings-boot.ts'),
      import('../shared/light-sample-shim.ts'),
    ]);
  });

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('plays ring-seeded discovery and arch-reveal stings with WCAG captions, resets on ring switch, and disposes cleanly', async () => {
    vi.useFakeTimers();
    const spec = fakeSpec();
    const { win, docEvents, contexts, createdSources } = fakeEnv();

    const simHandlers = new Map<string, Set<(m: unknown) => void>>();
    const ringHandlers: ((u: AppRingUpdate) => void)[] = [];
    let pose: LiveViewPose = {
      tick: 1,
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
      look: [0, 0],
    };
    const app = {
      spec,
      readLiveView: () => pose,
      readCurrentView: () => ({ timeS: 32_832 }), // morning daylight at s = 0
      sim: {
        on: (type: string, fn: (m: unknown) => void) => {
          let set = simHandlers.get(type);
          if (!set) {
            set = new Set();
            simHandlers.set(type, set);
          }
          set.add(fn);
          return () => set.delete(fn);
        },
      },
      onRingChange: (fn: (u: AppRingUpdate) => void) => {
        ringHandlers.push(fn);
        return () => {};
      },
    } as unknown as App;

    const dispose = flag.apply?.(app);
    if (dispose) cleanups.push(dispose);
    await settleFlagImports();

    // Pre-gesture discovery emits both sting caption and WCAG Audio Captions HUD cue.
    expect(contexts).toHaveLength(0);
    for (const fn of simHandlers.get('discovery') ?? []) fn({});
    await vi.waitFor(
      () => expect(docEvents.filter((e) => e.type === AUDIO_STING_CAPTION_EVENT)).toHaveLength(1),
      { timeout: 5_000 },
    );
    expect(docEvents.find((e) => e.type === AUDIO_STING_CAPTION_EVENT)?.detail).toMatchObject({
      kind: 'discovery',
      category: 'music',
    });
    expect(docEvents.find((e) => e.type === AUDIO_CAPTIONS_CUE_EVENT)?.detail).toMatchObject({
      kind: 'sting-discovery',
      direction: 'center',
    });

    // First user gesture unlocks AudioContext synchronously and attaches StingPlayer.
    win.dispatch('pointerdown');
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.resume).toHaveBeenCalledOnce();
    await settleFlagImports();

    // High-ground upward gaze in daylight fires 'arch-reveal' once and plays audio buffer.
    pose = { tick: 2, pos: { ts0: 0, s: 0, u: 0, h: 450 }, look: [0, 0.3] };
    await vi.advanceTimersByTimeAsync(600);
    await vi.waitFor(() => expect(createdSources.length).toBeGreaterThanOrEqual(1), {
      timeout: 5_000,
    });
    expect(
      docEvents.filter((e) => e.type === AUDIO_STING_CAPTION_EVENT).at(-1)?.detail,
    ).toMatchObject({ kind: 'arch-reveal', category: 'music' });
    expect(
      docEvents.filter((e) => e.type === AUDIO_CAPTIONS_CUE_EVENT).at(-1)?.detail,
    ).toMatchObject({ kind: 'sting-arch-reveal', direction: 'center' });

    // Switching rings resets tracker so arch-reveal can fire again on the new ring.
    const countBefore = createdSources.length;
    for (const fn of ringHandlers) {
      fn({
        spec: fakeSpec({ seed: 999n }),
        mode: 'walk',
        timeS: 32_832,
      } as unknown as AppRingUpdate);
    }
    await vi.advanceTimersByTimeAsync(600);
    await vi.waitFor(() => expect(createdSources.length).toBe(countBefore + 1), {
      timeout: 5_000,
    });

    dispose?.();
    expect(contexts[0]?.close).toHaveBeenCalledOnce();
  });

  it('respects persisted and live ?flags=a11y-settings monoAudio and effectsGain (#1537)', async () => {
    vi.useFakeTimers();
    const spec = fakeSpec();
    const { win, doc, docEvents, docListeners, createdSources, createdBuffers } = fakeEnv({
      monoAudio: true,
      ambienceGain: 1,
      effectsGain: 0,
      uiGain: 1,
    });
    const simHandlers = new Map<string, Set<(m: unknown) => void>>();
    const app = {
      spec,
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] }),
      readCurrentView: () => ({ timeS: 32_832 }),
      sim: {
        on: (type: string, fn: (m: unknown) => void) => {
          let set = simHandlers.get(type);
          if (!set) {
            set = new Set();
            simHandlers.set(type, set);
          }
          set.add(fn);
          return () => set.delete(fn);
        },
      },
      onRingChange: () => () => {},
    } as unknown as App;

    const dispose = flag.apply?.(app);
    if (dispose) cleanups.push(dispose);
    await settleFlagImports();
    win.dispatch('pointerdown');
    await settleFlagImports();

    // With effectsGain === 0, discovery still emits WCAG caption cues but allocates 0 audio sources.
    for (const fn of simHandlers.get('discovery') ?? []) fn({});
    await vi.waitFor(
      () => expect(docEvents.filter((e) => e.type === AUDIO_CAPTIONS_CUE_EVENT)).toHaveLength(1),
      { timeout: 5_000 },
    );
    expect(createdSources).toHaveLength(0);

    // Live a11y update enables effectsGain with monoAudio: true -> L and R buffer channels are identical.
    doc.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
        detail: { monoAudio: true, ambienceGain: 1, effectsGain: 0.75, uiGain: 0.5 },
      }),
    );
    await vi.advanceTimersByTimeAsync(20_000);
    for (const fn of simHandlers.get('discovery') ?? []) fn({});
    await vi.waitFor(() => expect(createdSources).toHaveLength(1), { timeout: 5_000 });
    const buf = createdBuffers.at(-1);
    expect(buf).toBeDefined();
    expect(buf?.[0]).toEqual(buf?.[1]);

    dispose?.();
    expect(docListeners.get(AUDIO_A11Y_CHANGE_EVENT)?.size ?? 0).toBe(0);
  });

  it('defers stings-boot on bare / until gesture, captions enable, or discovery and cleans up on early stop (#6849)', async () => {
    vi.useFakeTimers();
    const spec = fakeSpec();
    const { win, doc, docListeners, contexts } = fakeEnv();
    const readCurrentView = vi.fn(() => ({ timeS: 32_832 }));
    const app = {
      spec,
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] }),
      readCurrentView,
      sim: { on: () => () => {} },
      onRingChange: () => () => {},
    } as unknown as App;

    const dispose = flag.apply?.(app);
    if (dispose) cleanups.push(dispose);
    await vi.advanceTimersByTimeAsync(600);
    expect(readCurrentView).not.toHaveBeenCalled();
    expect(contexts).toHaveLength(0);

    // Enabling Audio Captions wakes stings-boot pre-gesture.
    doc.dispatchEvent(
      new CustomEvent('arcward:audio-captions-change', { detail: { enabled: true } }),
    );
    await vi.waitFor(() => expect(readCurrentView).toHaveBeenCalled(), { timeout: 5_000 });
    expect(contexts).toHaveLength(0);
    dispose?.();
    expect(docListeners.get('arcward:audio-captions-change')?.size ?? 0).toBe(0);

    // Stopping before any wakeup removes listeners and ignores subsequent gestures/events.
    readCurrentView.mockClear();
    const disposeEarly = flag.apply?.(app);
    if (disposeEarly) cleanups.push(disposeEarly);
    disposeEarly?.();
    doc.dispatchEvent(
      new CustomEvent('arcward:audio-captions-change', { detail: { enabled: true } }),
    );
    win.dispatch('pointerdown');
    await vi.advanceTimersByTimeAsync(600);
    expect(readCurrentView).not.toHaveBeenCalled();
    expect(contexts).toHaveLength(0);
  });
});
