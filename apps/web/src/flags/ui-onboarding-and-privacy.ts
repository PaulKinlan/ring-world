// ?flags=ui-onboarding-and-privacy: mounts @arcward/ui (including first-run telemetry
// notice, contextual onboarding hints, and survey reticle) over the walking skeleton.
// Keeps heavy runtime dependencies (`@arcward/ui`, `@arcward/light`, `@arcward/ringspec`,
// `perf-profiler/*`, `hud/*`, `integration/*`, `share/api`) behind a lazy `import()` into
// `../ui/onboarding-boot.ts` so the cold-boot static entry chunk stays lean (Refs #4765).
import type { AppOptions } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { apply, preloadOnboardingUi } from './ui-onboarding-and-privacy/mount.ts';
import { configureArrival } from './ui-onboarding-and-privacy/navigation.ts';

export { buildNavigationUrl, FRESH_NAV_KEY } from './ui-onboarding-and-privacy/navigation.ts';
export {
  FOUR_TIER_QUALITY_FLAG,
  fourTierQualityUiBridge,
} from './ui-onboarding-and-privacy/quality.ts';
export {
  UI_MAX_SPEED_LOG10,
  UI_MIN_SPEED_LOG10,
  UI_NOTCHES_PER_DECADE,
} from './ui-onboarding-and-privacy/speed.ts';

function configure(opts: AppOptions): (() => void) | undefined {
  configureArrival(opts);
  const hasWebGPU = opts.hasWebGPU ?? (typeof navigator !== 'undefined' && 'gpu' in navigator);
  if (!hasWebGPU || typeof document === 'undefined') return undefined;
  let canceled = false;
  queueMicrotask(() => {
    if (canceled) return;
    void preloadOnboardingUi().catch(() => {
      // Errors are retried and reported through `apply()` if the flag mounts.
    });
  });
  return () => {
    canceled = true;
  };
}

const flag: FeatureFlag = {
  name: 'ui-onboarding-and-privacy',
  defaults: { group: 'core', order: 0 },
  task: 'ui-onboarding-and-privacy',
  hub: {
    label: 'Onboarding & Privacy',
    milestone: 'm5-survival-inventory',
    description: 'Calm Arcward overlay with arrival hints, reticle & telemetry notice.',
  },
  turnsOn: 'Arcward overlay with onboarding hints, survey reticle and telemetry notice',
  replacesSkeletonHud: true,
  configure,
  apply,
};

export default flag;
