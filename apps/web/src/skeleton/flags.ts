// Feature flags of the walking skeleton (task walking-skeleton, decision
// 2026-12-08-rr5-early-skeleton-and-deploy). Every task switches its work on in the real
// page behind `?flags=<name>` by adding one file, `src/flags/<task-id>.ts`, whose default
// export is a FeatureFlag. Files are found, not listed (docs/design/09), so no two tasks
// edit the same file. Task m1-integration deletes them one at a time as the work becomes
// the default. How to add one: docs/ops/skeleton.md.
import type { FlagHubMilestoneId } from '@arcward/ui';
import type { App, AppOptions } from '../app.ts';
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

const NAME = /^[a-z0-9-]+$/;

/** Every flag file under src/flags/, keyed by its path. */
const found = import.meta.glob<FeatureFlag>(['../flags/*.ts', '!../flags/*.test.ts'], {
  eager: true,
  import: 'default',
});

/**
 * The flags in `modules` (default: src/flags/), sorted by name. Throws on a file with no
 * default export, a bad name, or two files claiming one name, so a mistake fails the
 * tests rather than silently doing nothing on the preview.
 */
export function allFlags(modules: Record<string, FeatureFlag | undefined> = found): FeatureFlag[] {
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return [];
  const byName = new Map<string, string>();
  const out: FeatureFlag[] = [];
  for (const [path, flag] of Object.entries(modules)) {
    if (!flag || typeof flag !== 'object' || Array.isArray(flag)) {
      throw new TypeError(`${path}: a flag file must default-export a FeatureFlag`);
    }
    const rawName = Object.hasOwn(flag, 'name') ? flag.name : undefined;
    if (typeof rawName !== 'string' || !NAME.test(rawName)) {
      throw new TypeError(`${path}: bad flag name "${String(rawName)}"`);
    }
    const other = byName.get(rawName);
    if (other) throw new TypeError(`${path}: flag "${rawName}" is already defined by ${other}`);
    byName.set(rawName, path);
    out.push(flag);
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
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
  /** Optional yield override for deterministic unit tests. */
  readonly yieldFrame?: () => Promise<void>;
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

  for (const f of immediate) {
    if (safeIsStopped(safeOpts)) return false;
    runFlagApply(f, app, safeOpts);
  }

  if (deferred.length === 0) {
    return !safeIsStopped(safeOpts);
  }

  const yieldFn =
    typeof safeOpts.yieldFrame === 'function' ? safeOpts.yieldFrame : yieldAnimationFrame;
  return (async () => {
    for (let i = 0; i < deferred.length; i += sliceSize) {
      try {
        await yieldFn();
      } catch {
        // Degrade cleanly if a custom yield hook rejects rather than dropping remaining flags.
      }
      if (safeIsStopped(safeOpts)) return false;
      const end = Math.min(deferred.length, i + sliceSize);
      for (let j = i; j < end; j++) {
        if (safeIsStopped(safeOpts)) return false;
        runFlagApply(deferred[j] as FeatureFlag, app, safeOpts);
      }
    }
    return !safeIsStopped(safeOpts);
  })();
}
