// ?flags=sky-patrol (docs/tasks/feat-sky-patrol-and-soaring-fauna.md, Refs #736):
// Enables deterministic soaring ring-sky flocks riding thermal updrafts and distant
// Kzinti-inspired sky-patrol traffic with banked sun-glint arcs and `#5106`-compliant
// telemetry HUD (`Shift+Y`). Heavy runtime stays behind a lazy dynamic import so bare `/`
// pays zero bundle bytes and zero CPU cost.
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SkyPatrolController } from '../sky-patrol/types.ts';

export const SKY_PATROL_FLAG = 'sky-patrol';

const flag: FeatureFlag = {
  name: SKY_PATROL_FLAG,
  task: 'feat-sky-patrol-and-soaring-fauna',
  turnsOn:
    'Soaring ring-sky flocks riding thermal updrafts, distant Kzinti sky-patrol traffic & glint telemetry (Shift+Y)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: SkyPatrolController | undefined;

    void import('../sky-patrol/boot.ts').then(
      ({ attachSkyPatrol }) => {
        if (stopped) return;
        controller = attachSkyPatrol(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks game boot.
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
