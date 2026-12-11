// Planted groves in the render worker (task render-planted-groves-world, #5133, design 56).
// The page sends a ring's whole planting list with `setPlantings` (`@arcward/core`) after every
// change and about once an hour of ring time. This keeps the latest list per ring, works out
// which 256 m plant tiles a change can touch, and tells the trees pass so it fetches only those
// tiles again. Worldgen does the growing (`genGrovePlants`); nothing here needs a GPU.
import {
  capPlantings,
  floorMod,
  GROVE_REACH_M,
  PLANT_TILE_LEVEL,
  type Planting,
  type PlantingsUpdate,
  type RingKey,
  TILE_BASE_M,
  type TileKey,
  tileEdgeM,
  tileKeyString,
} from '@arcward/core';

const PLANT_TILE_EDGE_M = tileEdgeM(PLANT_TILE_LEVEL);

/** What changed on one ring: the plantings whose tiles must be fetched again. */
export interface GroveChange {
  readonly ringKey: RingKey;
  /** Plantings added, removed or edited, and every planting when the grow time moved. */
  readonly changed: readonly Planting[];
}

export type GroveListener = (change: GroveChange) => void;

interface RingGroves {
  plantings: readonly Planting[];
  byId: Map<string, Planting>;
  timeS: number;
}

function sameRecord(a: Planting, b: Planting): boolean {
  return (
    a.speciesIndex === b.speciesIndex &&
    a.plantedAtS === b.plantedAtS &&
    a.pos.ts0 === b.pos.ts0 &&
    a.pos.s === b.pos.s &&
    a.pos.u === b.pos.u
  );
}

function validRecord(p: unknown): p is Planting {
  if (!p || typeof p !== 'object') return false;
  const r = p as Planting;
  return (
    typeof r.id === 'string' &&
    Number.isInteger(r.speciesIndex) &&
    !!r.pos &&
    Number.isFinite(r.pos.ts0) &&
    Number.isFinite(r.pos.s) &&
    Number.isFinite(r.pos.u) &&
    Number.isFinite(r.plantedAtS)
  );
}

/** Grove centre as metres along the ring, wrapped to [0, circumference). */
function centreS(p: Planting, circumferenceM: number): number {
  return floorMod(p.pos.ts0 * TILE_BASE_M + p.pos.s, circumferenceM);
}

/** Each level-2 plant tile the grove of `p` can ever reach (1 to 4), wrapped round the ring. */
export function forEachGroveTile(
  p: Planting,
  circumferenceM: number,
  fn: (ts: number, tu: number) => void,
): void {
  const tilesAround = Math.round(circumferenceM / PLANT_TILE_EDGE_M);
  if (!(tilesAround > 0)) return;
  const s = centreS(p, circumferenceM);
  const ts0 = Math.floor((s - GROVE_REACH_M) / PLANT_TILE_EDGE_M);
  const ts1 = Math.floor((s + GROVE_REACH_M) / PLANT_TILE_EDGE_M);
  const tu0 = Math.floor((p.pos.u - GROVE_REACH_M) / PLANT_TILE_EDGE_M);
  const tu1 = Math.floor((p.pos.u + GROVE_REACH_M) / PLANT_TILE_EDGE_M);
  for (let ts = ts0; ts <= ts1; ts++) {
    const wrapped = floorMod(ts, tilesAround);
    for (let tu = tu0; tu <= tu1; tu++) fn(wrapped, tu);
  }
}

/** Tile key strings (`tileKeyString`) of every tile the given plantings can reach. */
export function groveTileKeys(
  plantings: readonly Planting[],
  circumferenceM: number,
  out: Set<string> = new Set(),
): Set<string> {
  for (const p of plantings) {
    forEachGroveTile(p, circumferenceM, (ts, tu) => {
      out.add(tileKeyString({ level: PLANT_TILE_LEVEL, ts, tu }));
    });
  }
  return out;
}

/** True if the grove of `p` can reach plant tile `key` (wrap-aware). */
export function groveReachesTile(p: Planting, key: TileKey, circumferenceM: number): boolean {
  const tilesAround = Math.round(circumferenceM / PLANT_TILE_EDGE_M);
  if (!(tilesAround > 0) || key.level !== PLANT_TILE_LEVEL) return false;
  const kts = floorMod(key.ts, tilesAround);
  let hit = false;
  forEachGroveTile(p, circumferenceM, (ts, tu) => {
    if (ts === kts && tu === key.tu) hit = true;
  });
  return hit;
}

/** The latest planting list per ring, as the page sent it. */
export class GroveStore {
  readonly #rings = new Map<RingKey, RingGroves>();
  readonly #listeners = new Set<GroveListener>();

  /** Applies a `setPlantings` payload; returns what changed (also told to every listener). */
  set(update: PlantingsUpdate): GroveChange {
    const list = capPlantings(Array.isArray(update.plantings) ? update.plantings : []).filter(
      validRecord,
    );
    const timeS = Number.isFinite(update.ringTimeS) ? update.ringTimeS : 0;
    const prev = this.#rings.get(update.ringKey);
    const byId = new Map<string, Planting>();
    for (const p of list) byId.set(p.id, p);

    let changed: Planting[];
    if (!prev || prev.timeS !== timeS) {
      // Every grove grows to the new time; removed ones still need their tiles cleared.
      changed = [...list];
      if (prev) for (const p of prev.plantings) if (!byId.has(p.id)) changed.push(p);
    } else {
      changed = [];
      for (const p of list) {
        const old = prev.byId.get(p.id);
        if (!old) changed.push(p);
        else if (!sameRecord(old, p)) changed.push(old, p);
      }
      for (const p of prev.plantings) if (!byId.has(p.id)) changed.push(p);
    }

    if (list.length === 0) this.#rings.delete(update.ringKey);
    else this.#rings.set(update.ringKey, { plantings: list, byId, timeS });

    const change: GroveChange = { ringKey: update.ringKey, changed };
    if (changed.length > 0) for (const fn of this.#listeners) fn(change);
    return change;
  }

  /** The ring time groves on `ringKey` are grown to (0 with none). */
  timeS(ringKey: RingKey): number {
    return this.#rings.get(ringKey)?.timeS ?? 0;
  }

  /** Every planting on `ringKey`. */
  plantings(ringKey: RingKey): readonly Planting[] {
    return this.#rings.get(ringKey)?.plantings ?? [];
  }

  /** The plantings on `ringKey` whose groves can reach plant tile `key`; empty for most tiles. */
  plantingsForTile(ringKey: RingKey, key: TileKey, circumferenceM: number): Planting[] {
    const ring = this.#rings.get(ringKey);
    if (!ring) return [];
    const out: Planting[] = [];
    for (const p of ring.plantings) if (groveReachesTile(p, key, circumferenceM)) out.push(p);
    return out;
  }

  /** Calls `fn` on every change; returns the unsubscribe. */
  subscribe(fn: GroveListener): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  clear(): void {
    this.#rings.clear();
  }
}

/** The render worker's one store: `setPlantings` lands here, the trees pass reads it. */
export const renderGroves = new GroveStore();
