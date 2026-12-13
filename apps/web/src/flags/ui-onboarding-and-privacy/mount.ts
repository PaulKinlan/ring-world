import type { App } from '../../app.ts';
import { mountLazyFlag } from '../../skeleton/frame-yield.ts';
import { reportLazyImportError } from '../../skeleton/stale-chunk.ts';
import { takeArrival } from './navigation.ts';

export function apply(app: App) {
  if (!app.spec) return undefined;
  const arrival = takeArrival();
  let stopped = false;
  let teardown: (() => void) | undefined;

  mountLazyFlag(
    () => import('../../ui/onboarding-boot.ts'),
    ({ mountOnboardingUi }) => {
      if (stopped) return;
      teardown = mountOnboardingUi(app, arrival, () => stopped);
    },
    {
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
