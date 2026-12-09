// ?flags=system-space (docs/tasks/web-system-space-flag.md, #1411):
// Enables Wave M6-A/B "Beyond the Ring" rim-wall launch ports, whole-ring reveal orbital view,
// and discovered Universe Star Chart + Builders' Gate jumps behind a dynamic import so default
// pages pay zero bundle bytes and zero runtime cost.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SystemSpaceController } from '../system-space/boot.ts';

export const SYSTEM_SPACE_FLAG = 'system-space';

const flag: FeatureFlag = {
  name: SYSTEM_SPACE_FLAG,
  task: 'web-system-space-flag',
  turnsOn:
    'Rim-wall launch ports, whole-ring reveal orbital view, and Universe Star Chart (Shift+U)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: SystemSpaceController | undefined;

    void import('../system-space/boot.ts').then(
      ({ attachSystemSpace }) => {
        if (stopped) return;
        controller = attachSystemSpace(app);
      },
      (err: unknown) => {
        obs.error(err, { source: 'system-space-flag' });
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
