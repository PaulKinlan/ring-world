// Synchronous Safari/iOS WebKit-safe AudioContext gesture unlock helpers shared by lazy audio flags
// and feature audio bridges (#4781).
//
// Desktop browsers typically unlock on `pointerdown`/`keydown`, whereas iOS Safari / WebKit often
// leaves `AudioContext.state === 'suspended'` on `pointerdown` (which may turn into a scroll) and
// requires a trusted `touchend`, `click`, or `keydown` activation to transition to `'running'`.
// Every helper here therefore listens on all four gesture events and retries `resume()` / `unlock()`
// until the context reaches `'running'` (or `'closed'` / `dispose()`).
import { obs } from '@arcward/obs';
import { createBudgetedYieldQueue } from '../skeleton/frame-yield.ts';

/** Canonical user-gesture events capable of unlocking Web Audio across desktop and iOS WebKit. */
export const AUDIO_UNLOCK_GESTURE_EVENTS = ['pointerdown', 'touchend', 'click', 'keydown'] as const;

export type AudioUnlockGestureEvent = (typeof AUDIO_UNLOCK_GESTURE_EVENTS)[number];

/** Minimal EventTarget subset accepted by `unlockAudioContextOnGesture` (browser or mock target). */
export interface AudioUnlockEventTarget {
  addEventListener?(
    type: string,
    listener: EventListener,
    options?: AddEventListenerOptions | boolean,
  ): void;
  removeEventListener?(
    type: string,
    listener: EventListener,
    options?: EventListenerOptions | boolean,
  ): void;
}

/** Minimal AudioContext shape inspected for running/closed/suspended state and statechange events. */
export interface AudioContextStateLike {
  readonly state?: string;
  addEventListener?(type: string, listener: EventListener): void;
  removeEventListener?(type: string, listener: EventListener): void;
}

export interface UnlockAudioContextOnGestureOptions {
  /** Target to attach passive gesture listeners to (defaults to `window`; `null` disables listeners). */
  readonly target?: AudioUnlockEventTarget | null;
  /** Attach listeners in the capture phase (default `false`). */
  readonly capture?: boolean;
  /**
   * Optional accessor returning the current `AudioContext` / `BaseAudioContext`.
   * When present, listeners stay attached while `state` is `'suspended'` or `'interrupted'` and
   * detach once `state` becomes `'running'` or `'closed'` (including via `statechange`).
   */
  readonly getContext?: () => AudioContextStateLike | null | undefined;
  /**
   * Optional explicit settled check. When provided, listeners detach as soon as `isSettled()`
   * returns `true` (and stay attached while it returns `false`).
   */
  readonly isSettled?: () => boolean;
}

export interface AudioGestureRetryHandle {
  /** Synchronously invokes an unlock attempt and detaches listeners if settled. */
  trigger(): void;
  /** Permanently detaches all gesture and `statechange` listeners. Idempotent. */
  dispose(): void;
}

export interface UnlockedAudioGesture {
  readonly ctx: AudioContext;
  readonly resumePromise: Promise<void>;
}

export interface AudioGestureUnlock {
  /** Registers a consumer called synchronously on first unlock (or immediately if already unlocked). */
  onUnlock(cb: (unlocked: UnlockedAudioGesture) => void): void;
  /** Transfers ownership of the unlocked `AudioContext` to the caller (returns `null` if none). */
  takeContext(): AudioContext | null;
  /** Removes event listeners and closes any unclaimed `AudioContext` synchronously. */
  dispose(): void;
}

function safeObsError(err: unknown, where: string): void {
  try {
    obs.error(err, { where });
  } catch {
    // Telemetry errors must never break gesture unlock or teardown.
  }
}

const audioPostUnlockQueue = createBudgetedYieldQueue({
  alwaysYieldBeforeJob: true,
});

export interface AudioPostUnlockOptions {
  readonly isDisposed?: () => boolean;
}

/**
 * Schedules heavy Web Audio graph/worklet initialization in a serialized FIFO queue separated by
 * `yieldToMain()` (`scheduler.yield()`), keeping user-gesture handlers fast (<5 ms INP) while
 * leaving synchronous `new AudioContext()` + `ctx.resume()` inside the gesture turn.
 */
export function enqueueAudioPostUnlock(task: () => void, opts: AudioPostUnlockOptions = {}): void {
  audioPostUnlockQueue.enqueue(task, { isCanceled: opts.isDisposed });
}

export interface RunAudioPostUnlockOptions extends AudioPostUnlockOptions {
  readonly forceSync?: boolean;
}

/**
 * Runs `task` immediately for programmatic `.unlock()` calls (`ev === undefined`), custom test
 * mocks (`forceSync: true`), or headless Node environments without native `AudioWorkletNode`;
 * in live browsers with DOM gesture events, schedules it cleanly via `enqueueAudioPostUnlock`.
 */
export function runAudioPostUnlock(
  ev: Event | undefined,
  task: () => void,
  opts: RunAudioPostUnlockOptions = {},
): void {
  if (opts.isDisposed?.()) return;
  if (opts.forceSync || !ev || typeof AudioWorkletNode !== 'function') {
    task();
    return;
  }
  enqueueAudioPostUnlock(task, { isDisposed: opts.isDisposed });
}

