// Tests for O'Neill Option B glass-strip + seam-margin landmark exclusion, pluggable generator
// terrain dispatch, and tailored non-`'ring-v1'` feature profiles (`packages/worldgen/src/features/`).
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import { heightAt, materialAt } from '../terrain/layers.ts';
import { makeNormPos, posToAbsS, probeStandableAbs } from './probe.ts';
import {
  FEATURE_ONEILL_SEAM_MARGIN_PHASE,
  getGeneratorFeatureProfile,
  isFeatureInOneillOptionBWindow,
  isFeaturePhaseInOptionBWindow,
  isFeaturePosInOneillOptionBWindow,
  isFeatureSpanEntirelyInOptionBWindow,
  listGeneratorFeatureProfiles,
  MAX_FEATURE_OPTION_B_PAIRS,
  resolveFeatureOptionBBandPairs,
  resolveFeatureProfileForSpec,
  wrapFeatureAbsS,
} from './profiles.ts';
import { sectorFeatures } from './sector.ts';
import { featuresNear } from './walking.ts';

function centralSlope(
  ctx: ReturnType<typeof ringContext>,
  ts0: number,
  s: number,
  u: number,
): number {
  const dhds = (heightAt(ctx, ts0, s + 0.5, u) - heightAt(ctx, ts0, s - 0.5, u)) * 1.0;
  const dhdu = (heightAt(ctx, ts0, s, u + 0.5) - heightAt(ctx, ts0, s, u - 0.5)) * 1.0;
  return Math.sqrt(dhds * dhds + dhdu * dhdu);
}

