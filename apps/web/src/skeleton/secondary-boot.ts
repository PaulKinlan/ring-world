// Secondary post-boot attachment scheduler (#6249): slices non-critical HUD/launcher/options
// module attachments through `enqueueFlagMount` and separates options-dialog observers by an extra
// animation frame so `boot-*.js` callbacks never stack onto a single long animation frame.
import type { App } from '../app.ts';
import {
  BARE_LAUNCHER_IDS,
  type BareLauncherId,
  type BareRenderPortToken,
  type BareSimPortToken,
} from './bare-launcher-flags.ts';
import type { BareLaunchersController } from './bare-launchers.ts';
import { enqueueFlagMount, yieldAnimationFrame } from './frame-yield.ts';

interface SecondaryBootOptions {
  readonly app: App;
  readonly isStopped: () => boolean;
  readonly attachOptions: boolean;
  readonly enableBareLaunchers: boolean;
  readonly enableToolDock: boolean;
  readonly craftNeedsModelsPass: boolean;
  readonly modelsFlagActive: boolean;
  readonly activeFlagNames: ReadonlySet<string>;
  readonly bareLauncherOpts?: {
    readonly activeFlagNames: ReadonlySet<string>;
    readonly injectDomUi: boolean;
  };
  readonly explicitFlagNames: ReadonlySet<string>;
  readonly openRenderPort: (token: BareRenderPortToken) => MessagePort | null;
  readonly openSimPort: (token: BareSimPortToken) => MessagePort | null;
  readonly closePort: (port: MessagePort) => void;
  readonly pushStop: (stopFn: () => void) => void;
  readonly reportLazy: (err: unknown, kind: string) => void;
}

function enqueueSecondaryAttachment<T>(
  load: Promise<T>,
  bind: (mod: T) => (() => void) | undefined,
  kind: string,
  opts: {
    readonly isStopped: () => boolean;
    readonly pushStop: (stopFn: () => void) => void;
    readonly reportLazy: (err: unknown, kind: string) => void;
    readonly enqueue?: typeof enqueueFlagMount;
  },
): void {
  const enqueue = opts.enqueue ?? enqueueFlagMount;
  void load
    .then((mod) => {
      if (opts.isStopped()) return;
      enqueue(
        () => {
          if (opts.isStopped()) return;
          const stopFn = bind(mod);
          if (typeof stopFn === 'function') opts.pushStop(stopFn);
        },
        {
          isCanceled: opts.isStopped,
          onError: (err) => opts.reportLazy(err, kind),
        },
      );
    })
    .catch((err: unknown) => opts.reportLazy(err, kind));
}

