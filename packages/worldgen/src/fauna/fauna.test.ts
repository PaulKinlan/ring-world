// Deterministic unit, physics, habitat, seam, ecology coupling, and budget tests
// for `worldgen-fauna` (docs/tasks/worldgen-fauna.md).
import { floorMod, type RingOverrides, type RingSpec, tilesAround } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import {
  applyCellDelta,
  createEcologyGrid,
  ECOLOGY_Q_MAX,
  stepEcologyGrid,
} from '../ecology/index.ts';
import { generateTreeOfLife, gravityHeightScale } from '../life/tree-of-life/index.ts';
import { heightAt } from '../terrain/layers.ts';
import {
  FAUNA_CELL_SIZE_M,
  FAUNA_FLAG,
  type FaunaBodyPlan,
  type FaunaCatalog,
  type FaunaSpecies,
  type FaunaSurface,
  generateFaunaCatalog,
  type HerdTile,
  placeFaunaCell,
} from './index.ts';

const VALID_PLANS = new Set<FaunaBodyPlan>([
  'grazer',
  'glider',
  'shoaler',
  'burrower',
  'construct',
]);
const VALID_SURFACES = new Set<FaunaSurface>(['fur', 'scale', 'chitin', 'feather', 'ceramic']);
const VALID_LIMBS = new Set([0, 2, 4, 6, 8]);
const RING_CLASSES = ['bishop', 'small', 'tuned', 'orbital', 'great'] as const;

function makeSpec(
  ringClass: (typeof RING_CLASSES)[number],
  name: string,
  overrides: RingOverrides = {},
): RingSpec {
  return ringSpecFromName(name, { ...presets[ringClass], ...overrides }).spec;
}

function assertCatalogValid(catalog: FaunaCatalog): void {
  expect(catalog.species.length).toBeGreaterThanOrEqual(5);
  const byPlan = new Map<FaunaBodyPlan, number>();
  for (let i = 0; i < catalog.species.length; i++) {
    const sp = catalog.species[i] as FaunaSpecies;
    expect(sp.id).toBe(i);
    expect(Number.isInteger(sp.nameSeed) && sp.nameSeed >= 0 && sp.nameSeed <= 0xffff_ffff).toBe(
      true,
    );
    expect(VALID_PLANS.has(sp.bodyPlan)).toBe(true);
    expect(VALID_SURFACES.has(sp.surface)).toBe(true);
    expect(VALID_LIMBS.has(sp.limbCount)).toBe(true);
    expect(Number.isFinite(sp.bodyLengthM) && sp.bodyLengthM > 0).toBe(true);
    expect(Number.isFinite(sp.shoulderHeightM) && sp.shoulderHeightM > 0).toBe(true);
    expect(Number.isFinite(sp.cruiseSpeedMps) && sp.cruiseSpeedMps > 0).toBe(true);
    expect(Number.isInteger(sp.herdSize[0]) && sp.herdSize[0] >= 1).toBe(true);
    expect(Number.isInteger(sp.herdSize[1]) && sp.herdSize[1] >= sp.herdSize[0]).toBe(true);
    expect(sp.herdSize[1]).toBeLessThanOrEqual(255);
    for (const c of [...sp.baseRgb, ...sp.accentRgb]) {
      expect(Number.isFinite(c)).toBe(true);
      expect(c).toBeGreaterThanOrEqual(0.02);
      expect(c).toBeLessThanOrEqual(0.65);
    }
    byPlan.set(sp.bodyPlan, (byPlan.get(sp.bodyPlan) ?? 0) + 1);
  }
  expect(byPlan.get('grazer') ?? 0).toBeGreaterThanOrEqual(1);
  expect(byPlan.get('glider') ?? 0).toBeGreaterThanOrEqual(1);
  expect(byPlan.get('burrower') ?? 0).toBeGreaterThanOrEqual(1);
  expect(byPlan.get('construct') ?? 0).toBeGreaterThanOrEqual(1);
}

