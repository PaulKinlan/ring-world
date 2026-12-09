import { describe, expect, it } from 'vitest';
import {
  claimDiscoveryMoment,
  createEarnedMomentTracker,
  evaluateEarnedMoment,
} from './moments.ts';

describe('audio/moments — earned-moment sting detector (#1401)', () => {
  it('fires dawn strictly after sustained night/shadow and respects cooldown', () => {
    const t = createEarnedMomentTracker();
    // Brief dip (< 12 s) does not earn dawn.
    expect(
      evaluateEarnedMoment(t, { daylight: 0.1, aglM: 2, groundH: 20, pitchRad: 0, nowMs: 1_000 }),
    ).toBeNull();
    expect(
      evaluateEarnedMoment(t, { daylight: 0.1, aglM: 2, groundH: 20, pitchRad: 0, nowMs: 5_000 }),
    ).toBeNull();
    expect(
      evaluateEarnedMoment(t, { daylight: 0.9, aglM: 2, groundH: 20, pitchRad: 0, nowMs: 6_000 }),
    ).toBeNull();

    // Sustained night >= 12 s followed by sunrise earns 'dawn' once.
    for (let ms = 10_000; ms <= 25_000; ms += 3_000) {
      expect(
        evaluateEarnedMoment(t, { daylight: 0.08, aglM: 2, groundH: 20, pitchRad: 0, nowMs: ms }),
      ).toBeNull();
    }
    expect(
      evaluateEarnedMoment(t, { daylight: 0.75, aglM: 2, groundH: 20, pitchRad: 0, nowMs: 26_000 }),
    ).toBe('dawn');

    // Immediate re-trigger within 180 s cooldown is suppressed.
    for (let ms = 30_000; ms <= 45_000; ms += 3_000) {
      expect(
        evaluateEarnedMoment(t, { daylight: 0.05, aglM: 2, groundH: 20, pitchRad: 0, nowMs: ms }),
      ).toBeNull();
    }
    expect(
      evaluateEarnedMoment(t, { daylight: 0.8, aglM: 2, groundH: 20, pitchRad: 0, nowMs: 46_000 }),
    ).toBeNull();
  });

  it('fires arch-reveal once per ring on high-ground upward gaze in daylight and deduplicates discoveries', () => {
    const t = createEarnedMomentTracker();
    // Low ground looking up -> does not fire.
    expect(
      evaluateEarnedMoment(t, { daylight: 0.9, aglM: 2, groundH: 40, pitchRad: 0.4, nowMs: 1_000 }),
    ).toBeNull();
    // High ridge looking down -> does not fire.
    expect(
      evaluateEarnedMoment(t, {
        daylight: 0.9,
        aglM: 2,
        groundH: 260,
        pitchRad: -0.1,
        nowMs: 2_000,
      }),
    ).toBeNull();
    // High ridge looking up in daylight -> fires 'arch-reveal' once.
    expect(
      evaluateEarnedMoment(t, {
        daylight: 0.9,
        aglM: 2,
        groundH: 260,
        pitchRad: 0.25,
        nowMs: 3_000,
      }),
    ).toBe('arch-reveal');
    // Subsequent high-ground gaze does not repeat on the same ring.
    expect(
      evaluateEarnedMoment(t, {
        daylight: 0.95,
        aglM: 200,
        groundH: 260,
        pitchRad: 0.3,
        nowMs: 4_000,
      }),
    ).toBeNull();

    // Discovery cooldown prevents rapid double blooms.
    expect(claimDiscoveryMoment(t, 10_000)).toBe(true);
    expect(claimDiscoveryMoment(t, 12_000)).toBe(false);
    expect(claimDiscoveryMoment(t, 15_000)).toBe(true);
  });

  it('rebases dawn and discovery cooldowns on backward wall-clock jumps (#2074)', () => {
    const t = createEarnedMomentTracker();
    // Earn initial dawn at t = 200_000.
    for (let ms = 180_000; ms <= 196_000; ms += 4_000) {
      evaluateEarnedMoment(t, { daylight: 0.05, aglM: 2, groundH: 20, pitchRad: 0, nowMs: ms });
    }
    expect(
      evaluateEarnedMoment(t, { daylight: 0.8, aglM: 2, groundH: 20, pitchRad: 0, nowMs: 200_000 }),
    ).toBe('dawn');

    // Backward clock jump to 1_000 must not permanently lock out dawn or discovery stings.
    for (let ms = 1_000; ms <= 17_000; ms += 4_000) {
      evaluateEarnedMoment(t, { daylight: 0.05, aglM: 2, groundH: 20, pitchRad: 0, nowMs: ms });
    }
    expect(
      evaluateEarnedMoment(t, { daylight: 0.8, aglM: 2, groundH: 20, pitchRad: 0, nowMs: 18_000 }),
    ).toBe('dawn');

    expect(claimDiscoveryMoment(t, 50_000)).toBe(true);
    expect(claimDiscoveryMoment(t, 1_000)).toBe(true);

    // Rejects array trackers/samples and normalizes -0 timestamps cleanly.
    expect(
      evaluateEarnedMoment([] as unknown as ReturnType<typeof createEarnedMomentTracker>, {
        daylight: 0.9,
        aglM: 0,
        groundH: 0,
        pitchRad: 0,
        nowMs: 1_000,
      }),
    ).toBeNull();
    expect(
      claimDiscoveryMoment([] as unknown as ReturnType<typeof createEarnedMomentTracker>, -0),
    ).toBe(false);
    const negZeroTracker = createEarnedMomentTracker();
    evaluateEarnedMoment(negZeroTracker, {
      daylight: 0.9,
      aglM: 0,
      groundH: 0,
      pitchRad: 0,
      nowMs: -0,
    });
    expect(Object.is(negZeroTracker.lastSampleMs, 0)).toBe(true);
  });
});
