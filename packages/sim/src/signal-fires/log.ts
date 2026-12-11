// One ring's signal fires: light, feed, and ask which are alight at a time t.
// Pure and deterministic: the caller passes the time, and nothing here reads a clock or
// runs per tick (docs/tasks/sim-signal-fires.md, design 52).
import { deltaPosS, normalisePos, type RingKey, type RingPos } from '@arcward/core';
import {
  FIRE_AUTHOR_LOCAL,
  FIRE_AUTHOR_MAX_LENGTH,
  FIRE_BURN_S,
  FIRE_FEED_S,
  FIRE_MAX_LEFT_S,
  FIRE_MIN_SPACING_M,
  FIRE_SNAPSHOT_VERSION,
  type FireOutcome,
  type FireRecord,
  type FireRejectReason,
  type FireRing,
  type FireSnapshot,
  MAX_FIRES_ALIGHT_PER_AUTHOR,
  MAX_FIRES_PER_RING,
  type NearFire,
} from './types.ts';

/** True while the fire burns: `litAtS <= tS < burnsOutAtS`. */
export function isAlight(fire: FireRecord, tS: number): boolean {
  return tS >= fire.litAtS && tS < fire.burnsOutAtS;
}

/** Seconds of burning left at `tS` (0 when out, or not yet lit). */
export function fireTimeLeftS(fire: FireRecord, tS: number): number {
  return isAlight(fire, tS) ? fire.burnsOutAtS - tS : 0;
}

const isTime = (t: unknown): t is number => typeof t === 'number' && Number.isFinite(t) && t >= 0;

function isPos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object') return false;
  const p = pos as RingPos;
  return (
    Number.isFinite(p.ts0) && Number.isFinite(p.s) && Number.isFinite(p.u) && Number.isFinite(p.h)
  );
}

function isAuthor(author: unknown): author is string {
  return typeof author === 'string' && author.length > 0 && author.length <= FIRE_AUTHOR_MAX_LENGTH;
}

function hasOnlyKeys(value: object, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && own.every((k) => keys.includes(k));
}

const SNAPSHOT_KEYS = ['version', 'ringKey', 'nextSeq', 'fires'];
const FIRE_KEYS = ['id', 'pos', 'author', 'litAtS', 'burnsOutAtS', 'seq'];
const POS_KEYS = ['ts0', 's', 'u', 'h'];

const refuse = (reason: FireRejectReason): FireOutcome => ({ ok: false, reason, fire: null });

export class RingFireLog {
  readonly ringKey: RingKey;
  readonly #circumferenceM: number;
  readonly #halfWidthM: number;
  /** In `seq` order (insertion order). */
  #fires = new Map<string, FireRecord>();
  #nextSeq = 1;

  constructor(ringKey: RingKey, ring: FireRing) {
    if (!(ring.circumferenceM > 0) || !(ring.widthM > 0)) {
      throw new Error('RingFireLog needs a ring with a positive circumference and width');
    }
    this.ringKey = ringKey;
    this.#circumferenceM = ring.circumferenceM;
    this.#halfWidthM = ring.widthM / 2;
  }

  /** Records held, alight or not. */
  get count(): number {
    return this.#fires.size;
  }

  get(id: string): FireRecord | undefined {
    return this.#fires.get(id);
  }

