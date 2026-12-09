import type { RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate, LiveViewPose } from '../app.ts';
import { buildRing } from '../world.ts';
import flag, { AUDIO_STING_CAPTION_EVENT } from './audio-stings.ts';

function fakeSpec(over: Partial<RingSpec> = {}): RingSpec {
  const { spec } = buildRing('amber-hollow', { ringClass: 'tuned' });
  return { ...spec, ...over };
}

function fakeEnv() {
  const winListeners = new Map<string, Set<() => void>>();
  const docEvents: CustomEvent[] = [];
  const win = {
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
    dispatchEvent(ev: CustomEvent) {
      docEvents.push(ev);
      return true;
    },
  };
  const createdSources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = [];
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
  return { win, docEvents, contexts, createdSources };
}

describe('audio-stings flag (#1401)', () => {
  afterEach(() => {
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
    await vi.advanceTimersByTimeAsync(100);

    // Pre-gesture discovery still emits WCAG caption without creating AudioContext.
    expect(contexts).toHaveLength(0);
    for (const fn of simHandlers.get('discovery') ?? []) fn({});
    await vi.waitFor(() =>
      expect(docEvents.filter((e) => e.type === AUDIO_STING_CAPTION_EVENT)).toHaveLength(1),
    );
    expect(docEvents[0]?.detail).toMatchObject({ kind: 'discovery', category: 'music' });

    // First user gesture unlocks AudioContext synchronously and attaches StingPlayer.
    win.dispatch('pointerdown');
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.resume).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(100);

    // High-ground upward gaze in daylight fires 'arch-reveal' once and plays audio buffer.
    pose = { tick: 2, pos: { ts0: 0, s: 0, u: 0, h: 450 }, look: [0, 0.3] };
    await vi.advanceTimersByTimeAsync(600);
    await vi.waitFor(() => expect(createdSources.length).toBeGreaterThanOrEqual(1));
    expect(docEvents.at(-1)?.detail).toMatchObject({ kind: 'arch-reveal', category: 'music' });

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
    await vi.waitFor(() => expect(createdSources.length).toBe(countBefore + 1));

    dispose?.();
    expect(contexts[0]?.close).toHaveBeenCalledOnce();
  });
});
