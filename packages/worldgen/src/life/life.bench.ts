// Paired pure-JS/TS-first vs. WASM benchmark suite for `@arcward/worldgen` life, ecology,
// groves, journeys, overview, hull, telescope, and transit subsystems (#5637, Design 70).
//
// Specifically surfaces ROI on `pass2-batch` (5-kernel memory), `plants-kernel`, `overview-kernel`,
// `cylinder-overview-kernel`, `hull-kernel`, and `telescope-*-kernel` (with `transit` pure-TS).
import { BUDGETS, PLANT_TILE_LEVEL, type RingSpec } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromSeed } from '@arcward/ringspec';
import { expect, test } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import {
  createEcologyGrid,
  createEcologyGridTs,
  stepEcologyCols,
  stepEcologyColsTs,
  stepEcologyGrid,
} from '../ecology/grid.ts';
import { setForceEcologyInitWasmFallback } from '../ecology/init-wasm/runtime.ts';
import { setForceMigrationTsFallback } from '../ecology/migration-wasm/runtime.ts';
import { setCylinderOverviewWasmDisabledForTest } from '../generators/overview-wasm/runtime.ts';
import { registerAllWorldGenerators } from '../generators/registry.ts';
import { groveOverviewPatches } from '../groves/overview.ts';
import { grovePlants } from '../groves/plants.ts';
import type { Planting } from '../groves/types.ts';
import { hullSurfaceInto, hullSurfaceIntoTs } from '../hull/surface.ts';
import { createHullSurfaceSample } from '../hull/types.ts';
import { herdAt } from '../journeys/herd.ts';
import { migrationJourneys } from '../journeys/journeys.ts';
import { applyInlandWater, createOverviewInlandWater } from '../overview/inland-water.ts';
import { generateOverview, generateOverviewTs } from '../overview/overview.ts';
import { applyOverviewPlants, applyOverviewPlantsTs } from '../overview/plants/apply.ts';
import { buildOverviewPlantPalette } from '../overview/plants/palette.ts';
import { setInlandWaterWasmFallbackForTest } from '../overview/preview/wasm/index.ts';
import { clearTelescopeCache, telescopePatch } from '../telescope/patch.ts';
import { telescopeView } from '../telescope/view.ts';
import { setForceTelescopeWasmFallback } from '../telescope/wasm/runtime.ts';
import { getTransitLayout } from '../transit/lattice.ts';
import { findTransitRoute } from '../transit/route.ts';
import { placePlants } from './placement/place.ts';
import { setPass2BatchWasmDisabledForTest } from './placement/wasm/pass2-batch/runtime.ts';
import { setPlacementWasmDisabledForTest } from './placement/wasm/runtime.ts';
import { growTree } from './shapes/grow.ts';
import { setShapesWasmEnabled } from './shapes/wasm/runtime.ts';
import { generateTreeOfLife } from './tree-of-life/assemblage.ts';
import { setLifePass2WasmEnabled } from './wasm/runtime.ts';

registerAllWorldGenerators();

const BENCH_OPTS = { time: 40, warmupTime: 10 } as const;
const SMALL_SPEC: RingSpec = ringSpecFromSeed(0x2026_5637n, 'small', presets.small).spec;
const SMALL_V2_SPEC: RingSpec = { ...SMALL_SPEC, terrainVersion: 2 };
const ORBITAL_SPEC: RingSpec = ringSpecFromSeed(0x2026_5639n, 'orbital', presets.orbital).spec;
const ONEILL_SPEC: RingSpec = ringSpecFromSeed(
  0x2026_5638n,
  'orbital',
  cylinderPresets.islandThreeBanded,
).spec;

let sink = 0;

function printLifeRow(
  label: string,
  tsUs: number,
  wasmUs: number,
  ramNote: string,
  budgetNote: string,
): void {
  const speedup = wasmUs > 0 ? tsUs / wasmUs : 0;
  const verdict =
    wasmUs <= 0
      ? 'PURE_TS_ONLY'
      : speedup < 1.35
        ? 'JS_WINS_REVERT'
        : speedup < 2.5
          ? 'CONSOLIDATE_SHARED'
          : 'WAT_KEEP';
  console.log(
    `worldgen-life\t${label.padEnd(26)}\tts ${tsUs.toFixed(1).padStart(8)} us\twasm ${wasmUs > 0 ? wasmUs.toFixed(1).padStart(8) : '     n/a'} us\t${speedup > 0 ? `${speedup.toFixed(2).padStart(5)}x` : '   n/a'}\t${ramNote.padEnd(16)}\t${budgetNote}\t-> ${verdict}`,
  );
}

