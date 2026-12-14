import { deltaPosS, type Ground, INPUT_BUTTONS, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import { createWorld, setRing } from '../core/world.ts';
import { createFlatGround, createHeightFieldGround, EYE_HEIGHT_M } from '../player/capsule.ts';
import { setPlayerGround } from '../player/system.ts';
import {
  applyWheel,
  FLY_GROUND_CLEARANCE_M,
  FLY_SLOPE_HALO_CLEARANCE_M,
  flySpeed,
  flyStep,
  flyStepSmooth,
  MAX_SPEED_LOG10,
  NOTCHES_PER_DECADE,
  RUN_FACTOR,
  resetFlyDampedVelocity,
  sampleFlyFloorH,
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
    // The command is speed limited. Vertical travel also deflects spinward, so
    // remove the midpoint frame displacement before measuring the command.
    for (const pitch of [Math.PI / 4, -Math.PI / 4, 1.2]) {
      w.view.pitch = pitch;
      for (const b of [INPUT_BUTTONS.jump, INPUT_BUTTONS.crouch]) {
        stepWorld(w, [fly], input(), consumed); // level off between independent commands
        stepWorld(w, [fly], input({ moveY: 1, moveX: 1, buttons: b }), consumed);
        const dh = w.view.pos.h - w.view.prev.h;
        const r = ring.radiusM - w.view.prev.h;
        const ds = deltaPosS(w.view.prev, w.view.pos, C);
        const commandS =
          (ds * (r - dh / 2) - (ring.radiusM * w.spin.omegaRadS * dh) / 60) / (r + dh / 2);
        const m = Math.hypot(commandS, w.view.pos.u - w.view.prev.u, dh);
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

  it('prevents flying through ground when diving straight down or crouching, and slides smoothly without trapping', () => {
    for (const flags of [['fly'], ['fly', 'traversal-feel']]) {
      const w = createWorld(flags);
      setRing(w, ring, { ts0: 10, s: 5, u: 0, h: 12 }, [0, -1.4]); // pitched ~-80 deg straight down
      setPlayerGround(w, createFlatGround(C, 10));
      setFlySpeed(w.fly, 2); // 100 m/s
      const c = { x: 0, y: 0 };

      // Dive steeply forward + crouch for 1 s: never dips below 10 + FLY_GROUND_CLEARANCE_M,
      // and horizontal forward progress continues smoothly without snagging or trapping.
      const startPos = { ...w.view.pos };
      for (let i = 0; i < 60; i++) {
        stepWorld(w, [fly], input({ moveY: 1, buttons: INPUT_BUTTONS.crouch }), c);
        expect(w.view.pos.h).toBeGreaterThanOrEqual(10 + FLY_GROUND_CLEARANCE_M - 1e-9);
      }
      expect(w.view.pos.h).toBeCloseTo(10 + FLY_GROUND_CLEARANCE_M, 6);
      expect(deltaPosS(startPos, w.view.pos, C)).toBeGreaterThan(5);

      // Releasing dive and pressing jump immediately climbs off the ground without fighting stale downward velocity.
      w.view.pitch = 0;
      const beforeClimb = w.view.pos.h;
      stepWorld(w, [fly], input({ buttons: INPUT_BUTTONS.jump }), c);
      expect(w.view.pos.h).toBeGreaterThan(beforeClimb);
    }
  });

  it('sweeps high-speed flight (100 m/s - 1,000 m/s) over narrow hills and across the s = 0 seam without tunneling', () => {
    // Narrow 60 m ridge centered at s = 18 m (width 6 m) flanked by 0 m valleys.
    const ridgeGround = createHeightFieldGround((ts0, s) => {
      const absS = ts0 * TILE_BASE_M + s;
      return absS >= 15 && absS <= 21 ? 60 : 0;
    }, C);

    for (const flags of [['fly'], ['fly', 'traversal-feel']]) {
      const w = createWorld(flags);
      setRing(w, ring, { ts0: 0, s: 10, u: 0, h: 15 }, [0, 0]);
      setPlayerGround(w, ridgeGround);
      setFlySpeed(w.fly, 3); // 1,000 m/s (~16.67 m/tick -> steps straight from s=10 to s=26.67 over the 15..21 ridge!)
      const c = { x: 0, y: 0 };

      let clearedRidge = false;
      for (let i = 0; i < 10; i++) {
        stepWorld(w, [fly], input({ moveY: 1 }), c);
        const gh = ridgeGround.heightAt(w.view.pos.ts0, w.view.pos.s, w.view.pos.u);
        expect(w.view.pos.h).toBeGreaterThanOrEqual(gh + FLY_GROUND_CLEARANCE_M - 1e-9);
        if (w.view.pos.h >= 60 + FLY_GROUND_CLEARANCE_M - 1e-6) clearedRidge = true;
      }
      expect(clearedRidge).toBe(true);
    }

    // Ridge sitting right across the s = 0 ring wrap seam!
    const tilesPerRing = C / TILE_BASE_M;
    const seamRidge = createHeightFieldGround((ts0, s) => {
      const atSeam = (ts0 === tilesPerRing - 1 && s >= 61) || (ts0 === 0 && s <= 3);
      return atSeam ? 45 : 0;
    }, C);
    const wSeam = createWorld(['fly']);
    setRing(wSeam, ring, { ts0: tilesPerRing - 1, s: 56, u: 0, h: 10 }, [0, 0]);
    setPlayerGround(wSeam, seamRidge);
    setFlySpeed(wSeam.fly, 3); // 1,000 m/s -> 16.67 m/tick crosses s = 0 in a single tick
    stepWorld(wSeam, [fly], input({ moveY: 1 }), { x: 0, y: 0 });
    expect(wSeam.view.pos.h).toBeGreaterThanOrEqual(45 + FLY_GROUND_CLEARANCE_M - 1e-9);
  });

  it('maintains slope-halo camera near-plane clearance over steep cliffs while keeping walkable slopes zero-pop', () => {
    // 45 deg walkable slope: standing at EYE_HEIGHT_M (1.65 m) must NOT pop upward when entering fly.
    const slope45 = createHeightFieldGround((ts0, s) => ts0 * TILE_BASE_M + s, C);
    const floor45 = sampleFlyFloorH(slope45, { ts0: 0, s: 10, u: 0, h: 10 + EYE_HEIGHT_M }, C);
    expect(floor45).toBeLessThanOrEqual(10 + EYE_HEIGHT_M + 1e-9);
    expect(floor45).toBeCloseTo(10 + FLY_GROUND_CLEARANCE_M, 6);

    // Sheer cliff rising +8 m just 0.4 m ahead of camera: halo lifts camera >= cliff + FLY_SLOPE_HALO_CLEARANCE_M
    // so camera near-plane (NEAR_M = 0.05 m) never clips into the cliff face.
    const cliff = createHeightFieldGround((ts0, s) => (ts0 * TILE_BASE_M + s >= 10.4 ? 18 : 10), C);
    const floorCliff = sampleFlyFloorH(cliff, { ts0: 0, s: 10, u: 0, h: 12 }, C);
    expect(floorCliff).toBeGreaterThanOrEqual(18 + FLY_SLOPE_HALO_CLEARANCE_M - 1e-9);

    // Over submerged ocean seabed (bed = -20 m), diving below sea level stays cleanly above the seabed.
    const wSea = createWorld(['fly']);
    setRing(wSea, ring, { ts0: 0, s: 10, u: 0, h: -5 }, [0, -1.2]);
    setPlayerGround(wSea, createFlatGround(C, -20));
    setFlySpeed(wSea.fly, 2);
    const c = { x: 0, y: 0 };
    for (let i = 0; i < 60; i++) {
      stepWorld(wSea, [fly], input({ buttons: INPUT_BUTTONS.crouch }), c);
    }
    expect(wSea.view.pos.h).toBeCloseTo(-20 + FLY_GROUND_CLEARANCE_M, 6);

    // Throwing or NaN ground.heightAt never crashes or poisons view.pos.
    const badGround: Ground = {
      heightAt: () => {
        throw new Error('boom');
      },
      sweepCapsule: (_f, to) => ({ pos: to }),
    };
    const wBad = createWorld(['fly']);
    setRing(wBad, ring, { ts0: 0, s: 10, u: 0, h: 10 }, [0, 0]);
    setPlayerGround(wBad, badGround);
    expect(() => stepWorld(wBad, [fly], input({ moveY: 1 }), { x: 0, y: 0 })).not.toThrow();
    expect(Number.isFinite(wBad.view.pos.h)).toBe(true);
  });
});
