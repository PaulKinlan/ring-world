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
  /** Browser callbacks yield after the gesture; late and mock consumers run immediately. */
  onUnlock(cb: (unlocked: UnlockedAudioGesture) => void): void;
  /** Borrows the context once. Never close it directly; release the handle instead. */
  takeContext(): AudioContext | null;
  /** Alias for dispose on shared handles. */
  releaseContext?(): void;
  /** Releases this borrower. The last one removes listeners and closes the stream. */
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
  const hasExplicitCheck = opts.isSettled || opts.getContext;

  let disposed = false;
  const attached = new Set<AudioUnlockGestureEvent>();
  let watchedCtx: AudioContextStateLike | null = null;

  const detachOne = (type: AudioUnlockGestureEvent): void => {
    if (!attached.delete(type)) return;
    try {
      target?.removeEventListener?.(type, onGesture, capture);
    } catch {
      // Ignore host listener removal errors.
    }
  };

  const unwatchContext = (): void => {
    const ctx = watchedCtx;
    watchedCtx = null;
    try {
      ctx?.removeEventListener?.('statechange', onStateChange);
    } catch {
      // Ignore closed/synthetic AudioContext listener errors.
    }
  };

  const detachAll = (): void => {
    for (const type of attached) {
      detachOne(type);
    }
    unwatchContext();
  };

  const readContext = (): AudioContextStateLike | null => {
    try {
      return opts.getContext?.() ?? null;
    } catch {
      return null;
    }
  };

  const checkExplicitSettled = (): boolean => {
    try {
      return opts.isSettled ? opts.isSettled() : isAudioContextSettled(readContext());
    } catch {
      return false;
    }
  };

  const onStateChange: EventListener = () => {
    if (disposed || checkExplicitSettled()) {
      detachAll();
    }
  };

  const syncContextWatcher = (): void => {
    if (disposed || !attached.size) {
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
    if (disposed || result === true || checkExplicitSettled()) {
      detachAll();
      return;
    }
    if (hasExplicitCheck) syncContextWatcher();
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      void Promise.resolve(result).then(
        (resolved) => settleAfterAttempt(resolved, undefined),
        syncContextWatcher,
      );
      return;
    }
    if (hasExplicitCheck || result === false) return;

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

type Subscriber = (unlocked: UnlockedAudioGesture, event?: Event) => void;

function createHub(where: string, target: AudioUnlockEventTarget | null) {
  let ctor: ReturnType<typeof getAudioContextCtor>;
  const borrowers = new Set<(event?: Event) => void>();
  let ctx: AudioContext | null = null;
  let unlocked: UnlockedAudioGesture | undefined;

  // The director binds its graph at mount. Other flags wait until the actual gesture.
  function prepare() {
    if (ctx) return ctx;
    ctor = getAudioContextCtor();
    if (ctor) {
      try {
        ctx = new ctor();
      } catch (error) {
        safeObsError(error, where);
      }
    }
    return ctx;
  }

  const retry = unlockAudioContextOnGesture(
    (ev) => {
      const audio = prepare();
      if (!audio) return Boolean(ctor);
      if (unlocked && isAudioContextSettled(audio)) return true;
      let resumePromise: Promise<void>;
      try {
        resumePromise = Promise.resolve(audio.resume()).catch(() => {});
      } catch {
        resumePromise = Promise.resolve();
      }
      const first = !unlocked;
      unlocked = { ctx: audio, resumePromise };
      if (first) for (const notify of borrowers) notify(ev);
      return resumePromise;
    },
    { target, getContext: () => ctx },
  );

  function borrow() {
    let claimed = false;
    let listener: Subscriber | undefined;
    const notify = (ev?: Event) => {
      const cb = listener;
      if (!cb || !unlocked) return;
      listener = undefined;
      runAudioPostUnlock(ev, () => {
        try {
          if (borrowers.has(notify) && unlocked) cb(unlocked, ev);
        } catch {
          // One failing subscriber must not prevent other flags from starting.
        }
      });
    };
    borrowers.add(notify);
    const dispose = (): void => {
      if (!borrowers.delete(notify) || borrowers.size) return;
      retry.dispose();
      if (currentHub === hub) currentHub = undefined;
      try {
        if (ctx && ctx.state !== 'closed') void Promise.resolve(ctx.close()).catch(() => {});
      } catch {
        // Synthetic hosts may throw synchronously on close.
      }
    };
    return {
      prepare,
      trigger: retry.trigger,
      onUnlock(cb: Subscriber) {
        listener = cb;
        notify();
      },
      takeContext() {
        if (!borrowers.has(notify) || claimed || !unlocked) return null;
        claimed = true;
        return unlocked.ctx;
      },
      releaseContext: dispose,
      dispose,
    };
  }
  const hub = {
    borrow,
    matches: () => !ctor || (ctor === getAudioContextCtor() && ctx?.state !== 'closed'),
  };
  return hub;
}

let currentHub: ReturnType<typeof createHub> | undefined;

export function createAudioGestureUnlock(
  where: string,
  enabled = true,
  target: AudioUnlockEventTarget | null = typeof window === 'undefined' ? null : window,
) {
  if (!enabled) return createHub(where, null).borrow();
  if (!currentHub?.matches()) currentHub = createHub(where, target);
  return currentHub.borrow();
}
