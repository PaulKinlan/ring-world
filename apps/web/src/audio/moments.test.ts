import { describe, expect, it } from 'vitest';
import {
  claimBeaconDeployMoment,
  claimBuilderAlloyDiscoveryMoment,
  claimDeepCavernMoment,
  claimDiscoveryMoment,
  claimOrbitalHandoffMoment,
  claimRelayRepairMoment,
  claimShelterWarmthMoment,
  claimSystemSpaceGateMoment,
  claimWorldExperienceMoment,
  createEarnedMomentTracker,
  EXPERIENCE_HARMONIC_COOLDOWN_MS,
  EXPERIENCE_HARMONIC_PEAK_GAIN,
  evaluateEarnedMoment,
  evaluateHarmonicStingParams,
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

  it('guards M4/M5/M6 cross-feature earned moments (beacon deploy, relay repair, orbital handoff, shelter hearth)', () => {
    const t = createEarnedMomentTracker();

    // 1. M5 beacon deploy: ignores inactive, fires once per 4 s cooldown, rebases backward clocks.
    expect(claimBeaconDeployMoment(t, false, 1_000)).toBe(false);
    expect(claimBeaconDeployMoment(t, true, 1_000)).toBe(true);
    expect(claimBeaconDeployMoment(t, true, 3_500)).toBe(false);
    expect(claimBeaconDeployMoment(t, true, 5_000)).toBe(true);
    expect(claimBeaconDeployMoment(t, true, 2_000)).toBe(true);

    // 2. M4/M5 transit relay repair: fires only on 'online', once per station, 4 s cooldown.
    expect(claimRelayRepairMoment(t, 'station-01', 'degraded', 10_000)).toBe(false);
    expect(claimRelayRepairMoment(t, 'station-01', 'online', 10_000)).toBe(true);
    // Same station never double-fires even after cooldown expires.
    expect(claimRelayRepairMoment(t, 'station-01', 'online', 20_000)).toBe(false);
    // Different station respects 4 s cooldown, then fires cleanly.
    expect(claimRelayRepairMoment(t, 'station-02', 'online', 12_000)).toBe(false);
    expect(claimRelayRepairMoment(t, 'station-02', 'online', 14_000)).toBe(true);

    // 3. M6 orbital handoff claims once-per-ring arch-reveal and prevents duplicate surface arch-reveal.
    expect(claimOrbitalHandoffMoment(t, false)).toBe(false);
    expect(claimOrbitalHandoffMoment(t, true)).toBe(true);
    expect(claimOrbitalHandoffMoment(t, true)).toBe(false);
    expect(
      evaluateEarnedMoment(t, {
        daylight: 0.95,
        aglM: 250,
        groundH: 300,
        pitchRad: 0.35,
        nowMs: 25_000,
      }),
    ).toBeNull();

    // 4. M5 warm shelter hearth arrival fires once per ring once enclosure & warmth cross thresholds.
    expect(claimShelterWarmthMoment(t, 0.3, 0.9)).toBe(false);
    expect(claimShelterWarmthMoment(t, 0.8, 0.2)).toBe(false);
    expect(claimShelterWarmthMoment(t, 0.8, 0.75)).toBe(true);
    expect(claimShelterWarmthMoment(t, 0.95, 0.95)).toBe(false);

    // Invalid array trackers return false safely.
    expect(
      claimBeaconDeployMoment(
        [] as unknown as ReturnType<typeof createEarnedMomentTracker>,
        true,
        0,
      ),
    ).toBe(false);
    expect(
      claimRelayRepairMoment(
        [] as unknown as ReturnType<typeof createEarnedMomentTracker>,
        's1',
        'online',
        0,
      ),
    ).toBe(false);
    expect(
      claimOrbitalHandoffMoment(
        [] as unknown as ReturnType<typeof createEarnedMomentTracker>,
        true,
      ),
    ).toBe(false);
    expect(
      claimShelterWarmthMoment(
        [] as unknown as ReturnType<typeof createEarnedMomentTracker>,
        0.9,
        0.9,
      ),
    ).toBe(false);
  });

  it('Earned Stings v3: guards M5 builder-alloy strikes, M3 deep cavern / undercroft descents & M6 Builders Gate approach stings', () => {
    const t = createEarnedMomentTracker();

    // 1. M5 builder-alloy excavation strike: ignores soil/basalt, fires on builder-alloy or builderAlloy > 0 with 8 s cooldown & backward-clock rebase.
    expect(claimBuilderAlloyDiscoveryMoment(t, 'soil', 0, 1_000)).toBe(false);
    expect(claimBuilderAlloyDiscoveryMoment(t, 'basalt', 0, 1_500)).toBe(false);
    expect(claimBuilderAlloyDiscoveryMoment(t, 'builder-alloy', 0, 2_000)).toBe(true);
    expect(claimBuilderAlloyDiscoveryMoment(t, 'builder-alloy', 2, 7_000)).toBe(false);
    expect(claimBuilderAlloyDiscoveryMoment(t, 'calcite', 1, 10_000)).toBe(true);
    // Backward clock jump rebases cleanly.
    expect(claimBuilderAlloyDiscoveryMoment(t, 'builder-alloy', 1, 3_000)).toBe(true);

    // 2. M3 deep cavern / Builders' undercroft descent: fires once per ring.
    expect(claimDeepCavernMoment(t, 0.4, 8, 'tunnel')).toBe(false);
    expect(claimDeepCavernMoment(t, 0.8, 12, 'cavern')).toBe(false);
    expect(claimDeepCavernMoment(t, 0.78, 22, 'cavern')).toBe(true);
    expect(claimDeepCavernMoment(t, 0.95, 80, 'undercroft')).toBe(false);

    // Undercroft threshold fires on fresh ring tracker even at shallower depth.
    const t2 = createEarnedMomentTracker();
    expect(claimDeepCavernMoment(t2, 0.52, 8, 'undercroft')).toBe(true);
    expect(claimDeepCavernMoment(t2, 0.9, 50, 'undercroft')).toBe(false);

    // 3. M6 Builders' Gate approach: ignores inactive snapshots & 'ground'/'plume-climb' below threshold; fires once per ring.
    expect(claimSystemSpaceGateMoment(t, false, 'gate-approach', 1, true)).toBe(false);
    expect(claimSystemSpaceGateMoment(t, true, 'plume-climb', 0.3, false)).toBe(false);
    expect(claimSystemSpaceGateMoment(t, true, 'gate-approach', 0.4, false)).toBe(true);
    expect(claimSystemSpaceGateMoment(t, true, 'orbital-handoff', 0.95, true)).toBe(false);

    expect(claimSystemSpaceGateMoment(t2, true, 'plume-climb', 0.72, false)).toBe(true);

    // Invalid array trackers return false safely.
    const bad = [] as unknown as ReturnType<typeof createEarnedMomentTracker>;
    expect(claimBuilderAlloyDiscoveryMoment(bad, 'builder-alloy', 2, 0)).toBe(false);
    expect(claimDeepCavernMoment(bad, 0.9, 50, 'undercroft')).toBe(false);
    expect(claimSystemSpaceGateMoment(bad, true, 'gate-approach', 1, true)).toBe(false);
  });

  it('gates Wave 40 World Experience stings and restrained harmonic cues cleanly (#6475)', () => {
    const t = createEarnedMomentTracker();
    expect(claimWorldExperienceMoment(t, '', 1_000)).toBe(false);
    expect(claimWorldExperienceMoment(t, 'exp-1', 1_000)).toBe(true);
    // Same site never replays on same ring, and distinct sites honor discovery cooldown.
    expect(claimWorldExperienceMoment(t, 'exp-1', 10_000)).toBe(false);
    expect(claimWorldExperienceMoment(t, 'exp-2', 3_000)).toBe(false);
    expect(claimWorldExperienceMoment(t, 'exp-2', 6_000)).toBe(true);

    // Harmonic breath ignores inactive/too-quiet/invalid payloads & clamps peak gain <= 0.024.
    expect(
      evaluateHarmonicStingParams(
        t,
        { active: false, gain: 0.9, fundamentalHz: 73.42, overtoneRatio: 1.5 },
        10_000,
      ),
    ).toBeNull();
    expect(
      evaluateHarmonicStingParams(
        t,
        { active: true, gain: 0.05, fundamentalHz: 73.42, overtoneRatio: 1.5 },
        10_000,
      ),
    ).toBeNull();
    const first = evaluateHarmonicStingParams(
      t,
      {
        active: true,
        siteId: 'sanctuary-1',
        gain: 0.8,
        fundamentalHz: 73.42,
        overtoneRatio: 1.5,
        bearingRad: 0.5,
      },
      10_000,
    );
    expect(first).not.toBeNull();
    expect(first?.gainScale).toBeLessThanOrEqual(EXPERIENCE_HARMONIC_PEAK_GAIN);
    expect(first?.overtoneHz).toBeCloseTo(73.42 * 1.5, 4);

    // Same site suppressed until EXPERIENCE_HARMONIC_COOLDOWN_MS elapses.
    expect(
      evaluateHarmonicStingParams(
        t,
        {
          active: true,
          siteId: 'sanctuary-1',
          gain: 0.9,
          fundamentalHz: 73.42,
          overtoneRatio: 1.5,
        },
        10_000 + EXPERIENCE_HARMONIC_COOLDOWN_MS - 100,
      ),
    ).toBeNull();
    expect(
      evaluateHarmonicStingParams(
        t,
        {
          active: true,
          siteId: 'sanctuary-1',
          gain: 0.9,
          fundamentalHz: 73.42,
          overtoneRatio: 1.5,
        },
        10_000 + EXPERIENCE_HARMONIC_COOLDOWN_MS + 100,
      ),
    ).not.toBeNull();
  });
});
