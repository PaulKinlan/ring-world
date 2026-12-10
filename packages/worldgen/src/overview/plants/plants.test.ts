// Unit tests for `worldgen-overview-plants` (#593): palette construction, water/alpha/treeline
// invariance, star-spectrum contrast, ecology delta & devastation response, band equivalence,
// seam wrap, dirtyRows, idempotency, fail-closed validation, and 16,384x32 performance budget.
import type { OverviewData, RingSpec } from '@arcward/core';
import { clamp, lerp } from '@arcward/detmath';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import {
  applyCellDelta,
  createEcologyGrid,
  ECOLOGY_Q_MAX,
  type EcologyGrid,
  setCellDamage,
  stepEcologyGrid,
} from '../../ecology/index.ts';
import {
  generateTreeOfLife,
  type Species,
  type TreeOfLife,
} from '../../life/tree-of-life/index.ts';
import { generateOverview, overviewTexelCoords, splitOverviewRows } from '../overview.ts';
import {
  applyOverviewPlants,
  buildOverviewPlantPalette,
  createOverviewPlantSample,
  OVERVIEW_GROUNDCOVER_CANOPY_GAIN,
  OVERVIEW_PLANT_ALT_END_M,
  OVERVIEW_PLANT_ALT_START_M,
  OVERVIEW_PLANT_HALF_SAT,
  OVERVIEW_PLANT_MAX_BLEND,
  OVERVIEW_PLANTS_FLAG,
  OVERVIEW_TREE_BARK_WEIGHT,
  OVERVIEW_TREE_CANOPY_GAIN,
  resolveOverviewPlantOptionBBandPairs,
  sampleOverviewPlantColorInto,
} from './index.ts';

function cloneOverview(src: Readonly<OverviewData>): OverviewData {
  return {
    ringKey: src.ringKey,
    width: src.width,
    height: src.height,
    rows: [src.rows[0], src.rows[1]],
    albedo: new Uint8Array(src.albedo),
    heights: new Float32Array(src.heights),
  };
}

function fnv1a32(bytes: Uint8Array): number {
  let h = 0x811c_9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i] as number;
    h = Math.imul(h, 0x0100_0193) >>> 0;
  }
  return h >>> 0;
}

function meanLandAlbedo(ov: Readonly<OverviewData>, waterLevelM: number): [number, number, number] {
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let n = 0;
  const count = ov.width * (ov.rows[1] - ov.rows[0]);
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    if (ov.albedo[o + 3] === 255 || (ov.heights[i] as number) <= waterLevelM) continue;
    sr += (ov.albedo[o] as number) / 255;
    sg += (ov.albedo[o + 1] as number) / 255;
    sb += (ov.albedo[o + 2] as number) / 255;
    n++;
  }
  return n > 0 ? [sr / n, sg / n, sb / n] : [0, 0, 0];
}

function makeFixture(spec: RingSpec, maxCells = 128, warmupSteps = 4) {
  const ctx = ringContext(spec);
  const tree = generateTreeOfLife(spec);
  const grid = createEcologyGrid(ctx, tree, { maxCells, warmupSteps });
  const palette = buildOverviewPlantPalette(tree, grid);
  return { ctx, tree, grid, palette };
}

function makeSmallSpec(name: string): RingSpec {
  return ringSpecFromName(name, presets.small).spec;
}

