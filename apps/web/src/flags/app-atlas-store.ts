// ?flags=app-atlas-store (task app-atlas-store, #460): persists each ring's atlas locally in
// IndexedDB, sends `loadAtlas` to sim after `setRing`, and saves debounced `atlas` updates
// (every 5 s and on `pagehide`). Heavy module code stays behind a dynamic import.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'app-atlas-store',
  task: 'app-atlas-store',
  turnsOn: 'Persist each ring atlas locally in IndexedDB between visits',
  apply(app) {
    let stopped = false;
    let detach: (() => void) | undefined;
    void import('../atlas-store/boot.ts').then(
      ({ attachAtlasStore }) => {
        if (stopped) return;
        detach = attachAtlasStore(app);
      },
      () => {
        // Storage persistence is optional; dynamic load failure never stops the game.
      },
    );
    return () => {
      stopped = true;
      detach?.();
      detach = undefined;
    };
  },
};

export default flag;
