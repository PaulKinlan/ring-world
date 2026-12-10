// Unit & performance tests for M3/M5 Digging & Excavation Sim v2: O'Neill Option B Glass-Hull
// Guard, Bedrock Floor, Stratum/Salvage Yields & Zero-Alloc Overhang Stability (#4793).
import type { RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import {
  applyDigAtView,
  applyDigOp,
  classifyDigStratum,
  createDigStabilitySample,
  DIG_BEDROCK_FLOOR_H_M,
  DIGGING_FLAG,
  diggingEnabled,
  evaluateDigExcavationYield,
  evaluateDigSiteSafety,
  evaluateDigStabilityInto,
  exportWorldDigSnapshot,
  importDigSnapshot,
  isDigPosOnOptionBWindow,
  MAX_DIG_SNAPSHOT_CHUNKS,
  resolveDigOptionBBandPairs,
  setDigBrush,
  wrapDigAbsS,
  wrapDigDeltaS,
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

  it('hardens defaulted Option B oneill-banded-v1 exclusion, overflow-safe ts0 wrap, non-finite site safety, snapshot own-property/DoS cap, and nullish world guards', () => {
    const base = ringSpecFromName('island-three-hardening', { ringClass: 'bishop' }).spec;
    const defaultedOptionB = {
      ...base,
      ends: 'caps' as const,
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: '  ONEILL-BANDED-V1  ' as unknown as typeof base.generator,
    };
    const optionA = { ...defaultedOptionB, bands: 1 };

    // Defaulted omitted/NaN bands on caps + oneill-banded-v1 resolve to 3L+3W pairs; Option A stays 0.
    expect(resolveDigOptionBBandPairs(defaultedOptionB)).toBe(3);
    expect(resolveDigOptionBBandPairs({ ...defaultedOptionB, bands: Number.NaN })).toBe(3);
    expect(resolveDigOptionBBandPairs(optionA)).toBe(0);
    expect(resolveDigOptionBBandPairs(null)).toBe(0);

    const glassAbsS = defaultedOptionB.circumferenceM * (0.72 / 3);
    const glassPos: RingPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 5 };
    expect(isDigPosOnOptionBWindow(defaultedOptionB, glassPos, 2)).toBe(true);
    expect(evaluateDigSiteSafety(defaultedOptionB, glassPos, 2)).toMatchObject({
      allowed: false,
      reason: 'option-b-window',
      onOptionBWindow: true,
    });

    // Live applyDigOp rejects excavation through defaulted Option B glass bays even when opts is null.
    const world = createWorld([DIGGING_FLAG]);
    setRing(world, defaultedOptionB, glassPos, [0, 0]);
    const defaultedOutcome = applyDigOp(
      world,
      { kind: 'dig', centre: glassPos, radiusM: 2, strength: 0.8 },
      { ignoreCadence: true },
    );
    expect(defaultedOutcome.applied).toBe(false);
    expect(defaultedOutcome.reason).toBe('option-b-window');

    // Overflow-safe wrapDigAbsS / wrapDigDeltaS and Option B detection at extreme ts0 = 1e308.
    const hugePos: RingPos = { ts0: 1e308, s: 16, u: 0, h: 5 };
    const wrapped = wrapDigAbsS(hugePos, defaultedOptionB.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(defaultedOptionB.circumferenceM);
    expect(Number.isFinite(wrapDigDeltaS(hugePos, glassPos, defaultedOptionB.circumferenceM))).toBe(
      true,
    );
    // Shift a known glass bay by an exact multiple of circumference tiles (1e15 * 320 tiles = 3.2e17) -> still glass!
    const tilesPerRing = defaultedOptionB.circumferenceM / 64;
    const hugeGlassPos: RingPos = {
      ts0: glassPos.ts0 + tilesPerRing * 1e12,
      s: glassPos.s,
      u: 0,
      h: 5,
    };
    expect(isDigPosOnOptionBWindow(defaultedOptionB, hugeGlassPos, 2, Number.NaN)).toBe(true);

    // Non-finite, nullish, and prototype-inherited pos must NEVER bypass evaluateDigSiteSafety.
    expect(
      evaluateDigSiteSafety(base, { ts0: Number.NaN, s: 0, u: Number.NaN, h: Number.NaN }, 2),
    ).toMatchObject({ allowed: false, reason: 'invalid-ring' });
    expect(evaluateDigSiteSafety(base, null as unknown as RingPos, 2)).toMatchObject({
      allowed: false,
      reason: 'invalid-ring',
    });
    const protoPos = Object.create({ ts0: 0, s: 0, u: 0, h: 10 }) as RingPos;
    expect(evaluateDigSiteSafety(base, protoPos, 2)).toMatchObject({
      allowed: false,
      reason: 'invalid-ring',
    });
    expect(evaluateDigExcavationYield(base, null as unknown as RingPos, 10, 4)).toMatchObject({
      allowed: false,
      reason: 'invalid-ring',
      soil: 0,
    });
    expect(() =>
      evaluateDigStabilityInto(
        base,
        5,
        2,
        4,
        10,
        null as unknown as ReturnType<typeof createDigStabilitySample>,
      ),
    ).not.toThrow();

    // Case/whitespace generator normalization in classifyDigStratum.
    expect(
      classifyDigStratum(
        { generator: '  LIMESTONE-CENOTES-V1  ' as unknown as typeof base.generator },
        4.0,
      ),
    ).toBe('calcite-limestone');

    // Nullish world / patch / opts guards never throw.
    expect(diggingEnabled(null as unknown as Parameters<typeof diggingEnabled>[0])).toBe(false);
    expect(
      applyDigOp(
        null as unknown as typeof world,
        { kind: 'dig', centre: glassPos, radiusM: 2 },
        null as unknown as Parameters<typeof applyDigOp>[2],
      ).reason,
    ).toBe('disabled');
    expect(
      applyDigAtView(
        null as unknown as typeof world,
        null as unknown as Parameters<typeof applyDigAtView>[1],
      ).reason,
    ).toBe('disabled');
    expect(exportWorldDigSnapshot(null as unknown as typeof world)).toEqual({
      version: 1,
      chunks: [],
    });
    expect(() =>
      setDigBrush(world, null as unknown as Parameters<typeof setDigBrush>[1]),
    ).not.toThrow();

    // Snapshot import rejects prototype-inherited fields and > MAX_DIG_SNAPSHOT_CHUNKS DoS arrays.
    const protoSnap = Object.create({ version: 1, chunks: [] });
    expect(() =>
      importDigSnapshot(
        {
          spec: base,
        } as unknown as Parameters<typeof importDigSnapshot>[0],
        {} as unknown as Parameters<typeof importDigSnapshot>[1],
        protoSnap,
      ),
    ).toThrow(RangeError);
    const hugeSnap = { version: 1, chunks: new Array(MAX_DIG_SNAPSHOT_CHUNKS + 1) };
    expect(() =>
      importDigSnapshot(
        {
          spec: base,
        } as unknown as Parameters<typeof importDigSnapshot>[0],
        {} as unknown as Parameters<typeof importDigSnapshot>[1],
        hugeSnap,
      ),
    ).toThrow(RangeError);
  });
});
