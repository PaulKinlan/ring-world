// ?flags=biome-scanner (#2330):
// Lazy-loaded live terrain, climate, biome, and local native species field instrument (Shift+J).
// Zero bytes loaded on bare `/`; zero edits to shared registry files.
import { obs } from '@arcward/obs';
import type { BiomeScannerController } from '../biome-scanner/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const BIOME_SCANNER_FLAG = 'biome-scanner';

const flag: FeatureFlag = {
  name: BIOME_SCANNER_FLAG,
  task: 'feat-biome-scanner',
  turnsOn: 'Live terrain, climate, biome, and local native species field instrument (Shift+J)',
  apply(app) {
    let stopped = false;
    let controller: BiomeScannerController | undefined;

    void import('../biome-scanner/boot.ts')
      .then(({ attachBiomeScanner }) => {
        if (stopped) return;
        const mounted = attachBiomeScanner(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        controller = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { kind: 'flags.biome-scanner.boot' });
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
