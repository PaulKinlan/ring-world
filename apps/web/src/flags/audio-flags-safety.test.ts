// Hardening & teardown-isolation tests for lazy audio flags (`audio-ambience`, `audio-soundscape`,
// `audio-stings`, `audio-director`, `sound-mixer`) without violating the cold-boot bundle diet.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import audioAmbienceFlag from './audio-ambience.ts';
import audioDirectorFlag from './audio-director.ts';
import audioSoundscapeFlag from './audio-soundscape.ts';
import audioStingsFlag from './audio-stings.ts';
import soundMixerFlag from './sound-mixer.ts';

describe('apps/web/src/flags audio flag lifecycle isolation', () => {
  afterEach(async () => {
    await vi.dynamicImportSettled();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('isolates throwing sim/ring cleanup hooks and nullish sim messages across audio-soundscape and audio-stings', () => {
    const winListeners = new Map<string, Set<() => void>>();
    vi.stubGlobal('window', {
      addEventListener: (type: string, fn: () => void) => {
        const set = winListeners.get(type) ?? new Set();
        set.add(fn);
        winListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: () => void) => {
        winListeners.get(type)?.delete(fn);
      },
    });
    const listeners = new Map<string, (m: unknown) => void>();
    const fakeApp = {
      sim: {
        on: (event: string, cb: (m: unknown) => void) => {
          listeners.set(event, cb);
          return () => {
            throw new Error(`off-${event} boom`);
          };
        },
      },
      onRingChange: () => () => {
        throw new Error('off-ring boom');
      },
    } as unknown as App;

    const stopSoundscape = audioSoundscapeFlag.apply?.(fakeApp);
    const stopStings = audioStingsFlag.apply?.(fakeApp);

    // Nullish sim payloads never crash buffered listeners.
    expect(() => listeners.get('view')?.(null)).not.toThrow();
    expect(() => listeners.get('artificialRepairs')?.(undefined)).not.toThrow();

    // Throwing offRing / offView / offRepairs still clean up gesture listeners idempotently.
    expect(() => stopSoundscape?.()).not.toThrow();
    expect(() => stopSoundscape?.()).not.toThrow();
    expect(() => stopStings?.()).not.toThrow();
    expect(() => stopStings?.()).not.toThrow();
    expect(winListeners.get('pointerdown')?.size ?? 0).toBe(0);
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
  });

  it('isolates throwing window listener hooks on audio-director, non-function AudioContext on audio-ambience, and idempotent teardown on sound-mixer', async () => {
    vi.stubGlobal('window', {
      addEventListener: () => {
        throw new Error('attach blocked');
      },
      removeEventListener: () => {
        throw new Error('detach blocked');
      },
    });
    vi.stubGlobal('AudioContext', 'not-a-ctor');

    const fakeApp = {} as unknown as App;
    expect(audioAmbienceFlag.apply?.(fakeApp)).toBeUndefined();

    const stopDirector = audioDirectorFlag.apply?.(fakeApp);
    expect(() => stopDirector?.()).not.toThrow();
    expect(() => stopDirector?.()).not.toThrow();

    const stopMixer = soundMixerFlag.apply?.(fakeApp);
    expect(() => stopMixer?.()).not.toThrow();
    expect(() => stopMixer?.()).not.toThrow();

    // Drain lazy boot imports before environment teardown under nodeIsolate: false (#4662).
    await expect(vi.dynamicImportSettled()).resolves.toBeUndefined();
  });

  it('publishes audio-director attr synchronously, defers boot until gesture/open/hotkey, and cleans up on stop (#6564)', () => {
    const winListeners = new Map<string, Set<EventListener>>();
    const docListeners = new Map<string, Set<EventListener>>();
    const attrs = new Map<string, string>();
    const contexts: Array<{ resume: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> =
      [];
    vi.stubGlobal('window', {
      addEventListener: (type: string, fn: EventListener) => {
        const set = winListeners.get(type) ?? new Set();
        set.add(fn);
        winListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        winListeners.get(type)?.delete(fn);
      },
    });
    vi.stubGlobal('document', {
      activeElement: null,
      documentElement: {
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
      },
      querySelector: () => null,
      addEventListener: (type: string, fn: EventListener) => {
        const set = docListeners.get(type) ?? new Set();
        set.add(fn);
        docListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent: () => true,
    });
    vi.stubGlobal(
      'AudioContext',
      class FakeAudioContext {
        state = 'running';
        resume = vi.fn(() => Promise.resolve());
        close = vi.fn(() => Promise.resolve());
        constructor() {
          contexts.push(this);
        }
      },
    );

    const stop = audioDirectorFlag.apply?.({ flags: ['audio-director'] } as unknown as App);
    expect(attrs.get('data-arcward-audio-director')).toBe('on');
    expect(contexts).toHaveLength(0);
    expect(winListeners.get('pointerdown')?.size ?? 0).toBeGreaterThan(0);
    expect(docListeners.get('arcward:open-sound-mixer')?.size ?? 0).toBe(1);
    expect(docListeners.get('arcward:open-audio-director')?.size ?? 0).toBe(1);

    // Stopping before any gesture removes every listener and clears the attribute without creating audio.
    stop?.();
    stop?.();
    expect(attrs.has('data-arcward-audio-director')).toBe(false);
    expect(contexts).toHaveLength(0);
    for (const set of winListeners.values()) expect(set.size).toBe(0);
    for (const set of docListeners.values()) expect(set.size).toBe(0);

    // First gesture synchronously creates/resumes the shared AudioContext; Alt+Shift+D is intercepted.
    const stop2 = audioDirectorFlag.apply?.({ flags: ['audio-director'] } as unknown as App);
    for (const fn of [...(winListeners.get('pointerdown') ?? [])]) fn({} as Event);
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.resume).toHaveBeenCalledOnce();
    const muteEv = {
      code: 'KeyD',
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      preventDefault: vi.fn(),
    } as unknown as Event;
    for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(muteEv);
    expect(muteEv.preventDefault).toHaveBeenCalledOnce();
    stop2?.();
    expect(contexts[0]?.close).toHaveBeenCalledOnce();
    for (const set of winListeners.values()) expect(set.size).toBe(0);
  });
});
