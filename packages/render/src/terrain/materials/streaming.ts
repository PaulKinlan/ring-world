// Active-province-scoped surface streaming helpers (Design 71 §2.6, task
// `surfaces-alien-ring-native-pack`, #5647). Keeps initial per-player downloads within
// <= 4.5 MB (1K BC5) / <= 16.0 MB (2K BC5) while lazily streaming additional layers on
// province transitions without growing `library.ts` past its LOC ceiling.

import {
  FOUNDATION_SURFACE_ID,
  SURFACE_INDEX,
  type SurfaceFormat,
  type SurfaceId,
  type SurfaceManifest,
  type SurfaceTier,
} from './manifest.ts';
import { type ProvinceSurfaceSet, prioritizedSurfaceIds } from './provinces.ts';

/** Streaming scope for `SurfaceLibrary`: active province only (default) or full 19-surface library. */
export type SurfaceStreamScope = 'province' | 'all';

/** Initial active-province download budgets (Design 71 §2.6). */
export const ACTIVE_PROVINCE_1K_MAX_BYTES = 4_500_000;
export const ACTIVE_PROVINCE_2K_MAX_BYTES = 16_000_000;

/**
 * Returns the deduplicated surface IDs required to render `province` (its 4 terrain slots, its
 * snow slot, and optionally the Builder foundation alloy layer for `materialId == 5u` exposures).
 */
export function activeProvinceSurfaceIds(
  province: ProvinceSurfaceSet,
  includeFoundation = true,
): readonly SurfaceId[] {
  const seen = new Set<SurfaceId>();
  const out: SurfaceId[] = [];
  const raw: SurfaceId[] = includeFoundation
    ? [...province.layers, province.snowLayer, FOUNDATION_SURFACE_ID]
    : [...province.layers, province.snowLayer];
  for (const id of raw) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** Resolves the ordered target surface IDs to stream for `scope`, prioritizing any `priorityIds`. */
export function targetSurfaceIdsForScope(
  province: ProvinceSurfaceSet,
  scope: SurfaceStreamScope,
  priorityIds?: readonly SurfaceId[],
  includeFoundation = true,
): readonly SurfaceId[] {
  const base =
    scope === 'all'
      ? prioritizedSurfaceIds(province)
      : activeProvinceSurfaceIds(province, includeFoundation);
  if (!priorityIds || priorityIds.length === 0) return base;
  const seen = new Set<SurfaceId>();
  const out: SurfaceId[] = [];
  for (const id of [...priorityIds, ...base]) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** Filters `targetIds` down to layers not yet resident in GPU memory. */
export function selectStreamQueue(
  targetIds: readonly SurfaceId[],
  residentMask: readonly boolean[],
): SurfaceId[] {
  return targetIds.filter((id) => !residentMask[SURFACE_INDEX[id]]);
}

/** Returns true when every surface in `targetIds` is already resident in GPU memory. */
export function isScopeResident(
  targetIds: readonly SurfaceId[],
  residentMask: readonly boolean[],
): boolean {
  return targetIds.every((id) => Boolean(residentMask[SURFACE_INDEX[id]]));
}

/** Returns true when switching to `province` requires streaming at least one unresident layer. */
export function hasUnresidentProvinceSurfaces(
  province: ProvinceSurfaceSet,
  residentMask: readonly boolean[],
  includeFoundation = true,
): boolean {
  return !isScopeResident(activeProvinceSurfaceIds(province, includeFoundation), residentMask);
}

/** Computes total network transfer bytes for a unique set of `ids` at `(tier, format)`. */
export function computeSurfaceTransferBytes(
  manifest: SurfaceManifest,
  ids: readonly SurfaceId[],
  tier: SurfaceTier,
  format: SurfaceFormat,
): number {
  const byId = new Map(manifest.surfaces.map((entry) => [entry.id, entry]));
  const seen = new Set<SurfaceId>();
  let total = 0;
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const entry = byId.get(id);
    if (!entry) continue;
    const pair =
      format === 'bc'
        ? entry.tiers[tier].bc
        : (entry.tiers[tier].fallback ?? entry.tiers['1k'].fallback);
    if (!pair) continue;
    total += pair.normal.bytes + pair.hr.bytes;
  }
  return total;
}
