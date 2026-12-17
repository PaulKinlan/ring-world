import { type Bindings, defaultBindings, parseBindingsPayload } from '@arcward/input';
import type { App } from '../app.ts';
import { flagsOn } from '../skeleton/flag-helpers.ts';
import { bootFlagPlaceholders } from '../skeleton/flag-manifest.ts';
import type { CommandState } from './catalog.ts';

export function eventBindings(event: Event): Bindings | null {
  const detail = (event as CustomEvent<{ bindings?: unknown }>).detail;
  const bindings = detail && typeof detail === 'object' ? detail.bindings : undefined;
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) return null;
  const parsed = parseBindingsPayload({ version: 1, bindings }, defaultBindings);
  return parsed.ok ? parsed.bindings : null;
}

/** Snapshot page flags once, but re-read modal context and mode on each open/search. */
export function commandRuntime(app: App, doc?: Document, win?: Window) {
  // app.flags includes worker defaults but not defaultEnabled page-only tools
  // such as Photo Mode and Live Presence. Resolve descriptors, never feature boots.
  const flags = flagsOn(app.flags ?? [], bootFlagPlaceholders()).map((flag) => flag.name);
  type Layout = NonNullable<CommandState['layout']>;
  let layout: Layout | undefined;
  let requested = false;
  return {
    snapshot(): CommandState {
      const mode = app.readCurrentView?.()?.mode;
      return {
        flags,
        ...(mode && { mode }),
        ...(layout && { layout }),
        building: Boolean(doc?.querySelector?.('.aw-bld-reticle:not([hidden])')),
      };
    },
    async primeLayout(refresh: () => void) {
      if (requested) return;
      requested = true;
      const nav = win?.navigator as
        | (Navigator & { keyboard?: { getLayoutMap?(): Promise<Layout> } })
        | undefined;
      try {
        layout = await nav?.keyboard?.getLayoutMap?.();
      } catch {
        // Optional permission denied: keep the physical US labels.
      }
      if (layout) refresh();
    },
  };
}
