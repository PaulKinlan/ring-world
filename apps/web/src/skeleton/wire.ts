// The walking skeleton (task walking-skeleton): the one place that starts the real game
// page with no stand-ins. startApp (app.ts) does the boot: obs hub, the real render and
// sim workers (src/workers/, from @arcward/render and @arcward/sim), snapshots shared or
// copied, @arcward/input. This adds the feature flags around it: each flag in
// `?flags=` that has a file in src/flags/ changes the boot options first, then switches
// its work on once the workers have started.
import { deltaPosS, floorMod, parseFlags, type RingPos, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import { type App, type AppOptions, defaultWorkers, startApp } from '../app.ts';
import type { addressFromView } from '../world.ts';
import {
  BARE_LAUNCHER_IDS,
  BARE_ROOT_LAZY_WORKER_FLAGS,
  type BareLauncherId,
  type BareRenderPortToken,
  type BareSimPortToken,
} from './bare-launcher-flags.ts';
import type { BareLaunchersController } from './bare-launchers.ts';
import { attachSkeletonCrashReportTags } from './crash-report.ts';
import {
  DEFAULT_FLAGS_BY_GROUP,
  DEFAULT_GROUP_POLICY,
  DEFAULT_GROUPS,
  LIVING_RING_UMBRELLA,
  SCENERY_UMBRELLA,
} from './default-flags.ts';
import { applyFlagsStaggered, type FeatureFlag, flagsOn } from './flag-helpers.ts';
import { bootFlagPlaceholders, resolveActiveLazyFlags } from './flag-manifest.ts';
import { yieldAnimationFrame } from './frame-yield.ts';
import { type LowStartQualityOptions, startsOnLowQuality } from './low-start.ts';
import {
  resolveSceneryLowQualityGateFlags,
  SCENERY_DEFAULT_FLAGS,
  SCENERY_EXTRAS_FLAGS,
} from './scenery-defaults.ts';
import { installStaleChunkRecovery } from './stale-chunk.ts';

export {
  BARE_ROOT_LAZY_WORKER_FLAGS,
  LIVING_RING_UMBRELLA,
  SCENERY_DEFAULT_FLAGS,
  SCENERY_EXTRAS_FLAGS,
  SCENERY_UMBRELLA,
};

/**
 * The verified 16-pass M1.5 visual stack (decision `2026-12-08-default-m15-visual-stack`).
 * Enabled by default on the game page AND expanded whenever `?flags=render-hifi` is requested.
 * Passing `?flags=no-render-hifi` (or `?flags=-render-hifi`) turns the whole bundle off at once
 * and falls back cleanly to legacy M1 `render-sky` + `render-atmosphere`; any individual pass
 * can also be disabled with `?flags=no-<flag>` or `?flags=-<flag>`.
 */
export const M15_HIFI_VISUAL_FLAGS: readonly string[] = DEFAULT_FLAGS_BY_GROUP['m15-hifi'];

/**
 * M3 "The Living Ring" default passes (`2026-12-11-flags-on-as-much-as-possible`, #4853).
 * Off on low-quality starts (`low-start.ts`); toggle with `?flags=no-living-ring` or `?flags=<name>`.
 */
export const LIVING_RING_DEFAULT_FLAGS: readonly string[] = DEFAULT_FLAGS_BY_GROUP['living-ring'];

/**
 * M2 things to find and leave in the world, on by default since 2026-12-11 (decisions
 * `2026-12-09-extra-m2-features-kept` and `2026-12-11-flags-on-as-much-as-possible`): 3D
 * ruins, stations and craft models, trail cairns, echo stones, river bottles and wind
 * chimes, and the sky signals of living-artefact rings. Each has a render pass, so the
 * names must reach the workers. Left off a low-quality start like the living ring;
 * `?flags=no-<name>` switches one off.
 */
export const WORLD_OBJECTS_DEFAULT_FLAGS: readonly string[] =
  DEFAULT_FLAGS_BY_GROUP['world-objects'];

/** Default-on docked tool flags kept off low-quality starts (#5006, #5374). */
export const DOCKED_TOOLS_DEFAULT_FLAGS: readonly string[] = DEFAULT_FLAGS_BY_GROUP['docked-tools'];

/**
 * Flags every worker gets by default, derived from the flags' own `defaults` and the render-only
 * entries in `default-flags.ts`; `?flags=no-<flag>` or `?flags=-<flag>` turns one off,
 * and none of them is written into the link. `render-sky` and `render-atmosphere` stay in
 * the list as automatic M1 fallbacks whenever `atmo-hifi` or `render-hifi` is turned off
 * (`atmo-hifi`'s `configure()` strips them when Hillaire atmosphere is active).
 * Desktop (`high`) gets the full M1.5 stack; mobile and `?q=low` scale down gracefully via
 * each pass's built-in `low`-tier caps and `mobile-quality-tier`'s resolution governor.
 * The debug grid, the skeleton's stand-in for the ground, is not a default:
 * `?flags=debug-grid` still draws it.
 */
export const SKELETON_DEFAULT_FLAGS: readonly string[] = DEFAULT_GROUPS.filter(
  (g) => DEFAULT_GROUP_POLICY[g].inSkeletonDefaults,
).flatMap((g) => DEFAULT_FLAGS_BY_GROUP[g]);

/** True when `requested` explicitly opts out of `flag` via `no-<flag>` or `-<flag>`. */
export function isFlagDisabled(requested: ReadonlySet<string>, flag: string): boolean {
  if (!requested || typeof requested.has !== 'function' || typeof flag !== 'string') return false;
  return requested.has(`no-${flag}`) || requested.has(`-${flag}`);
}

/**
 * Resolves the default + umbrella-expanded flags for `startSkeleton`:
 * - Starts from `SKELETON_DEFAULT_FLAGS` (with the verified M1.5 visual stack on by default).
 * - `?flags=no-render-hifi` / `-render-hifi` suppresses all `M15_HIFI_VISUAL_FLAGS` at once
 *   (unless `render-hifi` itself is also requested), letting M1 `render-sky` + `render-atmosphere`
 *   step back in cleanly.
 * - `?flags=render-hifi` expands every non-disabled entry in `M15_HIFI_VISUAL_FLAGS` as a true
 *   umbrella preset.
 * - Individual default flags can be disabled via `no-<flag>` or `-<flag>`.
 */
export interface ResolveDefaultsOptions {
  readonly shared?: boolean;
  /**
   * True when the page starts on low quality (`startsOnLowQuality`): the defaults that are
   * kept off low-end devices (`LIVING_RING_DEFAULT_FLAGS`) are then left out.
   */
  readonly lowStart?: boolean;
}

export function resolveSkeletonDefaultFlags(
  requested: ReadonlySet<string>,
  options: ResolveDefaultsOptions = {},
): string[] {
  const safeReq: ReadonlySet<string> =
    requested && typeof requested.has === 'function' ? requested : new Set<string>();
  const hifiRequested = safeReq.has('render-hifi');
  const hifiDisabled = !hifiRequested && isFlagDisabled(safeReq, 'render-hifi');
  const out = new Set<string>();
  // The living ring and the scenery draw on top of the M1.5 stack, so they go when that stack
  // goes; a group's policy (`default-flags.ts`) also says whether a low-quality start and its own
  // umbrella opt-out drop it.
  const lowStart = options?.lowStart === true;
  for (const group of DEFAULT_GROUPS) {
    const policy = DEFAULT_GROUP_POLICY[group];
    if (!policy.inSkeletonDefaults) continue;
    if (lowStart && policy.dropOnLowStart) continue;
    if (hifiDisabled && policy.dropWhenHifiDisabled) continue;
    if (policy.umbrella !== undefined && isFlagDisabled(safeReq, policy.umbrella)) continue;
    for (const f of DEFAULT_FLAGS_BY_GROUP[group]) {
      if (isFlagDisabled(safeReq, f)) continue;
      out.add(f);
    }
  }
  const extras = [
    // Passive peers need both worker ports before they ever press B or Q.
    ...(options.shared &&
    !isFlagDisabled(safeReq, 'shared-worlds') &&
    !isFlagDisabled(safeReq, 'shared-edits')
      ? ['building', 'digging']
      : []),
    // The drone edits collision in sim; mount the matching page and render bridges too.
    ...(safeReq.has('sidekick') && !isFlagDisabled(safeReq, 'sidekick') ? ['digging'] : []),
    ...(hifiRequested ? M15_HIFI_VISUAL_FLAGS : []),
    ...(safeReq.has(SCENERY_UMBRELLA) ? SCENERY_EXTRAS_FLAGS : []),
  ];
  for (const f of extras) {
    if (!isFlagDisabled(safeReq, f)) out.add(f);
  }
  return [...out];
}

/** `resolveSkeletonDefaultFlags` for this browser and link: asks `startsOnLowQuality` itself. */
export function resolveBrowserDefaultFlags(
  requested: ReadonlySet<string>,
  search: string,
  qualityOpts?: LowStartQualityOptions,
): string[] {
  const safeReq: ReadonlySet<string> =
    requested && typeof requested.has === 'function' ? requested : new Set<string>();
  return resolveSkeletonDefaultFlags(safeReq, {
    lowStart: lowQuality(search, safeReq, qualityOpts),
  });
}

function lowQuality(
  search: string,
  requested: ReadonlySet<string>,
  opts?: LowStartQualityOptions,
): boolean {
  try {
    return startsOnLowQuality(search, requested, undefined, opts);
  } catch {
    return false;
  }
}

/**
 * Resolves worker-only lazy-launcher flags (`craft`, `digging`, `world-markings`, `building`)
 * enabled on bare `/` so clicking a launcher activates live 0-draw worker passes without
 * reloading the page or eagerly importing main-thread feature code.
 */
export function resolveBareRootWorkerFlags(requested: ReadonlySet<string>, hud = true): string[] {
  const safeReq: ReadonlySet<string> =
    requested && typeof requested.has === 'function' ? requested : new Set<string>();
  if (hud === false || isFlagDisabled(safeReq, 'ui-onboarding-and-privacy')) return [];
  return BARE_ROOT_LAZY_WORKER_FLAGS.filter((f) => !isFlagDisabled(safeReq, f));
}

/** Shown once the first frame is drawn, until the player presses something. */
export const SKELETON_HINT =
  'Click to look around, W A S D walk, F flies (then Space goes up, C goes down and scrolling changes speed). The line at the bottom shows your mode and speed.';
/** Shown if no frame has been drawn this long after the workers started. */
export const NO_FRAME_MS = 8000;
export const NO_FRAME_MESSAGE =
  'Nothing has been drawn yet: the renderer started but has not produced a frame. Reload the page; if it stays like this, the telemetry for this session says why.';

export interface Skeleton {
  readonly app: App;
  /** The flags with a file in src/flags/ that this page switched on. */
  readonly flags: readonly FeatureFlag[];
  /** Resolves once every flag's `apply` has run, or false if the game could not start. */
  readonly applied: Promise<boolean>;
  stop(): void;
  stopAsync?(): Promise<void>;
}

export interface SkeletonOptions extends AppOptions {
  /** Where the status line (mode, speed, height, place) goes. Default: the canvas's parent. */
  statusParent?: HTMLElement;
  /**
   * false leaves out the skeleton's own hint and status line, whatever flags are on (bench
   * screenshots want a clear view). Warnings, such as no frame drawn, still show. Default true.
   */
  hud?: boolean;
}

export interface SkeletonWorkerFlagsResolution {
  readonly lazyWorkerFlags: readonly string[];
  readonly sceneryGateFlags: readonly string[];
  readonly craftNeedsModelsPass: boolean;
  readonly workerFlags: string[];
}

/**
 * Combines resolved default flags, lazy bare-root worker flags, scenery quality gates, and
 * the `models` render-pass enablement needed for Craft 3D GLBs on low-quality starts (#4854).
 */
export function resolveSkeletonWorkerFlags(opts: {
  readonly requested: ReadonlySet<string>;
  readonly defaults: readonly string[];
  readonly on: readonly FeatureFlag[];
  readonly extraWorkerFlags?: readonly string[] | undefined;
  readonly hud?: boolean | undefined;
}): SkeletonWorkerFlagsResolution {
  const lazyWorkerFlags = resolveBareRootWorkerFlags(opts.requested, opts.hud);
  const sceneryGateFlags = resolveSceneryLowQualityGateFlags(opts.requested, opts.defaults);
  const craftNeedsModelsPass =
    !isFlagDisabled(opts.requested, 'models') &&
    (lazyWorkerFlags.includes('craft') || opts.on.some((f) => f.name === 'craft'));
  const extraWorkerFlags = Array.isArray(opts.extraWorkerFlags) ? opts.extraWorkerFlags : [];
  const combined = new Set([
    ...extraWorkerFlags,
    ...opts.defaults,
    ...lazyWorkerFlags,
    ...sceneryGateFlags,
  ]);
  if (craftNeedsModelsPass) combined.add('models');
  return { lazyWorkerFlags, sceneryGateFlags, craftNeedsModelsPass, workerFlags: [...combined] };
}

export function startSkeleton(opts: SkeletonOptions, flags?: readonly FeatureFlag[]): Skeleton {
  const loc = opts.location ?? globalThis.location;
  const search = typeof loc?.search === 'string' ? loc.search : '';
  const requested = parseFlags(search);
  const lowStart = lowQuality(search, requested, opts);
  // Keep the shared-world feature bundle out of the eager boot shell.
  const shared = loc?.pathname === '/w' || loc?.pathname?.startsWith('/w/');
  const defaults = resolveSkeletonDefaultFlags(requested, { lowStart, shared });
  const on = flagsOn([...requested, ...defaults], flags ?? bootFlagPlaceholders());
  const { craftNeedsModelsPass, workerFlags } = resolveSkeletonWorkerFlags({
    requested,
    defaults,
    on,
    extraWorkerFlags: opts.workerFlags,
    hud: opts.hud,
  });
  const boot: AppOptions = { ...opts, workerFlags };
  const stops: Array<() => void> = [];
  const staleChunk = installStaleChunkRecovery();
  stops.push(() => staleChunk.stop());
  let stopped = false;
  for (const f of on) {
    try {
      const off = f.configure?.(boot);
      if (typeof off === 'function') stops.push(off);
    } catch (e) {
      obs.error(e, { kind: 'flag.configure', flag: f.name });
    }
  }
  let renderWorker: Worker | null = null;
  let simWorker: Worker | null = null;
  const configuredWorkers = boot.workers ?? defaultWorkers;
  boot.workers = (kind, index) => {
    const worker = configuredWorkers(kind, index);
    if (kind === 'render' && !renderWorker) renderWorker = worker;
    else if (kind === 'sim' && !simWorker) simWorker = worker;
    return worker;
  };
  const closePort = (port: MessagePort): void => {
    try {
      port.close();
    } catch {
      // Ignore closed port errors during teardown.
    }
  };
  const openWorkerPort = (target: Worker | null, token: string): MessagePort | null => {
    if (stopped || !target || typeof MessageChannel !== 'function') return null;
    const channel = new MessageChannel();
    try {
      target.postMessage({ [token]: true, port: channel.port2 }, [channel.port2]);
      return channel.port1;
    } catch {
      closePort(channel.port1);
      closePort(channel.port2);
      return null;
    }
  };
  const names = on.map((f) => f.name);
  const activeFlagNames = new Set(names);
  const modelsFlagActive = activeFlagNames.has('models');
  const openRenderPort = (token: BareRenderPortToken): MessagePort | null => {
    if (
      token === '__arcwardModelsPort' &&
      (modelsFlagActive || isFlagDisabled(requested, 'models'))
    ) {
      return null;
    }
    return openWorkerPort(renderWorker, token);
  };
  const openSimPort = (token: BareSimPortToken): MessagePort | null =>
    openWorkerPort(simWorker, token);
  const stopBindings = () => {
    stopped = true;
    for (const s of stops.splice(0).reverse()) {
      try {
        s();
      } catch (e) {
        obs.error(e, { kind: 'skeleton.stop' });
      }
    }
  };
  let app: App;
  try {
    app = startApp(boot);
  } catch (err) {
    stopBindings();
    throw err;
  }
  if (names.length) obs.event('skeleton.flags', { on: names.join(',') });

  const hideSkeletonHud = opts.hud === false || on.some((f) => f.replacesSkeletonHud);
  const enableBareLaunchers =
    opts.hud !== false && activeFlagNames.has('ui-onboarding-and-privacy');
  const explicitFlagNames = new Set(Array.isArray(app.address?.flags) ? app.address.flags : []);
  if (shared) {
    // The launcher must reuse the two already-mounted controllers.
    for (const tool of ['building', 'digging'])
      if (activeFlagNames.has(tool)) explicitFlagNames.add(tool);
  }
  const reportLazy = (err: unknown, kind: string): void => {
    if (!staleChunk.handleError(err, kind)) obs.error(err, { kind });
  };
  const lazyFlagsPromise = flags
    ? null
    : resolveActiveLazyFlags(on, (err, f) => reportLazy(err, `flag.load:${f.name}`));
  const applied = app.started.then(
    async (ok) => {
      if (!ok || stopped) return false;
      stops.push(attachSkeletonCrashReportTags(app, on.length));
      stops.push(statusMessages(app, opts.message, !hideSkeletonHud));
      if (!hideSkeletonHud) {
        stops.push(
          statusLine(app, opts.statusParent ?? opts.canvas.parentElement ?? document.body),
        );
      }
      const attachOption = <T>(load: Promise<T>, bind: (m: T) => () => void, kind: string) => {
        void load
          .then((m) => {
            if (!stopped) stops.push(bind(m));
          })
          .catch((err: unknown) => reportLazy(err, kind));
      };
      void app.firstFrame?.then(
        () => {
          const worker = renderWorker;
          if (!stopped && worker)
            attachOption(
              import('../options-drawer/life-density.ts'),
              (m) => m.connectLifeDensity(worker, search, lowStart),
              'life-density.load',
            );
        },
        () => {},
      );
      const loadedFlags = lazyFlagsPromise ? await lazyFlagsPromise : on;
      if (stopped) return false;
      const appliedResult = applyFlagsStaggered(loadedFlags, app, {
        immediateNames: new Set(defaults),
        isStopped: () => stopped,
        onStop: (off) => stops.push(off),
        // One broken flag must not take the page down with it.
        onError: (e, f) => reportLazy(e, `flag.apply:${f.name}`),
      });
      // Schedule secondary HUD/options/launcher enhancements after core immediate flags so
      // `ui-onboarding-and-privacy` (and phone Menu/touch controls) never queue behind them (#5620).
      void yieldAnimationFrame().then(() => {
        if (stopped) return;
        if (opts.hud !== false) {
          attachOption(
            import('../save-registry/persistence-ui.ts'),
            (m) => m.attachStoragePersistenceOptions(),
            'storage-persistence.load',
          );
          attachOption(
            import('../options-drawer/bindings-editor.ts'),
            (m) => m.attachBindingsEditorOptions({ input: app.input }),
            'bindings-editor.load',
          );
          attachOption(
            import('../options-drawer/fov-options.ts'),
            (m) => m.attachFovOptions({ app }),
            'fov-options.load',
          );
          attachOption(
            import('../glass-hud/options-toggle.ts'),
            (m) => m.attachGlassHudOptionsToggle({ activeFlags: app.flags }),
            'glass-hud-options.load',
          );
        }
        if (enableBareLaunchers) {
          let launchersCtrl: BareLaunchersController | undefined;
          const launchersLoad = import('./bare-launchers.ts').then(
            ({ attachBareRootLaunchers }) => {
              if (stopped) return undefined;
              launchersCtrl = attachBareRootLaunchers(app, {
                openRenderPort,
                openSimPort,
                activeFlagNames: explicitFlagNames,
                injectDomUi: false,
              });
              stops.push(() => launchersCtrl?.stop());
              return launchersCtrl;
            },
            (err: unknown) => {
              reportLazy(err, 'bare-launchers.load');
              return undefined;
            },
          );
          if (!isFlagDisabled(requested, 'ui-tool-dock') && !activeFlagNames.has('ui-tool-dock')) {
            const lazyLaunchers = Object.fromEntries(
              BARE_LAUNCHER_IDS.map((id) => [
                id,
                () => launchersLoad.then((c) => (c ? c.launch(id) : false)),
              ]),
            );
            void import('../tool-dock/boot.ts')
              .then(({ attachToolDock }) => {
                if (stopped) return;
                stops.push(
                  attachToolDock(app, {
                    lazyLaunchers,
                    isLazyLoaded: (id) => launchersCtrl?.isLoaded(id as BareLauncherId) ?? false,
                    activeFlagNames,
                  }),
                );
              })
              .catch((err: unknown) => reportLazy(err, 'bare-launcher.tool-dock'));
          }
        }
        if (craftNeedsModelsPass && activeFlagNames.has('craft') && !modelsFlagActive) {
          const modelsPort = openRenderPort('__arcwardModelsPort');
          if (modelsPort) {
            void import('../craft/craft-models.ts')
              .then(({ attachCraftModels }) => {
                if (stopped) return closePort(modelsPort);
                const ctrl = attachCraftModels(app, { renderPort: modelsPort });
                stops.push(() => ctrl.stop());
              })
              .catch((err: unknown) => {
                closePort(modelsPort);
                reportLazy(err, 'craft.models.load');
              });
          }
        }
      });
      return appliedResult;
    },
    () => false,
  );

  const skeleton: Skeleton = {
    app,
    flags: on,
    applied,
    stop() {
      if (stopped) return;
      stopBindings();
      try {
        app.stop();
      } catch (e) {
        obs.error(e, { kind: 'skeleton.stop' });
      }
    },
    async stopAsync(): Promise<void> {
      skeleton.stop();
      await app.stopAsync?.();
    },
  };
  // Development builds only: tools (tools/bench/gpu-checks/walking-skeleton.ts) reach the
  // running page here, e.g. to add an obs sink. Production builds drop this branch.
  if (opts.dev ?? import.meta.env.DEV) {
    (globalThis as { __arcwardSkeleton?: Skeleton }).__arcwardSkeleton = skeleton;
  }
  return skeleton;
}

/**
 * Never a silent black screen: a hint once the first frame is drawn, a warning if none is
 * drawn in NO_FRAME_MS. Boot errors that startApp already shows are left alone.
 */
function statusMessages(app: App, el: HTMLElement, showHint = true): () => void {
  if (!el) return () => {};
  const showing = () => !el.hidden && el.dataset.kind !== undefined && el.dataset.kind !== 'info';
  const show = (text: string, kind: 'info' | 'warning') => {
    if (showing()) return;
    el.textContent = text;
    el.dataset.kind = kind;
    el.hidden = false;
  };
  const hideHint = () => {
    if (el.dataset.kind === 'info') el.hidden = true;
  };
  let drawn = false;
  let stopped = false;
  const timer = setTimeout(() => {
    if (drawn || stopped) return;
    show(NO_FRAME_MESSAGE, 'warning');
    obs.event('skeleton.no-frame', { ms: NO_FRAME_MS });
  }, NO_FRAME_MS);
  (timer as { unref?: () => void }).unref?.();
  void app.firstFrame
    .then(() => {
      if (stopped) return;
      drawn = true;
      clearTimeout(timer);
      if (el.dataset.kind === 'warning' && el.textContent === NO_FRAME_MESSAGE) el.hidden = true;
      if (showHint) show(SKELETON_HINT, 'info');
    })
    .catch(() => {
      // Never leak an unhandled rejection if boot aborts before the first frame.
    });
  if (showHint && typeof addEventListener === 'function') {
    addEventListener('keydown', hideHint, { once: true });
  }
  return () => {
    stopped = true;
    clearTimeout(timer);
    if (showHint && typeof removeEventListener === 'function') {
      removeEventListener('keydown', hideHint);
    }
  };
}

/** The mode line's text for one `view` message and the speed measured since the last. */
export function statusText(
  mode: 'walk' | 'fly',
  speedMps: number,
  heightM: number,
  place: string,
): string {
  const safePlace = typeof place === 'string' ? place : '';
  if (mode === 'walk') return `Walking · ${safePlace} · F flies`;
  const safeSpeed = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const safeHeight = Number.isFinite(heightM) ? heightM : 0;
  const speed =
    safeSpeed >= 1000
      ? `${(safeSpeed / 1000).toFixed(safeSpeed >= 1e4 ? 0 : 1)} km/s`
      : `${safeSpeed.toFixed(0)} m/s`;
  return `Flying ${speed} · height ${safeHeight.toFixed(1)} m · ${safePlace} · scroll changes speed, F walks`;
}

function finitePosition(p: RingPos): boolean {
  return (
    Number.isFinite(p.ts0) && Number.isFinite(p.s) && Number.isFinite(p.u) && Number.isFinite(p.h)
  );
}

function safeWrappedDeltaS(prev: RingPos, next: RingPos, circumferenceM: number): number {
  try {
    const direct = deltaPosS(prev, next, circumferenceM);
    if (Number.isFinite(direct)) return direct;
  } catch {
    // Non-quantised circumferences throw RangeError in deltaPosS; fall through to modular wrap.
  }
  const tiles = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return 0;
  const prevS = floorMod(
    floorMod(prev.ts0, tiles) * TILE_BASE_M + floorMod(prev.s, circumferenceM),
    circumferenceM,
  );
  const nextS = floorMod(
    floorMod(next.ts0, tiles) * TILE_BASE_M + floorMod(next.s, circumferenceM),
    circumferenceM,
  );
  const half = circumferenceM * 0.5;
  let d = nextS - prevS;
  if (d > half) d -= circumferenceM;
  else if (d < -half) d += circumferenceM;
  return Number.isFinite(d) ? d : 0;
}

/** Speed (m/s) between two `view` samples, wrapping shortest distance across the `s = 0` seam. */
export function viewSpeedMps(
  prev: { readonly pos: RingPos; readonly t: number },
  next: { readonly pos: RingPos; readonly t: number },
  circumferenceM?: number,
): number {
  if (!prev?.pos || !next?.pos || !Number.isFinite(prev.t) || !Number.isFinite(next.t)) return 0;
  const dtMs = next.t - prev.t;
  if (!(dtMs > 0) || !Number.isFinite(dtMs)) return 0;
  if (!finitePosition(prev.pos) || !finitePosition(next.pos)) return 0;
  const ds =
    circumferenceM !== undefined && circumferenceM > 0 && Number.isFinite(circumferenceM)
      ? safeWrappedDeltaS(prev.pos, next.pos, circumferenceM)
      : (next.pos.ts0 - prev.pos.ts0) * TILE_BASE_M + (next.pos.s - prev.pos.s);
  const d = Math.hypot(ds, next.pos.u - prev.pos.u, next.pos.h - prev.pos.h);
  if (!Number.isFinite(d)) return 0;
  const speed = (d / dtMs) * 1000;
  return Number.isFinite(speed) ? speed : 0;
}

/**
 * A line at the bottom of the page with the mode, speed and place, from sim's `view`
 * messages (twice a second), so pressing F or scrolling visibly does something even on
 * an endless grid that looks the same everywhere.
 */
function statusLine(app: App, parent: HTMLElement): () => void {
  const el = document.createElement('div');
  el.id = 'skeleton-status';
  el.setAttribute('role', 'status');
  el.style.cssText =
    'position:fixed;left:0.75rem;bottom:0.75rem;padding:0.35rem 0.6rem;border-radius:5px;' +
    'font:13px/1.3 system-ui,sans-serif;color:#fff;background:#000a;pointer-events:none;z-index:2';
  parent.append(el);
  let last: { pos: RingPos; t: number } | undefined;
  let speed = 0;
  let addrFromView: typeof addressFromView | undefined;
  void import('../world.ts').then(
    (m) => {
      addrFromView = m.addressFromView;
    },
    () => {},
  );
  const off = app.sim?.on('view', (m) => {
    if (!m?.pos) return;
    const t = performance.now();
    const finitePos = finitePosition(m.pos);
    if (finitePos) {
      const cur = { pos: m.pos, t };
      if (last && t > last.t) {
        speed = viewSpeedMps(last, cur, app.spec?.circumferenceM);
      }
      last = cur;
    }
    let a = app.address;
    if (app.spec && finitePos && addrFromView) {
      try {
        a = addrFromView(app.spec, app.address, m);
      } catch {
        a = app.address;
      }
    }
    const place = a.sector
      ? `${a.sector} ${(a.x ?? 0).toFixed(3)}, ${(a.y ?? 0).toFixed(3)} km`
      : '';
    el.textContent = statusText(m.mode, speed, m.pos.h, place);
    el.dataset.mode = m.mode;
  });
  return () => {
    try {
      off?.();
    } catch {
      // Ignore sim listener teardown errors so status DOM still cleans up.
    }
    try {
      el.remove();
    } catch {
      // Ignore DOM removal errors.
    }
  };
}
