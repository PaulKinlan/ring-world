// In-page lazy launchers inside Tools (`tool-dock`, #6445, #6504).
// Keeps `0 B` off bare `/` cold boot while letting users open Field Guide, Seeds & Groves,
// and Ring of the Day without a page reload.
import type { App } from '../app.ts';
import type { DayGalleryController } from '../day-gallery/boot.ts';
import type { FieldGuideController } from '../field-guide/boot.ts';
import type { RingOfTheDayController } from '../ring-of-the-day/boot.ts';
import type { SeedCarryingController } from '../seed-carrying/boot.ts';

interface ToolLazyLauncher {
  launch(): Promise<boolean>;
  isLoaded(): boolean;
  stop(): void;
}

function createLazyToolLauncher<T>(
  isDisposed: () => boolean,
  load: () => Promise<T>,
  onOpen: (handle: T, firstLoad: boolean) => void,
  onStop: (handle: T) => void,
): ToolLazyLauncher {
  let handle: T | null = null;
  let loadPromise: Promise<boolean> | null = null;
  let stopped = false;

  const isClosed = (): boolean => stopped || isDisposed();

  return {
    launch(): Promise<boolean> {
      if (isClosed()) return Promise.resolve(false);
      if (handle) {
        onOpen(handle, false);
        return Promise.resolve(true);
      }
      if (!loadPromise) {
        loadPromise = load()
          .then((ctrl) => {
            if (isClosed()) {
              try {
                onStop(ctrl);
              } catch {
                // Ignore teardown error after close.
              }
              return false;
            }
            handle = ctrl;
            return true;
          })
          .catch(() => {
            loadPromise = null;
            return false;
          });
      }
      return loadPromise.then((ok) => {
        if (!ok || isClosed() || !handle) return false;
        onOpen(handle, true);
        return true;
      });
    },
    isLoaded(): boolean {
      return handle !== null;
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (handle) {
        try {
          onStop(handle);
        } catch {
          // Isolate lazy tool teardown errors.
        }
      }
      handle = null;
      loadPromise = null;
    },
  };
}

export function createFieldGuideLazyLauncher(
  app: App,
  isDisposed: () => boolean,
): ToolLazyLauncher {
  return createLazyToolLauncher<FieldGuideController>(
    isDisposed,
    () =>
      import('../field-guide/boot.ts').then(({ attachFieldGuide }) =>
        attachFieldGuide(app, { mountTrigger: false, startOpen: true }),
      ),
    (ctrl) => ctrl.setOpen(true),
    (ctrl) => ctrl.stop(),
  );
}

export function createSeedCarryingLazyLauncher(
  app: App,
  isDisposed: () => boolean,
): ToolLazyLauncher {
  return createLazyToolLauncher<SeedCarryingController>(
    isDisposed,
    () =>
      import('../seed-carrying/boot.ts').then(({ attachSeedCarrying }) =>
        attachSeedCarrying(app, { startOpen: true }),
      ),
    (ctrl) => ctrl.setOpen?.(true),
    (ctrl) => ctrl.stop(),
  );
}

interface RingOfTheDayBundle {
  readonly card: RingOfTheDayController;
  readonly gallery: DayGalleryController;
}

export function createRingOfTheDayLazyLauncher(
  app: App,
  isDisposed: () => boolean,
): ToolLazyLauncher {
  return createLazyToolLauncher<RingOfTheDayBundle>(
    isDisposed,
    () =>
      Promise.all([import('../ring-of-the-day/boot.ts'), import('../day-gallery/boot.ts')]).then(
        ([{ attachRingOfTheDay }, { attachDayGallery }]) => ({
          card: attachRingOfTheDay(app),
          gallery: attachDayGallery(app),
        }),
      ),
    (bundle, firstLoad) => {
      bundle.card.setCollapsed(false);
      if (!firstLoad) bundle.card.openCalendar();
    },
    (bundle) => {
      bundle.card.stop();
      bundle.gallery.stop();
    },
  );
}
