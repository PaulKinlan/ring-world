// Lap tracking for one ring (#4928). Pure: no World, no worker, no clock of its own, so it
// runs wherever the cairn and journal logs run (the page keeps those on the main thread and
// feeds them the sim's view). Zero allocation per `update` while a lap is under way.
import { deltaPosS, type RingKey, type RingPos } from '@arcward/core';
import {
  LAP_DIRECTION_DEADBAND_M,
  LAP_FINISH_RADIUS_M,
  LAP_MODES,
  LAP_SNAPSHOT_VERSION,
  type LapCompleteEvent,
  type LapCompleteListener,
  type LapDirection,
  type LapMode,
  type LapProgress,
  type LapRecord,
  type LapSnapshot,
  type LapTravelState,
  MAX_LAP_RECORDS_PER_RING,
  type StartLapOutcome,
} from './types.ts';

const MAX_CAIRN_ID_LENGTH = 96;
const MAX_COORD_M = 1e15;

function isFinitePos(pos: unknown): pos is RingPos {
  if (pos == null || typeof pos !== 'object') return false;
  const p = pos as RingPos;
  return (
    Number.isFinite(p.ts0) &&
    Number.isFinite(p.s) &&
    Number.isFinite(p.u) &&
    Number.isFinite(p.h) &&
    Math.abs(p.ts0) <= MAX_COORD_M &&
    Math.abs(p.s) <= MAX_COORD_M &&
    Math.abs(p.u) <= MAX_COORD_M &&
    Math.abs(p.h) <= MAX_COORD_M
  );
}

