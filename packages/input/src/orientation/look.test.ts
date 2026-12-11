import { LOOK_PITCH_LIMIT_RAD, LOOK_RAD_PER_PX } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  createOrientationLook,
  isOrientationReading,
  ORIENTATION_SMOOTH_MOVING_MS,
  type OrientationLookOptions,
  type OrientationReading,
  watchOrientationAvailable,
} from './look.ts';

const DEG = Math.PI / 180;
type Listener = (e: OrientationReading) => void;

class Phone {
  readonly listeners = new Set<Listener>();
  screen = 0;
  t = 1000;
  addEventListener(_type: 'deviceorientation', fn: Listener): void {
    this.listeners.add(fn);
  }
  removeEventListener(_type: 'deviceorientation', fn: Listener): void {
    this.listeners.delete(fn);
  }
  /** One reading, `dtMs` after the last (default one 60 Hz frame). */
  read(alpha: number | null, beta: number | null, gamma: number | null, dtMs = 1000 / 60): void {
    this.t += dtMs;
    for (const fn of [...this.listeners]) fn({ alpha, beta, gamma, timeStamp: this.t });
  }
}

function rig(extra: Partial<OrientationLookOptions> = {}) {
  const phone = new Phone();
  const sum = { yaw: 0, pitch: 0, calls: 0, maxStep: 0 };
  const look = createOrientationLook({
    target: phone,
    screenAngle: () => phone.screen,
    onLook: (dx, dy) => {
      // The same rule the sim applies (packages/sim/src/core/look.ts).
      sum.yaw += dx * LOOK_RAD_PER_PX;
      sum.pitch -= dy * LOOK_RAD_PER_PX;
      sum.calls++;
      sum.maxStep = Math.max(sum.maxStep, Math.hypot(dx, dy) * LOOK_RAD_PER_PX);
    },
    ...extra,
  });
  return { phone, look, sum };
}

describe('createOrientationLook: start', () => {
  it('produces no jump: nothing moves until the phone does', () => {
    const { phone, look, sum } = rig();
    look.start(1.2, 0);
    for (let i = 0; i < 30; i++) phone.read(123, 90, 0);
    expect(sum.calls).toBe(0);
    expect(look.active).toBe(true);
  });

  it('no jump from any compass heading or screen orientation', () => {
    for (const screen of [0, 90, 270]) {
      for (const alpha of [0, 1, 179, 181, 359]) {
        const { phone, look, sum } = rig();
        phone.screen = screen;
        look.start(-2.5, 0);
        phone.read(alpha, screen === 0 ? 90 : 0, screen === 0 ? 0 : screen === 90 ? -90 : 90);
        phone.read(alpha, screen === 0 ? 90 : 0, screen === 0 ? 0 : screen === 90 ? -90 : 90);
        expect(sum.calls).toBe(0);
      }
    }
  });

  it('eases a pitch difference away instead of jumping, and ends on the phone’s own tilt', () => {
    const { phone, look, sum } = rig();
    // Camera looks 20 degrees up; the phone is held level.
    look.start(0, 20 * DEG);
    phone.read(0, 90, 0);
    expect(sum.calls).toBe(0);
    phone.read(0, 90, 0);
    // One frame later: a small step, not the whole 20 degrees.
    expect(Math.abs(sum.pitch)).toBeLessThan(1.5 * DEG);
    for (let i = 0; i < 240; i++) phone.read(0, 90, 0);
    expect(sum.pitch).toBeCloseTo(-20 * DEG, 3);
    expect(sum.maxStep).toBeLessThan(1.5 * DEG);
    expect(sum.yaw).toBeCloseTo(0, 9);
  });

  it('without a starting pitch the pitch is relative: nothing moves at rest', () => {
    const { phone, look, sum } = rig();
    look.start(0);
    for (let i = 0; i < 60; i++) phone.read(0, 40, 0);
    expect(sum.calls).toBe(0);
  });

  it('ignores readings before start and after stop, and null readings', () => {
    const { phone, look, sum } = rig({ smoothing: false });
    phone.read(0, 90, 0);
    look.start(0, 0);
    expect(phone.listeners.size).toBe(1);
    phone.read(0, 90, 0);
    phone.read(null, null, null);
    phone.read(Number.NaN, 90, 0);
    expect(sum.calls).toBe(0);
    look.stop();
    expect(phone.listeners.size).toBe(0);
    expect(look.active).toBe(false);
    phone.read(40, 90, 0);
    expect(sum.calls).toBe(0);
  });

  it('starting again after a stop does not jump to where the phone moved meanwhile', () => {
    const { phone, look, sum } = rig({ smoothing: false });
    look.start(0, 0);
    phone.read(0, 90, 0);
    look.stop();
    look.start(0, 0);
    phone.read(140, 90, 0);
    phone.read(140, 90, 0);
    expect(sum.calls).toBe(0);
  });

  it('refuses bad options', () => {
    expect(() => createOrientationLook({} as OrientationLookOptions)).toThrow(TypeError);
    expect(() =>
      createOrientationLook({ onLook: () => {} } as unknown as OrientationLookOptions),
    ).toThrow(TypeError);
  });
});

