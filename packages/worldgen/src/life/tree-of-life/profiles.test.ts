// Tests for 26-generator curated evolutionary biosphere profiles & multi-tile O'Neill Option B
// 3L+3W habitat-strip helpers (`packages/worldgen/src/life/tree-of-life/**`).
import { DEFAULT_WORLD_GENERATOR, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { listWorldGenerators } from '../../generators/registry.ts';
import { generateTreeOfLife } from './assemblage.ts';
import {
  BIOSPHERE_PROFILE_GENERATORS,
  DEFAULT_BIOSPHERE_OPTION_B_BAND_PAIRS,
  GENERATOR_BIOSPHERE_PROFILES,
  hasCuratedBiosphereProfile,
  isBiospherePosInOneillOptionBWindow,
  resolveBiosphereOptionBBandPairs,
  resolveBiosphereProfile,
  resolveBiosphereProfileForSpec,
} from './profiles.ts';

function makeSpec(
  name: string,
  preset?: Parameters<typeof ringSpecFromName>[1],
  overrides: Partial<RingSpec> = {},
): RingSpec {
  const base = structuredClone(ringSpecFromName(name, preset).spec);
  return { ...base, ...overrides };
}

describe('tree-of-life 26-generator biosphere profiles & Option B habitat strips', () => {
  it('provides curated 26/26 biosphere profiles with prototype-key safety and 27+ fallback', () => {
    const registeredIds = listWorldGenerators().map((g) => g.id);
    expect(registeredIds.length).toBeGreaterThanOrEqual(26);
    expect(BIOSPHERE_PROFILE_GENERATORS.length).toBe(registeredIds.length);
    for (const id of registeredIds) {
      expect(hasCuratedBiosphereProfile(id), id).toBe(true);
      const p = resolveBiosphereProfile(id);
      expect(p.generatorId).toBe(id);
      expect(p.biosphereArchetype.length).toBeGreaterThan(4);
      expect(p.dominantFloraForm.length).toBeGreaterThan(4);
      expect(p.dominantFaunaGuild.length).toBeGreaterThan(4);
      expect(p.terrestrialDiversityScale).toBeGreaterThanOrEqual(0.4);
      expect(p.terrestrialDiversityScale).toBeLessThanOrEqual(1.5);
      expect(p.aquaticCladeWeight).toBeGreaterThanOrEqual(0);
      expect(p.aquaticCladeWeight).toBeLessThanOrEqual(1.6);
      expect(p.wallCladeWeight).toBeGreaterThanOrEqual(0.2);
      expect(p.wallCladeWeight).toBeLessThanOrEqual(1.6);
    }

    expect(GENERATOR_BIOSPHERE_PROFILES['oneill-banded-v1']?.hasSegmentedHabitatStrips).toBe(true);
    expect(GENERATOR_BIOSPHERE_PROFILES['bioluminescent-fjords-v1']?.biosphereArchetype).toContain(
      'Fjord',
    );
    expect(GENERATOR_BIOSPHERE_PROFILES['redwood-calderas-v1']?.dominantFloraForm).toContain(
      'Redwood',
    );

    for (const bad of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      expect(hasCuratedBiosphereProfile(bad), bad).toBe(false);
      const fallback = resolveBiosphereProfile(bad);
      expect(fallback.generatorId).toBe(bad);
      expect(fallback.terrestrialDiversityScale).toBe(1.0);
    }

    expect(hasCuratedBiosphereProfile('crystal-arch-v1')).toBe(false);
    const future = resolveBiosphereProfile('crystal-arch-v1');
    expect(future.generatorId).toBe('crystal-arch-v1');
    expect(future.hasSegmentedHabitatStrips).toBe(false);

    expect(
      resolveBiosphereProfileForSpec({ ends: 'caps', bands: 6, generator: undefined }).generatorId,
    ).toBe('oneill-banded-v1');
    expect(
      resolveBiosphereProfileForSpec({ ends: 'caps', bands: 1, generator: undefined }).generatorId,
    ).toBe('oneill-habitat-v1');
    expect(
      resolveBiosphereProfileForSpec({ ends: 'rim', bands: 6, generator: undefined }).generatorId,
    ).toBe(DEFAULT_WORLD_GENERATOR);
  });

  it('normalizes Option B 3L+3W habitat strips and multi-tile window checks cleanly', () => {
    expect(DEFAULT_BIOSPHERE_OPTION_B_BAND_PAIRS).toBe(3);
    expect(resolveBiosphereOptionBBandPairs(null)).toBe(0);
    expect(resolveBiosphereOptionBBandPairs({ ends: 'rim', bands: 6 })).toBe(0);
    expect(resolveBiosphereOptionBBandPairs({ ends: 'caps', bands: 1 })).toBe(0);
    expect(resolveBiosphereOptionBBandPairs({ ends: 'caps', bands: 6 })).toBe(3);
    expect(resolveBiosphereOptionBBandPairs({ ends: 'caps', bands: 3 })).toBe(3);
    expect(resolveBiosphereOptionBBandPairs({ ends: 'caps', generator: 'oneill-banded-v1' })).toBe(
      3,
    );
    expect(
      resolveBiosphereOptionBBandPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(3);

    const bandedSpec = makeSpec('tol-optb', presets.oneill, {
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });
    const c = bandedSpec.circumferenceM;

    const landAbsS = (0.25 / 3) * c;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    const landS = landAbsS - landTs0 * TILE_BASE_M;
    expect(isBiospherePosInOneillOptionBWindow(bandedSpec, { ts0: landTs0, s: landS })).toBe(false);

    const winAbsS = (1.75 / 3) * c;
    const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
    const winS = winAbsS - winTs0 * TILE_BASE_M;
    expect(winTs0).toBeGreaterThan(0);
    expect(isBiospherePosInOneillOptionBWindow(bandedSpec, { ts0: winTs0, s: winS })).toBe(true);

    // Generating a full TreeOfLife for Option B & latest generators remains deterministic.
    const treeA = generateTreeOfLife(bandedSpec);
    const treeB = generateTreeOfLife(bandedSpec);
    expect(treeA.species.length).toBe(treeB.species.length);
    expect(treeA.lineages.length).toBeGreaterThanOrEqual(6);
  });

  it('meets Rule-9 <= 10x CPU budget for 4,000 biosphere profile & Option B checks', async () => {
    const bandedSpec = makeSpec('tol-budget', presets.oneill, {
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });
    const budget = await measureBudget(
      () => {
        let hits = 0;
        for (let i = 0; i < 4000; i++) {
          const p = resolveBiosphereProfile(
            BIOSPHERE_PROFILE_GENERATORS[i % BIOSPHERE_PROFILE_GENERATORS.length] as string,
          );
          if (
            isBiospherePosInOneillOptionBWindow(bandedSpec, { ts0: i % 200, s: (i * 5) % 64 }) &&
            p.terrestrialDiversityScale > 0
          ) {
            hits++;
          }
        }
        return hits;
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    console.log(
      `[tree-of-life-profiles] 4000 lookups: ${budget.normalisedMs.toFixed(3)} ms (runner=${budget.runnerFactor.toFixed(2)})`,
    );
    // Real budget: <= 2.0 ms for 4,000 lookups; Rule-9 CI guard 10x (20 ms).
    expect(budget.normalisedMs).toBeLessThan(20);
  });
});
