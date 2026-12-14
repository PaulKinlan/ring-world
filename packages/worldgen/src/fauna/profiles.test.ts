// Unit, O'Neill Option B 3L+3W glass/mullion exclusion (even/odd/defaulted + multi-tile absS),
// 24+ generator fauna profiles, determinism, and @arcward/perfkit measureBudget tests for
// `packages/worldgen/src/fauna/`.
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import { materialAt } from '../terrain/layers.ts';
import { generateFaunaCatalog } from './catalog.ts';
import { placeFaunaCell } from './place.ts';
import {
  isFaunaPosInOneillWindow,
  isFaunaRingPosInOneillWindow,
  isOneillOptionBFaunaWindow,
  MAX_FAUNA_OPTION_B_PAIRS,
  ONEILL_FAUNA_WINDOW_MARGIN_FRAC,
  oneillFaunaBandPairCount,
  resolveFaunaProfileForSpec,
  resolveGeneratorFaunaProfile,
  wrapFaunaAbsS,
} from './profiles.ts';

describe('M3 Fauna O’Neill Option B 3L+3W exclusion & 24+ generator profiles', () => {
  it('normalizes Option B band pairs (even 6, odd 3, omitted on oneill-banded-v1) and checks multi-tile positions accurately', () => {
    const openSpec = ringSpecFromName('fauna-open', presets.small).spec;
    expect(oneillFaunaBandPairCount(openSpec)).toBe(0);
    expect(isOneillOptionBFaunaWindow(openSpec, 0.25)).toBe(false);
    expect(isFaunaPosInOneillWindow(openSpec, 10, 12)).toBe(false);
    expect(isFaunaRingPosInOneillWindow(openSpec, { ts0: 10, s: 12 })).toBe(false);
    expect(resolveFaunaProfileForSpec(openSpec).generatorId).toBe('ring-v1');

    const optASpec = {
      ...ringSpecFromName('fauna-opta', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 0,
      generator: undefined,
    };
    expect(oneillFaunaBandPairCount(optASpec)).toBe(0);
    expect(resolveFaunaProfileForSpec(optASpec).generatorId).toBe('oneill-habitat-v1');

    const inferredOptBSpec = {
      ...ringSpecFromName('fauna-inferred-optb', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: undefined,
    };
    expect(oneillFaunaBandPairCount(inferredOptBSpec)).toBe(3);
    expect(resolveFaunaProfileForSpec(inferredOptBSpec).generatorId).toBe('oneill-banded-v1');

    for (const bands of [6, 3, undefined] as const) {
      const spec = {
        ...ringSpecFromName(`fauna-optb-${String(bands)}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        generator: 'oneill-banded-v1' as const,
      };
      expect(oneillFaunaBandPairCount(spec)).toBe(3);
      expect(isOneillOptionBFaunaWindow(spec, 1 / 12)).toBe(false);
      expect(isOneillOptionBFaunaWindow(spec, 3 / 12)).toBe(true);
      expect(isOneillOptionBFaunaWindow(spec, 1 / 6 - 0.008, ONEILL_FAUNA_WINDOW_MARGIN_FRAC)).toBe(
        true,
      );

      const C = spec.circumferenceM;
      const landAbsS = C / 12;
      const winAbsS = (3 * C) / 12;
      const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
      const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
      const landPos = { ts0: landTs0, s: landAbsS - landTs0 * TILE_BASE_M };
      const winPos = { ts0: winTs0, s: winAbsS - winTs0 * TILE_BASE_M };

      expect(isFaunaPosInOneillWindow(spec, landPos.ts0, landPos.s)).toBe(false);
      expect(isFaunaPosInOneillWindow(spec, winPos.ts0, winPos.s)).toBe(true);
      expect(isFaunaRingPosInOneillWindow(spec, landPos)).toBe(false);
      expect(isFaunaRingPosInOneillWindow(spec, winPos)).toBe(true);
      // Wrap parity at +C
      expect(
        isFaunaRingPosInOneillWindow(spec, {
          ts0: winPos.ts0 + Math.round(C / TILE_BASE_M),
          s: winPos.s,
        }),
      ).toBe(true);
    }

    expect(isFaunaRingPosInOneillWindow(undefined, { ts0: 0, s: 0 })).toBe(false);
    expect(isFaunaPosInOneillWindow(openSpec, Number.NaN, 0)).toBe(false);
  });

  it('never places terrestrial, burrower, construct, or marine fauna on Option B glass bays or mullions across even 6, odd 3, & omitted bands', () => {
    for (const bands of [6, 3, undefined] as const) {
      const spec = {
        ...ringSpecFromName(`fauna-optb-scan-${String(bands)}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        generator: 'oneill-banded-v1' as const,
      };
      const ctx = ringContext(spec);
      const catalog = generateFaunaCatalog(spec);
      const cellsAround = Math.max(1, Math.round(ctx.tilesAround0 / 8));

      let totalHerds = 0;
      let landStripNonGlider = 0;
      for (let cellS = 0; cellS < cellsAround; cellS++) {
        const tile = placeFaunaCell(ctx, catalog, cellS, 0, 0.25);
        const ts0Base = tile.cellS * 8;
        for (let i = 0; i < tile.herdCount; i++) {
          totalHerds++;
          const sp = catalog.species[tile.speciesId[i] as number];
          expect(sp).toBeDefined();
          const localS = tile.s[i] as number;
          const worldU = tile.u[i] as number;
          const inWin = isFaunaPosInOneillWindow(spec, ts0Base, localS);
          const isFoundation =
            materialAt(ctx, ts0Base, localS, worldU) === ctx.materialIds.foundation;
          if (inWin || isFoundation) {
            expect(sp?.bodyPlan).toBe('glider');
          } else if (sp?.bodyPlan !== 'glider') {
            landStripNonGlider++;
          }
        }
      }
      expect(totalHerds).toBeGreaterThan(0);
      expect(landStripNonGlider).toBeGreaterThan(0);
    }
  });

  it('covers >= 24 live generators + upcoming fjords/redwood + future fallback with deterministic placement', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(24);

    // Canonical ring-v1 stays strictly neutral 1.0 across all pools.
    const ringProf = resolveGeneratorFaunaProfile('ring-v1');
    expect(ringProf.landScale).toBe(1);
    expect(ringProf.seaScale).toBe(1);
    expect(ringProf.airScale).toBe(1);
    expect(ringProf.constructScale).toBe(1);

    for (const g of live) {
      const prof = resolveGeneratorFaunaProfile(g.id);
      expect(prof.generatorId).toBe(g.id);
      expect(prof.landScale).toBeGreaterThan(0.5);
      expect(prof.seaScale).toBeGreaterThan(0.5);
      expect(prof.airScale).toBeGreaterThan(0.5);
      expect(prof.constructScale).toBeGreaterThan(0.5);
    }

    // Proactive #3540 profiles + future unknown slug fallback.
    expect(resolveGeneratorFaunaProfile('bioluminescent-fjords-v1').seaScale).toBeGreaterThan(1.2);
    expect(resolveGeneratorFaunaProfile('redwood-calderas-v1').landScale).toBeGreaterThan(1.2);
    const future = resolveGeneratorFaunaProfile('future-ring-arch-v99');
    expect(future.landScale).toBe(1);
    expect(future.seaScale).toBe(1);
    expect(future.airScale).toBe(1);
    expect(future.constructScale).toBe(1);

    // Deterministic placement on newest generators.
    for (const genId of ['mangrove-deltas-v1', 'obsidian-steppes-v1'] as const) {
      const spec = ringSpecFromName(`fauna-det-${genId}`, {
        ...presets.small,
        generator: genId,
      }).spec;
      const ctx = ringContext(spec);
      const catalog = generateFaunaCatalog(spec);
      const a = placeFaunaCell(ctx, catalog, 3, 0, 0.3);
      const b = placeFaunaCell(ctx, catalog, 3, 0, 0.3);
      expect(a).toEqual(b);
    }
  });

  it('meets Rule-9 budget for zero-alloc multi-tile Option B window checks via @arcward/perfkit measureBudget', async () => {
    const spec = {
      ...ringSpecFromName('fauna-optb-perf', cylinderPresets.islandThree).spec,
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
          if (isFaunaRingPosInOneillWindow(spec, pos)) hits++;
        }
        return hits;
      },
      { rounds: 5, warmups: 2 },
    );
    console.info(
      `[worldgen-fauna-optionb] check(4096)=${m.ms.toFixed(4)} ms (norm=${m.normalisedMs.toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 0.5 ms / 4096 checks -> Rule-9 10x cap 5.0 ms.
    expect(m.normalisedMs).toBeLessThan(5.0);
  });

  it('blocks prototype-key leaks, caps Option B pairs, wraps extreme ts0 = 1e305 safely, and rejects array inputs', () => {
    for (const bad of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      const prof = resolveGeneratorFaunaProfile(bad);
      expect(typeof prof).toBe('object');
      expect(prof.generatorId).toBe(bad);
      expect(prof.landScale).toBe(1);
    }

    expect(resolveGeneratorFaunaProfile('  CORAL-ATOLL-V1  ').generatorId).toBe('coral-atoll-v1');
    expect(resolveFaunaProfileForSpec([] as unknown as RingSpec).generatorId).toBe('ring-v1');

    expect(MAX_FAUNA_OPTION_B_PAIRS).toBe(12);
    expect(oneillFaunaBandPairCount({ ends: 'caps', bands: 1e12 })).toBe(MAX_FAUNA_OPTION_B_PAIRS);
    expect(oneillFaunaBandPairCount({ ends: 'caps', generator: '  ONEILL-BANDED-V1  ' })).toBe(3);
    expect(oneillFaunaBandPairCount([] as unknown as RingSpec)).toBe(0);

    const spec = {
      ...ringSpecFromName('fauna-extreme-ts0', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const C = spec.circumferenceM;
    const wrapped = wrapFaunaAbsS(1e305, 12, C);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(C);
    expect(Object.is(wrapFaunaAbsS(0, -0, C), 0)).toBe(true);
    expect(isFaunaPosInOneillWindow(spec, 1e305, (3 * C) / 12 - wrapped + 12)).toBe(true);
    expect(isFaunaRingPosInOneillWindow(spec, { ts0: 1e305, s: (3 * C) / 12 - wrapped + 12 })).toBe(
      true,
    );
    expect(isFaunaPosInOneillWindow([] as unknown as RingSpec, 0, 0)).toBe(false);
    expect(isFaunaRingPosInOneillWindow(spec, [] as unknown as RingPos)).toBe(false);
  });

  it('serves a curated topopolis-v1 fauna profile distinct from oneill-habitat-v1', () => {
    const topo = resolveGeneratorFaunaProfile('topopolis-v1');
    const oneill = resolveGeneratorFaunaProfile('oneill-habitat-v1');
    expect(topo.generatorId).toBe('topopolis-v1');
    expect(topo.landScale).toBe(1.06);
    expect(topo.seaScale).toBe(1.34);
    expect(topo.airScale).toBe(1.16);
    expect(topo.constructScale).toBe(1.35);
    expect(topo).not.toEqual({ ...oneill, generatorId: 'topopolis-v1' });
  });
});
