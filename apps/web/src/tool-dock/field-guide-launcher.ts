// In-page lazy launchers inside Tools (`tool-dock`, #6445, #6504).
// Keeps `0 B` off bare `/` cold boot while letting users open Field Guide, Seeds & Groves,
// and Ring of the Day without a page reload.
import type { App } from '../app.ts';
import type { DayGalleryController } from '../day-gallery/boot.ts';
import type { FieldGuideController } from '../field-guide/boot.ts';
import type { RingOfTheDayController } from '../ring-of-the-day/boot.ts';
import type { SeedCarryingController } from '../seed-carrying/boot.ts';
import { isFlagOptedOut } from './discovery-catalog.ts';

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

export interface BuiltInToolLaunchersHandle {
  readonly launchers: Readonly<Record<string, () => Promise<boolean> | boolean>> | undefined;
  isLoaded(id: string): boolean;
  stop(): void;
}

export function createBuiltInToolLaunchers(opts: {
  readonly app: App;
  readonly isDisposed: () => boolean;
  readonly hasFlagName: (flag: string) => boolean;
  readonly baseLaunchers?: Readonly<Record<string, () => Promise<boolean> | boolean>>;
  readonly waypointsLauncher?: { launch(): Promise<boolean>; isLoaded(): boolean };
}): BuiltInToolLaunchersHandle {
  const { app, isDisposed, hasFlagName, baseLaunchers, waypointsLauncher } = opts;
  const builtIns: Readonly<Record<string, ToolLazyLauncher>> = {
    'field-guide': createFieldGuideLazyLauncher(app, isDisposed),
    'seed-carrying': createSeedCarryingLazyLauncher(app, isDisposed),
    'ring-of-the-day': createRingOfTheDayLazyLauncher(app, isDisposed),
  };
  const active: Record<string, () => Promise<boolean> | boolean> = { ...(baseLaunchers ?? {}) };
  let added = false;
  if (waypointsLauncher && app?.spec && !hasFlagName('waypoints') && !baseLaunchers?.waypoints) {
    active.waypoints = () => waypointsLauncher.launch();
    added = true;
  }
  for (const [id, launcher] of Object.entries(builtIns)) {
    if (
      !hasFlagName(id) &&
      !isFlagOptedOut(app?.address?.flags, id) &&
      !isFlagOptedOut(app?.flags, id) &&
      !baseLaunchers?.[id]
    ) {
      active[id] = () => launcher.launch();
      added = true;
    }
  }
  return {
    launchers: added ? active : baseLaunchers,
    isLoaded(id: string): boolean {
      if (id === 'waypoints') return Boolean(waypointsLauncher?.isLoaded());
      const own = Object.hasOwn(builtIns, id) ? builtIns[id] : undefined;
      return Boolean(own?.isLoaded());
    },
    stop(): void {
      for (const launcher of Object.values(builtIns)) launcher.stop();
    },
  };
}