function isValidCairnId(id: unknown): id is string {
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_CAIRN_ID_LENGTH) return false;
  for (let i = 0; i < id.length; i++) {
    const code = id.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function isValidTime(t: unknown): t is number {
  return typeof t === 'number' && Number.isFinite(t) && t >= 0;
}

/** True when `mode` is one of `LAP_MODES`. */
export function isLapMode(mode: unknown): mode is LapMode {
  return typeof mode === 'string' && (LAP_MODES as readonly string[]).includes(mode);
}

/** The faster of two lap modes (`LAP_MODES` is ordered slowest first). */
export function fasterLapMode(a: LapMode, b: LapMode): LapMode {
  return LAP_MODES.indexOf(b) > LAP_MODES.indexOf(a) ? b : a;
}

/**
 * Sorts what the caller knows about the player's movement into a lap mode. The fly camera and
 * teleports are `other`; any craft tier (the suit's jets included) is `craft`; then glider;
 * otherwise the player is on foot.
 */
export function lapModeFor(travel: LapTravelState | null | undefined): LapMode {
  if (!travel) return 'foot';
  if (travel.teleported || travel.viewMode === 'fly') return 'other';
  if (typeof travel.craftTier === 'string' && travel.craftTier !== 'none') return 'craft';
  if (travel.gliding) return 'glider';
  return 'foot';
}

function copyPos(pos: RingPos): RingPos {
  return { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
}

function sanitizeRecord(raw: unknown, circumferenceM: number): LapRecord | null {
  if (raw == null || typeof raw !== 'object') return null;
  const r = raw as LapRecord;
  if (!isValidCairnId(r.cairnId) || !isFinitePos(r.cairnPos) || !isLapMode(r.mode)) return null;
  if (r.direction !== 'spinward' && r.direction !== 'antispinward') return null;
  if (!isValidTime(r.startedSimS) || !isValidTime(r.completedSimS)) return null;
  if (r.completedSimS < r.startedSimS) return null;
  return {
    cairnId: r.cairnId,
    cairnPos: copyPos(r.cairnPos),
    direction: r.direction,
    mode: r.mode,
    lapLengthM: circumferenceM,
    startedSimS: r.startedSimS,
    completedSimS: r.completedSimS,
    first: false,
    firstOnFoot: false,
  };
}

/**
 * Tracks one lap at a time on one ring. Feed it the player's position with `update`; read
 * `lapProgress()`; listen for `lapComplete` with `onLapComplete` (or take `update`'s return).
 *
 * How a lap is counted (design 53): the tracker sums the signed distance travelled round the
 * ring, shortest way each step, so crossing the coordinate seam is no different from any other
 * step, and walking out and back sums to nothing. The lap is complete when that net distance is
 * a full circumference (less the finish radius) and the player is within `LAP_FINISH_RADIUS_M`
 * of the cairn. The recorded mode is the fastest one used on any step that moved.
 */
export class LapTracker {
  readonly ringKey: RingKey;
  readonly circumferenceM: number;

  #active = false;
  #cairnId = '';
  readonly #cairnPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #lastPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  #netM = 0;
  #mode: LapMode = 'foot';
  #startedSimS = 0;
  #laps: LapRecord[] = [];
  readonly #listeners = new Set<LapCompleteListener>();

  constructor(ringKey: RingKey, circumferenceM: number) {
    if (!Number.isFinite(circumferenceM) || !(circumferenceM > 0)) {
      throw new RangeError(`LapTracker: circumference must be positive, got ${circumferenceM}`);
    }
    this.ringKey = ringKey;
    this.circumferenceM = circumferenceM;
  }

  /** True while a lap is under way. */
  get active(): boolean {
    return this.#active;
  }

  /** Completed laps on this ring, oldest first. */
  get laps(): readonly LapRecord[] {
    return this.#laps;
  }

  /**
   * Starts a lap from a cairn. `playerPos` is where the player is now (defaults to the cairn).
   * One lap at a time: refuses while another is under way.
   */
  startLap(
    cairnId: string,
    cairnPos: RingPos,
    simTimeS: number,
    playerPos: RingPos = cairnPos,
  ): StartLapOutcome {
    if (this.#active) return { ok: false, reason: 'lap-active' };
    if (!isValidCairnId(cairnId)) return { ok: false, reason: 'invalid-cairn' };
    if (!isFinitePos(cairnPos) || !isFinitePos(playerPos)) {
      return { ok: false, reason: 'invalid-pos' };
    }
    if (!isValidTime(simTimeS)) return { ok: false, reason: 'invalid-time' };
    this.#active = true;
    this.#cairnId = cairnId;
    Object.assign(this.#cairnPos, copyPos(cairnPos));
    Object.assign(this.#lastPos, copyPos(playerPos));
    // Start from the player's real offset, so the net distance always agrees with where
    // the player stands relative to the cairn.
    this.#netM = deltaPosS(cairnPos, playerPos, this.circumferenceM);
    this.#mode = 'foot';
    this.#startedSimS = simTimeS;
    return { ok: true, progress: this.lapProgress() as LapProgress };
  }

  /** Gives up the lap under way. The cairn is untouched. Returns false if there was none. */
  abandonLap(): boolean {
    if (!this.#active) return false;
    this.#active = false;
    return true;
  }

  /**
   * Call with the player's position whenever it changes (every tick or every view message).
   * Returns the `lapComplete` event on the step that finishes the lap, else `null`.
   */
  update(pos: RingPos, mode: LapMode, simTimeS: number): LapCompleteEvent | null {
    if (!this.#active || !isFinitePos(pos)) return null;
    const C = this.circumferenceM;
    const last = this.#lastPos;
    const ds = deltaPosS(last, pos, C);
    const du = pos.u - last.u;
    if (Number.isFinite(ds) && (Math.abs(ds) > 1e-6 || Math.abs(du) > 1e-6)) {
      this.#netM += ds;
      if (isLapMode(mode)) this.#mode = fasterLapMode(this.#mode, mode);
    }
    last.ts0 = pos.ts0;
    last.s = pos.s;
    last.u = pos.u;
    last.h = pos.h;

    if (Math.abs(this.#netM) < C - LAP_FINISH_RADIUS_M) return null;
    const toCairnS = deltaPosS(pos, this.#cairnPos, C);
    if (Math.hypot(toCairnS, this.#cairnPos.u - pos.u) > LAP_FINISH_RADIUS_M) return null;

    const completedSimS = isValidTime(simTimeS)
      ? Math.max(simTimeS, this.#startedSimS)
      : this.#startedSimS;
    const lap: LapRecord = {
      cairnId: this.#cairnId,
      cairnPos: copyPos(this.#cairnPos),
      direction: this.#netM > 0 ? 'spinward' : 'antispinward',
      mode: this.#mode,
      lapLengthM: C,
      startedSimS: this.#startedSimS,
      completedSimS,
      first: this.#laps.length === 0,
      firstOnFoot: this.#mode === 'foot' && !this.#laps.some((l) => l.mode === 'foot'),
    };
    this.#active = false;
    this.#pushLap(lap);
    const event: LapCompleteEvent = { type: 'lapComplete', ringKey: this.ringKey, lap };
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // One listener throwing must not lose the lap or stop the others.
      }
    }
    return event;
  }

  /** Progress of the lap under way, or `null` when there is none. */
  lapProgress(): LapProgress | null {
    if (!this.#active) return null;
    const C = this.circumferenceM;
    const abs = Math.abs(this.#netM);
    let direction: LapDirection = 'none';
    if (this.#netM > LAP_DIRECTION_DEADBAND_M) direction = 'spinward';
    else if (this.#netM < -LAP_DIRECTION_DEADBAND_M) direction = 'antispinward';
    const toCairnS = deltaPosS(this.#lastPos, this.#cairnPos, C);
    return {
      cairnId: this.#cairnId,
      fraction: Math.min(1, abs / C),
      direction,
      mode: this.#mode,
      distanceLeftM: Math.max(0, C - abs),
      cairnDistanceM: Math.hypot(toCairnS, this.#cairnPos.u - this.#lastPos.u),
      cairnBearingRad: (toCairnS / C) * 2 * Math.PI,
      startedSimS: this.#startedSimS,
    };
  }

  /** Subscribes to `lapComplete`. Returns the unsubscribe function. */
  onLapComplete(listener: LapCompleteListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Everything needed to carry on after a reload. */
  exportSnapshot(): LapSnapshot {
    return {
      version: LAP_SNAPSHOT_VERSION,
      ringKey: this.ringKey,
      circumferenceM: this.circumferenceM,
      active: this.#active
        ? {
            cairnId: this.#cairnId,
            cairnPos: copyPos(this.#cairnPos),
            lastPos: copyPos(this.#lastPos),
            netM: this.#netM,
            mode: this.#mode,
            startedSimS: this.#startedSimS,
          }
        : null,
      laps: this.#laps.map((l) => ({ ...l, cairnPos: copyPos(l.cairnPos) })),
    };
  }

  /**
   * Restores a snapshot. Rejects (returns false, state unchanged) anything of another version,
   * ring or circumference, or with a damaged lap under way. Damaged finished laps are dropped.
   * The first `update` after a restore measures from the stored last position, so distance
   * walked is not lost and a reload somewhere else on the ring is still counted the short way.
   */
  importSnapshot(raw: unknown): boolean {
    if (raw == null || typeof raw !== 'object') return false;
    const snap = raw as LapSnapshot;
    if (snap.version !== LAP_SNAPSHOT_VERSION) return false;
    if (snap.ringKey !== this.ringKey || snap.circumferenceM !== this.circumferenceM) return false;
    if (!Array.isArray(snap.laps)) return false;
    const a = snap.active;
    if (a != null) {
      if (typeof a !== 'object') return false;
      if (!isValidCairnId(a.cairnId) || !isFinitePos(a.cairnPos) || !isFinitePos(a.lastPos)) {
        return false;
      }
      if (!Number.isFinite(a.netM) || Math.abs(a.netM) > MAX_COORD_M) return false;
      if (!isLapMode(a.mode) || !isValidTime(a.startedSimS)) return false;
    }
    this.#laps = [];
    for (const rawLap of snap.laps) {
      const lap = sanitizeRecord(rawLap, this.circumferenceM);
      if (lap) this.#laps.push(lap);
    }
    this.#refreshFirsts();
    this.#trim();
    if (a) {
      this.#active = true;
      this.#cairnId = a.cairnId;
      Object.assign(this.#cairnPos, copyPos(a.cairnPos));
      Object.assign(this.#lastPos, copyPos(a.lastPos));
      this.#netM = a.netM;
      this.#mode = a.mode;
      this.#startedSimS = a.startedSimS;
    } else {
      this.#active = false;
    }
    return true;
  }

  #pushLap(lap: LapRecord): void {
    this.#laps.push(lap);
    this.#trim();
  }

  /** Keeps the first lap, the first lap on foot, and the newest ones. */
  #trim(): void {
    while (this.#laps.length > MAX_LAP_RECORDS_PER_RING) {
      const drop = this.#laps.findIndex((l) => !l.first && !l.firstOnFoot);
      this.#laps.splice(drop < 0 ? 1 : drop, 1);
    }
  }

  #refreshFirsts(): void {
    let seenFoot = false;
    this.#laps = this.#laps.map((lap, i) => {
      const firstOnFoot = lap.mode === 'foot' && !seenFoot;
      if (lap.mode === 'foot') seenFoot = true;
      return { ...lap, first: i === 0, firstOnFoot };
    });
  }
}
