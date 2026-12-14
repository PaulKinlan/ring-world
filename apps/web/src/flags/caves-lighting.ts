// ?flags=caves-lighting (tasks render-caves-lighting #1312 & web-caves-lighting-flag #1421):
// Lazily wires cave entrance/starwell skylight shafts, SDF skylight probing, guarded Shift+C
// suit-headlamp toggle, and MessagePort delivery into `CavesLightingPass` only when active so
// default `/` pages pay zero bundle bytes, zero CPU cost, and zero GPU cost.
import type { App } from '../app.ts';
import type { CavesLightingBootHandle } from '../caves-lighting/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const CAVES_LIGHTING_FLAG = 'caves-lighting';

const CAVES_LIGHTING_PORT_TOKEN = '__arcwardCavesLightingPort';

const flag: FeatureFlag = {
  name: CAVES_LIGHTING_FLAG,
  defaults: { group: 'living-ring', order: 6 },
  task: 'web-caves-lighting-flag',
  bootPorts: [{ worker: 'render', token: CAVES_LIGHTING_PORT_TOKEN }],
  hub: {
    label: 'Caves Lighting',
    milestone: 'm4-transit-lore-building',
    description: 'Starwell skylight shafts, Caves Depth/Flood HUD & suit headlamp (Shift+C).',
    implies: ['underground-caves'],
  },
  turnsOn:
    'Skylight/starwell shafts, subterranean SDF enclosure lighting, and suit headlamp (Shift+C) inside caves',
  apply(app: App) {
    const renderPort = claimBootPort(app, CAVES_LIGHTING_PORT_TOKEN);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let handle: CavesLightingBootHandle | undefined;

    mountLazyFlag(
      () => import('../caves-lighting/boot.ts'),
      ({ attachCavesLightingBoot }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        handle = attachCavesLightingBoot(app, { renderPort });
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