/** Returns `AudioContext` or legacy `webkitAudioContext` constructor when available on `globalThis`. */
export function getAudioContextCtor(): (new () => AudioContext) | undefined {
  const g = globalThis as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  if (typeof g.AudioContext === 'function') return g.AudioContext;
  if (typeof g.webkitAudioContext === 'function') return g.webkitAudioContext;
  return undefined;
}

/**
 * Returns `true` when `ctx` no longer needs gesture-driven `resume()` retries (`'running'` or
 * `'closed'`, or a minimal synthetic test mock without a string `state`). Returns `false` for
 * `null`/`undefined` or `'suspended'`/`'interrupted'` contexts (such as iOS WebKit post-`pointerdown`).
 */
export function isAudioContextSettled(ctx: AudioContextStateLike | null | undefined): boolean {
  if (!ctx || typeof ctx !== 'object') return false;
  if (typeof ctx.state !== 'string') return true;
  return ctx.state === 'running' || ctx.state === 'closed';
}

/**
 * Attaches passive `pointerdown`, `touchend`, `click`, and `keydown` listeners that synchronously
 * invoke `onAttempt` inside user activation turns and keep retrying until Web Audio settles into
 * `'running'` (or `'closed'` / `dispose()`).
 *
 * For opaque `void`-returning unlockers (no `getContext`/`isSettled`), `pointerdown` attempts
 * immediate desktop unlock and detaches only `pointerdown` (keeping `touchend`, `click`, and
 * `keydown` armed for iOS WebKit); `touchend` retries and keeps `click`/`keydown` armed (guarding
 * against scroll `touchend`s); `click` or `keydown` retries and detaches all remaining listeners.
 */
export function unlockAudioContextOnGesture(
  onAttempt: (ev?: Event) => unknown,
  opts: UnlockAudioContextOnGestureOptions = {},
): AudioGestureRetryHandle {
  const target: AudioUnlockEventTarget | null =
    opts.target !== undefined ? opts.target : typeof window !== 'undefined' ? window : null;
  const capture = opts.capture === true;
  const hasExplicitCheck =
    typeof opts.isSettled === 'function' || typeof opts.getContext === 'function';

  let disposed = false;
  const attached = new Set<AudioUnlockGestureEvent>();
  let watchedCtx: AudioContextStateLike | null = null;

  const detachOne = (type: AudioUnlockGestureEvent): void => {
    if (!attached.delete(type) || !target || typeof target.removeEventListener !== 'function') {
      return;
    }
    try {
      if (capture) {
        target.removeEventListener(type, onGesture, true);
      } else {
        target.removeEventListener(type, onGesture);
      }
    } catch {
      // Ignore host listener removal errors.
    }
  };

  const unwatchContext = (): void => {
    const ctx = watchedCtx;
    watchedCtx = null;
    if (!ctx || typeof ctx.removeEventListener !== 'function') return;
    try {
      ctx.removeEventListener('statechange', onStateChange);
    } catch {
      // Ignore closed/synthetic AudioContext listener errors.
    }
  };

  const detachAll = (): void => {
    for (const type of [...attached]) {
      detachOne(type);
    }
    unwatchContext();
  };

  const readContext = (): AudioContextStateLike | null => {
    if (typeof opts.getContext !== 'function') return null;
    try {
      return opts.getContext() ?? null;
    } catch {
      return null;
    }
  };

  const checkExplicitSettled = (): boolean => {
    if (typeof opts.isSettled === 'function') {
      try {
        if (opts.isSettled()) return true;
      } catch {
        return false;
      }
      return false;
    }
    if (typeof opts.getContext === 'function') {
      return isAudioContextSettled(readContext());
    }
    return false;
  };

  const onStateChange: EventListener = () => {
    if (disposed) {
      unwatchContext();
      return;
    }
    if (checkExplicitSettled()) {
      detachAll();
    }
  };

  const syncContextWatcher = (): void => {
    if (disposed || attached.size === 0 || typeof opts.getContext !== 'function') {
      unwatchContext();
      return;
    }
    const ctx = readContext();
    if (ctx === watchedCtx) return;
    unwatchContext();
    if (!ctx || isAudioContextSettled(ctx) || typeof ctx.addEventListener !== 'function') return;
    try {
      ctx.addEventListener('statechange', onStateChange);
      watchedCtx = ctx;
    } catch {
      // Ignore synthetic AudioContext listener errors.
    }
  };

  const settleAfterAttempt = (result: unknown, evType: string | undefined): void => {
    if (disposed) {
      detachAll();
      return;
    }

    if (hasExplicitCheck) {
      if (result === true || checkExplicitSettled()) {
        detachAll();
        return;
      }
      syncContextWatcher();
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).then(
          (resolved) => {
            if (disposed) return;
            if (resolved === true || checkExplicitSettled()) {
              detachAll();
            } else {
              syncContextWatcher();
            }
          },
          () => {
            if (!disposed) syncContextWatcher();
          },
        );
      }
      return;
    }

    if (result === true) {
      detachAll();
      return;
    }
    if (result === false) {
      return;
    }
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      void Promise.resolve(result).then(
        (resolved) => {
          if (!disposed && resolved === true) detachAll();
        },
        () => {},
      );
      return;
    }

    // Opaque void-returning unlocker: cascade from pointerdown -> touchend -> click/keydown
    // so iOS WebKit always retries on touchend/click after a non-activating pointerdown or scroll.
    if (evType === 'pointerdown') {
      detachOne('pointerdown');
    } else if (evType === 'touchend') {
      detachOne('pointerdown');
      detachOne('touchend');
    } else if (evType === 'click' || evType === 'keydown') {
      detachAll();
    }
  };

  const runAttempt = (ev?: Event): void => {
    if (disposed) return;
    let result: unknown;
    try {
      result = onAttempt(ev);
    } catch {
      result = undefined;
    }
    settleAfterAttempt(result, ev?.type);
  };

  const onGesture: EventListener = (ev) => {
    runAttempt(ev);
  };

  if (target && typeof target.addEventListener === 'function') {
    const addOpts: AddEventListenerOptions = capture
      ? { capture: true, passive: true }
      : { passive: true };
    for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
      try {
        target.addEventListener(type, onGesture, addOpts);
        attached.add(type);
      } catch {
        // Ignore host listener attach errors.
      }
    }
  }

  return {
    trigger() {
      runAttempt(undefined);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      detachAll();
    },
  };
}

