// Shared runtime types and pure selection/staggering helpers for skeleton feature flags.
// Separated from `flags.ts` so bare `/` boot entries do not statically pull `import.meta.glob`
// over all 170+ opt-in and `apply`-only flag files (#5374).
import { parseFlags } from '@arcward/core';
import type { FlagHubMilestoneId } from '@arcward/ui';
import type { App, AppOptions } from '../app.ts';
import { isSharedRoutePath } from '../base-path.ts';
import type { FlagLifecycleStage } from './flag-lifecycle.ts';
import { mountLazyFlag, yieldAnimationFrame } from './frame-yield.ts';

export { mountLazyFlag };

/**
 * Core boot/layout flags that must run synchronously on tick 0 when `immediateNames` is large;
 * remaining world/living-ring defaults stagger cleanly across yielded frames via `applyFlagsStaggered`.
 */
const CORE_IMMEDIATE_FLAGS = new Set([
  'ui-onboarding-and-privacy',
  'mobile-shell',
  'mobile-quality-tier',
  'input-touch-and-drag-look',
  'ui-mobile-layout',
  'ui-tool-dock',
  'class-atmosphere',
]);
const LARGE_IMMEDIATE_BATCH_THRESHOLD = 6;
const MAX_NON_CORE_IMMEDIATE = 4;
const DEFAULT_IMMEDIATE_SLICE_BUDGET_MS = 10;

/**
 * How a flag appears in the settings UI (the Flag Hub). A flag without one still appears, under "Other Registered Flags" with a label made from its name and its `turnsOn` as the description.
 */
export interface FlagHubListing {
  /** The name shown on the toggle. */
  readonly label: string;
  /** The milestone group the toggle sits under. */
  readonly milestone: FlagHubMilestoneId;
  /** What the toggle says it does; defaults to the flag's `turnsOn`. */
  readonly description?: string;
  /** Flags that are switched on together with this one when it is toggled on in the settings UI. */
  readonly implies?: readonly string[];
}

/**
 * The sets of flags that are on by default, each with its own rules (`default-flags.ts` holds what each group does: the umbrella opt-out that switches it off, whether a low-quality start or `no-render-hifi` drops it). A flag belongs to at most one group.
 */
export type DefaultGroup =
  | 'baseline-render'
  | 'm15-hifi'
  | 'core'
  | 'living-ring'
  | 'world-objects'
  | 'docked-tools'
  | 'scenery'
  | 'bare-root-lazy';

/**
 * Where a flag that is on by default is listed. The flag's own file is the definition: the default-on lists (`SKELETON_DEFAULT_FLAGS` and the group constants in `wire.ts`) are derived from it.
 */
export interface FlagDefaults {
  /** The default-on group the flag belongs to. */
  readonly group: DefaultGroup;
  /** Position among the group's flags, ascending: the order the resolved default list keeps. Unique within a group (a collision throws when the lists are derived). */
  readonly order: number;
}

export interface BootWorkerPortSpec {
  readonly worker: 'render' | 'sim' | 'worldgen';
  readonly token: string;
  readonly unlessFlag?: string;
}

