// ?flags=orbital-relays (Refs #1394, Refs #2219):
// Enables the M6 Orbital Relay Constellation, High-Orbit Traffic Lanes & Solar-Mirror Glints
// render pass (`OrbitalRelaysPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import type { OrbitalRelaysController } from '../orbital-relays/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const ORBITAL_RELAYS_FLAG = 'orbital-relays';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardOrbitalRelaysPort' }],
} as const;

const flag: FeatureFlag = {
  name: ORBITAL_RELAYS_FLAG,
  task: 'feat-render-orbital-relays',
  turnsOn: 'M6 Orbital Relay Constellation, high-orbit traffic lanes & solar-mirror glints',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardOrbitalRelaysPort');

    let stopped = false;
    let controller: OrbitalRelaysController | undefined;

    void import('../orbital-relays/boot.ts')
      .then(({ attachOrbitalRelays }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachOrbitalRelays(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.orbital-relays.boot' });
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
