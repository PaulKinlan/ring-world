// The page's side of signal fires (`?flags=signal-fires`, task web-signal-fires & collector-signal-fires,
// design 52, #4926, #4927): one ring's fires, saved locally and merged with shared server fires
// when on a shared world (`/w/<ring>`), with the words and lists the panel and renderer need.
import { deltaPosS, type RingPos } from '@arcward/core';
import {
  FIRE_AUTHOR_LOCAL,
  type FireOutcome,
  type FireRecord,
  type FireRejectReason,
  type FireRing,
  fireTimeLeftS,
  RingFireLog,
} from '@arcward/sim';

/** How close you must stand to feed a fire, metres. */
export const FIRE_FEED_REACH_M = 6;
/** Fires within this distance are drawn as fires; the same reach as the render pass. */
export const FIRE_NEAR_REACH_M = 1200;
/** Fires drawn as fires at once; the same limit as the render pass. */
export const FIRE_MAX_NEAR = 4;
/** A fire dies down to embers over its last hour. */
const EMBERS_S = 3600;
const EMBERS_FLOOR = 0.2;

/** The part of `Storage` this needs; `localStorage` fits. */
export interface FireStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface FireRow {
  readonly id: string;
  readonly pos: RingPos;
  readonly timeLeftS: number;
  readonly distanceM: number;
  readonly canFeed: boolean;
}

/** What the render pass takes: a place and a strength, nothing else. */
export interface RenderFire {
  readonly pos: RingPos;
  readonly strength: number;
}

/** Shared server-persisted signal fire record (never carries a player identifier). */
export interface SharedFireRecord {
  readonly id: string;
  readonly pos: RingPos;
  readonly litAtS: number;
  readonly burnsOutAtS: number;
}

const FIRE_SHARED_DEDUP_M = 1;

function isValidSharedFireRecord(fire: SharedFireRecord): boolean {
  return (
    typeof fire.id === 'string' &&
    fire.id.length > 0 &&
    Number.isFinite(fire.litAtS) &&
    Number.isFinite(fire.burnsOutAtS) &&
    fire.burnsOutAtS > fire.litAtS &&
    Number.isFinite(fire.pos.ts0) &&
    Number.isFinite(fire.pos.s) &&
    Number.isFinite(fire.pos.u) &&
    Number.isFinite(fire.pos.h)
  );
}

function ringFireDistanceM(ring: FireRing, a: RingPos, b: RingPos): number {
  return Math.hypot(deltaPosS(a, b, ring.circumferenceM), a.u - b.u, a.h - b.h);
}

function sameSharedFire(a: SharedFireRecord, b: SharedFireRecord): boolean {
  return (
    a.id === b.id &&
    a.litAtS === b.litAtS &&
    a.burnsOutAtS === b.burnsOutAtS &&
    a.pos.ts0 === b.pos.ts0 &&
    a.pos.s === b.pos.s &&
    a.pos.u === b.pos.u &&
    a.pos.h === b.pos.h
  );
}

export function storageKeyFor(ringKey: string): string {
  return `arcward.signal-fires.v1:${ringKey}`;
}

const REASONS: Readonly<Record<FireRejectReason, string>> = {
  limit: 'You already have three fires burning. Wait for one to burn out before lighting another.',
  'too-close': 'Another fire is burning within 50 m. Walk a little further, or feed that one.',
  'out-of-bounds': 'A fire cannot be lit here, beyond the edge of the land.',
  'ring-full': 'This ring cannot hold any more fires right now.',
  'burnt-out': 'That fire has burnt out. Light a new one.',
  'unknown-fire': 'That fire is no longer there.',
  'invalid-pos': 'The fire could not be lit here. Move a little and try again.',
  'invalid-time': 'The fire could not be lit: this device has no usable clock.',
  'invalid-author': 'The fire could not be lit. Reload the page and try again.',
};

