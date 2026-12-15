// ?flags=rim-lightning (Refs #2331):
// Enables rimwall atmospheric sheet-lightning & calm squall swells and the Alt+Shift+E pill HUD
// behind a lazy import (0 bundle/GPU cost on bare /). Strict WCAG 2.3.1 pulse <= 0.22 Hz.
import { obs } from '@arcward/obs';
import type { RimLightningController } from '../rim-lightning/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const RIM_LIGHTNING_FLAG = 'rim-lightning';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardRimLightningPort' }],
} as const;

const flag: FeatureFlag = {
  name: RIM_LIGHTNING_FLAG,
  task: 'render-sky',
  turnsOn:
    'Rimwall atmospheric sheet-lightning & calm storm swells behind WCAG 2.3.1 rate ceiling (Alt+Shift+E)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardRimLightningPort');

    let stopped = false;
    let controller: RimLightningController | undefined;

    void import('../rim-lightning/boot.ts')
      .then(({ attachRimLightning }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachRimLightning(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.rim-lightning.boot' });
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
