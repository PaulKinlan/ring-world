// Tests for `sim-signal-fires` (docs/tasks/sim-signal-fires.md, #4924, design 52).
import { CIRC_QUANTUM_M, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { fireTimeLeftS, isAlight, RingFireLog } from './log.ts';
import {
  FIRE_BURN_S,
  FIRE_FEED_S,
  FIRE_MAX_LEFT_S,
  FIRE_MIN_SPACING_M,
  type FireRecord,
  MAX_FIRES_ALIGHT_PER_AUTHOR,
} from './types.ts';

const C = 16 * CIRC_QUANTUM_M;
const RING = { circumferenceM: C, widthM: 1_000_000 };
const KEY = 'fixture:test';
// A real-clock start (seconds since 1970), so float precision is tested at real magnitudes.
const T0 = 1_797_000_000;

const at = (sM: number, u = 0): RingPos => {
  const ts0 = Math.floor(sM / TILE_BASE_M);
  return { ts0, s: sM - ts0 * TILE_BASE_M, u, h: 0 };
};

function lit(log: RingFireLog, pos: RingPos, nowS: number, author?: string): FireRecord {
  const out = log.lightFire(pos, nowS, author);
  if (!out.ok || !out.fire) throw new Error(`fire refused: ${out.reason}`);
  return out.fire;
}

describe('burning is a function of time', () => {
  it('a fire is alight for exactly its burn time', () => {
    const log = new RingFireLog(KEY, RING);
    const fire = lit(log, at(100), T0);
    expect(FIRE_BURN_S).toBe(12 * 3600);
    expect(isAlight(fire, T0 - 1)).toBe(false);
    expect(isAlight(fire, T0)).toBe(true);
    expect(isAlight(fire, T0 + FIRE_BURN_S - 1)).toBe(true);
    expect(isAlight(fire, T0 + FIRE_BURN_S)).toBe(false);
    expect(fireTimeLeftS(fire, T0 + 3600)).toBe(FIRE_BURN_S - 3600);
    expect(fireTimeLeftS(fire, T0 + FIRE_BURN_S + 5)).toBe(0);
    expect(isAlight(fire, Number.NaN)).toBe(false);
  });

  it('firesAlight answers for any time without anything ticking', () => {
    const log = new RingFireLog(KEY, RING);
    const a = lit(log, at(100), T0);
    const b = lit(log, at(5_000), T0 + 3600);
    expect(log.firesAlight(T0 + 1).map((f) => f.id)).toEqual([a.id]);
    expect(log.firesAlight(T0 + 7200).map((f) => f.id)).toEqual([a.id, b.id]);
    expect(log.firesAlight(T0 + FIRE_BURN_S + 60).map((f) => f.id)).toEqual([b.id]);
    expect(log.firesAlight(T0 + 2 * FIRE_BURN_S)).toEqual([]);
  });
});

describe('feeding', () => {
  it('adds burn time', () => {
    const log = new RingFireLog(KEY, RING);
    const fire = lit(log, at(100), T0);
    const out = log.feedFire(fire.id, T0 + 6 * 3600);
    expect(out.ok).toBe(true);
    expect(out.fire?.burnsOutAtS).toBe(T0 + FIRE_BURN_S + FIRE_FEED_S);
  });

  it('caps the time left at 24 hours', () => {
    const log = new RingFireLog(KEY, RING);
    const fire = lit(log, at(100), T0);
    expect(FIRE_MAX_LEFT_S).toBe(24 * 3600);
    for (let i = 0; i < 5; i++) log.feedFire(fire.id, T0 + 10);
    const fed = log.get(fire.id);
    expect(fed?.burnsOutAtS).toBe(T0 + 10 + FIRE_MAX_LEFT_S);
    expect(isAlight(fed as FireRecord, T0 + 10 + FIRE_MAX_LEFT_S)).toBe(false);
  });

  it('refuses a fire that has burnt out, and one it does not know', () => {
    const log = new RingFireLog(KEY, RING);
    const fire = lit(log, at(100), T0);
    expect(log.feedFire(fire.id, T0 + FIRE_BURN_S).reason).toBe('burnt-out');
    expect(log.feedFire('fire-999', T0).reason).toBe('unknown-fire');
    expect(log.feedFire(fire.id, Number.POSITIVE_INFINITY).reason).toBe('invalid-time');
  });
});

describe('limits (design 52)', () => {
  it('refuses the fourth fire while three are alight', () => {
    const log = new RingFireLog(KEY, RING);
    expect(MAX_FIRES_ALIGHT_PER_AUTHOR).toBe(3);
    lit(log, at(100), T0);
    lit(log, at(1_000), T0 + 1);
    lit(log, at(2_000), T0 + 2);
    const fourth = log.lightFire(at(3_000), T0 + 3);
    expect(fourth).toMatchObject({ ok: false, reason: 'limit', fire: null });
    expect(log.firesAlight(T0 + 3)).toHaveLength(3);
  });

  it('allows a new fire once one has burnt out', () => {
    const log = new RingFireLog(KEY, RING);
    lit(log, at(100), T0);
    lit(log, at(1_000), T0 + 3600);
    lit(log, at(2_000), T0 + 3600);
    expect(log.lightFire(at(3_000), T0 + FIRE_BURN_S).ok).toBe(true);
  });

  it('counts the limit per author', () => {
    const log = new RingFireLog(KEY, RING);
    for (let i = 0; i < 3; i++) lit(log, at(100 + i * 1_000), T0, 'a');
    expect(log.lightFire(at(9_000), T0, 'b').ok).toBe(true);
    expect(log.lightFire(at(12_000), T0, 'a').reason).toBe('limit');
  });

  it('refuses a fire within 50 m of one that is alight, across the seam too', () => {
    const log = new RingFireLog(KEY, RING);
    expect(FIRE_MIN_SPACING_M).toBe(50);
    lit(log, at(10), T0);
    expect(log.lightFire(at(40), T0 + 1).reason).toBe('too-close');
    expect(log.lightFire(at(C - 30), T0 + 1).reason).toBe('too-close');
    expect(log.lightFire(at(10, 49), T0 + 1).reason).toBe('too-close');
    expect(log.lightFire(at(10, 51), T0 + 1).ok).toBe(true);
    // A burnt-out fire no longer blocks the spot.
    expect(log.lightFire(at(10), T0 + FIRE_BURN_S + 1).ok).toBe(true);
  });

  it('refuses bad places and bad times', () => {
    const log = new RingFireLog(KEY, RING);
    expect(log.lightFire({ ts0: 0, s: Number.NaN, u: 0, h: 0 }, T0).reason).toBe('invalid-pos');
    expect(log.lightFire(null as never, T0).reason).toBe('invalid-pos');
    expect(log.lightFire(at(10, 600_000), T0).reason).toBe('out-of-bounds');
    expect(log.lightFire(at(10), Number.NaN).reason).toBe('invalid-time');
    expect(log.lightFire(at(10), -1).reason).toBe('invalid-time');
    expect(log.count).toBe(0);
  });
});

describe('firesNear', () => {
  it('returns alight fires within the radius, nearest first, wrapping the ring', () => {
    const log = new RingFireLog(KEY, RING);
    const far = lit(log, at(900), T0, 'a');
    const near = lit(log, at(C - 100), T0, 'b');
    lit(log, at(50_000), T0, 'c');
    const hits = log.firesNear(at(0), 1_000, T0 + 1);
    expect(hits.map((h) => h.fire.id)).toEqual([near.id, far.id]);
    expect(hits[0]?.distanceM).toBeCloseTo(100, 6);
    expect(log.firesNear(at(0), 1_000, T0 + FIRE_BURN_S)).toEqual([]);
    expect(log.firesNear(at(0), Number.NaN, T0)).toEqual([]);
  });
});

describe('determinism and saves', () => {
  function play(): RingFireLog {
    const log = new RingFireLog(KEY, RING);
    const a = lit(log, at(100), T0);
    lit(log, at(64 * 7 + 3.25, -200), T0 + 50);
    log.feedFire(a.id, T0 + 500);
    log.lightFire(at(120), T0 + 600); // refused: too close
    lit(log, at(9_000), T0 + 700);
    log.lightFire(at(20_000), T0 + 800); // refused: limit
    lit(log, at(30_000), T0 + FIRE_BURN_S + 60);
    return log;
  }

  it('the same calls replayed give the same fires and ids', () => {
    expect(play().exportSnapshot()).toEqual(play().exportSnapshot());
    expect(
      play()
        .list()
        .map((f) => f.id),
    ).toEqual(['fire-1', 'fire-3', 'fire-4']);
  });

  it('a snapshot survives JSON and restores the same answers', () => {
    const log = play();
    const now = T0 + FIRE_BURN_S + 120;
    const copy = new RingFireLog(KEY, RING);
    expect(copy.importSnapshot(JSON.parse(JSON.stringify(log.exportSnapshot())), now)).toBe(true);
    expect(copy.firesAlight(now)).toEqual(log.firesAlight(now));
    expect(copy.exportSnapshot()).toEqual(log.exportSnapshot());
    // Ids carry on from where they were.
    expect(copy.lightFire(at(60_000), now, 'other').fire?.id).toBe('fire-5');
  });

  it('refuses a damaged or foreign snapshot and keeps what it had', () => {
    const log = play();
    const before = log.exportSnapshot();
    const good = JSON.parse(JSON.stringify(before));
    const now = T0 + 1000;
    const bad: unknown[] = [
      null,
      42,
      { ...good, version: 99 },
      { ...good, ringKey: 'other' },
      { ...good, fires: 'no' },
      { ...good, nextSeq: 1 },
      { ...good, fires: [{ ...good.fires[0], pos: { ts0: 0, s: 'x', u: 0, h: 0 } }] },
      { ...good, fires: [{ ...good.fires[0], burnsOutAtS: Number.NaN }] },
      { ...good, fires: [good.fires[0], good.fires[0]] },
      { ...good, fires: [{ ...good.fires[0], extra: 'text' }] },
    ];
    for (const snap of bad) expect(log.importSnapshot(snap, now)).toBe(false);
    expect(log.exportSnapshot()).toEqual(before);
  });

  it('a save cannot make a fire burn for more than a day from now', () => {
    const log = new RingFireLog(KEY, RING);
    lit(log, at(100), T0);
    const snap = JSON.parse(JSON.stringify(log.exportSnapshot()));
    snap.fires[0].burnsOutAtS = T0 + 1e9;
    const copy = new RingFireLog(KEY, RING);
    expect(copy.importSnapshot(snap, T0 + 100)).toBe(true);
    expect(copy.list()[0]?.burnsOutAtS).toBe(T0 + 100 + FIRE_MAX_LEFT_S);
  });
});

describe('budget', () => {
  it('answers for a ring of 1,000 fires well inside 0.05 ms', async () => {
    const log = new RingFireLog(KEY, RING);
    for (let i = 0; i < 1_000; i++) lit(log, at(i * 1_000), T0, `p${i}`);
    expect(log.firesAlight(T0 + 1)).toHaveLength(1_000);
    const here = at(500_000);
    const n = 2_000;
    let found = 0;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) found += log.firesNear(here, 5_000, T0 + 1 + i).length;
      },
      { rounds: 3, pauseMs: 5 },
    );
    expect(found).toBeGreaterThan(0);
    const ms = m.normalisedMs / n;
    console.info(
      `[sim-signal-fires] firesNear over 1,000 fires = ${(ms * 1000).toFixed(2)} us (factor ${m.runnerFactor.toFixed(2)}, budget 50 us); nothing runs per tick`,
    );
    // Real budget: 0.05 ms. The test fails only at ten times that (AGENTS.md rule 9).
    expect(ms).toBeLessThan(0.5);
  });
});