/** Why a fire was refused, in words for the player. */
export function fireReasonText(reason: FireRejectReason | undefined): string {
  return (reason && REASONS[reason]) || 'The fire could not be lit. Try again.';
}

export function formatTimeLeft(seconds: number): string {
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  if (minutes < 1) return 'under a minute left';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} h ${m} min left` : `${m} min left`;
}

export function formatDistance(metres: number): string {
  if (!(metres >= FIRE_FEED_REACH_M)) return 'here';
  if (metres < 1000) return `${Math.round(metres)} m`;
  if (metres < 100_000) return `${(metres / 1000).toFixed(1)} km`;
  return `${Math.round(metres / 1000).toLocaleString('en-GB')} km`;
}

export class SignalFiresModel {
  readonly ringKey: string;
  readonly #ring: FireRing;
  readonly #log: RingFireLog;
  readonly #storage: FireStorage | null;
  readonly #shared = new Map<string, SharedFireRecord>();
  /** Goes up whenever the set of fires changes, so callers know to redraw. */
  version = 0;

  constructor(ringKey: string, ring: FireRing, storage: FireStorage | null) {
    this.ringKey = ringKey;
    this.#ring = ring;
    this.#log = new RingFireLog(ringKey, ring);
    this.#storage = storage;
  }

  /** Number of shared fires currently merged in memory (never written to localStorage). */
  get sharedCount(): number {
    return this.#shared.size;
  }

  /** Reads this ring's fires from the save. A missing or damaged save leaves no fires. */
  load(nowS: number): void {
    try {
      const raw = this.#storage?.getItem(storageKeyFor(this.ringKey));
      if (raw && this.#log.importSnapshot(JSON.parse(raw), nowS)) this.version += 1;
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
      // Storage full or blocked: the fire still burns for this visit.
    }
  }

  /**
   * Replaces the active shared-fire snapshot from the collector without writing to
   * localStorage. Increments `version` only when the merged shared set actually changed.
   */
  setSharedFires(fires: readonly SharedFireRecord[], nowS: number): boolean {
    const next = new Map<string, SharedFireRecord>();
    for (const fire of fires) {
      if (!isValidSharedFireRecord(fire) || fire.burnsOutAtS <= nowS) continue;
      const existing = next.get(fire.id);
      if (!existing || fire.burnsOutAtS > existing.burnsOutAtS) {
        next.set(fire.id, fire);
      }
    }
    if (next.size === this.#shared.size) {
      let unchanged = true;
      for (const [id, item] of next) {
        const prev = this.#shared.get(id);
        if (!prev || !sameSharedFire(prev, item)) {
          unchanged = false;
          break;
        }
      }
      if (unchanged) return false;
    }
    this.#shared.clear();
    for (const [id, item] of next) this.#shared.set(id, item);
    this.version += 1;
    return true;
  }

  /** Inserts or refreshes a single server-acknowledged shared fire in memory. */
  upsertSharedFire(fire: SharedFireRecord, nowS: number): boolean {
    if (!isValidSharedFireRecord(fire) || fire.burnsOutAtS <= nowS) return false;
    const prev = this.#shared.get(fire.id);
    if (prev && sameSharedFire(prev, fire)) return false;
    this.#shared.set(fire.id, fire);
    this.version += 1;
    return true;
  }

  /** Removes a shared fire id (e.g. when the server reports burnt-out / unknown). */
  removeSharedFire(id: string): boolean {
    if (!this.#shared.delete(id)) return false;
    this.version += 1;
    return true;
  }

  /** Clears shared fires when switching away from a ring or disabling shared sync. */
  clearSharedFires(): void {
    if (this.#shared.size === 0) return;
    this.#shared.clear();
    this.version += 1;
  }

  /** Whether an id currently belongs to the server-synced shared set. */
  isSharedFire(id: string): boolean {
    return this.#shared.has(id);
  }

  light(pos: RingPos, nowS: number, author: string = FIRE_AUTHOR_LOCAL): FireOutcome {
    const out = this.#log.lightFire(pos, nowS, author);
    if (out.ok) this.#save();
    return out;
  }

  feed(id: string, nowS: number): FireOutcome {
    const out = this.#log.feedFire(id, nowS);
    if (out.ok) this.#save();
    return out;
  }

  #mergedFiresNear(
    pos: RingPos,
    maxDistanceM: number,
    nowS: number,
  ): Array<{
    readonly fire: FireRecord;
    readonly isShared: boolean;
    readonly distanceM: number;
  }> {
    const sharedList: SharedFireRecord[] = [];
    for (const [id, shared] of this.#shared) {
      if (shared.burnsOutAtS <= nowS) {
        this.#shared.delete(id);
        continue;
      }
      sharedList.push(shared);
    }

    const out: Array<{
      readonly fire: FireRecord;
      readonly isShared: boolean;
      readonly distanceM: number;
    }> = [];

    for (const shared of sharedList) {
      const distanceM = ringFireDistanceM(this.#ring, pos, shared.pos);
      if (distanceM <= maxDistanceM) {
        out.push({
          fire: {
            id: shared.id,
            pos: shared.pos,
            author: '',
            litAtS: shared.litAtS,
            burnsOutAtS: shared.burnsOutAtS,
            seq: 0,
          },
          isShared: true,
          distanceM,
        });
      }
    }

    for (const { fire, distanceM } of this.#log.firesNear(pos, Number.POSITIVE_INFINITY, nowS)) {
      const shadowedByShared = sharedList.some(
        (shared) =>
          shared.id === fire.id ||
          ringFireDistanceM(this.#ring, fire.pos, shared.pos) <= FIRE_SHARED_DEDUP_M,
      );
      if (shadowedByShared) continue;
      if (distanceM <= maxDistanceM) {
        out.push({ fire, isShared: false, distanceM });
      }
    }

    out.sort(
      (a, b) =>
        a.distanceM - b.distanceM ||
        a.fire.litAtS - b.fire.litAtS ||
        a.fire.id.localeCompare(b.fire.id),
    );
    return out;
  }

  /** The alight fire (shared or local) you are standing at, if any. */
  fireInReach(pos: RingPos, nowS: number): FireRecord | null {
    return this.#mergedFiresNear(pos, FIRE_FEED_REACH_M, nowS)[0]?.fire ?? null;
  }

  /** Fires alight (shared + local merged), nearest first, for the list. */
  rows(pos: RingPos, nowS: number): FireRow[] {
    return this.#mergedFiresNear(pos, Number.POSITIVE_INFINITY, nowS).map(
      ({ fire, distanceM }) => ({
        id: fire.id,
        pos: fire.pos,
        timeLeftS: Math.max(0, fire.burnsOutAtS - nowS),
        distanceM,
        canFeed: distanceM <= FIRE_FEED_REACH_M,
      }),
    );
  }

  /** Fires alight (shared + local merged) split for the render pass: nearest 4 within reach, rest far. */
  renderLists(pos: RingPos, nowS: number): { near: RenderFire[]; far: RenderFire[] } {
    const near: RenderFire[] = [];
    const far: RenderFire[] = [];
    for (const { fire, distanceM } of this.#mergedFiresNear(pos, Number.POSITIVE_INFINITY, nowS)) {
      const left = Math.max(0, fireTimeLeftS(fire, nowS));
      const strength = left >= EMBERS_S ? 1 : EMBERS_FLOOR + (1 - EMBERS_FLOOR) * (left / EMBERS_S);
      const item: RenderFire = { pos: fire.pos, strength };
      if (distanceM <= FIRE_NEAR_REACH_M && near.length < FIRE_MAX_NEAR) near.push(item);
      else far.push(item);
    }
    return { near, far };
  }
}
