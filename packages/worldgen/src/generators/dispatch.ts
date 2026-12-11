// Pure leaf WorldGenerator store & live dispatch helper for `@arcward/worldgen` (#2219, #4765).
// Intentionally imports ONLY `@arcward/core` and `./types.ts` (zero imports from `terrain/`,
// `overview/`, `water/`, or `registry.ts`) so the module graph is a strict acyclic DAG with
// zero circular ESM TDZ issues across Node, Vitest SSR, Vite, and Cloudflare workerd.
import { DEFAULT_WORLD_GENERATOR, type RingSpec } from '@arcward/core';
import type { WorldGenerator } from './types.ts';

/** Backing registry map populated lazily via `./lazy.ts` or explicitly via `./registry.ts`. */
export const worldGeneratorStore = new Map<string, WorldGenerator>();

/**
 * Resolves the non-default `WorldGenerator` id required by `spec`, or `null` when canonical
 * `'ring-v1'` should execute directly.
 *
 * - Open rings (`ends !== 'caps'`) with omitted or `'ring-v1'` generator -> `null` (fast path).
 * - Explicit `generator: 'ring-v1'` -> `null`.
 * - Closed O'Neill cylinders (`ends === 'caps'`) with omitted generator -> `'oneill-banded-v1'`
 *   when `bands >= 2`, otherwise `'oneill-habitat-v1'`.
 * - Any explicit non-default `spec.generator` -> trimmed generator id.
 */
export function resolveGeneratorIdForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): string | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  const explicit = typeof spec.generator === 'string' ? spec.generator.trim() : '';
  const lower = explicit.toLowerCase();
  if (lower === DEFAULT_WORLD_GENERATOR) return null;
  if (!explicit) {
    if (spec.ends !== 'caps') return null;
    if (typeof spec.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 2) {
      return 'oneill-banded-v1';
    }
    return 'oneill-habitat-v1';
  }
  return explicit;
}

/**
 * Resolves a registered non-default `WorldGenerator` for `spec`, or returns `null` when
 * canonical `'ring-v1'` should execute directly.
 */
export function resolveNonDefaultGenerator(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): WorldGenerator | null {
  const id = resolveGeneratorIdForSpec(spec);
  if (!id) return null;
  const lower = id.toLowerCase();
  const explicit = typeof spec?.generator === 'string' ? spec.generator.trim() : '';
  if (!explicit && id === 'oneill-banded-v1') {
    const banded = worldGeneratorStore.get('oneill-banded-v1');
    if (banded && banded.id !== DEFAULT_WORLD_GENERATOR) return banded;
    const habitat = worldGeneratorStore.get('oneill-habitat-v1');
    return habitat && habitat.id !== DEFAULT_WORLD_GENERATOR ? habitat : null;
  }
  const gen = worldGeneratorStore.get(id) ?? worldGeneratorStore.get(lower);
  return gen && gen.id !== DEFAULT_WORLD_GENERATOR ? gen : null;
}
