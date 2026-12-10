// Pass discovery: every `src/<feature>/pass.ts` in this package is a pass, so adding one
// edits no list (plan section 8, docs/design/09).
//
// A pass module default-exports a RenderPassFactory (core render-pass.ts). It may also
// export `flag`: then the pass is created only when that flag is on (`?flags=<flag>`).
//
// NOTE: `discoverPasses()` uses an eager `import.meta.glob` for synchronous tests and docs
// verification. Runtime `Renderer` uses `discoverLazyPasses()` (`./passes-lazy.ts`) so dormant
// optional passes stay in split on-demand chunks off bare-`/` render worker boot (#4765).
import type { PassEntry, PassModule } from './pass-filter.ts';

export {
  CLOSED_CYLINDER_AUTO_FLAGS,
  enabledLazyPasses,
  enabledPasses,
  isClosedCylinderRing,
  isPassEnabled,
  type LazyPassEntry,
  type PassEntry,
  type PassMeta,
  type PassModule,
} from './pass-filter.ts';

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
