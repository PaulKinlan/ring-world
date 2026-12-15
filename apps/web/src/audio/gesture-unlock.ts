// Synchronous Safari/iOS WebKit-safe shared AudioContext gesture unlock helpers shared by
// lazy audio flags and feature audio bridges (#4781, #6281, #6334).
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
  /** Keep listeners armed until state reaches `'running'` or `'closed'`. */
  readonly getContext?: () => AudioContextStateLike | null | undefined;
  /** Explicit settled predicate overriding `getContext()` when provided. */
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
  onUnlock(cb: (unlocked: UnlockedAudioGesture) => void): void;
  takeContext(): AudioContext | null;
  releaseContext?(): void;
  trigger?(): void;
  dispose(): void;
}

export interface CreateAudioGestureUnlockOptions {
  readonly target?: AudioUnlockEventTarget | null;
}

export interface AudioPostUnlockOptions {
  readonly isDisposed?: () => boolean;
}

export interface RunAudioPostUnlockOptions extends AudioPostUnlockOptions {
  readonly forceSync?: boolean;
}

function safeObsError(err: unknown, where: string): void {
  safeIgnore(() => obs.error(err, { where }));
}

function safeIgnore(fn: () => void): void {
  try {
    fn();
  } catch {
    // Isolate synthetic/restricted host errors cleanly.
  }
}

const audioPostUnlockQueue = createBudgetedYieldQueue({ alwaysYieldBeforeJob: true });

/** Schedules heavy Web Audio initialization via `yieldToMain()` so gesture turns stay <5 ms INP. */
export function enqueueAudioPostUnlock(task: () => void, opts: AudioPostUnlockOptions = {}): void {
  audioPostUnlockQueue.enqueue(task, { isCanceled: opts.isDisposed });
}

/** Runs `task` synchronously for programmatic/mock unlocks, or yields via `enqueueAudioPostUnlock` on DOM gestures. */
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

/** Returns `true` when `ctx` no longer needs gesture-driven `resume()` retries (`'running'` or `'closed'`). */
export function isAudioContextSettled(ctx: AudioContextStateLike | null | undefined): boolean {
  if (!ctx || typeof ctx !== 'object') return false;
  if (typeof ctx.state !== 'string') return true;
  return ctx.state === 'running' || ctx.state === 'closed';
}

/**
 * Attaches passive `pointerdown`, `touchend`, `click`, and `keydown` listeners that synchronously
 * invoke `onAttempt` inside user activation turns and retry until settled (`'running'` / `'closed'`).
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
    if (!attached.delete(type) || !target || typeof target.removeEventListener !== 'function')
      return;
    safeIgnore(() =>
      capture
        ? target.removeEventListener?.(type, onGesture, true)
        : target.removeEventListener?.(type, onGesture),
    );
  };

  const unwatchContext = (): void => {
    const ctx = watchedCtx;
    watchedCtx = null;
    if (!ctx || typeof ctx.removeEventListener !== 'function') return;
    safeIgnore(() => ctx.removeEventListener?.('statechange', onStateChange));
  };

  const detachAll = (): void => {
    for (const type of [...attached]) detachOne(type);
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
        return Boolean(opts.isSettled());
      } catch {
        return false;
      }
    }
    return typeof opts.getContext === 'function' ? isAudioContextSettled(readContext()) : false;
  };

  const onStateChange: EventListener = () => {
    if (disposed) unwatchContext();
    else if (checkExplicitSettled()) detachAll();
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
    safeIgnore(() => {
      ctx.addEventListener?.('statechange', onStateChange);
      watchedCtx = ctx;
    });
  };

  const settleAfterAttempt = (result: unknown, evType: string | undefined): void => {
    if (disposed) {
      detachAll();
      return;
    }
    const isThenable = Boolean(
      result && typeof (result as PromiseLike<unknown>).then === 'function',
    );
    if (hasExplicitCheck) {
      if (result === true || checkExplicitSettled()) {
        detachAll();
        return;
      }
      syncContextWatcher();
      if (isThenable) {
        void Promise.resolve(result).then(
          (resolved) => {
            if (disposed) return;
            if (resolved === true || checkExplicitSettled()) detachAll();
            else syncContextWatcher();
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
    if (result === false) return;
    if (isThenable) {
      void Promise.resolve(result).then(
        (resolved) => {
          if (!disposed && resolved === true) detachAll();
        },
        () => {},
      );
      return;
    }
    if (evType === 'pointerdown') detachOne('pointerdown');
    else if (evType === 'touchend') {
      detachOne('pointerdown');
      detachOne('touchend');
    } else if (evType === 'click' || evType === 'keydown') detachAll();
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
    const ke = ev?.type === 'keydown' ? (ev as KeyboardEvent) : null;
    if (ke && (ke.repeat || ke.key === 'Escape')) return;
    runAttempt(ev);
  };

  if (target && typeof target.addEventListener === 'function') {
    const addOpts: AddEventListenerOptions = capture
      ? { capture: true, passive: true }
      : { passive: true };
    for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
      safeIgnore(() => {
        target.addEventListener?.(type, onGesture, addOpts);
        attached.add(type);
      });
    }
  }

  return {
    trigger: () => runAttempt(undefined),
    dispose() {
      if (disposed) return;
      disposed = true;
      detachAll();
    },
  };
}

/** Attaches passive gesture listeners delegating deferred worklets via `runAudioPostUnlock` (`#6281`). */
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
        runAudioPostUnlock(ev, () => !isDisposed() && onDeferredWorklet(), { isDisposed });
      }
    },
    { target: target ?? null },
  );
}

