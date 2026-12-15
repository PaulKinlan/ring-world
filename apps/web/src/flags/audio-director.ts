// ?flags=audio-director (Concept Sweep Lens 3 #1c):
// Lazy-loaded unified AudioDirector + Ring-Seeded Generative Ambient Music Layer +
// AcousticCueBus WCAG directional captions bridge (`Alt+Shift+D` mute toggle).
// Strictly zero eager `@arcward/{audio,light,worldgen,ui,sim}` imports on bare `/`.
import { AUDIO_UNLOCK_GESTURE_EVENTS } from '../audio/gesture-unlock.ts';
import type { AudioDirectorController } from '../audio-director/types.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';

/** Canonical query flag matching `AUDIO_DIRECTOR_FLAG` in `@arcward/audio`. */
export const AUDIO_DIRECTOR_FLAG = 'audio-director';

/** Attribute published on `document.documentElement` while `audio-director` is active (#6305). */
export const AUDIO_DIRECTOR_ACTIVE_ATTR = 'data-arcward-audio-director';

const AUDIO_DIRECTOR_STATUS_EVENT_NAME = 'arcward:audio-director-status';
let activeDirectorCount = 0;

function publishDirectorState(active: boolean): void {
  if (typeof document === 'undefined') return;
  try {
    if (active) {
      document.documentElement?.setAttribute?.(AUDIO_DIRECTOR_ACTIVE_ATTR, 'on');
    } else {
      document.documentElement?.removeAttribute?.(AUDIO_DIRECTOR_ACTIVE_ATTR);
      if (typeof CustomEvent === 'function') {
        document.dispatchEvent?.(
          new CustomEvent(AUDIO_DIRECTOR_STATUS_EVENT_NAME, { detail: { active: false } }),
        );
      }
    }
  } catch {
    // Ignore restricted/partial document environments cleanly.
  }
}

function safeObsError(err: unknown, source: string): void {
  reportLazyImportError(err, source);
}

const flag: FeatureFlag = {
  name: AUDIO_DIRECTOR_FLAG,
  task: 'feat-web-audio-director',
  hub: {
    label: 'Audio Director',
    milestone: 'other',
    description:
      'Adaptive soundscape director mixing biome, altitude, storm & habitat acoustics with WCAG captions (Alt+Shift+D).',
  },
  defaultEnabled: true,
  turnsOn:
    'Unified shared-context AudioDirector, ring-seeded generative ambient music blooms & WCAG AcousticCueBus captions (Alt+Shift+D mute)',
  apply(app) {
    let stopped = false;
    let earlyGesture = false;
    let ctrl: AudioDirectorController | null = null;
    activeDirectorCount += 1;
    publishDirectorState(true);

    const win = typeof window !== 'undefined' ? window : null;
    const onEarlyGesture = () => {
      earlyGesture = true;
      removeEarlyListeners();
    };
    const removeEarlyListeners = () => {
      for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
        try {
          win?.removeEventListener(type, onEarlyGesture);
        } catch {
          // Ignore teardown errors on synthetic window hosts.
        }
      }
    };

    for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
      try {
        win?.addEventListener(type, onEarlyGesture, { passive: true });
      } catch {
        // Ignore synthetic window host listener errors.
      }
    }

    mountLazyFlag(
      () => import('../audio-director/boot.ts'),
      ({ attachAudioDirector }) => {
        removeEarlyListeners();
        if (stopped) return;
        ctrl = attachAudioDirector(app, {
          initialGestureUnlocked: earlyGesture,
        });
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          removeEarlyListeners();
          if (!stopped) safeObsError(err, 'audio-director-flag');
        },
      },
    );

    return () => {
      if (stopped) return;
      stopped = true;
      activeDirectorCount = Math.max(0, activeDirectorCount - 1);
      removeEarlyListeners();
      const active = ctrl;
      ctrl = null;
      try {
        active?.stop();
      } catch {
        // Isolate teardown errors.
      }
      if (activeDirectorCount === 0) {
        publishDirectorState(false);
      }
    };
  },
};

export default flag;