/**
 * Attaches passive gesture unlock listeners that run `onSyncUnlock` inside the user gesture
 * (passing `deferWorklet = true` when `AudioWorkletNode` is supported on a DOM event) and
 * schedules `onDeferredWorklet` through `runAudioPostUnlock` (`#6281`).
 */
export function attachDeferredAudioGestureUnlock(
  target: AudioUnlockEventTarget | null | undefined,
  onSyncUnlock: (deferWorklet: boolean) => void,
  onDeferredWorklet: () => void,
  isDisposed: () => boolean,
): AudioGestureRetryHandle {
  return unlockAudioContextOnGesture(
    (ev) => {
      if (isDisposed()) return;
      const deferWorklet = Boolean(ev && typeof AudioWorkletNode === 'function');
      onSyncUnlock(deferWorklet);
      if (deferWorklet) {
        runAudioPostUnlock(
          ev,
          () => {
            if (!isDisposed()) onDeferredWorklet();
          },
          { isDisposed },
        );
      }
    },
    { target: target ?? null },
  );
}

export function createAudioGestureUnlock(where: string, enabled = true): AudioGestureUnlock {
  let disposed = false;
  let unlocked: UnlockedAudioGesture | null = null;
  let claimed = false;
  let listener: ((unlocked: UnlockedAudioGesture) => void) | null = null;

  const tryResume = (audioCtx: AudioContext): Promise<void> => {
    try {
      return Promise.resolve(audioCtx.resume()).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  };

  const retryHandle = unlockAudioContextOnGesture(
    () => {
      if (disposed) return true;
      if (unlocked) {
        if (isAudioContextSettled(unlocked.ctx)) return true;
        const retryPromise = tryResume(unlocked.ctx);
        unlocked = { ctx: unlocked.ctx, resumePromise: retryPromise };
        return retryPromise.then(() => isAudioContextSettled(unlocked?.ctx));
      }

      const AudioContextCtor = getAudioContextCtor();
      if (typeof AudioContextCtor !== 'function') return false;

      let audioCtx: AudioContext;
      try {
        audioCtx = new AudioContextCtor();
      } catch (err: unknown) {
        safeObsError(err, where);
        // Construction failed (e.g. restricted host or transient audio policy error); stop retrying.
        return true;
      }

      const resumePromise = tryResume(audioCtx);
      unlocked = { ctx: audioCtx, resumePromise };
      const cb = listener;
      if (cb) {
        listener = null;
        try {
          cb(unlocked);
        } catch {
          // Isolate subscriber callback errors from the browser gesture handler.
        }
      }
      if (isAudioContextSettled(audioCtx)) return true;
      return resumePromise.then(() => isAudioContextSettled(audioCtx));
    },
    {
      target: enabled && typeof window !== 'undefined' ? window : null,
      getContext: () => unlocked?.ctx,
    },
  );

  return {
    onUnlock(cb) {
      if (disposed || typeof cb !== 'function') return;
      if (unlocked) {
        try {
          cb(unlocked);
        } catch {
          // Isolate immediate consumer callback errors.
        }
      } else {
        listener = cb;
      }
    },
    takeContext() {
      if (!unlocked || claimed) return null;
      claimed = true;
      return unlocked.ctx;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listener = null;
      retryHandle.dispose();
      if (unlocked && !claimed) {
        claimed = true;
        const closing = unlocked.ctx;
        try {
          void Promise.resolve(closing.close()).catch(() => {});
        } catch {
          // Ignore synchronous close() errors on teardown.
        }
      }
    },
  };
}
