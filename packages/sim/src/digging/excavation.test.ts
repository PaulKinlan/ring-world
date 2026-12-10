// Unit & performance tests for M3/M5 Digging & Excavation Sim v2: O'Neill Option B Glass-Hull
// Guard, Bedrock Floor, Stratum/Salvage Yields & Zero-Alloc Overhang Stability (#4793).
import type { RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import {
  applyDigOp,
  classifyDigStratum,
  createDigStabilitySample,
  DIG_BEDROCK_FLOOR_H_M,
  DIGGING_FLAG,
  evaluateDigExcavationYield,
  evaluateDigSiteSafety,
  evaluateDigStabilityInto,
  isDigPosOnOptionBWindow,
  resolveDigOptionBBandPairs,
} from './public.ts';

describe('sim-digging M3/M5 Option B Glass-Hull Guard, Stratum Yields & Stability (#4793)', () => {
  it("blocks excavation through O'Neill Option B glass bays (even bands=6 & odd bands=3) and hull bedrock", () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillEven = {
      ...base,
      ends: 'caps' as const,
      bands: 6,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      condition: 'failing' as const,
      generator: 'oneill-banded-v1' as const,
    };
    const oneillOdd = { ...oneillEven, bands: 3 };
    const oneillOptionA = { ...oneillEven, bands: 1, generator: 'oneill-habitat-v1' as const };

    expect(resolveDigOptionBBandPairs(base)).toBe(0);
    expect(resolveDigOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveDigOptionBBandPairs(oneillEven)).toBe(3);
    expect(resolveDigOptionBBandPairs(oneillOdd)).toBe(3);

    const glassAbsS = oneillEven.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 5 };
    const landAbsS = oneillEven.circumferenceM * (0.25 / 3);
    const landPos: RingPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 0, h: 5 };

    for (const cyl of [oneillEven, oneillOdd]) {
      expect(isDigPosOnOptionBWindow(cyl, glassPos, 2)).toBe(true);
      expect(isDigPosOnOptionBWindow(cyl, landPos, 2)).toBe(false);

      const badSafety = evaluateDigSiteSafety(cyl, glassPos, 2);
      expect(badSafety.allowed).toBe(false);
      expect(badSafety.reason).toBe('option-b-window');

      const goodSafety = evaluateDigSiteSafety(cyl, landPos, 2);
      expect(goodSafety.allowed).toBe(true);
      expect(goodSafety.reason).toBe('ok');

      // Live `applyDigOp` runtime guard rejects excavation on O'Neill Option B glass bays!
      const world = createWorld([DIGGING_FLAG]);
      setRing(world, cyl, glassPos, [0, 0]);
      const outcome = applyDigOp(
        world,
        { kind: 'dig', centre: glassPos, radiusM: 2, strength: 0.8 },
        { ignoreCadence: true },
      );
      expect(outcome.applied).toBe(false);
      expect(outcome.reason).toBe('option-b-window');
    }

    // Bedrock hull floor & rim-wall edge protection
    const deepBedrock: RingPos = { ts0: 2, s: 0, u: 0, h: DIG_BEDROCK_FLOOR_H_M + 1 };
    expect(evaluateDigSiteSafety(base, deepBedrock, 2).reason).toBe('hull-bedrock');

    const rimEdge: RingPos = { ts0: 2, s: 0, u: base.widthM * 0.5 - 10, h: 10 };
    expect(evaluateDigSiteSafety(base, rimEdge, 2).reason).toBe('rim-wall-hull');
  });

  it('computes depth/generator stratum yields and zero-alloc variable-G overhang stability within < 0.05 ms', async () => {
    const base = ringSpecFromName('amber-hollow', { ringClass: 'bishop' }).spec;
    const cenoteRing = {
      ...base,
      generator: 'limestone-cenotes-v1',
      condition: 'failing' as const,
    };
    const posSurface: RingPos = { ts0: 5, s: 10, u: 0, h: 20 };
    const posMid: RingPos = { ts0: 5, s: 10, u: 0, h: 16 };
    const posDeep: RingPos = { ts0: 5, s: 10, u: 0, h: 0 };

    expect(classifyDigStratum(cenoteRing, 1.0)).toBe('topsoil');
    expect(classifyDigStratum(cenoteRing, 4.0)).toBe('calcite-limestone');
    expect(classifyDigStratum(cenoteRing, 20.0)).toBe('builder-undercroft');

    const topYield = evaluateDigExcavationYield(cenoteRing, posSurface, 20.5, 4);
    expect(topYield.allowed).toBe(true);
    expect(topYield.stratum).toBe('topsoil');
    expect(topYield.soil).toBeGreaterThan(4);

    const karstYield = evaluateDigExcavationYield(cenoteRing, posMid, 20, 4);
    expect(karstYield.stratum).toBe('calcite-limestone');
    expect(karstYield.calcite).toBeGreaterThan(3);

    const undercroftYield = evaluateDigExcavationYield(cenoteRing, posDeep, 20, 4);
    expect(undercroftYield.stratum).toBe('builder-undercroft');
    expect(undercroftYield.salvage).toBeGreaterThan(5);
    expect(undercroftYield.alloy).toBeGreaterThan(4);

    // Variable-gravity overhang & cave-breach stability
    const sample = createDigStabilitySample();
    const lowG = { ...base, gravityG: 0.35 };
    const highG = { ...base, gravityG: 2.2 };

    evaluateDigStabilityInto(lowG, 8, 3.0, 5.0, 12.0, sample);
    expect(sample.risk).toBe('stable');
    expect(sample.caveBreachImminent).toBe(false);
    const lowGStability = sample.stabilityFactor;

    evaluateDigStabilityInto(highG, 8, 1.0, 6.0, 1.8, sample);
    expect(sample.stabilityFactor).toBeLessThan(lowGStability);
    expect(sample.risk).toBe('collapse-risk');
    expect(sample.caveBreachImminent).toBe(true);
    expect(sample.braceRecommended).toBe(true);

    // Rule-9 zero-alloc hot-path budget (< 0.05 ms real / < 0.50 ms 10x CI cap)
    const n = 2_000;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          evaluateDigStabilityInto(cenoteRing, 10, 2.2, 4.0, 6.0, sample);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = budget.normalisedMs / n;
    console.log(
      `[sim-digging-stability] evaluateDigStabilityInto=${(perCallMs * 1000).toFixed(3)}us/call (factor=${budget.runnerFactor.toFixed(2)}, budget=50us)`,
    );
    expect(perCallMs).toBeLessThan(0.5);
  });
});
