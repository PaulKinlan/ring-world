// The walking skeleton (task walking-skeleton): the one place that starts the real game
// page with no stand-ins. startApp (app.ts) does the boot: obs hub, the real render and
// sim workers (src/workers/, from @arcward/render and @arcward/sim), snapshots shared or
// copied, @arcward/input. This adds the feature flags around it: each flag in
// `?flags=` that has a file in src/flags/ changes the boot options first, then switches
// its work on once the workers have started.
import { deltaPosS, floorMod, parseFlags, type RingPos, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import { type App, type AppOptions, defaultWorkers, startApp } from '../app.ts';
import { addressFromView } from '../world.ts';
import {
  attachBareRootLaunchers,
  BARE_ROOT_LAZY_WORKER_FLAGS,
  type BareLauncherId,
  type BareRenderPortToken,
  type BareSimPortToken,
} from './bare-launchers.ts';
import { attachSkeletonCrashReportTags } from './crash-report.ts';
import { allFlags, applyFlagsStaggered, type FeatureFlag, flagsOn } from './flags.ts';
import { type LowStartQualityOptions, startsOnLowQuality } from './low-start.ts';
import { resolveSceneryLowQualityGateFlags, SCENERY_DEFAULT_FLAGS } from './scenery-defaults.ts';
import { installStaleChunkRecovery } from './stale-chunk.ts';

export { BARE_ROOT_LAZY_WORKER_FLAGS, SCENERY_DEFAULT_FLAGS };

/**
 * The verified 16-pass M1.5 visual stack (decision `2026-12-08-default-m15-visual-stack`).
 * Enabled by default on the game page AND expanded whenever `?flags=render-hifi` is requested.
 * Passing `?flags=no-render-hifi` (or `?flags=-render-hifi`) turns the whole bundle off at once
 * and falls back cleanly to legacy M1 `render-sky` + `render-atmosphere`; any individual pass
 * can also be disabled with `?flags=no-<flag>` or `?flags=-<flag>`.
 */
export const M15_HIFI_VISUAL_FLAGS: readonly string[] = [
  'render-hifi',
  'atmo-hifi',
  'surfaces',
  'render-shadows',
  'render-water',
  'render-reflections',
  'render-trees',
  'render-ground-cover',
  'render-clouds',
  'render-ambient',
  'micro-life',
  'render-waterfalls',
  'overview-skirt',
  'sky-delighters',
  'taa',
  'render-post',
];

const M15_HIFI_VISUAL_SET = new Set<string>(M15_HIFI_VISUAL_FLAGS);

/**
 * M3 "The Living Ring", on by default since 2026-12-11 (decision
 * `2026-12-11-flags-on-as-much-as-possible`, issue #4853): wildlife, the seasonal ecology
 * field, weather with rain and snow, plants on the arch, caves and their lighting, and the
 * terminator's dawn and dusk weather. Each has a page file and a render pass, so the names
 * must reach the workers; that is why they are listed here and not `defaultEnabled`.
 *
 * Not on where the page starts on low quality (phones, `?q=low`, a remembered lighter
 * choice: `low-start.ts`), because their frame cost has only been measured piecemeal on a
 * real GPU. `?flags=<name>` switches any of them on anywhere; `?flags=no-<name>` off, and
 * `?flags=no-living-ring` switches the whole set off at once.
 */
export const LIVING_RING_DEFAULT_FLAGS: readonly string[] = [
  'fauna',
  'ecology',
  'weather',
  'weather-precip',
  'overview-plants',
  'underground-caves',
  'caves-lighting',
  'terminator-weather',
  // Seasonal sky migrations and storms tied to the weather field (added 2026-12-11, log
  // `2026-12-11-migrations-storms-and-class-skies-on-by-default`).
  'migration-flocks',
  'weather-coupled',
];

/**
 * M2 things to find and leave in the world, on by default since 2026-12-11 (decisions
 * `2026-12-09-extra-m2-features-kept` and `2026-12-11-flags-on-as-much-as-possible`): 3D
 * ruins, stations and craft models, trail cairns, echo stones, river bottles and wind
 * chimes, and the sky signals of living-artefact rings. Each has a render pass, so the
 * names must reach the workers. Left off a low-quality start like the living ring;
 * `?flags=no-<name>` switches one off.
 */
export const WORLD_OBJECTS_DEFAULT_FLAGS: readonly string[] = [
  'models',
  'signal-cairns',
  'echo-stones',
  'physical-artifacts',
  'sky-living-artefact-signals',
];

/**
 * Later-milestone HUD panels & world systems whose resting launchers live inside the right-side
 * Tools dock (`/` + hotkeys Z, Shift+L, Shift+G, Shift+U) so the left HUD column stays clear
 * (#5006). Left off on a low-quality start like the living ring and world objects;
 * `?flags=no-<name>` switches any of them off individually.
 */
export const DOCKED_TOOLS_DEFAULT_FLAGS: readonly string[] = [
  'transit',
  'lore-decoder',
  'gear',
  'system-space',
  'a11y-settings',
];

/** The umbrella opt-out for `SCENERY_DEFAULT_FLAGS`: `?flags=no-scenery`. */
export const SCENERY_UMBRELLA = 'scenery';

const SCENERY_SET = new Set<string>(SCENERY_DEFAULT_FLAGS);

/** The umbrella opt-out for `LIVING_RING_DEFAULT_FLAGS`: `?flags=no-living-ring`. */
export const LIVING_RING_UMBRELLA = 'living-ring';

const LIVING_RING_SET = new Set<string>(LIVING_RING_DEFAULT_FLAGS);
const WORLD_OBJECTS_SET = new Set<string>(WORLD_OBJECTS_DEFAULT_FLAGS);
const DOCKED_TOOLS_SET = new Set<string>(DOCKED_TOOLS_DEFAULT_FLAGS);

/**
 * Flags every worker gets by default; `?flags=no-<flag>` or `?flags=-<flag>` turns one off,
 * and none of them is written into the link. `render-sky` and `render-atmosphere` stay in
 * the list as automatic M1 fallbacks whenever `atmo-hifi` or `render-hifi` is turned off
 * (`atmo-hifi`'s `configure()` strips them when Hillaire atmosphere is active).
 * Desktop (`high`) gets the full M1.5 stack; mobile and `?q=low` scale down gracefully via
 * each pass's built-in `low`-tier caps and `mobile-quality-tier`'s resolution governor.
 * The debug grid, the skeleton's stand-in for the ground, is not a default:
 * `?flags=debug-grid` still draws it.
 */
export const SKELETON_DEFAULT_FLAGS: readonly string[] = [
  'render-sky',
  'render-atmosphere',
  'render-terrain',
  ...M15_HIFI_VISUAL_FLAGS,
  'ui-onboarding-and-privacy',
  // Each ring class gets its own star colour and air (#287, design decision D1). It only
  // changes numbers in the ring spec built on the page, so it costs nothing per frame and
  // stays on at every quality level.
  'class-atmosphere',
  // Phone mode (task mobile-shell, #378): installs only on coarse-pointer devices.
  'mobile-shell',
  // Checks the pointer itself: only phones and tablets (or ?flags=mobile-quality-tier) change.
  'mobile-quality-tier',
  // Phones get around with no flag (task mobile-integration, #476). Touch controls act only
  // on touch input and show only on touch screens; the phone layout only on a coarse
  // pointer with a short side under 500 px. Mouse and keyboard laptops are unchanged.
  'input-touch-and-drag-look',
  'ui-mobile-layout',
  // Brisk walk/sprint/coyote-jump game feel (#331, #3718, #4785); listed here so workerFlags,
  // README.md, and Flag Hub match identically (#5006).
  'traversal-feel',
  // M3 (see LIVING_RING_DEFAULT_FLAGS): left out again on a low-quality start.
  ...LIVING_RING_DEFAULT_FLAGS,
  // M2 world objects (see WORLD_OBJECTS_DEFAULT_FLAGS): also left out on a low-quality start.
  ...WORLD_OBJECTS_DEFAULT_FLAGS,
  // Tool-docked M4-M6 exploration & comfort panels (#5006): also left out on a low-quality start.
  ...DOCKED_TOOLS_DEFAULT_FLAGS,
  // Scenery passes (see SCENERY_DEFAULT_FLAGS): also left out on a low-quality start.
  ...SCENERY_DEFAULT_FLAGS,
];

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
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (f: string) => {
    if (!seen.has(f)) {
      seen.add(f);
      out.push(f);
    }
  };
  // The living ring draws on top of the M1.5 stack, so it goes when that stack goes; it is
  // also left off a low-quality start and by its own umbrella opt-out.
  const livingOff =
    options?.lowStart === true || hifiDisabled || isFlagDisabled(safeReq, LIVING_RING_UMBRELLA);
  const sceneryOff =
    options?.lowStart === true || hifiDisabled || isFlagDisabled(safeReq, SCENERY_UMBRELLA);
  for (const f of SKELETON_DEFAULT_FLAGS) {
    if (hifiDisabled && M15_HIFI_VISUAL_SET.has(f)) continue;
    if (livingOff && LIVING_RING_SET.has(f)) continue;
    if (options?.lowStart === true && WORLD_OBJECTS_SET.has(f)) continue;
    if (options?.lowStart === true && DOCKED_TOOLS_SET.has(f)) continue;
    if (sceneryOff && SCENERY_SET.has(f)) continue;
    if (isFlagDisabled(safeReq, f)) continue;
    add(f);
  }
  if (hifiRequested) {
    for (const f of M15_HIFI_VISUAL_FLAGS) {
      if (isFlagDisabled(safeReq, f)) continue;
      add(f);
    }
  }
  return out;
}

