import { describe, expect, it, vi } from 'vitest';
import { acquirePhoneLocks, type PhoneLockEnv } from './locks.ts';

describe('acquirePhoneLocks (#393)', () => {
  it('releases fullscreen, wake lock and orientation lock once even if one rejects', async () => {
    let fsEl: Element | null = null;
    const exitFullscreen = vi.fn(async () => {
      fsEl = null;
      throw new Error('exit failed');
    });
    const wakeRelease = vi.fn(async () => {
      throw new Error('wake release failed');
    });
    const unlock = vi.fn(() => {
      throw new Error('unlock failed');
    });
    const env: PhoneLockEnv = {
      doc: {
        documentElement: {
          requestFullscreen: vi.fn(async () => {
            fsEl = {} as Element;
          }),
        },
        get fullscreenElement() {
          return fsEl;
        },
        exitFullscreen,
      },
      wakeLock: {
        request: vi.fn(async () => ({ release: wakeRelease })),
      },
      orientation: {
        lock: vi.fn(async () => {}),
        unlock,
      },
    };

    const locks = await acquirePhoneLocks(env);
    expect(locks.grants).toEqual({
      fullscreen: 'granted',
      wakeLock: 'granted',
      orientationLock: 'granted',
    });

    await locks.release();
    await locks.release();
    expect(wakeRelease).toHaveBeenCalledTimes(1);
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
  });

  it('skips releasing locks that were unsupported, denied, or already exited', async () => {
    const exitFullscreen = vi.fn(async () => {});
    const unlock = vi.fn();
    const env: PhoneLockEnv = {
      doc: {
        documentElement: {
          requestFullscreen: vi.fn(async () => {}),
        },
        fullscreenElement: null,
        exitFullscreen,
      },
      orientation: {
        lock: vi.fn(async () => {
          throw new Error('denied');
        }),
        unlock,
      },
    };

    const locks = await acquirePhoneLocks(env);
    expect(locks.grants).toEqual({
      fullscreen: 'granted',
      wakeLock: 'unsupported',
      orientationLock: 'denied',
    });

    await locks.release();
    expect(exitFullscreen).not.toHaveBeenCalled();
    expect(unlock).not.toHaveBeenCalled();
  });

  it('starts the run anyway when a request never settles (first tap on a phone)', async () => {
    const env: PhoneLockEnv = {
      timeoutMs: 20,
      doc: { documentElement: { requestFullscreen: async () => {} } },
      wakeLock: { request: () => new Promise(() => {}) },
      orientation: { lock: () => new Promise(() => {}) },
    };
    const locks = await acquirePhoneLocks(env);
    expect(locks.grants).toEqual({
      fullscreen: 'granted',
      wakeLock: 'denied',
      orientationLock: 'denied',
    });
  });
});
