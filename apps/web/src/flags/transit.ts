// Lazy ?flags=transit feature flag (`web-transit-flag`, #1355):
// Wires under-floor tube & rim-wall transit discovery, compressed 8-22 s ring rides,
// and the dormant Transit Network HUD (KeyZ) only when `?flags=transit` is active so
// default `/` page loads pay zero bundle bytes, zero DOM nodes, and zero CPU cost.
import type { App } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { TransitBootHandle } from '../transit/boot.ts';

export const TRANSIT_FLAG = 'transit';

const flag: FeatureFlag = {
  name: TRANSIT_FLAG,
  task: 'web-transit-flag',
  turnsOn:
    'Under-floor tube & rim-wall transit selector (KeyZ), compressed 8-22 s journeys, and WCAG-safe shadow flicker HUD',
  apply(app: App) {
    if (!app.spec) return undefined;
    let stopped = false;
    let handle: TransitBootHandle | undefined;

    void import('../transit/boot.ts').then(
      ({ attachTransitBoot }) => {
        if (stopped) return;
        handle = attachTransitBoot(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never interrupts game boot.
      },
    );

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
