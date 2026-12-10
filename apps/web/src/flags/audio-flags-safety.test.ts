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
});