describe('worldgen-overview-plants', () => {
  it('exports the canonical feature flag and builds a terrestrial/wall producer palette with strict validation', () => {
    expect(OVERVIEW_PLANTS_FLAG).toBe('overview-plants');
    const spec = makeSmallSpec('ov-plants-1');
    const { tree, grid } = makeFixture(spec);

    // Ensure a plant-less terrestrial producer fallback case is exercised alongside tree & groundcover.
    const synthSpecies: Species[] = tree.species.map((sp) => ({ ...sp }));
    const firstProducerIdx = synthSpecies.findIndex(
      (s) => s.role === 'producer' && s.habitat !== 'sea' && s.habitat !== 'air',
    );
    expect(firstProducerIdx).toBeGreaterThanOrEqual(0);
    const plantlessIdx = synthSpecies.length;
    const baseProd = synthSpecies[firstProducerIdx] as Species;
    const { plant: _omit, ...withoutPlant } = baseProd;
    synthSpecies.push({
      ...withoutPlant,
      id: 'lichen-crust-fallback',
      baseColour: [0.9, 0.25, 0.15],
    });
    const customTree: TreeOfLife = { ...tree, species: synthSpecies };
    const templateSlot = grid.foodWeb.species[0];
    if (!templateSlot) throw new Error('expected at least one foodWeb slot');
    const customGrid: EcologyGrid = {
      ...grid,
      foodWeb: {
        ...grid.foodWeb,
        species: [
          ...grid.foodWeb.species,
          {
            ...templateSlot,
            speciesIndex: plantlessIdx,
            id: 'lichen-crust-fallback',
            lineageIndex: baseProd.lineageIndex,
            habitat: 'land',
            role: 'producer',
          },
        ],
      },
    };

    const pal = buildOverviewPlantPalette(customTree, customGrid);
    expect(pal.ringKey).toBe(customGrid.ringKey);
    expect(pal.speciesCount).toBe(customGrid.foodWeb.species.length);

    let activeTrees = 0;
    let activeGroundcover = 0;
    let inactiveCount = 0;

    for (let i = 0; i < pal.speciesCount; i++) {
      const entry = customGrid.foodWeb.species[i];
      if (!entry) throw new Error(`missing entry ${i}`);
      const sp = customTree.species[entry.speciesIndex];
      if (!sp) throw new Error(`missing species ${entry.speciesIndex}`);
      const shouldBeActive =
        entry.role === 'producer' && entry.habitat !== 'sea' && entry.habitat !== 'air';
      if (!shouldBeActive) {
        inactiveCount++;
        expect(pal.mask[i]).toBe(0);
        expect(pal.isTree[i]).toBe(0);
        expect(pal.r[i]).toBe(0);
        expect(pal.g[i]).toBe(0);
        expect(pal.b[i]).toBe(0);
        expect(pal.canopyGain[i]).toBe(0);
      } else {
        expect(pal.mask[i]).toBe(1);
        if (sp.plant?.kind === 'tree') {
          activeTrees++;
          expect(pal.isTree[i]).toBe(1);
          expect(pal.canopyGain[i]).toBeCloseTo(OVERVIEW_TREE_CANOPY_GAIN, 5);
          const midR = (sp.plant.leafColours[0][0] + sp.plant.leafColours[1][0]) * 0.5;
          const expR = clamp(lerp(midR, sp.plant.barkColour[0], OVERVIEW_TREE_BARK_WEIGHT), 0, 1);
          expect(pal.r[i]).toBeCloseTo(expR, 5);
        } else if (sp.plant?.kind === 'groundcover') {
          activeGroundcover++;
          expect(pal.isTree[i]).toBe(0);
          expect(pal.canopyGain[i]).toBeCloseTo(OVERVIEW_GROUNDCOVER_CANOPY_GAIN, 5);
          const midG = (sp.plant.leafColours[0][1] + sp.plant.leafColours[1][1]) * 0.5;
          expect(pal.g[i]).toBeCloseTo(clamp(midG, 0, 1), 5);
        } else {
          expect(pal.isTree[i]).toBe(0);
          expect(pal.canopyGain[i]).toBeCloseTo(OVERVIEW_GROUNDCOVER_CANOPY_GAIN, 5);
          expect(pal.r[i]).toBeCloseTo(0.9, 5);
          expect(pal.g[i]).toBeCloseTo(0.25, 5);
          expect(pal.b[i]).toBeCloseTo(0.15, 5);
        }
      }
    }
    expect(activeTrees + activeGroundcover).toBeGreaterThan(0);
    expect(inactiveCount).toBeGreaterThan(0);

    // Mismatch & range validations.
    const firstSlot = grid.foodWeb.species[0];
    if (!firstSlot) throw new Error('expected at least one foodWeb slot');
    expect(() => buildOverviewPlantPalette(tree, { ...grid, ringKey: 'wrong-key' })).toThrow(Error);
    expect(() =>
      buildOverviewPlantPalette(tree, {
        ...grid,
        foodWeb: {
          ...grid.foodWeb,
          species: [{ ...firstSlot, speciesIndex: 9999 }],
        },
      }),
    ).toThrow(Error);
    expect(() =>
      buildOverviewPlantPalette(tree, {
        ...grid,
        foodWeb: {
          ...grid.foodWeb,
          species: [{ ...firstSlot, id: 'wrong-species-id' }],
        },
      }),
    ).toThrow(Error);
    expect(() => buildOverviewPlantPalette(tree, grid, { barkWeight: -0.1 })).toThrow(RangeError);
    expect(() => buildOverviewPlantPalette(tree, grid, { barkWeight: 1.2 })).toThrow(RangeError);
    expect(() => buildOverviewPlantPalette(tree, grid, { barkWeight: Number.NaN })).toThrow(
      RangeError,
    );
    expect(() => buildOverviewPlantPalette(tree, grid, { treeCanopyGain: -1 })).toThrow(RangeError);
    expect(() =>
      buildOverviewPlantPalette(tree, grid, { groundcoverCanopyGain: Number.POSITIVE_INFINITY }),
    ).toThrow(RangeError);
  });

  it('preserves water texels, alpha bytes, heights, treeline caps, and base immutability', () => {
    const spec = makeSmallSpec('ov-plants-2');
    const { ctx, grid, palette } = makeFixture(spec);
    const base = generateOverview(ctx, 64, 16);

    // Inject a simulated inland-water stamp (A = 255 on a land height) and an alpine peak >= ALT_END_M.
    let inlandIdx = -1;
    let alpineIdx = -1;
    for (let i = 0; i < base.width * base.height; i++) {
      const o = i * 4;
      if (
        inlandIdx < 0 &&
        base.albedo[o + 3] === 0 &&
        (base.heights[i] as number) > ctx.waterLevelM + 20
      ) {
        inlandIdx = i;
        base.albedo[o] = 22;
        base.albedo[o + 1] = 48;
        base.albedo[o + 2] = 74;
        base.albedo[o + 3] = 255;
      } else if (
        alpineIdx < 0 &&
        i !== inlandIdx &&
        base.albedo[o + 3] === 0 &&
        (base.heights[i] as number) > ctx.waterLevelM + 20
      ) {
        alpineIdx = i;
        base.heights[i] = ctx.waterLevelM + OVERVIEW_PLANT_ALT_END_M + 50;
      }
    }
    expect(inlandIdx).toBeGreaterThanOrEqual(0);
    expect(alpineIdx).toBeGreaterThanOrEqual(0);

    const baseAlbedoSnapshot = new Uint8Array(base.albedo);
    const target = cloneOverview(base);
    const targetHeightsBefore = new Float32Array(target.heights);

    const changed = applyOverviewPlants(base, target, grid, palette, ctx.waterLevelM);
    expect(changed).toBe(true);
    // Base and heights are untouched.
    expect(base.albedo).toEqual(baseAlbedoSnapshot);
    expect(target.heights).toEqual(targetHeightsBefore);

    // Every water texel, inland-water stamp, submerged texel, and above-treeline texel stays exact.
    for (let i = 0; i < base.width * base.height; i++) {
      const o = i * 4;
      expect(target.albedo[o + 3]).toBe(base.albedo[o + 3]);
      const h = base.heights[i] as number;
      if (
        base.albedo[o + 3] === 255 ||
        h <= ctx.waterLevelM ||
        h >= ctx.waterLevelM + OVERVIEW_PLANT_ALT_END_M
      ) {
        expect(target.albedo[o]).toBe(base.albedo[o]);
        expect(target.albedo[o + 1]).toBe(base.albedo[o + 1]);
        expect(target.albedo[o + 2]).toBe(base.albedo[o + 2]);
      }
    }

    // Direct sampleOverviewPlantColorInto checks for shoreline taper, treeline taper, and NaN height.
    const scratch = new Float32Array(grid.layout.speciesCount);
    const out = createOverviewPlantSample();
    let vegetatedS = 0.25;
    let vegetatedU = 0;
    for (let y = 0; y < base.height; y++) {
      for (let x = 0; x < base.width; x++) {
        const { sNorm, uNorm } = overviewTexelCoords(x, y, base.width, base.height);
        sampleOverviewPlantColorInto(
          grid,
          palette,
          sNorm,
          uNorm,
          ctx.waterLevelM + 100,
          ctx.waterLevelM,
          scratch,
          out,
        );
        if (out.cover > 0.05) {
          vegetatedS = sNorm;
          vegetatedU = uNorm;
          break;
        }
      }
      if (out.cover > 0.05) break;
    }
    sampleOverviewPlantColorInto(
      grid,
      palette,
      vegetatedS,
      vegetatedU,
      ctx.waterLevelM + 100,
      ctx.waterLevelM,
      scratch,
      out,
    );
    const midCover = out.cover;
    expect(midCover).toBeGreaterThan(0);
    expect(midCover).toBeLessThanOrEqual(OVERVIEW_PLANT_MAX_BLEND);

    sampleOverviewPlantColorInto(
      grid,
      palette,
      vegetatedS,
      vegetatedU,
      ctx.waterLevelM + 0.5,
      ctx.waterLevelM,
      scratch,
      out,
    );
    expect(out.cover).toBeGreaterThan(0);
    expect(out.cover).toBeLessThan(midCover);

    sampleOverviewPlantColorInto(
      grid,
      palette,
      vegetatedS,
      vegetatedU,
      ctx.waterLevelM + (OVERVIEW_PLANT_ALT_START_M + OVERVIEW_PLANT_ALT_END_M) * 0.5,
      ctx.waterLevelM,
      scratch,
      out,
    );
    expect(out.cover).toBeGreaterThan(0);
    expect(out.cover).toBeLessThan(midCover);

    sampleOverviewPlantColorInto(
      grid,
      palette,
      vegetatedS,
      vegetatedU,
      Number.NaN,
      ctx.waterLevelM,
      scratch,
      out,
    );
    expect(out).toEqual({ r: 0, g: 0, b: 0, cover: 0 });
  });

  it('tracks star-spectrum foliage differences and supports open custom ringClass / starClass specs', () => {
    const baseSpec = makeSmallSpec('ov-plants-3');
    const yellowSpec: RingSpec = {
      ...baseSpec,
      star: {
        ...baseSpec.star,
        starClass: 'yellow-dwarf-custom',
        luminositySun: 1.0,
        colorRGB: [1.0, 0.96, 0.88],
      },
    };
    const redSpec: RingSpec = {
      ...baseSpec,
      star: {
        ...baseSpec.star,
        starClass: 'crimson-dwarf-custom',
        luminositySun: 0.08,
        colorRGB: [1.0, 0.35, 0.12],
      },
      ringClass: 'custom-ribbon-class',
    };

    const yFix = makeFixture(yellowSpec, 128, 4);
    const rFix = makeFixture(redSpec, 128, 4);

    const yBase = generateOverview(yFix.ctx, 64, 16);
    const yOut = cloneOverview(yBase);
    applyOverviewPlants(yBase, yOut, yFix.grid, yFix.palette, yFix.ctx.waterLevelM);

    const rBase = generateOverview(rFix.ctx, 64, 16);
    const rOut = cloneOverview(rBase);
    applyOverviewPlants(rBase, rOut, rFix.grid, rFix.palette, rFix.ctx.waterLevelM);

    const yMean = meanLandAlbedo(yOut, yFix.ctx.waterLevelM);
    const rMean = meanLandAlbedo(rOut, rFix.ctx.waterLevelM);
    const delta =
      Math.abs(yMean[0] - rMean[0]) + Math.abs(yMean[1] - rMean[1]) + Math.abs(yMean[2] - rMean[2]);
    expect(delta).toBeGreaterThan(0.03);
  });

  it('responds monotonically to producer deltas, retreats under devastation, and ignores fauna-only changes', () => {
    const spec = makeSmallSpec('ov-plants-4');
    const { ctx, grid, palette } = makeFixture(spec, 64, 0);
    grid.current.fill(0);
    const base = generateOverview(ctx, 32, 8);

    // Find a land texel well inside elevation bounds.
    let testX = -1;
    let testY = -1;
    for (let y = 1; y < base.height - 1 && testX < 0; y++) {
      for (let x = 0; x < base.width; x++) {
        const idx = y * base.width + x;
        const h = base.heights[idx] as number;
        if (
          base.albedo[idx * 4 + 3] === 0 &&
          h > ctx.waterLevelM + 20 &&
          h < ctx.waterLevelM + 1000
        ) {
          testX = x;
          testY = y;
          break;
        }
      }
    }
    expect(testX).toBeGreaterThanOrEqual(0);
    const { sNorm, uNorm } = overviewTexelCoords(testX, testY, base.width, base.height);
    const col = Math.floor(sNorm * grid.layout.cols);
    const row = Math.min(
      grid.layout.rows - 1,
      Math.max(0, Math.floor((uNorm + 1) * 0.5 * grid.layout.rows)),
    );
    const idx = testY * base.width + testX;
    const off = idx * 4;

    const prodSlot = grid.foodWeb.species.findIndex((_, i) => palette.mask[i] === 1);
    const faunaSlot = grid.foodWeb.species.findIndex((_, i) => palette.mask[i] === 0);
    expect(prodSlot).toBeGreaterThanOrEqual(0);
    expect(faunaSlot).toBeGreaterThanOrEqual(0);

    // Boosting fauna alone changes zero bytes.
    applyCellDelta(grid, col, row, faunaSlot, ECOLOGY_Q_MAX);
    const afterFauna = cloneOverview(base);
    expect(applyOverviewPlants(base, afterFauna, grid, palette, ctx.waterLevelM)).toBe(false);
    expect(afterFauna.albedo).toEqual(base.albedo);

    // Boosting producer at (col, row) and its bilinear neighbours moves texel albedo toward species colour.
    const distToSpecies = (ov: Readonly<OverviewData>): number => {
      const dr = (ov.albedo[off] as number) / 255 - (palette.r[prodSlot] as number);
      const dg = (ov.albedo[off + 1] as number) / 255 - (palette.g[prodSlot] as number);
      const db = (ov.albedo[off + 2] as number) / 255 - (palette.b[prodSlot] as number);
      return dr * dr + dg * dg + db * db;
    };

    const dBare = distToSpecies(base);
    for (let dc = -1; dc <= 1; dc++) {
      for (let dr = -1; dr <= 1; dr++) {
        applyCellDelta(grid, col + dc, row + dr, prodSlot, 20_000);
      }
    }
    const midOut = cloneOverview(base);
    expect(applyOverviewPlants(base, midOut, grid, palette, ctx.waterLevelM)).toBe(true);
    const dMid = distToSpecies(midOut);

    for (let dc = -1; dc <= 1; dc++) {
      for (let dr = -1; dr <= 1; dr++) {
        applyCellDelta(grid, col + dc, row + dr, prodSlot, 45_535);
      }
    }
    const highOut = cloneOverview(base);
    expect(applyOverviewPlants(base, highOut, grid, palette, ctx.waterLevelM)).toBe(true);
    const dHigh = distToSpecies(highOut);
    expect(dMid).toBeLessThan(dBare);
    expect(dHigh).toBeLessThan(dMid);

    // Devastating the region (damageQ16 = 65_535) vs an undamaged twin depresses producer biomass
    // over real ecology steps, moving albedo back toward bare terrain.
    const twin = createEcologyGrid(ctx, generateTreeOfLife(spec), { maxCells: 64, warmupSteps: 0 });
    twin.current.set(grid.current);
    for (let dc = -1; dc <= 1; dc++) {
      for (let dr = -1; dr <= 1; dr++) {
        setCellDamage(grid, col + dc, row + dr, ECOLOGY_Q_MAX);
      }
    }
    for (let s = 0; s < 16; s++) {
      stepEcologyGrid(grid);
      stepEcologyGrid(twin);
    }
    const afterDamage = cloneOverview(base);
    const afterUndamaged = cloneOverview(base);
    applyOverviewPlants(base, afterDamage, grid, palette, ctx.waterLevelM);
    applyOverviewPlants(base, afterUndamaged, twin, palette, ctx.waterLevelM);
    const distFromBare = (ov: Readonly<OverviewData>): number => {
      const dr = (ov.albedo[off] as number) - (base.albedo[off] as number);
      const dg = (ov.albedo[off + 1] as number) - (base.albedo[off + 1] as number);
      const db = (ov.albedo[off + 2] as number) - (base.albedo[off + 2] as number);
      return dr * dr + dg * dg + db * db;
    };
    expect(distFromBare(afterDamage)).toBeLessThan(distFromBare(afterUndamaged));
  });

  it('matches split bands byte-for-byte, wraps seamlessly across s = 0, honours dirtyRows, and is idempotent', () => {
    const spec = makeSmallSpec('ov-plants-5');
    const { ctx, grid, palette } = makeFixture(spec, 256, 4);
    const W = 64;
    const H = 16;
    const fullBase = generateOverview(ctx, W, H);
    const fullTarget = cloneOverview(fullBase);
    expect(applyOverviewPlants(fullBase, fullTarget, grid, palette, ctx.waterLevelM)).toBe(true);
    // Idempotent second call returns false and leaves bytes identical.
    const fullCopy = new Uint8Array(fullTarget.albedo);
    expect(applyOverviewPlants(fullBase, fullTarget, grid, palette, ctx.waterLevelM)).toBe(false);
    expect(fullTarget.albedo).toEqual(fullCopy);

    // Banded outputs match the full overview byte-for-byte.
    for (const rows of splitOverviewRows(H, 4)) {
      const bandBase = generateOverview(ctx, W, H, rows);
      const bandTarget = cloneOverview(bandBase);
      applyOverviewPlants(bandBase, bandTarget, grid, palette, ctx.waterLevelM);
      const startByte = rows[0] * W * 4;
      const endByte = rows[1] * W * 4;
      expect(bandTarget.albedo).toEqual(fullTarget.albedo.subarray(startByte, endByte));
    }

    // Fast strip-cached applyOverviewPlants matches per-texel sampleOverviewPlantColorInto byte-for-byte.
    const refScratch = new Float32Array(grid.layout.speciesCount);
    const refOut = createOverviewPlantSample();
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = y * W + x;
        const o = idx * 4;
        const bA = fullBase.albedo[o + 3] as number;
        const h = fullBase.heights[idx] as number;
        if (bA === 255 || h <= ctx.waterLevelM) continue;
        const { sNorm, uNorm } = overviewTexelCoords(x, y, W, H);
        sampleOverviewPlantColorInto(
          grid,
          palette,
          sNorm,
          uNorm,
          h,
          ctx.waterLevelM,
          refScratch,
          refOut,
        );
        const expR =
          refOut.cover > 0
            ? Math.round(
                clamp(lerp((fullBase.albedo[o] as number) / 255, refOut.r, refOut.cover), 0, 1) *
                  255,
              )
            : (fullBase.albedo[o] as number);
        const expG =
          refOut.cover > 0
            ? Math.round(
                clamp(
                  lerp((fullBase.albedo[o + 1] as number) / 255, refOut.g, refOut.cover),
                  0,
                  1,
                ) * 255,
              )
            : (fullBase.albedo[o + 1] as number);
        const expB =
          refOut.cover > 0
            ? Math.round(
                clamp(
                  lerp((fullBase.albedo[o + 2] as number) / 255, refOut.b, refOut.cover),
                  0,
                  1,
                ) * 255,
              )
            : (fullBase.albedo[o + 2] as number);
        expect(fullTarget.albedo[o]).toBe(expR);
        expect(fullTarget.albedo[o + 1]).toBe(expG);
        expect(fullTarget.albedo[o + 2]).toBe(expB);
      }
    }

    // dirtyRows updates only the intersected row slice and returns false when disjoint.
    const bandBase = generateOverview(ctx, W, H, [4, 12]);
    const partialTarget = cloneOverview(bandBase);
    expect(
      applyOverviewPlants(bandBase, partialTarget, grid, palette, ctx.waterLevelM, {
        dirtyRows: [0, 4],
      }),
    ).toBe(false);
    expect(partialTarget.albedo).toEqual(bandBase.albedo);

    const partialChanged = applyOverviewPlants(
      bandBase,
      partialTarget,
      grid,
      palette,
      ctx.waterLevelM,
      { dirtyRows: [6, 9] },
    );
    expect(partialChanged).toBe(true);
    // Rows 4..5 and 9..11 untouched; rows 6..8 match fullTarget.
    expect(partialTarget.albedo.subarray(0, 2 * W * 4)).toEqual(
      bandBase.albedo.subarray(0, 2 * W * 4),
    );
    expect(partialTarget.albedo.subarray(2 * W * 4, 5 * W * 4)).toEqual(
      fullTarget.albedo.subarray(6 * W * 4, 9 * W * 4),
    );
    expect(partialTarget.albedo.subarray(5 * W * 4)).toEqual(bandBase.albedo.subarray(5 * W * 4));

    // Single-row dirtyRows (even when texelCount < grid.layout.cols) matches fullTarget byte-for-byte.
    const singleRowTarget = cloneOverview(bandBase);
    applyOverviewPlants(bandBase, singleRowTarget, grid, palette, ctx.waterLevelM, {
      dirtyRows: [7, 8],
    });
    expect(singleRowTarget.albedo.subarray(3 * W * 4, 4 * W * 4)).toEqual(
      fullTarget.albedo.subarray(7 * W * 4, 8 * W * 4),
    );

    // Seam wrap: sNorm = -0.01 and sNorm = 0.99 sample identically.
    const scratch = new Float32Array(grid.layout.speciesCount);
    const a = createOverviewPlantSample();
    const b = createOverviewPlantSample();
    sampleOverviewPlantColorInto(
      grid,
      palette,
      -0.01,
      0.1,
      ctx.waterLevelM + 80,
      ctx.waterLevelM,
      scratch,
      a,
    );
    sampleOverviewPlantColorInto(
      grid,
      palette,
      0.99,
      0.1,
      ctx.waterLevelM + 80,
      ctx.waterLevelM,
      scratch,
      b,
    );
    expect(a.r).toBeCloseTo(b.r, 6);
    expect(a.g).toBeCloseTo(b.g, 6);
    expect(a.b).toBeCloseTo(b.b, 6);
    expect(a.cover).toBeCloseTo(b.cover, 6);
  });

  it('validates all arguments before mutating target.albedo or out', () => {
    const spec = makeSmallSpec('ov-plants-6');
    const { ctx, grid, palette } = makeFixture(spec, 64, 4);
    const base = generateOverview(ctx, 16, 8);
    const target = cloneOverview(base);
    const snapshot = new Uint8Array(target.albedo);

    const badCalls: (() => unknown)[] = [
      () =>
        applyOverviewPlants(base, { ...target, ringKey: 'other' }, grid, palette, ctx.waterLevelM),
      () => applyOverviewPlants(base, { ...target, width: 8 }, grid, palette, ctx.waterLevelM),
      () => applyOverviewPlants(base, { ...target, rows: [0, 4] }, grid, palette, ctx.waterLevelM),
      () =>
        applyOverviewPlants(
          base,
          { ...target, albedo: new Uint8Array(8) },
          grid,
          palette,
          ctx.waterLevelM,
        ),
      () => applyOverviewPlants(base, target, grid, palette, Number.NaN),
      () => applyOverviewPlants(base, target, grid, palette, ctx.waterLevelM, { maxBlend: 1.5 }),
      () => applyOverviewPlants(base, target, grid, palette, ctx.waterLevelM, { halfSat: 0 }),
      () =>
        applyOverviewPlants(base, target, grid, palette, ctx.waterLevelM, {
          dirtyRows: [5, 2],
        }),
      () =>
        applyOverviewPlants(base, target, grid, palette, ctx.waterLevelM, {
          dirtyRows: [0.5, 2],
        }),
      () =>
        applyOverviewPlants(base, target, grid, palette, ctx.waterLevelM, {
          densityScratch: new Float32Array(0),
        }),
    ];
    for (const fn of badCalls) {
      expect(fn).toThrow();
      expect(target.albedo).toEqual(snapshot);
    }

    const out = { r: 0.2, g: 0.4, b: 0.6, cover: 0.5 };
    const scratch = new Float32Array(grid.layout.speciesCount);
    expect(() =>
      sampleOverviewPlantColorInto(
        grid,
        { ...palette, ringKey: 'other' },
        0.5,
        0,
        100,
        ctx.waterLevelM,
        scratch,
        out,
      ),
    ).toThrow(Error);
    expect(() =>
      sampleOverviewPlantColorInto(
        grid,
        palette,
        0.5,
        0,
        100,
        ctx.waterLevelM,
        new Float32Array(0),
        out,
      ),
    ).toThrow(RangeError);
    expect(() =>
      sampleOverviewPlantColorInto(grid, palette, 0.5, 0, 100, ctx.waterLevelM, scratch, out, {
        halfSat: -1,
      }),
    ).toThrow(RangeError);
    expect(out).toEqual({ r: 0.2, g: 0.4, b: 0.6, cover: 0.5 });
  });

  it('keeps generateOverview deterministic and meets the 16,384x32 CPU budget (< 40 ms real, < 400 ms CI 10x)', async () => {
    const spec = makeSmallSpec('ov-plants-7');
    const { ctx, grid, palette } = makeFixture(spec, 512, 4);

    // Compact deterministic checksum fixture & generateOverview invariance check.
    const baseA = generateOverview(ctx, 64, 16);
    const baseB = generateOverview(ctx, 64, 16);
    expect(baseA.albedo).toEqual(baseB.albedo);
    const tintedA = cloneOverview(baseA);
    const tintedB = cloneOverview(baseB);
    applyOverviewPlants(baseA, tintedA, grid, palette, ctx.waterLevelM);
    applyOverviewPlants(baseB, tintedB, grid, palette, ctx.waterLevelM);
    expect(tintedA.albedo).toEqual(tintedB.albedo);
    const hash = fnv1a32(tintedA.albedo).toString(16).padStart(8, '0');
    console.info(`[worldgen-overview-plants] compact 64x16 tinted checksum=${hash}`);
    expect(hash).toBe('c4e4d0fd');

    // Full 16,384 x 32 (524,288 texels) benchmark with synthetic land/sea mix matching a ring.
    const W = 16_384;
    const H = 32;
    const total = W * H;
    const fullBase: OverviewData = {
      ringKey: ctx.ringKey,
      width: W,
      height: H,
      rows: [0, H],
      albedo: new Uint8Array(total * 4),
      heights: new Float32Array(total),
    };
    for (let i = 0; i < total; i++) {
      const isWater = (i & 3) === 0;
      const o = i * 4;
      fullBase.albedo[o] = 120;
      fullBase.albedo[o + 1] = 110;
      fullBase.albedo[o + 2] = 95;
      fullBase.albedo[o + 3] = isWater ? 255 : 0;
      fullBase.heights[i] = isWater ? -50 : 120;
    }
    const fullTarget = cloneOverview(fullBase);
    const densityScratch = new Float32Array(grid.layout.speciesCount);
    const sampleScratch = createOverviewPlantSample();

    // Warm up JIT.
    applyOverviewPlants(fullBase, fullTarget, grid, palette, ctx.waterLevelM, {
      densityScratch,
      sampleScratch,
      halfSat: OVERVIEW_PLANT_HALF_SAT,
    });

    const m = await measureBudget(
      () => {
        applyOverviewPlants(fullBase, fullTarget, grid, palette, ctx.waterLevelM, {
          densityScratch,
          sampleScratch,
        });
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    console.info(
      `[worldgen-overview-plants] 16384x32 (524,288 texels, ${grid.layout.speciesCount} sp): best=${m.ms.toFixed(2)} ms (${m.normalisedMs.toFixed(2)} ms norm, runner ${m.runnerFactor.toFixed(2)}, budget 40 ms)`,
    );
    // Real budget 40 ms; CI guard at 10x = 400 ms per AGENTS.md rule 9.
    expect(m.normalisedMs).toBeLessThan(400);
  });

  it('guards non-finite palette RGB/canopyGain, saturated biomass, and invalid grid.layout without NaN or breaking idempotency (#1013)', () => {
    const spec = makeSmallSpec('ov-plants-1013');
    const { ctx, tree, grid, palette } = makeFixture(spec, 64, 4);
    const base = generateOverview(ctx, 32, 8);

    // 1. buildOverviewPlantPalette sanitises non-finite species leaf/bark/base RGB channels.
    const firstProdSlot = grid.foodWeb.species.findIndex((_, i) => palette.mask[i] === 1);
    expect(firstProdSlot).toBeGreaterThanOrEqual(0);
    const prodEntry = grid.foodWeb.species[firstProdSlot];
    if (!prodEntry) throw new Error('expected at least one producer slot');
    const poisonedSpecies = tree.species.map((sp, idx) => {
      if (idx !== prodEntry.speciesIndex) return sp;
      if (sp.plant) {
        return {
          ...sp,
          plant: {
            ...sp.plant,
            leafColours: [
              [Number.NaN, 0.5, 0.2] as [number, number, number],
              [0.3, Number.POSITIVE_INFINITY, 0.4] as [number, number, number],
            ] as const,
            barkColour: [0.2, Number.NaN, 0.1] as [number, number, number],
          },
        };
      }
      return { ...sp, baseColour: [Number.NaN, 0.5, 0.2] as [number, number, number] };
    });
    const cleanPal = buildOverviewPlantPalette({ ...tree, species: poisonedSpecies }, grid);
    expect(Number.isFinite(cleanPal.r[firstProdSlot])).toBe(true);
    expect(Number.isFinite(cleanPal.g[firstProdSlot])).toBe(true);
    expect(Number.isFinite(cleanPal.b[firstProdSlot])).toBe(true);

    // 2. Non-finite canopyGain (NaN / Infinity) and non-finite palette RGB never poison
    // sampleOverviewPlantColorInto or break applyOverviewPlants idempotency.
    const scratch = new Float32Array(grid.layout.speciesCount);
    const out = createOverviewPlantSample();
    const badGainPal = {
      ...palette,
      canopyGain: new Float32Array(palette.canopyGain),
      r: new Float32Array(palette.r),
    };
    badGainPal.canopyGain[firstProdSlot] = Number.NaN;
    sampleOverviewPlantColorInto(
      grid,
      badGainPal,
      0.25,
      0,
      ctx.waterLevelM + 100,
      ctx.waterLevelM,
      scratch,
      out,
    );
    expect(Number.isFinite(out.r) && Number.isFinite(out.g) && Number.isFinite(out.b)).toBe(true);
    expect(
      Number.isFinite(out.cover) && out.cover >= 0 && out.cover <= OVERVIEW_PLANT_MAX_BLEND,
    ).toBe(true);

    badGainPal.canopyGain[firstProdSlot] = Number.POSITIVE_INFINITY;
    sampleOverviewPlantColorInto(
      grid,
      badGainPal,
      0.25,
      0,
      ctx.waterLevelM + 100,
      ctx.waterLevelM,
      scratch,
      out,
    );
    expect(Number.isFinite(out.r) && Number.isFinite(out.g) && Number.isFinite(out.b)).toBe(true);
    expect(
      Number.isFinite(out.cover) && out.cover >= 0 && out.cover <= OVERVIEW_PLANT_MAX_BLEND,
    ).toBe(true);

    const nanRgbPal = {
      ...palette,
      r: new Float32Array(palette.r),
    };
    nanRgbPal.r[firstProdSlot] = Number.NaN;
    const targetA = cloneOverview(base);
    applyOverviewPlants(base, targetA, grid, nanRgbPal, ctx.waterLevelM);
    // Second identical call MUST be idempotent (return false) rather than seeing `0 !== NaN`.
    expect(applyOverviewPlants(base, targetA, grid, nanRgbPal, ctx.waterLevelM)).toBe(false);

    // Non-finite canopyGain in applyOverviewPlants skips the bad slot without wiping healthy producers.
    const targetBadGain = cloneOverview(base);
    applyOverviewPlants(base, targetBadGain, grid, badGainPal, ctx.waterLevelM);
    expect(applyOverviewPlants(base, targetBadGain, grid, badGainPal, ctx.waterLevelM)).toBe(false);

    // 3. Invalid grid.layout or undersized grid.current throws RangeError before mutating target.
    const snapshot = new Uint8Array(targetA.albedo);
    expect(() =>
      applyOverviewPlants(
        base,
        targetA,
        { ...grid, layout: { ...grid.layout, cols: 0 } },
        palette,
        ctx.waterLevelM,
      ),
    ).toThrow(RangeError);
    expect(() =>
      applyOverviewPlants(
        base,
        targetA,
        { ...grid, layout: { ...grid.layout, rows: 0 } },
        palette,
        ctx.waterLevelM,
      ),
    ).toThrow(RangeError);
    expect(() =>
      applyOverviewPlants(
        base,
        targetA,
        { ...grid, current: new Uint16Array(0) },
        palette,
        ctx.waterLevelM,
      ),
    ).toThrow(RangeError);
    expect(targetA.albedo).toEqual(snapshot);

    // 4. Nullish inputs & speciesCount > 65535 throw structured RangeError cleanly.
    expect(() => buildOverviewPlantPalette(null as unknown as typeof tree, grid)).toThrow(
      RangeError,
    );
    expect(() => buildOverviewPlantPalette(tree, null as unknown as typeof grid)).toThrow(
      RangeError,
    );
    expect(() =>
      sampleOverviewPlantColorInto(
        grid,
        palette,
        0.5,
        0,
        10,
        0,
        scratch,
        null as unknown as typeof out,
      ),
    ).toThrow(RangeError);
    expect(() =>
      applyOverviewPlants(null as unknown as typeof base, targetA, grid, palette, ctx.waterLevelM),
    ).toThrow(RangeError);
    expect(() =>
      applyOverviewPlants(base, null as unknown as typeof targetA, grid, palette, ctx.waterLevelM),
    ).toThrow(RangeError);
    expect(() =>
      applyOverviewPlants(
        base,
        targetA,
        { ...grid, layout: { ...grid.layout, speciesCount: 70000 } },
        palette,
        ctx.waterLevelM,
      ),
    ).toThrow(RangeError);
  });

  it('keeps O-Neill Option B 3L+3W window strips & raised steel mullions free of canopy tint', () => {
    expect(resolveOverviewPlantOptionBBandPairs(undefined)).toBe(0);
    expect(resolveOverviewPlantOptionBBandPairs({ spec: { ends: 'rim', bands: 6 } })).toBe(0);
    expect(resolveOverviewPlantOptionBBandPairs({ spec: { ends: 'caps', bands: 1 } })).toBe(0);
    expect(resolveOverviewPlantOptionBBandPairs({ spec: { ends: 'caps', bands: 6 } })).toBe(3);
    expect(resolveOverviewPlantOptionBBandPairs({ spec: { ends: 'caps', bands: 3 } })).toBe(3);
    expect(
      resolveOverviewPlantOptionBBandPairs({
        spec: { ends: 'caps', generator: 'oneill-banded-v1' },
      }),
    ).toBe(3);
    expect(resolveOverviewPlantOptionBBandPairs({ optionBBandPairs: 4 })).toBe(4);

    const { ctx, tree, grid, palette } = makeFixture(makeSmallSpec('overview-plants-optb'));
    const base = generateOverview(ctx, 120, 16);
    const bandedSpec = {
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };

    // Force every texel to dry elevated terrain (+4 m, simulating raised Option B mullions & sills)
    // and ensure dense producer biomass everywhere so any leak onto window bays shows up immediately.
    const boostedGrid = { ...grid, current: new Uint16Array(grid.current) };
    const speciesCount = boostedGrid.layout.speciesCount;
    for (let cell = 0; cell < boostedGrid.layout.cols * boostedGrid.layout.rows; cell++) {
      for (let s = 0; s < speciesCount; s++) {
        if (palette.mask[s] === 1) {
          boostedGrid.current[cell * speciesCount + s] = 45000;
        }
      }
    }
    const syntheticBase = cloneOverview(base);
    syntheticBase.heights.fill(ctx.waterLevelM + 4);
    for (let i = 0; i < syntheticBase.width * syntheticBase.height; i++) {
      syntheticBase.albedo[i * 4] = 92;
      syntheticBase.albedo[i * 4 + 1] = 102;
      syntheticBase.albedo[i * 4 + 2] = 112;
      syntheticBase.albedo[i * 4 + 3] = 0;
    }

    // Scalar query: zero canopy cover on window bay / raised mullion (phase = 0.75), positive on land (phase = 0.25).
    const scratch = new Float32Array(speciesCount);
    const sample = createOverviewPlantSample();
    sampleOverviewPlantColorInto(
      boostedGrid,
      palette,
      0.75 / 3,
      0,
      ctx.waterLevelM + 4,
      ctx.waterLevelM,
      scratch,
      sample,
      { spec: bandedSpec },
    );
    expect(sample.cover).toBe(0);

    sampleOverviewPlantColorInto(
      boostedGrid,
      palette,
      0.25 / 3,
      0,
      ctx.waterLevelM + 4,
      ctx.waterLevelM,
      scratch,
      sample,
      { spec: bandedSpec },
    );
    expect(sample.cover).toBeGreaterThan(0);

    // Band apply: every Option B window/mullion texel stays 100% verbatim while land strips tint.
    const target = cloneOverview(syntheticBase);
    const changed = applyOverviewPlants(
      syntheticBase,
      target,
      boostedGrid,
      palette,
      ctx.waterLevelM,
      {
        spec: bandedSpec,
      },
    );
    expect(changed).toBe(true);

    let landTinted = 0;
    let windowProtected = 0;
    for (let y = 0; y < syntheticBase.height; y++) {
      for (let x = 0; x < syntheticBase.width; x++) {
        const idx = y * syntheticBase.width + x;
        const o = idx * 4;
        const phase = (((x + 0.5) / syntheticBase.width) * 3) % 1;
        if (phase >= 0.5) {
          windowProtected++;
          expect(target.albedo[o]).toBe(92);
          expect(target.albedo[o + 1]).toBe(102);
          expect(target.albedo[o + 2]).toBe(112);
          expect(target.albedo[o + 3]).toBe(0);
        } else if (
          target.albedo[o] !== 92 ||
          target.albedo[o + 1] !== 102 ||
          target.albedo[o + 2] !== 112
        ) {
          landTinted++;
        }
      }
    }
    expect(windowProtected).toBe(syntheticBase.width * syntheticBase.height * 0.5);
    expect(landTinted).toBe(syntheticBase.width * syntheticBase.height * 0.5);
    expect(tree.species.length).toBeGreaterThan(0);
  });
});
