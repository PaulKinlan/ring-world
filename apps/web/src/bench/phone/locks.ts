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
  const safeEnv = env && typeof env === 'object' ? env : defaultEnv();
  const timeoutMs =
    typeof safeEnv.timeoutMs === 'number' &&
    Number.isFinite(safeEnv.timeoutMs) &&
    safeEnv.timeoutMs >= 0
      ? safeEnv.timeoutMs
      : LOCK_TIMEOUT_MS;
  // What the browser really granted, which a timed-out request can still do later: release()
  // undoes these, and anything granted after release() is undone as it arrives.
  let released = false;
  let fullscreenHeld = false;
  let orientationHeld = false;
  const unlockOrientation = (): void => {
    if (!orientationHeld || typeof safeEnv.orientation?.unlock !== 'function') return;
    orientationHeld = false;
    try {
      safeEnv.orientation.unlock();
    } catch {
      // Already dropped by the browser.
    }
  };
  const exitFullscreen = (): Promise<unknown> | undefined => {
    if (!fullscreenHeld) return undefined;
    fullscreenHeld = false;
    if (
      safeEnv.doc?.fullscreenElement == null ||
      typeof safeEnv.doc?.exitFullscreen !== 'function'
    ) {
      return undefined;
    }
    try {
      return Promise.resolve(safeEnv.doc.exitFullscreen()).catch(() => {});
    } catch {
      return undefined;
    }
  };
  const releaseSentinel = (s: WakeLockSentinelLike): Promise<unknown> | undefined => {
    if (!s || typeof s.release !== 'function') return undefined;
    try {
      return Promise.resolve(s.release()).catch(() => {});
    } catch {
      return undefined;
    }
  };

  const requestFullscreen = async (): Promise<Grant> => {
    const docEl = safeEnv.doc?.documentElement;
    const fn = docEl?.requestFullscreen;
    if (typeof fn !== 'function') return 'unsupported';
    try {
      await fn.call(docEl, { navigationUI: 'hide' });
      fullscreenHeld = true;
      if (released) void exitFullscreen();
      return 'granted';
    } catch {
      return 'denied';
    }
  };

  let sentinel: WakeLockSentinelLike | undefined;
  const requestWakeLock = async (): Promise<Grant> => {
    if (!safeEnv.wakeLock || typeof safeEnv.wakeLock.request !== 'function') return 'unsupported';
    try {
      const acquired = await safeEnv.wakeLock.request('screen');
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
    const fn = safeEnv.orientation?.lock;
    if (typeof fn !== 'function') return 'unsupported';
    try {
      await fn.call(safeEnv.orientation, 'landscape');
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
  const fullscreen = await withTimeout(requestFullscreen(), timeoutMs);
  const [wakeLock, orientationLock] = await Promise.all([
    withTimeout(requestWakeLock(), timeoutMs),
    withTimeout(lockSideways(), timeoutMs),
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