/** `resolveSkeletonDefaultFlags` for this browser and link: asks `startsOnLowQuality` itself. */
export function resolveBrowserDefaultFlags(
  requested: ReadonlySet<string>,
  search: string,
  qualityOpts?: LowStartQualityOptions,
): string[] {
  const safeReq: ReadonlySet<string> =
    requested && typeof requested.has === 'function' ? requested : new Set<string>();
  let lowStart = false;
  try {
    lowStart = startsOnLowQuality(search, safeReq, undefined, qualityOpts);
  } catch {
    lowStart = false;
  }
  return resolveSkeletonDefaultFlags(safeReq, { lowStart });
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
  readonly extraWorkerFlags?: readonly string[];
  readonly hud?: boolean;
}): SkeletonWorkerFlagsResolution {
  const lazyWorkerFlags = resolveBareRootWorkerFlags(opts.requested, opts.hud);
  const sceneryGateFlags = resolveSceneryLowQualityGateFlags(opts.requested, opts.defaults);
  const craftNeedsModelsPass =
    !isFlagDisabled(opts.requested, 'models') &&
    (lazyWorkerFlags.includes('craft') || opts.on.some((f) => f.name === 'craft'));
  const workerFlags: string[] = [];
  const seenWorkerFlags = new Set<string>();
  const extraWorkerFlags = Array.isArray(opts.extraWorkerFlags) ? opts.extraWorkerFlags : [];
  for (const f of [
    ...extraWorkerFlags,
    ...opts.defaults,
    ...lazyWorkerFlags,
    ...sceneryGateFlags,
  ]) {
    if (!seenWorkerFlags.has(f)) {
      seenWorkerFlags.add(f);
      workerFlags.push(f);
    }
  }
  if (craftNeedsModelsPass && !seenWorkerFlags.has('models')) {
    seenWorkerFlags.add('models');
    workerFlags.push('models');
  }
  return { lazyWorkerFlags, sceneryGateFlags, craftNeedsModelsPass, workerFlags };
}

