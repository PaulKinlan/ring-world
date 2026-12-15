// ?flags=app-atlas-store (task app-atlas-store, #460): persists each ring's atlas locally in
// IndexedDB, sends `loadAtlas` to sim after `setRing`, and saves debounced `atlas` updates
// (every 5 s and on `pagehide`). Heavy module code stays behind a dynamic import while a tiny
// synchronous listener captures any initial `atlas` snapshot arriving mid-import (#576).
import type { AtlasSnapshot } from '@arcward/core';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

const flag: FeatureFlag = {
  name: 'app-atlas-store',
  task: 'app-atlas-store',
  hub: {
    label: 'Atlas IDB Store',
    milestone: 'm6-beyond-ring',
    description: 'Persist each visited ring atlas locally in IndexedDB between sessions.',
  },
  defaultEnabled: true,
  turnsOn: 'Persist each ring atlas locally in IndexedDB between visits',
  apply(app) {
    if (!app.spec || !app.sim) return;
    let stopped = false;
    let detach: (() => void) | undefined;
    const pending = new Map<string, AtlasSnapshot>();
    let offEarly: (() => void) | undefined = app.sim.on('atlas', (msg) => {
      pending.set(msg.snapshot.ringKey, msg.snapshot);
    });
    const releaseEarly = () => {
      offEarly?.();
      offEarly = undefined;
      pending.clear();
    };
    mountLazyFlag(
      async () => {
        const [mod] = await Promise.all([import('../atlas-store/boot.ts'), app.ringReady]);
        return mod;
      },
      ({ attachAtlasStore }) => {
        if (stopped) {
          releaseEarly();
          return;
        }
        const buffered = new Map(pending);
        releaseEarly();
        detach = attachAtlasStore(app, buffered.size > 0 ? { initialSnapshots: buffered } : {});
      },
      {
        isStopped: () => stopped,
        onError: () => {
          releaseEarly();
          // Storage persistence is optional; dynamic load failure never stops the game.
        },
      },
    );
    return () => {
      stopped = true;
      releaseEarly();
      detach?.();
      detach = undefined;
    };
  },
};

export default flag;
