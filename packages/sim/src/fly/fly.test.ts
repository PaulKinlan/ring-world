import { deltaPosS, INPUT_BUTTONS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import { createWorld, setRing } from '../core/world.ts';
import {
  applyWheel,
  flySpeed,
  flyStep,
  flyStepSmooth,
  MAX_SPEED_LOG10,
  NOTCHES_PER_DECADE,
  RUN_FACTOR,
  resetFlyDampedVelocity,
  setFlySpeed,
  WHEEL_PX_PER_NOTCH,
} from './fly.ts';
import { system as fly } from './system.ts';

const ring = testRing();
const C = ring.circumferenceM;

function flyWorld(spawnTs0 = 0, spawnS = 0) {
  const w = createWorld(['fly']);
  setRing(w, ring, { ts0: spawnTs0, s: spawnS, u: 0, h: 10 }, [0, 0]);
  return w;
}

describe('fly camera', () => {
  it('starts in fly mode with ?flags=fly, walk otherwise', () => {
    expect(createWorld(['fly']).view.mode).toBe('fly');
    expect(createWorld().view.mode).toBe('walk');
  });

  it('wheel speed is a log scale from 1 m/s to 1,000 km/s; positive is faster', () => {
    const f = { speedLog10: 1 };
    applyWheel(f, WHEEL_PX_PER_NOTCH * NOTCHES_PER_DECADE);
    expect(flySpeed(f)).toBeCloseTo(100, 9);
    applyWheel(f, 1e9);
    expect(f.speedLog10).toBe(MAX_SPEED_LOG10);
    expect(flySpeed(f)).toBe(1_000_000);
    applyWheel(f, -1e9);
    expect(flySpeed(f)).toBe(1);
  });

  it('flies forward along +s at yaw 0 at the set speed', () => {
    const w = flyWorld(100, 0);
    const consumed = { x: 0, y: 0 };
    for (let i = 0; i < 60; i++) stepWorld(w, [fly], input({ moveY: 1 }), consumed);
    const moved = deltaPosS({ ts0: 100, s: 0, u: 0, h: 10 }, w.view.pos, C);
    expect(moved).toBeCloseTo(10, 9); // 10 m/s default for one second
    expect(w.view.pos.u).toBeCloseTo(0, 12);
  });

  it('diagonals are no faster, run is RUN_FACTOR faster, jump climbs', () => {
    const w = flyWorld(100, 0);
    const consumed = { x: 0, y: 0 };
    stepWorld(w, [fly], input({ moveX: 1, moveY: 1 }), consumed);
    const d = Math.hypot(deltaPosS(w.view.prev, w.view.pos, C), w.view.pos.u - w.view.prev.u);
    expect(d).toBeCloseTo(10 / 60, 9);
    stepWorld(w, [fly], input({ moveY: 1, buttons: INPUT_BUTTONS.run }), consumed);
    expect(deltaPosS(w.view.prev, w.view.pos, C)).toBeCloseTo((10 * RUN_FACTOR) / 60, 9);
    // Pitched forward plus up is no faster than the set speed either.
    for (const pitch of [Math.PI / 4, -Math.PI / 4, 1.2]) {
      w.view.pitch = pitch;
      for (const b of [INPUT_BUTTONS.jump, INPUT_BUTTONS.crouch]) {
        stepWorld(w, [fly], input({ moveY: 1, moveX: 1, buttons: b }), consumed);
        const m = Math.hypot(
          deltaPosS(w.view.prev, w.view.pos, C),
          w.view.pos.u - w.view.prev.u,
          w.view.pos.h - w.view.prev.h,
        );
        expect(m).toBeLessThanOrEqual(10 / 60 + 1e-9);
      }
    }
    w.view.pitch = 0;
    const h0 = w.view.pos.h;
    stepWorld(w, [fly], input({ buttons: INPUT_BUTTONS.jump }), consumed);
    expect(w.view.pos.h - h0).toBeCloseTo(10 / 60, 9);
  });

  it('crosses s = 0 backwards and forwards without a jump, at every speed', () => {
    for (const speedLog10 of [0, 3, 6]) {
      for (const dir of [-1, 1]) {
        const w = dir < 0 ? flyWorld(0, 1) : flyWorld(C / 64 - 1, 63);
        w.fly.speedLog10 = speedLog10;
        const consumed = { x: 0, y: 0 };
        const expected = 10 ** speedLog10 / 60;
        let crossed = false;
        for (let i = 0; i < 400; i++) {
          stepWorld(w, [fly], input({ moveY: dir }), consumed);
          const step = deltaPosS(w.view.prev, w.view.pos, C);
          expect(step * dir).toBeCloseTo(expected, 6);
          expect(w.view.pos.s).toBeGreaterThanOrEqual(0);
          expect(w.view.pos.s).toBeLessThan(64);
          if (dir < 0 && w.view.pos.ts0 > w.view.prev.ts0 + 1) crossed = true;
          if (dir > 0 && w.view.pos.ts0 < w.view.prev.ts0 - 1) crossed = true;
          if (crossed) break;
        }
        expect(crossed).toBe(true);
      }
    }
  });

  it('flyToggle switches mode on its rising edge, with or without the fly flag', () => {
    const w = flyWorld();
    const c = { x: 0, y: 0 };
    stepWorld(w, [fly], input(), c);
    stepWorld(w, [fly], input({ buttons: INPUT_BUTTONS.flyToggle }), c);
    expect(w.view.mode).toBe('walk');
    stepWorld(w, [fly], input({ buttons: INPUT_BUTTONS.flyToggle }), c); // still held
    expect(w.view.mode).toBe('walk');
    stepWorld(w, [fly], input(), c);
    stepWorld(w, [fly], input({ buttons: INPUT_BUTTONS.flyToggle }), c);
    expect(w.view.mode).toBe('fly');

    const plain = createWorld();
    setRing(plain, ring, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    stepWorld(plain, [fly], input(), c);
    stepWorld(plain, [fly], input({ buttons: INPUT_BUTTONS.flyToggle }), c);
    expect(plain.view.mode).toBe('fly');
  });

  it('does not move in walk mode or before a ring is set', () => {
    const w = createWorld();
    setRing(w, ring, { ts0: 5, s: 5, u: 0, h: 0 }, [0, 0]);
    stepWorld(w, [fly], input({ moveY: 1 }), { x: 0, y: 0 });
    expect(w.view.pos).toEqual({ ts0: 5, s: 5, u: 0, h: 0 });
    const noRing = createWorld(['fly']);
    stepWorld(noRing, [fly], input({ moveY: 1 }), { x: 0, y: 0 });
    expect(noRing.view.pos.s).toBe(0);
  });

  it('ignores non-finite input axes, dtS, and speedLog10 without poisoning view.pos (#662)', () => {
    const w = flyWorld(10, 5);
    const c = { x: 0, y: 0 };
    stepWorld(w, [fly], input({ moveX: Number.NaN, moveY: Number.POSITIVE_INFINITY }), c);
    expect(w.view.pos).toEqual({ ts0: 10, s: 5, u: 0, h: 10 });

    stepWorld(w, [fly], input({ moveY: 1 }), c, Number.NaN);
    stepWorld(w, [fly], input({ moveY: 1 }), c, -1);
    expect(w.view.pos).toEqual({ ts0: 10, s: 5, u: 0, h: 10 });

    w.fly.speedLog10 = Number.NaN;
    expect(flySpeed(w.fly)).toBe(1);
    stepWorld(w, [fly], input({ moveY: 1 }), c);
    expect(Number.isFinite(w.view.pos.s)).toBe(true);
    expect(w.view.pos.s).toBeGreaterThan(5);
  });

  it('preserves direction on extreme finite axes, guards pos sum overflow, and recovers NaN speedLog10 in applyWheel (#1812)', () => {
    const f = { speedLog10: Number.NaN };
    applyWheel(f, WHEEL_PX_PER_NOTCH * NOTCHES_PER_DECADE);
    expect(f.speedLog10).toBeCloseTo(1, 9);
    applyWheel(f, Number.POSITIVE_INFINITY);
    expect(f.speedLog10).toBeCloseTo(1, 9);

    const w = flyWorld(10, 5);
    const c = { x: 0, y: 0 };
    stepWorld(w, [fly], input({ moveY: 1e308, moveX: 1e308 }), c);
    expect(Number.isFinite(w.view.pos.s)).toBe(true);
    expect(Number.isFinite(w.view.pos.u)).toBe(true);
    expect(deltaPosS({ ts0: 10, s: 5, u: 0, h: 10 }, w.view.pos, C)).toBeGreaterThan(0);
    expect(w.view.pos.u).toBeGreaterThan(0);

    // Position already near MAX_VALUE must not overflow into Infinity on fly step.
    w.view.pos.h = 1e308;
    w.fly.speedLog10 = MAX_SPEED_LOG10;
    stepWorld(w, [fly], input({ buttons: INPUT_BUTTONS.jump }), c, 1e304);
    expect(Number.isFinite(w.view.pos.h)).toBe(true);
    expect(w.view.pos.h).toBe(1e308);
  });

  it('guards nullish view/fly/input/vel/world, non-finite pos.ts0, and extreme ts0 teleport detection under traversal-feel', () => {
    expect(flySpeed(null as unknown as { speedLog10: number })).toBe(1);
    expect(() => setFlySpeed(null as unknown as { speedLog10: number }, 2)).not.toThrow();
    expect(() => applyWheel(null as unknown as { speedLog10: number }, 100)).not.toThrow();
    expect(() =>
      resetFlyDampedVelocity(null as unknown as { velS: number; velU: number; velH: number }),
    ).not.toThrow();
    expect(() =>
      flyStep(
        null as unknown as Parameters<typeof flyStep>[0],
        null as unknown as Parameters<typeof flyStep>[1],
        null as unknown as Parameters<typeof flyStep>[2],
        C,
        1 / 60,
      ),
    ).not.toThrow();
    expect(
      flyStepSmooth(
        null as unknown as Parameters<typeof flyStepSmooth>[0],
        null as unknown as Parameters<typeof flyStepSmooth>[1],
        null as unknown as Parameters<typeof flyStepSmooth>[2],
        C,
        1 / 60,
        null as unknown as Parameters<typeof flyStepSmooth>[5],
        8.5,
      ),
    ).toBe(0);
    expect(() => fly.tick(null as unknown as Parameters<typeof fly.tick>[0], 1 / 60)).not.toThrow();

    // Non-finite pos.ts0 must bail cleanly without mutating or calling wrapPos on NaN.
    const wNan = flyWorld(10, 5);
    wNan.view.pos.ts0 = Number.NaN;
    stepWorld(wNan, [fly], input({ moveY: 1 }), { x: 0, y: 0 });
    expect(Number.isNaN(wNan.view.pos.ts0)).toBe(true);
    expect(wNan.view.pos.s).toBe(5);

    // Traversal-feel smooth fly with extreme ts0 = 1e308 external shift must not throw or NaN-poison velocity/FOV.
    const wFeel = createWorld(['fly', 'traversal-feel']);
    setRing(wFeel, ring, { ts0: 10, s: 5, u: 0, h: 10 }, [0, 0]);
    const c = { x: 0, y: 0 };
    for (let i = 0; i < 10; i++) {
      stepWorld(wFeel, [fly], input({ moveY: 1 }), c);
    }
    expect(Number.isFinite(wFeel.view.fovRad)).toBe(true);
    // Simulate extreme external ts0 jump and verify posChangedExternally handles it cleanly.
    wFeel.view.pos.ts0 = 1e308;
    wFeel.view.prev.ts0 = 1e308;
    stepWorld(wFeel, [fly], input(), c);
    expect(Number.isFinite(wFeel.view.fovRad)).toBe(true);
    expect(Number.isFinite(wFeel.view.pos.s)).toBe(true);
  });
});