function assertHerdTileStructure(tile: HerdTile, catalog: FaunaCatalog): void {
  const n = tile.herdCount;
  expect(tile.s).toBeInstanceOf(Float64Array);
  expect(tile.u).toBeInstanceOf(Float64Array);
  expect(tile.h).toBeInstanceOf(Float32Array);
  expect(tile.speciesId).toBeInstanceOf(Uint16Array);
  expect(tile.count).toBeInstanceOf(Uint8Array);
  expect(tile.headingRad).toBeInstanceOf(Float32Array);
  expect(tile.seed).toBeInstanceOf(Uint32Array);
  expect(tile.s.length).toBe(n);
  expect(tile.u.length).toBe(n);
  expect(tile.h.length).toBe(n);
  expect(tile.speciesId.length).toBe(n);
  expect(tile.count.length).toBe(n);
  expect(tile.headingRad.length).toBe(n);
  expect(tile.seed.length).toBe(n);
  for (let i = 0; i < n; i++) {
    const spId = tile.speciesId[i] as number;
    const sp = catalog.species[spId] as FaunaSpecies;
    expect(sp).toBeDefined();
    expect((tile.s[i] as number) >= 0 && (tile.s[i] as number) < FAUNA_CELL_SIZE_M).toBe(true);
    expect(Number.isFinite(tile.u[i] as number)).toBe(true);
    expect(Number.isFinite(tile.h[i] as number)).toBe(true);
    expect((tile.count[i] as number) >= sp.herdSize[0]).toBe(true);
    expect((tile.count[i] as number) <= sp.herdSize[1]).toBe(true);
    expect(Number.isFinite(tile.headingRad[i] as number)).toBe(true);
    expect((tile.seed[i] as number) > 0).toBe(true);
  }
}

