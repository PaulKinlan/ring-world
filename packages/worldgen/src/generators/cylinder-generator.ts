// Shared scaffolding for closed-cylinder world generators (design 36). A cylinder generator is
// defined by its height function and material classifier; the point lookup, coarse sample,
// overview and capsule ground follow from those two, so each generator file holds only terrain.
import {
  type CoarseSample,
  floorMod,
  type Ground,
  type MaterialId,
  type OverviewData,
  type RingEnds,
  type TileData,
  type TileKey,
  type WorldGeneratorId,
} from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { type RingContext, SEA_LEVEL_M, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { overviewTexelCoords } from '../overview/overview.ts';
import type { WaterInfo } from '../water/carve/valley.ts';
import {
  type CylinderOverviewKind,
  generateCylinderOverviewWasm,
} from './overview-wasm/runtime.ts';
import type { WorldGenerator } from './types.ts';
import { buildCylinderGround, resolveOverviewBand, wrapCylindricalMeters } from './wasm/runtime.ts';

const COARSE_OCTAVES = 3;
const FALLBACK_ALBEDO: readonly [number, number, number] = [0.26, 0.44, 0.22];
const WATER_ALBEDO: readonly [number, number, number] = [0.06, 0.2, 0.36];

/** The terrain a closed-cylinder generator contributes; everything else is derived from it. */
export interface CylinderTerrain {
  readonly id: WorldGeneratorId;
  readonly label: string;
  readonly summary: string;
  readonly supportsEnds: readonly RingEnds[];
  /** Height (m) at absolute ring arc length `sAbsM` and axial offset `uM`, with `octaves` of detail. */
  evalHeight(ctx: RingContext, sAbsM: number, uM: number, octaves: number): number;
  /** Material for a surface of height `heightM` at normalised axial position `uNorm` in `[-1, 1]`. */
  classifyMaterial(ctx: RingContext, heightM: number, uNorm: number): MaterialId;
  /** Optional hydrology hook returning `true` after populating `out`. */
  evalWater?(
    ctx: RingContext,
    sWrapM: number,
    uM: number,
    groundM: number,
    out: WaterInfo,
  ): boolean;
  /** Tile generation, which stays per generator because it carries the fast per-column paths. */
  generateTile(ctx: RingContext, key: TileKey): TileData;
}

/** Builds a `WorldGenerator` from a cylinder's terrain functions. */
export function createCylinderGenerator(terrain: CylinderTerrain): WorldGenerator {
  const { evalHeight, classifyMaterial, evalWater } = terrain;

  const heightAt = (
    ctx: RingContext,
    ts0: number,
    s: number,
    u: number,
    octaves: number = TERRAIN_OCTAVES,
  ): number => {
    const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
    const safeS = Number.isFinite(s) ? s : 0;
    const safeU = Number.isFinite(u) ? u : 0;
    const sWrapM = wrapCylindricalMeters(safeTs0, safeS, ctx.tilesAround0, ctx.spec.circumferenceM);
    return evalHeight(ctx, sWrapM, safeU, octaves);
  };

  const materialAt = (
    ctx: RingContext,
    ts0: number,
    s: number,
    u: number,
    heightM?: number,
  ): MaterialId => {
    const safeU = Number.isFinite(u) ? u : 0;
    const h =
      heightM !== undefined && Number.isFinite(heightM) ? heightM : heightAt(ctx, ts0, s, safeU);
    return classifyMaterial(ctx, h, clamp(safeU * ctx.invHalfWidthM, -1, 1));
  };

  const sampleCoarse = (ctx: RingContext, sNorm: number, uNorm: number): CoarseSample => {
    const safeS = Number.isFinite(sNorm) ? floorMod(sNorm, 1) : 0;
    const safeU = Number.isFinite(uNorm) ? clamp(uNorm, -1, 1) : 0;
    const sAbsM = safeS * ctx.spec.circumferenceM;
    const uM = safeU * ctx.halfWidthM;
    const heightM = evalHeight(ctx, sAbsM, uM, COARSE_OCTAVES);
    const material = classifyMaterial(ctx, heightM, safeU);
    const water = heightM <= SEA_LEVEL_M;
    const mat = ctx.materialsById[material];
    const baseRgb = mat ? mat.baseColorRGB : FALLBACK_ALBEDO;
    const albedo: readonly [number, number, number] = water
      ? WATER_ALBEDO
      : [clamp(baseRgb[0], 0, 1), clamp(baseRgb[1], 0, 1), clamp(baseRgb[2], 0, 1)];
    return { heightM, albedo, water, material };
  };

  const wasmOverviewKind: CylinderOverviewKind | null =
    terrain.id === 'oneill-habitat-v1'
      ? 'oneill-habitat-v1'
      : terrain.id === 'topopolis-v1'
        ? 'topopolis-v1'
        : null;

  const generateOverview = (
    ctx: RingContext,
    width: number,
    height: number,
    rows?: readonly [number, number],
  ): OverviewData => {
    if (wasmOverviewKind !== null) {
      const fast = generateCylinderOverviewWasm(wasmOverviewKind, ctx, width, height, rows);
      if (fast !== null) return fast;
    }
    const { w, h, rowStart, rowEnd } = resolveOverviewBand(width, height, rows);
    const rowCount = rowEnd - rowStart;

    const albedo = new Uint8Array(w * rowCount * 4);
    const heights = new Float32Array(w * rowCount);
    for (let ry = 0; ry < rowCount; ry++) {
      const y = rowStart + ry;
      const rowOff = ry * w;
      for (let x = 0; x < w; x++) {
        const { sNorm, uNorm } = overviewTexelCoords(x, y, w, h);
        const sample = sampleCoarse(ctx, sNorm, uNorm);
        const idx = rowOff + x;
        heights[idx] = sample.heightM;
        const px = idx * 4;
        albedo[px] = Math.round(clamp(sample.albedo[0], 0, 1) * 255);
        albedo[px + 1] = Math.round(clamp(sample.albedo[1], 0, 1) * 255);
        albedo[px + 2] = Math.round(clamp(sample.albedo[2], 0, 1) * 255);
        albedo[px + 3] = sample.water ? 255 : 0;
      }
    }
    return {
      ringKey: ctx.ringKey,
      width: w,
      height: h,
      rows: [rowStart, rowEnd],
      albedo,
      heights,
    };
  };

  const groundFor = (ctx: RingContext): Ground =>
    buildCylinderGround(
      ctx,
      (c, ts0, s, u) => heightAt(c, ts0, s, u, TERRAIN_OCTAVES),
      (c, sAbsM, uM) => evalHeight(c, sAbsM, uM, TERRAIN_OCTAVES),
    );

  const waterAt = evalWater
    ? (
        ctx: RingContext,
        ts0: number,
        s: number,
        u: number,
        groundM: number,
        out: WaterInfo,
      ): boolean => {
        const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
        const safeS = Number.isFinite(s) ? s : 0;
        const safeU = Number.isFinite(u) ? u : 0;
        const sWrapM = wrapCylindricalMeters(
          safeTs0,
          safeS,
          ctx.tilesAround0,
          ctx.spec.circumferenceM,
        );
        return evalWater(ctx, sWrapM, safeU, groundM, out);
      }
    : undefined;

  return Object.freeze({
    id: terrain.id,
    label: terrain.label,
    summary: terrain.summary,
    supportsEnds: terrain.supportsEnds,
    heightAt,
    materialAt,
    ...(waterAt ? { waterAt } : {}),
    sampleCoarse,
    generateTile: terrain.generateTile,
    generateOverview,
    groundFor,
  });
}
