// Unit & performance tests for M2/M6 Atmospheric-to-Orbital Craft Flight Envelope
// and O'Neill Option B Safe Landing Advisor (#4849).
import { absS, type RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  CRAFT_ONEILL_INTERIOR_CEILING_FRAC,
  CRAFT_OPTION_B_WINDOW_FLOOR_SHIP_M,
  createCraftCruiseSafetySample,
  createCraftFlightEnvelopeSample,
  evaluateCraftCruiseSafetyInto,
  evaluateCraftFlightEnvelopeInto,
  evaluateCraftLandingZone,
  isCraftPosOverOptionBWindow,
  resolveCraftOptionBBandPairs,
  SHIP_CRUISE_CLEARANCE_FLOOR_M,
  wrapCraftAbsS,
  wrapCraftDeltaS,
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
    const oneillDefaulted = { ...oneillEven, bands: undefined };
    const oneillOptionA = { ...oneillEven, bands: 1, generator: 'oneill-habitat-v1' as const };

    expect(resolveCraftOptionBBandPairs(base)).toBe(0);
    expect(resolveCraftOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveCraftOptionBBandPairs(oneillEven)).toBe(3);
    expect(resolveCraftOptionBBandPairs(oneillOdd)).toBe(3);
    expect(resolveCraftOptionBBandPairs(oneillDefaulted)).toBe(3);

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

    for (const cyl of [oneillEven, oneillOdd, oneillDefaulted]) {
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

  it('computes automatic atmospheric terrain-clearance lift, Option B glass-bay avoidance & vacuum purity in evaluateCraftCruiseSafetyInto', async () => {
    const base = ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec;
    const openRing = { ...base, gravityG: 1.0, rimWallHeightM: 50_000 };
    const vacuumRing = { ...openRing, atmosphere: { ...openRing.atmosphere, density: 0 } };
    const oneillDefaulted = {
      ...base,
      ends: 'caps' as const,
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      gravityG: 1.0,
      generator: 'oneill-banded-v1' as const,
    };

    const out = createCraftCruiseSafetySample();
    const lowPos: RingPos = { ts0: 2, s: 10, u: 0, h: 3.0 };

    // 1. Personal Ship cruising low in atmosphere gets automatic terrain-clearance lift over rising ridge ahead.
    evaluateCraftCruiseSafetyInto(openRing, lowPos, 60, 0, 0, 'ship', 0, 5.0, false, true, out);
    expect(out.clearanceFloorM).toBe(SHIP_CRUISE_CLEARANCE_FLOOR_M);
    expect(out.climbAssistMps2).toBeGreaterThan(5);
    expect(out.ceilingClampH).toBe(Number.POSITIVE_INFINITY);

    // 2. Holding descend disables clearance lift cleanly so intentional landings work.
    evaluateCraftCruiseSafetyInto(openRing, lowPos, 60, 0, 0, 'ship', 0, 5.0, true, false, out);
    expect(out.clearanceFloorM).toBe(0);
    expect(out.climbAssistMps2).toBe(0);

    // 3. Vacuum ring applies zero atmospheric clearance lift (ballistic arcs stay 100% pure).
    evaluateCraftCruiseSafetyInto(vacuumRing, lowPos, 200, 0, 0, 'ship', 0, 5.0, false, false, out);
    expect(out.clearanceFloorM).toBe(0);
    expect(out.climbAssistMps2).toBe(0);

    // 4. Defaulted O'Neill Option B glass bay enforces elevated safety floor, hands-off lateral nudge, and 0.85 * R ceiling.
    const glassAbsS = oneillDefaulted.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 4 };
    evaluateCraftCruiseSafetyInto(
      oneillDefaulted,
      glassPos,
      5,
      0,
      0,
      'ship',
      0,
      0,
      false,
      false,
      out,
    );
    expect(out.overOptionBWindow).toBe(true);
    expect(out.clearanceFloorM).toBe(CRAFT_OPTION_B_WINDOW_FLOOR_SHIP_M);
    expect(out.climbAssistMps2).toBeGreaterThan(5);
    expect(Math.abs(out.windowAvoidanceAccelS)).toBeGreaterThan(1);
    expect(out.ceilingClampH).toBeCloseTo(
      oneillDefaulted.radiusM * CRAFT_ONEILL_INTERIOR_CEILING_FRAC,
      3,
    );

    // Rule-9 zero-alloc hot-path budget (< 50 us real / < 500 us 10x CI cap).
    const n = 2_000;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          evaluateCraftCruiseSafetyInto(
            oneillDefaulted,
            glassPos,
            10,
            0,
            0,
            'ship',
            0,
            4,
            false,
            false,
            out,
          );
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = budget.normalisedMs / n;
    console.log(
      `[sim-craft-safety] evaluateCraftCruiseSafetyInto=${(perCallMs * 1000).toFixed(3)}us/call (factor=${budget.runnerFactor.toFixed(2)}, budget=50us)`,
    );
    expect(perCallMs).toBeLessThan(0.5);
  });

  it('normalizes mixed-case/null/NaN Option B bands, prevents ts0=1e308 overflow, and guards nullish targets', () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillMixed = {
      ...base,
      ends: 'caps' as const,
      bands: Number.NaN,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      gravityG: 1.0,
      generator: ' ONEILL-BANDED-V1 ',
    };
    expect(resolveCraftOptionBBandPairs(oneillMixed)).toBe(3);
    expect(resolveCraftOptionBBandPairs({ ...oneillMixed, bands: null as never })).toBe(3);
    expect(resolveCraftOptionBBandPairs({ ...oneillMixed, bands: 1 })).toBe(0);

    // Extreme ts0 = 1e308 where `ts0 * 64` overflows to Infinity must still wrap finitely.
    const hugePos: RingPos = { ts0: 1e308, s: 12, u: 0, h: 4 };
    const wrappedHuge = wrapCraftAbsS(hugePos, oneillMixed.circumferenceM);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(oneillMixed.circumferenceM);

    const deltaHuge = wrapCraftDeltaS(
      { ts0: 1e308, s: 12, u: 0, h: 4 },
      { ts0: 1e308, s: 32, u: 0, h: 4 },
      oneillMixed.circumferenceM,
    );
    expect(Number.isFinite(deltaHuge)).toBe(true);
    expect(deltaHuge).toBeCloseTo(20, 6);

    // Build an extreme ts0 position specifically inside an Option B glass window bay.
    const C = oneillMixed.circumferenceM;
    const baseHuge = wrapCraftAbsS({ ts0: 1e308, s: 0, u: 0, h: 4 }, C);
    const desiredGlassS = C * (0.72 / 3);
    const offsetS = (((desiredGlassS - baseHuge) % C) + C) % C;
    const hugeGlassPos: RingPos = { ts0: 1e308, s: offsetS, u: 0, h: 4 };
    expect(isCraftPosOverOptionBWindow(oneillMixed, hugeGlassPos)).toBe(true);

    const hugeAdvice = evaluateCraftLandingZone(oneillMixed, hugeGlassPos);
    expect(hugeAdvice.safe).toBe(false);
    expect(hugeAdvice.reason).toBe('option-b-glass-bay');
    expect(Number.isFinite(hugeAdvice.lateralNudgeSM)).toBe(true);
    expect(isCraftPosOverOptionBWindow(oneillMixed, hugeAdvice.safeTouchdownPos)).toBe(false);

    const safety = createCraftCruiseSafetySample();
    evaluateCraftCruiseSafetyInto(
      oneillMixed,
      hugeGlassPos,
      4,
      0,
      0,
      'ship',
      0,
      0,
      false,
      false,
      safety,
    );
    expect(safety.overOptionBWindow).toBe(true);
    expect(Number.isFinite(safety.windowAvoidanceAccelS)).toBe(true);
    expect(Math.abs(safety.windowAvoidanceAccelS)).toBeGreaterThan(0.5);

    // Nullish pos / out / margin guards never throw.
    expect(isCraftPosOverOptionBWindow(oneillMixed, null as never, Number.NaN)).toBe(false);
    expect(() =>
      evaluateCraftFlightEnvelopeInto(oneillMixed, 100, 50, null as never),
    ).not.toThrow();
    expect(() =>
      evaluateCraftCruiseSafetyInto(
        oneillMixed,
        null as never,
        0,
        0,
        0,
        'ship',
        0,
        0,
        false,
        false,
        null as never,
      ),
    ).not.toThrow();
    const nullPosAdvice = evaluateCraftLandingZone(null, null as never);
    expect(nullPosAdvice.safe).toBe(false);
    expect(nullPosAdvice.reason).toBe('invalid-ring');
  });
});