test('life/placement, shapes, groves, ecology & journeys (pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const ctx = ringContext(SMALL_SPEC);
  const ctxV2 = ringContext(SMALL_V2_SPEC);
  const tree = generateTreeOfLife(SMALL_SPEC);
  const plantKey = {
    level: PLANT_TILE_LEVEL,
    ts: Math.floor(ctx.tilesAround0 * 0.25) >>> PLANT_TILE_LEVEL,
    tu: 0,
  };
  const firstTreeIdx = tree.species.findIndex((s) => s.plant?.kind === 'tree');
  const plantSpecies = tree.species[Math.max(0, firstTreeIdx)]?.plant;
  if (!plantSpecies) throw new Error('expected at least one tree plant species');
  const plantings: Planting[] = [
    {
      id: 'grove-bench-1',
      speciesIndex: Math.max(0, firstTreeIdx),
      pos: { ts0: Math.floor(ctx.tilesAround0 * 0.25), s: 20, u: 120 },
      plantedAtS: 0,
    },
  ];
  const gridTs = createEcologyGridTs(ctx, tree, { maxCells: 512 });
  const gridWasm = createEcologyGrid(ctx, tree, { maxCells: 512 });
  const overview = generateOverview(ctx, 256, 32);

  try {
    const r = await bench.compare(
      bench('placePlants-L2 pure-ts', () => {
        setPlacementWasmDisabledForTest(true);
        setPass2BatchWasmDisabledForTest(true);
        setLifePass2WasmEnabled(false);
        const tile = placePlants(ctx, plantKey);
        sink += tile.count;
      }),
      bench('placePlants-L2 wasm', () => {
        setPlacementWasmDisabledForTest(false);
        setPass2BatchWasmDisabledForTest(false);
        setLifePass2WasmEnabled(true);
        const tile = placePlants(ctx, plantKey);
        sink += tile.count;
      }),
      bench('placePlants-L2-v2 pure-ts', () => {
        setPlacementWasmDisabledForTest(true);
        setPass2BatchWasmDisabledForTest(true);
        setLifePass2WasmEnabled(false);
        const tile = placePlants(ctxV2, plantKey);
        sink += tile.count;
      }),
      bench('placePlants-L2-v2 wasm', () => {
        setPlacementWasmDisabledForTest(false);
        setPass2BatchWasmDisabledForTest(false);
        setLifePass2WasmEnabled(true);
        const tile = placePlants(ctxV2, plantKey);
        sink += tile.count;
      }),
      bench('growTree pure-ts', () => {
        setShapesWasmEnabled(false);
        const mesh = growTree(plantSpecies, 0, SMALL_SPEC.seed, 0);
        sink += mesh.indices.length;
      }),
      bench('growTree wasm', () => {
        setShapesWasmEnabled(true);
        const mesh = growTree(plantSpecies, 0, SMALL_SPEC.seed, 0);
        sink += mesh.indices.length;
      }),
      bench('groves: plants+overview pure-ts', () => {
        const gp = grovePlants(ctx, plantings, plantKey, 3600 * 24 * 30);
        const patches = groveOverviewPatches(ctx, overview, plantings, 3600 * 24 * 30);
        sink += gp.count + patches.length;
      }),
      bench('ecology: createGrid pure-ts', () => {
        setForceEcologyInitWasmFallback(true);
        sink += createEcologyGridTs(ctx, tree, { maxCells: 512 }).current.length;
      }),
      bench('ecology: createGrid wasm', () => {
        setForceEcologyInitWasmFallback(false);
        sink += createEcologyGrid(ctx, tree, { maxCells: 512 }).current.length;
      }),
      bench('ecology: stepCols pure-ts', () => {
        setForceMigrationTsFallback(true);
        stepEcologyColsTs(gridTs, 0, Math.min(8, gridTs.layout.cols));
        sink += gridTs.current[0] ?? 0;
      }),
      bench('ecology: stepCols wasm', () => {
        setForceMigrationTsFallback(false);
        stepEcologyCols(gridWasm, 0, Math.min(8, gridWasm.layout.cols));
        sink += gridWasm.current[0] ?? 0;
      }),
      bench('ecology: full stepGrid', () => {
        stepEcologyGrid(gridWasm);
        sink += gridWasm.stepIndex;
      }),
      bench('journeys: migrate+herd pure-ts', () => {
        const js = migrationJourneys(ctx, 1);
        const h = js[0] ? herdAt(js[0], 100) : null;
        sink += js.length + (h ? h.pos.s : 0);
      }),
      BENCH_OPTS,
    );

    printLifeRow(
      'life/placePlants-L2',
      r.get('placePlants-L2 pure-ts').latency.mean * 1000,
      r.get('placePlants-L2 wasm').latency.mean * 1000,
      'pass2-batch+pass2',
      'L2-256m-tile',
    );
    printLifeRow(
      'life/placePlants-L2-v2',
      r.get('placePlants-L2-v2 pure-ts').latency.mean * 1000,
      r.get('placePlants-L2-v2 wasm').latency.mean * 1000,
      'pass2-batch-v2',
      'L2-256m-v2',
    );
    printLifeRow(
      'life/growTree',
      r.get('growTree pure-ts').latency.mean * 1000,
      r.get('growTree wasm').latency.mean * 1000,
      'shapes-kernel',
      'tree-mesh',
    );
    printLifeRow(
      'groves/plants+overview',
      r.get('groves: plants+overview pure-ts').latency.mean * 1000,
      0,
      '0-wasm',
      'pure-ts',
    );
    printLifeRow(
      'ecology/createGrid',
      r.get('ecology: createGrid pure-ts').latency.mean * 1000,
      r.get('ecology: createGrid wasm').latency.mean * 1000,
      'init-kernel',
      'grid-512',
    );
    printLifeRow(
      'ecology/stepCols',
      r.get('ecology: stepCols pure-ts').latency.mean * 1000,
      r.get('ecology: stepCols wasm').latency.mean * 1000,
      'step+migration',
      'cols-8',
    );
    printLifeRow(
      'journeys/migration',
      r.get('journeys: migrate+herd pure-ts').latency.mean * 1000,
      0,
      '0-wasm',
      'pure-ts',
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setPlacementWasmDisabledForTest(false);
    setPass2BatchWasmDisabledForTest(false);
    setLifePass2WasmEnabled(true);
    setShapesWasmEnabled(true);
    setForceEcologyInitWasmFallback(false);
    setForceMigrationTsFallback(false);
  }
});