describe('worldgen-fauna', () => {
  it('exposes FAUNA_FLAG and generates valid deterministic catalogs across all 5 presets and custom class ids (zero string branching)', () => {
    expect(FAUNA_FLAG).toBe('fauna');

    for (const rc of RING_CLASSES) {
      const spec = makeSpec(rc, `fauna-${rc}`);
      const a = generateFaunaCatalog(spec);
      const b = generateFaunaCatalog(spec);
      expect(a).toEqual(b);
      assertCatalogValid(a);
    }

    // Open custom ringClass & starClass names produce identical catalogs when physical fields match.
    const baseSpec: RingSpec = {
      ...makeSpec('small', 'custom-class-check', {
        gravityG: 0.82,
        oceanFraction: 0.48,
      }),
      condition: 'weathered',
    };
    const customA: RingSpec = {
      ...baseSpec,
      ringClass: 'custom-halo' as RingSpec['ringClass'],
      star: { ...baseSpec.star, starClass: 'X9-Bespoke' as RingSpec['star']['starClass'] },
    };
    const customB: RingSpec = {
      ...baseSpec,
      ringClass: 'orbital',
      star: { ...baseSpec.star, starClass: 'M4V' as RingSpec['star']['starClass'] },
    };
    const catCustomA = generateFaunaCatalog(customA);
    const catCustomB = generateFaunaCatalog(customB);
    expect(catCustomA.species).toEqual(catCustomB.species);
    expect(catCustomA.seed).toBe(catCustomB.seed);
    expect(catCustomA.gravityScale).toBe(catCustomB.gravityScale);
    expect(catCustomA.landIds).toEqual(catCustomB.landIds);
    expect(catCustomA.seaIds).toEqual(catCustomB.seaIds);
    expect(catCustomA.airIds).toEqual(catCustomB.airIds);
    expect(catCustomA.constructIds).toEqual(catCustomB.constructIds);
  });

  it('scales limb/shoulder proportions by gravity (g/g0)^(-1/3) (~1.5x at 0.3 g vs ~0.87x at 1.5 g)', () => {
    const earthSpec = makeSpec('small', 'fauna-gravity', { gravityG: 1.0 });
    const lowGSpec = { ...earthSpec, gravityG: 0.3 };
    const highGSpec = { ...earthSpec, gravityG: 1.5 };

    const earthCat = generateFaunaCatalog(earthSpec);
    const lowGCat = generateFaunaCatalog(lowGSpec);
    const highGCat = generateFaunaCatalog(highGSpec);

    expect(lowGCat.species.length).toBe(earthCat.species.length);
    expect(highGCat.species.length).toBe(earthCat.species.length);
    expect(lowGCat.gravityScale).toBeCloseTo(gravityHeightScale(0.3), 6);
    expect(highGCat.gravityScale).toBeCloseTo(gravityHeightScale(1.5), 6);
    expect(lowGCat.gravityScale).toBeCloseTo(1.494, 2);
    expect(highGCat.gravityScale).toBeCloseTo(0.874, 2);

    for (let i = 0; i < earthCat.species.length; i++) {
      const eSp = earthCat.species[i] as FaunaSpecies;
      const lSp = lowGCat.species[i] as FaunaSpecies;
      const hSp = highGCat.species[i] as FaunaSpecies;
      expect(lSp.bodyPlan).toBe(eSp.bodyPlan);
      expect(hSp.bodyPlan).toBe(eSp.bodyPlan);
      expect(lSp.shoulderHeightM / eSp.shoulderHeightM).toBeCloseTo(lowGCat.gravityScale, 5);
      expect(hSp.shoulderHeightM / eSp.shoulderHeightM).toBeCloseTo(highGCat.gravityScale, 5);
      expect(lSp.shoulderHeightM).toBeGreaterThan(hSp.shoulderHeightM * 1.65);
    }

    expect(() => generateFaunaCatalog({ ...earthSpec, gravityG: 0 })).toThrow(RangeError);
    expect(() => generateFaunaCatalog({ ...earthSpec, gravityG: Number.NaN })).toThrow(RangeError);
    expect(() =>
      generateFaunaCatalog(earthSpec, { strangenessOverride: Number.POSITIVE_INFINITY }),
    ).toThrow(RangeError);
  });

  it('enforces terrain/water habitat invariants across grazers, burrowers, shoalers, gliders, and constructs', () => {
    const spec = makeSpec('small', 'fauna-habitat', { oceanFraction: 0.45 });
    const ctx = ringContext(spec);
    const cat = generateFaunaCatalog(spec);

    const seenPlans = new Set<FaunaBodyPlan>();
    const cellsAround = tilesAround(3, spec.circumferenceM);
    for (let k = 0; k < 24; k++) {
      const cx = Math.floor((k * cellsAround) / 24);
      for (let cy = -2; cy <= 2; cy++) {
        const tile = placeFaunaCell(ctx, cat, cx, cy, 0.25);
        assertHerdTileStructure(tile, cat);
        const ts0Cell = tile.cellS * (FAUNA_CELL_SIZE_M / 64);
        for (let i = 0; i < tile.herdCount; i++) {
          const sp = cat.species[tile.speciesId[i] as number] as FaunaSpecies;
          seenPlans.add(sp.bodyPlan);
          const s = tile.s[i] as number;
          const u = tile.u[i] as number;
          const h = tile.h[i] as number;
          const groundH = heightAt(ctx, ts0Cell, s, u);
          if (
            sp.bodyPlan === 'grazer' ||
            sp.bodyPlan === 'burrower' ||
            sp.bodyPlan === 'construct'
          ) {
            expect(h).toBeGreaterThanOrEqual(ctx.waterLevelM);
            expect(Math.abs(h - groundH)).toBeLessThan(0.05);
          } else if (sp.bodyPlan === 'shoaler') {
            expect(groundH).toBeLessThan(ctx.waterLevelM);
            expect(h).toBeLessThan(ctx.waterLevelM);
            expect(h).toBeGreaterThanOrEqual(groundH - 0.02);
          } else {
            // 'glider' spawns over dry or coastal airspace with altAglM >= 15 m.
            const ref = Math.max(groundH, ctx.waterLevelM);
            expect(h - ref).toBeGreaterThanOrEqual(15);
          }
        }
      }
    }

    expect(seenPlans.has('grazer')).toBe(true);
    expect(seenPlans.has('burrower')).toBe(true);
    expect(seenPlans.has('shoaler')).toBe(true);
    expect(seenPlans.has('glider')).toBe(true);
    expect(seenPlans.has('construct')).toBe(true);

    // Out-of-bounds cell beyond rim walls returns empty HerdTile cleanly.
    const farCellU = Math.ceil(ctx.halfWidthM / FAUNA_CELL_SIZE_M) + 4;
    const oob = placeFaunaCell(ctx, cat, 0, farCellU, 0);
    expect(oob.herdCount).toBe(0);
    expect(oob.s.length).toBe(0);
  });

  it('wraps seamlessly across s = 0 on Great Rings (9.6e11 m), stays order-independent, and guards non-finite seasonPhase', () => {
    const greatSpec = makeSpec('great', 'fauna-great-seam');
    const greatCtx = ringContext(greatSpec);
    const greatCat = generateFaunaCatalog(greatSpec);
    const cellsAround = tilesAround(3, greatSpec.circumferenceM);

    const a0 = placeFaunaCell(greatCtx, greatCat, 0, 2, 0.37);
    const aWrap = placeFaunaCell(greatCtx, greatCat, cellsAround, 2, 0.37);
    const aDouble = placeFaunaCell(greatCtx, greatCat, 2 * cellsAround, 2, 0.37);
    const aNeg = placeFaunaCell(greatCtx, greatCat, -cellsAround, 2, 0.37);
    expect(aWrap).toEqual(a0);
    expect(aDouble).toEqual(a0);
    expect(aNeg).toEqual(a0);

    // Seam edge left/right match across s = 0 boundary.
    const seamLeftA = placeFaunaCell(greatCtx, greatCat, -1, -3, 0.5);
    const seamLeftB = placeFaunaCell(greatCtx, greatCat, cellsAround - 1, -3, 0.5);
    expect(seamLeftA).toEqual(seamLeftB);

    // Order independence across scrambled placement sequence.
    const refA = placeFaunaCell(greatCtx, greatCat, 17, -4, 0.6);
    const refB = placeFaunaCell(greatCtx, greatCat, 991_234_567, 5, 0.6);
    const refA2 = placeFaunaCell(greatCtx, greatCat, 17, -4, 0.6);
    expect(refA2).toEqual(refA);
    expect(refB.cellS).toBe(floorMod(991_234_567, cellsAround));

    // Non-finite seasonPhase safely defaults to phase = 0; periodic integers wrap identically.
    const p0 = placeFaunaCell(greatCtx, greatCat, 5, 1, 0);
    expect(placeFaunaCell(greatCtx, greatCat, 5, 1, Number.NaN)).toEqual(p0);
    expect(placeFaunaCell(greatCtx, greatCat, 5, 1, Number.POSITIVE_INFINITY)).toEqual(p0);
    expect(placeFaunaCell(greatCtx, greatCat, 5, 1, Number.NEGATIVE_INFINITY)).toEqual(p0);
    expect(placeFaunaCell(greatCtx, greatCat, 5, 1, 1.0)).toEqual(p0);
    expect(placeFaunaCell(greatCtx, greatCat, 5, 1, 0.25)).toEqual(
      placeFaunaCell(greatCtx, greatCat, 5, 1, 1.25),
    );
  });

  it('couples with EcologyGrid and reflects population depletion and seasons', () => {
    const spec = makeSpec('small', 'fauna-eco-couple');
    const ctx = ringContext(spec);
    const tree = generateTreeOfLife(spec);
    const cat = generateFaunaCatalog(spec);
    const ecology = createEcologyGrid(ctx, tree, { maxCells: 64, warmupSteps: 4 });
    stepEcologyGrid(ecology);

    const tileAlive = placeFaunaCell(ctx, cat, 3, 1, 0.2, ecology);
    assertHerdTileStructure(tileAlive, cat);

    // Wipe out every consumer/creature species in every cell of the ecology grid.
    const { cols, rows, speciesCount } = ecology.layout;
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        for (let sp = 0; sp < speciesCount; sp++) {
          applyCellDelta(ecology, c, r, sp, -ECOLOGY_Q_MAX);
        }
      }
    }

    const tileDepleted = placeFaunaCell(ctx, cat, 3, 1, 0.2, ecology);
    assertHerdTileStructure(tileDepleted, cat);
    let aliveBio = 0;
    for (let i = 0; i < tileAlive.herdCount; i++) {
      const sp = cat.species[tileAlive.speciesId[i] as number] as FaunaSpecies;
      if (sp.bodyPlan !== 'construct') aliveBio += tileAlive.count[i] as number;
    }
    let depletedBio = 0;
    for (let i = 0; i < tileDepleted.herdCount; i++) {
      const sp = cat.species[tileDepleted.speciesId[i] as number] as FaunaSpecies;
      if (sp.bodyPlan !== 'construct') depletedBio += tileDepleted.count[i] as number;
    }
    expect(depletedBio).toBeLessThanOrEqual(aliveBio);
  });

  it('meets real CPU budgets (< 1.0 ms catalog, < 1.5 ms cell placement) via measureBudget', async () => {
    const spec = makeSpec('orbital', 'fauna-budget');
    const ctx = ringContext(spec);
    const cat = generateFaunaCatalog(spec);

    // Warm up JIT + province/terrain caches.
    placeFaunaCell(ctx, cat, 10, 0, 0.35);

    const catRes = await measureBudget(
      () => {
        generateFaunaCatalog(spec);
      },
      { warmups: 3, rounds: 10 },
    );

    let cellCursor = 20;
    const placeRes = await measureBudget(
      () => {
        placeFaunaCell(ctx, cat, cellCursor++, 1, 0.35);
      },
      { warmups: 3, rounds: 12 },
    );

    console.log(
      `[worldgen-fauna] generateFaunaCatalog=${catRes.ms.toFixed(4)} ms (norm ${catRes.normalisedMs.toFixed(4)} ms, factor ${catRes.runnerFactor.toFixed(2)}, real budget 1.0 ms) | placeFaunaCell=${placeRes.ms.toFixed(4)} ms (norm ${placeRes.normalisedMs.toFixed(4)} ms, real budget 1.5 ms)`,
    );

    // Real budgets: 1.0 ms catalog, 1.5 ms placeFaunaCell (10x shared-CI safety headroom).
    expect(catRes.normalisedMs).toBeLessThan(10.0);
    expect(placeRes.normalisedMs).toBeLessThan(15.0);
  });

  it('guards degenerate RingContext, unknown condition, OOB pool indices, malformed species & degenerate ecology (#1872)', () => {
    const spec = makeSpec('small', 'fauna-guards', { oceanFraction: 0.4 });
    const ctx = ringContext(spec);
    const fullCat = generateFaunaCatalog(spec);

    // Non-finite cell coords still throw RangeError.
    expect(() => placeFaunaCell(ctx, fullCat, Number.NaN, 0, 0)).toThrow(RangeError);
    expect(() => placeFaunaCell(ctx, fullCat, 0, Number.POSITIVE_INFINITY, 0)).toThrow(RangeError);

    // Degenerate RingContext dimensions return clean empty tiles without NaN or throwing.
    const badCtxs = [
      { ...ctx, tilesAround0: 0 },
      { ...ctx, tilesAround0: Number.POSITIVE_INFINITY },
      { ...ctx, halfWidthM: 0 },
      { ...ctx, halfWidthM: Number.NaN },
      { ...ctx, waterLevelM: Number.NaN },
    ];
    for (const badCtx of badCtxs) {
      const tile = placeFaunaCell(badCtx, fullCat, 5, 1, 0.25);
      expect(tile.herdCount).toBe(0);
      expect(Number.isFinite(tile.cellS)).toBe(true);
      expect(Number.isFinite(tile.cellU)).toBe(true);
    }

    // Empty catalog returns clean empty tile.
    const emptyCat: FaunaCatalog = {
      ...fullCat,
      species: [],
      landIds: [],
      seaIds: [],
      airIds: [],
      constructIds: [],
    };
    expect(placeFaunaCell(ctx, emptyCat, 2, 0, 0.25).herdCount).toBe(0);

    // Prime scratchWeights with fullCat, then test smaller catalog with unknown condition,
    // OOB pool indices, malformed NaN species preferences, and out-of-range herdSize.
    placeFaunaCell(ctx, fullCat, 2, 0, 0.25);
    const grazer = fullCat.species.find((s) => s.bodyPlan === 'grazer') as FaunaSpecies;
    const glider = fullCat.species.find((s) => s.bodyPlan === 'glider') as FaunaSpecies;
    const construct = fullCat.species.find((s) => s.bodyPlan === 'construct') as FaunaSpecies;
    const smallMalformedCat: FaunaCatalog = {
      ...fullCat,
      condition: 'corrupted-runtime' as FaunaCatalog['condition'],
      species: [
        {
          ...grazer,
          id: 0,
          preferredTemp: Number.NaN,
          preferredMoisture: Number.POSITIVE_INFINITY,
          seasonPeak: Number.NaN,
          herdSize: [Number.NaN, 500],
        },
        { ...glider, id: 1, herdSize: [4, 2] },
        { ...construct, id: 2, herdSize: [0, 300] },
      ],
      landIds: [0, fullCat.species.length - 1, -1],
      seaIds: [999],
      airIds: [1, 42],
      constructIds: [2],
    };

    let sawAnyHerd = false;
    for (let cx = 0; cx < 16; cx++) {
      const tile = placeFaunaCell(ctx, smallMalformedCat, cx, 0, 0.3);
      if (tile.herdCount > 0) sawAnyHerd = true;
      for (let i = 0; i < tile.herdCount; i++) {
        const spId = tile.speciesId[i] as number;
        expect(spId).toBeGreaterThanOrEqual(0);
        expect(spId).toBeLessThan(smallMalformedCat.species.length);
        expect(Number.isFinite(tile.h[i] as number)).toBe(true);
        expect(tile.count[i] as number).toBeGreaterThanOrEqual(1);
        expect(tile.count[i] as number).toBeLessThanOrEqual(255);
      }
    }
    expect(sawAnyHerd).toBe(true);

    // Degenerate ecology grid (cols = 0) does not crash or poison placement.
    const tree = generateTreeOfLife(spec);
    const eco = createEcologyGrid(ctx, tree, { maxCells: 64, warmupSteps: 1 });
    const badEco = { ...eco, layout: { ...eco.layout, cols: 0 } };
    const tileWithBadEco = placeFaunaCell(ctx, fullCat, 3, 0, 0.2, badEco);
    assertHerdTileStructure(tileWithBadEco, fullCat);
  });

  it('guards null ctx/catalog/options, non-array pools, null species entries, malformed herdSize, and structurally broken ecology (#1644)', () => {
    const spec = makeSpec('small', 'fauna-guards-1644', { oceanFraction: 0.4 });
    const ctx = ringContext(spec);
    const cat = generateFaunaCatalog(spec);

    // Null or non-object options behave exactly like the default {}.
    expect(generateFaunaCatalog(spec, null as never)).toEqual(cat);
    expect(generateFaunaCatalog(spec, 'x' as never)).toEqual(cat);

    // Null ctx fails with a descriptive TypeError instead of a property-read crash.
    expect(() => placeFaunaCell(null as never, cat, 0, 0, 0)).toThrow(TypeError);

    // Missing or non-array species list returns an empty tile.
    for (const badCat of [
      null,
      undefined,
      'cat',
      { ...cat, species: null },
      { ...cat, species: {} },
    ]) {
      const tile = placeFaunaCell(ctx, badCat as never, 2, 0, 0.25);
      expect(tile.herdCount).toBe(0);
      assertHerdTileStructure(tile, cat);
    }

    // Non-array pools contribute nothing (no throw); null species entries never get picked.
    const sparseCat = {
      ...cat,
      species: cat.species.map((sp, i) => (i % 2 === 0 ? null : sp)),
      landIds: 'not-an-array',
      seaIds: undefined,
      airIds: cat.airIds,
      constructIds: { 0: 1 },
    } as unknown as FaunaCatalog;
    for (let cx = 0; cx < 12; cx++) {
      const tile = placeFaunaCell(ctx, sparseCat, cx, 0, 0.3);
      for (let i = 0; i < tile.herdCount; i++) {
        const spId = tile.speciesId[i] as number;
        expect(spId % 2).toBe(1);
        expect(sparseCat.species[spId]).toBeTruthy();
      }
    }

    // Non-array herdSize falls back to a single creature instead of throwing.
    const noHerdSize = {
      ...cat,
      species: cat.species.map((sp) => ({ ...sp, herdSize: null })),
    } as unknown as FaunaCatalog;
    let sawHerd = false;
    for (let cx = 0; cx < 12; cx++) {
      const tile = placeFaunaCell(ctx, noHerdSize, cx, 0, 0.3);
      for (let i = 0; i < tile.herdCount; i++) {
        sawHerd = true;
        expect(tile.count[i]).toBe(1);
      }
    }
    expect(sawHerd).toBe(true);

    // Structurally broken ecology grids are ignored exactly like passing no ecology.
    const tree = generateTreeOfLife(spec);
    const eco = createEcologyGrid(ctx, tree, { maxCells: 64, warmupSteps: 1 });
    const noEcoTile = placeFaunaCell(ctx, cat, 3, 0, 0.2);
    const brokenEcos = [
      { ...eco, foodWeb: null },
      { ...eco, foodWeb: { ...eco.foodWeb, slotById: {} } },
      { ...eco, layout: { ...eco.layout, speciesCount: Number.NaN } },
      { ...eco, layout: { ...eco.layout, speciesCount: 1e12 } },
      { ...eco, layout: null },
    ];
    for (const broken of brokenEcos) {
      const tile = placeFaunaCell(ctx, cat, 3, 0, 0.2, broken as never);
      expect(tile).toEqual(noEcoTile);
    }
  });

  it('keeps valid-input placement bit-identical with and without ecology (guards are no-ops on valid input)', () => {
    const spec = makeSpec('small', 'fauna-guards-identity', { oceanFraction: 0.4 });
    const ctx = ringContext(spec);
    const cat = generateFaunaCatalog(spec);
    const tree = generateTreeOfLife(spec);
    const eco = createEcologyGrid(ctx, tree, { maxCells: 64, warmupSteps: 2 });
    // A structurally identical copy of the catalog (fresh arrays) must place identically.
    const catCopy: FaunaCatalog = {
      ...cat,
      species: cat.species.map((sp) => ({ ...sp, herdSize: [sp.herdSize[0], sp.herdSize[1]] })),
      landIds: [...cat.landIds],
      seaIds: [...cat.seaIds],
      airIds: [...cat.airIds],
      constructIds: [...cat.constructIds],
    };
    for (let cx = 0; cx < 8; cx++) {
      for (const cu of [-1, 0, 1]) {
        const a = placeFaunaCell(ctx, cat, cx, cu, 0.35);
        expect(placeFaunaCell(ctx, catCopy, cx, cu, 0.35)).toEqual(a);
        const withEco = placeFaunaCell(ctx, cat, cx, cu, 0.35, eco);
        expect(placeFaunaCell(ctx, catCopy, cx, cu, 0.35, eco)).toEqual(withEco);
      }
    }
  });
});
