// Zero-glob pass metadata types and flag filtering shared by `passes.ts`, `renderer.ts`,
// and per-pass tests so tests do not eagerly pull all `src/*/pass.ts` modules via `import.meta.glob`.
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
