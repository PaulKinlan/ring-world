// One ring's seed carrying: gather seeds from a mature plant, carry them, plant them, and ask
// how each planting is doing at a time. Deterministic: the caller passes the time, nothing
// here reads a clock or runs per tick (docs/tasks/sim-seed-carrying.md, design 56).
import {
  deltaPosS,
  floorMod,
  normalisePos,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
  type RingKey,
  TILE_BASE_M,
  type TileKey,
  tileEdgeM,
} from '@arcward/core';
import {
  type GroveLineage,
  type GrovePos,
  groveExtent,
  groveLineages,
  grovePlants,
  materialAt,
  placePlants,
  plantingFit,
  type RingContext,
} from '@arcward/worldgen';
import {
  type GatherOutcome,
  MAX_PLANTINGS_PER_DAY,
  MAX_PLANTINGS_PER_RING,
  PLANTING_DAY_S,
  PLANTING_MIN_SPACING_M,
  type PlantingReadout,
  type PlantOutcome,
  SEED_AUTHOR_LOCAL,
  SEED_AUTHOR_MAX_LENGTH,
  SEED_MATURE_SCALE,
  SEED_POUCH_MAX_PER_SPECIES,
  SEED_POUCH_MAX_TOTAL,
  SEED_REACH_M,
  SEED_SNAPSHOT_VERSION,
  SEEDS_PER_GATHER,
  type SeedOp,
  type SeedPlanting,
  type SeedPouchEntry,
  type SeedRejectReason,
  type SeedSnapshot,
  type SeedSnapshotPlanting,
  type SeedSource,
} from './types.ts';

const PLANT_TILE_M = tileEdgeM(PLANT_TILE_LEVEL);
/** Wild plant tiles kept between calls (a gather prompt asks about the same tile repeatedly). */
const WILD_TILE_CACHE = 8;

const isTime = (t: unknown): t is number => typeof t === 'number' && Number.isFinite(t);

function isPos(pos: unknown): pos is GrovePos {
  if (!pos || typeof pos !== 'object') return false;
  const p = pos as GrovePos;
  return Number.isFinite(p.ts0) && Number.isFinite(p.s) && Number.isFinite(p.u);
}

function isAuthor(author: unknown): author is string {
  return typeof author === 'string' && author.length > 0 && author.length <= SEED_AUTHOR_MAX_LENGTH;
}

function hasOnlyKeys(value: object, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && own.every((k) => keys.includes(k));
}

const SNAPSHOT_KEYS = ['version', 'ringKey', 'nextSeq', 'pouch', 'plantings'];
const PLANTING_KEYS = ['id', 'speciesId', 'pos', 'plantedAtS', 'author', 'seq'];
const POS_KEYS = ['ts0', 's', 'u'];

const noGather = (reason: SeedRejectReason, source: SeedSource | null = null): GatherOutcome => ({
  ok: false,
  reason,
  gathered: 0,
  source,
});
const noPlant = (reason: SeedRejectReason, fit: PlantOutcome['fit'] = null): PlantOutcome => ({
  ok: false,
  reason,
  planting: null,
  fit,
});

export class RingSeedLog {
  readonly ringKey: RingKey;
  readonly #ctx: RingContext;
  readonly #circumferenceM: number;
  readonly #halfWidthM: number;
  readonly #lineages: readonly GroveLineage[];
  /** Seeds carried, by species index. */
  #pouch = new Map<number, number>();
  /** In `seq` order (insertion order). */
  #plantings = new Map<string, SeedPlanting>();
  #nextSeq = 1;
  #wildTiles = new Map<string, PlantTile>();

