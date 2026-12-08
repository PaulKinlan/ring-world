// Pass discovery: every `src/<feature>/pass.ts` in this package is a pass, so adding one
// edits no list (plan section 8, docs/design/09).
//
// A pass module default-exports a RenderPassFactory (core render-pass.ts). It may also
// export `flag`: then the pass is created only when that flag is on (`?flags=<flag>`).
import type { RenderPassFactory } from '@arcward/core';

export interface PassModule {
  default: RenderPassFactory;
  /** The pass runs only when this flag is set. */
  flag?: string;
  /** Optional flags that suppress this pass when active (e.g. `atmo-hifi` supersedes M1 sky/atmosphere). */
  supersededBy?: readonly string[];
}

export interface PassEntry {
  /** Folder name, for errors before the pass has a name. */
  id: string;
  module: PassModule;
}

/** The pass modules found in this package, sorted by folder name (order comes from `order`). */
export function discoverPasses(): PassEntry[] {
  const found = import.meta.glob<PassModule>('../*/pass.ts', { eager: true });
  return Object.keys(found)
    .sort()
    .map((path) => ({
      id: path.split('/')[1] ?? path,
      module: found[path] as PassModule,
    }));
}

/** The entries that should run with these flags. */
export function enabledPasses(
  entries: readonly PassEntry[],
  flags: ReadonlySet<string>,
): PassEntry[] {
  return entries.filter(
    (e) =>
      (e.module.flag === undefined || flags.has(e.module.flag)) &&
      !(e.module.supersededBy?.some((f) => flags.has(f)) ?? false),
  );
}
