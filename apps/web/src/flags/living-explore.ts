// ?flags=living-explore (Concept Sweep Lens 1 #1, #2822):
// Curated "Living Explore" umbrella preset composing landmarks, Atlas, Survey callouts,
// adaptive HUD scrim, Photo Mode, A11y settings, Flag Hub, living soundscape, brisk
// traversal & ergonomic interaction behind one URL — strictly honoring `no-<flag>` / `-<flag>`
// opt-outs and safely skipping any member flag not yet registered on `main`.
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { LivingExploreController } from '../living-explore/boot.ts';
import {
  applyLivingExploreConfigure,
  discoverSiblingFlags,
  LIVING_EXPLORE_FLAG,
  resolveLivingExplorePlan,
} from '../living-explore/configure.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export { LIVING_EXPLORE_FLAG } from '../living-explore/configure.ts';

const flag: FeatureFlag = {
  name: LIVING_EXPLORE_FLAG,
  task: 'feat-web-living-explore',
  hub: {
    label: 'Living Explore',
    milestone: 'other',
    description:
      'Flagship Living Explore v5 bundle: 30+ zero-HUD optical & living-world spectacles, living weather, Audio Director, Controls Guide & 4 Preset Packs (Alt+Shift+L).',
  },
  turnsOn:
    'Curated Living Explore game bundle (landmarks, Atlas, Survey, Audio, Photo Mode, A11y, Flag Hub, brisk traversal & Explore Modes drawer)',
  configure(opts) {
    return applyLivingExploreConfigure(opts, discoverSiblingFlags());
  },
  apply(app) {
    let stopped = false;
    const stops: Array<() => void> = [];
    let drawer: LivingExploreController | null = null;

    const search =
      typeof globalThis.location?.search === 'string' ? globalThis.location.search : '';
    const requested = new Set<string>(parseFlags(search));
    if (Array.isArray(app?.address?.flags)) {
      for (const f of app.address.flags) requested.add(f);
    }

    mountLazyFlag(
      () =>
        Promise.all([
          import('../skeleton/flags.ts'),
          import('../skeleton/wire.ts'),
          import('../living-explore/boot.ts'),
        ]),
      ([
        { applyFlagsStaggered },
        { resolveSkeletonDefaultFlags },
        { attachLivingExploreDrawer },
      ]) => {
        if (stopped) return;
        const plan = resolveLivingExplorePlan(
          requested,
          discoverSiblingFlags(),
          [],
          new Set(resolveSkeletonDefaultFlags(requested)),
        );
        void applyFlagsStaggered(plan.delegatedWebFlags, app, {
          maxSyncOptIn: 2,
          sliceSize: 2,
          isStopped: () => stopped,
          onStop: (off) => stops.push(off),
          onError: (err, child) =>
            obs.error(err, { kind: 'living-explore.apply', flag: child.name }),
        });
        drawer = attachLivingExploreDrawer(app, plan);
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          obs.error(err, { source: 'living-explore-flag' });
        },
      },
    );

    return () => {
      if (stopped) return;
      stopped = true;
      try {
        drawer?.stop();
      } catch (err) {
        obs.error(err, { kind: 'living-explore.stop' });
      }
      drawer = null;
      for (const off of stops.splice(0).reverse()) {
        try {
          off();
        } catch (err) {
          obs.error(err, { kind: 'living-explore.stop' });
        }
      }
    };
  },
};

export default flag;
