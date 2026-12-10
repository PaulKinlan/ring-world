// Tests for 26-generator curated subsurface profiles, non-default WorldGenerator volume dispatch,
// and unbreakable O'Neill Option B 3L+3W glass-hull protection (`packages/worldgen/src/volume/**`).
import { DEFAULT_WORLD_GENERATOR, normalisePos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { listWorldGenerators } from '../generators/registry.ts';
import { heightAt, materialAt } from '../terrain/layers.ts';
import { baseDensityAt, fillPaddedChunk, sampleVolumeInto } from './field.ts';
import { baseFoundationHeightAt, foundationHeightAt, subsurfaceMaterialAt } from './foundation.ts';
import { groundWithVolume } from './ground.ts';
import {
  DEFAULT_VOLUME_OPTION_B_BAND_PAIRS,
  GENERATOR_SUBSURFACE_PROFILES,
  hasCuratedSubsurfaceProfile,
  isVolumePhaseInOptionBWindow,
  isVolumePosInOneillOptionBWindow,
  MAX_VOLUME_OPTION_B_PAIRS,
  resolveSubsurfaceProfile,
  resolveSubsurfaceProfileForSpec,
  resolveVolumeOptionBBandPairs,
  VOLUME_PROFILE_GENERATORS,
  wrapVolumeAbsS,
} from './profiles.ts';
import { raycastVolume } from './raycast.ts';
import { createVolumeStore } from './store.ts';
import type { VolumeSample } from './types.ts';
import { evalBaseFoundationWasm, setForceVolumeTsFallback } from './wasm/index.ts';

function makeSpec(
  name: string,
  preset?: Parameters<typeof ringSpecFromName>[1],
  overrides: Partial<RingSpec> = {},
): RingSpec {
  const base = structuredClone(ringSpecFromName(name, preset).spec);
  return { ...base, ...overrides };
}

describe('volume 26-generator subsurface profiles & Option B hull honesty', () => {
  it('provides curated 26/26 subsurface profiles with prototype-key safety and 27+ fallback', () => {
    const registeredIds = listWorldGenerators().map((g) => g.id);
    expect(registeredIds.length).toBeGreaterThanOrEqual(26);
    expect(VOLUME_PROFILE_GENERATORS.length).toBe(registeredIds.length);
    for (const id of registeredIds) {
      expect(hasCuratedSubsurfaceProfile(id), id).toBe(true);
      const p = resolveSubsurfaceProfile(id);
      expect(p.generatorId).toBe(id);
      expect(p.skinStratumLabel.length).toBeGreaterThan(4);
      expect(p.mantleStratumLabel.length).toBeGreaterThan(4);
      expect(p.hullStratumLabel.length).toBeGreaterThan(4);
      expect(p.digHardness).toBeGreaterThanOrEqual(0.5);
      expect(p.digHardness).toBeLessThanOrEqual(2.0);
      expect(p.coverDepthScale).toBeGreaterThanOrEqual(0.5);
      expect(p.coverDepthScale).toBeLessThanOrEqual(1.8);
    }

    // Explicit spot checks for the latest generators (#3540) and Option B banded hull.
    expect(GENERATOR_SUBSURFACE_PROFILES['oneill-banded-v1']?.hasSurfaceHullStrips).toBe(true);
    expect(GENERATOR_SUBSURFACE_PROFILES['bioluminescent-fjords-v1']?.skinStratumLabel).toContain(
      'Phosphor',
    );
    expect(GENERATOR_SUBSURFACE_PROFILES['redwood-calderas-v1']?.skinStratumLabel).toContain(
      'Redwood',
    );

    // Prototype keys must never match curated profiles.
    for (const bad of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      expect(hasCuratedSubsurfaceProfile(bad), bad).toBe(false);
      const fallback = resolveSubsurfaceProfile(bad);
      expect(fallback.generatorId).toBe(bad);
      expect(fallback.digHardness).toBe(1.0);
      expect(fallback.coverDepthScale).toBe(1.0);
    }

    // Future 27+ generator id gets deterministic neutral fallback.
    expect(hasCuratedSubsurfaceProfile('crystal-spire-v1')).toBe(false);
    const future = resolveSubsurfaceProfile('crystal-spire-v1');
    expect(future.generatorId).toBe('crystal-spire-v1');
    expect(future.digHardness).toBe(1.0);
    expect(future.hasSurfaceHullStrips).toBe(false);

    // Omitted generator on closed O'Neill cylinders mirrors resolveNonDefaultGenerator.
    expect(
      resolveSubsurfaceProfileForSpec({ ends: 'caps', bands: 6, generator: undefined }).generatorId,
    ).toBe('oneill-banded-v1');
    expect(
      resolveSubsurfaceProfileForSpec({ ends: 'caps', bands: 1, generator: undefined }).generatorId,
    ).toBe('oneill-habitat-v1');
    expect(
      resolveSubsurfaceProfileForSpec({ ends: 'rim', bands: 6, generator: undefined }).generatorId,
    ).toBe(DEFAULT_WORLD_GENERATOR);
  });

  it('normalizes Option B 3L+3W band counts and multi-tile window coordinates accurately', () => {
    expect(DEFAULT_VOLUME_OPTION_B_BAND_PAIRS).toBe(3);
    expect(resolveVolumeOptionBBandPairs(null)).toBe(0);
    expect(resolveVolumeOptionBBandPairs({ ends: 'rim', bands: 6 })).toBe(0);
    expect(resolveVolumeOptionBBandPairs({ ends: 'caps', bands: 1 })).toBe(0);
    expect(resolveVolumeOptionBBandPairs({ ends: 'caps', bands: 6 })).toBe(3);
    expect(resolveVolumeOptionBBandPairs({ ends: 'caps', bands: 3 })).toBe(3);
    expect(resolveVolumeOptionBBandPairs({ ends: 'caps', generator: 'oneill-banded-v1' })).toBe(3);
    expect(
      resolveVolumeOptionBBandPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(3);

    expect(isVolumePhaseInOptionBWindow(0.25)).toBe(false);
    expect(isVolumePhaseInOptionBWindow(0.75)).toBe(true);
    expect(isVolumePhaseInOptionBWindow(0.49, 0.02)).toBe(true);
    expect(isVolumePhaseInOptionBWindow(Number.NaN)).toBe(false);

    const bandedSpec = makeSpec('vol-optb-coords', presets.oneill, {
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });
    const c = bandedSpec.circumferenceM;
    // Land center of pair 0: sAbsM = (0.25 / 3) * C -> multi-tile ts0 + s.
    const landAbsS = (0.25 / 3) * c;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    const landS = landAbsS - landTs0 * TILE_BASE_M;
    expect(isVolumePosInOneillOptionBWindow(bandedSpec, { ts0: landTs0, s: landS })).toBe(false);

    // Window center of pair 1: sAbsM = (1.75 / 3) * C -> strictly multi-tile.
    const winAbsS = (1.75 / 3) * c;
    const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
    const winS = winAbsS - winTs0 * TILE_BASE_M;
    expect(winTs0).toBeGreaterThan(0);
    expect(isVolumePosInOneillOptionBWindow(bandedSpec, { ts0: winTs0, s: winS })).toBe(true);

    // Option A & open rings never flag Option B windows.
    const optASpec = makeSpec('vol-opta', presets.oneill, {
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
    });
    expect(isVolumePosInOneillOptionBWindow(optASpec, { ts0: winTs0, s: winS })).toBe(false);
  });

  it('locks O-Neill Option B glass bays as unbreakable structural foundation (0-ULP TS/WASM parity) while keeping land strips diggable', () => {
    const bandedSpec = makeSpec('vol-optb-hull', presets.oneill, {
      ends: 'caps',
      bands: 6,
      condition: 'pristine',
      generator: 'oneill-banded-v1',
    });
    const ctx = ringContext(bandedSpec);
    expect(ctx.foundationBandM).toBe(0);

    const c = bandedSpec.circumferenceM;
    // Center of window bay 0 (phase = 0.75): recessed -8 m glass deck with foundation material.
    const winAbsS = (0.75 / 3) * c;
    const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
    const winS = winAbsS - winTs0 * TILE_BASE_M;
    const winH = heightAt(ctx, winTs0, winS, 0);
    expect(winH).toBeLessThan(0);
    expect(materialAt(ctx, winTs0, winS, 0)).toBe(ctx.materialIds.foundation);

    // Foundation locks flush to the structural glass hull in BOTH WASM and TS fallback.
    const fWasm = foundationHeightAt(ctx, winTs0, winS, 0);
    expect(fWasm).toBe(winH);
    expect(evalBaseFoundationWasm(ctx, winTs0, winS, 0, winH)).toBe(winH);
    setForceVolumeTsFallback(true);
    let fTs = Number.NaN;
    try {
      fTs = baseFoundationHeightAt(ctx, winTs0, winS, 0, winH);
    } finally {
      setForceVolumeTsFallback(false);
    }
    expect(fTs).toBe(winH);

    // Subsurface & sampleVolumeInto classify the glass bay as foundation (never sand!).
    expect(subsurfaceMaterialAt(ctx, winTs0, winS, 0, winH, winH)).toBe(ctx.materialIds.foundation);
    const store = createVolumeStore(ctx);
    const sample: VolumeSample = { densityM: 0, material: 0 };
    sampleVolumeInto(ctx, store, winTs0, winS, 0, winH, sample);
    expect(sample.densityM).toBe(0);
    expect(sample.material).toBe(ctx.materialIds.foundation);

    // Attempting to dig directly into the glass bay hits unbreakable foundation and cannot breach it.
    const digGlass = store.applyBrush({
      kind: 'dig',
      centre: normalisePos({ ts0: winTs0, s: winS, u: 0, h: winH }, c),
      radiusM: 4,
      strength: 1,
    });
    expect(digGlass.hitFoundation).toBe(true);
    expect(digGlass.clampedVoxels).toBeGreaterThan(0);

    // fillPaddedChunk over the glass bay matches WASM vs TS bit-for-bit and classifies as foundation.
    const winCs = Math.floor((winTs0 * TILE_BASE_M + winS) / 16);
    const winCh = Math.floor(winH / 16);
    const padWasm = fillPaddedChunk(ctx, store, { cs: winCs, cu: 0, ch: winCh });
    setForceVolumeTsFallback(true);
    let padTs: ReturnType<typeof fillPaddedChunk>;
    try {
      padTs = fillPaddedChunk(ctx, store, { cs: winCs, cu: 0, ch: winCh });
    } finally {
      setForceVolumeTsFallback(false);
    }
    expect(padWasm.sdf).toEqual(padTs.sdf);
    expect(padWasm.material).toEqual(padTs.material);
    // At least one solid hull voxel inside the chunk must carry foundation material (not sand).
    let foundHullVoxels = 0;
    for (let i = 0; i < padWasm.material.length; i++) {
      if ((padWasm.sdf[i] as number) >= 0 && padWasm.material[i] === ctx.materialIds.foundation) {
        foundHullVoxels++;
      }
    }
    expect(foundHullVoxels).toBeGreaterThan(0);

    // Meanwhile, on a land strip interior (phase = 0.25), digging carves cleanly into soil/rock!
    const landAbsS = (0.25 / 3) * c;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    const landS = landAbsS - landTs0 * TILE_BASE_M;
    const landH = heightAt(ctx, landTs0, landS, 120);
    const landFound = foundationHeightAt(ctx, landTs0, landS, 120);
    expect(landFound).toBeLessThan(landH - 2);
    const landStore = createVolumeStore(ctx);
    const digLand = landStore.applyBrush({
      kind: 'dig',
      centre: normalisePos({ ts0: landTs0, s: landS, u: 120, h: landH - 1 }, c),
      radiusM: 4,
      strength: 1,
    });
    expect(digLand.touched.length).toBeGreaterThan(0);
    const gv = groundWithVolume(ctx, landStore);
    expect(gv.heightAt(landTs0, landS, 120)).toBeLessThan(landH - 1.5);
  });

  it('dispatches non-default world generators accurately across baseDensityAt, raycastVolume, fillPaddedChunk, and VolumeStore', () => {
    for (const genId of ['bioluminescent-fjords-v1', 'redwood-calderas-v1'] as const) {
      const spec = makeSpec(`vol-gen-${genId}`, presets.small, { generator: genId });
      const ctx = ringContext(spec);
      const store = createVolumeStore(ctx);

      const ts0 = 3;
      const s = 22.5;
      const u = 180;
      const expectedH = heightAt(ctx, ts0, s, u);
      const expectedMat = materialAt(ctx, ts0, s, u);
      expect(baseDensityAt(ctx, ts0, s, u, expectedH)).toBe(0);

      // Untouched raycast straight down hits the custom generator's true surface elevation & material.
      const hit = raycastVolume(ctx, store, { ts0, s, u, h: expectedH + 25 }, [0, 0, -1], 60);
      expect(hit.hit, genId).toBe(true);
      expect(Math.abs(hit.pos.h - expectedH), genId).toBeLessThan(0.05);
      expect(hit.material, genId).toBe(expectedMat);

      // Digging at the custom generator's true ground elevation carves and lowers groundWithVolume.
      const edit = store.applyBrush({
        kind: 'dig',
        centre: normalisePos({ ts0, s, u, h: expectedH - 1 }, spec.circumferenceM),
        radiusM: 4.5,
        strength: 1,
      });
      expect(edit.touched.length, genId).toBeGreaterThan(0);
      const gv = groundWithVolume(ctx, store);
      expect(gv.heightAt(ts0, s, u), genId).toBeLessThan(expectedH - 1.5);

      // fillPaddedChunk WASM vs TS parity holds bit-for-bit on custom generators too.
      const key = edit.touched[0];
      if (!key) throw new Error(`expected edited chunk for ${genId}`);
      const padWasm = fillPaddedChunk(ctx, store, key);
      setForceVolumeTsFallback(true);
      let padTs: ReturnType<typeof fillPaddedChunk>;
      try {
        padTs = fillPaddedChunk(ctx, store, key);
      } finally {
        setForceVolumeTsFallback(false);
      }
      expect(padWasm.sdf, `${genId}:sdf`).toEqual(padTs.sdf);
      expect(padWasm.material, `${genId}:mat`).toEqual(padTs.material);
    }
  });

  it('meets Rule-9 <= 10x CPU budget for Option B hull checks and subsurface profile lookups', async () => {
    const bandedSpec = makeSpec('vol-profile-budget', presets.oneill, {
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });
    const budget = await measureBudget(
      () => {
        let hits = 0;
        for (let i = 0; i < 4000; i++) {
          const p = resolveSubsurfaceProfile(
            VOLUME_PROFILE_GENERATORS[i % VOLUME_PROFILE_GENERATORS.length] as string,
          );
          if (
            isVolumePosInOneillOptionBWindow(bandedSpec, { ts0: i % 200, s: (i * 7) % 64 }) &&
            p.digHardness > 0
          ) {
            hits++;
          }
        }
        return hits;
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    console.log(
      `[volume-profiles] 4000 lookups: ${budget.normalisedMs.toFixed(3)} ms (runner=${budget.runnerFactor.toFixed(2)})`,
    );
    // Real budget: <= 2.0 ms for 4,000 profile + Option B checks; Rule-9 CI guard 10x (20 ms).
    expect(budget.normalisedMs).toBeLessThan(20);
  });

  it('normalizes mixed-case ids, wraps extreme ts0 = 1e305 safely, and rejects array inputs', () => {
    expect(MAX_VOLUME_OPTION_B_PAIRS).toBe(12);
    expect(hasCuratedSubsurfaceProfile('  OBSIDIAN-STEPPES-V1  ')).toBe(true);
    expect(resolveSubsurfaceProfile('  OBSIDIAN-STEPPES-V1  ').generatorId).toBe(
      'obsidian-steppes-v1',
    );
    expect(resolveVolumeOptionBBandPairs({ ends: 'caps', generator: '  ONEILL-BANDED-V1  ' })).toBe(
      3,
    );
    expect(resolveVolumeOptionBBandPairs({ ends: 'caps', bands: 1e12 })).toBe(
      MAX_VOLUME_OPTION_B_PAIRS,
    );
    expect(resolveVolumeOptionBBandPairs([] as unknown as RingSpec)).toBe(0);
    expect(resolveSubsurfaceProfileForSpec([] as unknown as RingSpec).generatorId).toBe(
      DEFAULT_WORLD_GENERATOR,
    );

    const bandedSpec = makeSpec('vol-extreme-ts0', presets.oneill, {
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });
    const c = bandedSpec.circumferenceM;
    const wrapped = wrapVolumeAbsS(1e305, 6, c);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(c);
    expect(Object.is(wrapVolumeAbsS(0, -0, c), 0)).toBe(true);
    expect(
      isVolumePosInOneillOptionBWindow(bandedSpec, { ts0: 1e305, s: c / 12 - wrapped + 6 }),
    ).toBe(false);
    expect(
      isVolumePosInOneillOptionBWindow(bandedSpec, { ts0: 1e305, s: (3 * c) / 12 - wrapped + 6 }),
    ).toBe(true);
    expect(isVolumePosInOneillOptionBWindow([] as unknown as RingSpec, { ts0: 0, s: 0 })).toBe(
      false,
    );
    expect(
      isVolumePosInOneillOptionBWindow(
        bandedSpec,
        [] as unknown as { readonly ts0: number; readonly s: number },
      ),
    ).toBe(false);
  });
});