export interface FeatureFlag {
  /** The name in `?flags=`: lower-case letters, digits and dashes. */
  readonly name: string;
  /** The task that owns the work and this file (docs/tasks/<task>.md). */
  readonly task: string;
  /** One line: what switching it on does. */
  readonly turnsOn: string;
  /** Where the settings UI lists this flag; see {@link FlagHubListing}. */
  readonly hub?: FlagHubListing;
  /**
   * Set when the flag is on by default and its name must reach the workers (`resolveSkeletonDefaultFlags`). Not the same as `defaultEnabled`, which only makes `flagsOn` apply this file's `apply()` with no name in the flag list.
   */
  readonly defaults?: FlagDefaults;
  /** True when this flag mounts its own overlay replacing the walking-skeleton hint and status bar. */
  readonly replacesSkeletonHud?: boolean;
  /** True when graduated to core default-on (opt out via `no-<name>` or `-<name>`). */
  readonly defaultEnabled?: boolean;
  /** Governance lifecycle stage (`apps/web/src/skeleton/flag-lifecycle.ts`). */
  readonly stage?: FlagLifecycleStage;
  /** Tracking GitHub issue number; required for `'experimental'` and `'deprecated'` flags. */
  readonly ownerIssue?: number;
  /** Optional target review ISO date (`YYYY-MM-DD`). */
  readonly reviewBy?: string;
  /** Declarative worker MessageChannel specs wired at boot without eager `configure()` (#6296). */
  readonly bootPorts?: readonly BootWorkerPortSpec[];
  /** Static worker flags added to `boot.workerFlags` unless opted out (`no-<f>` / `-<f>`) (#6296). */
  readonly bootWorkerFlags?: readonly string[];
  /** Static worker flags stripped from `boot.workerFlags` when this flag is active (#6328). */
  readonly bootStripWorkerFlags?: readonly string[];
  /** Declarative `opts.enableSmartQualityDefault = true` before boot (#6328). */
  readonly bootEnableSmartQualityDefault?: boolean;
  /** True when this flag activates only on `/w/` shared-world routes (#6296). */
  readonly sharedRouteOnly?: boolean;
  /** True when eager pre-boot `configure()` is needed only on mobile/coarse-pointer or `?flags=` (#6328). */
  readonly coarsePointerOnly?: boolean;
  /**
   * Before boot: change the options the page starts with. Runs synchronously.
   * May return a teardown callback that runs on `skeleton.stop()` even if boot fails
   * or `stop()` is called before `app.started` resolves.
   */
  configure?(opts: AppOptions): (() => void) | undefined;
  /**
   * After the workers have started: switch the work on in the running page. May return
   * a function that switches it off again. Keep heavy code behind a dynamic `import()`
   * in here, because every flag file is part of the page's main bundle.
   */
  apply?(app: App): (() => void) | undefined;
}

/**
 * The flags switched on by `names`. Names with no file here are not errors: packages also
 * check flags themselves (render passes, `fly` in sim), and those need no file.
 */
export function flagsOn(names: Iterable<string>, all: readonly FeatureFlag[]): FeatureFlag[] {
  if (!names || !Array.isArray(all)) return [];
  const want = new Set(names);
  return all.filter(
    (f) =>
      (want.has(f.name) || f.defaultEnabled === true) &&
      !want.has(`no-${f.name}`) &&
      !want.has(`-${f.name}`),
  );
}