describe('createOrientationLook: following the phone', () => {
  it('turning on the spot to the right turns the view right by the same angle', () => {
    const { phone, look, sum } = rig();
    look.start(0, 0);
    // Alpha falls as the phone turns right (clockwise from above).
    for (let a = 0; a <= 90; a += 1) phone.read((360 - a) % 360, 90, 0);
    for (let i = 0; i < 60; i++) phone.read(270, 90, 0);
    expect(sum.yaw).toBeCloseTo(90 * DEG, 3);
    expect(sum.pitch).toBeCloseTo(0, 6);
  });

  it('a full turn across the 0/360 wrap gives a full turn, with no jump', () => {
    const { phone, look, sum } = rig();
    look.start(0, 0);
    for (let a = 0; a <= 360; a += 2) phone.read(a % 360, 90, 0);
    for (let i = 0; i < 60; i++) phone.read(0, 90, 0);
    expect(sum.yaw).toBeCloseTo(-360 * DEG, 3);
    expect(sum.maxStep).toBeLessThan(3 * DEG);
  });

  it('the same turn gives the same look in portrait and in both landscapes', () => {
    const turn = (screen: number, beta: number, gamma: number): number => {
      const { phone, look, sum } = rig({ smoothing: false });
      phone.screen = screen;
      look.start(0, 0);
      for (let a = 0; a <= 60; a += 1) phone.read((360 - a) % 360, beta, gamma);
      return sum.yaw;
    };
    expect(turn(0, 90, 0)).toBeCloseTo(60 * DEG, 6);
    expect(turn(90, 0, -90)).toBeCloseTo(60 * DEG, 6);
    expect(turn(270, 0, 90)).toBeCloseTo(60 * DEG, 6);
  });

  it('tilting up looks up (negative dy), in portrait and in landscape', () => {
    const p = rig({ smoothing: false });
    p.look.start(0, 0);
    for (let b = 90; b <= 130; b += 1) p.phone.read(0, b, 0);
    expect(p.sum.pitch).toBeCloseTo(40 * DEG, 6);
    expect(p.sum.yaw).toBeCloseTo(0, 6);

    const l = rig({ smoothing: false });
    l.phone.screen = 90;
    l.look.start(0, 0);
    // Landscape, upright is gamma -90; tipping the top of the picture back is gamma to -50.
    for (let g = -90; g <= -50; g += 1) l.phone.read(0, 0, g);
    expect(l.sum.pitch).toBeCloseTo(-40 * DEG, 6);
  });

  it('stops at the sim’s pitch limit and comes straight back from it', () => {
    const { phone, look, sum } = rig({ smoothing: false });
    look.start(0, 0);
    for (let b = 90; b <= 180; b += 1) phone.read(0, b, 0);
    expect(sum.pitch).toBeCloseTo(LOOK_PITCH_LIMIT_RAD, 6);
    for (let b = 180; b >= 90; b -= 1) phone.read(0, b, 0);
    expect(sum.pitch).toBeCloseTo(0, 6);
    expect(sum.yaw).toBeCloseTo(0, 6);
  });

  it('phone flat on a table: sensor noise does not spin the view; spinning the phone does', () => {
    const { phone, look, sum } = rig();
    look.start(0, -LOOK_PITCH_LIMIT_RAD);
    let seed = 7;
    const noise = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed / 0x7fffffff - 0.5) * 0.4;
    };
    for (let i = 0; i < 240; i++) phone.read(50 + noise(), noise(), noise());
    expect(Math.abs(sum.yaw)).toBeLessThan(1 * DEG);
    for (let a = 50; a >= 5; a -= 1) phone.read(a, 0, 0);
    for (let i = 0; i < 60; i++) phone.read(5, 0, 0);
    expect(sum.yaw).toBeCloseTo(45 * DEG, 1);
  });

  it('phone vertical: sensor noise moves the view by less than the noise', () => {
    const { phone, look, sum } = rig();
    look.start(0, 0);
    let seed = 3;
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    const noise = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed / 0x7fffffff - 0.5) * 0.4;
    };
    for (let i = 0; i < 600; i++) {
      phone.read(200 + noise(), 90 + noise(), noise());
      if (i > 60) {
        lo = Math.min(lo, sum.pitch);
        hi = Math.max(hi, sum.pitch);
      }
    }
    // The pitch reading shakes over 0.4 degrees; the view moves over much less.
    console.log(`orientation noise: 0.4 deg in, ${((hi - lo) / DEG).toFixed(3)} deg out`);
    expect(hi - lo).toBeLessThan(0.2 * DEG);
  });

  it('a throwing consumer does not stop the next reading', () => {
    const phone = new Phone();
    let calls = 0;
    const look = createOrientationLook({
      target: phone,
      screenAngle: () => 0,
      smoothing: false,
      onLook: () => {
        calls++;
        throw new Error('consumer failed');
      },
    });
    look.start(0, 0);
    phone.read(0, 90, 0);
    phone.read(10, 90, 0);
    phone.read(20, 90, 0);
    expect(calls).toBe(2);
  });
});

