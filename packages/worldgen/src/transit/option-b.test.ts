// Tests for O'Neill Option B glass-strip transit exclusion, Land-Strip anchoring, 26/26 curated
// transit corridor profiles, and pluggable generator material honesty (`packages/worldgen/src/transit/`).
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import { heightAt, materialAt } from '../terrain/layers.ts';
import { getTransitLayout, ringPosAbsS, stationById, stationsNear } from './lattice.ts';
import {
  isTransitPhaseInOptionBWindow,
  isTransitPosInOneillOptionBWindow,
  isTransitRingPosInOneillOptionBWindow,
  MAX_TRANSIT_OPTION_B_PAIRS,
  maxTransitOptionBSnapM,
  resolveTransitOptionBBandPairs,
  snapTransitAbsSToOneillLandStrip,
  TRANSIT_ONEILL_SEAM_MARGIN_PHASE,
  wrapTransitAbsS,
} from './option-b.ts';
import {
  hasCuratedTransitProfile,
  listGeneratorTransitProfiles,
  resolveGeneratorTransitProfile,
  resolveTransitProfileForSpec,
} from './profiles.ts';
import { findTransitRoute } from './route.ts';

describe("O'Neill Option B transit glass-strip exclusion & Land-Strip anchoring", () => {
  it('normalizes even 6 and odd 3 Option B bands to 3L+3W pairs and snaps glass anchors onto nearest Land Strip', () => {
    const openRing = ringSpecFromName('tr-open', presets.small).spec;
    expect(resolveTransitOptionBBandPairs(openRing)).toBe(0);
    expect(resolveTransitOptionBBandPairs({ ...openRing, bands: 6 })).toBe(0);
    expect(isTransitPosInOneillOptionBWindow(openRing, openRing.circumferenceM * 0.25)).toBe(false);

    const optA = ringSpecFromName('tr-opt-a', cylinderPresets.islandThree).spec;
    expect(resolveTransitOptionBBandPairs(optA)).toBe(0);
    expect(isTransitPosInOneillOptionBWindow(optA, optA.circumferenceM * 0.25)).toBe(false);

    const optBEven = ringSpecFromName('tr-opt-b-6', cylinderPresets.islandThreeBanded).spec;
    expect(resolveTransitOptionBBandPairs(optBEven)).toBe(3);

    const optBOdd = { ...optBEven, bands: 3 };
    expect(resolveTransitOptionBBandPairs(optBOdd)).toBe(3);

    const optBDefault = { ...optBEven, bands: undefined, generator: 'oneill-banded-v1' };
    expect(resolveTransitOptionBBandPairs(optBDefault)).toBe(3);

    const C = optBEven.circumferenceM;
    for (let k = 0; k < 3; k++) {
      const landCenter = ((k + 0.25) / 3) * C;
      expect(isTransitPosInOneillOptionBWindow(optBEven, landCenter)).toBe(false);
      expect(snapTransitAbsSToOneillLandStrip(optBEven, landCenter)).toBe(landCenter);

      for (const badPhase of [0.01, 0.485, 0.6, 0.75, 0.92]) {
        const badS = ((k + badPhase) / 3) * C;
        expect(isTransitPosInOneillOptionBWindow(optBEven, badS)).toBe(true);
        expect(isTransitPosInOneillOptionBWindow(optBOdd, badS)).toBe(true);
        const snapped = snapTransitAbsSToOneillLandStrip(optBEven, badS);
        expect(
          isTransitPosInOneillOptionBWindow(optBEven, snapped, TRANSIT_ONEILL_SEAM_MARGIN_PHASE),
        ).toBe(false);
        expect(snapTransitAbsSToOneillLandStrip(optBOdd, badS)).toBe(snapped);
      }
    }

    expect(isTransitPosInOneillOptionBWindow(optBEven, Number.NaN)).toBe(true);
    expect(isTransitPhaseInOptionBWindow(0.25, 0)).toBe(false);

    // Multi-tile RingPos helper wraps cleanly around circumferenceM.
    const winAbs = (0.75 / 3) * C;
    const winTs0 = Math.floor(winAbs / TILE_BASE_M);
    const winS = winAbs - winTs0 * TILE_BASE_M;
    const landAbs = (0.25 / 3) * C;
    const landTs0 = Math.floor(landAbs / TILE_BASE_M);
    const landS = landAbs - landTs0 * TILE_BASE_M;
    expect(isTransitRingPosInOneillOptionBWindow(optBEven, { ts0: landTs0, s: landS })).toBe(false);
    expect(isTransitRingPosInOneillOptionBWindow(optBEven, { ts0: winTs0, s: winS })).toBe(true);
    expect(
      isTransitRingPosInOneillOptionBWindow(optBOdd, {
        ts0: winTs0 + Math.round(C / TILE_BASE_M),
        s: winS,
      }),
    ).toBe(true);
    expect(isTransitRingPosInOneillOptionBWindow(openRing, { ts0: winTs0, s: winS })).toBe(false);
    expect(isTransitRingPosInOneillOptionBWindow(optBEven, null)).toBe(true);
  });

  it('guarantees zero stations on glass bays or seam margins for ANY generator on Option B and preserves stationsNear & routing', () => {
    expect(listWorldGenerators().length).toBeGreaterThanOrEqual(26);
    const baseOptB = ringSpecFromName('tr-optb-base', cylinderPresets.islandThreeBanded).spec;

    for (const [label, spec] of [
      ['oneill-banded-v1 (even 6)', baseOptB],
      ['oneill-banded-v1 (odd 3)', { ...baseOptB, bands: 3 }],
      ['ring-v1 on Option B (even 6)', { ...baseOptB, generator: 'ring-v1' }],
      [
        'limestone-cenotes-v1 on Option B (odd 3)',
        { ...baseOptB, bands: 3, generator: 'limestone-cenotes-v1' },
      ],
      [
        'bioluminescent-fjords-v1 on Option B (even 6)',
        { ...baseOptB, generator: 'bioluminescent-fjords-v1' },
      ],
    ] as const) {
      const ctx = ringContext(spec);
      const layout = getTransitLayout(ctx);
      const C = spec.circumferenceM;

      let checked = 0;
      for (let col = 0; col < layout.cellsS; col++) {
        for (const cu of layout.cellU) {
          const st = stationById(ctx, `st:${col}:${cu}`);
          expect(st, `${label} st:${col}:${cu}`).not.toBeNull();
          if (!st) continue;

          const surfAbsS = ringPosAbsS(st.surfacePos, C);
          const vaultAbsS = ringPosAbsS(st.vaultPos, C);
          expect(
            isTransitPosInOneillOptionBWindow(spec, surfAbsS, TRANSIT_ONEILL_SEAM_MARGIN_PHASE),
            `${label} ${st.id} surfacePos must lie on solid Land Strip`,
          ).toBe(false);
          expect(
            isTransitPosInOneillOptionBWindow(spec, vaultAbsS, TRANSIT_ONEILL_SEAM_MARGIN_PHASE),
            `${label} ${st.id} vaultPos must lie on solid Land Strip`,
          ).toBe(false);

          if (st.kind === 'surface-hub') {
            const exactH = heightAt(ctx, st.surfacePos.ts0, st.surfacePos.s, st.surfacePos.u);
            expect(Math.abs(st.surfacePos.h - exactH)).toBeLessThan(1e-6);
            expect(st.surfacePos.h).toBeGreaterThan(ctx.waterLevelM);
            const mat = materialAt(ctx, st.surfacePos.ts0, st.surfacePos.s, st.surfacePos.u);
            expect(mat).not.toBe(ctx.materialIds.water);
            expect(mat).not.toBe(ctx.materialIds.foundation);
          }

          // stationsNear must reliably discover every snapped station from its own surfacePos.
          const nearby = stationsNear(ctx, st.surfacePos, 10);
          expect(
            nearby.some((n) => n.id === st.id),
            `${label} stationsNear should find snapped ${st.id}`,
          ).toBe(true);
          checked++;
        }
      }
      expect(checked).toBe(layout.cellsS * layout.rowCount);

      // Routing across Option B cylinders must succeed cleanly with valid hop distances.
      const cu0 = layout.cellU[0] as number;
      const route = findTransitRoute(
        ctx,
        `st:0:${cu0}`,
        `st:${Math.floor(layout.cellsS / 2)}:${cu0}`,
      );
      expect(route, `${label} route`).not.toBeNull();
      expect(route?.hops.length).toBeGreaterThan(0);
    }
  });

  it('exposes 26/26 curated transit corridor profiles across all live generators with deterministic 27+ fallback', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(26);
    expect(listGeneratorTransitProfiles().length).toBeGreaterThanOrEqual(26);

    for (const gen of live) {
      expect(
        hasCuratedTransitProfile(gen.id),
        `missing curated transit profile for live generator ${gen.id}`,
      ).toBe(true);
      const prof = resolveGeneratorTransitProfile(gen.id);
      expect(prof.generatorId).toBe(gen.id);
      expect(prof.nominalCruiseKph).toBeGreaterThanOrEqual(400);
      expect(prof.nominalCruiseKph).toBeLessThanOrEqual(1000);
      expect(prof.corridorName.length).toBeGreaterThan(6);
      expect(prof.advisoryNote.length).toBeGreaterThan(16);
    }

    // Spec resolver maps omitted-generator closed cylinders cleanly while keeping open rings neutral.
    const openRing = ringSpecFromName('tr-prof-open', presets.small).spec;
    expect(resolveTransitProfileForSpec({ ...openRing, generator: undefined }).generatorId).toBe(
      'ring-v1',
    );
    const optACyl = {
      ...ringSpecFromName('tr-prof-opta', cylinderPresets.islandThree).spec,
      generator: undefined,
    };
    expect(resolveTransitProfileForSpec(optACyl).generatorId).toBe('oneill-habitat-v1');
    const optBCyl = {
      ...ringSpecFromName('tr-prof-optb', cylinderPresets.islandThreeBanded).spec,
      generator: undefined,
    };
    expect(resolveTransitProfileForSpec(optBCyl).generatorId).toBe('oneill-banded-v1');

    // Future unknown 27+ generator falls back cleanly to neutral defaults.
    expect(hasCuratedTransitProfile('quantum-arch-v99')).toBe(false);
    const future = resolveGeneratorTransitProfile('quantum-arch-v99');
    expect(future.generatorId).toBe('quantum-arch-v99');
    expect(future.networkTier).toBe('maglev-tube');
  });

  it('keeps surface-hub stations grounded on non-water/non-foundation across all 8 newest live pluggable generators', () => {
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
      const baseSpec = ringSpecFromName(`tr-plug-${generatorId}`, {
        ...presets.small,
        generator: generatorId,
      }).spec;
      const spec = { ...baseSpec, condition: 'pristine' as const };
      const ctx = ringContext(spec);
      const layout = getTransitLayout(ctx);

      let surfaceHubs = 0;
      for (let col = 0; col < layout.cellsS; col++) {
        for (const cu of layout.cellU) {
          const st = stationById(ctx, `st:${col}:${cu}`);
          if (st?.kind !== 'surface-hub') continue;
          const exactH = heightAt(ctx, st.surfacePos.ts0, st.surfacePos.s, st.surfacePos.u);
          expect(Math.abs(st.surfacePos.h - exactH)).toBeLessThan(1e-6);
          expect(st.surfacePos.h).toBeGreaterThan(ctx.waterLevelM);
          const mat = materialAt(ctx, st.surfacePos.ts0, st.surfacePos.s, st.surfacePos.u);
          expect(mat, `${generatorId} ${st.id} must not sit on water`).not.toBe(
            ctx.materialIds.water,
          );
          expect(mat, `${generatorId} ${st.id} must not sit on foundation`).not.toBe(
            ctx.materialIds.foundation,
          );
          surfaceHubs++;
        }
      }
      expect(surfaceHubs, `${generatorId} should expose pristine surface hubs`).toBeGreaterThan(0);
    }
  });

  it('meets Rule-9 budget for zero-alloc Option B window checks and Land-Strip snaps', async () => {
    const spec = ringSpecFromName('tr-optb-perf', cylinderPresets.islandThreeBanded).spec;
    const C = spec.circumferenceM;

    // Real budget: < 0.5 ms for 4,096 Option B phase checks (fail at 10x = 5.0 ms).
    let hits = 0;
    const checkM = await measureBudget(() => {
      for (let i = 0; i < 4096; i++) {
        if (isTransitPhaseInOptionBWindow(i / 4096, 3)) hits++;
      }
    });
    expect(hits).toBeGreaterThan(2000);
    expect(checkM.normalisedMs).toBeLessThan(5.0);

    // Real budget: < 0.8 ms for 4,096 Option B Land-Strip snaps (fail at 10x = 8.0 ms).
    let sum = 0;
    const snapM = await measureBudget(() => {
      for (let i = 0; i < 4096; i++) {
        sum += snapTransitAbsSToOneillLandStrip(spec, (i / 4096) * C);
      }
    });
    expect(sum).toBeGreaterThan(0);
    console.log(
      `[worldgen-transit-optionb] check(4096)=${checkM.normalisedMs.toFixed(4)}ms, snap(4096)=${snapM.normalisedMs.toFixed(4)}ms (factor=${snapM.runnerFactor.toFixed(2)})`,
    );
    expect(snapM.normalisedMs).toBeLessThan(8.0);
  });

  it('normalizes mixed-case ids, caps Option B pairs, wraps extreme ts0 = 1e305 safely, and rejects array inputs', () => {
    expect(hasCuratedTransitProfile('  SALT-FLATS-V1  ')).toBe(true);
    expect(resolveGeneratorTransitProfile('  SALT-FLATS-V1  ').generatorId).toBe('salt-flats-v1');
    expect(resolveGeneratorTransitProfile(123 as unknown as string).generatorId).toBe('ring-v1');
    expect(resolveTransitProfileForSpec([] as unknown as RingSpec).generatorId).toBe('ring-v1');

    expect(MAX_TRANSIT_OPTION_B_PAIRS).toBe(12);
    expect(resolveTransitOptionBBandPairs({ ends: 'caps', bands: 1e12 })).toBe(
      MAX_TRANSIT_OPTION_B_PAIRS,
    );
    expect(
      resolveTransitOptionBBandPairs({ ends: 'caps', generator: '  ONEILL-BANDED-V1  ' }),
    ).toBe(3);
    expect(resolveTransitOptionBBandPairs([] as unknown as RingSpec)).toBe(0);
    expect(isTransitPhaseInOptionBWindow(0.75, Number.NaN)).toBe(false);
    expect(maxTransitOptionBSnapM(20_480, Number.POSITIVE_INFINITY)).toBe(0);

    const spec = ringSpecFromName('tr-extreme-ts0', cylinderPresets.islandThreeBanded).spec;
    const C = spec.circumferenceM;
    const wrapped = wrapTransitAbsS(1e305, 8, C);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(C);
    expect(Object.is(wrapTransitAbsS(0, -0, C), 0)).toBe(true);
    expect(
      isTransitRingPosInOneillOptionBWindow(spec, { ts0: 1e305, s: C / 12 - wrapped + 8 }),
    ).toBe(false);
    expect(
      isTransitRingPosInOneillOptionBWindow(spec, { ts0: 1e305, s: (3 * C) / 12 - wrapped + 8 }),
    ).toBe(true);
    expect(isTransitRingPosInOneillOptionBWindow(spec, [] as unknown as RingPos)).toBe(true);
    expect(snapTransitAbsSToOneillLandStrip([] as unknown as RingSpec, 100)).toBe(0);
  });

  it('serves a curated topopolis-v1 transit profile distinct from oneill-habitat-v1', () => {
    expect(hasCuratedTransitProfile('topopolis-v1')).toBe(true);
    const topo = resolveGeneratorTransitProfile('topopolis-v1');
    const oneill = resolveGeneratorTransitProfile('oneill-habitat-v1');
    expect(topo.generatorId).toBe('topopolis-v1');
    expect(topo.networkTier).toBe('cylinder-spine');
    expect(topo.nominalCruiseKph).toBe(980);
    expect(topo.corridorName).toBe('Sub-Hull Helical Vacuum Maglev');
    expect(topo).not.toEqual({ ...oneill, generatorId: 'topopolis-v1' });
  });
});
