// ?flags=crash-replay (task sim-crash-replay, #181):
// Activates only when `?flags=crash-replay` is set (minimal boot cost and zero storage writes when off).
import { obs } from '@arcward/obs';
import type { CrashReplayController } from '../crash-replay/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'crash-replay',
  task: 'sim-crash-replay',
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
