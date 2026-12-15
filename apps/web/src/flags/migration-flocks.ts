// ?flags=migration-flocks (Refs #2219):
// Enables M3 Seasonal Sky-Migration V-Formations & High-Altitude Thermal Flocks
// (`MigrationFlocksPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import type { MigrationFlocksController } from '../migration-flocks/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const MIGRATION_FLOCKS_FLAG = 'migration-flocks';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardMigrationFlocksPort' }],
} as const;

const flag: FeatureFlag = {
  name: MIGRATION_FLOCKS_FLAG,
  task: 'feat-render-migration-flocks',
  turnsOn: 'M3 seasonal sky-migration V-formations & high-altitude thermal flocks',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardMigrationFlocksPort');

    let stopped = false;
    let controller: MigrationFlocksController | undefined;

    void import('../migration-flocks/boot.ts')
      .then(({ attachMigrationFlocks }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachMigrationFlocks(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.migration-flocks.boot' });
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
