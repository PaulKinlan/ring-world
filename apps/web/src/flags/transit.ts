// Lazy ?flags=transit feature flag (`web-transit-flag`, #1355):
// Wires under-floor tube & rim-wall transit discovery, compressed 8-22 s ring rides,
// GPU ride speed-line MessagePort bridge, and the dormant Transit Network HUD (KeyZ) only when
// `?flags=transit` is active so default `/` page loads pay zero bundle/DOM/CPU/GPU cost.
import type { App } from '../app.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { TransitBootHandle } from '../transit/boot.ts';

export const TRANSIT_FLAG = 'transit';

const TRANSIT_PORT_TOKEN = '__arcwardTransitRidePort';

const flag: FeatureFlag = {
  name: TRANSIT_FLAG,
  defaults: { group: 'world-objects', order: 6 },
  task: 'web-transit-flag',
  bootPorts: [{ worker: 'render', token: TRANSIT_PORT_TOKEN }],
  hub: {
    label: 'Transit',
    milestone: 'm4-transit-lore-building',
    description: 'Rim express tubes, maglev AudioWorklet hum, station chimes & HUD (KeyZ).',
  },
  turnsOn:
    'Under-floor tube & rim-wall transit selector (KeyZ), compressed 8-22 s journeys, and WCAG-safe shadow flicker HUD',
  apply(app: App) {
    const renderPort = claimBootPort(app, TRANSIT_PORT_TOKEN);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let handle: TransitBootHandle | undefined;

    mountLazyFlag(
      () => import('../transit/boot.ts'),
      ({ attachTransitBoot }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        handle = attachTransitBoot(app, { renderPort, progressiveTrunkScan: true });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
        },
      },
    );

    return () => {
      stopped = true;
      if (handle) {
        handle.stop();
        handle = undefined;
      } else {
        closeBootPortQuietly(renderPort);
      }
    };
  },
};

export default flag;
