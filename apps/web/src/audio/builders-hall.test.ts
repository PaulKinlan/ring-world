import type { ModelSite, RingPos, TileKey } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  type CaveEntrance,
  modelSitesFor,
  ringContext,
  stationsNear,
  type TransitStation,
} from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import {
  type BuildersHallQueries,
  computeBuildersHallResonance,
  createBuildersHallCache,
  createWorldgenBuildersHallQueries,
} from './builders-hall.ts';

function fakeStation(kind: TransitStation['kind'], pos: RingPos): TransitStation {
  return {
    id: `st-${kind}`,
    kind,
    nameSeed: 1,
    surfacePos: pos,
    vaultPos: { ...pos, h: pos.h - 28 },
    accessibleFromSurface: kind !== 'buried-undercroft',
    lineIds: [0],
  };
}

describe('builders-hall acoustic proximity probe (#1750)', () => {
  it('computes smooth metallic resonance near ruins, buried undercrofts, and starwell vaults, and stays 0 in vacuum', () => {
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const ruinSite: ModelSite = {
      modelKind: 'ruin',
      pos: { ts0: 0, s: 40, u: 0, h: 10 },
      yawRad: 0,
      scale: 1,
      seed: 11,
    };
    const propSite: ModelSite = {
      modelKind: 'prop',
      pos: { ts0: 0, s: 120, u: 0, h: 10 },
      yawRad: 0,
      scale: 1,
      seed: 12,
    };
    const vaultStation = fakeStation('buried-undercroft', { ts0: 0, s: 500, u: 0, h: 10 });
    const starwellEntrance: CaveEntrance = {
      id: 7,
      kind: 'starwell',
      theme: 'undercroft',
      pos: { ts0: 0, s: 900, u: 0, h: 10 },
      radiusM: 16,
      topHM: 10,
      bottomHM: -30,
      depthM: 40,
    };

    const tileCalls: TileKey[] = [];
    const queries: BuildersHallQueries = {
      modelSitesFor: (key) => {
        tileCalls.push(key);
        return key.ts === 0 && key.tu === 0 ? [ruinSite, propSite] : [];
      },
      stationsNear: (pos) => (Math.abs(pos.s - 500) < 200 ? [vaultStation] : []),
      caveEntrancesNear: (pos) => (Math.abs(pos.s - 900) < 180 ? [starwellEntrance] : []),
      sampleCave: (pos, groundH, out) => {
        if (Math.abs(pos.s - 1200) < 15 && groundH - pos.h > 5) {
          out.carveM = 4;
          out.kind = 'undercroft';
          out.theme = 'undercroft';
          out.skylightFactor = 0.05;
          return true;
        }
        return false;
      },
    };
    const cache = createBuildersHallCache();

    // Near ruin site -> high metallic hall resonance (>= 0.7), cached across stationary 10 Hz polls.
    const rAtRuin = computeBuildersHallResonance({
      spec,
      pos: { ts0: 0, s: 44, u: 0, h: 10 },
      queries,
      cache,
    });
    expect(rAtRuin).toBeGreaterThan(0.75);
    const callsAfterFirst = tileCalls.length;
    const rRepeat = computeBuildersHallResonance({
      spec,
      pos: { ts0: 0, s: 44, u: 0, h: 10 },
      queries,
      cache,
    });
    expect(rRepeat).toBeCloseTo(rAtRuin, 6);
    expect(tileCalls.length).toBe(callsAfterFirst);

    // Near prop-only site -> props do not trigger Builders' Hall resonance.
    expect(
      computeBuildersHallResonance({
        spec,
        pos: { ts0: 0, s: 120, u: 0, h: 10 },
        queries,
        cache,
      }),
    ).toBe(0);

    // Inside buried-undercroft transit vault -> maximum hall resonance (~1.0).
    expect(
      computeBuildersHallResonance({
        spec,
        pos: { ts0: 0, s: 500, u: 0, h: -18 },
        queries,
        cache,
      }),
    ).toBeCloseTo(1, 3);

    // Inside subterranean undercroft cave chamber -> strong resonance.
    expect(
      computeBuildersHallResonance({
        spec,
        pos: { ts0: 0, s: 1200, u: 0, h: -10 },
        groundH: 10,
        queries,
        cache,
      }),
    ).toBeGreaterThan(0.85);

    // Near starwell shaft -> smooth resonance.
    expect(
      computeBuildersHallResonance({
        spec,
        pos: { ts0: 0, s: 905, u: 0, h: 10 },
        queries,
        cache,
      }),
    ).toBeGreaterThan(0.65);

    // Strict 0 in vacuum (`density === 0` or `h >= airThicknessM`) even inside a hall.
    expect(
      computeBuildersHallResonance({
        spec,
        pos: { ts0: 0, s: 44, u: 0, h: 10 },
        airDensity: 0,
        queries,
        cache,
      }),
    ).toBe(0);
    expect(
      computeBuildersHallResonance({
        spec,
        pos: { ts0: 0, s: 44, u: 0, h: 35_000 },
        airThicknessM: 30_000,
        queries,
        cache,
      }),
    ).toBe(0);
  });

  it('wraps real @arcward/worldgen services cleanly and clears cache on ring swap within Rule-9 budget', async () => {
    const specA = { ...ringSpecFromName('amber-hollow').spec, condition: 'wrecked' as const };
    const specB = ringSpecFromName('pale-ash').spec;
    const spyModelSites = vi.fn(modelSitesFor);
    const spyStations = vi.fn(stationsNear);
    const queriesA = createWorldgenBuildersHallQueries(
      { ringContext, modelSitesFor: spyModelSites, stationsNear: spyStations },
      specA,
    );
    const cache = createBuildersHallCache();
    const pos = { ts0: 0, s: 10, u: 0, h: 12 };

    // Real budget <= 0.10 ms per 10 Hz poll (cached); Rule-9 10x ceiling = 1.0 ms.
    computeBuildersHallResonance({ spec: specA, pos, queries: queriesA, cache });
    const measured = await measureBudget(
      () => {
        for (let i = 0; i < 100; i++) {
          computeBuildersHallResonance({ spec: specA, pos, queries: queriesA, cache });
        }
      },
      { rounds: 4, warmups: 1, pauseMs: 10 },
    );
    const perCallMs = measured.normalisedMs / 100;
    console.info(
      `[web-builders-hall] computeBuildersHallResonance cached: ${perCallMs.toFixed(4)} ms/call (raw=${(measured.ms / 100).toFixed(4)} ms, factor=${measured.runnerFactor.toFixed(2)})`,
    );
    expect(perCallMs).toBeLessThan(1.0);

    // Switching RingSpec invalidates cached tile/station scan cleanly.
    const queriesB = createWorldgenBuildersHallQueries(
      { ringContext, modelSitesFor: spyModelSites, stationsNear: spyStations },
      specB,
    );
    const beforeSwapCalls = spyModelSites.mock.calls.length;
    computeBuildersHallResonance({ spec: specB, pos, queries: queriesB, cache });
    expect(spyModelSites.mock.calls.length).toBeGreaterThan(beforeSwapCalls);
  });

  it('guards extreme pos.ts0 tile wrap overflow, throwing query seams, and missing spec.atmosphere (#2074)', () => {
    const spec = ringSpecFromName('amber-hollow').spec;
    const seenTs: number[] = [];
    const r1 = computeBuildersHallResonance({
      spec,
      pos: { ts0: 1e308, s: 5, u: 0, h: 10 },
      groundH: 20,
      queries: {
        modelSitesFor: (k) => {
          seenTs.push(k.ts);
          throw new Error('transient tile error');
        },
        stationsNear: () => {
          throw new Error('transient station error');
        },
        caveEntrancesNear: () => {
          throw new Error('transient cave error');
        },
        sampleCave: () => {
          throw new Error('transient sample error');
        },
      },
    });
    expect(r1).toBe(0);
    expect(seenTs.length).toBeGreaterThan(0);
    expect(seenTs.every((ts) => Number.isFinite(ts))).toBe(true);

    // Nullish spec/atmosphere and array payloads return 0 without throwing.
    expect(
      computeBuildersHallResonance({
        spec: { ...spec, atmosphere: undefined } as unknown as typeof spec,
        pos: { ts0: 0, s: 0, u: 0, h: 10 },
      }),
    ).toBe(0);
    expect(
      computeBuildersHallResonance(
        [] as unknown as Parameters<typeof computeBuildersHallResonance>[0],
      ),
    ).toBe(0);
    expect(
      computeBuildersHallResonance({
        spec,
        pos: [0, 0, 0, 10] as unknown as { ts0: number; s: number; u: number; h: number },
        queries: [],
      } as unknown as Parameters<typeof computeBuildersHallResonance>[0]),
    ).toBe(0);
  });

  it("computes O'Neill cylinder axial end-cap dome & Option B glass-strip hull resonance while staying strict 0 in vacuum", () => {
    const openSpec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const cylSpec = {
      ...openSpec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
      circumferenceM: 24_576,
      widthM: 20_000,
    };

    // Mid-cylinder on Land Strip (sNorm = 0.08 -> phase 0.24 < 0.5, u = 0) with no structures -> 0.
    expect(
      computeBuildersHallResonance({
        spec: cylSpec,
        pos: { ts0: 0, s: 0.08 * cylSpec.circumferenceM, u: 0, h: 1.7 },
        groundH: 0,
      }),
    ).toBe(0);

    // Mid-cylinder on Option B Glass Strip (sNorm = 0.25 -> phase 0.75 >= 0.5) near floor -> glass hull resonance (~0.52), fading at altitude.
    const onGlassLow = computeBuildersHallResonance({
      spec: cylSpec,
      pos: { ts0: 0, s: 0.25 * cylSpec.circumferenceM, u: 0, h: 2 },
      groundH: 0,
    });
    const onGlassHigh = computeBuildersHallResonance({
      spec: cylSpec,
      pos: { ts0: 0, s: 0.25 * cylSpec.circumferenceM, u: 0, h: 65 },
      groundH: 0,
    });
    expect(onGlassLow).toBeCloseTo(0.52, 2);
    expect(onGlassHigh).toBe(0);

    // Approaching hemispherical axial end-cap bulkhead (|u| = 9,980 m of 10,000 m half-width) -> strong metallic dome resonance (~0.72).
    const nearEndCap = computeBuildersHallResonance({
      spec: cylSpec,
      pos: { ts0: 0, s: 0.08 * cylSpec.circumferenceM, u: 9_980, h: 12 },
      groundH: 0,
    });
    expect(nearEndCap).toBeCloseTo(0.72, 2);

    // Same coordinates on an open ring (`ends !== 'caps'`) do NOT trigger cylinder end-cap/glass resonance.
    expect(
      computeBuildersHallResonance({
        spec: { ...openSpec, circumferenceM: 24_576, widthM: 20_000 },
        pos: { ts0: 0, s: 0.25 * 24_576, u: 9_980, h: 2 },
        groundH: 0,
      }),
    ).toBe(0);

    // Strict 0 in vacuum (`airDensity: 0`) even at end-cap bulkhead and on glass strips.
    expect(
      computeBuildersHallResonance({
        spec: cylSpec,
        pos: { ts0: 0, s: 0.25 * cylSpec.circumferenceM, u: 9_980, h: 2 },
        airDensity: 0,
        groundH: 0,
      }),
    ).toBe(0);
  });
});
