// The follow-the-migration model (task web-follow-migration, #4948, design 58): one
// `JourneyTracker` for the ring the player is on, the journeys on offer, and private
// persistence. No DOM in here; `ui.ts` draws `FollowMigrationState`, `boot.ts` feeds it.
//
// Time is ring time. `onView` takes the view's `ringNowS` when the ring keeps real time and
// falls back to the clock's own time when it does not (then there is no preview to avoid).
import type { RingKey, RingPos, RingSpec } from '@arcward/core';
import { deltaPosS } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { type JourneyEvent, type JourneyState, JourneyTracker } from '@arcward/sim';
import {
  herdAt,
  type Journey,
  type JourneyHerd,
  type JourneyStage,
  type JourneyStageKind,
} from '@arcward/worldgen';
import { journeyTitle, stageLabel } from './format.ts';

export const FOLLOW_MIGRATION_STORAGE_PREFIX = 'arcward.follow-migration.v1:';
/** A stored snapshot larger than this is ignored without parsing. */
export const FOLLOW_MIGRATION_MAX_STORED_BYTES = 64 * 1024;
/** The page is redrawn at most this often while nothing happens, ms. */
export const FOLLOW_MIGRATION_REDRAW_MS = 1_000;
/** The offer is forgotten once the player is this far from where it was made, metres. */
export const OFFER_STALE_M = 25_000;
/** An empty offer is asked for again after this much ring time, seconds. */
export const EMPTY_OFFER_RETRY_S = 3_600;

export interface OfferedJourneyView {
  readonly id: string;
  readonly title: string;
  readonly stageCount: number;
  /** Stages not yet over. */
  readonly stagesLeft: number;
  /** The stage under way or next to come; null when every stage is over. */
  readonly nextStage: StageView | null;
  /** From the player to the herd, metres. Infinity when the player's place is unknown. */
  readonly herdDistanceM: number;
}

export interface StageView {
  readonly index: number;
  readonly kind: JourneyStageKind;
  readonly label: string;
  readonly pos: RingPos;
  /** Ring time, seconds. */
  readonly startS: number;
  readonly endS: number;
  readonly witnessed: boolean;
  readonly when: 'past' | 'now' | 'next' | 'later';
}

export interface FollowedJourneyView {
  readonly id: string;
  readonly title: string;
  readonly circumferenceM: number;
  readonly withinM: number;
  readonly endS: number;
}

export type FollowMigrationState =
  | { readonly phase: 'unavailable' }
  | {
      readonly phase: 'idle';
      readonly offer: 'unknown' | 'loading' | 'none' | 'ready';
      readonly journeys: readonly OfferedJourneyView[];
      /** Journeys followed on this ring before. */
      readonly pastJourneys: number;
      readonly realTime: boolean;
      readonly nowS: number;
    }
  | {
      readonly phase: 'following';
      readonly journey: FollowedJourneyView;
      readonly stages: readonly StageView[];
      readonly nextStageIndex: number;
      readonly herdDistanceM: number;
      readonly withHerd: boolean;
      readonly herd: JourneyHerd | null;
      /** True when the times are real time (the ring keeps real time). */
      readonly realTime: boolean;
      readonly nowS: number;
    }
  | {
      readonly phase: 'finished';
      readonly journey: FollowedJourneyView;
      readonly stages: readonly StageView[];
      readonly witnessedCount: number;
      readonly stageCount: number;
      readonly completed: boolean;
    };

export interface FollowMigrationModelOptions {
  readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  readonly now?: () => number;
  readonly onChange?: (state: FollowMigrationState) => void;
  /** `stageWitnessed` and `journeyFinished`, each once. */
  readonly onEvent?: (event: JourneyEvent) => void;
}

export interface FollowMigrationModel {
  readonly state: FollowMigrationState;
  /** Ring time of the last view, seconds; NaN before the first. */
  readonly nowS: number;
  /** The player's last known place, or null. */
  readonly pos: RingPos | null;
  setRing(spec: RingSpec | undefined): void;
  /** Feed every sim view message. `ringNowS` is the view's ring time when the ring keeps one. */
  onView(pos: RingPos, timeS: number, ringNowS?: number): void;
  /** True when the caller should now work out the offer and call `setOffer`. */
  requestOffer(): boolean;
  setOffer(journeys: readonly Journey[]): void;
  /** One journey at a time. */
  join(id: string): boolean;
  /** Stops following, or closes the last page. */
  leave(): boolean;
  flush(): void;
}

