// ?flags=building (task web-building-flag, Wave M4-C, #1382):
// Modular snap-grid building & shelter persistence behind a dynamic `import()` so
// default pages pay zero bundle bytes and zero CPU cost.
import type { BuildingBridgeController } from '../building/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag gating Wave M4-C modular shelter construction. */
export const BUILDING_FLAG = 'building';

const flag: FeatureFlag = {
  name: BUILDING_FLAG,
  task: 'web-building-flag',
  turnsOn:
    'Modular snap-grid shelter construction, enclosed shelter detection, and render sync (Shift+B)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: BuildingBridgeController | undefined;

    void import('../building/boot.ts').then(
      ({ attachBuildingBridge }) => {
        if (stopped) return;
        controller = attachBuildingBridge(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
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
