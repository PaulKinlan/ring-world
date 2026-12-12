// ?flags=crash-replay (task sim-crash-replay, #181):
// Default-on (Wave 5 core; opt out via `?flags=no-crash-replay`). Lazy-loads deterministic
// input-ring replay capture with zero DOM and zero storage writes unless triggered.
import { obs } from '@arcward/obs';
import type { CrashReplayController } from '../crash-replay/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'crash-replay',
  task: 'sim-crash-replay',
  hub: {
    label: 'Crash Replay',
    milestone: 'm6-beyond-ring',
    description: 'Deterministic 30s quantized input-ring crash capture (Shift+Alt+R).',
  },
  defaultEnabled: true,
  turnsOn:
    'Deterministic 30-second quantized input-ring crash replay capture (dev/preview attachment + Shift+Alt+R local copy)',
  apply(app) {
    let stopped = false;
    let ctrl: CrashReplayController | undefined;

    void import('../crash-replay/boot.ts')
      .then(({ attachCrashReplay }) => {
        if (stopped) return;
        ctrl = attachCrashReplay(app);
      })
      .catch((err: unknown) => {
        if (!stopped) obs.error(err, { kind: 'flag.apply', flag: 'crash-replay' });
      });

    return () => {
      if (stopped) return;
      stopped = true;
      ctrl?.stop();
      ctrl = undefined;
    };
  },
};

export default flag;
