// Tests for 26-generator sky-arch overview profiles, Option B 3L+3W dry glass-bay inland-water
// protection, and overview WASM ringKey-aliasing hardening (`packages/worldgen/src/overview/**`).
import { DEFAULT_WORLD_GENERATOR, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import {
  applyInlandWater,
  createOverviewInlandWater,
  createOverviewInlandWaterForSpec,
} from './inland-water.ts';
import {
  generateOverview,
  generateOverviewTs,
  overviewSize,
  overviewTexelCoords,
} from './overview.ts';
import {
  DEFAULT_OVERVIEW_OPTION_B_BAND_PAIRS,
  GENERATOR_OVERVIEW_PROFILES,
  hasCuratedOverviewProfile,
  isOverviewPhaseInOptionBWindow,
  isOverviewTexelInOptionBWindow,
  MAX_OVERVIEW_OPTION_B_PAIRS,
  OVERVIEW_PROFILE_GENERATORS,
  resolveOverviewOptionBBandPairs,
  resolveOverviewProfile,
  resolveOverviewProfileForSpec,
} from './profiles.ts';

function makeSpec(
  name: string,
  preset?: Parameters<typeof ringSpecFromName>[1],
  overrides: Partial<RingSpec> = {},
): RingSpec {
  const base = structuredClone(ringSpecFromName(name, preset).spec);
  return { ...base, ...overrides };
}

describe('overview 26-generator profiles, Option B dry glass bays & WASM ringKey-alias guard', () => {
  it('provides curated 26/26 overview profiles with prototype-key safety and 27+ fallback', () => {
    const registeredIds = listWorldGenerators().map((g) => g.id);
    expect(registeredIds.length).toBeGreaterThanOrEqual(26);
    expect(OVERVIEW_PROFILE_GENERATORS.length).toBe(registeredIds.length);
    for (const id of registeredIds) {
      expect(hasCuratedOverviewProfile(id), id).toBe(true);
      const p = resolveOverviewProfile(id);
      expect(p.generatorId).toBe(id);
      expect(p.archTitle.length).toBeGreaterThan(4);
      expect(p.dominantPaletteLabel.length).toBeGreaterThan(4);
      expect(p.inlandWaterVisibilityScale).toBeGreaterThanOrEqual(0);
      expect(p.inlandWaterVisibilityScale).toBeLessThanOrEqual(1.5);
      expect(p.canopyOverlayScale).toBeGreaterThanOrEqual(0);
      expect(p.canopyOverlayScale).toBeLessThanOrEqual(1.5);
    }

    expect(GENERATOR_OVERVIEW_PROFILES['oneill-banded-v1']?.hasTransparentWindowStrips).toBe(true);
    expect(GENERATOR_OVERVIEW_PROFILES['bioluminescent-fjords-v1']?.archTitle).toContain(
      'Bioluminescent',
    );
    expect(GENERATOR_OVERVIEW_PROFILES['redwood-calderas-v1']?.archTitle).toContain('Redwood');

    for (const bad of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      expect(hasCuratedOverviewProfile(bad), bad).toBe(false);
      const fallback = resolveOverviewProfile(bad);
      expect(fallback.generatorId).toBe(bad);
      expect(fallback.inlandWaterVisibilityScale).toBe(1.0);
    }

    expect(hasCuratedOverviewProfile('aurora-basin-v1')).toBe(false);
    const future = resolveOverviewProfile('aurora-basin-v1');
    expect(future.generatorId).toBe('aurora-basin-v1');
    expect(future.hasTransparentWindowStrips).toBe(false);

    expect(
      resolveOverviewProfileForSpec({ ends: 'caps', bands: 6, generator: undefined }).generatorId,
    ).toBe('oneill-banded-v1');
    expect(
      resolveOverviewProfileForSpec({ ends: 'caps', bands: 1, generator: undefined }).generatorId,
    ).toBe('oneill-habitat-v1');
    expect(
      resolveOverviewProfileForSpec({ ends: 'rim', bands: 6, generator: undefined }).generatorId,
    ).toBe(DEFAULT_WORLD_GENERATOR);
  });

  it('normalizes Option B 3L+3W band counts and overview texel window coordinates accurately', () => {
    expect(DEFAULT_OVERVIEW_OPTION_B_BAND_PAIRS).toBe(3);
    expect(resolveOverviewOptionBBandPairs(null)).toBe(0);
    expect(resolveOverviewOptionBBandPairs({ ends: 'rim', bands: 6 })).toBe(0);
    expect(resolveOverviewOptionBBandPairs({ ends: 'caps', bands: 1 })).toBe(0);
    expect(resolveOverviewOptionBBandPairs({ ends: 'caps', bands: 6 })).toBe(3);
    expect(resolveOverviewOptionBBandPairs({ ends: 'caps', bands: 3 })).toBe(3);
    expect(resolveOverviewOptionBBandPairs({ ends: 'caps', generator: 'oneill-banded-v1' })).toBe(
      3,
    );
    expect(
      resolveOverviewOptionBBandPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(3);

    expect(isOverviewPhaseInOptionBWindow(0.25)).toBe(false);
    expect(isOverviewPhaseInOptionBWindow(0.75)).toBe(true);
    expect(isOverviewPhaseInOptionBWindow(0.49, 0.02)).toBe(true);
    expect(isOverviewPhaseInOptionBWindow(Number.NaN)).toBe(false);

    const bandedSpec = { ends: 'caps' as const, bands: 6, generator: 'oneill-banded-v1' as const };
    const w = 120;
    // Strip pair 0: x in [0, 19] land (phase < 0.5), x in [20, 39] window (phase >= 0.5).
    expect(isOverviewTexelInOptionBWindow(bandedSpec, 10, w)).toBe(false);
    expect(isOverviewTexelInOptionBWindow(bandedSpec, 30, w)).toBe(true);
    // Strip pair 2 window: x in [100, 119].
    expect(isOverviewTexelInOptionBWindow(bandedSpec, 110, w)).toBe(true);
    // Open rings & Option A never flag Option B windows.
    expect(isOverviewTexelInOptionBWindow({ ends: 'rim', bands: 6 }, 30, w)).toBe(false);
    expect(
      isOverviewTexelInOptionBWindow(
        { ends: 'caps', bands: 1, generator: 'oneill-habitat-v1' },
        30,
        w,
      ),
    ).toBe(false);
  });

  it('keeps O-Neill Option B glass bays dry in applyInlandWater while stamping land strips', () => {
    const bandedSpec = makeSpec('ov-optb-water', presets.oneill, {
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });
    const ctx = ringContext(bandedSpec);
    const width = 120;
    const height = 16;

    const base = generateOverview(ctx, width, height);
    const beforeAlbedo = new Uint8Array(base.albedo);
    const inland = createOverviewInlandWater(ctx, width, height);
    const inlandFromSpec = createOverviewInlandWaterForSpec(bandedSpec, width, height);
    expect(inland.optionBBandPairs).toBe(3);
    expect(inlandFromSpec.optionBBandPairs).toBe(3);

    // Flood every texel in the inland-water accumulator above the coverage threshold.
    const fullArea = inland.texelS * inland.texelU;
    inland.coverM2.fill(fullArea);
    inland.levelM.fill(2.0);

    const changed = applyInlandWater(inland, base);
    expect(changed).toBe(true);

    let landStamped = 0;
    let windowChecked = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const o = idx * 4;
        if (isOverviewTexelInOptionBWindow(bandedSpec, x, width)) {
          windowChecked++;
          // Transparent Option B window bays must stay completely untouched (never stamped blue water).
          expect(inland.stamped[idx]).toBe(0);
          expect(base.albedo[o]).toBe(beforeAlbedo[o]);
          expect(base.albedo[o + 1]).toBe(beforeAlbedo[o + 1]);
          expect(base.albedo[o + 2]).toBe(beforeAlbedo[o + 2]);
          expect(base.albedo[o + 3]).toBe(0);
        } else if (inland.stamped[idx] === 1) {
          landStamped++;
        }
      }
    }
    expect(windowChecked).toBe(width * height * 0.5);
    expect(landStamped).toBeGreaterThan(0);
  });

  it('prevents stale WASM overview tables when two distinct RingContext instances alias ringKey', () => {
    const ctxA = ringContext(makeSpec('ov-alias-a', presets.small));
    const ctxBBase = ringContext(makeSpec('ov-alias-b', presets.small));
    const ctxAliased = { ...ctxBBase, ringKey: ctxA.ringKey };

    const outA = generateOverview(ctxA, 128, 16);
    const outAliased = generateOverview(ctxAliased, 128, 16);
    const outAliasedTs = generateOverviewTs(ctxAliased, 128, 16);

    expect(outAliased.heights).toEqual(outAliasedTs.heights);
    expect(outAliased.albedo).toEqual(outAliasedTs.albedo);
    // Confirm the two distinct worlds actually differ so the aliasing check is meaningful.
    let diff = 0;
    for (let i = 0; i < outA.heights.length; i++) {
      if (outA.heights[i] !== outAliased.heights[i]) diff++;
    }
    expect(diff).toBeGreaterThan(0);
  });

  it('meets Rule-9 <= 10x CPU budget for Option B texel & overview profile lookups', async () => {
    const bandedSpec = { ends: 'caps' as const, bands: 6, generator: 'oneill-banded-v1' as const };
    const budget = await measureBudget(
      () => {
        let hits = 0;
        for (let i = 0; i < 4000; i++) {
          const p = resolveOverviewProfile(
            OVERVIEW_PROFILE_GENERATORS[i % OVERVIEW_PROFILE_GENERATORS.length] as string,
          );
          if (
            isOverviewTexelInOptionBWindow(bandedSpec, i % 4096, 4096) &&
            p.archTitle.length > 0
          ) {
            hits++;
          }
        }
        return hits;
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    console.log(
      `[overview-profiles] 4000 lookups: ${budget.normalisedMs.toFixed(3)} ms (runner=${budget.runnerFactor.toFixed(2)})`,
    );
    // Real budget: <= 2.0 ms for 4,000 profile + Option B texel checks; Rule-9 CI guard 10x (20 ms).
    expect(budget.normalisedMs).toBeLessThan(20);
  });

  it('normalizes mixed-case generator ids, rejects array specs/contexts, and stays finite on extreme texel widths', () => {
    expect(MAX_OVERVIEW_OPTION_B_PAIRS).toBe(12);
    expect(hasCuratedOverviewProfile('  ALPINE-FJORD-V1  ')).toBe(true);
    expect(resolveOverviewProfile('  ALPINE-FJORD-V1  ').generatorId).toBe('alpine-fjord-v1');
    expect(
      resolveOverviewOptionBBandPairs({ ends: 'caps', generator: '  ONEILL-BANDED-V1 ' }),
    ).toBe(3);
    expect(resolveOverviewOptionBBandPairs({ ends: 'caps', bands: 1e9 })).toBe(
      MAX_OVERVIEW_OPTION_B_PAIRS,
    );
    expect(resolveOverviewOptionBBandPairs([] as unknown as RingSpec)).toBe(0);
    expect(resolveOverviewProfileForSpec([] as unknown as RingSpec).generatorId).toBe(
      DEFAULT_WORLD_GENERATOR,
    );

    const bandedSpec = { ends: 'caps' as const, bands: 6, generator: 'oneill-banded-v1' as const };
    expect(isOverviewTexelInOptionBWindow(bandedSpec, 1e308, 120)).toBeTypeOf('boolean');
    expect(isOverviewTexelInOptionBWindow(bandedSpec, 10, Number.MIN_VALUE)).toBe(false);
    expect(isOverviewTexelInOptionBWindow([] as unknown as RingSpec, 30, 120)).toBe(false);

    expect(() => overviewSize([] as unknown as RingSpec)).toThrow(RangeError);
    expect(() => overviewTexelCoords(1e308, 0, Number.MIN_VALUE, 16)).toThrow(RangeError);
    expect(() => generateOverview([] as unknown as ReturnType<typeof ringContext>, 32, 8)).toThrow(
      RangeError,
    );
    const badCtx = {
      ...ringContext(makeSpec('ov-bad-spec', presets.small)),
      spec: [] as unknown as RingSpec,
    };
    expect(() => generateOverview(badCtx, 32, 8)).toThrow(RangeError);
  });
});