describe("O'Neill Option B landmark & POI glass-strip exclusion", () => {
  it('normalizes even 6 and odd 3 Option B bands to 3L+3W pairs and ignores open/Option A rings', () => {
    const openRing = ringSpecFromName('feat-open', presets.small).spec;
    expect(resolveFeatureOptionBBandPairs(openRing)).toBe(0);
    expect(resolveFeatureOptionBBandPairs({ ...openRing, bands: 6 })).toBe(0);
    expect(isFeatureInOneillOptionBWindow(openRing, openRing.circumferenceM * 0.25)).toBe(false);

    const optA = ringSpecFromName('feat-opt-a', cylinderPresets.islandThree).spec;
    expect(resolveFeatureOptionBBandPairs(optA)).toBe(0);
    expect(isFeatureInOneillOptionBWindow(optA, optA.circumferenceM * 0.25)).toBe(false);

    const optBEven = ringSpecFromName('feat-opt-b-6', cylinderPresets.islandThreeBanded).spec;
    expect(resolveFeatureOptionBBandPairs(optBEven)).toBe(3);

    const optBOdd = { ...optBEven, bands: 3 };
    expect(resolveFeatureOptionBBandPairs(optBOdd)).toBe(3);

    const optBDefaultGen = { ...optBEven, bands: undefined, generator: 'oneill-banded-v1' };
    expect(resolveFeatureOptionBBandPairs(optBDefaultGen)).toBe(3);

    // Multi-tile RingPos Option B helper wraps cleanly across circumferenceM.
    const C = optBEven.circumferenceM;
    const winPosTs0 = Math.floor(((0.75 / 3) * C) / TILE_BASE_M);
    const winPosS = (0.75 / 3) * C - winPosTs0 * TILE_BASE_M;
    const landPosTs0 = Math.floor(((0.25 / 3) * C) / TILE_BASE_M);
    const landPosS = (0.25 / 3) * C - landPosTs0 * TILE_BASE_M;
    expect(isFeaturePosInOneillOptionBWindow(optBEven, { ts0: landPosTs0, s: landPosS })).toBe(
      false,
    );
    expect(isFeaturePosInOneillOptionBWindow(optBEven, { ts0: winPosTs0, s: winPosS })).toBe(true);
    expect(
      isFeaturePosInOneillOptionBWindow(optBOdd, {
        ts0: winPosTs0 + Math.round(C / TILE_BASE_M),
        s: winPosS,
      }),
    ).toBe(true);
    expect(isFeaturePosInOneillOptionBWindow(openRing, { ts0: winPosTs0, s: winPosS })).toBe(false);
    expect(isFeaturePosInOneillOptionBWindow(optBEven, null)).toBe(true);
    for (let k = 0; k < 3; k++) {
      const landCenter = ((k + 0.25) / 3) * C;
      const winCenter = ((k + 0.75) / 3) * C;
      const seamLeft = ((k + 0.01) / 3) * C;
      const seamRight = ((k + 0.49) / 3) * C;
      expect(isFeatureInOneillOptionBWindow(optBEven, landCenter)).toBe(false);
      expect(isFeatureInOneillOptionBWindow(optBOdd, landCenter)).toBe(false);
      expect(isFeatureInOneillOptionBWindow(optBEven, winCenter)).toBe(true);
      expect(isFeatureInOneillOptionBWindow(optBOdd, winCenter)).toBe(true);
      expect(isFeatureInOneillOptionBWindow(optBEven, seamLeft)).toBe(true);
      expect(isFeatureInOneillOptionBWindow(optBEven, seamRight)).toBe(true);
    }

    expect(isFeatureInOneillOptionBWindow(optBEven, Number.NaN)).toBe(true);
    expect(isFeaturePhaseInOptionBWindow(0.25, 0)).toBe(false);

    // Conservative O(1) span detection on Island Three (C = 20,480 m, 256 m walking cell):
    expect(isFeatureSpanEntirelyInOptionBWindow(C * 0.24, C * 0.24 + 256, C, 3)).toBe(true);
    expect(isFeatureSpanEntirelyInOptionBWindow(C * 0.08, C * 0.08 + 256, C, 3)).toBe(false);
    expect(isFeatureSpanEntirelyInOptionBWindow(C * 0.15, C * 0.15 + 256, C, 3)).toBe(false);
    expect(isFeatureSpanEntirelyInOptionBWindow(0, C * 0.5, C, 3)).toBe(false);
  });

  it('never places sectorFeatures or featuresNear on glass bays or seam margins for ANY generator on Option B', () => {
    const baseOptB = ringSpecFromName('optb-feat-base', cylinderPresets.islandThreeBanded).spec;
    for (const [label, spec] of [
      ['oneill-banded-v1 (even 6)', baseOptB],
      ['oneill-banded-v1 (odd 3)', { ...baseOptB, bands: 3 }],
      ['ring-v1 on Option B (even 6)', { ...baseOptB, generator: 'ring-v1' }],
      [
        'limestone-cenotes-v1 on Option B (odd 3)',
        { ...baseOptB, bands: 3, generator: 'limestone-cenotes-v1' },
      ],
    ] as const) {
      const ctx = ringContext(spec);
      const C = spec.circumferenceM;

      // Sector features on sector (0, 0) must all sit on dry standable Land Strips.
      const sec = sectorFeatures(ctx, 0, 0);
      expect(sec.features.length, `${label} should discover land-strip features`).toBeGreaterThan(
        0,
      );
      for (const f of sec.features) {
        const absS = posToAbsS(f.pos);
        expect(
          isFeatureInOneillOptionBWindow(spec, absS, FEATURE_ONEILL_SEAM_MARGIN_PHASE),
          `${label} sector feature ${f.id} (${f.kind}) must not lie in Option B window or seam`,
        ).toBe(false);
        const exactH = heightAt(ctx, f.pos.ts0, f.pos.s, f.pos.u);
        expect(Math.abs(f.pos.h - exactH), `${label} height grounding`).toBeLessThan(1e-6);
        expect(f.pos.h).toBeGreaterThan(ctx.waterLevelM);
        expect(centralSlope(ctx, f.pos.ts0, f.pos.s, f.pos.u)).toBeLessThanOrEqual(1.0);
        const mat = materialAt(ctx, f.pos.ts0, f.pos.s, f.pos.u);
        expect(mat).not.toBe(ctx.materialIds.water);
        expect(mat).not.toBe(ctx.materialIds.foundation);
      }

      // Direct probeStandableAbs inside glass bays and mullion seam margins must return null.
      for (const phaseProbe of [0.01, 0.485, 0.55, 0.75, 0.98]) {
        const absS = (phaseProbe / 3) * C;
        expect(probeStandableAbs(ctx, absS, 0), `${label} phase=${phaseProbe}`).toBeNull();
      }

      // featuresNear centered inside glass window strip 0 (phase = 0.75, radius 600 m) returns 0 features.
      const winPos = makeNormPos(ctx, (0.75 / 3) * C, 0, 0);
      const nearWin = featuresNear(ctx, winPos, 600);
      expect(nearWin.length, `${label} glass-bay featuresNear must be empty`).toBe(0);

      // featuresNear centered inside land strip 0 (phase = 0.25, radius 1,200 m) finds only valid land features.
      const landPos = makeNormPos(ctx, (0.25 / 3) * C, 0, 0);
      const nearLand = featuresNear(ctx, landPos, 1200);
      expect(nearLand.length, `${label} land-strip featuresNear should find POIs`).toBeGreaterThan(
        0,
      );
      for (const f of nearLand) {
        const absS = posToAbsS(f.pos);
        expect(isFeatureInOneillOptionBWindow(spec, absS, FEATURE_ONEILL_SEAM_MARGIN_PHASE)).toBe(
          false,
        );
        expect(Math.abs(f.pos.h - heightAt(ctx, f.pos.ts0, f.pos.s, f.pos.u))).toBeLessThan(1e-6);
      }
    }
  });
});

