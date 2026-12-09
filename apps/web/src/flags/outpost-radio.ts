// ?flags=outpost-radio (issue #736, #1844):
// Lazily loads the Ringworld Outpost Radio & Transponder Receiver (Alt+Shift+O) behind a
// dynamic import so bare `/` boots incur zero extra bundle bytes and zero CPU overhead.

import { obs } from '@arcward/obs';
import type { OutpostRadioController } from '../outpost-radio/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical `?flags=` token for the Ringworld Outpost Radio & Transponder Receiver. */
export const OUTPOST_RADIO_FLAG = 'outpost-radio';

const flag: FeatureFlag = {
  name: OUTPOST_RADIO_FLAG,
  task: 'feat-ring-outpost-radio',
  turnsOn:
    'Ringworld Outpost Radio & Transponder Receiver (relay/buoy scan, spectrum meter, signal log, Alt+Shift+O)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: OutpostRadioController | undefined;

    void import('../outpost-radio/boot.ts')
      .then(({ attachOutpostRadio }) => {
        if (stopped) return;
        controller = attachOutpostRadio(app);
      })
      .catch((err) => {
        try {
          obs.error(err, { kind: 'outpost_radio.load' });
        } catch {
          // Isolate telemetry errors during flag load failure.
        }
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
