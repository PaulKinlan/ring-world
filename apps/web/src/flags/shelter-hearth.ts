// ?flags=shelter-hearth (M5):
// Enables M5 Warm Shelter Hearth Embers, Rising Smoke Plumes & Night-Shelter Beacon Glow
// (`ShelterHearthPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import type { ShelterHearthController } from '../shelter-hearth/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const SHELTER_HEARTH_FLAG = 'shelter-hearth';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardShelterHearthPort' }],
} as const;

const flag: FeatureFlag = {
  name: SHELTER_HEARTH_FLAG,
  task: 'feat-render-shelter-hearth',
  turnsOn: 'M5 warm shelter hearth embers, rising smoke plumes & night-shelter beacon glow',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardShelterHearthPort');

    let stopped = false;
    let controller: ShelterHearthController | undefined;

    void import('../shelter-hearth/boot.ts')
      .then(({ attachShelterHearth }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachShelterHearth(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.shelter-hearth.boot' });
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
