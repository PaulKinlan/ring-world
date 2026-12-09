// ?flags=biome-scanner (task feat-ring-biome-field-scanner):
// Lazy-loaded Ringworld Geological, Climate & Hydrology Field Visor (Shift+J). Off on bare `/`.
import { obs } from '@arcward/obs';
import type { BiomeScannerController } from '../biome-scanner/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const BIOME_SCANNER_FLAG = 'biome-scanner';

const flag: FeatureFlag = {
  name: BIOME_SCANNER_FLAG,
  task: 'feat-ring-biome-field-scanner',
  turnsOn:
    'Geological, climate, hydrology & solar-exposure Field Analysis Visor with sector survey log (Shift+J)',
  apply(app) {
    let stopped = false;
    let ctrl: BiomeScannerController | null = null;
    void import('../biome-scanner/boot.ts')
      .then(({ attachBiomeScanner }) => {
        if (stopped) return;
        ctrl = attachBiomeScanner(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'biome-scanner-flag' });
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
