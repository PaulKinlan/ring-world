// Synchronous Safari-safe AudioContext gesture unlock helper shared by lazy audio flags.
// Captures the first pointerdown/keydown synchronously so `new AudioContext()` and `resume()`
// always execute inside the user activation turn even while the flag's boot chunk loads lazily.
import { obs } from '@arcward/obs';

export interface UnlockedAudioGesture {
  readonly ctx: AudioContext;
  readonly resumePromise: Promise<void>;
}

export interface AudioGestureUnlock {
  /** Registers a consumer called synchronously on gesture (or immediately if already unlocked). */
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

export function createAudioGestureUnlock(where: string, enabled = true): AudioGestureUnlock {
  let disposed = false;
  let triggered = false;
  let unlocked: UnlockedAudioGesture | null = null;
  let claimed = false;
  let listener: ((unlocked: UnlockedAudioGesture) => void) | null = null;

  const removeListeners = () => {
    if (typeof window === 'undefined') return;
    try {
      window.removeEventListener('pointerdown', onGesture);
    } catch {
      // Ignore host listener removal errors.
    }
    try {
      window.removeEventListener('keydown', onGesture);
    } catch {
      // Ignore host listener removal errors.
    }
  };

  const onGesture = () => {
    if (disposed || triggered) return;
    const AudioContextCtor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
    if (typeof AudioContextCtor !== 'function') return;
    triggered = true;
    removeListeners();
    let audioCtx: AudioContext;
    try {
      audioCtx = new AudioContextCtor();
    } catch (err: unknown) {
      safeObsError(err, where);
      return;
    }
    let resumePromise: Promise<void>;
    try {
      resumePromise = Promise.resolve(audioCtx.resume()).catch(() => {});
    } catch {
      resumePromise = Promise.resolve();
    }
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
  };

  if (enabled && typeof window !== 'undefined') {
    try {
      window.addEventListener('pointerdown', onGesture, { passive: true });
    } catch {
      // Ignore host listener attach errors.
    }
    try {
      window.addEventListener('keydown', onGesture, { passive: true });
    } catch {
      // Ignore host listener attach errors.
    }
  }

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
      removeListeners();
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
