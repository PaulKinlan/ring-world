// ?flags=system-space (docs/tasks/web-system-space-flag.md, #1411):
// Enables Wave M6-A/B "Beyond the Ring" rim-wall launch ports, whole-ring reveal orbital view,
// and discovered Universe Star Chart + Builders' Gate jumps behind a dynamic import so default
// pages pay zero bundle bytes and zero runtime cost.
import { obs } from '@arcward/obs';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import type { SystemSpaceController } from '../system-space/boot.ts';

export const SYSTEM_SPACE_FLAG = 'system-space';
const SYSTEM_SPACE_PORT_TOKEN = '__arcwardSystemSpacePort';
const SYSTEM_SPACE_BOOT = {
  bootPorts: [{ worker: 'render', token: SYSTEM_SPACE_PORT_TOKEN }],
} as const;

const flag: FeatureFlag = {
  name: SYSTEM_SPACE_FLAG,
  task: 'web-system-space-flag',
  hub: {
    label: 'System Space',
    milestone: 'm6-beyond-ring',
    description: 'Rim-wall launch ports, star-centered whole-ring reveal & jump chart (Shift+U).',
  },
  turnsOn:
    'Rim-wall launch ports, whole-ring reveal orbital view, and Universe Star Chart (Shift+U)',
  configure: (boot) => configureDeclarativeBoot(SYSTEM_SPACE_BOOT, boot),
  apply(app) {
    if (!app.spec) return undefined;
    const renderPort = claimBootPort(app, SYSTEM_SPACE_PORT_TOKEN);

    let stopped = false;
    let controller: SystemSpaceController | undefined;

    void import('../system-space/boot.ts').then(
      ({ attachSystemSpace }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachSystemSpace(app, { renderPort });
      },
      (err: unknown) => {
        closeBootPortQuietly(renderPort);
        obs.error(err, { source: 'system-space-flag' });
      },
    );

    return () => {
      stopped = true;
      if (!controller) closeBootPortQuietly(renderPort);
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
