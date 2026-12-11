// Generator inheritance (design 36): a derived generator (`topopolis-v1`) names the generator it
// builds on (`oneill-habitat-v1`) in one place, and every per-generator map resolves through that
// lineage. A map then needs an entry for a derived generator only where it differs from its
// parent, instead of a copy that drifts. The cylinder terrain itself is shared the same way, in
// `cylinder-generator.ts`.

/** Derived generator id -> the generator it inherits from. Absent = a root generator. */
export type GeneratorParents = Readonly<Record<string, string>>;

/**
 * A change that registers a derived generator adds its entry here, for example
 * `'topopolis-v1': 'oneill-habitat-v1'`; every map then serves it from its parent.
 */
export const GENERATOR_PARENTS: GeneratorParents = Object.freeze({
  'topopolis-v1': 'oneill-habitat-v1',
});

/** The generator `id` inherits from, or `undefined` for a root generator (prototype-safe). */
export function generatorParent(
  id: string,
  parents: GeneratorParents = GENERATOR_PARENTS,
): string | undefined {
  return Object.hasOwn(parents, id) ? parents[id] : undefined;
}

/** `id` followed by each ancestor, nearest first; stops on a cycle. */
export function generatorLineage(
  id: string,
  parents: GeneratorParents = GENERATOR_PARENTS,
): readonly string[] {
  const out: string[] = [];
  let cur: string | undefined = id;
  while (cur !== undefined && !out.includes(cur)) {
    out.push(cur);
    cur = generatorParent(cur, parents);
  }
  return out;
}

const derived = new WeakMap<object, WeakMap<object, Map<string, object>>>();

/**
 * The entry of `map` for generator `id`: its own entry if it has one, else the nearest ancestor's
 * entry re-tagged with `id` in `idField` (so a derived generator reports itself). Cached per map,
 * parents and id so repeated lookups are allocation-free and return the same frozen object.
 */
export function resolveByLineage<T extends object>(
  map: Readonly<Record<string, T>>,
  id: string,
  idField: keyof T & string,
  parents: GeneratorParents = GENERATOR_PARENTS,
): T | undefined {
  if (Object.hasOwn(map, id)) return map[id];
  let byParents = derived.get(map);
  if (!byParents) {
    byParents = new WeakMap();
    derived.set(map, byParents);
  }
  let cache = byParents.get(parents);
  if (!cache) {
    cache = new Map();
    byParents.set(parents, cache);
  }
  const hit = cache.get(id);
  if (hit) return hit as T;
  for (const ancestor of generatorLineage(id, parents).slice(1)) {
    if (!Object.hasOwn(map, ancestor)) continue;
    const entry = Object.freeze({ ...(map[ancestor] as T), [idField]: id }) as T;
    cache.set(id, entry);
    return entry;
  }
  return undefined;
}

/** True when `map` has an entry for `id` or for one of its ancestors. */
export function hasByLineage(
  map: Readonly<Record<string, unknown>>,
  id: string,
  parents: GeneratorParents = GENERATOR_PARENTS,
): boolean {
  return generatorLineage(id, parents).some((g) => Object.hasOwn(map, g));
}

/**
 * Every generator id `map` serves: its own keys plus each derived generator whose lineage reaches
 * one of them, so a derived generator is listed without an entry of its own.
 */
export function lineageKeys(
  map: Readonly<Record<string, unknown>>,
  parents: GeneratorParents = GENERATOR_PARENTS,
): string[] {
  const keys = new Set(Object.keys(map));
  for (const child of Object.keys(parents)) {
    if (hasByLineage(map, child, parents)) keys.add(child);
  }
  return [...keys];
}

/**
 * `map`'s entries with each derived generator's inherited entry (see `resolveByLineage`) added,
 * in no particular order.
 */
export function lineageValues<T extends object>(
  map: Readonly<Record<string, T>>,
  idField: keyof T & string,
  parents: GeneratorParents = GENERATOR_PARENTS,
): T[] {
  const out: T[] = [];
  for (const id of lineageKeys(map, parents)) {
    const entry = resolveByLineage(map, id, idField, parents);
    if (entry !== undefined) out.push(entry);
  }
  return out;
}

/**
 * A derived generator's entry written as a delta: `parent` with `delta`'s fields replacing its own
 * (shallow, so nested values the delta omits stay shared with the parent). Returns a frozen copy;
 * `delta` should include the entry's id field, since the copy otherwise reports the parent's.
 */
export function inheritEntry<T extends object>(parent: T, delta: Partial<T>): T {
  return Object.freeze({ ...parent, ...delta });
}
