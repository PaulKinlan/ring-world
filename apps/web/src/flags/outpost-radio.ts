// ?flags=outpost-radio (#2330, docs/tasks/feat-ringworld-exploration-pack.md):
// Lazy-loaded 118.0-136.0 MHz relay/beacon receiver & SVG spectrum meter (Alt+Shift+R).
// Zero bytes loaded on bare `/`; zero edits to shared registry files.
import { obs } from '@arcward/obs';
import type { OutpostRadioController } from '../outpost-radio/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const OUTPOST_RADIO_FLAG = 'outpost-radio';

const flag: FeatureFlag = {
  name: OUTPOST_RADIO_FLAG,
  task: 'feat-ringworld-exploration-pack',
  turnsOn:
    'Procedural 118.0–136.0 MHz Ring relay/beacon receiver & SVG spectrum meter (Alt+Shift+R)',
  apply(app) {
    let stopped = false;
    let controller: OutpostRadioController | undefined;

    void import('../outpost-radio/boot.ts')
      .then(({ attachOutpostRadio }) => {
        if (stopped) return;
        const mounted = attachOutpostRadio(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        controller = mounted;
      })
      .catch((err: unknown) => {
        if (!stopped) {
          obs.error(err, { kind: 'flags.outpost-radio.boot' });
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
