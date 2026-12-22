// The page's side of seed carrying (`?flags=seed-carrying`, task web-seed-carrying, #4942,
// design 56): one ring's seed pouch and plantings, saved locally, with the words and lists
// the panel needs. Single-player only: nothing here is sent to a server or to another
// player. Shared plantings wait for server-issued identity (#4859, design 40).
import type { RingPos } from '@arcward/core';
import { TILE_BASE_M } from '@arcward/core';
import {
  type GatherOutcome,
  type PlantingReadout,
  type PlantOutcome,
  RingSeedLog,
  SEED_POUCH_MAX_PER_SPECIES,
  SEED_POUCH_MAX_TOTAL,
  type SeedRejectReason,
  type SeedSource,
} from '@arcward/sim';
import type { GroveLimitingFactor, GrovePos, GroveStage, RingContext } from '@arcward/worldgen';
import { storageKeyFor } from './keys.ts';

/** The part of `Storage` this needs; `localStorage` fits. */
export interface SeedStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export { storageKeyFor };

const DAY_S = 86_400;

export interface PouchRow {
  readonly speciesIndex: number;
  readonly name: string;
  readonly count: number;
}

export interface GroveRow {
  readonly id: string;
  readonly name: string;
  readonly pos: GrovePos;
  readonly distanceM: number;
  /** For example "Saplings, 9 days old". */
  readonly state: string;
  /** For example "Suits it well" or "Held back: too dry here". */
  readonly doing: string;
}

/** What the player could do where they stand: drives which prompts show. */
export interface SeedPrompts {
  /** A mature plant in reach to gather from, or null. */
  readonly gather: { readonly name: string; readonly distanceM: number } | null;
  /** Why there is no gather prompt although a plant is in reach (still growing, pouch full). */
  readonly gatherNote: string;
  /** The seeds that can be planted on this spot. Empty when the pouch is empty or the place is refused. */
  readonly plant: readonly PouchRow[];
  /** Why nothing can be planted here, when the pouch holds seeds. */
  readonly plantNote: string;
}

