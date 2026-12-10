// ?flags=ring-codex (#2330):
// Lazy-loaded offline encyclopedic field guide indexing ring classes, physical scales, and
// discovered landmarks (Alt+Shift+[). Zero bytes loaded on bare `/`.
import { obs } from '@arcward/obs';
import type { RingCodexController } from '../ring-codex/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const RING_CODEX_FLAG = 'ring-codex';

const flag: FeatureFlag = {
  name: RING_CODEX_FLAG,
  task: 'feat-ring-codex',
  turnsOn:
    'Offline encyclopedic field guide for ring classes, physical scales, and discovered landmarks (Alt+Shift+[)',
  apply(app) {
    let stopped = false;
    let controller: RingCodexController | undefined;

    void import('../ring-codex/boot.ts')
      .then(({ attachRingCodex }) => {
        if (stopped) return;
        const mounted = attachRingCodex(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        controller = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { kind: 'flags.ring-codex.boot' });
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
