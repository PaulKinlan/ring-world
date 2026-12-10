// ?flags=coriolis-hops (Refs #173):
// Enables the rotating-frame Coriolis hop physics preview and effective-gravity HUD gauge
// (`Alt+Shift+\` toggle, `Alt+Shift+-` sample hop preview) behind a lazy dynamic import so
// bare `/` startup pays zero bundle bytes and zero CPU cost.
import { obs } from '@arcward/obs';
import type { CoriolisHopsController } from '../coriolis-hops/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CORIOLIS_HOPS_FLAG = 'coriolis-hops';

const flag: FeatureFlag = {
  name: CORIOLIS_HOPS_FLAG,
  task: 'sim-coriolis-hops',
  turnsOn:
    'Coriolis hop physics preview & rotating-frame effective-gravity gauge (Alt+Shift+\\ toggle, Alt+Shift+- hop preview)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: CoriolisHopsController | undefined;

    void import('../coriolis-hops/boot.ts').then(
      ({ attachCoriolisHops }) => {
        if (stopped) return;
        controller = attachCoriolisHops(app);
      },
      (err: unknown) => {
        if (!stopped) {
          obs.error(err, { kind: 'flag.coriolis-hops.load' });
        }
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
