import { generatorLineage } from '@arcward/worldgen';

/**
 * The entry of `map` for generator `id`: its own entry, else the nearest ancestor's (see
 * `GENERATOR_PARENTS` in `@arcward/worldgen`). For maps whose entries carry no generator id field,
 * so there is nothing to re-tag; use `resolveByLineage` where they do. Prototype-safe.
 */
export function lineageEntry<T>(map: Readonly<Record<string, T>>, id: string): T | undefined {
  for (const generator of generatorLineage(id)) {
    if (Object.hasOwn(map, generator)) return map[generator];
  }
  return undefined;
}
