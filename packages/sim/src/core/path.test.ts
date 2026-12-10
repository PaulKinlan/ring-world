import { deltaPosS, LOOK_PITCH_LIMIT_RAD, type PathKeyframe } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { evalPathTrajectoryBatch, startPath, stepPath } from './path.ts';
import { stepWorld, TICK_S } from './sim.ts';
import { discoverSystems } from './systems.ts';
import { input, testRing } from './test-fixtures.ts';
import { createWorld, setRing, teleport } from './world.ts';

const ring = testRing();
const C = ring.circumferenceM;
const lastTs0 = C / 64 - 1;

describe('followPath', () => {
  it('moves along keyframes across s = 0, ignores input, then sends pathDone', () => {
    const w = createWorld(['fly']);
    setRing(w, ring, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    const keyframes: PathKeyframe[] = [
      { atS: 0, pos: { ts0: lastTs0, s: 32, u: 0, h: 100 }, look: [3, 0] },
      { atS: 1, pos: { ts0: 0, s: 32, u: 10, h: 200 }, look: [-3, 0.5] },
    ];
    startPath(w, keyframes);
    const systems = discoverSystems();
    const c = { x: 0, y: 0 };
    stepWorld(w, systems, input(), c);
    expect(w.view.pos).toEqual({ ts0: lastTs0, s: 32, u: 0, h: 100 });
    let ticks = 1;
    while (w.path && ticks < 200) {
      stepWorld(w, systems, input({ moveY: 1, lookAccumX: ticks * 50 }), c);
      expect(Math.abs(deltaPosS(w.view.prev, w.view.pos, C))).toBeLessThan(2);
      // yaw takes the short way round, through ±π, not through 0
      expect(Math.abs(w.view.yaw)).toBeGreaterThan(2.9);
      ticks++;
    }
    expect(ticks).toBe(Math.round(1 / TICK_S) + 1);
    expect(w.view.pos.ts0).toBe(0);
    expect(w.view.pos.s).toBeCloseTo(32, 9);
    expect(w.view.pos.h).toBeCloseTo(200, 9);
    expect(w.outbox).toEqual([{ v: 1, type: 'pathDone' }]);
  });

  it('an empty path finishes at once; a teleport cancels a path', () => {
    const w = createWorld();
    setRing(w, ring, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    startPath(w, []);
    expect(w.path).toBeNull();
    expect(w.outbox).toHaveLength(1);
    startPath(w, [{ atS: 5, pos: { ts0: 1, s: 1, u: 1, h: 1 }, look: [0, 0] }]);
    teleport(w, { ts0: 2, s: 70, u: 0, h: 0 }, [0, 0]);
    expect(w.path).toBeNull();
    expect(w.view.pos).toEqual({ ts0: 3, s: 6, u: 0, h: 0 }); // normalised
    expect(w.view.prev).toEqual(w.view.pos); // no interpolation across a teleport
  });

  it('drops non-finite keyframes and clamps interpolated pitch (#662)', () => {
    const w = createWorld(['fly']);
    setRing(w, ring, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    startPath(w, [
      { atS: Number.NaN, pos: { ts0: 1, s: 0, u: 0, h: 0 }, look: [0, 0] },
      { atS: 1, pos: { ts0: 1, s: Number.POSITIVE_INFINITY, u: 0, h: 0 }, look: [0, 0] },
    ]);
    expect(w.path).toBeNull();
    expect(w.outbox).toEqual([{ v: 1, type: 'pathDone' }]);

    w.outbox.length = 0;
    startPath(w, [
      { atS: 0, pos: { ts0: 1, s: 0, u: 0, h: 10 }, look: [0, 10] },
      { atS: 1, pos: { ts0: 2, s: 0, u: 0, h: 20 }, look: [0, 10] },
    ]);
    const c = { x: 0, y: 0 };
    stepWorld(w, [], input(), c, 0); // non-positive dtS does not advance or NaN
    expect(w.path?.ticks).toBe(0);
    stepWorld(w, [], input(), c, TICK_S);
    expect(w.view.pitch).toBe(LOOK_PITCH_LIMIT_RAD);
  });

  it('guards opposing ±1e308 timestamps, coordinates, and extreme angles without NaN (#1016)', () => {
    const w = createWorld(['fly']);
    setRing(w, ring, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    startPath(w, [
      { atS: 1e308, pos: { ts0: 1, s: 1e308, u: 1e308, h: 1e308 }, look: [1e308, 0.4] },
      { atS: -1e308, pos: { ts0: 0, s: 1e308, u: -1e308, h: -1e308 }, look: [-1e308, -0.4] },
    ]);
    const c = { x: 0, y: 0 };
    stepWorld(w, [], input(), c, TICK_S);
    expect(Number.isFinite(w.view.pos.ts0)).toBe(true);
    expect(Number.isFinite(w.view.pos.s)).toBe(true);
    expect(w.view.pos.s).toBeGreaterThanOrEqual(0);
    expect(w.view.pos.s).toBeLessThan(64);
    expect(Number.isFinite(w.view.pos.u)).toBe(true);
    expect(Number.isFinite(w.view.pos.h)).toBe(true);
    expect(Number.isFinite(w.view.yaw)).toBe(true);
    expect(Number.isFinite(w.view.pitch)).toBe(true);
  });

  it('clamps evalPathTrajectoryBatch to output lengths and guards malformed keyframes and world state', () => {
    const keyframes: PathKeyframe[] = [
      { atS: 0, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] },
      { atS: 1, pos: { ts0: 1, s: 0, u: 10, h: 20 }, look: [1, 0.2] },
    ];
    const out = {
      ts0: new Float64Array(3),
      s: new Float64Array(3),
      u: new Float64Array(2),
      h: new Float64Array(3),
      yaw: new Float64Array(3),
      pitch: new Float64Array(3),
    };
    // stepCount > 2^31-1 and larger than shortest output channel (`u.length === 2`) clamps to 2 without RangeError.
    expect(evalPathTrajectoryBatch(keyframes, 0, 0.5, 3_000_000_000, C, out)).toBe(2);
    expect(out.h[0]).toBeCloseTo(10, 9);
    expect(out.h[1]).toBeCloseTo(15, 9);

    // Malformed keyframe or nullish outputs return 0 without throwing.
    expect(evalPathTrajectoryBatch([null as unknown as PathKeyframe], 0, 0.5, 2, C, out)).toBe(0);
    expect(evalPathTrajectoryBatch(keyframes, 0, 0.5, 2, C, null as never)).toBe(0);

    // Nullish/degenerate path state in startPath / stepPath never throws.
    expect(() => startPath(null as never, keyframes)).not.toThrow();
    const w = createWorld(['fly']);
    setRing(w, { ...ring, circumferenceM: 0 }, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    startPath(w, null as never);
    expect(w.path).toBeNull();
    w.path = { keyframes: [], ticks: 0, done: false };
    stepPath(w, TICK_S);
    expect(w.path.done).toBe(false);
    setRing(w, ring, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    w.path = { keyframes: [], ticks: 0, done: false };
    stepPath(w, TICK_S);
    expect(w.path.done).toBe(true);
  });
});
