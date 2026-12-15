// ?flags=warp-streaks (Refs #736):
// Enables peripheral pulse-drive speed-lines & relativistic boost overdrive star-streaks
// (`WarpStreaksPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import type { WarpStreaksController } from '../warp-streaks/boot.ts';

export const WARP_STREAKS_FLAG = 'warp-streaks';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardWarpStreaksPort' }],
} as const;

const flag: FeatureFlag = {
  name: WARP_STREAKS_FLAG,
  task: 'feat-render-warp-streaks',
  hub: {
    label: 'Warp Streaks',
    milestone: 'other',
    description:
      'Relativistic high-speed flight warp streaks radiating across the sky during boost climbs & chord dives.',
  },
  turnsOn:
    'Pulse-drive peripheral velocity speed-lines & relativistic boost overdrive star-streaks during high-speed flight',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardWarpStreaksPort');

    let stopped = false;
    let controller: WarpStreaksController | undefined;

    void import('../warp-streaks/boot.ts')
      .then(({ attachWarpStreaks }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachWarpStreaks(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.warp-streaks.boot' });
        closeBootPortQuietly(renderPort);
      });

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
