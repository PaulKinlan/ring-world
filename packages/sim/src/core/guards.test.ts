import { describe, expect, it } from 'vitest';
import { discretePressCount } from './input.ts';
import { applyLook, clampPitch } from './look.ts';
import { TickLoop } from './loop.ts';
import { startPath, stepPath } from './path.ts';
import { wrapPos } from './pos.ts';
import { copyInput, stepWorld, TICK_S } from './sim.ts';
import { discoverSystems, orderSystems } from './systems.ts';
import { input, testRing } from './test-fixtures.ts';
import type { World } from './types.ts';
import { createWorld, setMode, setRing, teleport } from './world.ts';

describe('sim/core defensive guards (#1644)', () => {
  it('guards nullish discretePressCount, look outputs, TickLoop null out / -0, and wrapPos arrays/-0', () => {
    expect(discretePressCount(null as never, 1, 'jumpPresses')).toBe(0);
    expect(discretePressCount({} as never, Number.NaN, 'jumpPresses')).toBe(0);

    expect(Object.is(clampPitch(-0), 0)).toBe(true);
    expect(() => applyLook(0, 0, 10, 10, null as never)).not.toThrow();

    const loop = new TickLoop(60);
    expect(() => loop.advance(10, null as never)).not.toThrow();
    expect(loop.advance(10, null as never)).toEqual({ ticks: 0, droppedMs: 0 });
    expect(Object.is(loop.msUntilNext(), 0) || loop.msUntilNext() > 0).toBe(true);
    expect(Object.is(loop.alpha, 0) || loop.alpha > 0).toBe(true);

    const negZeroPos = { ts0: -0, s: -0, u: 0, h: 0 };
    wrapPos(negZeroPos, 64_000);
    expect(Object.is(negZeroPos.ts0, 0)).toBe(true);
    expect(Object.is(negZeroPos.s, 0)).toBe(true);
    expect(() => wrapPos(null as never, 64_000)).not.toThrow();
    expect(() => wrapPos([] as never, 64_000)).not.toThrow();
  });

  it('guards non-array startPath, degenerate/empty stepPath, copyInput, stepWorld, orderSystems, and createWorld', () => {
    // createWorld with non-iterable flags
    const badWorld = createWorld(123 as never);
    expect(badWorld.flags.size).toBe(0);

    // startPath with non-array keyframes completes safely
    startPath(badWorld, null as never);
    expect(badWorld.path).toBeNull();
    expect(badWorld.outbox).toEqual([{ v: 1, type: 'pathDone' }]);

    // stepPath with empty/corrupt path completes safely without throwing
    setRing(badWorld, testRing(), { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    badWorld.path = { keyframes: [], ticks: 0, done: false };
    stepPath(badWorld, TICK_S);
    expect(badWorld.path.done).toBe(true);

    badWorld.path = {
      keyframes: [{ atS: 1, pos: { ts0: 0, s: 0, u: 0, h: 0 }, look: [0, 0] }],
      ticks: Number.NaN,
      done: false,
    };
    stepPath(badWorld, TICK_S);
    expect(badWorld.path.done).toBe(true);

    // stepPath with degenerate ring circumferenceM <= 0 exits safely
    badWorld.ring = { ...testRing(), circumferenceM: 0 };
    badWorld.path = {
      keyframes: [{ atS: 1, pos: { ts0: 0, s: 0, u: 0, h: 0 }, look: [0, 0] }],
      ticks: 0,
      done: false,
    };
    stepPath(badWorld, TICK_S);
    expect(badWorld.path.done).toBe(true);

    // copyInput and stepWorld tolerate nullish payloads and invalid systems entries
    expect(() => copyInput(null as never, null as never)).not.toThrow();
    expect(() => stepWorld(null as never, [], input(), { x: 0, y: 0 })).not.toThrow();

    const w = createWorld(['fly']);
    setRing(w, testRing(), { ts0: 1, s: 5, u: 0, h: 2 }, [0, 0]);
    expect(() =>
      stepWorld(w, [null as never, {} as never], input({ lookAccumX: 10 }), null as never),
    ).not.toThrow();
    expect(w.tick).toBe(1);

    // orderSystems rejects invalid names, non-finite orders, and missing tick
    expect(orderSystems(null as never)).toEqual([]);
    expect(() => orderSystems({ bad: { system: { name: '', order: 0, tick() {} } } })).toThrow(
      /invalid name/,
    );
    expect(() =>
      orderSystems({ bad: { system: { name: 'bad', order: Number.NaN, tick() {} } } }),
    ).toThrow(/invalid/);
    expect(() =>
      orderSystems({ bad: { system: { name: 'bad', order: 0, tick: null as never } } }),
    ).toThrow(/invalid/);

    // teleport / setRing / setMode with nullish world or array inputs never throw
    expect(() => teleport(null as never, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0])).not.toThrow();
    expect(() => setRing(w, [] as never, [] as never, [0, 0])).not.toThrow();
    expect(w.ring).toBeNull();
    expect(() => setMode(null as never, 'fly')).not.toThrow();
  });

  it('preserves deterministic simulation output for valid finite ticks', () => {
    const run = (ticks: number): World => {
      const w = createWorld(['fly']);
      setRing(w, testRing(), { ts0: 2, s: 8, u: -10, h: 4 }, [0.2, -0.1]);
      const sys = discoverSystems();
      const c = { x: 0, y: 0 };
      const inp = input({ moveY: 1, lookAccumX: 15, lookAccumY: -5 });
      for (let i = 0; i < ticks; i++) {
        stepWorld(w, sys, inp, c, TICK_S);
      }
      return w;
    };
    const a = run(120);
    const b = run(120);
    expect(a.view).toEqual(b.view);
    expect(a.clock).toEqual(b.clock);
    expect(a.tick).toBe(120);
  });
});
