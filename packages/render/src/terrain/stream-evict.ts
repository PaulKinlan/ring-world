// Tiered pressure eviction for Terrain TileStreamer (#7009).
// Keeps near visible leaves and hole-filling fallbacks converging without deadlocking
// when flight look-ahead roots, morph parents, or distant leaves saturate the pool.
import type { TileData } from '@arcward/core';
import type { TileLayerPool, TileSlot } from './cache.ts';

/**
 * Reclaims a single cache layer when `cache.allocate()` returns `null` for an active required
 * draw (a selected leaf or a hole-filling fallback root), strictly ordered by visual impact:
 *   1a. Non-drawn auxiliary layers (off-screen surround roots, morph parents).
 *   1b. Non-drawn safety L12 roots whose descendants are already resident.
 *   2.  Sole-dependent fallback ancestor replaced in place by its ready leaf.
 *   3.  Strictly lower-priority (further/coarser) drawn exact tile not backing other fallbacks.
 */
export function allocateWithPressureEviction(
  cache: TileLayerPool,
  data: TileData,
  itemPriority: number,
  isFallback: boolean,
  fbLayer: number | undefined,
  frame: number,
  exactLayers: Set<number>,
  exactPriority: Map<number, number>,
  protectedRootLayers: Set<number>,
  auxLayers: Set<number>,
  fallbackDeps: Map<number, number>,
): TileSlot | null {
  // Tier 1a: Evict a non-drawn auxiliary layer (surround root or morph parent).
  for (const layer of auxLayers) {
    if (exactLayers.has(layer) || (fallbackDeps.get(layer) ?? 0) > 0) continue;
    auxLayers.delete(layer);
    protectedRootLayers.delete(layer);
    cache.unpinLayer(layer, frame);
    const slot = cache.allocate(data, frame);
    if (slot) return slot;
  }

  // Tier 1b: Evict a non-drawn safety L12 root.
  for (const layer of protectedRootLayers) {
    if (exactLayers.has(layer) || (fallbackDeps.get(layer) ?? 0) > 0) continue;
    protectedRootLayers.delete(layer);
    auxLayers.delete(layer);
    cache.unpinLayer(layer, frame);
    const slot = cache.allocate(data, frame);
    if (slot) return slot;
  }

  // Tier 2: Replace a sole-dependent fallback ancestor in place (even if it is a root).
  if (fbLayer !== undefined && !exactLayers.has(fbLayer) && (fallbackDeps.get(fbLayer) ?? 0) <= 1) {
    protectedRootLayers.delete(fbLayer);
    auxLayers.delete(fbLayer);
    cache.unpinLayer(fbLayer, frame);
    const slot = cache.allocate(data, frame);
    if (slot) return slot;
  }

  // Tier 3: Evict the least-urgent drawn exact leaf that is not backing any fallback draw.
  let victimLayer = -1;
  let victimPrio = Number.NEGATIVE_INFINITY;
  for (const layer of exactLayers) {
    if ((fallbackDeps.get(layer) ?? 0) > 0) continue;
    const prio = exactPriority.get(layer) ?? Number.POSITIVE_INFINITY;
    if (!isFallback && prio <= itemPriority + 0.5) continue;
    if (prio > victimPrio) {
      victimPrio = prio;
      victimLayer = layer;
    }
  }
  if (victimLayer >= 0) {
    exactLayers.delete(victimLayer);
    exactPriority.delete(victimLayer);
    protectedRootLayers.delete(victimLayer);
    auxLayers.delete(victimLayer);
    cache.unpinLayer(victimLayer, frame);
    return cache.allocate(data, frame);
  }

  return null;
}
