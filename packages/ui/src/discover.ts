// Auto-discovers every panel under `panels/*/panel.ts` (#1117).
// Kept separate from `mount.ts` so callers that only import `mountUi` tree-shake the eager glob.
import type { Panel } from './types.ts';

/** Every panel in `panels/<name>/panel.ts`, sorted by area order then id. */
export function discoverPanels(): Panel[] {
  const mods = import.meta.glob<{ default: Panel }>('./panels/*/panel.ts', { eager: true });
  return Object.values(mods)
    .map((m) => m.default)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}
