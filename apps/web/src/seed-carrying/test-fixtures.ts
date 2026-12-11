// Places on a real ring for the seed carrying tests: a wild tree, open water, and a spot with
// dry soil for 200 m along the ring. Found by a deterministic scan, once.
import {
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tilesAround,
} from '@arcward/core';
import { materialAt, placePlants, type RingContext, ringContext } from '@arcward/worldgen';
import { ringSpecFromName } from '../world.ts';

export interface SeedFixtures {
  readonly spec: RingSpec;
  readonly ctx: RingContext;
  /** Standing right at a wild tree. */
  readonly tree: RingPos;
  readonly treeSpeciesIndex: number;
  readonly water: RingPos;
  /** Soil, with more soil 40, 80, 120, 160 and 200 m further along. */
  readonly soil: RingPos;
}

const TILE_M = 256;
let cached: SeedFixtures | null = null;

export function along(pos: RingPos, metres: number): RingPos {
  const sM = pos.ts0 * TILE_BASE_M + pos.s + metres;
  const ts0 = Math.floor(sM / TILE_BASE_M);
  return { ts0, s: sM - ts0 * TILE_BASE_M, u: pos.u, h: pos.h };
}

export function seedFixtures(): SeedFixtures {
  if (cached) return cached;
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
  const ctx = ringContext(spec);
  const ids = ctx.materialIds;
  const plantable = (p: RingPos): boolean => {
    const m = materialAt(ctx, p.ts0, p.s, p.u);
    return m !== ids.water && m !== ids.rock && m !== ids.foundation && m !== ids.snow;
  };

  let tree: RingPos | null = null;
  let treeSpeciesIndex = -1;
  const around = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);
  for (let i = 0; i < 1500 && !tree; i++) {
    const key = {
      level: PLANT_TILE_LEVEL,
      ts: Math.floor(((i * 0.618034) % 1) * around),
      tu: (i % 7) - 3,
    };
    const tile = placePlants(ctx, key);
    if (tile.count === 0) continue;
    const sM = tile.key.ts * TILE_M + (tile.instances[PLANT_FIELD.ds] as number);
    const ts0 = Math.floor(sM / TILE_BASE_M);
    tree = {
      ts0,
      s: sM - ts0 * TILE_BASE_M,
      u: tile.key.tu * TILE_M + (tile.instances[PLANT_FIELD.du] as number),
      h: (tile.instances[PLANT_FIELD.h] as number) + 1.65,
    };
    treeSpeciesIndex = tile.instances[PLANT_FIELD.species] as number;
    if (tile.instances.length < PLANT_INSTANCE_FLOATS) tree = null;
  }

  let water: RingPos | null = null;
  let soil: RingPos | null = null;
  for (let i = 0; i < 3000 && !(water && soil); i++) {
    const pos: RingPos = {
      ts0: Math.floor(((i * 0.618034) % 1) * ctx.tilesAround0),
      s: 9,
      u: (((i * 0.3819) % 1) * 1.8 - 0.9) * ctx.halfWidthM,
      h: 0,
    };
    if (!water && materialAt(ctx, pos.ts0, pos.s, pos.u) === ids.water) water = pos;
    if (!soil && [0, 40, 80, 120, 160, 200].every((m) => plantable(along(pos, m)))) soil = pos;
  }
  if (!tree || !water || !soil)
    throw new Error('seed fixtures: the scan found no tree, water or soil');
  cached = { spec, ctx, tree, treeSpeciesIndex, water, soil };
  return cached;
}

/** A `Storage` in memory. */
export function memoryStorage(): Storage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}
