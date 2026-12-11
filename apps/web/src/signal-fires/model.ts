// The page's side of signal fires (`?flags=signal-fires`, task web-signal-fires, design 52):
// one ring's fires, saved locally, with the words and lists the panel and renderer need.
// Single-player only: nothing here is sent to a server or to another player. The shared
// version waits for server-issued identity (#4859, task collector-signal-fires).
import type { RingPos } from '@arcward/core';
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
  readonly #log: RingFireLog;
  readonly #storage: FireStorage | null;
  /** Goes up whenever the set of fires changes, so callers know to redraw. */
  version = 0;

  constructor(ringKey: string, ring: FireRing, storage: FireStorage | null) {
    this.ringKey = ringKey;
    this.#log = new RingFireLog(ringKey, ring);
    this.#storage = storage;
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

  /** The alight fire you are standing at, if any. */
  fireInReach(pos: RingPos, nowS: number): FireRecord | null {
    return this.#log.firesNear(pos, FIRE_FEED_REACH_M, nowS)[0]?.fire ?? null;
  }

  /** Fires alight, nearest first, for the list. */
  rows(pos: RingPos, nowS: number): FireRow[] {
    return this.#log.firesNear(pos, Number.POSITIVE_INFINITY, nowS).map(({ fire, distanceM }) => ({
      id: fire.id,
      pos: fire.pos,
      timeLeftS: fireTimeLeftS(fire, nowS),
      distanceM,
      canFeed: distanceM <= FIRE_FEED_REACH_M,
    }));
  }

  /** Fires alight split for the render pass: the nearest four within reach, and the rest. */
  renderLists(pos: RingPos, nowS: number): { near: RenderFire[]; far: RenderFire[] } {
    const near: RenderFire[] = [];
    const far: RenderFire[] = [];
    for (const { fire, distanceM } of this.#log.firesNear(pos, Number.POSITIVE_INFINITY, nowS)) {
      const left = fireTimeLeftS(fire, nowS);
      const strength = left >= EMBERS_S ? 1 : EMBERS_FLOOR + (1 - EMBERS_FLOOR) * (left / EMBERS_S);
      const item: RenderFire = { pos: fire.pos, strength };
      if (distanceM <= FIRE_NEAR_REACH_M && near.length < FIRE_MAX_NEAR) near.push(item);
      else far.push(item);
    }
    return { near, far };
  }
}
