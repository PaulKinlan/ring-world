// Cold-boot-diet safe bridge wiring bare-`/` Share actions (`shareScreenshot` & `shareLiveLocation`)
// into `@arcward/ui`'s Share panel. Zero static value imports of heavy workspace packages:
// `./actions.ts` (WebGPU frame capture, PNG encoding, `/w/` shared-world & live-presence activation)
// loads strictly on click via dynamic `import('./actions.ts')`.
import type { WorldAddress } from '@arcward/core';
import type { ShareLiveLocationResult, ShareScreenshotResult, UiApi } from '@arcward/ui';
import type { App } from '../app.ts';

export interface ShareActionsUiBinding {
  readonly api: Pick<UiApi, 'shareScreenshot' | 'shareLiveLocation'>;
  dispose(): void;
}

export function createShareActionsUiApi(app: App): ShareActionsUiBinding {
  let disposed = false;
  const cleanups: Array<() => void> = [];
  let liveActivated = false;

  const registerCleanup = (fn: () => void) => {
    if (disposed) {
      try {
        fn();
      } catch {
        // Ignore teardown errors when already disposed.
      }
      return;
    }
    cleanups.push(fn);
  };

  return {
    api: {
      async shareScreenshot(address: WorldAddress): Promise<ShareScreenshotResult> {
        const mod = await import('./actions.ts');
        return mod.captureAndShareScreenshot(app, address);
      },
      async shareLiveLocation(address: WorldAddress): Promise<ShareLiveLocationResult> {
        const mod = await import('./actions.ts');
        const result = await mod.activateAndShareLiveLocation(app, address, {
          alreadyActivated: liveActivated,
          onActivated(cleanup) {
            liveActivated = true;
            registerCleanup(cleanup);
          },
        });
        return result;
      },
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const fn of cleanups.splice(0).reverse()) {
        try {
          fn();
        } catch {
          // Ignore individual teardown failures.
        }
      }
    },
  };
}
