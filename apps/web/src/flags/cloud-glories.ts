// ?flags=cloud-glories (Refs #2219):
// Enables M3 High-Altitude Pilot's Glory & Anti-Solar Cloud-Top Fogbow
// (`CloudGloriesPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import type { CloudGloriesController } from '../cloud-glories/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const CLOUD_GLORIES_FLAG = 'cloud-glories';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardCloudGloriesPort' }],
} as const;

const flag: FeatureFlag = {
  name: CLOUD_GLORIES_FLAG,
  task: 'feat-render-cloud-glories',
  turnsOn: "M3 high-altitude Pilot's Glory & anti-solar cloud-top fogbow",
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardCloudGloriesPort');

    let stopped = false;
    let controller: CloudGloriesController | undefined;

    void import('../cloud-glories/boot.ts')
      .then(({ attachCloudGlories }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachCloudGlories(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.cloud-glories.boot' });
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
