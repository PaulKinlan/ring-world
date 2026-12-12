// ?flags=ring-atlas (Arcward World Atlas & Bookmark Warp Launcher):
// Lazy-loaded Featured Worlds gallery (Ringworld, O'Neill Option A & B, Deep Cylinder, Living Explore,
// Shared /w/) + personal waypoint bookmarks (`arcward.atlas.v1`, max 50, JSON export/import)
// behind a WCAG 2.2 AA zero-`innerHTML` `<dialog>` (`Alt+Shift+Z`).
// Strictly zero eager `@arcward/{audio,light,worldgen,ui,sim,render,terrain}` imports on bare `/`.
import { obs } from '@arcward/obs';
import type { RingAtlasController } from '../ring-atlas/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical query flag enabling the Arcward World Atlas & Bookmark Warp Launcher. */
export const RING_ATLAS_FLAG = 'ring-atlas';

const flag: FeatureFlag = {
  name: RING_ATLAS_FLAG,
  task: 'feat-web-ring-atlas',
  hub: {
    label: 'Ring Atlas',
    milestone: 'other',
    description:
      'Ring Atlas v3: visual landmark search/filter, Option B 3+3 sector overlay, bookmarks & 1-click Copy Pin Link (Alt+Shift+Z).',
  },
  defaultEnabled: true,
  turnsOn:
    "Arcward World Atlas Featured Worlds launcher (Ringworld, O'Neill Option A/B, Deep Cylinder, Shared /w/) & personal waypoint bookmarks (Alt+Shift+Z)",
  apply(app) {
    let stopped = false;
    let ctrl: RingAtlasController | null = null;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(RING_ATLAS_FLAG);

    mountLazyFlag(
      () => import('../ring-atlas/boot.ts'),
      ({ attachRingAtlas }) => {
        if (stopped) return;
        ctrl = attachRingAtlas(app, { mountTrigger: explicit });
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          if (!stopped) obs.error(err, { source: 'ring-atlas-flag' });
        },
      },
    );

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
