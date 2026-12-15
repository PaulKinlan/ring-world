// In-page lazy launcher for Field Guide inside Tools (`tool-dock`, #6445).
// Keeps `0 B` off bare `/` cold boot while letting users open Field Guide without a page reload.
import type { App } from '../app.ts';
import type { FieldGuideController } from '../field-guide/boot.ts';

export interface FieldGuideLazyLauncher {
  launch(): Promise<boolean>;
  isLoaded(): boolean;
  stop(): void;
}

export function createFieldGuideLazyLauncher(
  app: App,
  isDisposed: () => boolean,
): FieldGuideLazyLauncher {
  let handle: FieldGuideController | null = null;
  let loadPromise: Promise<boolean> | null = null;
  let stopped = false;

  const isClosed = (): boolean => stopped || isDisposed();

  return {
    launch(): Promise<boolean> {
      if (isClosed()) return Promise.resolve(false);
      if (handle) {
        handle.setOpen(true);
        return Promise.resolve(true);
      }
      if (!loadPromise) {
        loadPromise = import('../field-guide/boot.ts')
          .then(({ attachFieldGuide }) => {
            if (isClosed()) return false;
            handle = attachFieldGuide(app, { mountTrigger: false, startOpen: true });
            return true;
          })
          .catch(() => {
            loadPromise = null;
            return false;
          });
      }
      return loadPromise.then((ok) => {
        if (!ok || isClosed() || !handle) return false;
        handle.setOpen(true);
        return true;
      });
    },
    isLoaded(): boolean {
      return handle !== null;
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      try {
        handle?.stop();
      } catch {
        // Isolate lazy field-guide teardown errors.
      }
      handle = null;
      loadPromise = null;
    },
  };
}
