// Tests for O'Neill Option B glass-strip lore exclusion, Land-Strip snapping, 26/26 curated
// generator lore profiles, and pluggable generator grounding (`packages/worldgen/src/lore/`).
import { type Feature, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import { heightAt, materialAt } from '../terrain/layers.ts';
import { generateRingHistory } from './history.ts';
import { generateSiteInscription } from './inscriptions.ts';
import {
  groundLoreSitePos,
  isLorePhaseInOptionBWindow,
  isLorePosInOneillOptionBWindow,
  isLoreRingPosInOneillOptionBWindow,
  LORE_ONEILL_SEAM_MARGIN_PHASE,
  MAX_LORE_OPTION_B_PAIRS,
  resolveLoreOptionBBandPairs,
  snapLoreAbsSToOneillLandStrip,
  wrapLoreAbsS,
} from './option-b.ts';
import {
  hasCuratedLoreProfile,
  listGeneratorLoreProfiles,
  resolveGeneratorLoreProfile,
  resolveLoreProfileForSpec,
} from './profiles.ts';
import { BUILDER_STYLE_FAMILIES, LORE_CONCEPT_IDS } from './types.ts';

describe("O'Neill Option B lore glass-strip exclusion & Land-Strip grounding", () => {
  it('normalizes even 6 and odd 3 Option B bands to 3L+3W pairs and snaps glass sites onto nearest Land Strip', () => {
    const openRing = ringSpecFromName('lore-open', presets.small).spec;
    expect(resolveLoreOptionBBandPairs(openRing)).toBe(0);
    expect(resolveLoreOptionBBandPairs({ ...openRing, bands: 6 })).toBe(0);
    expect(isLorePosInOneillOptionBWindow(openRing, openRing.circumferenceM * 0.25)).toBe(false);

    const optA = ringSpecFromName('lore-opt-a', cylinderPresets.islandThree).spec;
    expect(resolveLoreOptionBBandPairs(optA)).toBe(0);
    expect(isLorePosInOneillOptionBWindow(optA, optA.circumferenceM * 0.25)).toBe(false);

    const optBEven = ringSpecFromName('lore-opt-b-6', cylinderPresets.islandThreeBanded).spec;
    expect(resolveLoreOptionBBandPairs(optBEven)).toBe(3);

    const optBOdd = { ...optBEven, bands: 3 };
    expect(resolveLoreOptionBBandPairs(optBOdd)).toBe(3);

    const optBDefault = { ...optBEven, bands: undefined, generator: 'oneill-banded-v1' };
    expect(resolveLoreOptionBBandPairs(optBDefault)).toBe(3);

    const C = optBEven.circumferenceM;
    for (let k = 0; k < 3; k++) {
      const landCenter = ((k + 0.25) / 3) * C;
      expect(isLorePosInOneillOptionBWindow(optBEven, landCenter)).toBe(false);
      expect(snapLoreAbsSToOneillLandStrip(optBEven, landCenter)).toBe(landCenter);

      for (const badPhase of [0.01, 0.485, 0.6, 0.75, 0.92]) {
        const badS = ((k + badPhase) / 3) * C;
        expect(isLorePosInOneillOptionBWindow(optBEven, badS)).toBe(true);
        expect(isLorePosInOneillOptionBWindow(optBOdd, badS)).toBe(true);
        const snapped = snapLoreAbsSToOneillLandStrip(optBEven, badS);
        expect(
          isLorePosInOneillOptionBWindow(optBEven, snapped, LORE_ONEILL_SEAM_MARGIN_PHASE),
        ).toBe(false);
        expect(snapLoreAbsSToOneillLandStrip(optBOdd, badS)).toBe(snapped);
      }
    }

    expect(isLorePosInOneillOptionBWindow(optBEven, Number.NaN)).toBe(true);
    expect(isLorePhaseInOptionBWindow(0.25, 0)).toBe(false);

    // Multi-tile RingPos helper wraps cleanly around circumferenceM.
    const winAbs = (0.75 / 3) * C;
    const winTs0 = Math.floor(winAbs / TILE_BASE_M);
    const winS = winAbs - winTs0 * TILE_BASE_M;
    const landAbs = (0.25 / 3) * C;
    const landTs0 = Math.floor(landAbs / TILE_BASE_M);
    const landS = landAbs - landTs0 * TILE_BASE_M;
    expect(isLoreRingPosInOneillOptionBWindow(optBEven, { ts0: landTs0, s: landS })).toBe(false);
    expect(isLoreRingPosInOneillOptionBWindow(optBEven, { ts0: winTs0, s: winS })).toBe(true);
    expect(
      isLoreRingPosInOneillOptionBWindow(optBOdd, {
        ts0: winTs0 + Math.round(C / TILE_BASE_M),
        s: winS,
      }),
    ).toBe(true);
    expect(isLoreRingPosInOneillOptionBWindow(openRing, { ts0: winTs0, s: winS })).toBe(false);
    expect(isLoreRingPosInOneillOptionBWindow(optBEven, null)).toBe(true);
  });

  it('snaps inscriptions off glass bays & ignores glass-bay landmarks for ANY generator on Option B', () => {
    expect(listWorldGenerators().length).toBeGreaterThanOrEqual(26);
    const baseOptB = ringSpecFromName('lore-optb-base', cylinderPresets.islandThreeBanded).spec;

    for (const [label, spec] of [
      ['oneill-banded-v1 (even 6)', baseOptB],
      ['oneill-banded-v1 (odd 3)', { ...baseOptB, bands: 3 }],
      ['ring-v1 on Option B (even 6)', { ...baseOptB, generator: 'ring-v1' }],
      [
        'mangrove-deltas-v1 on Option B (odd 3)',
        { ...baseOptB, bands: 3, generator: 'mangrove-deltas-v1' },
      ],
      [
        'redwood-calderas-v1 on Option B (even 6)',
        { ...baseOptB, generator: 'redwood-calderas-v1' },
      ],
    ] as const) {
      const ctx = ringContext(spec);
      const history = generateRingHistory(spec);
      const C = spec.circumferenceM;

      // Request an inscription right in the center of glass window strip 0 (phase = 0.75).
      const winAbsS = (0.75 / 3) * C;
      const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
      const winS = winAbsS - winTs0 * TILE_BASE_M;

      // Supply one glass-bay decoy landmark (closer) and one valid land landmark (farther).
      const landAbsS = (0.25 / 3) * C;
      const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
      const landS = landAbsS - landTs0 * TILE_BASE_M;
      const glassDecoy: Feature = {
        id: 1,
        kind: 'peak',
        pos: { ts0: winTs0, s: winS, u: 0, h: 10 },
        score: 0.9,
        sizeM: 80,
        nameSeed: 101,
      };
      const landBeacon: Feature = {
        id: 2,
        kind: 'shore',
        pos: { ts0: landTs0, s: landS, u: 0, h: 10 },
        score: 0.8,
        sizeM: 80,
        nameSeed: 202,
      };

      const ins = generateSiteInscription(
        ctx,
        history,
        `optb-site-${label}`,
        { ts0: winTs0, s: winS, u: 0, h: 0 },
        { landmarks: [glassDecoy, landBeacon] },
      );

      // Monument itself must be snapped off glass onto a solid Land Strip with exact terrain h.
      const outAbsS = ins.pos.ts0 * TILE_BASE_M + ins.pos.s;
      expect(
        isLorePosInOneillOptionBWindow(spec, outAbsS, LORE_ONEILL_SEAM_MARGIN_PHASE),
        `${label} inscription monument must not remain on Option B glass bay`,
      ).toBe(false);
      const exactH = heightAt(ctx, ins.pos.ts0, ins.pos.s, ins.pos.u);
      expect(Math.abs(ins.pos.h - exactH), `${label} snapped height grounding`).toBeLessThan(1e-6);

      // Inscription must ignore the closer glass-bay decoy ('peak') and reference the Land Strip 'shore'.
      expect(ins.targetKind, `${label} should ignore glass-bay landmark`).toBe('shore');
      expect(ins.concepts.length).toBeGreaterThanOrEqual(2);
      expect(ins.concepts.length).toBeLessThanOrEqual(5);
    }
  });

  it('exposes 26/26 curated Builder lore profiles across all live generators with deterministic 27+ fallback', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(26);
    expect(listGeneratorLoreProfiles().length).toBeGreaterThanOrEqual(26);

    const validConcepts = new Set<string>(LORE_CONCEPT_IDS);
    const validStyles = new Set<string>(BUILDER_STYLE_FAMILIES);

    // Canonical ring-v1 stays neutral (null style override).
    const canonical = resolveGeneratorLoreProfile('ring-v1');
    expect(canonical.preferredStyleFamily).toBeNull();
    expect(hasCuratedLoreProfile('ring-v1')).toBe(true);

    // Every single live registered generator has an explicit curated lore profile.
    for (const gen of live) {
      expect(
        hasCuratedLoreProfile(gen.id),
        `missing curated lore profile for live generator ${gen.id}`,
      ).toBe(true);
      const prof = resolveGeneratorLoreProfile(gen.id);
      expect(prof.generatorId).toBe(gen.id);
      expect(prof.architecturalOrder.length).toBeGreaterThan(6);
      expect(prof.chronicleNote.length).toBeGreaterThan(16);
      expect(prof.signatureConcepts).toHaveLength(3);
      for (const concept of prof.signatureConcepts) {
        expect(validConcepts.has(concept), `${gen.id} invalid concept ${concept}`).toBe(true);
      }
      if (gen.id !== 'ring-v1') {
        expect(prof.preferredStyleFamily).not.toBeNull();
        expect(validStyles.has(prof.preferredStyleFamily ?? '')).toBe(true);
      }
    }

    // Spec resolver maps omitted-generator closed cylinders cleanly while keeping open rings neutral.
    const openRing = ringSpecFromName('lore-prof-open', presets.small).spec;
    expect(resolveLoreProfileForSpec({ ...openRing, generator: undefined }).generatorId).toBe(
      'ring-v1',
    );
    const optACyl = {
      ...ringSpecFromName('lore-prof-opta', cylinderPresets.islandThree).spec,
      generator: undefined,
    };
    expect(resolveLoreProfileForSpec(optACyl).generatorId).toBe('oneill-habitat-v1');
    const optBCyl = {
      ...ringSpecFromName('lore-prof-optb', cylinderPresets.islandThreeBanded).spec,
      generator: undefined,
    };
    expect(resolveLoreProfileForSpec(optBCyl).generatorId).toBe('oneill-banded-v1');

    // Future unknown 27+ generator falls back cleanly to neutral defaults.
    expect(hasCuratedLoreProfile('crystal-arch-v99')).toBe(false);
    const future = resolveGeneratorLoreProfile('crystal-arch-v99');
    expect(future.generatorId).toBe('crystal-arch-v99');
    expect(future.preferredStyleFamily).toBeNull();
  });

  it('grounds lore sites bit-exact onto active terrain across all 8 newest pluggable generators (incl. fjords & redwoods)', () => {
    for (const generatorId of [
      'bioluminescent-fjords-v1',
      'redwood-calderas-v1',
      'sea-stacks-v1',
      'limestone-cenotes-v1',
      'badlands-hoodoos-v1',
      'glacial-lagoons-v1',
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
    ]) {
      const spec = ringSpecFromName(`lore-plug-${generatorId}`, {
        ...presets.small,
        generator: generatorId,
      }).spec;
      const ctx = ringContext(spec);
      const history = generateRingHistory(spec);

      let sawDry = 0;
      for (let i = 0; i < 12; i++) {
        const ts0 = Math.floor((i * ctx.tilesAround0) / 12);
        const u = ((i % 5) - 2) * (ctx.halfWidthM * 0.2);
        const grounded = groundLoreSitePos(ctx, { ts0, s: 16, u, h: 0 });
        const exactH = heightAt(ctx, grounded.pos.ts0, grounded.pos.s, grounded.pos.u);
        expect(
          Math.abs(grounded.pos.h - exactH),
          `${generatorId} site ${i} must match active generator heightAt`,
        ).toBeLessThan(1e-6);
        if (grounded.onDryLand) {
          expect(grounded.pos.h).toBeGreaterThan(ctx.waterLevelM);
          const mat = materialAt(ctx, grounded.pos.ts0, grounded.pos.s, grounded.pos.u);
          expect(mat).not.toBe(ctx.materialIds.water);
          expect(mat).not.toBe(ctx.materialIds.foundation);
          sawDry++;
        }

        const ins = generateSiteInscription(
          ctx,
          history,
          `${generatorId}-site-${i}`,
          { ts0, s: 16, u, h: 0 },
          { groundToTerrain: true },
        );
        expect(Math.abs(ins.pos.h - heightAt(ctx, ins.pos.ts0, ins.pos.s, ins.pos.u))).toBeLessThan(
          1e-6,
        );
      }
      expect(sawDry, `${generatorId} should ground dry Builder monuments`).toBeGreaterThan(0);
    }
  });

  it('meets Rule-9 budget for zero-alloc Option B checks and Land-Strip snaps', async () => {
    const spec = ringSpecFromName('lore-optb-perf', cylinderPresets.islandThreeBanded).spec;
    const C = spec.circumferenceM;

    // Real budget: < 0.5 ms for 4,096 Option B phase checks (fail at 10x = 5.0 ms).
    let hits = 0;
    const checkM = await measureBudget(() => {
      for (let i = 0; i < 4096; i++) {
        if (isLorePhaseInOptionBWindow(i / 4096, 3)) hits++;
      }
    });
    expect(hits).toBeGreaterThan(2000);
    expect(checkM.normalisedMs).toBeLessThan(5.0);

    // Real budget: < 0.8 ms for 4,096 Option B Land-Strip snaps (fail at 10x = 8.0 ms).
    let sum = 0;
    const snapM = await measureBudget(() => {
      for (let i = 0; i < 4096; i++) {
        sum += snapLoreAbsSToOneillLandStrip(spec, (i / 4096) * C);
      }
    });
    expect(sum).toBeGreaterThan(0);
    console.log(
      `[worldgen-lore-optionb] check(4096)=${checkM.normalisedMs.toFixed(4)}ms, snap(4096)=${snapM.normalisedMs.toFixed(4)}ms (factor=${snapM.runnerFactor.toFixed(2)})`,
    );
    expect(snapM.normalisedMs).toBeLessThan(8.0);
  });

  it('blocks prototype-key leaks, caps Option B pairs, wraps extreme ts0 = 1e305 safely, and rejects array inputs', () => {
    for (const bad of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      expect(hasCuratedLoreProfile(bad)).toBe(false);
      const prof = resolveGeneratorLoreProfile(bad);
      expect(typeof prof).toBe('object');
      expect(prof.generatorId).toBe(bad);
      expect(prof.preferredStyleFamily).toBeNull();
    }

    expect(hasCuratedLoreProfile('  TERRACED-GARDEN-V1  ')).toBe(true);
    expect(resolveGeneratorLoreProfile('  TERRACED-GARDEN-V1  ').generatorId).toBe(
      'terraced-garden-v1',
    );
    expect(resolveLoreProfileForSpec([] as unknown as RingSpec).generatorId).toBe('ring-v1');

    expect(MAX_LORE_OPTION_B_PAIRS).toBe(12);
    expect(resolveLoreOptionBBandPairs({ ends: 'caps', bands: 1e12 })).toBe(
      MAX_LORE_OPTION_B_PAIRS,
    );
    expect(resolveLoreOptionBBandPairs({ ends: 'caps', generator: '  ONEILL-BANDED-V1  ' })).toBe(
      3,
    );
    expect(resolveLoreOptionBBandPairs([] as unknown as RingSpec)).toBe(0);
    expect(isLorePhaseInOptionBWindow(0.75, Number.NaN)).toBe(false);

    const spec = ringSpecFromName('lore-extreme-ts0', cylinderPresets.islandThreeBanded).spec;
    const C = spec.circumferenceM;
    const wrapped = wrapLoreAbsS(1e305, 10, C);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(C);
    expect(Object.is(wrapLoreAbsS(0, -0, C), 0)).toBe(true);
    expect(isLoreRingPosInOneillOptionBWindow(spec, { ts0: 1e305, s: C / 12 - wrapped + 10 })).toBe(
      false,
    );
    expect(
      isLoreRingPosInOneillOptionBWindow(spec, { ts0: 1e305, s: (3 * C) / 12 - wrapped + 10 }),
    ).toBe(true);
    expect(isLoreRingPosInOneillOptionBWindow(spec, [] as unknown as RingPos)).toBe(true);
    expect(snapLoreAbsSToOneillLandStrip([] as unknown as RingSpec, 100)).toBe(0);

    const ctx = ringContext(spec);
    const grounded = groundLoreSitePos(ctx, {
      ts0: 1e305,
      s: (3 * C) / 12 - wrapped + 10,
      u: 0,
      h: 0,
    });
    expect(grounded.snappedFromOptionBWindow).toBe(true);
    expect(isLorePosInOneillOptionBWindow(spec, grounded.absS)).toBe(false);
  });
});