/** "frost-larch" becomes "Frost larch". */
export function plantName(speciesId: string): string {
  const words = String(speciesId).replace(/-/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Unknown plant';
}

const REASONS: Readonly<Record<SeedRejectReason, string>> = {
  'invalid-pos': 'That did not work here. Move a little and try again.',
  'invalid-time': 'That did not work: this device has no usable clock.',
  'invalid-author': 'That did not work. Reload the page and try again.',
  'unknown-plant': 'Those seeds cannot be planted.',
  'no-plant': 'There is no tree within reach to gather seeds from.',
  'not-mature': 'This plant is still growing. Seeds come from full-grown plants.',
  'pouch-full': 'Your seed pouch is full. Plant some before gathering more.',
  'no-seeds': 'You have no seeds of that plant.',
  'out-of-bounds': 'Nothing can be planted here, beyond the edge of the land.',
  'under-water': 'Nothing can be planted here: it is under water.',
  'on-rock': 'Nothing can be planted here: bare rock. Look for soil.',
  'wrong-ground': 'This plant never roots in ground like this.',
  'too-close': 'Another planting is within 32 m. Walk a little further.',
  'daily-limit': 'You have planted three times in the last day. The next can go in tomorrow.',
  'ring-full': 'This ring cannot hold any more plantings.',
  'unknown-planting': 'That planting is no longer there.',
  'not-yours': 'Only the one who planted it can remove it.',
};

/** Why something was refused, in words for the player. */
export function seedReasonText(reason: SeedRejectReason | undefined): string {
  return (reason && REASONS[reason]) || 'That did not work. Try again.';
}

const STAGES: Readonly<Record<GroveStage, string>> = {
  seeded: 'Just planted',
  saplings: 'Saplings',
  grove: 'A grove',
  mature: 'Full grown',
  stunted: 'Struggling',
  failed: 'Died back',
};

const FACTORS: Readonly<Record<GroveLimitingFactor, string>> = {
  none: '',
  'off-world': 'no ground here',
  'under-water': 'under water',
  'wrong-ground': 'the wrong ground',
  'too-steep': 'too steep here',
  'too-low': 'too low here',
  'too-high': 'too high here',
  'too-cold': 'too cold here',
  'too-hot': 'too hot here',
  'too-dry': 'too dry here',
  'too-wet': 'too wet here',
};

export function formatAge(seconds: number): string {
  const s = Math.max(0, seconds);
  if (s < 3600) return 'planted just now';
  if (s < DAY_S) return `${Math.floor(s / 3600)} h old`;
  const days = Math.floor(s / DAY_S);
  return days === 1 ? '1 day old' : `${days} days old`;
}

export function formatDistance(metres: number): string {
  if (!(metres >= 8)) return 'here';
  if (metres < 1000) return `${Math.round(metres)} m`;
  if (metres < 100_000) return `${(metres / 1000).toFixed(1)} km`;
  return `${Math.round(metres / 1000).toLocaleString('en-GB')} km`;
}

/** A place that suits a plant at least this well does not hold it back. */
const THRIVES_FIT = 0.75;

/** How a planting is doing, in a few words: the survey readout for the list. */
export function describeFit(r: Pick<PlantingReadout, 'fit' | 'limitingFactor' | 'stage'>): string {
  const why = FACTORS[r.limitingFactor];
  if (r.stage === 'failed') return why ? `It was ${why}` : 'This place did not suit it';
  if (r.fit >= 0.999 || !why) return 'Suits it perfectly';
  if (r.fit >= THRIVES_FIT) return `Suits it well (a little ${why})`;
  if (r.fit >= 0.25) return `Held back: ${why}`;
  return `Failing: ${why}`;
}

export class SeedCarryingModel {
  readonly ringKey: string;
  readonly #ctx: RingContext;
  readonly #log: RingSeedLog;
  readonly #storage: SeedStorage | null;
  /** Goes up whenever the pouch or the plantings change. */
  version = 0;

  constructor(ctx: RingContext, storage: SeedStorage | null) {
    this.#ctx = ctx;
    this.ringKey = ctx.ringKey;
    this.#log = new RingSeedLog(ctx);
    this.#storage = storage;
  }

  /** Reads this ring's pouch and plantings from the save. A damaged save is the same as none. */
  load(): void {
    try {
      const raw = this.#storage?.getItem(storageKeyFor(this.ringKey));
      if (raw && this.#log.importSnapshot(JSON.parse(raw))) this.version += 1;
    } catch {
      // A damaged or unreadable save is the same as none.
    }
  }

  #save(): void {
    this.version += 1;
    try {
      this.#storage?.setItem(
        storageKeyFor(this.ringKey),
        JSON.stringify(this.#log.exportSnapshot()),
      );
    } catch {
      // Storage full or blocked: the pouch still works for this visit.
    }
  }

  gather(pos: GrovePos, nowS: number): GatherOutcome {
    const out = this.#log.gatherSeeds(pos, nowS);
    if (out.ok) this.#save();
    return out;
  }

  plant(speciesIndex: number, pos: GrovePos, nowS: number): PlantOutcome {
    const out = this.#log.plantSeeds(speciesIndex, pos, nowS);
    if (out.ok) this.#save();
    return out;
  }

  remove(id: string): PlantOutcome {
    const out = this.#log.removePlanting(id);
    if (out.ok) this.#save();
    return out;
  }

  pouch(): PouchRow[] {
    return this.#log.pouch().map((e) => ({
      speciesIndex: e.speciesIndex,
      name: plantName(e.speciesId),
      count: e.count,
    }));
  }

  /** Why a planting will not thrive where it is ("too dry here"), or empty when it will. */
  trouble(id: string, atS: number): string {
    const r = this.#log.readouts(atS).find((x) => x.planting.id === id);
    return r && r.fit < THRIVES_FIT ? FACTORS[r.limitingFactor] : '';
  }

  /** The plantings as the sim keeps them (what a renderer would take). */
  plantings(): ReturnType<RingSeedLog['plantings']> {
    return this.#log.plantings();
  }

  /**
   * What can be done at `pos` at ring time `nowS`. A prompt is offered only when the action
   * would succeed: planting is tried on a scratch copy of the log, never on the real one.
   */
  prompts(pos: GrovePos, nowS: number): SeedPrompts {
    const source: SeedSource | null = this.#log.findSeedSource(pos, nowS);
    let gather: SeedPrompts['gather'] = null;
    let gatherNote = '';
    if (source) {
      const name = plantName(source.speciesId);
      if (!source.mature) gatherNote = `${name}: still growing, no seeds yet.`;
      else if (!this.#roomFor(source.speciesIndex)) gatherNote = seedReasonText('pouch-full');
      else gather = { name, distanceM: source.distanceM };
    }

    const pouch = this.pouch();
    const plant: PouchRow[] = [];
    let plantNote = '';
    if (pouch.length > 0) {
      const scratch = new RingSeedLog(this.#ctx);
      const snapshot = this.#log.exportSnapshot();
      for (const row of pouch) {
        scratch.importSnapshot(snapshot);
        const out = scratch.plantSeeds(row.speciesIndex, pos, nowS);
        if (out.ok) plant.push(row);
        else if (!plantNote) plantNote = seedReasonText(out.reason);
      }
      if (plant.length > 0) plantNote = '';
    }
    return { gather, gatherNote, plant, plantNote };
  }

  #roomFor(speciesIndex: number): boolean {
    let total = 0;
    for (const e of this.#log.pouch()) total += e.count;
    return (
      this.#log.seedCount(speciesIndex) < SEED_POUCH_MAX_PER_SPECIES && total < SEED_POUCH_MAX_TOTAL
    );
  }

  /** The player's plantings, nearest first, as they are at ring time `atS`. */
  groves(pos: RingPos | GrovePos, atS: number, circumferenceM: number): GroveRow[] {
    const here = pos.ts0 * TILE_BASE_M + pos.s;
    return this.#log
      .readouts(atS)
      .map((r) => {
        const p = r.planting.pos;
        let ds = Math.abs(p.ts0 * TILE_BASE_M + p.s - here) % circumferenceM;
        if (ds > circumferenceM / 2) ds = circumferenceM - ds;
        return {
          id: r.planting.id,
          name: plantName(r.planting.speciesId),
          pos: p,
          distanceM: Math.hypot(ds, p.u - pos.u),
          state: `${STAGES[r.stage]}, ${formatAge(r.ageS)}`,
          doing: describeFit(r),
        };
      })
      .sort((a, b) => a.distanceM - b.distanceM || (a.id < b.id ? -1 : 1));
  }
}
