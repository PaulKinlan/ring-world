// ?flags=flight-deck (#736, #1844):
// Lazy-loaded Ringworld Flight & Boost Cockpit Telemetry Deck (`Alt+Shift+F`).
// Zero bytes loaded on foot (`walk`); activates automatically on craft/flight entry.
import { standbyFlagUntilCraftOrFlight } from '../craft/companion-suite.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const FLIGHT_DECK_FLAG = 'flight-deck';

const flag: FeatureFlag = {
  name: FLIGHT_DECK_FLAG,
  task: 'feat-flight-telemetry-deck',
  turnsOn: 'Interactive Flight & Boost Cockpit Telemetry Deck (Alt+Shift+F)',
  apply(app) {
    return standbyFlagUntilCraftOrFlight(app, 'flight-deck', {
      async loadAndAttach({ doc, win, isStopped }) {
        const { attachFlightDeck } = await import('../flight-deck/boot.ts');
        if (isStopped()) return null;
        const handle = attachFlightDeck(app, {
          ...(doc ? { doc } : {}),
          ...(win ? { win } : {}),
        });
        return {
          setVisible(visible) {
            if (handle.ui.isVisible() !== visible) handle.toggle(visible);
          },
          stop() {
            handle.stop();
          },
        };
      },
    });
  },
};

export default flag;
