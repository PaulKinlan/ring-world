// Tests first for `sim-migration-journey` (#4947, design 58, idea G8): being inside a stage's
// window and radius counts once, being absent does not, and the state survives a reload.
import { type RingKey, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { herdAt, type Journey, type JourneyStage, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { FieldJournalLog } from '../journal/log.ts';
import { journeyChapterRequest, recordChapterInJournal } from './journal.ts';
import { journeysOnOffer } from './offer.ts';
import { JourneyTracker } from './tracker.ts';
import {
  JOURNEY_SNAPSHOT_VERSION,
  type JourneyEvent,
  type JourneySnapshot,
  type StageWitnessedEvent,
} from './types.ts';

const KEY = 'test-ring' as RingKey;
const C = 20_480;
const HOUR = 3600;
const YEAR0 = 1_000_000;

function at(absS: number, u = 0, h = 0): RingPos {
  const wrapped = ((absS % C) + C) % C;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  return { ts0, s: wrapped - ts0 * TILE_BASE_M, u, h };
}

/** A four stage journey along the ring, 5 km apart: an hour at each stage, two hours between. */
function journey(year = 0, speciesId = 'l1-v0'): Journey {
  const startS = YEAR0 + year * 10 * HOUR;
  const kinds = ['wintering', 'crossing', 'summer-grounds', 'winter-refuge'] as const;
  const stages: JourneyStage[] = kinds.map((kind, i) => ({
    index: i,
    kind,
    pos: at(1000 + i * 5000, 100 * i, 10 * i),
    startS: startS + i * 3 * HOUR,
    endS: startS + i * 3 * HOUR + HOUR,
    province: 'Blue shelf',
    crossesWater: i === 1,
  }));
  return {
    v: 1,
    id: `y${year}-${speciesId}`,
    ringKey: KEY,
    year,
    speciesId,
    lineageIndex: 1,
    startS,
    endS: startS + 10 * HOUR,
    periodS: 10 * HOUR,
    circumferenceM: C,
    withinM: 2000,
    stages,
  };
}

function joined(j = journey(), nowS = j.startS + 60): JourneyTracker {
  const t = new JourneyTracker(KEY, C);
  t.offerJourneys([j, journey(0, 'l5-v1')]);
  expect(t.joinJourney(j.id, nowS).ok).toBe(true);
  return t;
}

const mid = (stage: JourneyStage): number => (stage.startS + stage.endS) / 2;
const stageOf = (j: Journey, i: number): JourneyStage => j.stages[i] as JourneyStage;

describe('JourneyTracker (#4947)', () => {
  it('joins a journey on offer, one at a time, and leaves it', () => {
    const j = journey();
    const t = new JourneyTracker(KEY, C);
    expect(t.journeyState().joined).toBeNull();
    expect(t.joinJourney(j.id, j.startS)).toEqual({ ok: false, reason: 'unknown-journey' });
    t.offerJourneys([j, journey(0, 'l5-v1')]);
    expect(t.journeyState().offered.map((o) => o.id)).toEqual([j.id, 'y0-l5-v1']);
    expect(t.joinJourney(j.id, Number.NaN)).toEqual({ ok: false, reason: 'invalid-time' });
    expect(t.joinJourney(j.id, j.endS + 1)).toEqual({ ok: false, reason: 'journey-over' });
    const out = t.joinJourney(j.id, j.startS + 60);
    expect(out.ok).toBe(true);
    expect(t.journeyState().joined?.journey.id).toBe(j.id);
    expect(t.journeyState().joined?.witnessedS).toEqual([null, null, null, null]);
    // One journey at a time.
    expect(t.joinJourney('y0-l5-v1', j.startS + 60)).toEqual({
      ok: false,
      reason: 'already-joined',
    });
    expect(t.leaveJourney()).toBe(true);
    expect(t.leaveJourney()).toBe(false);
    expect(t.journeyState().joined).toBeNull();
    expect(t.joinJourney('y0-l5-v1', j.startS + 60).ok).toBe(true);
  });

  it('counts a stage once when the player is inside its window and radius', () => {
    const j = journey();
    const t = joined(j);
    const events: JourneyEvent[] = [];
    t.onJourneyEvent((e) => events.push(e));
    const stage = stageOf(j, 1);
    const near = at(1000 + 5000 + 1500, 100);
    const ev = t.update(near, mid(stage)) as StageWitnessedEvent;
    expect(ev?.type).toBe('stageWitnessed');
    expect(ev.journeyId).toBe(j.id);
    expect(ev.ringKey).toBe(KEY);
    expect(ev.stage.index).toBe(1);
    expect(ev.witnessedS).toBe(mid(stage));
    expect(ev.witnessedCount).toBe(1);
    expect(ev.stageCount).toBe(4);
    // Staying, leaving and coming back in the same window does not count again.
    expect(t.update(near, mid(stage) + 10)).toBeNull();
    expect(t.update(at(0), mid(stage) + 20)).toBeNull();
    expect(t.update(near, mid(stage) + 30)).toBeNull();
    expect(events.length).toBe(1);
    expect(t.journeyState().joined?.witnessedS).toEqual([null, mid(stage), null, null]);
  });

  it('does not count a stage for a player who is absent', () => {
    const j = journey();
    const t = joined(j);
    const stage = stageOf(j, 1);
    // Too far (2.5 km along, and 2.5 km across).
    expect(t.update(at(6000 + 2500, 100), mid(stage))).toBeNull();
    expect(t.update(at(6000, 100 + 2500), mid(stage))).toBeNull();
    // At the place, but before and after the window.
    expect(t.update(at(6000, 100), stage.startS - 5)).toBeNull();
    expect(t.update(at(6000, 100), stage.endS + 5)).toBeNull();
    // At another stage's place during this window.
    expect(t.update(at(11_000, 200), mid(stage))).toBeNull();
    // Bad input is ignored.
    expect(t.update({ ts0: Number.NaN, s: 0, u: 0, h: 0 }, mid(stage))).toBeNull();
    expect(t.update(at(6000, 100), Number.NaN)).toBeNull();
    expect(t.journeyState().joined?.witnessedS).toEqual([null, null, null, null]);
  });

  it('measures across the seam of the ring by the short way', () => {
    const j = journey();
    const stages = j.stages.map((s, i) => (i === 0 ? { ...s, pos: at(C - 300) } : s));
    const seam = { ...j, stages };
    const t = joined(seam);
    expect(t.update(at(900), mid(stageOf(seam, 0)))?.type).toBe('stageWitnessed');
  });

  it('counts nothing when no journey is joined', () => {
    const j = journey();
    const t = new JourneyTracker(KEY, C);
    t.offerJourneys([j]);
    expect(t.update(stageOf(j, 0).pos, mid(stageOf(j, 0)))).toBeNull();
  });

  it('lets a late joiner catch up down the trail; earlier chapters stay empty', () => {
    const j = journey();
    const t = joined(j, stageOf(j, 2).startS - 100);
    expect(t.update(stageOf(j, 2).pos, mid(stageOf(j, 2)))?.type).toBe('stageWitnessed');
    const last = t.update(stageOf(j, 3).pos, mid(stageOf(j, 3))) as StageWitnessedEvent;
    expect(last.finished).toBe(true);
    const state = t.journeyState();
    expect(state.joined?.witnessedS.map((w) => w !== null)).toEqual([false, false, true, true]);
    expect(state.finished).toBe(true);
  });

  it('says where the herd is, how far, and what comes next', () => {
    const j = journey();
    const t = joined(j);
    const between = (stageOf(j, 0).endS + stageOf(j, 1).startS) / 2;
    t.update(at(3500, 50), between);
    const state = t.journeyState();
    expect(state.herd).toEqual(herdAt(j, between));
    expect(state.herd?.stageIndex).toBe(-1);
    expect(state.distanceM).toBeCloseTo(0, 6);
    expect(state.withHerd).toBe(true);
    expect(state.nextStageIndex).toBe(1);
    expect(state.finished).toBe(false);
    t.update(at(15_000), between);
    expect(t.journeyState().withHerd).toBe(false);
    expect(t.journeyState().distanceM).toBeGreaterThan(2000);
    // During a stage's window the next stage is that stage.
    t.update(at(0), mid(stageOf(j, 2)));
    expect(t.journeyState().nextStageIndex).toBe(2);
  });

  it('finishes when the year ends, once, and keeps a record of what was seen', () => {
    const j = journey();
    const t = joined(j);
    const events: JourneyEvent[] = [];
    t.onJourneyEvent((e) => events.push(e));
    t.update(stageOf(j, 0).pos, mid(stageOf(j, 0)));
    expect(t.update(at(0), j.endS + 10)?.type).toBe('journeyFinished');
    expect(t.update(at(0), j.endS + 20)).toBeNull();
    expect(events.map((e) => e.type)).toEqual(['stageWitnessed', 'journeyFinished']);
    const state = t.journeyState();
    expect(state.finished).toBe(true);
    expect(state.nextStageIndex).toBe(-1);
    // The finished journey stays joined (for its last page) until the player leaves it.
    expect(state.joined?.journey.id).toBe(j.id);
    expect(t.leaveJourney()).toBe(true);
    expect(t.journeyState().records).toEqual([
      {
        journeyId: j.id,
        speciesId: 'l1-v0',
        year: 0,
        stageCount: 4,
        witnessedS: [mid(stageOf(j, 0)), null, null, null],
        completed: false,
      },
    ]);
    // Next year they go again: the new year's journey can be joined.
    const next = journey(1);
    t.offerJourneys([next]);
    expect(t.joinJourney(next.id, next.startS + 1).ok).toBe(true);
  });

  it('marks a journey completed when every stage was witnessed', () => {
    const j = journey();
    const t = joined(j);
    const seen: JourneyEvent[] = [];
    t.onJourneyEvent((e) => seen.push(e));
    for (const stage of j.stages) t.update(stage.pos, mid(stage));
    expect(seen.map((e) => e.type)).toEqual([
      'stageWitnessed',
      'stageWitnessed',
      'stageWitnessed',
      'stageWitnessed',
      'journeyFinished',
    ]);
    t.leaveJourney();
    expect(t.journeyState().records[0]?.completed).toBe(true);
  });

  it('leaves no record of a journey nothing was seen on', () => {
    const t = joined();
    t.leaveJourney();
    expect(t.journeyState().records).toEqual([]);
  });

  it('survives a reload: the snapshot is plain JSON and restores the same state', () => {
    const j = journey();
    const t = joined(j);
    t.update(stageOf(j, 0).pos, mid(stageOf(j, 0)));
    t.update(stageOf(j, 1).pos, mid(stageOf(j, 1)));
    const snap = JSON.parse(JSON.stringify(t.snapshot())) as JourneySnapshot;
    expect(snap.version).toBe(JOURNEY_SNAPSHOT_VERSION);

    const again = new JourneyTracker(KEY, C);
    expect(again.restore(snap)).toBe(true);
    expect(again.snapshot()).toEqual(t.snapshot());
    expect(again.journeyState().joined?.journey).toEqual(j);
    // Already witnessed stages do not count again after the reload; new ones do.
    expect(again.update(stageOf(j, 1).pos, mid(stageOf(j, 1)) + 1)).toBeNull();
    expect(again.update(stageOf(j, 2).pos, mid(stageOf(j, 2)))?.type).toBe('stageWitnessed');
    // The finished notice is not repeated after a reload either.
    again.update(at(0), j.endS + 1);
    const third = new JourneyTracker(KEY, C);
    expect(third.restore(JSON.parse(JSON.stringify(again.snapshot())))).toBe(true);
    expect(third.update(at(0), j.endS + 2)).toBeNull();
    expect(third.journeyState().finished).toBe(true);
  });

  it('refuses a snapshot that is damaged or belongs to another ring', () => {
    const j = journey();
    const t = joined(j);
    t.update(stageOf(j, 0).pos, mid(stageOf(j, 0)));
    const good = t.snapshot();
    const fresh = (): JourneyTracker => new JourneyTracker(KEY, C);
    expect(fresh().restore(null)).toBe(false);
    expect(fresh().restore({ ...good, version: 99 })).toBe(false);
    expect(fresh().restore({ ...good, ringKey: 'other' })).toBe(false);
    expect(fresh().restore({ ...good, circumferenceM: C + 64 })).toBe(false);
    const active = good.active as NonNullable<JourneySnapshot['active']>;
    const bad = (journeyPatch: object): unknown => ({
      ...good,
      active: { ...active, journey: { ...active.journey, ...journeyPatch } },
    });
    expect(fresh().restore(bad({ stages: [] }))).toBe(false);
    expect(fresh().restore(bad({ id: 'x'.repeat(200) }))).toBe(false);
    expect(fresh().restore(bad({ endS: Number.NaN }))).toBe(false);
    expect(
      fresh().restore(bad({ stages: active.journey.stages.map((s) => ({ ...s, pos: null })) })),
    ).toBe(false);
    expect(fresh().restore({ ...good, active: { ...active, witnessedS: [1] } })).toBe(false);
    // A refused restore leaves the tracker as it was.
    const kept = joined(j);
    expect(kept.restore({ ...good, version: 99 })).toBe(false);
    expect(kept.journeyState().joined?.journey.id).toBe(j.id);
    // Unknown extra fields are dropped, not kept.
    const extra = fresh();
    expect(extra.restore(bad({ evil: '<script>' }))).toBe(true);
    expect('evil' in (extra.snapshot().active?.journey ?? {})).toBe(false);
  });

  it('writes a pinned journey journal chapter for a witnessed stage (#5115)', () => {
    const j = journey();
    const t = joined(j);
    const log = new FieldJournalLog(KEY, C);
    const ev = t.update(stageOf(j, 1).pos, mid(stageOf(j, 1))) as StageWitnessedEvent;
    const req = journeyChapterRequest(ev);
    expect(req.kind).toBe('journey');
    expect(req.pinned).toBe(true);
    expect(req.simTimeS).toBe(ev.witnessedS);
    expect(req.pos).toEqual(stageOf(j, 1).pos);
    expect(req.tags).toBeUndefined();
    const out = recordChapterInJournal(log, ev);
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.entry.kind).toBe('journey');
      expect(out.entry.tags).toEqual([]);
      expect(out.entry.pinned).toBe(true);
    }
    expect(log.summary().countsByKind.journey).toBe(1);
  });

  it('offers the journeys of the ring year that holds now, near the player', () => {
    const { spec } = ringSpecFromName('amber-hollow', cylinderPresets.heavensRiver as never) as {
      spec: RingSpec;
    };
    const ctx = ringContext(spec);
    const nowS = 29_000_000;
    const offer = journeysOnOffer(ctx, nowS, { ts0: 0, s: 0, u: 0, h: 0 });
    expect(offer.length).toBeGreaterThan(0);
    for (const j of offer) {
      expect(j.startS).toBeLessThanOrEqual(nowS);
      expect(j.endS).toBeGreaterThan(nowS);
    }
    const t = new JourneyTracker(offer[0]?.ringKey as RingKey, spec.circumferenceM);
    t.offerJourneys(offer);
    const first = offer[0] as Journey;
    expect(t.joinJourney(first.id, nowS).ok).toBe(true);
    // Walk with the herd through the rest of the year: every stage still to come is witnessed.
    let witnessed = 0;
    for (let s = nowS; s <= first.endS; s += 120) {
      if (t.update(herdAt(first, s).pos, s)?.type === 'stageWitnessed') witnessed++;
    }
    const toCome = first.stages.filter((st) => st.endS >= nowS).length;
    expect(witnessed).toBe(toCome);
    expect(JSON.parse(JSON.stringify(t.snapshot()))).toEqual(t.snapshot());
  });
});
