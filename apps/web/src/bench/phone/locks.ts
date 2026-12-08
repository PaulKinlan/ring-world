// Acquire and idempotently release fullscreen, screen wake lock and sideways orientation
// lock around a phone benchmark run (#393).
import type { Grant } from './summary.ts';

export interface WakeLockSentinelLike {
  release(): Promise<void>;
}

export interface PhoneLockEnv {
  /** Per-request time limit, ms (default LOCK_TIMEOUT_MS); tests shorten it. */
  readonly timeoutMs?: number;
  readonly doc: {
    readonly documentElement: {
      requestFullscreen?: (options?: FullscreenOptions) => Promise<void>;
    };
    readonly fullscreenElement?: Element | null;
    exitFullscreen?: () => Promise<void>;
  };
  readonly wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike | null | undefined>;
  };
  readonly orientation?: {
    lock?: (orientation: 'landscape') => Promise<void>;
    unlock?: () => void;
  };
}

export interface AcquiredPhoneLocks {
  readonly grants: {
    readonly fullscreen: Grant;
    readonly wakeLock: Grant;
    readonly orientationLock: Grant;
  };
  /** Releases every acquired lock once, swallowing browser rejections so none blocks the rest. */
  release(): Promise<void>;
}

function defaultEnv(): PhoneLockEnv {
  const wl = (navigator as { wakeLock?: PhoneLockEnv['wakeLock'] }).wakeLock;
  const orientation = screen.orientation as PhoneLockEnv['orientation'];
  const env: PhoneLockEnv = { doc: document };
  return {
    ...env,
    ...(wl ? { wakeLock: wl } : {}),
    ...(orientation ? { orientation } : {}),
  };
}

/** How long one full-screen, wake-lock or orientation request may take before the run starts anyway (ms). */
export const LOCK_TIMEOUT_MS = 1500;

function withTimeout(p: Promise<Grant>, ms: number): Promise<Grant> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('denied'), ms);
    p.then(
      (g) => {
        clearTimeout(timer);
        resolve(g);
      },
      () => {
        clearTimeout(timer);
        resolve('denied');
      },
    );
  });
}

export async function acquirePhoneLocks(
  env: PhoneLockEnv = defaultEnv(),
): Promise<AcquiredPhoneLocks> {
  // What the browser really granted, which a timed-out request can still do later: release()
  // undoes these, and anything granted after release() is undone as it arrives.
  let released = false;
  let fullscreenHeld = false;
  let orientationHeld = false;
  const unlockOrientation = (): void => {
    if (!orientationHeld || typeof env.orientation?.unlock !== 'function') return;
    orientationHeld = false;
    try {
      env.orientation.unlock();
    } catch {
      // Already dropped by the browser.
    }
  };
  const exitFullscreen = (): Promise<unknown> | undefined => {
    if (!fullscreenHeld) return undefined;
    fullscreenHeld = false;
    if (env.doc.fullscreenElement == null || typeof env.doc.exitFullscreen !== 'function') {
      return undefined;
    }
    try {
      return Promise.resolve(env.doc.exitFullscreen()).catch(() => {});
    } catch {
      return undefined;
    }
  };
  const releaseSentinel = (s: WakeLockSentinelLike): Promise<unknown> | undefined => {
    try {
      return Promise.resolve(s.release()).catch(() => {});
    } catch {
      return undefined;
    }
  };

  const requestFullscreen = async (): Promise<Grant> => {
    const fn = env.doc.documentElement.requestFullscreen;
    if (!fn) return 'unsupported';
    try {
      await fn.call(env.doc.documentElement, { navigationUI: 'hide' });
      fullscreenHeld = true;
      if (released) void exitFullscreen();
      return 'granted';
    } catch {
      return 'denied';
    }
  };

  let sentinel: WakeLockSentinelLike | undefined;
  const requestWakeLock = async (): Promise<Grant> => {
    if (!env.wakeLock) return 'unsupported';
    try {
      const acquired = await env.wakeLock.request('screen');
      if (!acquired) return 'denied';
      if (released) {
        void releaseSentinel(acquired);
        return 'denied';
      }
      sentinel = acquired;
      return 'granted';
    } catch {
      return 'denied';
    }
  };

  const lockSideways = async (): Promise<Grant> => {
    const fn = env.orientation?.lock;
    if (!fn) return 'unsupported';
    try {
      await fn.call(env.orientation, 'landscape');
      orientationHeld = true;
      if (released) unlockOrientation();
      return 'granted';
    } catch {
      return 'denied';
    }
  };

  // All three requests stem from the user tap that started the benchmark run. A browser
  // can leave one pending (an orientation lock while full screen is still settling), so
  // each gets LOCK_TIMEOUT_MS and counts as denied after that: the run never waits on it.
  const fullscreen = await withTimeout(requestFullscreen(), env.timeoutMs ?? LOCK_TIMEOUT_MS);
  const [wakeLock, orientationLock] = await Promise.all([
    withTimeout(requestWakeLock(), env.timeoutMs ?? LOCK_TIMEOUT_MS),
    withTimeout(lockSideways(), env.timeoutMs ?? LOCK_TIMEOUT_MS),
  ]);

  const release = async (): Promise<void> => {
    if (released) return;
    released = true;
    const tasks: Array<Promise<unknown> | undefined> = [];
    if (sentinel) {
      const current = sentinel;
      sentinel = undefined;
      tasks.push(releaseSentinel(current));
    }
    unlockOrientation();
    tasks.push(exitFullscreen());
    const pending = tasks.filter((t): t is Promise<unknown> => t !== undefined);
    if (pending.length > 0) await Promise.allSettled(pending);
  };

  return {
    grants: { fullscreen, wakeLock, orientationLock },
    release,
  };
}
