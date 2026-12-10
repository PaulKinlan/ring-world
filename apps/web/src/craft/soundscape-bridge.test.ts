// Deterministic Node unit tests for live craft -> audio-soundscape telemetry mapping (`Refs #331`).
import { computeCraftAirspeedFactor } from '@arcward/audio';
import type { CraftTelemetry } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { resolveCraftSoundscape } from './soundscape-bridge.ts';

function makeCraft(overrides: Partial<CraftTelemetry> = {}): CraftTelemetry {
  return {
    tier: 'flycycle',
    mounted: true,
    speedMps: 80,
    velS: 80,
    velU: 0,
    velH: 0,
    altAglM: 2.4,
    energy: 0.9,
    boostActive: false,
    overWater: false,
    grounded: false,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
    ...overrides,
  };
}

describe('web/craft/soundscape-bridge — resolveCraftSoundscape (#331)', () => {
  it('falls back cleanly to pose speed and defers footstep grounding when craft is inactive or tier=none', () => {
    const inactive = resolveCraftSoundscape({
      poseSpeedMps: 180,
      poseHorizontalSpeedMps: 175,
      surfaceAirDensity: 1,
      airThicknessM: 30_000,
      heightM: 120,
      computeCraftAirspeedFactor,
    });
    expect(inactive.speedMps).toBe(180);
    expect(inactive.horizontalSpeedMps).toBe(175);
    expect(inactive.craftAirspeed).toBeCloseTo(computeCraftAirspeedFactor(180), 6);
    expect(inactive.waterSkimProximity).toBe(0);
    expect(inactive.waterSkimFlow).toBe(0);
    expect(inactive.groundedOverride).toBeUndefined();
    expect(inactive.resetFootstepCadence).toBe(false);

    const onFoot = resolveCraftSoundscape({
      craft: makeCraft({ tier: 'none', mounted: false, speedMps: 999, grounded: true }),
      poseSpeedMps: 5,
      poseHorizontalSpeedMps: 5,
      surfaceAirDensity: 1,
      airThicknessM: 30_000,
      heightM: 10,
      computeCraftAirspeedFactor,
    });
    expect(onFoot.speedMps).toBe(5);
    expect(onFoot.craftAirspeed).toBe(0);
    expect(onFoot.groundedOverride).toBeUndefined();
    expect(onFoot.resetFootstepCadence).toBe(false);
  });

  it('uses authoritative sim speed, suppresses footsteps while hovering on Flycycle, and adds boost + water-skim spray', () => {
    // Even if pose finite-difference drops to 0 on a floating-origin rebase, live Flycycle speed wins.
    const hoverSlow = resolveCraftSoundscape({
      craft: makeCraft({
        tier: 'flycycle',
        mounted: true,
        speedMps: 12,
        velS: 12,
        velU: 0,
        altAglM: 2.2,
        boostActive: false,
      }),
      poseSpeedMps: 0,
      poseHorizontalSpeedMps: 0,
      surfaceAirDensity: 1,
      airThicknessM: 30_000,
      heightM: 52,
      computeCraftAirspeedFactor,
    });
    expect(hoverSlow.speedMps).toBe(12);
    expect(hoverSlow.groundedOverride).toBe(false);
    expect(hoverSlow.resetFootstepCadence).toBe(true);

    // Boosting on Flycycle over water enriches slipstream and water-skim spray cleanly.
    const cruiseDry = resolveCraftSoundscape({
      craft: makeCraft({
        speedMps: 90,
        velS: 90,
        boostActive: false,
        overWater: false,
        altAglM: 2,
      }),
      poseSpeedMps: 0,
      surfaceAirDensity: 1,
      airThicknessM: 30_000,
      heightM: 2,
      computeCraftAirspeedFactor,
    });
    const boostWet = resolveCraftSoundscape({
      craft: makeCraft({ speedMps: 90, velS: 90, boostActive: true, overWater: true, altAglM: 2 }),
      poseSpeedMps: 0,
      surfaceAirDensity: 1,
      airThicknessM: 30_000,
      heightM: 2,
      computeCraftAirspeedFactor,
    });
    expect(boostWet.craftAirspeed).toBeGreaterThan(cruiseDry.craftAirspeed);
    expect(boostWet.waterSkimProximity).toBeGreaterThan(0.5);
    expect(boostWet.waterSkimFlow).toBeGreaterThan(0.6);
    expect(cruiseDry.waterSkimProximity).toBe(0);
  });

  it('silences slipstream and skim spray strictly to 0 in exospheric vacuum or above airThicknessM', () => {
    // Personal Ship flying at 2,400 m/s in vacuum above atmosphere top -> exact 0 slipstream.
    const exosphereShip = resolveCraftSoundscape({
      craft: makeCraft({
        tier: 'ship',
        mounted: true,
        speedMps: 2_400,
        velS: 2_400,
        boostActive: true,
        airDensity: 0,
        altAglM: 90_000,
      }),
      poseSpeedMps: 2_400,
      surfaceAirDensity: 1,
      airThicknessM: 30_000,
      heightM: 90_000,
      computeCraftAirspeedFactor,
    });
    expect(exosphereShip.craftAirspeed).toBe(0);
    expect(exosphereShip.groundedOverride).toBe(false);
    expect(exosphereShip.resetFootstepCadence).toBe(true);

    // Vacuum ring at sea level -> exact 0 slipstream & 0 water skim even while boosting.
    const vacuumFlycycle = resolveCraftSoundscape({
      craft: makeCraft({
        tier: 'flycycle',
        mounted: true,
        speedMps: 140,
        boostActive: true,
        overWater: true,
        altAglM: 2,
        airDensity: 0,
      }),
      poseSpeedMps: 140,
      surfaceAirDensity: 0,
      airThicknessM: 0,
      heightM: 2,
      computeCraftAirspeedFactor,
    });
    expect(vacuumFlycycle.craftAirspeed).toBe(0);
    expect(vacuumFlycycle.waterSkimProximity).toBe(0);
    expect(vacuumFlycycle.waterSkimFlow).toBe(0);

    // Thin upper-slab transition (craft.airDensity = 0.015 inside atmosphere) tapers smoothly.
    const thinAirShip = resolveCraftSoundscape({
      craft: makeCraft({
        tier: 'ship',
        mounted: true,
        speedMps: 600,
        boostActive: false,
        airDensity: 0.015,
      }),
      poseSpeedMps: 600,
      surfaceAirDensity: 1,
      airThicknessM: 30_000,
      heightM: 24_000,
      computeCraftAirspeedFactor,
    });
    expect(thinAirShip.craftAirspeed).toBeGreaterThan(0);
    expect(thinAirShip.craftAirspeed).toBeLessThan(0.5);
  });

  it('respects authoritative suit grounded state and adds jet-dash slipstream burst without phantom airborne steps', () => {
    const suitWalking = resolveCraftSoundscape({
      craft: makeCraft({
        tier: 'suit',
        mounted: false,
        speedMps: 6,
        velS: 6,
        velU: 0,
        boostActive: false,
        grounded: true,
      }),
      poseSpeedMps: 6,
      surfaceAirDensity: 1,
      airThicknessM: 30_000,
      heightM: 12,
      computeCraftAirspeedFactor,
    });
    expect(suitWalking.craftAirspeed).toBe(0);
    expect(suitWalking.groundedOverride).toBe(true);
    expect(suitWalking.resetFootstepCadence).toBe(false);

    const suitDashing = resolveCraftSoundscape({
      craft: makeCraft({
        tier: 'suit',
        mounted: false,
        speedMps: 32,
        velS: 30,
        velU: 0,
        velH: 11,
        altAglM: 1.8,
        boostActive: true,
        grounded: false,
      }),
      poseSpeedMps: 15,
      surfaceAirDensity: 1,
      airThicknessM: 30_000,
      heightM: 13.8,
      computeCraftAirspeedFactor,
    });
    expect(suitDashing.speedMps).toBe(32);
    expect(suitDashing.horizontalSpeedMps).toBe(30);
    expect(suitDashing.craftAirspeed).toBeGreaterThan(0.15);
    expect(suitDashing.groundedOverride).toBe(false);
    expect(suitDashing.resetFootstepCadence).toBe(false);
  });

  it('guards non-finite inputs cleanly without producing NaN', () => {
    const nanSafe = resolveCraftSoundscape({
      craft: makeCraft({
        speedMps: Number.NaN,
        velS: Number.NaN,
        velU: Number.POSITIVE_INFINITY,
        altAglM: Number.NaN,
        airDensity: Number.NaN,
      }),
      poseSpeedMps: Number.NaN,
      poseHorizontalSpeedMps: Number.NEGATIVE_INFINITY,
      surfaceAirDensity: Number.NaN,
      airThicknessM: Number.NaN,
      heightM: Number.NaN,
      computeCraftAirspeedFactor,
    });
    expect(Number.isFinite(nanSafe.speedMps)).toBe(true);
    expect(Number.isFinite(nanSafe.horizontalSpeedMps)).toBe(true);
    expect(Number.isFinite(nanSafe.craftAirspeed)).toBe(true);
    expect(nanSafe.craftAirspeed).toBe(0);
    expect(nanSafe.waterSkimProximity).toBe(0);
    expect(nanSafe.waterSkimFlow).toBe(0);

    // +Infinity from computeCraftAirspeedFactor must clamp to 0 (not spike to 1)
    const infSafe = resolveCraftSoundscape({
      craft: makeCraft({ tier: 'ship', mounted: true, speedMps: 50, airDensity: 1 }),
      poseSpeedMps: 50,
      surfaceAirDensity: 1,
      airThicknessM: 30_000,
      heightM: 100,
      computeCraftAirspeedFactor: () => Number.POSITIVE_INFINITY,
    });
    expect(infSafe.craftAirspeed).toBe(0);
  });

  it('guards nullish input, extreme horizontal velocity overflow, and throwing computeCraftAirspeedFactor', () => {
    const nullRes = resolveCraftSoundscape(null as never);
    expect(nullRes.speedMps).toBe(0);
    expect(nullRes.craftAirspeed).toBe(0);
    expect(nullRes.groundedOverride).toBeUndefined();

    const extremeRes = resolveCraftSoundscape({
      craft: makeCraft({
        tier: 'ship',
        mounted: true,
        speedMps: 100,
        velS: 1.5e308,
        velU: 1.5e308,
        airDensity: 1,
      }),
      poseSpeedMps: 50,
      poseHorizontalSpeedMps: 40,
      surfaceAirDensity: 1,
      airThicknessM: 30_000,
      heightM: 100,
      computeCraftAirspeedFactor: () => {
        throw new Error('airspeed factor fault');
      },
    });
    expect(Number.isFinite(extremeRes.horizontalSpeedMps)).toBe(true);
    expect(extremeRes.horizontalSpeedMps).toBe(40);
    expect(extremeRes.craftAirspeed).toBe(0);
  });
});
