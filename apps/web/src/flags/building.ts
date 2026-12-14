// ?flags=building (task web-building-flag, Wave M4-C, #1382, render bridge #1717):
// Modular snap-grid building & shelter persistence plus zero-`@arcward/core` MessagePort
// bridge streaming placed parts into WebGPU `BuildingPass` behind a dynamic `import()`.
import type { App } from '../app.ts';
import type { BuildingBridgeController } from '../building/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical query flag gating Wave M4-C modular shelter construction. */
export const BUILDING_FLAG = 'building';

const BUILDING_PORT_TOKEN = '__arcwardBuildingRenderPort';

const flag: FeatureFlag = {
  name: BUILDING_FLAG,
  defaults: { group: 'world-objects', order: 7 },
  task: 'web-building-flag',
  bootPorts: [{ worker: 'render', token: BUILDING_PORT_TOKEN }],
  hub: {
    label: 'Building',
    milestone: 'm4-transit-lore-building',
    description: '5-part modular snap-grid shelter construction & weather enclosure (Shift+B).',
  },
  turnsOn:
    'Modular snap-grid shelter construction, enclosed shelter detection, and live GPU BuildingPass sync (Shift+B)',
  apply(app: App) {
    const renderPort = claimBootPort(app, BUILDING_PORT_TOKEN);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let controller: BuildingBridgeController | undefined;

    mountLazyFlag(
      () => import('../building/boot.ts'),
      ({ attachBuildingBridge }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachBuildingBridge(app, { renderPort });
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
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closeBootPortQuietly(renderPort);
      }
    };
  },
};

export default flag;
