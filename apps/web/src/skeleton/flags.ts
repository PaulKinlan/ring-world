// Feature flags of the walking skeleton (task walking-skeleton, decision
// 2026-12-08-rr5-early-skeleton-and-deploy). Every task switches its work on in the real
// page behind `?flags=<name>` by adding one file, `src/flags/<task-id>.ts`, whose default
// export is a FeatureFlag. Files are found, not listed (docs/design/09), so no two tasks
// edit the same file. Task m1-integration deletes them one at a time as the work becomes
// the default. How to add one: docs/ops/skeleton.md.
import type { App, AppOptions } from '../app.ts';

export interface FeatureFlag {
  /** The name in `?flags=`: lower-case letters, digits and dashes. */
  readonly name: string;
  /** The task that owns the work and this file (docs/tasks/<task>.md). */
  readonly task: string;
  /** One line: what switching it on does. */
  readonly turnsOn: string;
  /** True when this flag mounts its own overlay replacing the walking-skeleton hint and status bar. */
  readonly replacesSkeletonHud?: boolean;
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
  const byName = new Map<string, string>();
  const out: FeatureFlag[] = [];
  for (const [path, flag] of Object.entries(modules)) {
    if (!flag || typeof flag !== 'object') {
      throw new TypeError(`${path}: a flag file must default-export a FeatureFlag`);
    }
    if (!NAME.test(flag.name)) throw new TypeError(`${path}: bad flag name "${flag.name}"`);
    const other = byName.get(flag.name);
    if (other) throw new TypeError(`${path}: flag "${flag.name}" is already defined by ${other}`);
    byName.set(flag.name, path);
    out.push(flag);
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The flags switched on by `names`. Names with no file here are not errors: packages also
 * check flags themselves (render passes, `fly` in sim), and those need no file.
 */
export function flagsOn(names: Iterable<string>, all: readonly FeatureFlag[]): FeatureFlag[] {
  const want = new Set(names);
  return all.filter((f) => want.has(f.name));
}