describe('pluggable world generator feature grounding & tailored landform profiles', () => {
  it('bypasses ring-v1 cleanly and registers tailored profiles across ALL 25 non-ring-v1 live generators (26/26)', () => {
    expect(getGeneratorFeatureProfile('ring-v1')).toBeNull();
    expect(getGeneratorFeatureProfile(undefined)).toBeNull();
    expect(getGeneratorFeatureProfile('')).toBeNull();
    expect(getGeneratorFeatureProfile('nonexistent-gen-v99')).toBeNull();

    // resolveFeatureProfileForSpec infers O'Neill cylinder profiles while bypassing open ring-v1.
    const openRing = ringSpecFromName('feat-spec-open', presets.small).spec;
    expect(resolveFeatureProfileForSpec(openRing)).toBeNull();
    expect(resolveFeatureProfileForSpec({ ...openRing, generator: undefined })).toBeNull();
    const optACyl = {
      ...ringSpecFromName('feat-spec-opta', cylinderPresets.islandThree).spec,
      generator: undefined,
    };
    expect(resolveFeatureProfileForSpec(optACyl)?.id).toBe('oneill-habitat-v1');
    const optBCyl = {
      ...ringSpecFromName('feat-spec-optb', cylinderPresets.islandThreeBanded).spec,
      generator: undefined,
    };
    expect(resolveFeatureProfileForSpec(optBCyl)?.id).toBe('oneill-banded-v1');

    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(26);
    const list = listGeneratorFeatureProfiles();
    expect(list.length).toBeGreaterThanOrEqual(25);

    // Every single registered non-'ring-v1' live generator has a tailored feature profile!
    for (const gen of live) {
      if (gen.id === 'ring-v1') continue;
      const profile = getGeneratorFeatureProfile(gen.id);
      expect(profile, `missing feature profile for live generator ${gen.id}`).not.toBeNull();
      if (!profile) continue;
      expect(profile.shoreMaxHeightM).toBeGreaterThanOrEqual(120);
      expect(profile.shoreMaxHeightM).toBeLessThanOrEqual(350);
      for (const bias of Object.values(profile.kindBias)) {
        expect(bias).toBeGreaterThanOrEqual(-0.2);
        expect(bias).toBeLessThanOrEqual(0.2);
      }
    }

    // Signature biome emphasis sanity (incl. #3540 25th & 26th generators):
    expect(
      getGeneratorFeatureProfile('bioluminescent-fjords-v1')?.kindBias.shore,
    ).toBeGreaterThanOrEqual(0.1);
    expect(
      getGeneratorFeatureProfile('redwood-calderas-v1')?.kindBias.basin,
    ).toBeGreaterThanOrEqual(0.1);
    expect(getGeneratorFeatureProfile('sea-stacks-v1')?.kindBias.shore).toBeGreaterThanOrEqual(0.1);
    expect(getGeneratorFeatureProfile('mangrove-deltas-v1')?.kindBias.shore).toBeGreaterThanOrEqual(
      0.1,
    );
    expect(
      getGeneratorFeatureProfile('badlands-hoodoos-v1')?.kindBias.canyon,
    ).toBeGreaterThanOrEqual(0.1);
    expect(
      getGeneratorFeatureProfile('obsidian-steppes-v1')?.kindBias.ridge,
    ).toBeGreaterThanOrEqual(0.1);
    expect(getGeneratorFeatureProfile('fist-of-god-v1')?.kindBias.peak).toBeGreaterThanOrEqual(0.1);
  });

  it('grounds every sectorFeatures & featuresNear landmark bit-exact on newest live pluggable generators', () => {
    expect(listWorldGenerators().length).toBeGreaterThanOrEqual(26);
    for (const generatorId of [
      'bioluminescent-fjords-v1',
      'redwood-calderas-v1',
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
      'sea-stacks-v1',
      'limestone-cenotes-v1',
      'badlands-hoodoos-v1',
      'glacial-lagoons-v1',
    ]) {
      const spec = ringSpecFromName('plug-feat-ground', {
        ...presets.small,
        generator: generatorId,
      }).spec;
      const ctx = ringContext(spec);

      const sec = sectorFeatures(ctx, 0, 0);
      expect(
        sec.features.length,
        `${generatorId} sector (0,0) should produce landmarks`,
      ).toBeGreaterThan(0);

      for (const f of sec.features) {
        expect(f.kind, `${generatorId} should not emit ghost ring-v1 waterfalls`).not.toBe(
          'waterfall',
        );
        const exactH = heightAt(ctx, f.pos.ts0, f.pos.s, f.pos.u);
        expect(
          Math.abs(f.pos.h - exactH),
          `${generatorId} sector feature ${f.id} (${f.kind}) must sit exact on active generator terrain`,
        ).toBeLessThan(1e-6);
        expect(f.pos.h).toBeGreaterThan(ctx.waterLevelM);
        expect(centralSlope(ctx, f.pos.ts0, f.pos.s, f.pos.u)).toBeLessThanOrEqual(1.0);
        const mat = materialAt(ctx, f.pos.ts0, f.pos.s, f.pos.u);
        expect(mat).not.toBe(ctx.materialIds.water);
        expect(mat).not.toBe(ctx.materialIds.foundation);
      }

      // Probe walking-scale featuresNear around the first sector landmark.
      const anchor = sec.features[0];
      expect(anchor).toBeDefined();
      if (!anchor) continue;
      const nearby = featuresNear(ctx, anchor.pos, 900);
      expect(nearby.length, `${generatorId} featuresNear around anchor`).toBeGreaterThan(0);
      for (const f of nearby) {
        expect(f.kind).not.toBe('waterfall');
        const exactH = heightAt(ctx, f.pos.ts0, f.pos.s, f.pos.u);
        expect(Math.abs(f.pos.h - exactH)).toBeLessThan(1e-6);
        expect(f.pos.h).toBeGreaterThan(ctx.waterLevelM);
        expect(f.pos.s).toBeGreaterThanOrEqual(0);
        expect(f.pos.s).toBeLessThan(TILE_BASE_M);
      }
    }
  });

  it('meets Rule-9 budget for zero-alloc Option B checks and O(1) glass-strip walking-cell skip', async () => {
    const spec = ringSpecFromName('optb-feat-perf', cylinderPresets.islandThreeBanded).spec;
    const ctx = ringContext(spec);
    const winPos = makeNormPos(ctx, (0.75 / 3) * spec.circumferenceM, 0, 0);

    // Real budget: < 0.5 ms for 4,096 Option B checks (fail at 10x = 5.0 ms).
    let hits = 0;
    const checkM = await measureBudget(() => {
      for (let i = 0; i < 4096; i++) {
        if (isFeaturePhaseInOptionBWindow(i / 4096, 3)) hits++;
      }
    });
    expect(hits).toBeGreaterThan(2000);
    expect(checkM.normalisedMs).toBeLessThan(5.0);

    // Warm sector cache once, then measure cached O(1) glass-strip featuresNear.
    expect(featuresNear(ctx, winPos, 500)).toHaveLength(0);
    // Real budget: < 0.2 ms per glass-strip featuresNear query (fail at 10x = 2.0 ms).
    const nearM = await measureBudget(() => {
      for (let i = 0; i < 50; i++) {
        if (featuresNear(ctx, winPos, 500).length !== 0) {
          throw new Error('expected empty glass strip');
        }
      }
    });
    const perCallMs = nearM.normalisedMs / 50;
    console.log(
      `[worldgen-features-profiles] optionB(4096)=${checkM.normalisedMs.toFixed(4)}ms (factor=${checkM.runnerFactor.toFixed(2)}), glassFeaturesNear=${perCallMs.toFixed(4)}ms/call`,
    );
    expect(perCallMs).toBeLessThan(2.0);
  });

  it('blocks prototype-key leaks, guards non-finite bandPairs, wraps extreme ts0 = 1e305 safely, and rejects array inputs', () => {
    for (const bad of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      expect(getGeneratorFeatureProfile(bad)).toBeNull();
    }
    expect(getGeneratorFeatureProfile('  BIOLUMINESCENT-FJORDS-V1  ')?.id).toBe(
      'bioluminescent-fjords-v1',
    );
    expect(resolveFeatureProfileForSpec([] as unknown as RingSpec)).toBeNull();

    expect(MAX_FEATURE_OPTION_B_PAIRS).toBe(12);
    expect(resolveFeatureOptionBBandPairs({ ends: 'caps', bands: 1e12 })).toBe(
      MAX_FEATURE_OPTION_B_PAIRS,
    );
    expect(
      resolveFeatureOptionBBandPairs({ ends: 'caps', generator: '  ONEILL-BANDED-V1  ' }),
    ).toBe(3);
    expect(resolveFeatureOptionBBandPairs([] as unknown as RingSpec)).toBe(0);
    expect(isFeaturePhaseInOptionBWindow(0.75, Number.NaN)).toBe(false);
    expect(isFeatureSpanEntirelyInOptionBWindow(0, 100, 20_480, Number.POSITIVE_INFINITY)).toBe(
      false,
    );

    const spec = ringSpecFromName('feat-extreme-ts0', cylinderPresets.islandThreeBanded).spec;
    const C = spec.circumferenceM;
    const wrapped = wrapFeatureAbsS(1e305, 8, C);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(C);
    expect(Object.is(wrapFeatureAbsS(0, -0, C), 0)).toBe(true);
    expect(isFeaturePosInOneillOptionBWindow(spec, { ts0: 1e305, s: C / 12 - wrapped + 8 })).toBe(
      false,
    );
    expect(
      isFeaturePosInOneillOptionBWindow(spec, { ts0: 1e305, s: (3 * C) / 12 - wrapped + 8 }),
    ).toBe(true);
    expect(isFeaturePosInOneillOptionBWindow(spec, [] as unknown as RingPos)).toBe(true);
  });
});
