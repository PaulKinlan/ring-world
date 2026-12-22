import { describe, expect, it } from 'vitest';
import {
  RING_PULSE_MAX_PLAY_S,
  RING_PULSE_MEET_AT,
  RING_PULSE_MIN_PLAY_S,
  ringPulseSeenAt,
  ringPulseTiming,
  SPEED_OF_LIGHT_MPS,
} from './model.ts';

describe('ringPulseSeenAt', () => {
  it('starts when the light leaves and ends exactly one lap later', () => {
    expect(ringPulseSeenAt(0)).toBe(0);
    expect(ringPulseSeenAt(2 * Math.PI)).toBeCloseTo(1, 12);
  });

  it('never runs backwards', () => {
    let last = -1;
    for (let i = 0; i <= 1000; i++) {
      const x = ringPulseSeenAt((i / 1000) * 2 * Math.PI);
      expect(x).toBeGreaterThanOrEqual(last);
      last = x;
    }
  });

  it('is the light travel time along the floor plus the way straight back', () => {
    const radiusM = 5e6;
    const theta = 2.1;
    const lapS = (2 * Math.PI * radiusM) / SPEED_OF_LIGHT_MPS;
    const there = (radiusM * theta) / SPEED_OF_LIGHT_MPS;
    const back = (2 * radiusM * Math.sin(theta / 2)) / SPEED_OF_LIGHT_MPS;
    expect(ringPulseSeenAt(theta)).toBeCloseTo((there + back) / lapS, 12);
  });

  it('has the fronts meet late and rush home', () => {
    expect(RING_PULSE_MEET_AT).toBeCloseTo(0.5 + 1 / Math.PI, 12);
  });
});

describe('ringPulseTiming', () => {
  it('runs at true speed when a lap of light is a watchable length', () => {
    const t = ringPulseTiming(SPEED_OF_LIGHT_MPS * 39);
    expect(t?.realS).toBeCloseTo(39, 9);
    expect(t?.playS).toBeCloseTo(39, 9);
  });

  it('slows small rings down and speeds great rings up', () => {
    expect(ringPulseTiming(3.1e7)?.playS).toBe(RING_PULSE_MIN_PLAY_S);
    expect(ringPulseTiming(9.6e11)?.playS).toBe(RING_PULSE_MAX_PLAY_S);
  });

  it('refuses a ring with no size', () => {
    expect(ringPulseTiming(0)).toBeNull();
    expect(ringPulseTiming(Number.NaN)).toBeNull();
  });
});
