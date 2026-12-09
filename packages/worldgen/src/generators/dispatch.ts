// Live WorldGenerator dispatch helper for `@arcward/worldgen` entrypoints (#2219).
// Fast-paths open rings with omitted or `'ring-v1'` generator in a single branch (returning
// `null`) so canonical `/r/` ringworld generation keeps 100% bit-exact goldens and zero overhead.
import { DEFAULT_WORLD_GENERATOR, type RingSpec } from '@arcward/core';
import { getWorldGenerator } from './registry.ts';
import type { WorldGenerator } from './types.ts';

/**
 * Resolves a non-default `WorldGenerator` for `spec`, or returns `null` when canonical
 * `'ring-v1'` should execute directly.
 *
 * - Open rings (`ends !== 'caps'`) with omitted or `'ring-v1'` generator -> `null` (fast path).
 * - Closed O'Neill cylinders (`ends === 'caps'`) with omitted generator -> automatically selects
 *   `'oneill-banded-v1'` when `bands >= 2` (if registered), otherwise `'oneill-habitat-v1'`.
 * - Any explicit registered non-default `spec.generator` -> returns that `WorldGenerator`.
 */
export function resolveNonDefaultGenerator(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): WorldGenerator | null {
  if (!spec) return null;
  const explicit = typeof spec.generator === 'string' ? spec.generator.trim() : '';
  if (explicit === DEFAULT_WORLD_GENERATOR) return null;
  if (!explicit) {
    if (spec.ends !== 'caps') return null;
    if (typeof spec.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 2) {
      const banded = getWorldGenerator('oneill-banded-v1');
      if (banded.id !== DEFAULT_WORLD_GENERATOR) return banded;
    }
    const habitat = getWorldGenerator('oneill-habitat-v1');
    return habitat.id !== DEFAULT_WORLD_GENERATOR ? habitat : null;
  }
  const gen = getWorldGenerator(explicit);
  return gen.id !== DEFAULT_WORLD_GENERATOR ? gen : null;
}
