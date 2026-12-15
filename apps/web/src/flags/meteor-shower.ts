// ?flags=meteor-shower (Refs #736):
// Enables upper-atmosphere meteoroid entry streaks & ionized plasma trails in dusk/umbra sky
// behind a lazy import so bare `/` boots incur zero bundle/GPU cost (Alt+Shift+M).
import { obs } from '@arcward/obs';
import type { MeteorShowerController } from '../meteor-shower/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const METEOR_SHOWER_FLAG = 'meteor-shower';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardMeteorShowerPort' }],
} as const;

const flag: FeatureFlag = {
  name: METEOR_SHOWER_FLAG,
  task: 'ui-craft',
  turnsOn:
    'Upper-atmosphere meteoroid entry streaks & plasma trails in dusk/umbra sky (Alt+Shift+M)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardMeteorShowerPort');

    let stopped = false;
    let controller: MeteorShowerController | undefined;

    void import('../meteor-shower/boot.ts')
      .then(({ attachMeteorShower }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachMeteorShower(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.meteor-shower.boot' });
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
