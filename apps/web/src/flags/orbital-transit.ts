// ?flags=orbital-transit (#736, #2330):
// Lazy-loaded Ringworld Builder Transit & Orbital Station Map HUD (`Alt+Shift+Q`).
// Zero bytes loaded on bare `/`; zero edits to shared files.
import { obs } from '@arcward/obs';
import type { OrbitalTransitHandle } from '../orbital-transit/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const ORBITAL_TRANSIT_FLAG = 'orbital-transit';

const flag: FeatureFlag = {
  name: ORBITAL_TRANSIT_FLAG,
  task: 'feat-ring-orbital-transit-map',
  turnsOn: 'Builder Transit & Orbital Station Map HUD (Alt+Shift+Q)',
  apply(app) {
    let stopped = false;
    let handle: OrbitalTransitHandle | undefined;

    void import('../orbital-transit/boot.ts')
      .then(({ attachOrbitalTransit }) => {
        if (stopped) return;
        const mounted = attachOrbitalTransit(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'orbital-transit-flag' });
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
