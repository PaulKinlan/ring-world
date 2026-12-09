// ?flags=rim-scanner (#736, #1844):
// Lazy-loaded Forward Topographic Cross-Section & Upward-Curvature Horizon Profiler (`Alt+Shift+I`).
// Zero bytes loaded on bare `/`; zero edits to shared files.
import { obs } from '@arcward/obs';
import type { RimScannerHandle } from '../rim-scanner/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const RIM_SCANNER_FLAG = 'rim-scanner';

const flag: FeatureFlag = {
  name: RIM_SCANNER_FLAG,
  task: 'feat-ring-rim-scanner',
  turnsOn: 'Forward Topographic Cross-Section & Upward-Curvature Horizon Profiler (Alt+Shift+I)',
  apply(app) {
    let stopped = false;
    let handle: RimScannerHandle | undefined;

    void import('../rim-scanner/boot.ts')
      .then(({ attachRimScanner }) => {
        if (stopped) return;
        const mounted = attachRimScanner(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'rim-scanner-flag' });
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
