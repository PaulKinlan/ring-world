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

export function createAudioGestureUnlock(where: string, enabled = true): AudioGestureUnlock {
  let disposed = false;
  let triggered = false;
  let unlocked: UnlockedAudioGesture | null = null;
  let claimed = false;
  let listener: ((unlocked: UnlockedAudioGesture) => void) | null = null;

  const removeListeners = () => {
    if (typeof window === 'undefined') return;
    window.removeEventListener('pointerdown', onGesture);
    window.removeEventListener('keydown', onGesture);
  };

  const onGesture = () => {
    if (disposed || triggered || typeof AudioContext === 'undefined') return;
    triggered = true;
    removeListeners();
    let audioCtx: AudioContext;
    try {
      audioCtx = new AudioContext();
    } catch (err: unknown) {
      obs.error(err, { where });
      return;
    }
    const resumePromise = audioCtx.resume().catch(() => {});
    unlocked = { ctx: audioCtx, resumePromise };
    const cb = listener;
    if (cb) {
      listener = null;
      cb(unlocked);
    }
  };

  if (enabled && typeof window !== 'undefined') {
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });
  }

  return {
    onUnlock(cb) {
      if (disposed) return;
      if (unlocked) {
        cb(unlocked);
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
        void unlocked.ctx.close().catch(() => {});
      }
    },
  };
}
