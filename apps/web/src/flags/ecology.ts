// ?flags=ecology (follow-up integration for `worldgen-ecology-grid`, #537 / #1261):
// Activates the whole-ring coarse ecology simulation and lazy-loads the collapsible
// Ecological Field Readout HUD (Shift+E) so default page startup pays zero bundle bytes
// and zero CPU cost.
import type { EcologyHudController } from '../ecology/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical flag name matching `ECOLOGY_FLAG` in `@arcward/worldgen`. */
export const ECOLOGY_FLAG = 'ecology';

const flag: FeatureFlag = {
  name: ECOLOGY_FLAG,
  task: 'worldgen-ecology-grid',
  turnsOn: 'Whole-ring seasonal ecology simulation and Ecological Field Readout HUD (Shift+E)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: EcologyHudController | undefined;

    void import('../ecology/boot.ts').then(
      ({ attachEcologyHud }) => {
        if (stopped) return;
        controller = attachEcologyHud(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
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
