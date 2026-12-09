// ?flags=expedition-loop (Lens 1 #3):
// Lazy-loads the unified Survey -> Lore sighting -> Discoveries -> Traversal highlights
// (Glider / Jump Suit / Flycycle / Personal Ship + Sandbox toggle) loop behind zero default bytes.
import type { ExpeditionController } from '../expedition/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical feature flag name for the unified Expedition Loop HUD & progression tracker. */
export const EXPEDITION_LOOP_FLAG = 'expedition-loop';

const flag: FeatureFlag = {
  name: EXPEDITION_LOOP_FLAG,
  task: 'expedition-loop',
  turnsOn:
    'Unified Survey -> Lore -> Discoveries -> Traversal progression HUD (Glider, Suit, Flycycle, Ship + Sandbox toggle)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: ExpeditionController | undefined;

    void import('../expedition/boot.ts').then(
      ({ attachExpeditionLoop }) => {
        if (stopped) return;
        controller = attachExpeditionLoop(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the page.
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
