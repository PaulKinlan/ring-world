// Unit, O'Neill Option B 3L+3W glass/mullion exclusion, 24+ generator settlement profile,
// TS/WASM parity, and @arcward/perfkit measureBudget tests for `packages/worldgen/src/models/`.
import { type RingSpec, TILE_BASE_M, tilesAround } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import { materialAt } from '../terrain/layers.ts';
import {
  isModelSitePosInOneillWindow,
  isOneillOptionBModelWindow,
  MAX_MODEL_SITE_OPTION_B_PAIRS,
  ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC,
  oneillModelSiteBandPairCount,
  resolveGeneratorModelSiteProfile,
  resolveModelSiteProfileForSpec,
  wrapModelSiteAbsS,
} from './option-b.ts';
import { clusterChanceAt, modelSitesFor } from './sites.ts';
import { setForceSitesTsFallback } from './wasm/runtime.ts';

describe('M3/M4/M5 3D Model Sites O’Neill Option B 3L+3W exclusion & 24+ generator profiles', () => {
  afterEach(() => {
    setForceSitesTsFallback(false);
  });

  it('normalizes Option B band pairs (even 6, odd 3, defaulted oneill-banded-v1) and checks multi-tile positions accurately', () => {
    const openSpec = ringSpecFromName('models-open', presets.small).spec;
    expect(oneillModelSiteBandPairCount(openSpec)).toBe(0);
    expect(isOneillOptionBModelWindow(openSpec, 0.25)).toBe(false);
    expect(isModelSitePosInOneillWindow(openSpec, 100, 12)).toBe(false);

    const optASpec = {
      ...ringSpecFromName('models-opt-a', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 0,
      generator: undefined,
    };
    expect(oneillModelSiteBandPairCount(optASpec)).toBe(0);
    expect(resolveModelSiteProfileForSpec(optASpec).generatorId).toBe('oneill-habitat-v1');

    const defaultOptBSpec = {
      ...ringSpecFromName('models-default-optb', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: undefined,
    };
    expect(resolveModelSiteProfileForSpec(defaultOptBSpec).generatorId).toBe('oneill-banded-v1');

    for (const bands of [6, 3, undefined] as const) {
      const spec = {
        ...ringSpecFromName(`models-optb-${String(bands)}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        generator: 'oneill-banded-v1' as const,
      };
      expect(oneillModelSiteBandPairCount(spec)).toBe(3);
      expect(isOneillOptionBModelWindow(spec, 1 / 12)).toBe(false);
      expect(isOneillOptionBModelWindow(spec, 3 / 12)).toBe(true);
      expect(
        isOneillOptionBModelWindow(spec, 1 / 6 - 0.01, ONEILL_MODEL_SITE_WINDOW_MARGIN_FRAC),
      ).toBe(true);

      const C = spec.circumferenceM;
      const landAbsS = (1 / 12) * C;
      const winAbsS = (3 / 12) * C;
      const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
      const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
      expect(isModelSitePosInOneillWindow(spec, landTs0, landAbsS - landTs0 * TILE_BASE_M)).toBe(
        false,
      );
      expect(isModelSitePosInOneillWindow(spec, winTs0, winAbsS - winTs0 * TILE_BASE_M)).toBe(true);
      expect(
        isModelSitePosInOneillWindow(
          spec,
          winTs0 + Math.round(C / TILE_BASE_M),
          winAbsS - winTs0 * TILE_BASE_M,
        ),
      ).toBe(true);
    }

    expect(isModelSitePosInOneillWindow(undefined, 0, 0)).toBe(false);
    expect(isModelSitePosInOneillWindow(openSpec, Number.NaN, 0)).toBe(false);
  });

  it('never places any 3D station, ruin, or prop on Option B glass strips or mullion beams across even 6 & odd 3 cylinders', () => {
    for (const bands of [6, 3]) {
      const spec = {
        ...ringSpecFromName(`models-optb-scan-${bands}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        condition: 'wrecked' as const,
        generator: 'oneill-banded-v1' as const,
      };
      const ctx = ringContext(spec);
      const nAround = tilesAround(5, spec.circumferenceM);

      let totalSites = 0;
      for (let ts = 0; ts < nAround; ts++) {
        for (let tu = -2; tu <= 2; tu++) {
          const tile = modelSitesFor(ctx, { level: 5, ts, tu });
          for (const site of tile.sites) {
            totalSites++;
            expect(isModelSitePosInOneillWindow(spec, site.pos.ts0, site.pos.s)).toBe(false);
            expect(materialAt(ctx, site.pos.ts0, site.pos.s, site.pos.u)).not.toBe(
              ctx.materialIds.foundation,
            );
            expect(site.pos.h).toBeGreaterThan(ctx.waterLevelM);
          }
        }
      }
      expect(totalSites).toBeGreaterThan(0);
    }
  });

  it('resolves tailored profiles across >= 24 live generators with bit-exact WASM vs TS parity & dry grounding', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(24);

    // Canonical ring-v1 stays strictly neutral 1.0 / 1.0.
    const ringProf = resolveGeneratorModelSiteProfile('ring-v1');
    expect(ringProf.densityScale).toBe(1);
    expect(ringProf.stationBias).toBe(1);

    for (const g of live) {
      const prof = resolveGeneratorModelSiteProfile(g.id);
      expect(prof.generatorId).toBe(g.id);
      expect(prof.densityScale).toBeGreaterThan(0.5);
      expect(prof.stationBias).toBeGreaterThan(0.5);
    }

    // Future unknown generator falls back cleanly to neutral.
    const future = resolveGeneratorModelSiteProfile('future-ring-arch-v99');
    expect(future.densityScale).toBe(1);
    expect(future.stationBias).toBe(1);

    // Distinct settlement density ordering & exact TS vs WASM parity on newest generators + Option B.
    const gardenCtx = ringContext(
      ringSpecFromName('models-order', { ...presets.small, generator: 'terraced-garden-v1' }).spec,
    );
    const iceCtx = ringContext(
      ringSpecFromName('models-order', { ...presets.small, generator: 'glacial-icecap-v1' }).spec,
    );
    expect(clusterChanceAt(gardenCtx, 3, 0)).toBeGreaterThan(clusterChanceAt(iceCtx, 3, 0));

    for (const spec of [
      {
        ...ringSpecFromName('models-parity-mangrove', {
          ...presets.small,
          generator: 'mangrove-deltas-v1',
        }).spec,
        condition: 'wrecked' as const,
      },
      {
        ...ringSpecFromName('models-parity-obsidian', {
          ...presets.small,
          generator: 'obsidian-steppes-v1',
        }).spec,
        condition: 'wrecked' as const,
      },
      {
        ...ringSpecFromName('models-parity-optb', cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands: 6,
        condition: 'wrecked' as const,
        generator: 'oneill-banded-v1' as const,
      },
    ]) {
      const ctx = ringContext(spec);
      for (let ts = 0; ts < 4; ts++) {
        setForceSitesTsFallback(false);
        const wRes = modelSitesFor(ctx, { level: 5, ts, tu: 0 });
        setForceSitesTsFallback(true);
        const tRes = modelSitesFor(ctx, { level: 5, ts, tu: 0 });
        setForceSitesTsFallback(false);
        expect(wRes.sites).toEqual(tRes.sites);
      }
    }
  });

  it('meets Rule-9 budget for zero-alloc Option B checks via @arcward/perfkit measureBudget', async () => {
    const spec = {
      ...ringSpecFromName('models-optb-perf', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const m = await measureBudget(
      () => {
        let hits = 0;
        for (let i = 0; i < 4096; i++) {
          if (isModelSitePosInOneillWindow(spec, i * 3, (i * 11) % 64)) hits++;
        }
        return hits;
      },
      { rounds: 5, warmups: 2 },
    );
    console.info(
      `[worldgen-models-optionb] check(4096)=${m.ms.toFixed(4)} ms (norm=${m.normalisedMs.toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 0.5 ms / 4096 checks -> Rule-9 10x cap 5.0 ms.
    expect(m.normalisedMs).toBeLessThan(5.0);
  });

  it('blocks prototype-key leaks, caps Option B pairs, wraps extreme ts0 = 1e305 safely, and rejects array inputs', () => {
    for (const bad of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      const prof = resolveGeneratorModelSiteProfile(bad);
      expect(typeof prof).toBe('object');
      expect(prof.generatorId).toBe(bad);
      expect(prof.densityScale).toBe(1);
      expect(prof.stationBias).toBe(1);
    }

    expect(resolveGeneratorModelSiteProfile('  TERRACED-GARDEN-V1  ').generatorId).toBe(
      'terraced-garden-v1',
    );
    expect(resolveModelSiteProfileForSpec([] as unknown as RingSpec).generatorId).toBe('ring-v1');

    expect(MAX_MODEL_SITE_OPTION_B_PAIRS).toBe(12);
    expect(oneillModelSiteBandPairCount({ ends: 'caps', bands: 1e12 })).toBe(
      MAX_MODEL_SITE_OPTION_B_PAIRS,
    );
    expect(
      oneillModelSiteBandPairCount({ ends: 'caps', bands: 0, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(oneillModelSiteBandPairCount({ ends: 'caps', generator: '  ONEILL-BANDED-V1  ' })).toBe(
      3,
    );
    expect(oneillModelSiteBandPairCount([] as unknown as RingSpec)).toBe(0);

    const spec = {
      ...ringSpecFromName('models-extreme-ts0', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const C = spec.circumferenceM;
    const wrapped = wrapModelSiteAbsS(1e305, 10, C);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(C);
    expect(Object.is(wrapModelSiteAbsS(0, -0, C), 0)).toBe(true);
    expect(isModelSitePosInOneillWindow(spec, 1e305, C / 12 - wrapped + 10)).toBe(false);
    expect(isModelSitePosInOneillWindow(spec, 1e305, (3 * C) / 12 - wrapped + 10)).toBe(true);
    expect(isModelSitePosInOneillWindow([] as unknown as RingSpec, 0, 0)).toBe(false);
  });
});
