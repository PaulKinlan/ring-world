// Lazy feature flag `?flags=gear` for Wave M5-C Gear Progression, Survey Lens Visor & Station Repair (#1472, #1808).
// Dynamic import inside `apply(app)` ensures zero extra bytes on bare `/` when off.
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const GEAR_WEB_FLAG = 'gear';
const GEAR_PORT_FLAG = '__arcwardGearPort';
const GEAR_BOOT = {
  bootPorts: [{ worker: 'render', token: GEAR_PORT_FLAG }],
} as const;

const gearFlag: FeatureFlag = {
  name: GEAR_WEB_FLAG,
  task: 'web-gear-flag',
  hub: {
    label: 'Field Gear',
    milestone: 'm5-survival-inventory',
    description:
      'Opt-in Field Gear kit, Survey Lens Visor (Shift+V), beacon (G) & relay (H) (Shift+G).',
  },
  turnsOn:
    'Survey lenses (Shift+V), pressurized rim suits, shelter beacons & relay repairs (Wave M5-C gear HUD)',
  configure: (boot) => configureDeclarativeBoot(GEAR_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, GEAR_PORT_FLAG);

    let stopped = false;
    let stopBridge: (() => void) | undefined;

    void import('../gear/index.ts').then(
      ({ startGearBridge }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        const handle = startGearBridge(app, { renderPort });
        stopBridge = () => handle.stop();
      },
      () => {
        closeBootPortQuietly(renderPort);
        // Non-fatal fallback if dynamic chunk fails to load.
      },
    );

    return () => {
      stopped = true;
      if (!stopBridge) closeBootPortQuietly(renderPort);
      stopBridge?.();
      stopBridge = undefined;
    };
  },
};

export default gearFlag;