  constructor(ctx: RingContext) {
    this.#ctx = ctx;
    this.ringKey = ctx.ringKey;
    this.#circumferenceM = ctx.spec.circumferenceM;
    this.#halfWidthM = ctx.halfWidthM;
    if (!(this.#circumferenceM > 0) || !(this.#halfWidthM > 0)) {
      throw new Error('RingSeedLog needs a ring with a positive circumference and width');
    }
    this.#lineages = groveLineages(ctx);
  }

  /** The seed pouch, in species order. Empty lines are left out. */
  pouch(): SeedPouchEntry[] {
    const out: SeedPouchEntry[] = [];
    for (const [speciesIndex, count] of [...this.#pouch].sort((a, b) => a[0] - b[0])) {
      if (count > 0) out.push({ speciesIndex, speciesId: this.#speciesId(speciesIndex), count });
    }
    return out;
  }

  /** Seeds of one plant in the pouch. */
  seedCount(speciesIndex: number): number {
    return this.#pouch.get(speciesIndex) ?? 0;
  }

  /** Every planting record, oldest first. The same objects `grovePlants` takes. */
  plantings(): SeedPlanting[] {
    return [...this.#plantings.values()];
  }

  getPlanting(id: string): SeedPlanting | undefined {
    return this.#plantings.get(id);
  }

  /**
   * The nearest tree within reach of `at` at ring time `nowS`, wild or planted, or null.
   * This is what the gather prompt aims at.
   */
  findSeedSource(at: GrovePos, nowS: number, reachM: number = SEED_REACH_M): SeedSource | null {
    if (!isPos(at) || !isTime(nowS) || !(reachM > 0)) return null;
    const here = this.#normalise(at);
    const sM = here.ts0 * TILE_BASE_M + here.s;
    const reach = Math.min(reachM, PLANT_TILE_M / 2);
    const ts = Math.floor(sM / PLANT_TILE_M);
    const tu = Math.floor(here.u / PLANT_TILE_M);
    // The tile the player is in, and its neighbours when the reach crosses an edge.
    const sLo = Math.floor((sM - reach) / PLANT_TILE_M);
    const sHi = Math.floor((sM + reach) / PLANT_TILE_M);
    const uLo = Math.floor((here.u - reach) / PLANT_TILE_M);
    const uHi = Math.floor((here.u + reach) / PLANT_TILE_M);
    const planted = this.plantings();
    let best: SeedSource | null = null;
    for (let a = Math.min(sLo, ts); a <= Math.max(sHi, ts); a++) {
      for (let b = Math.min(uLo, tu); b <= Math.max(uHi, tu); b++) {
        const key: TileKey = { level: PLANT_TILE_LEVEL, ts: a, tu: b };
        best = this.#nearestIn(this.#wildTile(key), key, here, reach, true, best);
        if (planted.length > 0) {
          const tile = grovePlants(this.#ctx, planted, key, nowS);
          best = this.#nearestIn(tile, key, here, reach, false, best);
        }
      }
    }
    return best;
  }

  /**
   * Takes seeds from the mature plant nearest to `target` (a place, or a `SeedSource` from
   * `findSeedSource`). The plant is looked up again here, so seeds only ever come from a
   * plant that is really there and really mature.
   */
  gatherSeeds(target: GrovePos | SeedSource, nowS: number): GatherOutcome {
    if (!isTime(nowS)) return noGather('invalid-time');
    const at = target && 'pos' in target ? target.pos : target;
    if (!isPos(at)) return noGather('invalid-pos');
    const source = this.findSeedSource(at, nowS);
    if (!source) return noGather('no-plant');
    if (!source.mature) return noGather('not-mature', source);
    const have = this.seedCount(source.speciesIndex);
    let total = 0;
    for (const n of this.#pouch.values()) total += n;
    const room = Math.min(SEED_POUCH_MAX_PER_SPECIES - have, SEED_POUCH_MAX_TOTAL - total);
    if (room <= 0) return noGather('pouch-full', source);
    const gathered = Math.min(SEEDS_PER_GATHER, room);
    this.#pouch.set(source.speciesIndex, have + gathered);
    return { ok: true, gathered, source };
  }

  /**
   * Plants one seed of plant `speciesIndex` at `pos` at ring time `nowS`, creating a planting
   * record. Refused with a reason under water, on rock, too close to another planting, or
   * past the daily limit. A place the plant merely dislikes is accepted: the grove fails in
   * its own time and the readout says why (design 56).
   */
  plantSeeds(
    speciesIndex: number,
    pos: GrovePos,
    nowS: number,
    author: string = SEED_AUTHOR_LOCAL,
  ): PlantOutcome {
    if (!isTime(nowS)) return noPlant('invalid-time');
    if (!isAuthor(author)) return noPlant('invalid-author');
    if (!isPos(pos)) return noPlant('invalid-pos');
    const lineage = this.#lineages[speciesIndex];
    if (!Number.isInteger(speciesIndex) || !lineage?.isTree) return noPlant('unknown-plant');
    if (this.seedCount(speciesIndex) < 1) return noPlant('no-seeds');
    if (Math.abs(pos.u) > this.#halfWidthM) return noPlant('out-of-bounds');
    const at = this.#normalise(pos);

    const candidate = { id: '', speciesIndex, pos: at, plantedAtS: nowS };
    const fit = plantingFit(this.#ctx, candidate);
    if (fit.limitingFactor === 'off-world') return noPlant('out-of-bounds', fit);
    if (fit.limitingFactor === 'under-water') return noPlant('under-water', fit);
    const ids = this.#ctx.materialIds;
    const mat = materialAt(this.#ctx, at.ts0, at.s, at.u);
    if (mat === ids.rock || mat === ids.foundation) return noPlant('on-rock', fit);
    if (fit.score === 0 && fit.limitingFactor === 'wrong-ground') {
      return noPlant('wrong-ground', fit);
    }

    let today = 0;
    for (const p of this.#plantings.values()) {
      if (this.#distanceM(at, p.pos) < PLANTING_MIN_SPACING_M) return noPlant('too-close', fit);
      if (p.author === author && nowS - p.plantedAtS < PLANTING_DAY_S && p.plantedAtS <= nowS) {
        today += 1;
      }
    }
    if (today >= MAX_PLANTINGS_PER_DAY) return noPlant('daily-limit', fit);
    if (this.#plantings.size >= MAX_PLANTINGS_PER_RING) return noPlant('ring-full', fit);

    const seq = this.#nextSeq++;
    const planting: SeedPlanting = {
      id: `grove-${seq}`,
      speciesIndex,
      speciesId: lineage.speciesId,
      pos: at,
      plantedAtS: nowS,
      author,
      seq,
    };
    this.#plantings.set(planting.id, planting);
    this.#pouch.set(speciesIndex, this.seedCount(speciesIndex) - 1);
    return { ok: true, planting, fit };
  }

  /** Removes a planting. Only its planter can (design 56, SC3). */
  removePlanting(id: string, author: string = SEED_AUTHOR_LOCAL): PlantOutcome {
    const planting = this.#plantings.get(id);
    if (!planting) return noPlant('unknown-planting');
    if (planting.author !== author) return noPlant('not-yours');
    this.#plantings.delete(id);
    return { ok: true, planting, fit: null };
  }

  /** The survey readout for a planting at ring time `nowS`: fit, limiting factor, age. */
  plantingReadout(id: string, nowS: number): PlantingReadout | null {
    const planting = this.#plantings.get(id);
    if (!planting || !isTime(nowS)) return null;
    const fit = plantingFit(this.#ctx, planting);
    const extent = groveExtent(planting, fit, nowS);
    return {
      planting,
      fit: fit.score,
      limitingFactor: fit.limitingFactor,
      ageS: Math.max(0, nowS - planting.plantedAtS),
      stage: extent.stage,
      radiusM: extent.radiusM,
      limitRadiusM: extent.limitRadiusM,
    };
  }

  /** Readouts for every planting, oldest first: the grove list. */
  readouts(nowS: number): PlantingReadout[] {
    const out: PlantingReadout[] = [];
    for (const id of this.#plantings.keys()) {
      const r = this.plantingReadout(id, nowS);
      if (r) out.push(r);
    }
    return out;
  }

  /**
   * The planting the survey tool is pointing at: the nearest one whose grove (or, while it is
   * small, its `withinM` surroundings) covers `at`.
   */
  surveyPlanting(at: GrovePos, nowS: number, withinM = 8): PlantingReadout | null {
    if (!isPos(at) || !isTime(nowS)) return null;
    const here = this.#normalise(at);
    let best: PlantingReadout | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    for (const p of this.#plantings.values()) {
      const d = this.#distanceM(here, p.pos);
      if (d >= bestD) continue;
      const r = this.plantingReadout(p.id, nowS);
      if (r && d <= Math.max(withinM, r.radiusM)) {
        best = r;
        bestD = d;
      }
    }
    return best;
  }

  /** A plain copy for a local save (JSON-safe). */
  exportSnapshot(): SeedSnapshot {
    return {
      version: SEED_SNAPSHOT_VERSION,
      ringKey: this.ringKey,
      nextSeq: this.#nextSeq,
      pouch: this.pouch().map((e) => [e.speciesId, e.count] as const),
      plantings: this.plantings().map((p) => ({
        id: p.id,
        speciesId: p.speciesId,
        pos: { ...p.pos },
        plantedAtS: p.plantedAtS,
        author: p.author,
        seq: p.seq,
      })),
    };
  }

  /**
   * Replaces the log with a saved snapshot, or changes nothing and returns false when the
   * snapshot is damaged, for another ring, or carries any field a record does not have.
   * Plants are matched by content id; a plant the game no longer has is dropped quietly.
   */
  importSnapshot(snapshot: unknown): boolean {
    if (!snapshot || typeof snapshot !== 'object') return false;
    const snap = snapshot as SeedSnapshot;
    if (!hasOnlyKeys(snap, SNAPSHOT_KEYS)) return false;
    if (snap.version !== SEED_SNAPSHOT_VERSION || snap.ringKey !== this.ringKey) return false;
    if (!Number.isSafeInteger(snap.nextSeq) || snap.nextSeq < 1) return false;
    if (!Array.isArray(snap.pouch) || snap.pouch.length > this.#lineages.length * 2) return false;
    if (!Array.isArray(snap.plantings) || snap.plantings.length > MAX_PLANTINGS_PER_RING) {
      return false;
    }
    const byId = new Map(this.#lineages.map((l) => [l.speciesId, l] as const));

    const pouch = new Map<number, number>();
    let total = 0;
    for (const entry of snap.pouch as readonly unknown[]) {
      if (!Array.isArray(entry) || entry.length !== 2) return false;
      const [speciesId, count] = entry as [unknown, unknown];
      if (typeof speciesId !== 'string' || !Number.isSafeInteger(count)) return false;
      const n = count as number;
      if (n < 0 || n > SEED_POUCH_MAX_PER_SPECIES) return false;
      const lineage = byId.get(speciesId);
      if (!lineage?.isTree || n === 0) continue;
      if (pouch.has(lineage.speciesIndex)) return false;
      total += n;
      pouch.set(lineage.speciesIndex, n);
    }
    if (total > SEED_POUCH_MAX_TOTAL) return false;

    const plantings = new Map<string, SeedPlanting>();
    let lastSeq = 0;
    for (const p of snap.plantings as readonly SeedSnapshotPlanting[]) {
      if (!p || typeof p !== 'object' || !hasOnlyKeys(p, PLANTING_KEYS)) return false;
      if (!Number.isSafeInteger(p.seq) || p.seq <= lastSeq || p.seq >= snap.nextSeq) return false;
      if (p.id !== `grove-${p.seq}` || !isAuthor(p.author)) return false;
      if (typeof p.speciesId !== 'string' || !isTime(p.plantedAtS)) return false;
      if (!isPos(p.pos) || !hasOnlyKeys(p.pos, POS_KEYS)) return false;
      if (Math.abs(p.pos.u) > this.#halfWidthM) return false;
      lastSeq = p.seq;
      const lineage = byId.get(p.speciesId);
      if (!lineage?.isTree) continue;
      plantings.set(p.id, {
        id: p.id,
        speciesIndex: lineage.speciesIndex,
        speciesId: p.speciesId,
        pos: this.#normalise(p.pos),
        plantedAtS: p.plantedAtS,
        author: p.author,
        seq: p.seq,
      });
    }
    this.#pouch = pouch;
    this.#plantings = plantings;
    this.#nextSeq = snap.nextSeq;
    return true;
  }

  #speciesId(speciesIndex: number): string {
    return this.#lineages[speciesIndex]?.speciesId ?? '';
  }

  #normalise(pos: GrovePos): GrovePos {
    const n = normalisePos({ ts0: pos.ts0, s: pos.s, u: pos.u, h: 0 }, this.#circumferenceM);
    return { ts0: n.ts0, s: n.s, u: n.u };
  }

  #distanceM(a: GrovePos, b: GrovePos): number {
    const ds = deltaPosS({ ...a, h: 0 }, { ...b, h: 0 }, this.#circumferenceM);
    return Math.hypot(ds, b.u - a.u);
  }

  #wildTile(key: TileKey): PlantTile {
    const id = `${key.ts}/${key.tu}`;
    let tile = this.#wildTiles.get(id);
    if (!tile) {
      tile = placePlants(this.#ctx, key);
      if (this.#wildTiles.size >= WILD_TILE_CACHE) {
        this.#wildTiles.delete(this.#wildTiles.keys().next().value as string);
      }
      this.#wildTiles.set(id, tile);
    }
    return tile;
  }

  #nearestIn(
    tile: PlantTile,
    asked: TileKey,
    here: GrovePos,
    reachM: number,
    wild: boolean,
    best: SeedSource | null,
  ): SeedSource | null {
    if (tile.count === 0) return best;
    // Player position in the tile's frame, the short way round the ring.
    const tileS0 = asked.ts * PLANT_TILE_M;
    const half = this.#circumferenceM / 2;
    let x = floorMod(here.ts0 * TILE_BASE_M + here.s - tileS0, this.#circumferenceM);
    if (x >= half) x -= this.#circumferenceM;
    const y = here.u - asked.tu * PLANT_TILE_M;
    let found = best;
    let bestD = best ? best.distanceM : reachM;
    for (let i = 0; i < tile.count; i++) {
      const o = i * PLANT_INSTANCE_FLOATS;
      const ds = tile.instances[o + PLANT_FIELD.ds] as number;
      const du = tile.instances[o + PLANT_FIELD.du] as number;
      const d = Math.hypot(ds - x, du - y);
      if (d > bestD || (found && d === bestD)) continue;
      const speciesIndex = tile.instances[o + PLANT_FIELD.species] as number;
      const scale = tile.instances[o + PLANT_FIELD.scale] as number;
      const sM = tile.key.ts * PLANT_TILE_M + ds;
      const ts0 = Math.floor(sM / TILE_BASE_M);
      bestD = d;
      found = {
        speciesIndex,
        speciesId: this.#speciesId(speciesIndex),
        pos: { ts0, s: sM - ts0 * TILE_BASE_M, u: tile.key.tu * PLANT_TILE_M + du },
        distanceM: d,
        scale,
        mature: scale >= SEED_MATURE_SCALE,
        wild,
      };
    }
    return found;
  }
}

/**
 * Applies recorded calls to a log, in order. The same ops on a fresh log of the same ring
 * always give the same pouch and plantings: this is what a replay of a session does.
 * Returns how many ops were accepted.
 */
export function replaySeedOps(log: RingSeedLog, ops: readonly SeedOp[]): number {
  let accepted = 0;
  if (!Array.isArray(ops)) return accepted;
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    let ok = false;
    if (op.op === 'gather') ok = log.gatherSeeds(op.at, op.nowS).ok;
    else if (op.op === 'plant') ok = log.plantSeeds(op.speciesIndex, op.pos, op.nowS, op.author).ok;
    else if (op.op === 'remove') ok = log.removePlanting(op.id, op.author).ok;
    if (ok) accepted += 1;
  }
  return accepted;
}