describe('createOrientationLook: smoothing', () => {
  it('lags a steady turn by less than 30 ms (design 43)', () => {
    for (const degPerS of [45, 90, 240]) {
      const { phone, look, sum } = rig();
      look.start(0, 0);
      const dt = 1000 / 60;
      let alpha = 0;
      phone.read(0, 90, 0, dt);
      for (let i = 0; i < 240; i++) {
        alpha -= (degPerS * dt) / 1000;
        phone.read(((alpha % 360) + 360) % 360, 90, 0, dt);
      }
      const behindRad = -alpha * DEG - sum.yaw;
      const lagMs = (behindRad / (degPerS * DEG)) * 1000;
      // Budget (design 43): under 30 ms.
      console.log(`orientation lag at ${degPerS} deg/s: ${lagMs.toFixed(1)} ms`);
      expect(lagMs).toBeGreaterThanOrEqual(0);
      expect(lagMs).toBeLessThan(30);
      expect(lagMs).toBeLessThan(ORIENTATION_SMOOTH_MOVING_MS + 1);
    }
  });

  it('catches up at once after a long gap (page was hidden)', () => {
    const { phone, look, sum } = rig();
    look.start(0, 0);
    phone.read(0, 90, 0);
    phone.read(300, 90, 0, 5000);
    expect(sum.yaw).toBeCloseTo(60 * DEG, 6);
  });

  it('`smoothing: false` follows every reading exactly', () => {
    const { phone, look, sum } = rig({ smoothing: false });
    look.start(0, 0);
    phone.read(0, 90, 0);
    phone.read(350, 90, 0);
    expect(sum.yaw).toBeCloseTo(10 * DEG, 9);
  });
});

describe('createOrientationLook: recentre', () => {
  it('with the camera’s look: the phone’s direction becomes the starting heading again', () => {
    const { phone, look, sum } = rig({ smoothing: false });
    const startYaw = 0.7;
    look.start(startYaw, 0);
    phone.read(0, 90, 0);
    phone.read(330, 100, 0); // turned 30 degrees right, tilted 10 up
    // A drag added 50 degrees of turn and 5 of pitch on top (the source cannot see it).
    const cameraYaw = startYaw + sum.yaw + 50 * DEG;
    const cameraPitch = sum.pitch + 5 * DEG;
    const before = { ...sum };
    look.recentre(cameraYaw, cameraPitch);
    expect(cameraYaw + (sum.yaw - before.yaw)).toBeCloseTo(startYaw, 9);
    // Pitch goes back to the phone's own tilt.
    expect(cameraPitch + (sum.pitch - before.pitch)).toBeCloseTo(10 * DEG, 9);
    // And it keeps following from there.
    const mid = sum.yaw;
    phone.read(320, 100, 0);
    expect(sum.yaw - mid).toBeCloseTo(10 * DEG, 9);
  });

  it('without it: undoes only the phone’s own turn since start', () => {
    const { phone, look, sum } = rig({ smoothing: false });
    look.start(0.7, 0);
    phone.read(0, 90, 0);
    phone.read(315, 90, 0);
    expect(sum.yaw).toBeCloseTo(45 * DEG, 9);
    look.recentre();
    expect(sum.yaw).toBeCloseTo(0, 9);
    look.recentre();
    expect(sum.yaw).toBeCloseTo(0, 9);
  });

  it('does nothing before the first reading or when stopped', () => {
    const { phone, look, sum } = rig({ smoothing: false });
    look.recentre(1, 1);
    look.start(0, 0);
    look.recentre(1, 1);
    expect(sum.calls).toBe(0);
    phone.read(0, 90, 0);
    look.stop();
    look.recentre(1, 1);
    expect(sum.calls).toBe(0);
  });
});

describe('availability', () => {
  it('isOrientationReading tells real readings from desktop’s nulls', () => {
    expect(isOrientationReading({ alpha: 1, beta: 2, gamma: 3 })).toBe(true);
    expect(isOrientationReading({ alpha: null, beta: null, gamma: null })).toBe(false);
    expect(isOrientationReading({ alpha: 1, beta: 2 })).toBe(false);
    expect(isOrientationReading(null)).toBe(false);
  });

  it('watchOrientationAvailable fires once on the first real reading, never on nulls', () => {
    const phone = new Phone();
    let fired = 0;
    watchOrientationAvailable(phone, () => fired++);
    phone.read(null, null, null);
    expect(fired).toBe(0);
    phone.read(10, 20, 30);
    phone.read(10, 20, 30);
    expect(fired).toBe(1);
    expect(phone.listeners.size).toBe(0);
  });

  it('watchOrientationAvailable can be cancelled', () => {
    const phone = new Phone();
    let fired = 0;
    const off = watchOrientationAvailable(phone, () => fired++);
    off();
    off();
    phone.read(10, 20, 30);
    expect(fired).toBe(0);
  });

  it('attitude() reports the last smoothed heading and pitch', () => {
    const { phone, look } = rig({ smoothing: false });
    expect(look.attitude()).toBeNull();
    look.start(0, 0);
    phone.read(0, 120, 0);
    expect(look.attitude()?.pitch).toBeCloseTo(30 * DEG, 9);
  });
});
