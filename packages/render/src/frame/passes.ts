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
  /**
   * Optional pass folder IDs superseded when this pass is enabled (e.g. `atmosphere-hifi`
   * replaces legacy M1 `sky` and `atmosphere` with `HifiSkyPass` and `AtmosphereHifiApplyPass`).
   */
  replaces?: readonly string[];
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

/** The entries that should run with these flags (omitting any entry superseded via `replaces`). */
export function enabledPasses(
  entries: readonly PassEntry[],
  flags: ReadonlySet<string>,
): PassEntry[] {
  const active = entries.filter((e) => e.module.flag === undefined || flags.has(e.module.flag));
  let suppressed: Set<string> | null = null;
  for (let i = 0; i < active.length; i++) {
    const rep = active[i]?.module.replaces;
    if (!rep || rep.length === 0) continue;
    suppressed ??= new Set<string>();
    for (let j = 0; j < rep.length; j++) {
      const id = rep[j];
      if (id !== undefined) suppressed.add(id);
    }
  }
  if (!suppressed) return active;
  return active.filter((e) => !suppressed.has(e.id));
}