function attachBareAndDock(opts: SecondaryBootOptions, enqueue: typeof enqueueFlagMount): void {
  if (opts.enableBareLaunchers) {
    let launchersCtrl: BareLaunchersController | undefined;
    const launchersLoad = import('./bare-launchers.ts').then(
      ({ attachBareRootLaunchers }) =>
        new Promise<BareLaunchersController | undefined>((resolve) => {
          if (opts.isStopped()) {
            resolve(undefined);
            return;
          }
          enqueue(
            () => {
              if (opts.isStopped()) {
                resolve(undefined);
                return;
              }
              launchersCtrl = attachBareRootLaunchers(opts.app, {
                openRenderPort: opts.openRenderPort,
                openSimPort: opts.openSimPort,
                activeFlagNames: opts.bareLauncherOpts?.activeFlagNames ?? opts.explicitFlagNames,
                injectDomUi: opts.bareLauncherOpts?.injectDomUi ?? false,
              });
              opts.pushStop(() => launchersCtrl?.stop());
              resolve(launchersCtrl);
            },
            {
              onError: (err) => {
                opts.reportLazy(err, 'bare-launchers.load');
                resolve(undefined);
              },
            },
          );
        }),
      (err: unknown) => {
        opts.reportLazy(err, 'bare-launchers.load');
        return undefined;
      },
    );

    if (opts.enableToolDock) {
      const lazyLaunchers = Object.fromEntries(
        BARE_LAUNCHER_IDS.map((id) => [
          id,
          () => launchersLoad.then((c) => (c ? c.launch(id) : false)),
        ]),
      );
      enqueueSecondaryAttachment(
        import('../tool-dock/boot.ts'),
        ({ attachToolDock }) =>
          attachToolDock(opts.app, {
            lazyLaunchers,
            isLazyLoaded: (id) => launchersCtrl?.isLoaded(id as BareLauncherId) ?? false,
            activeFlagNames: opts.activeFlagNames,
          }),
        'bare-launcher.tool-dock',
        { ...opts, enqueue },
      );
    }
  }

  if (opts.craftNeedsModelsPass && opts.activeFlagNames.has('craft') && !opts.modelsFlagActive) {
    const modelsPort = opts.openRenderPort('__arcwardModelsPort');
    if (modelsPort) {
      let portTransferred = false;
      opts.pushStop(() => {
        if (!portTransferred) opts.closePort(modelsPort);
      });
      void import('../craft/craft-models.ts')
        .then(({ attachCraftModels }) => {
          if (opts.isStopped()) {
            opts.closePort(modelsPort);
            portTransferred = true;
            return;
          }
          enqueue(
            () => {
              if (opts.isStopped()) {
                opts.closePort(modelsPort);
                portTransferred = true;
                return;
              }
              portTransferred = true;
              const ctrl = attachCraftModels(opts.app, { renderPort: modelsPort });
              opts.pushStop(() => ctrl.stop());
            },
            {
              onError: (err) => {
                if (!portTransferred) {
                  opts.closePort(modelsPort);
                  portTransferred = true;
                }
                opts.reportLazy(err, 'craft.models.load');
              },
            },
          );
        })
        .catch((err: unknown) => {
          if (!portTransferred) {
            opts.closePort(modelsPort);
            portTransferred = true;
          }
          opts.reportLazy(err, 'craft.models.load');
        });
    }
  }
}

function attachOptionsDialogObservers(
  opts: SecondaryBootOptions,
  enqueue: typeof enqueueFlagMount,
): void {
  const shared = {
    isStopped: opts.isStopped,
    pushStop: opts.pushStop,
    reportLazy: opts.reportLazy,
    enqueue,
  };
  enqueueSecondaryAttachment(
    import('../save-registry/persistence-ui.ts'),
    (m) => m.attachStoragePersistenceOptions(),
    'storage-persistence.load',
    shared,
  );
  enqueueSecondaryAttachment(
    import('../options-drawer/bindings-editor.ts'),
    (m) => m.attachBindingsEditorOptions({ input: opts.app.input }),
    'bindings-editor.load',
    shared,
  );
  enqueueSecondaryAttachment(
    import('../options-drawer/fov-options.ts'),
    (m) => m.attachFovOptions({ app: opts.app }),
    'fov-options.load',
    shared,
  );
  enqueueSecondaryAttachment(
    import('../glass-hud/options-toggle.ts'),
    (m) => m.attachGlassHudOptionsToggle({ activeFlags: opts.app.flags }),
    'glass-hud-options.load',
    shared,
  );
}

/**
 * Schedules secondary post-boot attachments across separate yielded animation frames and budget
 * slices so `bare-launchers`, `tool-dock`, `craft-models`, and options observers never collide.
 */
export function scheduleSecondaryBootAttachments(
  opts: SecondaryBootOptions,
  deps: {
    readonly yieldFrame?: () => Promise<void>;
    readonly enqueue?: typeof enqueueFlagMount;
  } = {},
): Promise<void> {
  const yieldFrame = deps.yieldFrame ?? yieldAnimationFrame;
  const enqueue = deps.enqueue ?? enqueueFlagMount;
  return yieldFrame().then(() => {
    if (opts.isStopped()) return;
    attachBareAndDock(opts, enqueue);
    if (!opts.attachOptions) return;
    return yieldFrame().then(() => {
      if (opts.isStopped()) return;
      attachOptionsDialogObservers(opts, enqueue);
    });
  });
}
