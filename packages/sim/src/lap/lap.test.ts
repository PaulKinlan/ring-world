import { type RingKey, type RingPos, TILE_BASE_M } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { FieldJournalLog } from '../journal/log.ts';
import { recordLapInJournal } from './journal.ts';
import { estimateLapTimes } from './table.ts';
import { LapTracker, lapModeFor } from './tracker.ts';
import { LAP_FINISH_RADIUS_M, type LapCompleteEvent, type LapMode } from './types.ts';

const KEY = 'test-ring' as RingKey;
/** Closed Cylinder: 5 x 4,096 m. */
const C = 20_480;

function at(absS: number, u = 0): RingPos {
  const wrapped = ((absS % C) + C) % C;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  return { ts0, s: wrapped - ts0 * TILE_BASE_M, u, h: 0 };
}

/** Moves from `from` to `to` (absolute metres, may pass 0 or C) in steps, returning any event. */
function travel(
  t: LapTracker,
  from: number,
  to: number,
  mode: LapMode = 'foot',
  stepM = 40,
): LapCompleteEvent | null {
  const n = Math.max(1, Math.ceil(Math.abs(to - from) / stepM));
  let done: LapCompleteEvent | null = null;
  for (let i = 1; i <= n; i++) {
    const ev = t.update(at(from + ((to - from) * i) / n), mode, 100 + i);
    if (ev) done = ev;
  }
  return done;
}