const ORDINALS = ['', '', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function stageViews(
  stages: readonly JourneyStage[],
  witnessedS: readonly (number | null)[] | null,
  nowS: number,
): StageView[] {
  let nextSeen = false;
  return stages.map((stage, i) => {
    let when: StageView['when'] = 'later';
    if (nowS > stage.endS) when = 'past';
    else if (nowS >= stage.startS) when = 'now';
    else if (!nextSeen) {
      when = 'next';
      nextSeen = true;
    }
    return {
      index: stage.index,
      kind: stage.kind,
      label: stageLabel(stage),
      pos: stage.pos,
      startS: stage.startS,
      endS: stage.endS,
      witnessed: witnessedS ? witnessedS[i] != null : false,
      when,
    };
  });
}

function followedView(journey: Journey): FollowedJourneyView {
  return {
    id: journey.id,
    title: journeyTitle(journey),
    circumferenceM: journey.circumferenceM,
    withinM: journey.withinM,
    endS: journey.endS,
  };
}

export function createFollowMigrationModel(
  opts: FollowMigrationModelOptions = {},
): FollowMigrationModel {
  const storage = opts.storage ?? null;
  const now = opts.now ?? (() => Date.now());

  let key = '';
  let circumferenceM = 0;
  let tracker: JourneyTracker | null = null;
  let offer: 'unknown' | 'loading' | 'none' | 'ready' = 'unknown';
  let offered: readonly Journey[] = [];
  let offerExpiresS = Number.POSITIVE_INFINITY;
  let offerPos: RingPos | null = null;
  let lastPos: RingPos | null = null;
  let nowS = Number.NaN;
  let realTime = false;
  let lastPublishMs = Number.NEGATIVE_INFINITY;

  const offeredViews = (): OfferedJourneyView[] => {
    const titles = new Map<string, number>();
    const out: OfferedJourneyView[] = [];
    for (const journey of offered) {
      if (Number.isFinite(nowS) && nowS >= journey.endS) continue;
      const base = journeyTitle(journey);
      const n = (titles.get(base) ?? 0) + 1;
      titles.set(base, n);
      const title = n === 1 ? base : `${base} (${ORDINALS[n] ?? `herd ${n}`} herd)`;
      const t = Number.isFinite(nowS) ? nowS : journey.startS;
      const stages = stageViews(journey.stages, null, t);
      let herdDistanceM = Number.POSITIVE_INFINITY;
      if (lastPos) {
        const herd = herdAt(journey, t);
        herdDistanceM = Math.hypot(
          deltaPosS(lastPos, herd.pos, circumferenceM),
          herd.pos.u - lastPos.u,
        );
      }
      out.push({
        id: journey.id,
        title,
        stageCount: stages.length,
        stagesLeft: stages.filter((s) => s.when !== 'past').length,
        nextStage: stages.find((s) => s.when === 'now' || s.when === 'next') ?? null,
        herdDistanceM,
      });
    }
    return out;
  };

  const compute = (): FollowMigrationState => {
    if (!tracker) return { phase: 'unavailable' };
    const js: JourneyState = tracker.journeyState();
    const joined = js.joined;
    if (!joined) {
      const journeys = offer === 'ready' ? offeredViews() : [];
      return {
        phase: 'idle',
        offer: offer === 'ready' && journeys.length === 0 ? 'none' : offer,
        journeys,
        pastJourneys: js.records.length,
        realTime,
        nowS,
      };
    }
    const journey = joined.journey;
    const t = Number.isFinite(nowS) ? nowS : joined.joinedS;
    const stages = stageViews(journey.stages, joined.witnessedS, t);
    if (js.finished) {
      const witnessedCount = stages.filter((s) => s.witnessed).length;
      return {
        phase: 'finished',
        journey: followedView(journey),
        stages,
        witnessedCount,
        stageCount: stages.length,
        completed: witnessedCount === stages.length,
      };
    }
    return {
      phase: 'following',
      journey: followedView(journey),
      stages,
      nextStageIndex: js.nextStageIndex,
      herdDistanceM: js.distanceM,
      withHerd: js.withHerd,
      herd: js.herd,
      realTime,
      nowS: t,
    };
  };

  const publish = (): void => {
    lastPublishMs = now();
    if (!opts.onChange) return;
    try {
      opts.onChange(compute());
    } catch {
      // A drawing error must not stop the journey.
    }
  };

  const save = (): void => {
    if (!storage || !tracker || !key) return;
    try {
      const snapshot = tracker.snapshot();
      if (!snapshot.active && snapshot.records.length === 0) {
        storage.removeItem(FOLLOW_MIGRATION_STORAGE_PREFIX + key);
        return;
      }
      const text = JSON.stringify(snapshot);
      if (text.length > FOLLOW_MIGRATION_MAX_STORED_BYTES) return;
      storage.setItem(FOLLOW_MIGRATION_STORAGE_PREFIX + key, text);
    } catch {
      // Private mode or a full quota: the journey still works for this visit.
    }
  };

  const load = (): void => {
    if (!storage || !tracker || !key) return;
    try {
      const raw = storage.getItem(FOLLOW_MIGRATION_STORAGE_PREFIX + key);
      if (typeof raw !== 'string' || raw.length > FOLLOW_MIGRATION_MAX_STORED_BYTES) return;
      tracker.restore(JSON.parse(raw));
    } catch {
      // Damaged or unreadable: start clean.
    }
  };

  const emit = (event: JourneyEvent): void => {
    try {
      opts.onEvent?.(event);
    } catch {
      // The journal entry and the ceremony are optional; the stage is already recorded.
    }
  };

  return {
    get state() {
      return compute();
    },
    get nowS() {
      return nowS;
    },
    get pos() {
      return lastPos;
    },
    setRing(next) {
      tracker = null;
      key = '';
      circumferenceM = 0;
      offer = 'unknown';
      offered = [];
      offerExpiresS = Number.POSITIVE_INFINITY;
      offerPos = null;
      lastPos = null;
      nowS = Number.NaN;
      realTime = false;
      const C = next?.circumferenceM;
      if (next && typeof C === 'number' && Number.isFinite(C) && C > 0) {
        try {
          key = ringKey(next);
          circumferenceM = C;
          tracker = new JourneyTracker(key as RingKey, C);
          tracker.onJourneyEvent(emit);
          load();
        } catch {
          tracker = null;
        }
      }
      publish();
    },
    onView(pos, timeS, ringNowS) {
      if (!tracker || !isFinitePos(pos)) return;
      const hasRingTime = typeof ringNowS === 'number' && Number.isFinite(ringNowS);
      const t = hasRingTime ? ringNowS : timeS;
      if (!Number.isFinite(t)) return;
      const first = lastPos === null;
      lastPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
      nowS = t;
      const modeChanged = realTime !== hasRingTime;
      realTime = hasRingTime;
      let changed = first || modeChanged;
      if (tracker.update(lastPos, t)) {
        save();
        changed = true;
      }
      // A new ring year, an hour after finding nothing, or a long way from where the herds
      // were looked for: the offer is worth asking for again.
      const movedOn =
        offerPos !== null &&
        Math.hypot(deltaPosS(offerPos, lastPos, circumferenceM), lastPos.u - offerPos.u) >
          OFFER_STALE_M;
      if ((offer === 'ready' || offer === 'none') && (t >= offerExpiresS || movedOn)) {
        offerPos = null;
        offer = 'unknown';
        offered = [];
        tracker.offerJourneys([]);
        changed = true;
      }
      if (changed || now() - lastPublishMs >= FOLLOW_MIGRATION_REDRAW_MS) publish();
    },
    requestOffer() {
      if (!tracker || offer !== 'unknown') return false;
      offer = 'loading';
      publish();
      return true;
    },
    setOffer(journeys) {
      if (!tracker) return;
      tracker.offerJourneys(Array.isArray(journeys) ? journeys : []);
      offered = tracker.journeyState().offered.slice();
      offer = offered.length > 0 ? 'ready' : 'none';
      offerPos = lastPos;
      const t = Number.isFinite(nowS) ? nowS : 0;
      offerExpiresS =
        offered.length > 0 ? Math.max(...offered.map((j) => j.endS)) : t + EMPTY_OFFER_RETRY_S;
      publish();
    },
    join(id) {
      if (!tracker || !Number.isFinite(nowS)) return false;
      const out = tracker.joinJourney(id, nowS);
      if (!out.ok) return false;
      save();
      publish();
      return true;
    },
    leave() {
      if (!tracker?.leaveJourney()) return false;
      save();
      publish();
      return true;
    },
    flush() {
      save();
    },
  };
}
