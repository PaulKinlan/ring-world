import type { App } from '../../app.ts';
import { mountLazyFlag } from '../../skeleton/frame-yield.ts';
import { reportLazyImportError } from '../../skeleton/stale-chunk.ts';
import { takeArrival } from './navigation.ts';

type OnboardingBootModule = typeof import('../../ui/onboarding-boot.ts');

let onboardingModulePromise: Promise<OnboardingBootModule> | undefined;

/**
 * Starts loading the lazy onboarding UI chunk in parallel with off-thread worker boot
 * (`start-view`) so the overlay and phone Menu are ready as soon as `app.started` resolves
 * without placing `@arcward/ui` on the static cold-boot entry graph (#5620).
 */
export function preloadOnboardingUi(): Promise<OnboardingBootModule> {
  if (!onboardingModulePromise) {
    const loading = import('../../ui/onboarding-boot.ts');
    onboardingModulePromise = loading;
    void loading.catch(() => {
      if (onboardingModulePromise === loading) onboardingModulePromise = undefined;
    });
  }
  return onboardingModulePromise;
}

export function apply(app: App) {
  if (!app.spec) return undefined;
  const arrival = takeArrival();
  let stopped = false;
  let teardown: (() => void) | undefined;

  mountLazyFlag(
    preloadOnboardingUi,
    ({ mountOnboardingUi }) => {
      if (stopped) return;
      teardown = mountOnboardingUi(app, arrival, () => stopped);
    },
    {
      priority: 'high',
      isStopped: () => stopped,
      onError: (e) => {
        reportLazyImportError(e, 'flag.apply:ui-onboarding-and-privacy', {
          kind: 'flag.apply',
          flag: 'ui-onboarding-and-privacy',
        });
      },
    },
  );

  return () => {
    stopped = true;
    const run = teardown;
    teardown = undefined;
    run?.();
  };
}
