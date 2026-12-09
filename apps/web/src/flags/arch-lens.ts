// ?flags=arch-lens (issue #736):
// Lazily loads the Ringworld Arch Astronomy Lens HUD (Shift+X) behind a dynamic import so
// bare `/` startup pays zero extra bundle bytes and zero CPU cost.

import type { ArchLensController } from '../arch-lens/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical `?flags=` token for the Ringworld Arch Astronomy Lens. */
export const ARCH_LENS_FLAG = 'arch-lens';

const flag: FeatureFlag = {
  name: ARCH_LENS_FLAG,
  task: 'feat-ring-arch-astronomy-lens',
  turnsOn:
    'Live Ringworld Arch Astronomy Lens (arch width, spin gravity, Coriolis, horizon & scale height, Shift+X)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: ArchLensController | undefined;

    void import('../arch-lens/boot.ts')
      .then(({ attachArchLens }) => {
        if (stopped) return;
        controller = attachArchLens(app);
      })
      .catch(() => {
        // Optional feature flag: dynamic load failure never blocks the game.
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
