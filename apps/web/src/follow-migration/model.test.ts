// Tests first for `web-follow-migration` (#4948): one journey at a time, kept across reloads.
import type { RingKey, RingSpec } from '@arcward/core';
import { cylinderPresets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import type { JourneyEvent } from '@arcward/sim';
import { describe, expect, it } from 'vitest';
import { createFollowMigrationModel, FOLLOW_MIGRATION_STORAGE_PREFIX } from './model.ts';
import { at, HOUR, TEST_YEAR0, testJourney } from './test-journey.ts';

const { spec: BASE } = ringSpecFromName('amber-hollow', cylinderPresets.islandThree as never) as {
  spec: RingSpec;
};
const SPEC = BASE;
const KEY = ringKey(SPEC) as RingKey;

function memoryStorage(): Storage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: () => null,
    length: 0,
  } as never;
}

function setup(storage = memoryStorage()) {
  const events: JourneyEvent[] = [];
  let nowMs = 1_000;
  const model = createFollowMigrationModel({
    storage,
    now: () => nowMs,
    onEvent: (e) => events.push(e),
  });
  model.setRing(SPEC);
  const a = testJourney(KEY);
  const b = testJourney(KEY, 0, 'l5-v1');
  return { model, storage, events, a, b, tick: (ms: number) => (nowMs += ms) };
}

