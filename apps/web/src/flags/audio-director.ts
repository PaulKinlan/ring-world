// ?flags=audio-director (Concept Sweep Lens 3 #1c):
// Lazy-loaded unified AudioDirector + Ring-Seeded Generative Ambient Music Layer +
// AcousticCueBus WCAG directional captions bridge (`Alt+Shift+D` mute toggle).
// Strictly zero eager `@arcward/{audio,light,worldgen,ui,sim}` imports on bare `/`.
import { obs } from '@arcward/obs';
import type { AudioDirectorController } from '../audio-director/types.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag matching `AUDIO_DIRECTOR_FLAG` in `@arcward/audio`. */
export const AUDIO_DIRECTOR_FLAG = 'audio-director';

function safeObsError(err: unknown, source: string): void {
  try {
    obs.error(err, { source });
  } catch {
    // Telemetry errors must never break flag teardown.
  }
}

const flag: FeatureFlag = {
  name: AUDIO_DIRECTOR_FLAG,
  task: 'feat-web-audio-director',
  defaultEnabled: true,
  turnsOn:
    'Unified shared-context AudioDirector, ring-seeded generative ambient music blooms & WCAG AcousticCueBus captions (Alt+Shift+D mute)',
  apply(app) {
    let stopped = false;
    let earlyGesture = false;
    let ctrl: AudioDirectorController | null = null;

    const win = typeof window !== 'undefined' ? window : null;
    const onEarlyGesture = () => {
      earlyGesture = true;
      removeEarlyListeners();
    };
    const removeEarlyListeners = () => {
      try {
        win?.removeEventListener('pointerdown', onEarlyGesture);
      } catch {
        // Ignore teardown errors on synthetic window hosts.
      }
      try {
        win?.removeEventListener('keydown', onEarlyGesture);
      } catch {
        // Ignore teardown errors on synthetic window hosts.
      }
    };

    try {
      win?.addEventListener('pointerdown', onEarlyGesture, { passive: true });
    } catch {
      // Ignore synthetic window host listener errors.
    }
    try {
      win?.addEventListener('keydown', onEarlyGesture, { passive: true });
    } catch {
      // Ignore synthetic window host listener errors.
    }

    void import('../audio-director/boot.ts')
      .then(({ attachAudioDirector }) => {
        removeEarlyListeners();
        if (stopped) return;
        ctrl = attachAudioDirector(app, {
          initialGestureUnlocked: earlyGesture,
        });
      })
      .catch((err: unknown) => {
        removeEarlyListeners();
        if (!stopped) safeObsError(err, 'audio-director-flag');
      });

    return () => {
      if (stopped) return;
      stopped = true;
      removeEarlyListeners();
      const active = ctrl;
      ctrl = null;
      try {
        active?.stop();
      } catch {
        // Isolate teardown errors.
      }
    };
  },
};

export default flag;
