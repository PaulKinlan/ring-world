// ?flags=shared-edits (Multiplayer Phase-3 Shared World Digging & Building Bridge):
// Lazy-loaded optimistic local delta overlay + server ack/rollback + WCAG 2.2 AA HUD pill
// (`Alt+Shift+X`), enforcing strict zero-network silence on `/r/` untouched worlds.
// Zero eager `@arcward/{audio,light,worldgen,ui,sim,render,terrain}` imports on bare `/`.
import { obs } from '@arcward/obs';
import type { SharedEditsController } from '../shared-edits/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag enabling Phase-3 shared-world digging/building sync (`?flags=shared-edits`). */
export const SHARED_EDITS_FLAG = 'shared-edits';

const flag: FeatureFlag = {
  name: SHARED_EDITS_FLAG,
  task: 'feat-web-shared-edits',
  defaultEnabled: true,
  turnsOn:
    'Phase-3 shared-world digging & building optimistic delta sync, server rollback & AI edit filter (Alt+Shift+X, /w/ only)',
  apply(app) {
    let stopped = false;
    let ctrl: SharedEditsController | null = null;

    void import('../shared-edits/boot.ts')
      .then(({ attachSharedEdits }) => {
        if (stopped) return;
        ctrl = attachSharedEdits(app);
      })
      .catch((err: unknown) => {
        if (!stopped) obs.error(err, { source: 'shared-edits-flag' });
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