describe('follow-migration model (#4948)', () => {
  it('is unavailable without a ring and idle with one', () => {
    const model = createFollowMigrationModel({});
    expect(model.state.phase).toBe('unavailable');
    model.setRing(SPEC);
    expect(model.state).toMatchObject({ phase: 'idle', offer: 'unknown', journeys: [] });
  });

  it('asks for the offer once, then lists the journeys with titles', () => {
    const { model, a, b } = setup();
    expect(model.requestOffer()).toBe(true);
    expect(model.state).toMatchObject({ phase: 'idle', offer: 'loading' });
    expect(model.requestOffer()).toBe(false);
    model.setOffer([a, b]);
    const state = model.state;
    expect(state.phase).toBe('idle');
    if (state.phase !== 'idle') return;
    expect(state.offer).toBe('ready');
    expect(state.journeys.map((j) => j.id)).toEqual([a.id, b.id]);
    expect(state.journeys[0]?.title).toBe('Blue shelf to Amber erg');
    // Two journeys with the same title are told apart.
    expect(state.journeys[1]?.title).toBe('Blue shelf to Amber erg (second herd)');
    model.setOffer([]);
    expect(model.state).toMatchObject({ phase: 'idle', offer: 'none' });
  });

  it('follows one journey at a time', () => {
    const { model, a, b } = setup();
    model.onView(at(0), a.startS + 60);
    model.setOffer([a, b]);
    expect(model.join(a.id)).toBe(true);
    expect(model.state.phase).toBe('following');
    expect(model.join(b.id)).toBe(false);
    expect(model.state).toMatchObject({ phase: 'following', journey: { id: a.id } });
    expect(model.leave()).toBe(true);
    expect(model.state.phase).toBe('idle');
    expect(model.join(b.id)).toBe(true);
    expect(model.state).toMatchObject({ phase: 'following', journey: { id: b.id } });
  });

  it('shows the stages, which is next, and how far the herd is', () => {
    const { model, a, tick } = setup();
    model.onView(at(0), a.startS + 60);
    model.setOffer([a]);
    model.join(a.id);
    tick(2000);
    const between = a.startS + 2 * HOUR;
    model.onView(at(3500, 50), between, between);
    const state = model.state;
    if (state.phase !== 'following') throw new Error(state.phase);
    expect(state.realTime).toBe(true);
    expect(state.nowS).toBe(between);
    expect(state.withHerd).toBe(true);
    expect(state.herdDistanceM).toBeLessThan(10);
    expect(state.nextStageIndex).toBe(1);
    expect(state.stages.map((s) => s.when)).toEqual(['past', 'next', 'later', 'later']);
    expect(state.stages.map((s) => s.witnessed)).toEqual([false, false, false, false]);
    expect(state.stages[1]?.label).toContain('The crossing at ');
    expect(state.herd?.stageIndex).toBe(-1);
  });

  it('uses ring time when the clock is being previewed', () => {
    const { model, a, events, tick } = setup();
    const stage = a.stages[1] as (typeof a.stages)[number];
    model.onView(at(0), a.startS + 60, a.startS + 60);
    model.setOffer([a]);
    model.join(a.id);
    tick(2000);
    // The time panel shows the stage's window, but ring time is still two hours earlier.
    model.onView(stage.pos, stage.startS + 100, a.startS + 120);
    expect(events).toEqual([]);
    tick(2000);
    // Ring time reaches the window: it counts, whatever the previewed time of day says.
    model.onView(stage.pos, a.startS + 5, stage.startS + 100);
    expect(events.map((e) => e.type)).toEqual(['stageWitnessed']);
  });

  it('counts a stage, tells the page once, and marks the row', () => {
    const { model, a, events } = setup();
    const stage = a.stages[1] as (typeof a.stages)[number];
    model.onView(at(0), a.startS + 60);
    model.setOffer([a]);
    model.join(a.id);
    model.onView(stage.pos, stage.startS + 100);
    model.onView(stage.pos, stage.startS + 200);
    expect(events.length).toBe(1);
    const state = model.state;
    if (state.phase !== 'following') throw new Error(state.phase);
    expect(state.stages[1]).toMatchObject({ witnessed: true, when: 'now' });
    expect(state.herd?.stageIndex).toBe(1);
  });

  it('ends on the last page, and leaving it returns to the offer', () => {
    const { model, a, events } = setup();
    model.onView(at(0), a.startS + 60);
    model.setOffer([a]);
    model.join(a.id);
    const first = a.stages[0] as (typeof a.stages)[number];
    model.onView(first.pos, first.startS + 120);
    model.onView(at(0), a.endS + 10);
    expect(events.map((e) => e.type)).toEqual(['stageWitnessed', 'journeyFinished']);
    expect(model.state).toMatchObject({
      phase: 'finished',
      witnessedCount: 1,
      stageCount: 4,
      completed: false,
    });
    expect(model.leave()).toBe(true);
    expect(model.state).toMatchObject({ phase: 'idle', pastJourneys: 1 });
  });

  it('keeps the joined journey across a reload, per ring', () => {
    const storage = memoryStorage();
    const first = setup(storage);
    const stage = first.a.stages[0] as (typeof first.a.stages)[number];
    first.model.onView(at(0), first.a.startS + 60);
    first.model.setOffer([first.a]);
    first.model.join(first.a.id);
    first.model.onView(stage.pos, stage.startS + 120);
    expect([...storage.map.keys()]).toEqual([FOLLOW_MIGRATION_STORAGE_PREFIX + KEY]);

    const again = setup(storage);
    const state = again.model.state;
    if (state.phase !== 'following') throw new Error(state.phase);
    expect(state.journey.id).toBe(first.a.id);
    expect(state.stages[0]?.witnessed).toBe(true);
    // The stage does not count a second time after the reload.
    again.model.onView(stage.pos, stage.startS + 300);
    expect(again.events).toEqual([]);
  });

  it('ignores stored state that is damaged, too large or for another ring', () => {
    const storage = memoryStorage();
    storage.setItem(FOLLOW_MIGRATION_STORAGE_PREFIX + KEY, '{not json');
    expect(setup(storage).model.state.phase).toBe('idle');
    storage.setItem(FOLLOW_MIGRATION_STORAGE_PREFIX + KEY, `"${'x'.repeat(70_000)}"`);
    expect(setup(storage).model.state.phase).toBe('idle');
    storage.setItem(
      FOLLOW_MIGRATION_STORAGE_PREFIX + KEY,
      JSON.stringify({
        version: 1,
        ringKey: 'other',
        circumferenceM: 1,
        active: null,
        records: [],
      }),
    );
    expect(setup(storage).model.state.phase).toBe('idle');
  });

  it('forgets the offer once the player is far from where it was made', () => {
    const { model, a } = setup();
    model.onView(at(0), a.startS + 60);
    model.setOffer([a]);
    model.onView(at(5000), a.startS + 70);
    expect(model.state).toMatchObject({ phase: 'idle', offer: 'ready' });
    // Half the cylinder away: those herds are not the ones near here any more.
    model.onView(at(10_000, 30_000), a.startS + 80);
    expect(model.state).toMatchObject({ phase: 'idle', offer: 'unknown', journeys: [] });
    expect(model.requestOffer()).toBe(true);
  });

  it('works with no storage at all', () => {
    const model = createFollowMigrationModel({ storage: null });
    model.setRing(SPEC);
    const a = testJourney(KEY);
    model.onView(at(0), TEST_YEAR0 + 60);
    model.setOffer([a]);
    expect(model.join(a.id)).toBe(true);
    model.flush();
  });

  it('does not redraw more than once a second while nothing happens', () => {
    let draws = 0;
    let nowMs = 0;
    const model = createFollowMigrationModel({ now: () => nowMs, onChange: () => draws++ });
    model.setRing(SPEC);
    const a = testJourney(KEY);
    model.onView(at(0), a.startS + 60);
    model.setOffer([a]);
    model.join(a.id);
    const before = draws;
    for (let i = 0; i < 120; i++) {
      nowMs += 16;
      model.onView(at(i), a.startS + 61 + i * 0.016);
    }
    // 120 frames is about two seconds.
    expect(draws - before).toBeLessThanOrEqual(2);
  });
});
