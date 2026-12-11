import {
  INPUT_BUTTONS,
  type InputState,
  LOOK_PITCH_LIMIT_RAD,
  LOOK_RAD_PER_PX,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { stepDynamicFov, TRAVERSAL_FEEL } from '../player/traversal-feel.ts';
import { discretePressCount } from './input.ts';
import { applyLook, applyLookTs, integrateLookBatch, wrapAngleBatch } from './look.ts';
import { copyInput, stepWorld } from './sim.ts';
import { discoverSystems, orderSystems } from './systems.ts';
import { input, testRing } from './test-fixtures.ts';
import type { World } from './types.ts';
import {
  clampBaseFovRad,
  clampFovDeg,
  createWorld,
  DEFAULT_FOV_DEG,
  DEFAULT_FOV_RAD,
  getBaseFovRad,
  horizontalFovDegToVerticalRad,
  MAX_FOV_DEG,
  MAX_FOV_RAD,
  MIN_FOV_DEG,
  MIN_FOV_RAD,
  setFovDeg,
  setFovRad,
  setMode,
  setRing,
  teleport,
  verticalFovRadToHorizontalDeg,
} from './world.ts';

/** A scripted input stream: a cheap deterministic generator, so both runs see the same. */
function scriptedInput(tick: number, acc: InputState): InputState {
  const phase = Math.floor(tick / 97) % 7;
  acc.moveY = phase < 4 ? 1 : phase === 4 ? -1 : 0;
  acc.moveX = phase === 2 ? 1 : phase === 5 ? -1 : 0;
  acc.buttons = (phase === 3 ? INPUT_BUTTONS.jump : 0) | (phase === 6 ? INPUT_BUTTONS.run : 0);
  acc.lookAccumX += ((tick * 7919) % 13) - 6;
  acc.lookAccumY += ((tick * 104729) % 5) - 2;
  if (tick % 500 === 0) acc.wheelAccum += 100;
  return acc;
}

function run(ticks: number): World {
  const w = createWorld(['fly']);
  setRing(w, testRing(), { ts0: 3, s: 12.5, u: -40, h: 2 }, [0.3, 0]);
  const systems = discoverSystems();
  const acc = input();
  const consumed = { x: 0, y: 0 };
  for (let t = 0; t < ticks; t++) stepWorld(w, systems, { ...scriptedInput(t, acc) }, consumed);
  return w;
}

describe('stepWorld', () => {
  it('is deterministic: same inputs give the same positions after 10,000 ticks', () => {
    const a = run(10_000);
    const b = run(10_000);
    expect(a.view.pos).toEqual(b.view.pos);
    expect(a.view.yaw).toBe(b.view.yaw);
    expect(a.view.pitch).toBe(b.view.pitch);
    expect(a.clock.timeS).toBe(b.clock.timeS);
    expect(a.tick).toBe(10_000);
    // And it actually went somewhere.
    expect(Math.abs(a.view.pos.ts0 - 3) + Math.abs(a.view.pos.u + 40)).toBeGreaterThan(1);
  });

  it('folds new look input into yaw and pitch, and tracks what it consumed', () => {
    const w = createWorld(['fly']);
    setRing(w, testRing(), { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    const consumed = { x: 0, y: 0 };
    stepWorld(w, [], input(), consumed);
    stepWorld(w, [], input({ lookAccumX: 100, lookAccumY: 40 }), consumed);
    expect(w.view.yaw).toBeCloseTo(100 * LOOK_RAD_PER_PX, 12);
    expect(w.view.pitch).toBeCloseTo(-40 * LOOK_RAD_PER_PX, 12);
    expect(consumed).toEqual({ x: 100, y: 40 });
    stepWorld(w, [], input({ lookAccumX: 100, lookAccumY: -1e6 }), consumed);
    expect(w.view.pitch).toBe(LOOK_PITCH_LIMIT_RAD);
  });

  it('does not read input totals from before the first tick as movement', () => {
    const w = createWorld(['fly']);
    setRing(w, testRing(), { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    const consumed = { x: 0, y: 0 };
    stepWorld(w, discoverSystems(), input({ lookAccumX: 5e5, wheelAccum: 1e6 }), consumed);
    expect(w.view.yaw).toBe(0);
    expect(w.fly.speedLog10).toBe(1);
    expect(consumed.x).toBe(5e5);
  });

  it('keeps the previous position for interpolation', () => {
    const w = createWorld(['fly']);
    setRing(w, testRing(), { ts0: 0, s: 10, u: 0, h: 0 }, [0, 0]);
    const systems = discoverSystems();
    const c = { x: 0, y: 0 };
    stepWorld(w, systems, input({ moveY: 1 }), c);
    expect(w.view.prev.s).toBe(10);
    expect(w.view.pos.s).toBeGreaterThan(10);
  });

  it('one tick with only the fly system stays far inside its 0.5 ms budget', {
    retry: 0,
  }, async () => {
    const w = createWorld(['fly']);
    setRing(w, testRing(), { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    const systems = discoverSystems();
    const acc = input();
    const c = { x: 0, y: 0 };
    let tick = 0;
    for (let t = 0; t < 2000; t++) stepWorld(w, systems, scriptedInput(tick++, acc), c); // warm up
    const n = 5_000;
    const m = await measureBudget(
      () => {
        for (let t = 0; t < n; t++) stepWorld(w, systems, scriptedInput(tick++, acc), c);
      },
      { rounds: 3, warmups: 0 },
    );
    const perTickMs = m.normalisedMs / n;
    console.log(
      `sim tick (clock + fly): ${(perTickMs * 1000).toFixed(2)} us after runner factor ${m.runnerFactor.toFixed(2)}`,
    );
    // Budget 0.5 ms (task sim-core); fails only at 10x (AGENTS.md rule 9).
    expect(perTickMs).toBeLessThan(5);
  });

  it('ignores non-finite look inputs and non-finite teleport/setRing values (#662)', () => {
    const w = createWorld(['fly']);
    setRing(w, testRing(), { ts0: 2, s: 10, u: 5, h: 20 }, [0.25, -0.1]);
    const consumed = { x: 0, y: 0 };
    stepWorld(w, [], input({ lookAccumX: 10, lookAccumY: 5 }), consumed);
    stepWorld(
      w,
      [],
      input({ lookAccumX: Number.NaN, lookAccumY: Number.POSITIVE_INFINITY }),
      consumed,
    );
    expect(w.view.yaw).toBeCloseTo(0.25, 12);
    expect(w.view.pitch).toBeCloseTo(-0.1, 12);
    expect(consumed).toEqual({ x: 10, y: 5 });

    // Subsequent valid look input still applies cleanly against unpoisoned consumed totals.
    stepWorld(w, [], input({ lookAccumX: 110, lookAccumY: 5 }), consumed);
    expect(w.view.yaw).toBeCloseTo(0.25 + 100 * LOOK_RAD_PER_PX, 12);

    // Non-finite teleport pos / look leaves existing view intact.
    teleport(w, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, [Number.NaN, Number.POSITIVE_INFINITY]);
    expect(w.view.pos).toEqual({ ts0: 2, s: 10, u: 5, h: 20 });
    expect(Number.isFinite(w.view.yaw)).toBe(true);
    expect(Number.isFinite(w.view.pitch)).toBe(true);

    // Out-of-range ts0 with 0 <= s < 64 wraps during teleport.
    teleport(w, { ts0: -1, s: 12, u: 3, h: 4 }, [0, 0]);
    expect(w.view.pos).toEqual({ ts0: testRing().circumferenceM / 64 - 1, s: 12, u: 3, h: 4 });
  });

  it('clamps non-finite and negative dtS to 0 before invoking systems (#1016)', () => {
    const w = createWorld(['fly']);
    setRing(w, testRing(), { ts0: 0, s: 10, u: 0, h: 5 }, [0, 0]);
    const seenDt: number[] = [];
    const spy = {
      name: 'spy',
      order: 1,
      tick(_world: World, dtS: number) {
        seenDt.push(dtS);
      },
    };
    const c = { x: 0, y: 0 };
    stepWorld(w, [spy], input(), c, Number.NaN);
    stepWorld(w, [spy], input(), c, -1);
    stepWorld(w, [spy], input(), c, Number.POSITIVE_INFINITY);
    expect(seenDt).toEqual([0, 0, 0]);
  });

  it('ignores invalid setMode values and null/missing teleport payloads (#1812)', () => {
    const w = createWorld();
    setRing(w, testRing(), { ts0: 1, s: 12, u: 3, h: 4 }, [0.5, 0.2]);
    setMode(w, 'invalid' as never);
    expect(w.view.mode).toBe('walk');
    setMode(w, 'fly');
    expect(w.view.mode).toBe('fly');
    teleport(w, null as never, null as never);
    expect(w.view.pos).toEqual({ ts0: 1, s: 12, u: 3, h: 4 });
    expect(w.view.yaw).toBeCloseTo(0.5, 9);
    expect(w.view.pitch).toBeCloseTo(0.2, 9);
  });

  it('guards look batch output overflow, nullish world/input/systems, non-iterable flags, and NaN counters', () => {
    const angles = new Float64Array([Math.PI * 3, -Math.PI * 3, 1, 2]);
    const shortOut = new Float64Array(2);
    expect(wrapAngleBatch(angles, 3_000_000_000, shortOut)).toBe(2);
    expect(shortOut[0]).toBeCloseTo(Math.PI, 9);
    expect(wrapAngleBatch(null as never, 2, shortOut)).toBe(0);

    const dx = new Float64Array([10, 20, 30]);
    const dy = new Float64Array([5, 5, 5]);
    const outY = new Float64Array(2);
    const outP = new Float64Array(1);
    expect(integrateLookBatch(0, 0, dx, dy, 3_000_000_000, outY, outP)).toBe(1);
    expect(outY[0]).toBeCloseTo(10 * LOOK_RAD_PER_PX, 12);
    expect(integrateLookBatch(0, 0, dx, dy, 2, null as never, outP)).toBe(0);

    expect(() => applyLook(0, 0, 10, 10, null as never)).not.toThrow();
    expect(() => applyLookTs(0, 0, 10, 10, null as never)).not.toThrow();
    expect(() => copyInput(null as never, input())).not.toThrow();

    const wBadFlags = createWorld(42 as never);
    expect(wBadFlags.flags.size).toBe(0);
    const wMixed = createWorld(['fly', 123 as never]);
    expect(wMixed.flags.has('fly')).toBe(true);
    expect(wMixed.flags.size).toBe(1);

    setRing(wMixed, null as never, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    expect(wMixed.ring).toBeNull();
    setRing(wMixed, [] as never, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    expect(wMixed.ring).toBeNull();

    expect(() => stepWorld(null as never, [], input(), { x: 0, y: 0 })).not.toThrow();
    wMixed.tick = Number.NaN;
    stepWorld(wMixed, [null as never], input(), { x: 0, y: 0 });
    expect(wMixed.tick).toBe(1);

    expect(discretePressCount(null as never, INPUT_BUTTONS.jump, 'jumpPresses')).toBe(0);
    expect(
      discretePressCount(
        {
          prev: input({ buttons: 0, jumpPresses: Number.NaN }),
          cur: input({ buttons: INPUT_BUTTONS.jump, jumpPresses: Number.NaN }),
          primed: true,
        },
        INPUT_BUTTONS.jump,
        'jumpPresses',
      ),
    ).toBe(1);
  });
});

describe('systems', () => {
  it('are found by folder scan, clock first', () => {
    const names = discoverSystems().map((s) => s.name);
    expect(names[0]).toBe('clock');
    expect(names).toContain('fly');
  });

  it('orders by order then name and rejects duplicates, invalid orders, and missing exports', () => {
    const mk = (name: string, order: number) => ({ system: { name, order, tick() {} } });
    expect(
      orderSystems({ a: mk('b', 1), b: mk('a', 1), c: mk('z', 0) }).map((s) => s.name),
    ).toEqual(['z', 'a', 'b']);
    expect(() => orderSystems({ a: mk('x', 1), b: mk('x', 2) })).toThrow(/two systems/);
    expect(() => orderSystems({ 'bad/system.ts': {} })).toThrow(/does not export/);
    expect(() => orderSystems({ 'nan/system.ts': mk('nan', Number.NaN) })).toThrow(
      /non-finite order/,
    );
    expect(() => orderSystems({ 'empty/system.ts': mk('', 0) })).toThrow(/invalid name/);
    expect(() =>
      orderSystems({
        'notick/system.ts': { system: { name: 'nt', order: 0, tick: null as never } },
      }),
    ).toThrow(/callable tick/);
    expect(orderSystems(null as never)).toEqual([]);
  });
});

describe('camera field of view (#4857)', () => {
  it('clamps horizontal FOV degrees into [50, 110], matches DEFAULT_FOV_RAD at 80 deg, and round-trips cleanly', () => {
    expect(DEFAULT_FOV_DEG).toBe(80);
    expect(MIN_FOV_DEG).toBe(50);
    expect(MAX_FOV_DEG).toBe(110);
    expect(horizontalFovDegToVerticalRad(DEFAULT_FOV_DEG)).toBe(DEFAULT_FOV_RAD);
    expect(clampFovDeg(10)).toBe(50);
    expect(clampFovDeg(200)).toBe(110);
    expect(clampFovDeg(Number.NaN)).toBe(80);
    expect(clampFovDeg(Number.POSITIVE_INFINITY)).toBe(80);
    expect(clampBaseFovRad(0.01)).toBe(MIN_FOV_RAD);
    expect(clampBaseFovRad(3.0)).toBe(MAX_FOV_RAD);
    expect(clampBaseFovRad(Number.NaN)).toBe(DEFAULT_FOV_RAD);
    for (const deg of [50, 65, 80, 95, 110]) {
      const rad = horizontalFovDegToVerticalRad(deg);
      expect(verticalFovRadToHorizontalDeg(rad)).toBeCloseTo(deg, 9);
    }
    expect(verticalFovRadToHorizontalDeg(Number.NaN)).toBe(80);
    expect(verticalFovRadToHorizontalDeg(-1)).toBe(80);
  });

  it('updates live world FOV, preserves active dynamic boost across changes, and lets stepDynamicFov track custom base FOV', () => {
    const w = createWorld(['traversal-feel']);
    expect(getBaseFovRad(w)).toBe(DEFAULT_FOV_RAD);
    expect(w.view.fovRad).toBe(DEFAULT_FOV_RAD);

    // Narrow to 60 deg horizontal and verify resting FOV drops cleanly.
    const base60 = setFovDeg(w, 60);
    expect(base60).toBe(horizontalFovDegToVerticalRad(60));
    expect(getBaseFovRad(w)).toBe(base60);
    expect(w.view.fovRad).toBe(base60);

    // Dynamic sprint FOV widens on top of 60 deg base rather than snapping back to 80 deg.
    for (let i = 0; i < 60; i++) {
      stepDynamicFov(w.view, 15, 1 / 60, false, getBaseFovRad(w));
    }
    expect(w.view.fovRad).toBeGreaterThan(base60 + 0.05);
    expect(w.view.fovRad).toBeLessThanOrEqual(base60 + TRAVERSAL_FEEL.fovHighSpeedBoostRad + 1e-6);

    // Raising base FOV mid-sprint preserves the current positive dynamic boost cleanly.
    const boostBefore = w.view.fovRad - base60;
    const base100 = setFovRad(w, horizontalFovDegToVerticalRad(100));
    expect(getBaseFovRad(w)).toBe(base100);
    expect(w.view.fovRad).toBeCloseTo(base100 + boostBefore, 6);

    // Reduced motion settles cleanly back onto the custom 100 deg base (not 80 deg).
    for (let i = 0; i < 120; i++) {
      stepDynamicFov(w.view, 40, 1 / 60, true, getBaseFovRad(w));
    }
    expect(w.view.fovRad).toBeCloseTo(base100, 5);
  });
});
