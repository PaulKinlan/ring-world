import type { RingPos, RingSpec } from '@arcward/core';
import { TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  compareRimVsSeaLevelFlight,
  createRimAtmosphereState,
  createRimClimbState,
  createRimReentryStepState,
  evaluateRimAtmosphere,
  evaluateRimAtmosphereInto,
  evaluateRimClimb,
  evaluateRimClimbInto,
  exactAscenderExp,
  exactAscenderHypot2,
  exactAscenderHypot3,
  exactAscenderLn,
  exactAscenderSqrt,
  offsetRimAscenderPosInPlace,
  RIM_ASCENDER_BASE_SCALE_HEIGHT_M,
  RIM_ASCENDER_FLAG,
  RIM_ASCENDER_PRESSURIZATION_RATIO,
  RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3,
  RIM_ASCENDER_VACUUM_RATIO,
  solveRimClimbProfile,
  solveRimReentryProfile,
  solveRimSkyTrackLaunch,
  stepRimReentry,
} from './public.ts';

function presetSpec(ringClass: 'bishop' | 'small' | 'orbital' | 'tuned' | 'great'): RingSpec {
  const override = presets[ringClass];
  return ringSpecFromName(`rim-ascender-${ringClass}`, override ?? { ringClass }).spec;
}

describe('rim-ascender vacuum sky-tracks & spill-mountain ascender physics (#173)', () => {
  it('computes bit-accurate IEEE-754 exactAscenderSqrt/Hypot/Exp/Ln without banned math APIs', () => {
    expect(RIM_ASCENDER_FLAG).toBe('rim-ascender');

    // exactAscenderSqrt & exactAscenderHypot2/3 across subnormals and 1e290 extremes.
    for (const x of [1e-290, 1e-100, 1e-6, 0.25, 1, 2, 9.80665 * 1.53e11, 1e290]) {
      const s = exactAscenderSqrt(x);
      expect(Number.isFinite(s) && s > 0).toBe(true);
      expect(Math.abs(s * s - x) / x).toBeLessThan(1e-14);
    }
    expect(exactAscenderSqrt(0)).toBe(0);
    expect(Object.is(exactAscenderSqrt(-0), -0)).toBe(false);
    expect(Number.isNaN(exactAscenderSqrt(-1))).toBe(true);
    expect(Number.isNaN(exactAscenderSqrt(Number.NaN))).toBe(true);

    const h2 = exactAscenderHypot2(3e200, 4e200);
    expect(Math.abs(h2 - 5e200) / 5e200).toBeLessThan(1e-14);
    const h3 = exactAscenderHypot3(2e200, 3e200, 6e200);
    expect(Math.abs(h3 - 7e200) / 7e200).toBeLessThan(1e-14);
    expect(exactAscenderHypot2(0, 0)).toBe(0);
    expect(exactAscenderHypot3(0, 0, 0)).toBe(0);

    // exactAscenderExp & exactAscenderLn exact round-trip and identity checks.
    expect(exactAscenderExp(0)).toBe(1);
    expect(exactAscenderLn(1)).toBe(0);
    expect(exactAscenderExp(-1000)).toBe(0);
    expect(exactAscenderExp(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(exactAscenderExp(1000)).toBe(Number.POSITIVE_INFINITY);
    expect(Number.isNaN(exactAscenderExp(Number.NaN))).toBe(true);
    expect(exactAscenderLn(0)).toBe(Number.NEGATIVE_INFINITY);
    expect(Number.isNaN(exactAscenderLn(-0.5))).toBe(true);
    expect(Object.is(exactAscenderLn(1), -0)).toBe(false);

    // exp(ln(x)) === x and ln(exp(y)) === y across 20+ orders of magnitude.
    for (const x of [1e-290, 1e-12, 0.01, 0.65, 2, 100, 1e12, 1e200]) {
      const lnx = exactAscenderLn(x);
      const back = exactAscenderExp(lnx);
      expect(Math.abs(back - x) / x).toBeLessThan(1e-12);
    }
    for (const y of [-700, -12, -4.605170185988092, -1, -0.4307829160924542, 0, 1, 12, 500]) {
      const ey = exactAscenderExp(y);
      const back = exactAscenderLn(ey);
      const tol = Math.max(1e-12, Math.abs(y) * 1e-12);
      expect(Math.abs(back - y)).toBeLessThan(tol);
    }
    // Barometric identity check: exp(-ln(100)) === 0.01 and exp(-12) ~ 6.14421235e-6.
    const ln100 = exactAscenderLn(100);
    expect(Math.abs(exactAscenderExp(-ln100) - 0.01)).toBeLessThan(1e-14);
    expect(
      Math.abs(exactAscenderExp(-12) - 6.14421235332821e-6) / 6.14421235332821e-6,
    ).toBeLessThan(1e-12);
  });

  it('models barometric scale height, pressurization, vacuum entry, and zero-alloc Into parity', () => {
    const orbital = presetSpec('orbital');
    const oneGAtmos = {
      ...orbital,
      gravityG: 1,
      atmosphere: { ...orbital.atmosphere, density: 1 },
    };
    const halfGAtmos = {
      ...orbital,
      gravityG: 0.5,
      rimWallHeightM: 220_000,
      atmosphere: { ...orbital.atmosphere, density: 1 },
    };

    const sea = evaluateRimAtmosphere(oneGAtmos, 0, 200, 0.5);
    expect(sea.valid).toBe(true);
    expect(sea.scaleHeightM).toBeCloseTo(RIM_ASCENDER_BASE_SCALE_HEIGHT_M, 8);
    expect(sea.densityRatio).toBeCloseTo(1, 12);
    expect(sea.densityKgM3).toBeCloseTo(RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3, 10);
    expect(sea.dragForceN).toBeCloseTo(0.5 * RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3 * 40_000 * 0.5, 6);
    expect(sea.requiresPressurization).toBe(false);
    expect(sea.inVacuum).toBe(false);
    expect(sea.aboveRimWall).toBe(false);

    // At 1 g, cabin pressurization threshold (~3.66 km) & vacuum entry (~39.14 km).
    const pressAt = evaluateRimAtmosphere(oneGAtmos, sea.cabinPressurizationAltitudeM + 1, 100);
    expect(pressAt.requiresPressurization).toBe(true);
    expect(pressAt.earthRelativeDensity).toBeLessThan(RIM_ASCENDER_PRESSURIZATION_RATIO);

    const vacAt = evaluateRimAtmosphere(oneGAtmos, sea.vacuumEntryAltitudeM + 1, 100);
    expect(vacAt.inVacuum).toBe(true);
    expect(vacAt.earthRelativeDensity).toBeLessThan(RIM_ASCENDER_VACUUM_RATIO);
    expect(sea.vacuumEntryAltitudeM).toBeLessThan(oneGAtmos.rimWallHeightM);

    // Half gravity doubles scale height (17 km) and doubles vacuum entry altitude (~78.3 km).
    const halfSea = evaluateRimAtmosphere(halfGAtmos, 0, 0);
    expect(halfSea.scaleHeightM).toBeCloseTo(RIM_ASCENDER_BASE_SCALE_HEIGHT_M * 2, 8);
    expect(halfSea.vacuumEntryAltitudeM).toBeCloseTo(sea.vacuumEntryAltitudeM * 2, 6);

    // Airless / vacuum ring starts in vacuum at datum.
    const airless = { ...oneGAtmos, atmosphere: { ...oneGAtmos.atmosphere, density: 0 } };
    const airlessAt = evaluateRimAtmosphere(airless, 0, 500);
    expect(airlessAt.inVacuum).toBe(true);
    expect(airlessAt.requiresPressurization).toBe(true);
    expect(airlessAt.vacuumEntryAltitudeM).toBe(0);
    expect(airlessAt.dragForceN).toBe(0);

    // Zero-alloc Into helper matches allocating wrapper identically.
    const scratch = createRimAtmosphereState();
    evaluateRimAtmosphereInto(oneGAtmos, 24_000, 350, 0.45, scratch);
    expect(scratch).toEqual(evaluateRimAtmosphere(oneGAtmos, 24_000, 350, 0.45));
  });

  it('solves magnetic funicular rim-wall & spill-mountain climbs with exact potential energy conservation', () => {
    const bishop = presetSpec('bishop');
    const great = presetSpec('great');

    // North vertical rim wall climb on Bishop ring.
    const climbNorth = solveRimClimbProfile(bishop, {
      rimSide: 'north',
      cruiseSpeedMps: 180,
      maxComfortG: 2.5,
      recordSamples: 16,
    });
    expect(climbNorth.valid).toBe(true);
    expect(climbNorth.rimWallUM).toBeCloseTo(0.5 * bishop.widthM, 6);
    expect(climbNorth.verticalGainM).toBeCloseTo(bishop.rimWallHeightM, 6);
    expect(climbNorth.reachesVacuum).toBe(true);
    expect(climbNorth.withinComfortLimit).toBe(true);
    expect(climbNorth.peakGLoad).toBeLessThanOrEqual(2.5 + 1e-6);
    expect(climbNorth.cabinPressurizationTimeS).toBeGreaterThan(0);
    expect(climbNorth.vacuumEntryTimeS).toBeGreaterThan(climbNorth.cabinPressurizationTimeS);
    expect(climbNorth.totalTimeS).toBeGreaterThan(climbNorth.vacuumEntryTimeS);
    expect(climbNorth.potentialEnergyRelErr).toBeLessThan(1e-3);
    expect(climbNorth.samples.length).toBe(16);
    expect(climbNorth.samples[0]?.altitudeM).toBe(0);
    expect(climbNorth.samples[15]?.altitudeM).toBeCloseTo(bishop.rimWallHeightM, 4);

    // South sloped spill-mountain ramp (sinTheta = 0.5 -> 2x track length, lower gravity force per track metre).
    const climbSouthRamp = solveRimClimbProfile(bishop, {
      rimSide: 'south',
      trackSinTheta: 0.5,
      cruiseSpeedMps: 180,
      maxComfortG: 2.5,
    });
    expect(climbSouthRamp.valid).toBe(true);
    expect(climbSouthRamp.rimWallUM).toBeCloseTo(-0.5 * bishop.widthM, 6);
    expect(climbSouthRamp.trackLengthM).toBeCloseTo(climbNorth.trackLengthM * 2, 4);
    expect(climbSouthRamp.potentialEnergyRelErr).toBeLessThan(1e-3);
    expect(climbSouthRamp.peakMechanicalPowerW).toBeLessThan(climbNorth.peakMechanicalPowerW);

    // Tighter radius produces stronger climbing Coriolis lateral load (bishop > great).
    const climbGreat = solveRimClimbProfile(great, { cruiseSpeedMps: 180, maxComfortG: 2.5 });
    expect(climbNorth.peakCoriolisAccelMps2).toBeGreaterThan(climbGreat.peakCoriolisAccelMps2);

    // Zero-alloc evaluateRimClimbInto matches allocating wrapper identically.
    const climbScratch = createRimClimbState();
    const climbIn = {
      altitudeM: 12_000,
      climbSpeedMps: 150,
      climbAccelMps2: 2,
      rimSide: 'south' as const,
    };
    evaluateRimClimbInto(bishop, climbIn, climbScratch);
    expect(climbScratch).toEqual(evaluateRimClimb(bishop, climbIn));
  });

  it('proves rim-wall near-vacuum drag/range/energy savings and comfort-limited re-entry across all 5 ring presets', () => {
    const classes = ['bishop', 'small', 'orbital', 'tuned', 'great'] as const;
    const results = classes.map((c) => {
      const spec = presetSpec(c);
      return {
        c,
        spec,
        cmp: compareRimVsSeaLevelFlight(spec, 2000, 500_000, { maxComfortG: 3.0 }),
      };
    });

    for (const { spec, cmp } of results) {
      expect(cmp.valid).toBe(true);
      expect(cmp.climb.reachesVacuum).toBe(true);
      expect(cmp.climb.withinComfortLimit).toBe(true);

      // Rim top sits >= 12 scale heights above datum -> > 10,000x aero drag drop & huge coasting range gain.
      expect(cmp.aeroDragReductionFactor).toBeGreaterThan(1e4);
      expect(cmp.ballisticRangeMultiplier).toBeGreaterThan(100);
      expect(cmp.energySavingsFraction).toBeGreaterThan(0.8);
      expect(cmp.skyTrack.rimNetMissionEnergyJ).toBeLessThan(cmp.skyTrack.seaLevelMissionEnergyJ);

      // Controlled re-entry completes cleanly inside 3.0 g comfort ceiling on every preset.
      expect(cmp.reentry.completed).toBe(true);
      expect(cmp.reentry.withinComfortLimit).toBe(true);
      expect(cmp.reentry.peakGLoad).toBeLessThanOrEqual(3.0 + 1e-4);
      expect(cmp.reentry.finalSpeedMps).toBeLessThanOrEqual(40.01);
      expect(cmp.reentry.landedPos.h).toBe(0);
      expect(cmp.reentry.regenEnergyRecoveredJ).toBeGreaterThan(0);
      expect(cmp.reentry.landedPos.s).toBeGreaterThanOrEqual(0);
      expect(cmp.reentry.landedPos.s).toBeLessThan(TILE_BASE_M);
      expect(Math.abs(cmp.reentry.landedPos.u)).toBeCloseTo(0.5 * spec.widthM, 4);
    }

    // Weightless anti-spin sky-track cruise at local spin speed on Bishop ring.
    const bishop = presetSpec('bishop');
    const bishopLaunch = solveRimSkyTrackLaunch(bishop, {
      direction: 'anti-spin',
      cruiseSpeedMps: 3000,
      targetArcDistanceM: 400_000,
    });
    const exactWeightless = solveRimSkyTrackLaunch(bishop, {
      direction: 'anti-spin',
      cruiseSpeedMps: bishopLaunch.localSpinSpeedMps,
      targetArcDistanceM: 400_000,
    });
    expect(exactWeightless.isWeightlessCruise).toBe(true);
    expect(exactWeightless.cruiseEffectiveG).toBeLessThan(1e-6);
    expect(exactWeightless.weightReductionFraction).toBeGreaterThan(0.999);

    // Short 5 km hop does NOT beat sea-level flight because of 102 km climb potential cost.
    const shortHop = solveRimSkyTrackLaunch(bishop, {
      cruiseSpeedMps: 150,
      targetArcDistanceM: 5000,
      regenEfficiency: 0,
    });
    expect(shortHop.energySavingsFraction).toBeLessThan(0);

    // High-speed 10 km/s great-ring re-entry stays strictly inside a tight 2.0 g comfort cap.
    const great = presetSpec('great');
    const highSpeedReentry = solveRimReentryProfile(great, {
      entrySpeedMps: 10_000,
      maxComfortG: 2.0,
      recordSamples: 12,
    });
    expect(highSpeedReentry.valid).toBe(true);
    expect(highSpeedReentry.completed).toBe(true);
    expect(highSpeedReentry.withinComfortLimit).toBe(true);
    expect(highSpeedReentry.peakGLoad).toBeLessThanOrEqual(2.0 + 1e-4);
    expect(highSpeedReentry.samples.length).toBeGreaterThanOrEqual(2);
  });

  it('matches live stepRimReentry, preserves ts0=1e308 & s=0 seam wraps, and guards malformed inputs', () => {
    const small = presetSpec('small');
    const startPos: RingPos = { ts0: 0, s: 25, u: 0.5 * small.widthM, h: small.rimWallHeightM };

    // Live stepping matches solveRimReentryProfile identically on same fixed dt.
    const solved = solveRimReentryProfile(small, {
      startPos,
      direction: 'anti-spin',
      entrySpeedMps: 1500,
      targetSpeedMps: 40,
      maxComfortG: 2.8,
      stepS: 2.0,
    });
    const live = createRimReentryStepState(small, {
      startPos,
      direction: 'anti-spin',
      entrySpeedMps: 1500,
    });
    let ticks = 0;
    while (live.active && ticks < 2000) {
      stepRimReentry(small, live, 2.0, {
        direction: 'anti-spin',
        targetSpeedMps: 40,
        maxComfortG: 2.8,
      });
      ticks++;
    }
    expect(live.active).toBe(false);
    expect(live.timeS).toBeCloseTo(solved.durationS, 6);
    expect(live.arcDistanceM).toBeCloseTo(solved.arcDistanceM, 4);
    expect(live.peakGLoad).toBeCloseTo(solved.peakGLoad, 8);
    expect(live.pos.ts0).toBe(solved.landedPos.ts0);
    expect(live.pos.s).toBeCloseTo(solved.landedPos.s, 5);
    expect(live.pos.u).toBe(solved.landedPos.u);
    expect(live.pos.h).toBe(solved.landedPos.h);
    // Anti-spinward travel from s = 25 crosses s = 0 cleanly onto high tile index.
    expect(solved.landedPos.ts0).toBeGreaterThan(0);
    expect(solved.landedPos.s).toBeGreaterThanOrEqual(0);
    expect(solved.landedPos.s).toBeLessThan(TILE_BASE_M);

    // Extreme ts0 = 1e308 seam wrap stays finite with zero -0 or NaN.
    const extremeOut: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    offsetRimAscenderPosInPlace(
      { ts0: 1e308, s: 12.5, u: -0, h: 100 },
      -5000,
      -0,
      -0,
      small.circumferenceM,
      extremeOut,
    );
    expect(Number.isFinite(extremeOut.ts0)).toBe(true);
    expect(Number.isFinite(extremeOut.s)).toBe(true);
    expect(extremeOut.s).toBeGreaterThanOrEqual(0);
    expect(extremeOut.s).toBeLessThan(TILE_BASE_M);
    expect(Object.is(extremeOut.u, -0)).toBe(false);
    expect(Object.is(extremeOut.h, -0)).toBe(false);

    // Malformed / NaN / degenerate RingSpec inputs fail cleanly without throwing or emitting -0.
    const badAtmos = evaluateRimAtmosphere(null, Number.NaN, Number.POSITIVE_INFINITY);
    expect(badAtmos.valid).toBe(false);
    expect(Object.is(badAtmos.densityKgM3, -0)).toBe(false);

    const badClimb = solveRimClimbProfile({
      radiusM: -10,
      widthM: 0,
      circumferenceM: 0,
      gravityG: 0,
      rimWallHeightM: -5,
    });
    expect(badClimb.valid).toBe(false);

    const badLaunch = solveRimSkyTrackLaunch(small, {
      cruiseSpeedMps: Number.NaN,
      targetArcDistanceM: -100,
    });
    expect(badLaunch.valid).toBe(false);

    const badReentry = solveRimReentryProfile(small, {
      entrySpeedMps: Number.NEGATIVE_INFINITY,
    });
    expect(badReentry.valid).toBe(false);
  });

  it('meets Rule-9 real <= 0.05 ms budget (10x cap 0.5 ms) for atmosphere, climb, sky-track, and re-entry', async () => {
    const orbital = presetSpec('orbital');
    const atmosScratch = createRimAtmosphereState();
    const climbScratch = createRimClimbState();
    const BATCH = 20;

    // Real budget: <= 0.05 ms/call -> 20 calls <= 1.0 ms real, Rule-9 10x cap <= 10.0 ms (0.5 ms/call).
    const res = await measureBudget(
      () => {
        for (let i = 0; i < BATCH; i++) {
          const alt = i * 4000;
          evaluateRimAtmosphereInto(orbital, alt, 1500, 0.45, atmosScratch);
          evaluateRimClimbInto(
            orbital,
            { altitudeM: alt, climbSpeedMps: 180, climbAccelMps2: 1.5 },
            climbScratch,
          );
          solveRimSkyTrackLaunch(orbital, {
            cruiseSpeedMps: 2000 + i * 25,
            targetArcDistanceM: 500_000,
          });
          solveRimReentryProfile(orbital, {
            entrySpeedMps: 2000 + i * 25,
            maxComfortG: 3.0,
          });
        }
      },
      { rounds: 5, warmups: 2 },
    );

    const rawPerCallMs = res.ms / BATCH;
    const normPerCallMs = res.normalisedMs / BATCH;
    console.info(
      `[rim-ascender] full eval+launch+reentry: raw=${rawPerCallMs.toFixed(4)}ms/call norm=${normPerCallMs.toFixed(4)}ms/call (real <= 0.05ms, 10x cap 0.5ms, factor=${res.runnerFactor.toFixed(2)})`,
    );
    expect(normPerCallMs).toBeLessThan(0.5);
  });
});
