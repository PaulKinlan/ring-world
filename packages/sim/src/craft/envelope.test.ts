// Unit & performance tests for M2/M6 Atmospheric-to-Orbital Craft Flight Envelope
// and O'Neill Option B Safe Landing Advisor (#4849).
import { absS, type RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  CRAFT_ONEILL_INTERIOR_CEILING_FRAC,
  createCraftFlightEnvelopeSample,
  evaluateCraftFlightEnvelopeInto,
  evaluateCraftLandingZone,
  isCraftPosOverOptionBWindow,
  resolveCraftOptionBBandPairs,
} from './public.ts';

describe("sim-craft M2/M6 Atmospheric-to-Orbital Flight Envelope & O'Neill Safe Landing (#4849)", () => {
  it('blends aerodynamic lift smoothly into RCS & M6 orbital handoff across altitude, gravity & vacuum', async () => {
    const base = ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec;
    const openRing = { ...base, gravityG: 1.0, rimWallHeightM: 50_000 };
    const highGRing = { ...openRing, gravityG: 2.2 };
    const vacuumRing = { ...openRing, atmosphere: { ...openRing.atmosphere, density: 0 } };
    const sample = createCraftFlightEnvelopeSample();

    // Sea level -> surface-aero with full aerodynamic authority
    evaluateCraftFlightEnvelopeInto(openRing, 120, 120, sample);
    expect(sample.regime).toBe('surface-aero');
    expect(sample.aeroAuthority).toBeGreaterThan(0.95);
    expect(sample.rcsAuthority).toBeLessThan(0.05);
    expect(sample.orbitalHandoffReady).toBe(false);
    expect(sample.ceilingExceeded).toBe(false);

    // Upper stratosphere -> smooth aero-to-RCS blend
    evaluateCraftFlightEnvelopeInto(openRing, 15_000, 220, sample);
    expect(sample.regime).toBe('stratosphere-blend');
    expect(sample.aeroAuthority).toBeGreaterThan(0.1);
    expect(sample.rcsAuthority).toBeGreaterThan(0.2);

    // Above atmosphere slab -> exosphere-rcs, then orbital-handoff by 50 km
    evaluateCraftFlightEnvelopeInto(openRing, 31_000, 400, sample);
    expect(sample.aeroAuthority).toBe(0);
    expect(sample.rcsAuthority).toBe(1);
    expect(sample.regime).toBe('exosphere-rcs');

    evaluateCraftFlightEnvelopeInto(openRing, 45_000, 600, sample);
    expect(sample.regime).toBe('orbital-handoff');
    expect(sample.orbitalHandoffReady).toBe(true);

    // Vacuum ring starts immediately in pure RCS mode at 0 m
    evaluateCraftFlightEnvelopeInto(vacuumRing, 20, 80, sample);
    expect(sample.aeroAuthority).toBe(0);
    expect(sample.rcsAuthority).toBe(1);
    expect(sample.regime).toBe('exosphere-rcs');

    // Variable gravity scales hover/climb load factor
    evaluateCraftFlightEnvelopeInto(highGRing, 100, 80, sample);
    expect(sample.gravityLoadFactor).toBeGreaterThan(2.0);

    // Rule-9 zero-alloc hot-path budget (< 0.05 ms real / < 0.50 ms 10x CI cap)
    const n = 2_000;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          evaluateCraftFlightEnvelopeInto(openRing, (i % 50) * 1_000, 250, sample);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = budget.normalisedMs / n;
    console.log(
      `[sim-craft-envelope] evaluateCraftFlightEnvelopeInto=${(perCallMs * 1000).toFixed(3)}us/call (factor=${budget.runnerFactor.toFixed(2)}, budget=50us)`,
    );
    expect(perCallMs).toBeLessThan(0.5);
  });

  it("enforces O'Neill 0.85*R interior ceiling & Option B even bands=6 / odd bands=3 glass-strip landing warnings", () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillEven = {
      ...base,
      ends: 'caps' as const,
      bands: 6,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      gravityG: 1.0,
      generator: 'oneill-banded-v1' as const,
    };
    const oneillOdd = { ...oneillEven, bands: 3 };
    const oneillOptionA = { ...oneillEven, bands: 1, generator: 'oneill-habitat-v1' as const };

    expect(resolveCraftOptionBBandPairs(base)).toBe(0);
    expect(resolveCraftOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveCraftOptionBBandPairs(oneillEven)).toBe(3);
    expect(resolveCraftOptionBBandPairs(oneillOdd)).toBe(3);

    // Axial low-g regime & 0.85 * R interior ceiling enforcement
    const env = createCraftFlightEnvelopeSample();
    evaluateCraftFlightEnvelopeInto(oneillEven, oneillEven.radiusM * 0.72, 60, env);
    expect(env.isOneillCylinder).toBe(true);
    expect(env.regime).toBe('oneill-axial-lowg');
    expect(env.localGravityG).toBeLessThan(0.35);
    expect(env.ceilingExceeded).toBe(false);

    evaluateCraftFlightEnvelopeInto(oneillEven, oneillEven.radiusM * 0.9, 60, env);
    expect(env.ceilingExceeded).toBe(true);
    expect(env.maxInteriorAltitudeM).toBeCloseTo(
      oneillEven.radiusM * CRAFT_ONEILL_INTERIOR_CEILING_FRAC,
      3,
    );

    const glassAbsS = oneillEven.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 40 };
    const landAbsS = oneillEven.circumferenceM * (0.25 / 3);
    const landPos: RingPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 0, h: 40 };
    const highPos: RingPos = { ...landPos, h: oneillEven.radiusM * 0.92 };
    const scratchOut: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

    for (const cyl of [oneillEven, oneillOdd]) {
      expect(isCraftPosOverOptionBWindow(cyl, glassPos)).toBe(true);
      expect(isCraftPosOverOptionBWindow(cyl, landPos)).toBe(false);

      const glassAdvice = evaluateCraftLandingZone(cyl, glassPos, scratchOut);
      expect(glassAdvice.safe).toBe(false);
      expect(glassAdvice.reason).toBe('option-b-glass-bay');
      expect(glassAdvice.overOptionBWindow).toBe(true);
      expect(Math.abs(glassAdvice.lateralNudgeSM)).toBeGreaterThan(500);
      expect(isCraftPosOverOptionBWindow(cyl, glassAdvice.safeTouchdownPos)).toBe(false);
      const safePhase = ((absS(glassAdvice.safeTouchdownPos) / cyl.circumferenceM) * 3) % 1;
      expect(safePhase).toBeCloseTo(0.25, 2);

      const landAdvice = evaluateCraftLandingZone(cyl, landPos);
      expect(landAdvice.safe).toBe(true);
      expect(landAdvice.reason).toBe('ok');
      expect(landAdvice.lateralNudgeSM).toBe(0);

      const ceilingAdvice = evaluateCraftLandingZone(cyl, highPos);
      expect(ceilingAdvice.safe).toBe(false);
      expect(ceilingAdvice.reason).toBe('above-oneill-ceiling');
      expect(ceilingAdvice.safeTouchdownPos.h).toBeCloseTo(
        cyl.radiusM * CRAFT_ONEILL_INTERIOR_CEILING_FRAC,
        3,
      );
    }

    // Open ring is always safe with zero nudge
    const openAdvice = evaluateCraftLandingZone(base, glassPos);
    expect(openAdvice.safe).toBe(true);
    expect(openAdvice.lateralNudgeSM).toBe(0);
  });
});
