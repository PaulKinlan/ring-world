// Side-effect-free WorldGenerator registry operations (#2219, #4765).
// Imports ONLY `ringV1Generator` (~1 kB) + leaf `worldGeneratorStore` so callers querying or
// registering generators never drag the 26 non-default generator modules into worker bundles.
import { DEFAULT_WORLD_GENERATOR, type RingSpec, type WorldGeneratorId } from '@arcward/core';
import { resolveNonDefaultGenerator, worldGeneratorStore } from './dispatch.ts';
import { ringV1Generator } from './ring-v1.ts';
import type { WorldGenerator } from './types.ts';

const MAX_WORLD_GENERATOR_ID_LEN = 128;

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

/** Registers a pluggable `WorldGenerator` (rejects empty/control-char ids, arrays, or missing methods). */
export function registerWorldGenerator(gen: WorldGenerator): void {
  if (!gen || typeof gen !== 'object' || Array.isArray(gen)) {
    throw new RangeError('registerWorldGenerator: generator must be an object');
  }
  const trimmed = typeof gen.id === 'string' ? gen.id.trim() : '';
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_WORLD_GENERATOR_ID_LEN ||
    hasControlChar(trimmed)
  ) {
    throw new RangeError('registerWorldGenerator: generator id must be a non-empty string');
  }
  if (
    typeof gen.heightAt !== 'function' ||
    typeof gen.materialAt !== 'function' ||
    typeof gen.sampleCoarse !== 'function' ||
    typeof gen.generateTile !== 'function' ||
    typeof gen.generateOverview !== 'function' ||
    typeof gen.groundFor !== 'function'
  ) {
    throw new RangeError(
      `registerWorldGenerator: generator "${trimmed}" is missing required methods`,
    );
  }
  worldGeneratorStore.set(trimmed, gen);
}

/** Unregisters a custom generator id (the built-in default `'ring-v1'` cannot be removed). */
export function unregisterWorldGenerator(id: string): boolean {
  if (typeof id !== 'string') return false;
  const key = id.trim();
  if (key.length === 0 || key.toLowerCase() === DEFAULT_WORLD_GENERATOR) return false;
  return worldGeneratorStore.delete(key);
}

/** True when a world generator is registered under `id` (default `'ring-v1'` is always available). */
export function hasWorldGenerator(id: string): boolean {
  if (typeof id !== 'string') return false;
  const key = id.trim();
  if (key.length === 0) return false;
  const lower = key.toLowerCase();
  if (lower === DEFAULT_WORLD_GENERATOR) return true;
  return worldGeneratorStore.has(key) || worldGeneratorStore.has(lower);
}

/** Returns the registered `WorldGenerator` for `id`, falling back cleanly to `'ring-v1'`. */
export function getWorldGenerator(id?: WorldGeneratorId | null): WorldGenerator {
  if (typeof id === 'string') {
    const key = id.trim();
    if (key.length > 0) {
      const lower = key.toLowerCase();
      if (lower === DEFAULT_WORLD_GENERATOR) return ringV1Generator;
      const found = worldGeneratorStore.get(key) ?? worldGeneratorStore.get(lower);
      if (found) return found;
    }
  }
  return ringV1Generator;
}

/** Resolves the active registered `WorldGenerator` for a `RingSpec` (defaults to `'ring-v1'`). */
export function generatorForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): WorldGenerator {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return ringV1Generator;
  return resolveNonDefaultGenerator(spec) ?? ringV1Generator;
}

/** Lists all currently registered world generators in deterministic sorted id order (always includes `'ring-v1'`). */
export function listRegisteredWorldGenerators(): readonly WorldGenerator[] {
  const byId = new Map<string, WorldGenerator>();
  byId.set(ringV1Generator.id, ringV1Generator);
  for (const gen of worldGeneratorStore.values()) {
    byId.set(gen.id, gen);
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
