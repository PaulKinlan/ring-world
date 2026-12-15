// audio-ambience (docs/tasks/audio-ambience.md): procedural wind, thin-air fade, shelter and
// submersion muffling, and shoreline water ambience in an AudioWorklet behind
// `?flags=audio-ambience`. Starts strictly on the first user gesture (docs/design/31-onboarding.md)
// and leaves default page audio unchanged when the flag is absent.
import type { App } from '../app.ts';
import { createAudioGestureUnlock, getAudioContextCtor } from '../audio/gesture-unlock.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';

export { computeSlabThicknessM } from '../audio/slab.ts';

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors so remaining cleanup always runs.
  }
}

function safeObsError(err: unknown, where: string): void {
  reportLazyImportError(err, where, { where });
}

const flag: FeatureFlag = {
  name: 'audio-ambience',
  task: 'audio-ambience',
  hub: {
    label: 'Audio Ambience',
    milestone: 'm2-craft-audio',
    description: 'Procedural AudioWorklet wind, thin-air fade & shoreline water ambience.',
  },
  defaultEnabled: true,
  turnsOn:
    'procedural AudioWorklet wind, thin-air attenuation, submersion muffling, and shoreline water ambience',
  apply(app: App) {
    if (typeof window === 'undefined' || typeof getAudioContextCtor() !== 'function') {
      return undefined;
    }
    if (
      Array.isArray(app?.flags) &&
      app.flags.includes('audio-soundscape') &&
      app.flags.includes('audio-director')
    ) {
      return undefined;
    }

    let stopped = false;
    let teardown: (() => void) | undefined;
    const gesture = createAudioGestureUnlock('flag.audio-ambience');

    mountLazyFlag(
      () => import('../audio/ambience-boot.ts'),
      ({ attachAudioAmbience }) => {
        if (stopped) return;
        teardown = attachAudioAmbience(app, gesture);
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          if (!stopped) safeObsError(err, 'flag.audio-ambience');
          safeCall(() => gesture.dispose());
        },
      },
    );

    return () => {
      if (stopped) return;
      stopped = true;
      const run = teardown;
      teardown = undefined;
      safeCall(run);
      safeCall(() => gesture.dispose());
    };
  },
};

export default flag;
