// ?flags=first-light (docs/design/31-onboarding.md, Lens 1 #2):
// Activates the reactive first-30s arrival experience behind a lazy dynamic import so bare `/`
// pays zero startup bundle bytes and zero CPU overhead when disabled.

import type { FirstLightController } from '../first-light/boot.ts';
import type { ArrivalTitle } from '../first-light/title.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical feature flag name for the First Light reactive arrival sequence. */
export const FIRST_LIGHT_FLAG = 'first-light';

/** Switching the flag off and on again in one visit is not a second arrival. */
const arrivedApps = new WeakSet<object>();

const flag: FeatureFlag = {
  name: FIRST_LIGHT_FLAG,
  task: 'first-light',
  // The arrival the vision asks for; on by default since 2026-12-11 (decision
  // 2026-12-11-flags-on-as-much-as-possible). `?flags=no-first-light` switches it off.
  defaultEnabled: true,
  turnsOn:
    'Reactive first-30s arrival: the name of the ring over a quiet view, dawn/eclipse timing, scenic arch vista framing, and auto-completing exploration prompt',
  apply(app) {
    // Someone coming home to what they left has had their first light.
    const page = typeof document !== 'undefined' ? document.documentElement : null;
    if (!app.spec || page?.dataset.cameHome !== undefined) return undefined;
    let stopped = false;
    let userActed = arrivedApps.has(app);
    arrivedApps.add(app);
    let controller: FirstLightController | undefined;
    let title: ArrivalTitle | undefined;
    const win = typeof window !== 'undefined' ? window : null;
    const removeInputListeners = () => {
      win?.removeEventListener('keydown', onUserInput);
      win?.removeEventListener('pointerdown', onUserInput);
    };
    const onUserInput = (e: Event) => {
      // The tap that opens the game on a phone is not yet play.
      if ((e.target as Element | null)?.closest?.('.aw-mobile-start')) return;
      userActed = true;
      removeInputListeners();
    };
    if (app.ringReady && win) {
      win.addEventListener('keydown', onUserInput, { passive: true });
      win.addEventListener('pointerdown', onUserInput, { passive: true });
    }

    mountLazyFlag(
      async () => {
        const [mod] = await Promise.all([import('../first-light/boot.ts'), app.ringReady]);
        return mod;
      },
      ({ attachFirstLight, attachArrivalTitle, FIRST_LIGHT_EVENT }) => {
        if (stopped) {
          removeInputListeners();
          return;
        }
        // First, because First Light can start while it attaches.
        title = attachArrivalTitle(app, FIRST_LIGHT_EVENT, () => userActed);
        controller = attachFirstLight(app, {
          skipArrivalFraming: userActed,
          shouldSkipArrivalFraming: () => userActed,
        });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          removeInputListeners();
          // Optional onboarding flag: dynamic load failure never blocks the page.
        },
      },
    );

    return () => {
      stopped = true;
      removeInputListeners();
      title?.stop();
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