describe('LapTracker (#4928)', () => {
  it('walking forward and back does not complete a lap', () => {
    const t = new LapTracker(KEY, C);
    expect(t.startLap('c1', at(1000), 0).ok).toBe(true);
    // Out three quarters of the way round and all the way back: 1.5 circumferences walked.
    expect(travel(t, 1000, 1000 + 0.75 * C)).toBeNull();
    expect(t.lapProgress()?.fraction).toBeCloseTo(0.75, 6);
    expect(travel(t, 1000 + 0.75 * C, 1000)).toBeNull();
    const p = t.lapProgress();
    expect(p?.fraction).toBeCloseTo(0, 6);
    expect(p?.cairnDistanceM).toBeCloseTo(0, 6);
    expect(p?.direction).toBe('none');
    expect(t.active).toBe(true);
    expect(t.laps).toHaveLength(0);
  });

  it('crossing the coordinate seam is seamless, in both directions', () => {
    for (const dir of [1, -1]) {
      const t = new LapTracker(KEY, C);
      const start = dir > 0 ? C - 30 : 30;
      t.startLap('seam', at(start), 0);
      travel(t, start, start + dir * 100, 'foot', 7);
      const p = t.lapProgress();
      expect(p?.fraction).toBeCloseTo(100 / C, 9);
      expect(p?.distanceLeftM).toBeCloseTo(C - 100, 6);
      expect(p?.direction).toBe(dir > 0 ? 'spinward' : 'antispinward');
      expect(p?.cairnDistanceM).toBeCloseTo(100, 6);
    }
  });

  it('completes when the full turn is done and the player is back at the cairn', () => {
    const t = new LapTracker(KEY, C);
    const seen: LapCompleteEvent[] = [];
    t.onLapComplete((e) => seen.push(e));
    t.startLap('c1', at(5000), 10);
    expect(travel(t, 5000, 5000 + C - LAP_FINISH_RADIUS_M - 60)).toBeNull();
    const ev = travel(t, 5000 + C - LAP_FINISH_RADIUS_M - 60, 5000 + C);
    expect(ev?.type).toBe('lapComplete');
    expect(ev?.lap).toMatchObject({
      cairnId: 'c1',
      direction: 'spinward',
      mode: 'foot',
      lapLengthM: C,
      startedSimS: 10,
      first: true,
      firstOnFoot: true,
    });
    expect(seen).toHaveLength(1);
    expect(t.active).toBe(false);
    expect(t.lapProgress()).toBeNull();
    // Carrying on past the cairn does not fire again.
    expect(travel(t, 5000, 5200)).toBeNull();
    expect(seen).toHaveLength(1);
  });

  it('does not complete far from the cairn across the width, and completes antispinward', () => {
    const t = new LapTracker(KEY, C);
    t.startLap('c1', at(0), 0);
    let ev: LapCompleteEvent | null = null;
    for (let i = 1; i <= 600; i++) ev = t.update(at((-C * i) / 600, 400), 'foot', i) ?? ev;
    expect(ev).toBeNull();
    expect(t.lapProgress()?.fraction).toBe(1);
    expect(t.lapProgress()?.distanceLeftM).toBe(0);
    ev = t.update(at(0, 20), 'foot', 700);
    expect(ev?.lap.direction).toBe('antispinward');
  });

  it('records the fastest mode used, and standing still in a craft does not count', () => {
    const t = new LapTracker(KEY, C);
    t.startLap('c1', at(0), 0);
    t.update(at(0), 'craft', 1);
    expect(t.lapProgress()?.mode).toBe('foot');
    travel(t, 0, 4000, 'foot');
    travel(t, 4000, 9000, 'glider');
    expect(t.lapProgress()?.mode).toBe('glider');
    travel(t, 9000, 12_000, 'craft', 400);
    travel(t, 12_000, 15_000, 'glider');
    const ev = travel(t, 15_000, C, 'foot');
    expect(ev?.lap.mode).toBe('craft');
    expect(ev?.lap.first).toBe(true);
    expect(ev?.lap.firstOnFoot).toBe(false);

    t.startLap('c1', at(0), 500);
    const second = travel(t, 0, C, 'foot');
    expect(second?.lap).toMatchObject({ mode: 'foot', first: false, firstOnFoot: true });
  });

  it('sorts travel state into a mode', () => {
    expect(lapModeFor(null)).toBe('foot');
    expect(lapModeFor({ viewMode: 'walk', craftTier: 'none' })).toBe('foot');
    expect(lapModeFor({ viewMode: 'walk', gliding: true })).toBe('glider');
    expect(lapModeFor({ viewMode: 'walk', craftTier: 'flycycle', gliding: true })).toBe('craft');
    expect(lapModeFor({ viewMode: 'fly', craftTier: 'ship' })).toBe('other');
    expect(lapModeFor({ teleported: true })).toBe('other');
  });

  it('progress survives a reload', () => {
    const a = new LapTracker(KEY, C);
    a.startLap('c1', at(C - 500), 42);
    travel(a, C - 500, C - 500 + 0.6 * C, 'glider');
    const json = JSON.parse(JSON.stringify(a.exportSnapshot()));

    const b = new LapTracker(KEY, C);
    expect(b.importSnapshot(json)).toBe(true);
    expect(b.lapProgress()).toEqual(a.lapProgress());
    const ev = travel(b, C - 500 + 0.6 * C, C - 500 + C, 'foot');
    expect(ev?.lap).toMatchObject({ cairnId: 'c1', mode: 'glider', startedSimS: 42, first: true });

    // Finished laps survive too, and a second reload keeps "first" on the first only.
    const c = new LapTracker(KEY, C);
    expect(c.importSnapshot(JSON.parse(JSON.stringify(b.exportSnapshot())))).toBe(true);
    expect(c.active).toBe(false);
    expect(c.laps).toEqual(b.laps);
  });

  it('rejects snapshots from another ring, version or with a damaged lap, unchanged', () => {
    const a = new LapTracker(KEY, C);
    a.startLap('c1', at(0), 0);
    travel(a, 0, 300);
    const good = a.exportSnapshot();
    const b = new LapTracker(KEY, C);
    b.startLap('mine', at(10), 0);
    for (const bad of [
      null,
      'x',
      { ...good, version: 2 },
      { ...good, ringKey: 'other' },
      { ...good, circumferenceM: C * 2 },
      { ...good, laps: 'no' },
      { ...good, active: { ...good.active, netM: Number.NaN } },
      { ...good, active: { ...good.active, mode: 'rocket' } },
      { ...good, active: { ...good.active, cairnId: '' } },
    ]) {
      expect(b.importSnapshot(bad)).toBe(false);
    }
    expect(b.lapProgress()?.cairnId).toBe('mine');
    expect(b.importSnapshot({ ...good, laps: [{ junk: true }] })).toBe(true);
    expect(b.laps).toHaveLength(0);
    expect(b.lapProgress()?.cairnId).toBe('c1');
  });

  it('allows one lap at a time; abandoning leaves it free to start again', () => {
    const t = new LapTracker(KEY, C);
    expect(t.startLap('', at(0), 0)).toEqual({ ok: false, reason: 'invalid-cairn' });
    expect(t.startLap('c1', { ts0: 0, s: Number.NaN, u: 0, h: 0 }, 0)).toEqual({
      ok: false,
      reason: 'invalid-pos',
    });
    expect(t.startLap('c1', at(0), -1)).toEqual({ ok: false, reason: 'invalid-time' });
    expect(t.startLap('c1', at(0), 0).ok).toBe(true);
    expect(t.startLap('c2', at(50), 0)).toEqual({ ok: false, reason: 'lap-active' });
    expect(t.abandonLap()).toBe(true);
    expect(t.abandonLap()).toBe(false);
    expect(t.update(at(100), 'foot', 1)).toBeNull();
    expect(t.startLap('c2', at(50), 0).ok).toBe(true);
  });

  it('starting a few metres from the cairn keeps progress honest', () => {
    const t = new LapTracker(KEY, C);
    t.startLap('c1', at(100), 0, at(108));
    expect(t.lapProgress()?.cairnDistanceM).toBeCloseTo(8, 6);
    // Stepping back over the cairn and on round the other way still needs the whole turn.
    expect(travel(t, 108, 100 - C + 200)).toBeNull();
    expect(travel(t, 100 - C + 200, 100 - C + 10)?.lap.direction).toBe('antispinward');
  });

  it('stays exact on a great ring far from the seam', () => {
    const big = 4096 * 2 ** 28; // about 1.1 million km
    const t = new LapTracker(KEY, big);
    const ts0 = big / TILE_BASE_M - 1;
    t.startLap('c1', { ts0, s: 60, u: 0, h: 0 }, 0);
    t.update({ ts0: 0, s: 2.5, u: 0, h: 0 }, 'foot', 1);
    expect(t.lapProgress()?.distanceLeftM).toBe(big - 6.5);
    expect(t.lapProgress()?.direction).toBe('spinward');
  });

  it('writes a pinned lap journal entry at the cairn (#4964)', () => {
    const t = new LapTracker(KEY, C);
    t.startLap('c1', at(700, 12), 5);
    travel(t, 700, 700 + C / 2);
    const ev = travel(t, 700 + C / 2, 700 + C);
    const log = new FieldJournalLog(KEY, C);
    const out = recordLapInJournal(log, ev?.lap as never);
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.entry).toMatchObject({
        kind: 'lap',
        pinned: true,
        distanceM: C,
        tags: [],
      });
      expect(out.entry.pos.u).toBe(12);
    }
  });
});

