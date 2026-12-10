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
  let activating: Promise<void> | null = null;

  const registerCleanup = (fn: () => void) => {
    if (typeof fn !== 'function') return;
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
        // Serialize concurrent clicks so rapid double/triple clicks never spawn
        // duplicate `/w/` shared-world & live-presence WebSocket sessions.
        while (activating) {
          await activating;
        }
        let releaseActivation: (() => void) | null = null;
        let myActivation: Promise<void> | null = null;
        if (!liveActivated && !disposed) {
          myActivation = new Promise<void>((resolve) => {
            releaseActivation = resolve;
          });
          activating = myActivation;
        }
        const finishActivation = () => {
          if (myActivation && activating === myActivation) {
            activating = null;
          }
          releaseActivation?.();
          releaseActivation = null;
        };
        try {
          const mod = await import('./actions.ts');
          return await mod.activateAndShareLiveLocation(app, address, {
            alreadyActivated: liveActivated || disposed,
            onActivated(cleanup) {
              if (!disposed) liveActivated = true;
              registerCleanup(cleanup);
              finishActivation();
            },
          });
        } finally {
          finishActivation();
        }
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
