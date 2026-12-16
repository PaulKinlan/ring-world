import { obs } from '@arcward/obs';
import type { App } from '../../app.ts';
import { dispatchRegisteredStaleChunk } from '../../skeleton/chunk-reload.ts';
import { mountLazyFlag } from '../../skeleton/frame-yield.ts';
import { takeArrival } from './navigation.ts';

function reportOnboardingLazyError(
  err: unknown,
  source: string,
  data: Record<string, unknown>,
): void {
  if (dispatchRegisteredStaleChunk(err, source)) return;
  void import('../../skeleton/boot-deferred.ts').then(
    ({ reportLazyImportError }) => reportLazyImportError(err, source, data),
    () => {
      try {
        obs.error(err, data);
      } catch {
        // Isolate telemetry failures from lazy-import recovery paths.
      }
    },
  );
}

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
  let historyTeardown: (() => void) | undefined;
  let sharedEntryTeardown: (() => void) | undefined;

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
        reportOnboardingLazyError(e, 'flag.apply:ui-onboarding-and-privacy', {
          kind: 'flag.apply',
          flag: 'ui-onboarding-and-privacy',
        });
      },
    },
  );

  // Both controls preload lazy-shared and its worldgen graph (#6716). Gate the
  // imports themselves, not just DOM attachment, while keeping privacy UI immediate.
  void app.firstFrame.then(mountWorldControls, () => {});

  function mountWorldControls(): void {
    if (stopped) return;
    mountLazyFlag(
      () => import('../../exploration-history/shell.ts'),
      ({ attachExplorationHistoryShell }) => {
        if (stopped) return;
        historyTeardown = attachExplorationHistoryShell(app);
      },
      {
        isStopped: () => stopped,
        onError: (e) => {
          reportOnboardingLazyError(e, 'flag.apply:exploration-history', {
            kind: 'flag.apply',
            flag: 'exploration-history',
          });
        },
      },
    );

    mountLazyFlag(
      () => import('../../shared-world/entry.ts'),
      ({ attachSharedWorldEntry }) => {
        if (stopped) return;
        const ctrl = attachSharedWorldEntry(app);
        sharedEntryTeardown = () => ctrl.stop();
      },
      {
        isStopped: () => stopped,
        onError: (e) => {
          reportOnboardingLazyError(e, 'flag.apply:shared-world-entry', {
            kind: 'flag.apply',
            flag: 'shared-world-entry',
          });
        },
      },
    );
  }

  return () => {
    stopped = true;
    const run = teardown;
    teardown = undefined;
    run?.();
    const stopHistory = historyTeardown;
    historyTeardown = undefined;
    stopHistory?.();
    const stopSharedEntry = sharedEntryTeardown;
    sharedEntryTeardown = undefined;
    stopSharedEntry?.();
  };
}
