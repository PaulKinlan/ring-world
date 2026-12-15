// ?flags=rim-wall-plumes (Refs #2219):
// Enables M4/M6 Rim-Wall Orographic Condensation Plumes & End-Cap Vapor Cascades
// (`RimWallPlumesPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import type { RimWallPlumesController } from '../rim-wall-plumes/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const RIM_WALL_PLUMES_FLAG = 'rim-wall-plumes';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardRimWallPlumesPort' }],
} as const;

const flag: FeatureFlag = {
  name: RIM_WALL_PLUMES_FLAG,
  task: 'feat-render-rim-wall-plumes',
  turnsOn: 'M4/M6 rim-wall orographic condensation plumes & end-cap vapor cascades',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardRimWallPlumesPort');

    let stopped = false;
    let controller: RimWallPlumesController | undefined;

    void import('../rim-wall-plumes/boot.ts')
      .then(({ attachRimWallPlumes }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachRimWallPlumes(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.rim-wall-plumes.boot' });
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
