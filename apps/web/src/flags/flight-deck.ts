// ?flags=flight-deck (#736, #1844):
// Lazy-loaded Ringworld Flight & Boost Cockpit Telemetry Deck (`Alt+Shift+F`).
// Zero bytes loaded on bare `/`; zero edits to shared files.
import { obs } from '@arcward/obs';
import type { FlightDeckHandle } from '../flight-deck/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const FLIGHT_DECK_FLAG = 'flight-deck';

const flag: FeatureFlag = {
  name: FLIGHT_DECK_FLAG,
  task: 'feat-flight-telemetry-deck',
  turnsOn: 'Interactive Flight & Boost Cockpit Telemetry Deck (Alt+Shift+F)',
  apply(app) {
    let stopped = false;
    let handle: FlightDeckHandle | undefined;

    void import('../flight-deck/boot.ts')
      .then(({ attachFlightDeck }) => {
        if (stopped) return;
        const mounted = attachFlightDeck(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        handle = mounted;
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'flight-deck-flag' });
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