export interface ApplyFlagsOptions {
  /** Flags that must apply immediately without yielding (e.g. default skeleton flags). */
  readonly immediateNames?: ReadonlySet<string>;
  /** Non-default `apply()` flags allowed synchronously before yielding (default 2). */
  readonly maxSyncOptIn?: number;
  /** Number of staggered opt-in `apply()` calls per yielded slice (default 1). */
  readonly sliceSize?: number;
  /** Returns true if shutdown has started so remaining deferred flags abort cleanly. */
  readonly isStopped?: () => boolean;
  /** Registers teardown callbacks returned by each `flag.apply(app)`. */
  readonly onStop?: (fn: () => void) => void;
  /** Isolates exceptions thrown by an individual flag's `apply(app)`. */
  readonly onError?: (err: unknown, flag: FeatureFlag) => void;
  /** Maximum ms spent per immediate/staggered flag slice before yielding (default 10 ms; <= 0 disables). */
  readonly sliceBudgetMs?: number;
  /** Optional yield override for deterministic unit tests. */
  readonly yieldFrame?: () => Promise<void>;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function reportFlagError(
  onError: ApplyFlagsOptions['onError'],
  err: unknown,
  flag: FeatureFlag,
): void {
  if (!onError) throw err;
  try {
    onError(err, flag);
  } catch {
    // Isolate throwing error reporters so remaining flags still apply.
  }
}

function safeIsStopped(opts: ApplyFlagsOptions): boolean {
  if (typeof opts.isStopped !== 'function') return false;
  try {
    return Boolean(opts.isStopped());
  } catch {
    return false;
  }
}

function runFlagApply(flag: FeatureFlag, app: App, opts: ApplyFlagsOptions): void {
  try {
    const off = flag.apply?.(app);
    if (typeof off === 'function') {
      if (safeIsStopped(opts)) {
        try {
          off();
        } catch (e) {
          if (opts.onError) reportFlagError(opts.onError, e, flag);
        }
      } else {
        try {
          opts.onStop?.(off);
        } catch (e) {
          reportFlagError(opts.onError, e, flag);
        }
      }
    }
  } catch (e) {
    reportFlagError(opts.onError, e, flag);
  }
}

/**
 * Applies active feature flags while preventing large multi-flag showcases from stacking
 * 15+ lazy `import()` evaluations into one >50 ms animation frame.
 * Default flags and small opt-in sets (`<= maxSyncOptIn`) run synchronously with zero delay.
 */
export function applyFlagsStaggered(
  flags: readonly FeatureFlag[],
  app: App,
  opts: ApplyFlagsOptions = {},
): boolean | Promise<boolean> {
  const safeOpts: ApplyFlagsOptions = opts && typeof opts === 'object' ? opts : {};
  const safeFlags = Array.isArray(flags) ? flags : [];
  const immediateNames = safeOpts.immediateNames;
  const maxSyncOptIn =
    typeof safeOpts.maxSyncOptIn === 'number' &&
    Number.isFinite(safeOpts.maxSyncOptIn) &&
    safeOpts.maxSyncOptIn >= 0
      ? Math.floor(safeOpts.maxSyncOptIn)
      : 2;
  const sliceSize =
    typeof safeOpts.sliceSize === 'number' &&
    Number.isFinite(safeOpts.sliceSize) &&
    safeOpts.sliceSize >= 1
      ? Math.floor(safeOpts.sliceSize)
      : 1;
  const allImmediate: FeatureFlag[] = [];
  const deferred: FeatureFlag[] = [];
  let syncOptInCount = 0;

  for (const f of safeFlags) {
    if (!f || typeof f.apply !== 'function') continue;
    if (immediateNames?.has(f.name) || syncOptInCount < maxSyncOptIn) {
      allImmediate.push(f);
      if (!immediateNames?.has(f.name)) syncOptInCount++;
    } else {
      deferred.push(f);
    }
  }

  let immediate = allImmediate;
  if (allImmediate.length > LARGE_IMMEDIATE_BATCH_THRESHOLD) {
    const coreImmediate: FeatureFlag[] = [];
    const nonCoreImmediate: FeatureFlag[] = [];
    const overflowImmediate: FeatureFlag[] = [];
    for (const f of allImmediate) {
      if (CORE_IMMEDIATE_FLAGS.has(f.name)) {
        coreImmediate.push(f);
      } else if (nonCoreImmediate.length < MAX_NON_CORE_IMMEDIATE) {
        nonCoreImmediate.push(f);
      } else {
        overflowImmediate.push(f);
      }
    }
    immediate = [...coreImmediate, ...nonCoreImmediate];
    deferred.unshift(...overflowImmediate);
  }

  const rawBudget = safeOpts.sliceBudgetMs;
  const sliceBudgetMs =
    rawBudget === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : typeof rawBudget === 'number' && Number.isFinite(rawBudget)
        ? rawBudget
        : DEFAULT_IMMEDIATE_SLICE_BUDGET_MS;
  const useTimeSlice = Number.isFinite(sliceBudgetMs) && sliceBudgetMs > 0;

  let sliceStartMs = useTimeSlice ? nowMs() : 0;
  let immediateSplitIndex = immediate.length;
  for (let i = 0; i < immediate.length; i++) {
    if (safeIsStopped(safeOpts)) return false;
    runFlagApply(immediate[i] as FeatureFlag, app, safeOpts);
    if (useTimeSlice && i + 1 < immediate.length && nowMs() - sliceStartMs >= sliceBudgetMs) {
      immediateSplitIndex = i + 1;
      break;
    }
  }

  const remainingImmediate = immediate.slice(immediateSplitIndex);
  if (remainingImmediate.length === 0 && deferred.length === 0) {
    return !safeIsStopped(safeOpts);
  }

  const yieldFn =
    typeof safeOpts.yieldFrame === 'function' ? safeOpts.yieldFrame : yieldAnimationFrame;
  return (async () => {
    const drainSliced = async (
      list: readonly FeatureFlag[],
      maxBatch: number,
    ): Promise<boolean> => {
      for (let i = 0; i < list.length; ) {
        try {
          await yieldFn();
        } catch {
          // Degrade cleanly if a custom yield hook rejects rather than dropping remaining flags.
        }
        if (safeIsStopped(safeOpts)) return false;
        sliceStartMs = useTimeSlice ? nowMs() : 0;
        const end = Math.min(list.length, i + maxBatch);
        while (i < end) {
          if (safeIsStopped(safeOpts)) return false;
          runFlagApply(list[i] as FeatureFlag, app, safeOpts);
          i++;
          if (useTimeSlice && i < end && nowMs() - sliceStartMs >= sliceBudgetMs) break;
        }
      }
      return true;
    };
    if (
      remainingImmediate.length > 0 &&
      !(await drainSliced(remainingImmediate, remainingImmediate.length))
    ) {
      return false;
    }
    return drainSliced(deferred, sliceSize);
  })();
}

interface PendingBootPortEntry {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  transferred: boolean;
  claimed: boolean;
}

export interface BootHostMeta {
  /** The sim worker may be created after startApp returns. */
  readonly getSimWorker?: () => Worker | null;
  readonly canvas?: HTMLElement;
  readonly hasWebGPU?: boolean;
}

const portsByHost = new WeakMap<object, Map<string, PendingBootPortEntry>>();
const pendingPortsByToken = new Map<string, PendingBootPortEntry[]>();
const initialSearchByHost = new WeakMap<object, string>();
const hostMetaByApp = new WeakMap<object, BootHostMeta>();
let lastConfiguredSearch: string | undefined;

function readGlobalLoc(key: 'pathname' | 'search'): string {
  try {
    if (typeof window !== 'undefined' && typeof window.location?.[key] === 'string') {
      return window.location[key];
    }
    if (typeof globalThis.location?.[key] === 'string') {
      return globalThis.location[key];
    }
  } catch {
    // Ignore restricted host location accessors.
  }
  return key === 'pathname' ? '/r/' : '';
}

function isFlagOptedOut(
  req: ReadonlySet<string>,
  existing: readonly string[],
  name: string,
): boolean {
  const no = `no-${name}`;
  const minus = `-${name}`;
  return req.has(no) || req.has(minus) || existing.includes(no) || existing.includes(minus);
}

/** Closes a `MessagePort` safely, ignoring already-closed or transferred port errors. */
export function closeBootPortQuietly(port: MessagePort | null | undefined): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

/**
 * Applies declarative `bootWorkerFlags` and `bootPorts` from `BootFlagDescriptor` / `FeatureFlag`
 * before `startApp(boot)` runs, returning a teardown function for untransferred/unclaimed ports.
 */
export function configureDeclarativeBoot(
  spec: Pick<
    FeatureFlag,
    | 'bootPorts'
    | 'bootWorkerFlags'
    | 'bootStripWorkerFlags'
    | 'bootEnableSmartQualityDefault'
    | 'sharedRouteOnly'
  >,
  boot: AppOptions,
): (() => void) | undefined {
  const hasPorts = Array.isArray(spec.bootPorts) && spec.bootPorts.length > 0;
  const hasWorkerFlags = Array.isArray(spec.bootWorkerFlags) && spec.bootWorkerFlags.length > 0;
  const hasStripWorkerFlags =
    Array.isArray(spec.bootStripWorkerFlags) && spec.bootStripWorkerFlags.length > 0;
  const setSmartDefault = spec.bootEnableSmartQualityDefault === true;
  if (!hasPorts && !hasWorkerFlags && !hasStripWorkerFlags && !setSmartDefault) return undefined;

  if (spec.sharedRouteOnly) {
    const pathname = boot.location?.pathname ?? readGlobalLoc('pathname');
    if (!isSharedRoutePath(pathname)) return undefined;
  }

  const search = boot.location?.search ?? readGlobalLoc('search');
  lastConfiguredSearch = search;
  if (typeof boot === 'object' && boot !== null) {
    initialSearchByHost.set(boot, search);
  }
  const req = parseFlags(search);

  if (spec.sharedRouteOnly && isFlagOptedOut(req, boot.workerFlags ?? [], 'shared-worlds')) {
    return undefined;
  }

  let smartUndo: (() => void) | undefined;
  if (setSmartDefault) {
    const hadField = Object.hasOwn(boot, 'enableSmartQualityDefault');
    const prev = boot.enableSmartQualityDefault;
    boot.enableSmartQualityDefault = true;
    smartUndo = () => {
      if (hadField) {
        boot.enableSmartQualityDefault = prev;
      } else {
        delete boot.enableSmartQualityDefault;
      }
    };
  }

  if (hasWorkerFlags && spec.bootWorkerFlags) {
    const existing = boot.workerFlags ?? [];
    const next = [...existing];
    for (const wf of spec.bootWorkerFlags) {
      if (!isFlagOptedOut(req, existing, wf) && !next.includes(wf)) {
        next.push(wf);
      }
    }
    boot.workerFlags = next;
  }

  if (hasStripWorkerFlags && spec.bootStripWorkerFlags && Array.isArray(boot.workerFlags)) {
    const strip = new Set(spec.bootStripWorkerFlags);
    boot.workerFlags = boot.workerFlags.filter((f) => !strip.has(f));
  }

  if (!hasPorts || !spec.bootPorts || typeof MessageChannel !== 'function') {
    return smartUndo;
  }

  const created: Array<{
    readonly token: string;
    readonly worker: BootWorkerPortSpec['worker'];
    readonly entry: PendingBootPortEntry;
  }> = [];
  let hostMap = typeof boot === 'object' && boot !== null ? portsByHost.get(boot) : undefined;
  if (!hostMap && typeof boot === 'object' && boot !== null) {
    hostMap = new Map();
    portsByHost.set(boot, hostMap);
  }

  for (const portSpec of spec.bootPorts) {
    if (
      portSpec.unlessFlag &&
      (req.has(portSpec.unlessFlag) ||
        isFlagOptedOut(req, boot.workerFlags ?? [], portSpec.unlessFlag))
    ) {
      continue;
    }
    const ch = new MessageChannel();
    const entry: PendingBootPortEntry = {
      port1: ch.port1,
      port2: ch.port2,
      transferred: false,
      claimed: false,
    };
    created.push({ token: portSpec.token, worker: portSpec.worker, entry });
    hostMap?.set(portSpec.token, entry);
    let list = pendingPortsByToken.get(portSpec.token);
    if (!list) {
      list = [];
      pendingPortsByToken.set(portSpec.token, list);
    }
    list.push(entry);
  }

  if (created.length === 0) return smartUndo;

  const baseWorkers = boot.workers;
  if (typeof baseWorkers === 'function') {
    boot.workers = (kind, index) => {
      const worker = baseWorkers(kind, index);
      for (const item of created) {
        if (kind === item.worker && !item.entry.transferred) {
          item.entry.transferred = true;
          try {
            worker.postMessage({ [item.token]: true, port: item.entry.port2 }, [item.entry.port2]);
          } catch {
            closeBootPortQuietly(item.entry.port2);
          }
        }
      }
      return worker;
    };
  }

  return () => {
    smartUndo?.();
    for (const item of created) {
      if (hostMap?.get(item.token) === item.entry) hostMap.delete(item.token);
      const list = pendingPortsByToken.get(item.token);
      if (list) {
        const idx = list.indexOf(item.entry);
        if (idx >= 0) list.splice(idx, 1);
        if (list.length === 0) pendingPortsByToken.delete(item.token);
      }
      if (!item.entry.claimed) closeBootPortQuietly(item.entry.port1);
      if (!item.entry.transferred) closeBootPortQuietly(item.entry.port2);
    }
  };
}

/** Links boot-configured declarative ports, host metadata, and initial query search onto the started `App`. */
export function linkBootPortsToApp(
  boot: AppOptions,
  app: App,
  resolvedSearch?: string,
  getSimWorker?: () => Worker | null,
): void {
  const hostMap = portsByHost.get(boot);
  if (hostMap) portsByHost.set(app, hostMap);
  const search = resolvedSearch ?? initialSearchByHost.get(boot) ?? boot.location?.search;
  if (search !== undefined) initialSearchByHost.set(app, search);
  if (typeof app === 'object' && app !== null) {
    const canvas = (boot as { readonly canvas?: HTMLElement }).canvas;
    const hasWebGPU = (boot as { readonly hasWebGPU?: boolean }).hasWebGPU;
    hostMetaByApp.set(app, {
      ...(getSimWorker ? { getSimWorker } : {}),
      ...(canvas ? { canvas } : {}),
      ...(hasWebGPU !== undefined ? { hasWebGPU } : {}),
    });
  }
}

/** Returns host metadata captured by the skeleton that started `app`. */
export function getBootHostMeta(app: App | null | undefined): BootHostMeta | undefined {
  return app && typeof app === 'object' ? hostMetaByApp.get(app) : undefined;
}

/** Claims the `MessagePort` (`port1`) opened at boot for `token`, or `null` when unavailable. */
export function claimBootPort(app: App | null | undefined, token: string): MessagePort | null {
  if (app && typeof app === 'object') {
    const hostMap = portsByHost.get(app);
    const hosted = hostMap?.get(token);
    if (hosted) {
      hostMap?.delete(token);
      hosted.claimed = true;
      const list = pendingPortsByToken.get(token);
      if (list) {
        const idx = list.indexOf(hosted);
        if (idx >= 0) list.splice(idx, 1);
        if (list.length === 0) pendingPortsByToken.delete(token);
      }
      return hosted.port1;
    }
  }
  const list = pendingPortsByToken.get(token);
  const pending = list?.shift();
  if (list && list.length === 0) pendingPortsByToken.delete(token);
  if (!pending) return null;
  pending.claimed = true;
  return pending.port1;
}

/** Returns the initial `location.search` captured at boot for `app`, falling back cleanly. */
export function getBootInitialSearch(app: App | null | undefined): string {
  if (app && typeof app === 'object') {
    const captured = initialSearchByHost.get(app);
    if (captured !== undefined) return captured;
  }
  return lastConfiguredSearch ?? readGlobalLoc('search');
}

/** Whether `flag` performs boot-time configure work (imperative `configure()` or declarative boot ports/flags). */
export function hasBootConfigure(
  flag:
    | Pick<
        FeatureFlag,
        | 'configure'
        | 'bootPorts'
        | 'bootWorkerFlags'
        | 'bootStripWorkerFlags'
        | 'bootEnableSmartQualityDefault'
      >
    | null
    | undefined,
): boolean {
  return Boolean(
    flag &&
      (typeof flag.configure === 'function' ||
        (flag.bootPorts?.length ?? 0) > 0 ||
        (flag.bootWorkerFlags?.length ?? 0) > 0 ||
        (flag.bootStripWorkerFlags?.length ?? 0) > 0 ||
        flag.bootEnableSmartQualityDefault === true),
  );
}
