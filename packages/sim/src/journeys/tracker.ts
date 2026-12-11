// Following one migration journey on one ring (#4947). Pure: no World, no worker, no clock of
// its own, so it runs wherever the journal and lap logs run (the page keeps those on the main
// thread and feeds them the sim's view). `update` allocates nothing unless a stage is witnessed.
//
// Time is ring time: pass `ringNowS(clock)` (`view.ringNowS` on the page), never a previewed
// time of day. A journey is a real-time thing (design 58, choice FM1).
import { deltaPosS, type RingKey, type RingPos } from '@arcward/core';
import { herdAt, type Journey, type JourneyStage } from '@arcward/worldgen';
import {
  isFinitePos,
  isValidTime,
  sanitizeJourney,
  sanitizeRecord,
  sanitizeWitnessed,
} from './sanitize.ts';
import {
  JOURNEY_SNAPSHOT_VERSION,
  type JoinJourneyOutcome,
  type JourneyEvent,
  type JourneyEventListener,
  type JourneyRecord,
  type JourneySnapshot,
  type JourneyState,
  MAX_JOURNEY_RECORDS_PER_RING,
  MAX_JOURNEYS_ON_OFFER,
} from './types.ts';

/**
 * Tracks the journey the player has joined. Offer it the season's journeys with
 * `offerJourneys`, join one with `joinJourney`, feed it the player's position and ring time
 * with `update`, read `journeyState()`, and listen with `onJourneyEvent`.
 *
 * A stage is witnessed when the player is within the journey's `withinM` of the herd during
 * that stage's window. It counts once. Joining late is fine: the stages already past stay
 * unwitnessed. The journey is finished when its last stage is witnessed or its year ends; it
 * stays joined (for its last page) until the player leaves it.
 */
export class JourneyTracker {
  readonly ringKey: RingKey;
  readonly circumferenceM: number;

  #offered: Journey[] = [];
  #journey: Journey | null = null;
  #joinedS = 0;
  #witnessedS: (number | null)[] = [];
  #finished = false;
  #records: JourneyRecord[] = [];
  readonly #lastPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  #hasPos = false;
  #lastS = Number.NaN;
  readonly #listeners = new Set<JourneyEventListener>();

  constructor(ringKey: RingKey, circumferenceM: number) {
    if (!Number.isFinite(circumferenceM) || !(circumferenceM > 0)) {
      throw new RangeError(`JourneyTracker: circumference must be positive, got ${circumferenceM}`);
    }
    this.ringKey = ringKey;
    this.circumferenceM = circumferenceM;
  }

  /**
   * Sets the journeys that can be joined (the ring year's journeys near the player). Journeys
   * for another ring, or damaged ones, are left out. The joined journey is not affected.
   */
  offerJourneys(journeys: readonly Journey[]): void {
    const offered: Journey[] = [];
    const seen = new Set<string>();
    for (const raw of Array.isArray(journeys) ? journeys : []) {
      if (offered.length >= MAX_JOURNEYS_ON_OFFER) break;
      const journey = sanitizeJourney(raw, this.ringKey, this.circumferenceM);
      if (!journey || seen.has(journey.id)) continue;
      seen.add(journey.id);
      offered.push(journey);
    }
    this.#offered = offered;
  }

