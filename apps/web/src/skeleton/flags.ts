// Feature flags of the walking skeleton (task walking-skeleton, decision
// 2026-12-08-rr5-early-skeleton-and-deploy). Every task switches its work on in the real
// page behind `?flags=<name>` by adding one file, `src/flags/<task-id>.ts`, whose default
// export is a FeatureFlag. Files are found, not listed (docs/design/09), so no two tasks
// edit the same file. Task m1-integration deletes them one at a time as the work becomes
// the default. How to add one: docs/ops/skeleton.md.
import type { FeatureFlag } from './flag-helpers.ts';

export type {
  ApplyFlagsOptions,
  DefaultGroup,
  FeatureFlag,
  FlagDefaults,
  FlagHubListing,
} from './flag-helpers.ts';
export { applyFlagsStaggered, flagsOn, mountLazyFlag } from './flag-helpers.ts';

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