  /** Every record held, oldest first. Burnt-out fires stay until the next `lightFire`. */
  list(): FireRecord[] {
    return [...this.#fires.values()];
  }

  /**
   * Lights a fire at `pos` at time `nowS`. Refused with a reason when the author already
   * has three alight, another alight fire is within 50 m, or the place or time is bad.
   * Fires that had burnt out by `nowS` are dropped first.
   */
  lightFire(pos: RingPos, nowS: number, author: string = FIRE_AUTHOR_LOCAL): FireOutcome {
    if (!isTime(nowS)) return refuse('invalid-time');
    if (!isAuthor(author)) return refuse('invalid-author');
    if (!isPos(pos)) return refuse('invalid-pos');
    if (Math.abs(pos.u) > this.#halfWidthM) return refuse('out-of-bounds');
    const at = normalisePos({ ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h }, this.#circumferenceM);

    let mine = 0;
    for (const fire of this.#fires.values()) {
      if (!isAlight(fire, nowS)) continue;
      if (fire.author === author) mine += 1;
      if (this.#distanceM(at, fire.pos) < FIRE_MIN_SPACING_M) return refuse('too-close');
    }
    if (mine >= MAX_FIRES_ALIGHT_PER_AUTHOR) return refuse('limit');

    for (const fire of this.#fires.values()) {
      if (nowS >= fire.burnsOutAtS) this.#fires.delete(fire.id);
    }
    if (this.#fires.size >= MAX_FIRES_PER_RING) return refuse('ring-full');

    const seq = this.#nextSeq++;
    const fire: FireRecord = {
      id: `fire-${seq}`,
      pos: at,
      author,
      litAtS: nowS,
      burnsOutAtS: nowS + FIRE_BURN_S,
      seq,
    };
    this.#fires.set(fire.id, fire);
    return { ok: true, fire };
  }

  /** Feeds a fire that is alight: adds burn time, never past 24 hours from `nowS`. */
  feedFire(id: string, nowS: number): FireOutcome {
    if (!isTime(nowS)) return refuse('invalid-time');
    const fire = this.#fires.get(id);
    if (!fire) return refuse('unknown-fire');
    if (!isAlight(fire, nowS)) return refuse('burnt-out');
    const fed: FireRecord = {
      ...fire,
      burnsOutAtS: Math.min(fire.burnsOutAtS + FIRE_FEED_S, nowS + FIRE_MAX_LEFT_S),
    };
    this.#fires.set(id, fed);
    return { ok: true, fire: fed };
  }

  /** Every fire on the ring alight at `nowS`, oldest first. */
  firesAlight(nowS: number): FireRecord[] {
    const out: FireRecord[] = [];
    for (const fire of this.#fires.values()) if (isAlight(fire, nowS)) out.push(fire);
    return out;
  }

  /** Fires alight at `nowS` within `radiusM` of `pos`, nearest first. */
  firesNear(pos: RingPos, radiusM: number, nowS: number): NearFire[] {
    const out: NearFire[] = [];
    if (!isPos(pos) || !(radiusM >= 0)) return out;
    for (const fire of this.#fires.values()) {
      if (!isAlight(fire, nowS)) continue;
      const distanceM = this.#distanceM(pos, fire.pos);
      if (distanceM <= radiusM) out.push({ fire, distanceM });
    }
    return out.sort((a, b) => a.distanceM - b.distanceM || a.fire.seq - b.fire.seq);
  }

  /** A plain copy for a local save (JSON-safe). */
  exportSnapshot(): FireSnapshot {
    return {
      version: FIRE_SNAPSHOT_VERSION,
      ringKey: this.ringKey,
      nextSeq: this.#nextSeq,
      fires: this.list().map((f) => ({ ...f, pos: { ...f.pos } })),
    };
  }

  /**
   * Replaces the log with a saved snapshot, or changes nothing and returns false when the
   * snapshot is damaged, for another ring, or carries any field a fire does not have.
   * No restored fire can burn for more than 24 hours past `nowS`.
   */
  importSnapshot(snapshot: unknown, nowS: number): boolean {
    if (!isTime(nowS) || !snapshot || typeof snapshot !== 'object') return false;
    const snap = snapshot as FireSnapshot;
    if (!hasOnlyKeys(snap, SNAPSHOT_KEYS)) return false;
    if (snap.version !== FIRE_SNAPSHOT_VERSION || snap.ringKey !== this.ringKey) return false;
    if (!Number.isSafeInteger(snap.nextSeq) || snap.nextSeq < 1) return false;
    if (!Array.isArray(snap.fires) || snap.fires.length > MAX_FIRES_PER_RING) return false;

    const fires = new Map<string, FireRecord>();
    let lastSeq = 0;
    for (const f of snap.fires as readonly FireRecord[]) {
      if (!f || typeof f !== 'object' || !hasOnlyKeys(f, FIRE_KEYS)) return false;
      if (!Number.isSafeInteger(f.seq) || f.seq <= lastSeq || f.seq >= snap.nextSeq) return false;
      if (f.id !== `fire-${f.seq}` || !isAuthor(f.author)) return false;
      if (!isPos(f.pos) || !hasOnlyKeys(f.pos, POS_KEYS)) return false;
      if (Math.abs(f.pos.u) > this.#halfWidthM) return false;
      if (!isTime(f.litAtS) || !isTime(f.burnsOutAtS) || f.burnsOutAtS < f.litAtS) return false;
      lastSeq = f.seq;
      fires.set(f.id, {
        id: f.id,
        pos: normalisePos({ ...f.pos }, this.#circumferenceM),
        author: f.author,
        litAtS: f.litAtS,
        burnsOutAtS: Math.min(f.burnsOutAtS, nowS + FIRE_MAX_LEFT_S),
        seq: f.seq,
      });
    }
    this.#fires = fires;
    this.#nextSeq = snap.nextSeq;
    return true;
  }

  #distanceM(a: RingPos, b: RingPos): number {
    const ds = deltaPosS(a, b, this.#circumferenceM);
    return Math.hypot(ds, b.u - a.u, b.h - a.h);
  }
}