test('overview, plants-overlay, hull, telescope & transit (pure-ts FIRST vs wasm)', async ({
  bench,
}) => {
  const ctx = ringContext(SMALL_SPEC);
  const oneillCtx = ringContext(ONEILL_SPEC);
  const tree = generateTreeOfLife(SMALL_SPEC);
  const grid = createEcologyGrid(ctx, tree, { maxCells: 512 });
  const palette = buildOverviewPlantPalette(tree, grid);
  const baseOv = generateOverview(ctx, 512, 32);
  const targetOv = {
    ringKey: baseOv.ringKey,
    width: baseOv.width,
    height: baseOv.height,
    rows: baseOv.rows,
    albedo: new Uint8Array(baseOv.albedo.length),
    heights: new Float32Array(baseOv.heights.length),
  };
  const inland = createOverviewInlandWater(ctx, baseOv.width, baseOv.height);
  // Sparse patches with a lake interior and a fringe below the half-texel cutoff.
  const texelArea = inland.texelS * inland.texelU;
  for (let i = 0; i + 1 < inland.coverM2.length; i += 17) {
    inland.coverM2[i] = texelArea * 0.75;
    inland.coverM2[i + 1] = texelArea * 0.25;
    inland.levelM.fill((baseOv.heights[i] as number) - 1, i, i + 2);
  }
  const waterBand = { ...baseOv, albedo: baseOv.albedo.slice(), heights: baseOv.heights.slice() };
  function applyWater(forceTs: boolean): boolean {
    setInlandWaterWasmFallbackForTest(forceTs);
    waterBand.albedo.set(baseOv.albedo);
    waterBand.heights.set(baseOv.heights);
    inland.stamped.fill(0);
    return applyInlandWater(inland, waterBand);
  }
  const hullSample = createHullSurfaceSample();
  const hullPos = { ts0: Math.floor(ctx.tilesAround0 * 0.25), s: 12, u: 120 };
  const telPlace = { ts0: Math.floor(ctx.tilesAround0 * 0.25), s: 12, u: 0 };
  const orbitalCtx = ringContext(ORBITAL_SPEC);
  const oLayout = getTransitLayout(orbitalCtx);
  const st0 = `st:1:${oLayout.cellU[0] ?? 0}`;
  const st1 = `st:${Math.floor(oLayout.cellsS / 2)}:${oLayout.cellU[oLayout.rowCount - 1] ?? 0}`;
  findTransitRoute(orbitalCtx, st0, st1);

  try {
    // Reject empty or mismatched fixtures before timing either implementation.
    for (const forceTs of [true, false]) {
      expect(applyWater(forceTs)).toBe(true);
      expect(inland.stamped.includes(1)).toBe(true);
    }
    const r = await bench.compare(
      bench('overview(512x32) pure-ts', () => {
        sink += generateOverviewTs(ctx, 512, 32).heights[0] ?? 0;
      }),
      bench('overview(512x32) wasm', () => {
        sink += generateOverview(ctx, 512, 32).heights[0] ?? 0;
      }),
      bench('cylinderOverview pure-ts', () => {
        setCylinderOverviewWasmDisabledForTest(true);
        sink += generateOverview(oneillCtx, 256, 16, [0, 8]).heights[0] ?? 0;
      }),
      bench('cylinderOverview wasm', () => {
        setCylinderOverviewWasmDisabledForTest(false);
        sink += generateOverview(oneillCtx, 256, 16, [0, 8]).heights[0] ?? 0;
      }),
      bench('applyOverviewPlants pure-ts', () => {
        sink += applyOverviewPlantsTs(baseOv, targetOv, grid, palette, ctx.waterLevelM) ? 1 : 0;
      }),
      bench('applyOverviewPlants wasm', () => {
        sink += applyOverviewPlants(baseOv, targetOv, grid, palette, ctx.waterLevelM) ? 1 : 0;
      }),
      bench('applyInlandWater pure-ts', () => {
        sink += applyWater(true) ? 1 : 0;
      }),
      bench('applyInlandWater wasm', () => {
        sink += applyWater(false) ? 1 : 0;
      }),
      bench('hullSurfaceInto pure-ts', () => {
        hullSurfaceIntoTs(ctx, hullPos, 'fine', hullSample);
        sink += hullSample.heightM;
      }),
      bench('hullSurfaceInto wasm', () => {
        hullSurfaceInto(ctx, hullPos, 'fine', hullSample);
        sink += hullSample.heightM;
      }),
      bench('telescope(view+patch) pure-ts', () => {
        setForceTelescopeWasmFallback(true);
        clearTelescopeCache();
        const v = telescopeView(ctx, telPlace, 24_000, 0);
        const p = telescopePatch(ctx, telPlace, 24_000, 0);
        sink += v.heights.length + p.heights.length;
      }),
      bench('telescope(view+patch) wasm', () => {
        setForceTelescopeWasmFallback(false);
        clearTelescopeCache();
        const v = telescopeView(ctx, telPlace, 24_000, 0);
        const p = telescopePatch(ctx, telPlace, 24_000, 0);
        sink += v.heights.length + p.heights.length;
      }),
      bench('transit(route-orbital) pure-ts', () => {
        const rt = findTransitRoute(orbitalCtx, st0, st1);
        sink += rt ? rt.hops.length : 0;
      }),
      BENCH_OPTS,
    );

    printLifeRow(
      'overview/generate(512x32)',
      r.get('overview(512x32) pure-ts').latency.mean * 1000,
      r.get('overview(512x32) wasm').latency.mean * 1000,
      'overview-kernel',
      `budget=${BUDGETS.overviewMs * 1000}us`,
    );
    printLifeRow(
      'overview/cylinder-band',
      r.get('cylinderOverview pure-ts').latency.mean * 1000,
      r.get('cylinderOverview wasm').latency.mean * 1000,
      'cyl-overview',
      'oneill-band',
    );
    printLifeRow(
      'overview/applyPlants',
      r.get('applyOverviewPlants pure-ts').latency.mean * 1000,
      r.get('applyOverviewPlants wasm').latency.mean * 1000,
      'plants-kernel',
      'overview-overlay',
    );
    printLifeRow(
      'overview/inlandWater',
      r.get('applyInlandWater pure-ts').latency.mean * 1000,
      r.get('applyInlandWater wasm').latency.mean * 1000,
      'inland-water',
      'overview-water',
    );
    printLifeRow(
      'hull/hullSurfaceInto',
      r.get('hullSurfaceInto pure-ts').latency.mean * 1000,
      r.get('hullSurfaceInto wasm').latency.mean * 1000,
      'hull-kernel',
      'underside',
    );
    printLifeRow(
      'telescope/view+patch',
      r.get('telescope(view+patch) pure-ts').latency.mean * 1000,
      r.get('telescope(view+patch) wasm').latency.mean * 1000,
      'tel-base+compose',
      'far-zoom',
    );
    const transitUs = r.get('transit(route-orbital) pure-ts').latency.mean * 1000;
    console.log(
      `worldgen-life\t${'transit/route(orbital)'.padEnd(28)}\tts ${transitUs.toFixed(1).padStart(8)} us\t${'a-star-route'.padEnd(14)}\t-> TS_ONLY`,
    );
    expect(Number.isFinite(sink)).toBe(true);
  } finally {
    setCylinderOverviewWasmDisabledForTest(false);
    setInlandWaterWasmFallbackForTest(false);
    setForceTelescopeWasmFallback(false);
  }
});
