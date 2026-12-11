import { describe, expect, it } from 'vitest';
import {
  orientationToQuat,
  type Quat,
  quatAngle,
  quatApproach,
  quatAttitude,
  quatForward,
  quatUp,
  type Vec3,
  wrapPi,
} from './quat.ts';

const DEG = Math.PI / 180;

function q(alpha: number, beta: number, gamma: number, screen = 0): Quat {
  const out = orientationToQuat(alpha, beta, gamma, screen);
  if (!out) throw new Error('expected a rotation');
  return out;
}

function expectVec(v: Vec3, x: number, y: number, z: number): void {
  expect(v[0]).toBeCloseTo(x, 9);
  expect(v[1]).toBeCloseTo(y, 9);
  expect(v[2]).toBeCloseTo(z, 9);
}

// World: +x east, +y north, +z up. "North" is where alpha = 0 points.
describe('orientationToQuat: forward and up for known readings', () => {
  it('portrait, phone upright facing north: looks north, top is up', () => {
    const r = q(0, 90, 0, 0);
    expectVec(quatForward(r), 0, 1, 0);
    expectVec(quatUp(r), 0, 0, 1);
  });

  it('portrait, phone flat on a table: looks down, top of the picture points north', () => {
    const r = q(0, 0, 0, 0);
    expectVec(quatForward(r), 0, 0, -1);
    expectVec(quatUp(r), 0, 1, 0);
  });

  it('portrait, upright, turned a quarter turn to the left (alpha 90): looks west', () => {
    const r = q(90, 90, 0, 0);
    expectVec(quatForward(r), -1, 0, 0);
    expectVec(quatUp(r), 0, 0, 1);
  });

  it('portrait, tilted back 30 degrees from upright: looks 30 degrees below the horizon', () => {
    const r = q(0, 60, 0, 0);
    expectVec(quatForward(r), 0, Math.cos(30 * DEG), -Math.sin(30 * DEG));
  });

  it('portrait, held overhead (beta 180): looks up', () => {
    const r = q(0, 180, 0, 0);
    expectVec(quatForward(r), 0, 0, 1);
  });

  it('landscape (screen 90: top of the phone to the left), upright: level, top is up', () => {
    // Flat reading is alpha 0, beta 0, gamma 0; raising the long right edge to vertical is
    // gamma -90. The back of the phone then faces east.
    const r = q(0, 0, -90, 90);
    expectVec(quatForward(r), 1, 0, 0);
    expectVec(quatUp(r), 0, 0, 1);
  });

  it('landscape the other way (screen 270: top of the phone to the right), upright', () => {
    const r = q(0, 0, 90, 270);
    expectVec(quatForward(r), -1, 0, 0);
    expectVec(quatUp(r), 0, 0, 1);
  });

  it('landscape, flat on a table: looks down, top of the picture is the right edge', () => {
    const r90 = q(0, 0, 0, 90);
    expectVec(quatForward(r90), 0, 0, -1);
    expectVec(quatUp(r90), 1, 0, 0);
    const r270 = q(0, 0, 0, 270);
    expectVec(quatUp(r270), -1, 0, 0);
  });

  it('upside-down portrait (screen 180), phone inverted: top of the picture is still up', () => {
    // Beta -90 stands the phone on its top edge with the screen facing north, so the
    // player, looking into the screen, looks south.
    const r = q(0, -90, 0, 180);
    expectVec(quatUp(r), 0, 0, 1);
    expectVec(quatForward(r), 0, -1, 0);
  });

  it('the screen angle never changes where the player looks, only which way is up', () => {
    for (const [a, b, g] of [
      [10, 70, 5],
      [200, 30, -40],
      [321, -100, 77],
    ] as const) {
      const f0 = quatForward(q(a, b, g, 0));
      for (const s of [90, 180, 270]) {
        const f = quatForward(q(a, b, g, s));
        expectVec(f, f0[0], f0[1], f0[2]);
      }
    }
  });

  it('gives null for the all-null event desktop browsers send, and for bad numbers', () => {
    expect(orientationToQuat(null, null, null, 0)).toBeNull();
    expect(orientationToQuat(0, undefined, 0, 0)).toBeNull();
    expect(orientationToQuat(Number.NaN, 0, 0, 0)).toBeNull();
    expect(orientationToQuat(0, Number.POSITIVE_INFINITY, 0, 0)).toBeNull();
  });

  it('treats a missing screen angle as portrait and stays unit length', () => {
    const r = orientationToQuat(33, 44, 55, undefined);
    expect(r).not.toBeNull();
    if (r) expect(Math.hypot(...r)).toBeCloseTo(1, 12);
    expect(orientationToQuat(33, 44, 55, Number.NaN)).toEqual(q(33, 44, 55, 0));
  });
});

