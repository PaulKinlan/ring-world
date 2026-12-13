// Helpers for forwarding `@arcward/worldgen` `#5671` `MorphologyGenome` payloads and
// resolving the `?flags=no-modular-fauna` A/B opt-out across main-thread & worker boundaries.
import { parseFlags } from '@arcward/core';
import type { FaunaCatalog } from '@arcward/worldgen';
import type { FaunaSpeciesRenderSpec } from './render-bridge.ts';

/** Flag opt-out disabling procedural modular `MorphologyGenome` spline-kit fauna meshes (#5675, #5744). */
export const NO_MODULAR_FAUNA_FLAG = 'no-modular-fauna';

/** Builds render-worker species descriptors, forwarding `#5671` `MorphologyGenome` when present. */
export function buildFaunaRenderSpecs(catalog: FaunaCatalog): FaunaSpeciesRenderSpec[] {
  return catalog.species.map((sp) => ({
    id: sp.id,
    bodyPlan: sp.bodyPlan,
    ...(sp.morphology ? { morphology: sp.morphology } : {}),
    bodyLengthM: sp.bodyLengthM,
    shoulderHeightM: sp.shoulderHeightM,
    cruiseSpeedMps: sp.cruiseSpeedMps,
    baseRgb: sp.baseRgb,
    accentRgb: sp.accentRgb,
  }));
}

/** True when `?flags=no-modular-fauna` is active on `app.flags`, `app.address.flags`, or URL search. */
export function hasNoModularFaunaFlag(
  app: {
    readonly flags?: readonly string[];
    readonly address?: { readonly flags?: readonly string[] };
  },
  win?: Pick<Window, 'location'> | Window,
): boolean {
  if (Array.isArray(app.flags) && app.flags.includes(NO_MODULAR_FAUNA_FLAG)) return true;
  if (Array.isArray(app.address?.flags) && app.address.flags.includes(NO_MODULAR_FAUNA_FLAG)) {
    return true;
  }
  const winSearch = win && typeof win === 'object' ? win.location?.search : undefined;
  const globalSearch =
    typeof globalThis.location?.search === 'string' ? globalThis.location.search : '';
  const search = typeof winSearch === 'string' ? winSearch : globalSearch;
  return search.includes(NO_MODULAR_FAUNA_FLAG) && parseFlags(search).has(NO_MODULAR_FAUNA_FLAG);
}

/** True when a render-worker `init` message carries `?flags=no-modular-fauna`. */
export function hasNoModularFaunaInitFlag(init: unknown): boolean {
  return (
    !!init &&
    typeof init === 'object' &&
    Array.isArray((init as { readonly flags?: unknown }).flags) &&
    (init as { readonly flags: readonly unknown[] }).flags.includes(NO_MODULAR_FAUNA_FLAG)
  );
}