  /** Joins a journey on offer at ring time `nowS`. One at a time: leave the other first. */
  joinJourney(id: string, nowS: number): JoinJourneyOutcome {
    const journey = this.#offered.find((j) => j.id === id);
    if (!journey) return { ok: false, reason: 'unknown-journey' };
    if (!isValidTime(nowS)) return { ok: false, reason: 'invalid-time' };
    if (this.#journey) return { ok: false, reason: 'already-joined' };
    if (nowS >= journey.endS) return { ok: false, reason: 'journey-over' };
    this.#journey = journey;
    this.#joinedS = nowS;
    this.#witnessedS = journey.stages.map(() => null);
    this.#finished = false;
    this.#lastS = nowS;
    return { ok: true, state: this.journeyState() };
  }

  /**
   * Stops following. A journey on which at least one stage was witnessed goes into the
   * records. Returns false if none was joined.
   */
  leaveJourney(): boolean {
    const journey = this.#journey;
    if (!journey) return false;
    if (this.#witnessedS.some((w) => w !== null)) {
      this.#records.push({
        journeyId: journey.id,
        speciesId: journey.speciesId,
        year: journey.year,
        stageCount: journey.stages.length,
        witnessedS: this.#witnessedS.slice(),
        completed: this.#witnessedS.every((w) => w !== null),
      });
      if (this.#records.length > MAX_JOURNEY_RECORDS_PER_RING) {
        this.#records.splice(0, this.#records.length - MAX_JOURNEY_RECORDS_PER_RING);
      }
    }
    this.#journey = null;
    this.#witnessedS = [];
    this.#finished = false;
    return true;
  }

  /** Subscribes to `stageWitnessed` and `journeyFinished`. Returns the unsubscribe function. */
  onJourneyEvent(listener: JourneyEventListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * Call with the player's position and ring time whenever they change (every tick or every
   * view message). Returns the event of this step, if any: `stageWitnessed`, or
   * `journeyFinished` when the year ended with nothing witnessed on this step. (A step that
   * witnesses the last stage sends both to listeners and returns `stageWitnessed`.)
   */
  update(pos: RingPos, nowS: number): JourneyEvent | null {
    const journey = this.#journey;
    if (!journey || !isFinitePos(pos) || !isValidTime(nowS)) return null;
    const last = this.#lastPos;
    last.ts0 = pos.ts0;
    last.s = pos.s;
    last.u = pos.u;
    last.h = pos.h;
    this.#hasPos = true;
    this.#lastS = nowS;
    if (this.#finished) return null;

    let witnessed: JourneyEvent | null = null;
    const stages = journey.stages;
    for (let i = 0; i < stages.length; i++) {
      const stage = stages[i] as JourneyStage;
      if (nowS < stage.startS) break;
      if (nowS > stage.endS || this.#witnessedS[i] !== null) continue;
      // The herd is at the stage for the whole of its window.
      const ds = deltaPosS(pos, stage.pos, this.circumferenceM);
      const du = stage.pos.u - pos.u;
      if (ds * ds + du * du > journey.withinM * journey.withinM) break;
      this.#witnessedS[i] = nowS;
      witnessed = {
        type: 'stageWitnessed',
        ringKey: this.ringKey,
        journeyId: journey.id,
        stage,
        witnessedS: nowS,
        witnessedCount: this.#witnessedCount(),
        stageCount: stages.length,
        finished: i === stages.length - 1,
      };
      this.#emit(witnessed);
      break;
    }

    const lastWitnessed = this.#witnessedS[stages.length - 1] !== null;
    if (!lastWitnessed && nowS < journey.endS) return witnessed;
    this.#finished = true;
    const finished: JourneyEvent = {
      type: 'journeyFinished',
      ringKey: this.ringKey,
      journeyId: journey.id,
      witnessedCount: this.#witnessedCount(),
      stageCount: stages.length,
      completed: this.#witnessedS.every((w) => w !== null),
    };
    this.#emit(finished);
    return witnessed ?? finished;
  }

  /** The offer, the joined journey, the herd and what comes next, as of the last `update`. */
  journeyState(): JourneyState {
    const journey = this.#journey;
    const records = this.#records.map((r) => ({ ...r, witnessedS: r.witnessedS.slice() }));
    if (!journey) {
      return {
        offered: this.#offered,
        joined: null,
        herd: null,
        distanceM: Number.POSITIVE_INFINITY,
        withHerd: false,
        nextStageIndex: -1,
        finished: false,
        records,
      };
    }
    const nowS = this.#lastS;
    const herd = herdAt(journey, nowS);
    let distanceM = Number.POSITIVE_INFINITY;
    if (this.#hasPos) {
      const ds = deltaPosS(this.#lastPos, herd.pos, this.circumferenceM);
      distanceM = Math.hypot(ds, herd.pos.u - this.#lastPos.u);
    }
    let nextStageIndex = -1;
    if (!this.#finished) {
      for (const stage of journey.stages) {
        if (stage.endS >= nowS) {
          nextStageIndex = stage.index;
          break;
        }
      }
    }
    return {
      offered: this.#offered,
      joined: {
        journey,
        joinedS: this.#joinedS,
        witnessedS: this.#witnessedS.slice(),
        finished: this.#finished,
      },
      herd,
      distanceM,
      withHerd: distanceM <= journey.withinM,
      nextStageIndex,
      finished: this.#finished,
      records,
    };
  }

  /** Everything needed to carry on after a reload. Plain JSON. */
  snapshot(): JourneySnapshot {
    return {
      version: JOURNEY_SNAPSHOT_VERSION,
      ringKey: this.ringKey,
      circumferenceM: this.circumferenceM,
      active: this.#journey
        ? {
            journey: this.#journey,
            joinedS: this.#joinedS,
            witnessedS: this.#witnessedS.slice(),
            finished: this.#finished,
          }
        : null,
      records: this.#records.map((r) => ({ ...r, witnessedS: r.witnessedS.slice() })),
    };
  }

  /**
   * Restores a snapshot. Rejects (returns false, state unchanged) anything of another version,
   * another ring or another circumference, and anything damaged. Damaged records are dropped
   * one by one. The offer is not stored: call `offerJourneys` again.
   */
  restore(snapshot: unknown): boolean {
    if (snapshot == null || typeof snapshot !== 'object') return false;
    const snap = snapshot as JourneySnapshot;
    if (snap.version !== JOURNEY_SNAPSHOT_VERSION) return false;
    if (snap.ringKey !== this.ringKey || snap.circumferenceM !== this.circumferenceM) return false;

    let journey: Journey | null = null;
    let joinedS = 0;
    let witnessedS: (number | null)[] = [];
    let finished = false;
    if (snap.active != null) {
      if (typeof snap.active !== 'object') return false;
      journey = sanitizeJourney(snap.active.journey, this.ringKey, this.circumferenceM);
      if (!journey || !isValidTime(snap.active.joinedS)) return false;
      const w = sanitizeWitnessed(snap.active.witnessedS, journey.stages.length);
      if (!w) return false;
      joinedS = snap.active.joinedS;
      witnessedS = w;
      finished = snap.active.finished === true;
    }
    const records: JourneyRecord[] = [];
    for (const raw of Array.isArray(snap.records) ? snap.records : []) {
      const record = sanitizeRecord(raw);
      if (record) records.push(record);
    }

    this.#journey = journey;
    this.#joinedS = joinedS;
    this.#witnessedS = witnessedS;
    this.#finished = finished;
    this.#records = records.slice(-MAX_JOURNEY_RECORDS_PER_RING);
    this.#hasPos = false;
    this.#lastS = joinedS;
    return true;
  }

  #witnessedCount(): number {
    let n = 0;
    for (const w of this.#witnessedS) if (w !== null) n++;
    return n;
  }

  #emit(event: JourneyEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        // A listener's failure is not the tracker's.
      }
    }
  }
}