interface SharedGestureHandleState {
  where: string;
  disposed: boolean;
  claimed: boolean;
  released: boolean;
  listener: ((unlocked: UnlockedAudioGesture) => void) | null;
}

interface SharedAudioGestureHub {
  readonly ctor: (new () => AudioContext) | undefined;
  readonly target: AudioUnlockEventTarget | null;
  adoptedCtx: AudioContext | null;
  unlocked: UnlockedAudioGesture | null;
  borrowCount: number;
  programmaticDepth: number;
  lastWhere: string;
  readonly handles: Set<SharedGestureHandleState>;
  retryHandle: AudioGestureRetryHandle;
}

let activeSharedAudioHub: SharedAudioGestureHub | null = null;
const sharedAudioHubs = new WeakMap<AudioUnlockEventTarget, SharedAudioGestureHub>();
const defaultGestureTarget = (): AudioUnlockEventTarget | null =>
  typeof window !== 'undefined' ? window : null;

function closeContextSafely(closing: AudioContext | null | undefined): void {
  if (closing) safeIgnore(() => void Promise.resolve(closing.close()).catch(() => {}));
}

function tryResumeAudioContext(audioCtx: AudioContext): Promise<void> {
  try {
    return Promise.resolve(audioCtx.resume()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

function isContextOpen(ctx: AudioContext | null | undefined): ctx is AudioContext {
  return Boolean(ctx && typeof ctx === 'object' && ctx.state !== 'closed');
}

function shouldKeepHubAlive(hub: SharedAudioGestureHub): boolean {
  if (hub.borrowCount > 0) return true;
  for (const h of hub.handles) if (!h.disposed && !h.released) return true;
  return false;
}

function maybeRetireSharedHub(hub: SharedAudioGestureHub): void {
  if (shouldKeepHubAlive(hub)) return;
  hub.retryHandle.dispose();
  const closing = hub.unlocked?.ctx ?? hub.adoptedCtx;
  hub.unlocked = null;
  hub.adoptedCtx = null;
  if (hub.target && sharedAudioHubs.get(hub.target) === hub) sharedAudioHubs.delete(hub.target);
  if (activeSharedAudioHub === hub) activeSharedAudioHub = null;
  if (closing) closeContextSafely(closing);
}

/**
 * Fans out unlock callbacks asynchronously across budgeted yields on DOM gestures
 * (`asyncFanout = true`), while programmatic unlock/adoption can still notify synchronously.
 */
function notifyHubListeners(
  hub: SharedAudioGestureHub,
  unlocked: UnlockedAudioGesture,
  asyncFanout = true,
): void {
  for (const h of [...hub.handles]) {
    if (h.disposed || !h.listener) continue;
    const invoke = () => {
      const cb = !h.disposed ? h.listener : null;
      if (!cb) return;
      h.listener = null;
      safeIgnore(() => cb(unlocked));
    };
    if (asyncFanout) enqueueAudioPostUnlock(invoke, { isDisposed: () => h.disposed });
    else invoke();
  }
}

function makeBorrowReleaser(hub: SharedAudioGestureHub): () => void {
  hub.borrowCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    hub.borrowCount = Math.max(0, hub.borrowCount - 1);
    maybeRetireSharedHub(hub);
  };
}

function getOrCreateSharedAudioHub(
  where: string,
  target: AudioUnlockEventTarget | null,
): SharedAudioGestureHub {
  const ctor = getAudioContextCtor();
  const defaultWin = defaultGestureTarget();
  const existing = target
    ? (sharedAudioHubs.get(target) ??
      (activeSharedAudioHub?.target === target ? activeSharedAudioHub : null))
    : activeSharedAudioHub?.target === null
      ? activeSharedAudioHub
      : null;
  if (
    existing &&
    existing.ctor === ctor &&
    existing.target === target &&
    (!existing.unlocked || isContextOpen(existing.unlocked.ctx)) &&
    (!existing.adoptedCtx || isContextOpen(existing.adoptedCtx))
  ) {
    existing.lastWhere = where;
    return existing;
  }
  if (existing) {
    existing.retryHandle.dispose();
    if (existing.target && sharedAudioHubs.get(existing.target) === existing) {
      sharedAudioHubs.delete(existing.target);
    }
    if (activeSharedAudioHub === existing) activeSharedAudioHub = null;
  }

  const hub: SharedAudioGestureHub = {
    ctor,
    target,
    adoptedCtx: null,
    unlocked: null,
    borrowCount: 0,
    programmaticDepth: 0,
    lastWhere: where,
    handles: new Set(),
    retryHandle: undefined as unknown as AudioGestureRetryHandle,
  };

  hub.retryHandle = unlockAudioContextOnGesture(
    () => {
      if (hub.handles.size === 0 && hub.borrowCount === 0) return true;
      if (hub.unlocked) {
        if (isAudioContextSettled(hub.unlocked.ctx)) return true;
        const retryPromise = tryResumeAudioContext(hub.unlocked.ctx);
        hub.unlocked = { ctx: hub.unlocked.ctx, resumePromise: retryPromise };
        return retryPromise.then(() => isAudioContextSettled(hub.unlocked?.ctx));
      }

      let audioCtx: AudioContext | null = isContextOpen(hub.adoptedCtx) ? hub.adoptedCtx : null;
      if (!audioCtx) {
        const AudioContextCtor = getAudioContextCtor();
        if (typeof AudioContextCtor !== 'function') return false;
        try {
          audioCtx = new AudioContextCtor();
        } catch (err: unknown) {
          safeObsError(err, hub.lastWhere);
          return true;
        }
      }

      const resumePromise = tryResumeAudioContext(audioCtx);
      const unlocked: UnlockedAudioGesture = { ctx: audioCtx, resumePromise };
      hub.unlocked = unlocked;
      hub.adoptedCtx = null;
      notifyHubListeners(hub, unlocked, hub.programmaticDepth === 0);
      if (isAudioContextSettled(audioCtx)) return true;
      return resumePromise.then(() => isAudioContextSettled(hub.unlocked?.ctx));
    },
    { target, getContext: () => hub.unlocked?.ctx ?? hub.adoptedCtx },
  );

  if (target) sharedAudioHubs.set(target, hub);
  if (target === defaultWin) activeSharedAudioHub = hub;
  return hub;
}

const SHARED_AUDIO_PEEK_SYMBOL = Symbol.for('arcward.audio.peekSharedAudioGestureContext');

/** Returns the shared gesture/adopted `AudioContext` if currently open (`#6334`). */
export function peekSharedAudioGestureContext(): AudioContext | null {
  const hub = activeSharedAudioHub;
  const ctx = hub ? (hub.unlocked?.ctx ?? hub.adoptedCtx) : null;
  return isContextOpen(ctx) ? ctx : null;
}

(globalThis as unknown as Record<symbol, unknown>)[SHARED_AUDIO_PEEK_SYMBOL] =
  peekSharedAudioGestureContext;

/** Acquires an idempotent ref-counted borrow on the active shared gesture `AudioContext` (`#6334`). */
export function borrowSharedAudioGestureContext(): (() => void) | null {
  const hub = activeSharedAudioHub;
  const ctx = hub ? (hub.unlocked?.ctx ?? hub.adoptedCtx) : null;
  return hub && isContextOpen(ctx) ? makeBorrowReleaser(hub) : null;
}

/** Registers an externally created `AudioContext` (e.g. `audio-director`) into the shared hub (`#6334`). */
export function adoptSharedAudioGestureContext(
  ctx: AudioContext | null | undefined,
  unlockedNow = false,
): (() => void) | null {
  if (!isContextOpen(ctx)) return null;
  const hub = getOrCreateSharedAudioHub('audio-director', defaultGestureTarget());
  if (!hub.unlocked && !hub.adoptedCtx) hub.adoptedCtx = ctx;
  if (unlockedNow && !hub.unlocked && isContextOpen(hub.adoptedCtx)) {
    const unlocked: UnlockedAudioGesture = {
      ctx: hub.adoptedCtx,
      resumePromise: tryResumeAudioContext(hub.adoptedCtx),
    };
    hub.unlocked = unlocked;
    hub.adoptedCtx = null;
    notifyHubListeners(hub, unlocked, false);
  }
  return makeBorrowReleaser(hub);
}

const NOOP_AUDIO_GESTURE_UNLOCK: AudioGestureUnlock = Object.freeze({
  onUnlock() {},
  takeContext: () => null,
  releaseContext() {},
  trigger() {},
  dispose() {},
});

/** Releases a borrowed `AudioContext` via `gesture.releaseContext()`, or closes standalone contexts (`#6334`). */
export function releaseUnlockedAudioContext(
  closing: AudioContext | null | undefined,
  gesture?: Pick<AudioGestureUnlock, 'releaseContext'> | null,
): void {
  if (!closing) return;
  if (typeof gesture?.releaseContext === 'function') gesture.releaseContext();
  else closeContextSafely(closing);
}

/**
 * Shared ref-counted gesture unlock handle (#6334). Concurrent audio flags share one set of
 * target listeners and one unlocked `AudioContext`, closing it only after the last release.
 */
export function createAudioGestureUnlock(
  where: string,
  enabled = true,
  opts?: CreateAudioGestureUnlockOptions,
): AudioGestureUnlock {
  if (!enabled) return NOOP_AUDIO_GESTURE_UNLOCK;
  const target = opts && opts.target !== undefined ? opts.target : defaultGestureTarget();
  const hub = getOrCreateSharedAudioHub(where, target);
  const state: SharedGestureHandleState = {
    where,
    disposed: false,
    claimed: false,
    released: false,
    listener: null,
  };
  hub.handles.add(state);

  return {
    onUnlock(cb) {
      if (state.disposed || typeof cb !== 'function') return;
      const unlocked = hub.unlocked;
      if (unlocked) safeIgnore(() => cb(unlocked));
      else state.listener = cb;
    },
    takeContext() {
      if (state.disposed || state.claimed || !hub.unlocked) return null;
      state.claimed = true;
      hub.borrowCount += 1;
      return hub.unlocked.ctx;
    },
    releaseContext() {
      if (state.released) return;
      state.released = true;
      if (state.claimed) hub.borrowCount = Math.max(0, hub.borrowCount - 1);
      maybeRetireSharedHub(hub);
    },
    trigger() {
      if (state.disposed) return;
      hub.programmaticDepth += 1;
      try {
        hub.retryHandle.trigger();
      } finally {
        hub.programmaticDepth -= 1;
      }
    },
    dispose() {
      if (state.disposed) return;
      state.disposed = true;
      state.listener = null;
      hub.handles.delete(state);
      maybeRetireSharedHub(hub);
    },
  };
}