describe('quatAttitude: heading and pitch', () => {
  it('heading grows turning right (clockwise from above); alpha grows turning left', () => {
    expect(quatAttitude(q(0, 90, 0)).heading).toBeCloseTo(0, 9);
    expect(quatAttitude(q(-90, 90, 0)).heading).toBeCloseTo(Math.PI / 2, 9);
    expect(quatAttitude(q(90, 90, 0)).heading).toBeCloseTo(-Math.PI / 2, 9);
    expect(Math.abs(quatAttitude(q(180, 90, 0)).heading)).toBeCloseTo(Math.PI, 9);
  });

  it('pitch is the tilt above the horizon', () => {
    expect(quatAttitude(q(0, 90, 0)).pitch).toBeCloseTo(0, 9);
    expect(quatAttitude(q(0, 120, 0)).pitch).toBeCloseTo(30 * DEG, 9);
    expect(quatAttitude(q(0, 45, 0)).pitch).toBeCloseTo(-45 * DEG, 9);
    expect(quatAttitude(q(40, 0, -60, 90)).pitch).toBeCloseTo(-30 * DEG, 9);
  });

  it('phone vertical: the heading is stable under sensor noise in every screen orientation', () => {
    const base = quatAttitude(q(30, 90, 0)).heading;
    expect(base).toBeCloseTo(-30 * DEG, 9);
    for (const screen of [0, 90, 180, 270]) {
      for (const [db, dg] of [
        [0.3, 0],
        [-0.3, 0],
        [0, 0.3],
        [0, -0.3],
      ] as const) {
        const at = quatAttitude(q(30, 90 + db, dg, screen));
        expect(Math.abs(wrapPi(at.heading - base))).toBeLessThan(1 * DEG);
        expect(Math.abs(at.pitch)).toBeLessThan(1 * DEG);
      }
    }
  });

  it('phone flat: the heading is stable under sensor noise and follows a spin', () => {
    const base = quatAttitude(q(30, 0, 0)).heading;
    expect(base).toBeCloseTo(-30 * DEG, 9);
    // A flat phone jitters a fraction of a degree in beta and gamma; the heading must not
    // swing (a heading read from the look direction alone would flip by up to 180 degrees).
    for (const [db, dg] of [
      [0.3, 0],
      [-0.3, 0],
      [0, 0.3],
      [0, -0.3],
      [0.2, -0.2],
    ] as const) {
      const h = quatAttitude(q(30, db, dg)).heading;
      expect(Math.abs(wrapPi(h - base))).toBeLessThan(1 * DEG);
    }
    // Spinning it on the table turns the view by the same amount.
    expect(wrapPi(quatAttitude(q(-10, 0, 0)).heading - base)).toBeCloseTo(40 * DEG, 9);
  });

  it('flat in landscape reads the heading from the top of the picture', () => {
    expect(quatAttitude(q(0, 0, 0, 90)).heading).toBeCloseTo(Math.PI / 2, 9);
    expect(quatAttitude(q(0, 0, 0, 270)).heading).toBeCloseTo(-Math.PI / 2, 9);
  });

  it('held overhead looking straight up, the heading stays the way the player faces', () => {
    // Tilting from upright (beta 90) back over the head (beta 180) keeps facing north.
    expect(quatAttitude(q(0, 180, 0)).heading).toBeCloseTo(0, 9);
    expect(quatAttitude(q(0, 180, 0)).pitch).toBeCloseTo(Math.PI / 2, 9);
  });

  it('tilting from level to straight up and to straight down never jumps the heading', () => {
    for (const alpha of [0, 77, 200]) {
      let prev = quatAttitude(q(alpha, 90, 0)).heading;
      for (let beta = 0; beta <= 180; beta += 0.5) {
        const h = quatAttitude(q(alpha, beta, 0)).heading;
        expect(Math.abs(wrapPi(h - quatAttitude(q(alpha, 90, 0)).heading))).toBeLessThan(1e-6);
        prev = h;
      }
      expect(Number.isFinite(prev)).toBe(true);
    }
  });

  it('with a little roll the heading moves smoothly through the blend near the poles', () => {
    let prev: number | undefined;
    for (let beta = 90; beta <= 180; beta += 0.25) {
      const h = quatAttitude(q(0, beta, 8)).heading;
      if (prev !== undefined) expect(Math.abs(wrapPi(h - prev))).toBeLessThan(1.5 * DEG);
      prev = h;
    }
  });
});

describe('quat helpers', () => {
  it('wrapPi wraps into (-pi, pi]', () => {
    expect(wrapPi(0)).toBe(0);
    expect(wrapPi(Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapPi(-Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapPi(3 * Math.PI + 0.1)).toBeCloseTo(-Math.PI + 0.1, 12);
    expect(wrapPi(Number.NaN)).toBe(0);
  });

  it('quatAngle is the angle between two attitudes', () => {
    expect(quatAngle(q(0, 90, 0), q(0, 90, 0))).toBeCloseTo(0, 6);
    expect(quatAngle(q(0, 90, 0), q(25, 90, 0))).toBeCloseTo(25 * DEG, 9);
    const a = q(0, 90, 0);
    const neg: Quat = [-a[0], -a[1], -a[2], -a[3]];
    expect(quatAngle(a, neg)).toBeCloseTo(0, 6);
  });

  it('quatApproach moves part of the way, the short way round, and stays unit length', () => {
    const a = q(0, 90, 0);
    const b = q(20, 90, 0);
    quatApproach(a, b, 0.5);
    expect(quatAngle(a, b)).toBeCloseTo(10 * DEG, 3);
    expect(Math.hypot(...a)).toBeCloseTo(1, 12);
    const c = q(0, 90, 0);
    const negB: Quat = [-b[0], -b[1], -b[2], -b[3]];
    quatApproach(c, negB, 1);
    expect(quatAngle(c, b)).toBeCloseTo(0, 6);
    const d = q(0, 90, 0);
    quatApproach(d, b, 0);
    expect(quatAngle(d, q(0, 90, 0))).toBeCloseTo(0, 6);
  });
});
