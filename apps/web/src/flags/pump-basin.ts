// `?flags=pump-basin` (experimental prototype, #5988, design 55):
// deterministic bounded pumping-station & dry-channel catchment basin repair prototype.
// Bare `/` pays 0 B and 0 CPU until explicitly enabled via URL flag.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import type { PumpBasinHandle } from '../pump-basin/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const PUMP_BASIN_FLAG = 'pump-basin';
const PUMP_BASIN_RENDER_PORT_TOKEN = '__arcwardPumpBasinPort';
const PUMP_BASIN_SIM_PORT_TOKEN = '__arcwardPumpBasinSimPort';
const PUMP_BASIN_BOOT = {
  bootPorts: [
    { worker: 'render', token: PUMP_BASIN_RENDER_PORT_TOKEN },
    { worker: 'sim', token: PUMP_BASIN_SIM_PORT_TOKEN },
  ],
} as const;

const flag: FeatureFlag = {
  name: PUMP_BASIN_FLAG,
  stage: 'experimental',
  ownerIssue: 5988,
  reviewBy: '2027-03-01',
  task: 'feat-5988-ring-repairs-pump-basin',
  turnsOn:
    'Pump basin repair prototype: repairable headworks, rising dry-channel shoreline & wading/swimming basin (#5988)',
  configure: (boot) => configureDeclarativeBoot(PUMP_BASIN_BOOT, boot),
  apply(app: App) {
    const renderPort = claimBootPort(app, PUMP_BASIN_RENDER_PORT_TOKEN);
    const simPort = claimBootPort(app, PUMP_BASIN_SIM_PORT_TOKEN);

    let stopped = false;
    let handle: PumpBasinHandle | undefined;

    void import('../pump-basin/boot.ts')
      .then(({ attachPumpBasin }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          closeBootPortQuietly(simPort);
          return;
        }
        handle = attachPumpBasin(app, { renderPort, simPort });
      })
      .catch((err: unknown) => {
        closeBootPortQuietly(renderPort);
        closeBootPortQuietly(simPort);
        obs.error(err, { source: 'pump-basin-flag' });
      });

    return () => {
      stopped = true;
      if (handle) {
        handle.stop();
        handle = undefined;
      } else {
        closeBootPortQuietly(renderPort);
        closeBootPortQuietly(simPort);
      }
    };
  },
};

export default flag;
