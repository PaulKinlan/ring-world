// Feature flags of the walking skeleton (task walking-skeleton, decision
// 2026-12-08-rr5-early-skeleton-and-deploy). Every task switches its work on in the real
// page behind `?flags=<name>` by adding one file, `src/flags/<task-id>.ts`, whose default
// export is a FeatureFlag. Files are found, not listed (docs/design/09), so no two tasks
// edit the same file. Task m1-integration deletes them one at a time as the work becomes
// the default. How to add one: docs/ops/skeleton.md.
import type { App, AppOptions } from '../app.ts';
import { yieldAnimationFrame } from './frame-yield.ts';

export interface FeatureFlag {
  /** The name in `?flags=`: lower-case letters, digits and dashes. */
  readonly name: string;
  /** The task that owns the work and this file (docs/tasks/<task>.md). */
  readonly task: string;
  /** One line: what switching it on does. */
  readonly turnsOn: string;
  /** True when this flag mounts its own overlay replacing the walking-skeleton hint and status bar. */
  readonly replacesSkeletonHud?: boolean;
  /** True when graduated to core default-on (opt out via `no-<name>` or `-<name>`). */
  readonly defaultEnabled?: boolean;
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
  if (
    !names ||
    typeof (names as Iterable<string>)[Symbol.iterator] !== 'function' ||
    !Array.isArray(all)
  ) {
    return [];
  }
  const want = new Set<string>();
  for (const name of names) {
    if (typeof name === 'string') want.add(name);
  }
  return all.filter((f) => {
    if (!f || typeof f !== 'object' || Array.isArray(f) || !Object.hasOwn(f, 'name')) {
      return false;
    }
    const name = f.name;
    if (typeof name !== 'string') return false;
    const defaultOn = Object.hasOwn(f, 'defaultEnabled') && f.defaultEnabled === true;
    return (want.has(name) || defaultOn) && !want.has(`no-${name}`) && !want.has(`-${name}`);
  });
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

function ownOpt<K extends keyof ApplyFlagsOptions>(
  opts: ApplyFlagsOptions,
  key: K,
): ApplyFlagsOptions[K] | undefined {
  return Object.hasOwn(opts, key) ? opts[key] : undefined;
}

function reportFlagError(
  onError: ApplyFlagsOptions['onError'],
  err: unknown,
  flag: FeatureFlag,
): void {
  if (typeof onError !== 'function') throw err;
  try {
    onError(err, flag);
  } catch {
    // Isolate throwing error reporters so remaining flags still apply.
  }
}

function safeIsStopped(isStopped: ApplyFlagsOptions['isStopped']): boolean {
  if (typeof isStopped !== 'function') return false;
  try {
    return Boolean(isStopped());
  } catch {
    return false;
  }
}

function safeImmediateHas(
  immediateNames: ApplyFlagsOptions['immediateNames'],
  name: string,
): boolean {
  if (!immediateNames || typeof immediateNames.has !== 'function') return false;
  try {
    return Boolean(immediateNames.has(name));
  } catch {
    return false;
  }
}

function runFlagApply(
  flag: FeatureFlag,
  app: App,
  isStopped: ApplyFlagsOptions['isStopped'],
  onStop: ApplyFlagsOptions['onStop'],
  onError: ApplyFlagsOptions['onError'],
): void {
  try {
    const off = flag.apply?.(app);
    if (typeof off === 'function') {
      if (safeIsStopped(isStopped)) {
        try {
          off();
        } catch (e) {
          if (typeof onError === 'function') reportFlagError(onError, e, flag);
        }
      } else if (typeof onStop === 'function') {
        try {
          onStop(off);
        } catch (e) {
          reportFlagError(onError, e, flag);
        }
      }
    }
  } catch (e) {
    reportFlagError(onError, e, flag);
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
  const safeOpts: ApplyFlagsOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const safeFlags = Array.isArray(flags) ? flags : [];
  const immediateNames = ownOpt(safeOpts, 'immediateNames');
  const rawMaxSyncOptIn = ownOpt(safeOpts, 'maxSyncOptIn');
  const maxSyncOptIn =
    typeof rawMaxSyncOptIn === 'number' && Number.isFinite(rawMaxSyncOptIn) && rawMaxSyncOptIn >= 0
      ? Math.floor(rawMaxSyncOptIn)
      : 2;
  const rawSliceSize = ownOpt(safeOpts, 'sliceSize');
  const sliceSize =
    typeof rawSliceSize === 'number' && Number.isFinite(rawSliceSize) && rawSliceSize >= 1
      ? Math.floor(rawSliceSize)
      : 1;
  const isStopped = ownOpt(safeOpts, 'isStopped');
  const onStop = ownOpt(safeOpts, 'onStop');
  const onError = ownOpt(safeOpts, 'onError');
  const rawYieldFrame = ownOpt(safeOpts, 'yieldFrame');
  const immediate: FeatureFlag[] = [];
  const deferred: FeatureFlag[] = [];
  let syncOptInCount = 0;

  for (const f of safeFlags) {
    if (!f || typeof f !== 'object' || Array.isArray(f) || typeof f.apply !== 'function') continue;
    const isImmediate = typeof f.name === 'string' && safeImmediateHas(immediateNames, f.name);
    if (isImmediate || syncOptInCount < maxSyncOptIn) {
      immediate.push(f);
      if (!isImmediate) syncOptInCount++;
    } else {
      deferred.push(f);
    }
  }

  for (const f of immediate) {
    if (safeIsStopped(isStopped)) return false;
    runFlagApply(f, app, isStopped, onStop, onError);
  }

  if (deferred.length === 0) {
    return !safeIsStopped(isStopped);
  }

  const yieldFn = typeof rawYieldFrame === 'function' ? rawYieldFrame : yieldAnimationFrame;
  return (async () => {
    for (let i = 0; i < deferred.length; i += sliceSize) {
      try {
        await yieldFn();
      } catch {
        // Degrade cleanly if a custom yield hook rejects rather than dropping remaining flags.
      }
      if (safeIsStopped(isStopped)) return false;
      const end = Math.min(deferred.length, i + sliceSize);
      for (let j = i; j < end; j++) {
        if (safeIsStopped(isStopped)) return false;
        runFlagApply(deferred[j] as FeatureFlag, app, isStopped, onStop, onError);
      }
    }
    return !safeIsStopped(isStopped);
  })();
}
