import { emptyStickActions, type StickActions } from '@arcward/input';
import { describe, expect, it } from 'vitest';
import {
  emptyStickFlightInput,
  STICK_PITCH_PX_PER_S,
  STICK_TURN_PX_PER_S,
  stickFlightInput,
} from './mapping.ts';

const act = (over: Partial<StickActions>): StickActions => ({ ...emptyStickActions(), ...over });
// 100 ms: the longest frame that counts.
const twistStick = { hasYaw: true, dtMs: 100 };

describe('stickFlightInput', () => {
  it('asks for nothing when the stick is at rest', () => {
    expect(stickFlightInput(emptyStickActions(), twistStick)).toEqual(emptyStickFlightInput());
    // A lever resting fully back is still nothing.
    expect(stickFlightInput(act({ hasThrottle: true, throttle: 0 }), twistStick)).toEqual(
      emptyStickFlightInput(),
    );
  });

  it('flies forward on the throttle, and only when there is one', () => {
    expect(stickFlightInput(act({ hasThrottle: true, throttle: 0.7 }), twistStick).moveY).toBe(0.7);
    expect(stickFlightInput(act({ hasThrottle: false, throttle: 0.7 }), twistStick).moveY).toBe(0);
  });

  it('turns on the twist and slides on the stick', () => {
    const a = stickFlightInput(act({ yaw: 1, roll: -0.5 }), twistStick);
    expect(a.lookDx).toBeCloseTo(STICK_TURN_PX_PER_S / 10, 9);
    expect(a.moveX).toBe(-0.5);
  });

  it('turns on the stick when there is no twist axis', () => {
    const a = stickFlightInput(act({ roll: 1 }), { hasYaw: false, dtMs: 50 });
    expect(a.lookDx).toBeCloseTo(STICK_TURN_PX_PER_S / 20, 9);
    expect(a.moveX).toBe(0);
  });

  it('raises the nose when the stick is pulled back', () => {
    expect(stickFlightInput(act({ pitch: 1 }), twistStick).lookDy).toBeCloseTo(
      -STICK_PITCH_PX_PER_S / 10,
      9,
    );
    expect(stickFlightInput(act({ pitch: -1 }), twistStick).lookDy).toBeCloseTo(
      STICK_PITCH_PX_PER_S / 10,
      9,
    );
  });

  it('scales look by the frame time and caps a stalled frame', () => {
    const fast = stickFlightInput(act({ yaw: 1 }), { hasYaw: true, dtMs: 16 });
    expect(fast.lookDx).toBeCloseTo(STICK_TURN_PX_PER_S * 0.016, 9);
    const stalled = stickFlightInput(act({ yaw: 1 }), { hasYaw: true, dtMs: 5000 });
    expect(stalled.lookDx).toBeCloseTo(STICK_TURN_PX_PER_S * 0.1, 9);
    for (const dtMs of [0, -5, Number.NaN]) {
      expect(stickFlightInput(act({ yaw: 1, pitch: 1 }), { hasYaw: true, dtMs }).lookDx).toBe(0);
    }
  });

  it('passes the buttons, and climb with descend cancel', () => {
    expect(stickFlightInput(act({ boost: true, ascend: true }), twistStick)).toMatchObject({
      boost: true,
      ascend: true,
      descend: false,
    });
    expect(stickFlightInput(act({ ascend: true, descend: true }), twistStick)).toMatchObject({
      ascend: false,
      descend: false,
    });
  });

  it('writes into the object it is given', () => {
    const out = emptyStickFlightInput();
    stickFlightInput(act({ yaw: 1, boost: true }), twistStick, out);
    expect(stickFlightInput(emptyStickActions(), twistStick, out)).toBe(out);
    expect(out).toEqual(emptyStickFlightInput());
  });
});
