// Unit, O'Neill Option B 3L+3W glass-bay exclusion (even/odd/defaulted + multi-tile absS),
// 24+ generator ecology profiles, WASM vs pure-TS bit-exact parity, and @arcward/perfkit
// measureBudget tests for `packages/worldgen/src/ecology/`.
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import { generateTreeOfLife } from '../life/tree-of-life/index.ts';
import { createEcologyGrid, stepEcologyCols, stepEcologyColsTs, totalSpeciesMass } from './grid.ts';
import {
  createEcologyMigrationFlow,
  isOneillOptionBWindowS,
  listActiveMigrationCorridors,
  sampleMigrationFlowAtPosInto,
  sampleMigrationFlowInto,
} from './migration.ts';
import {
  isEcologyPosInOneillWindow,
  isOneillOptionBWindowAtS,
  MAX_ECOLOGY_OPTION_B_PAIRS,
  ONEILL_ECOLOGY_WINDOW_MARGIN_FRAC,
  oneillEcologyBandPairCount,
  resolveEcologyProfileForSpec,
  resolveGeneratorEcologyProfile,
  wrapEcologyAbsS,
} from './profiles.ts';

describe('M3 Ecology O’Neill Option B 3L+3W exclusion & 24+ generator profiles', () => {
  it('normalizes Option B band pairs (even 6, odd 3, omitted on oneill-banded-v1) and checks multi-tile absS(pos)', () => {
    const openSpec = ringSpecFromName('eco-open', presets.small).spec;
    expect(oneillEcologyBandPairCount(openSpec)).toBe(0);
    expect(isOneillOptionBWindowS(openSpec, openSpec.circumferenceM * 0.25)).toBe(false);
    expect(isEcologyPosInOneillWindow(openSpec, { ts0: 10, s: 12 })).toBe(false);
    expect(resolveEcologyProfileForSpec(openSpec).generatorId).toBe('ring-v1');

    const optASpec = {
      ...ringSpecFromName('eco-opta', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 0,
      generator: undefined,
    };
    expect(oneillEcologyBandPairCount(optASpec)).toBe(0);
    expect(resolveEcologyProfileForSpec(optASpec).generatorId).toBe('oneill-habitat-v1');

    const inferredOptBSpec = {
      ...ringSpecFromName('eco-inferred-optb', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: undefined,
    };
    expect(oneillEcologyBandPairCount(inferredOptBSpec)).toBe(3);
    expect(resolveEcologyProfileForSpec(inferredOptBSpec).generatorId).toBe('oneill-banded-v1');

    for (const bands of [6, 3, undefined] as const) {
      const spec = {
        ...ringSpecFromName(`eco-optb-${String(bands)}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        generator: 'oneill-banded-v1' as const,
      };
      expect(oneillEcologyBandPairCount(spec)).toBe(3);

      const C = spec.circumferenceM;
      const landAbsS = C / 12;
      const winAbsS = (3 * C) / 12;
      const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
      const winTs0 = Math.floor(winAbsS / TILE_BASE_M);

      expect(isOneillOptionBWindowS(spec, landAbsS)).toBe(false);
      expect(isOneillOptionBWindowS(spec, winAbsS)).toBe(true);
      expect(
        isOneillOptionBWindowS(spec, C / 6 - C * 0.008, ONEILL_ECOLOGY_WINDOW_MARGIN_FRAC),
      ).toBe(true);

      expect(
        isEcologyPosInOneillWindow(spec, { ts0: landTs0, s: landAbsS - landTs0 * TILE_BASE_M }),
      ).toBe(false);
      expect(
        isEcologyPosInOneillWindow(spec, { ts0: winTs0, s: winAbsS - winTs0 * TILE_BASE_M }),
      ).toBe(true);
      // Multi-tile wrap parity at +C
      expect(
        isEcologyPosInOneillWindow(spec, {
          ts0: winTs0 + Math.round(C / TILE_BASE_M),
          s: winAbsS - winTs0 * TILE_BASE_M,
        }),
      ).toBe(true);
    }

    expect(isEcologyPosInOneillWindow(undefined, { ts0: 0, s: 0 })).toBe(false);
    expect(isEcologyPosInOneillWindow(openSpec, { ts0: Number.NaN, s: 0 })).toBe(false);
  });

  it('zeros non-aerial grid suitability & excludes land/sea/wall migration corridors on Option B glass bays (even 6, odd 3, omitted bands)', () => {
    for (const bands of [6, 3, undefined] as const) {
      const spec = {
        ...ringSpecFromName(`eco-optb-grid-${String(bands)}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        generator: 'oneill-banded-v1' as const,
      };
      const ctx = ringContext(spec);
      const tree = generateTreeOfLife(spec);
      const grid = createEcologyGrid(ctx, tree, { maxCells: 192, warmupSteps: 2 });

      const { cols, rows, speciesCount, circumferenceM } = grid.layout;
      let checkedGlassCols = 0;
      for (let col = 0; col < cols; col++) {
        const sM = ((col + 0.5) / cols) * circumferenceM;
        if (!isOneillOptionBWindowS(spec, sM, 0)) continue;
        checkedGlassCols++;
        for (let row = 0; row < rows; row++) {
          const cell = col * rows + row;
          expect(grid.landMaskQ16[cell]).toBe(0);
          for (let sp = 0; sp < speciesCount; sp++) {
            const entry = grid.foodWeb.species[sp];
            if (entry && entry.habitat !== 'air') {
              expect(grid.suitabilityQ16[cell * speciesCount + sp]).toBe(0);
            }
          }
        }
      }
      expect(checkedGlassCols).toBeGreaterThan(0);

      // Multi-tile sampleMigrationFlowAtPosInto matches sampleMigrationFlowInto and returns 0 on glass bays for land/sea/wall.
      const winAbsS = (3 * circumferenceM) / 12;
      const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
      const winPos = { ts0: winTs0, s: winAbsS - winTs0 * TILE_BASE_M, u: 0 };
      const flowByPos = createEcologyMigrationFlow();
      const flowByS = createEcologyMigrationFlow();
      for (const habitat of ['land', 'sea', 'wall'] as const) {
        sampleMigrationFlowAtPosInto(grid, winPos, flowByPos, { habitat, ring: spec });
        sampleMigrationFlowInto(grid, winAbsS, 0, flowByS, { habitat, ring: spec });
        expect(flowByPos).toEqual(flowByS);
        expect(flowByPos.intensity).toBe(0);
        expect(flowByPos.dominantSlot).toBe(-1);

        const corridors = listActiveMigrationCorridors(grid, {
          maxCorridors: 8,
          habitat,
          ring: spec,
        });
        for (const c of corridors) {
          expect(isOneillOptionBWindowS(spec, c.sM)).toBe(false);
        }
      }
    }
  });

  it('covers >= 24 live generators + upcoming fjords/redwood + future fallback with bit-exact WASM vs TS stepping parity', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(24);

    // Canonical ring-v1 stays strictly neutral 1.0 / 1.0 / 1.0.
    const ringProf = resolveGeneratorEcologyProfile('ring-v1');
    expect(ringProf.productivityScale).toBe(1);
    expect(ringProf.migrationScale).toBe(1);
    expect(ringProf.seasonalityScale).toBe(1);

    for (const g of live) {
      const prof = resolveGeneratorEcologyProfile(g.id);
      expect(prof.generatorId).toBe(g.id);
      expect(prof.productivityScale).toBeGreaterThan(0.5);
      expect(prof.migrationScale).toBeGreaterThan(0.5);
      expect(prof.seasonalityScale).toBeGreaterThan(0.5);
    }

    // Upcoming #3540 generators + future unknown slug fallback.
    expect(resolveGeneratorEcologyProfile('bioluminescent-fjords-v1').preferredHabitat).toBe('sea');
    expect(resolveGeneratorEcologyProfile('redwood-calderas-v1').preferredHabitat).toBe('land');
    const future = resolveGeneratorEcologyProfile('future-ring-arch-v99');
    expect(future.productivityScale).toBe(1);
    expect(future.migrationScale).toBe(1);
    expect(future.seasonalityScale).toBe(1);

    // Lush mangrove-deltas-v1 sustains higher biomass than arid obsidian-steppes-v1 on identical seed.
    const lushSpec = ringSpecFromName('eco-gen-order', {
      ...presets.small,
      generator: 'mangrove-deltas-v1',
    }).spec;
    const aridSpec = ringSpecFromName('eco-gen-order', {
      ...presets.small,
      generator: 'obsidian-steppes-v1',
    }).spec;
    const lushGrid = createEcologyGrid(ringContext(lushSpec), generateTreeOfLife(lushSpec), {
      maxCells: 128,
      warmupSteps: 2,
    });
    const aridGrid = createEcologyGrid(ringContext(aridSpec), generateTreeOfLife(aridSpec), {
      maxCells: 128,
      warmupSteps: 2,
    });
    const lushTotal = lushGrid.foodWeb.species.reduce(
      (acc, _, sp) => acc + totalSpeciesMass(lushGrid, sp),
      0n,
    );
    const aridTotal = aridGrid.foodWeb.species.reduce(
      (acc, _, sp) => acc + totalSpeciesMass(aridGrid, sp),
      0n,
    );
    expect(lushTotal).toBeGreaterThan(aridTotal);

    // Exact bit-for-bit WASM vs pure-TS stepping parity on new generator + Option B cylinder.
    for (const spec of [
      lushSpec,
      {
        ...ringSpecFromName('eco-wasm-optb', cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands: 6,
        generator: 'oneill-banded-v1' as const,
      },
    ]) {
      const ctx = ringContext(spec);
      const tree = generateTreeOfLife(spec);
      const wasmGrid = createEcologyGrid(ctx, tree, { maxCells: 128, warmupSteps: 2 });
      const tsGrid = createEcologyGrid(ctx, tree, { maxCells: 128, warmupSteps: 2 });
      stepEcologyCols(wasmGrid, 0, wasmGrid.layout.cols);
      stepEcologyColsTs(tsGrid, 0, tsGrid.layout.cols);
      expect(wasmGrid.next).toEqual(tsGrid.next);
      expect(wasmGrid.damageQ16).toEqual(tsGrid.damageQ16);
    }
  });

  it('meets Rule-9 budget for zero-alloc multi-tile Option B window checks via @arcward/perfkit measureBudget', async () => {
    const spec = {
      ...ringSpecFromName('eco-optb-perf', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const pos = { ts0: 0, s: 0 };
    const m = await measureBudget(
      () => {
        let hits = 0;
        for (let i = 0; i < 4096; i++) {
          pos.ts0 = i * 3;
          pos.s = (i * 11) % 64;
          if (isEcologyPosInOneillWindow(spec, pos)) hits++;
        }
        return hits;
      },
      { rounds: 5, warmups: 2 },
    );
    console.info(
      `[worldgen-ecology-optionb] check(4096)=${m.ms.toFixed(4)} ms (norm=${m.normalisedMs.toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 0.5 ms / 4096 checks -> Rule-9 10x cap 5.0 ms.
    expect(m.normalisedMs).toBeLessThan(5.0);
  });

  it('blocks prototype-key leaks, caps Option B pairs, wraps extreme ts0 = 1e305 safely, and rejects array inputs', () => {
    for (const bad of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      const prof = resolveGeneratorEcologyProfile(bad);
      expect(typeof prof).toBe('object');
      expect(prof.generatorId).toBe(bad);
      expect(prof.productivityScale).toBe(1);
    }

    expect(resolveGeneratorEcologyProfile('  MANGROVE-DELTAS-V1  ').generatorId).toBe(
      'mangrove-deltas-v1',
    );
    expect(resolveEcologyProfileForSpec([] as unknown as RingSpec).generatorId).toBe('ring-v1');

    expect(MAX_ECOLOGY_OPTION_B_PAIRS).toBe(12);
    expect(oneillEcologyBandPairCount({ ends: 'caps', bands: 1e12 })).toBe(
      MAX_ECOLOGY_OPTION_B_PAIRS,
    );
    expect(oneillEcologyBandPairCount({ ends: 'caps', generator: '  ONEILL-BANDED-V1  ' })).toBe(3);
    expect(oneillEcologyBandPairCount([] as unknown as RingSpec)).toBe(0);

    const spec = {
      ...ringSpecFromName('eco-extreme-ts0', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const C = spec.circumferenceM;
    const wrapped = wrapEcologyAbsS(1e305, 10, C);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(C);
    expect(Object.is(wrapEcologyAbsS(0, -0, C), 0)).toBe(true);
    expect(isEcologyPosInOneillWindow(spec, { ts0: 1e305, s: (3 * C) / 12 - wrapped + 10 })).toBe(
      true,
    );
    expect(isEcologyPosInOneillWindow([] as unknown as RingSpec, { ts0: 0, s: 0 })).toBe(false);
    expect(isEcologyPosInOneillWindow(spec, [] as unknown as RingPos)).toBe(false);
    expect(isOneillOptionBWindowAtS({ ...spec, circumferenceM: Number.MIN_VALUE }, 10, 0)).toBe(
      false,
    );
  });

  it('serves a curated topopolis-v1 ecology profile distinct from oneill-habitat-v1', () => {
    const topo = resolveGeneratorEcologyProfile('topopolis-v1');
    const oneill = resolveGeneratorEcologyProfile('oneill-habitat-v1');
    expect(topo.generatorId).toBe('topopolis-v1');
    expect(topo.productivityScale).toBe(1.18);
    expect(topo.migrationScale).toBe(1.32);
    expect(topo.seasonalityScale).toBe(0.62);
    expect(topo.preferredHabitat).toBe('land');
    expect(topo).not.toEqual({ ...oneill, generatorId: 'topopolis-v1' });
  });
});
