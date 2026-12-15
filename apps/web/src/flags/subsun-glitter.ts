// ?flags=subsun-glitter (M3):
// Enables M3 High-Altitude Ice-Cloud Subsun & Plate-Crystal Mirror Pillar
// (`SubsunGlitterPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import type { SubsunGlitterController } from '../subsun-glitter/boot.ts';

export const SUBSUN_GLITTER_FLAG = 'subsun-glitter';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardSubsunGlitterPort' }],
} as const;

const flag: FeatureFlag = {
  name: SUBSUN_GLITTER_FLAG,
  task: 'feat-render-subsun-glitter',
  turnsOn: 'M3 high-altitude ice-cloud subsun & plate-crystal mirror pillar',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardSubsunGlitterPort');

    let stopped = false;
    let controller: SubsunGlitterController | undefined;

    void import('../subsun-glitter/boot.ts')
      .then(({ attachSubsunGlitter }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachSubsunGlitter(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.subsun-glitter.boot' });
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