export function startSkeleton(
  opts: SkeletonOptions,
  flags: readonly FeatureFlag[] = allFlags(),
): Skeleton {
  const loc = opts.location ?? globalThis.location;
  const search = typeof loc?.search === 'string' ? loc.search : '';
  const requested = parseFlags(search);
  const defaults = resolveBrowserDefaultFlags(requested, search, {
    ...(opts.quality !== undefined ? { quality: opts.quality } : {}),
    ...(opts.preset !== undefined ? { preset: opts.preset } : {}),
  });
  const on = flagsOn([...requested, ...defaults], flags);
  const {
    lazyWorkerFlags,
    craftNeedsModelsPass,
    workerFlags: combinedWorkerFlags,
  } = resolveSkeletonWorkerFlags({
    requested,
    defaults,
    on,
    ...(Array.isArray(opts.workerFlags) ? { extraWorkerFlags: opts.workerFlags } : {}),
    ...(opts.hud !== undefined ? { hud: opts.hud } : {}),
  });
  const boot: AppOptions = {
    ...opts,
    workerFlags: combinedWorkerFlags,
  };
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
  if (lazyWorkerFlags.length > 0 || craftNeedsModelsPass) {
    const configuredWorkers = boot.workers ?? defaultWorkers;
    boot.workers = (kind, index) => {
      const worker = configuredWorkers(kind, index);
      if (kind === 'render' && !renderWorker) renderWorker = worker;
      else if (kind === 'sim' && !simWorker) simWorker = worker;
      return worker;
    };
  }
  const openWorkerPort = (target: Worker | null, token: string): MessagePort | null => {
    if (stopped || !target || typeof MessageChannel !== 'function') return null;
    const channel = new MessageChannel();
    try {
      target.postMessage({ [token]: true, port: channel.port2 }, [channel.port2]);
      return channel.port1;
    } catch {
      try {
        channel.port1.close();
      } catch {
        // Ignore port close errors.
      }
      try {
        channel.port2.close();
      } catch {
        // Ignore port close errors.
      }
      return null;
    }
  };
  const modelsFlagActive = on.some((f) => f.name === 'models');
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
  let app: App;
  try {
    app = startApp(boot);
  } catch (err) {
    stopped = true;
    for (const s of stops.splice(0).reverse()) {
      try {
        s();
      } catch (e) {
        obs.error(e, { kind: 'skeleton.stop' });
      }
    }
    throw err;
  }
  if (on.length > 0) obs.event('skeleton.flags', { on: on.map((f) => f.name).join(',') });

  const hideSkeletonHud = opts.hud === false || on.some((f) => f.replacesSkeletonHud);
  const enableBareLaunchers =
    opts.hud !== false && on.some((f) => f.name === 'ui-onboarding-and-privacy');
  const activeFlagNames = new Set(on.map((f) => f.name));
  const explicitFlagNames = new Set(Array.isArray(app.address?.flags) ? app.address.flags : []);
  const applied = app.started.then(
    (ok) => {
      if (!ok || stopped) return false;
      stops.push(attachSkeletonCrashReportTags(app, on.length));
      stops.push(statusMessages(app, opts.message, !hideSkeletonHud));
      if (!hideSkeletonHud) {
        stops.push(
          statusLine(app, opts.statusParent ?? opts.canvas.parentElement ?? document.body),
        );
      }
      if (opts.hud !== false) {
        void import('../save-registry/persistence-ui.ts')
          .then(({ attachStoragePersistenceOptions }) => {
            if (stopped) return;
            stops.push(attachStoragePersistenceOptions());
          })
          .catch((err: unknown) => {
            if (!staleChunk.handleError(err, 'storage-persistence.load')) {
              obs.error(err, { kind: 'storage-persistence.load' });
            }
          });
        void import('../options-drawer/bindings-editor.ts')
          .then(({ attachBindingsEditorOptions }) => {
            if (stopped) return;
            stops.push(attachBindingsEditorOptions({ input: app.input }));
          })
          .catch((err: unknown) => {
            if (!staleChunk.handleError(err, 'bindings-editor.load')) {
              obs.error(err, { kind: 'bindings-editor.load' });
            }
          });
      }
      if (enableBareLaunchers) {
        const launchers = attachBareRootLaunchers(app, {
          openRenderPort,
          openSimPort,
          activeFlagNames: explicitFlagNames,
          injectDomUi: false,
        });
        stops.push(() => launchers.stop());
        if (!isFlagDisabled(requested, 'ui-tool-dock') && !activeFlagNames.has('ui-tool-dock')) {
          const lazyIds: readonly BareLauncherId[] = [
            'flight-autopilot',
            'craft',
            'digging',
            'world-markings',
            'building',
          ];
          const lazyLaunchers = Object.fromEntries(
            lazyIds.map((id) => [id, () => launchers.launch(id)]),
          );
          void import('../tool-dock/boot.ts')
            .then(({ attachToolDock }) => {
              if (stopped) return;
              const detachDock = attachToolDock(app, {
                lazyLaunchers,
                isLazyLoaded: (id) => launchers.isLoaded(id as BareLauncherId),
                activeFlagNames,
              });
              stops.push(detachDock);
            })
            .catch((err: unknown) => {
              if (!staleChunk.handleError(err, 'bare-launcher.tool-dock')) {
                obs.error(err, { kind: 'bare-launcher.tool-dock' });
              }
            });
        }
      }
      if (craftNeedsModelsPass && activeFlagNames.has('craft') && !modelsFlagActive) {
        const modelsPort = openRenderPort('__arcwardModelsPort');
        if (modelsPort) {
          void import('../craft/craft-models.ts')
            .then(({ attachCraftModels }) => {
              if (stopped) {
                try {
                  modelsPort.close();
                } catch {
                  // Ignore closed port errors during teardown.
                }
                return;
              }
              const ctrl = attachCraftModels(app, { renderPort: modelsPort });
              stops.push(() => ctrl.stop());
            })
            .catch((err: unknown) => {
              try {
                modelsPort.close();
              } catch {
                // Ignore closed port errors during teardown.
              }
              if (!staleChunk.handleError(err, 'craft.models.load')) {
                obs.error(err, { kind: 'craft.models.load' });
              }
            });
        }
      }
      return applyFlagsStaggered(on, app, {
        immediateNames: new Set(defaults),
        isStopped: () => stopped,
        onStop: (off) => stops.push(off),
        // One broken flag must not take the page down with it.
        onError: (e, f) => {
          if (!staleChunk.handleError(e, `flag.apply:${f.name}`)) {
            obs.error(e, { kind: 'flag.apply', flag: f.name });
          }
        },
      });
    },
    () => false,
  );

  const skeleton: Skeleton = {
    app,
    flags: on,
    applied,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const s of stops.splice(0).reverse()) {
        try {
          s();
        } catch (e) {
          obs.error(e, { kind: 'skeleton.stop' });
        }
      }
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
  if (
    !Number.isFinite(prev.pos.ts0) ||
    !Number.isFinite(prev.pos.s) ||
    !Number.isFinite(prev.pos.u) ||
    !Number.isFinite(prev.pos.h) ||
    !Number.isFinite(next.pos.ts0) ||
    !Number.isFinite(next.pos.s) ||
    !Number.isFinite(next.pos.u) ||
    !Number.isFinite(next.pos.h)
  ) {
    return 0;
  }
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
  const off = app.sim?.on('view', (m) => {
    if (!m?.pos) return;
    const t = performance.now();
    const finitePos =
      Number.isFinite(m.pos.ts0) &&
      Number.isFinite(m.pos.s) &&
      Number.isFinite(m.pos.u) &&
      Number.isFinite(m.pos.h);
    if (finitePos) {
      const cur = { pos: m.pos, t };
      if (last && t > last.t) {
        speed = viewSpeedMps(last, cur, app.spec?.circumferenceM);
      }
      last = cur;
    }
    let a = app.address;
    if (app.spec && finitePos) {
      try {
        a = addressFromView(app.spec, app.address, m);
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