describe('lap time table (#4928 step 1)', () => {
  // The table itself is in docs/log/2026-12-11-sim-first-lap.md.
  it('offers a lap by the slowest means that fits in a few sittings, for every preset', () => {
    const offers: Record<string, string> = {};
    for (const [name, o] of Object.entries({ ...presets, ...cylinderPresets })) {
      const { spec } = ringSpecFromSeed(1n, name, o);
      const e = estimateLapTimes(spec.circumferenceM, spec.spinMps);
      expect(e.walkS).toBeGreaterThan(e.runS);
      expect(e.shipCruiseS).toBeGreaterThanOrEqual(e.shipMaxS);
      offers[name] = e.offer ?? 'none';
    }
    expect(offers).toEqual({
      bishop: 'craft',
      great: 'none',
      orbital: 'none',
      small: 'craft',
      tuned: 'craft',
      closedCylinder: 'foot',
      bandedCylinder: 'foot',
      deepCylinder: 'foot',
      topopolis: 'craft',
    });
    // Closed Cylinder: 20,480 m at 1.4 m/s is a little over four hours.
    expect(estimateLapTimes(20_480).walkS / 3600).toBeCloseTo(4.06, 2);
    expect(() => estimateLapTimes(0)).toThrow(RangeError);
  });
});
