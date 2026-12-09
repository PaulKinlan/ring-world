// Lazy feature flag `?flags=gear` for Wave M5-C Gear Progression & Station Repair (#1472).
// Dynamic import inside `apply(app)` ensures zero extra bytes on bare `/` when off.
import type { FeatureFlag } from '../skeleton/flags.ts';

export const GEAR_WEB_FLAG = 'gear';

const gearFlag: FeatureFlag = {
  name: GEAR_WEB_FLAG,
  task: 'web-gear-flag',
  turnsOn:
    'Survey lenses, pressurized rim suits, shelter beacons & relay repairs (Wave M5-C gear HUD)',
  apply(app) {
    let stopped = false;
    let stopBridge: (() => void) | undefined;

    void import('../gear/index.ts').then(
      ({ startGearBridge }) => {
        if (stopped) return;
        const handle = startGearBridge(app);
        stopBridge = () => handle.stop();
      },
      () => {
        // Non-fatal fallback if dynamic chunk fails to load.
      },
    );

    return () => {
      stopped = true;
      stopBridge?.();
      stopBridge = undefined;
    };
  },
};

export default gearFlag;
