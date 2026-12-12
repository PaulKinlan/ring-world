// ?flags=offline-cache:
// Resilient asset pre-warm (`arcward-assets-v1`, 32 MiB LRU byte-budget, strict same-origin
// allowlist) and debounced (`1.5 s` + `visibilitychange`/`pagehide`) tab-discard spot resume
// (`arcward.resume.v1`) with WCAG 2.2 AA HUD (`Alt+Shift+Q`).
// Cold-boot-diet safe: zero static value imports of heavy workspace packages.
import type { OfflineCacheController } from '../offline-cache/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const OFFLINE_CACHE_FLAG = 'offline-cache';

const flag: FeatureFlag = {
  name: OFFLINE_CACHE_FLAG,
  task: 'offline-cache',
  hub: {
    label: 'Offline Cache',
    milestone: 'other',
    description:
      'Bounded 32 MiB static asset pre-warm cache & instant last-spot session resume (Alt+Shift+Q).',
  },
  turnsOn:
    'Bounded 32 MiB static-asset pre-warm cache (arcward-assets-v1) & tab-discard spot resume toast (Alt+Shift+Q)',
  apply(app) {
    let stopped = false;
    let controller: OfflineCacheController | undefined;

    void import('../offline-cache/boot.ts').then(
      ({ attachOfflineCache }) => {
        if (stopped) return;
        controller = attachOfflineCache(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      }
    };
  },
};

export default flag;
