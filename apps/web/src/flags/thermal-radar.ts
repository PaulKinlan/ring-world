// ?flags=thermal-radar (Refs #331, #736):
// Enables the collapsible Canvas 2D Flight Thermal & Weather Radar scope (`Shift+T`),
// combining `@arcward/sim` thermal columns, `@arcward/worldgen` weather/precipitation cells,
// and `@arcward/light` shadow-square/terminator bands behind a lazy dynamic import so bare `/`
// pays zero bundle bytes and zero CPU cost.
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { ThermalRadarController } from '../thermal-radar/boot.ts';
import { THERMAL_RADAR_FLAG } from '../thermal-radar/model.ts';

export { THERMAL_RADAR_FLAG };

const flag: FeatureFlag = {
  name: THERMAL_RADAR_FLAG,
  task: 'feat-flight-thermal-and-weather-radar',
  turnsOn:
    'Flight thermal & weather radar scope (2/8/25 km zoom rings, storm cells, terminator lift, Shift+T)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: ThermalRadarController | undefined;

    void import('../thermal-radar/boot.ts').then(
      ({ attachThermalRadar }) => {
        if (stopped) return;
        controller = attachThermalRadar(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks game boot.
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
