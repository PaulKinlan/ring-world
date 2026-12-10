// Shared scaffolding for closed-cylinder world generators (design 36). A cylinder generator is
// defined by its height function and material classifier; the point lookup, coarse sample,
// overview and capsule ground follow from those two, so each generator file holds only terrain.
import {
  type CapsuleHit,
  type CoarseSample,
  deltaPosS,
  floorMod,
  type Ground,
  type MaterialId,
  normalisePos,
  type OverviewData,
  type RingEnds,
  type RingPos,
  TILE_BASE_M,
  type TileData,
  type TileKey,
  type WorldGeneratorId,
} from '@arcward/core';
import { clamp, dhypot } from '@arcward/detmath';
import { type RingContext, SEA_LEVEL_M, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { overviewTexelCoords } from '../overview/overview.ts';
import type { WorldGenerator } from './types.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M;
const CAPSULE_NORMAL_EPS_M = 0.25;
const CAPSULE_MAX_SWEEP_STEPS = 512;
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
  /** Tile generation, which stays per generator because it carries the fast per-column paths. */
  generateTile(ctx: RingContext, key: TileKey): TileData;
}

/** Builds a `WorldGenerator` from a cylinder's terrain functions. */
export function createCylinderGenerator(terrain: CylinderTerrain): WorldGenerator {
  const { evalHeight, classifyMaterial } = terrain;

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
    return evalHeight(ctx, safeTs0 * TILE_BASE_M + safeS, safeU, octaves);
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

  const generateOverview = (
    ctx: RingContext,
    width: number,
    height: number,
    rows?: readonly [number, number],
  ): OverviewData => {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const rowStart = rows ? Math.max(0, Math.min(h, Math.floor(rows[0]))) : 0;
    const rowEnd = rows ? Math.max(rowStart, Math.min(h, Math.floor(rows[1]))) : h;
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

  const groundFor = (ctx: RingContext): Ground => {
    const C = ctx.spec.circumferenceM;
    const halfW = ctx.halfWidthM;
    const sampleAt = (ts0: number, s: number, u: number): number =>
      heightAt(ctx, ts0, s, clamp(u, -halfW, halfW), TERRAIN_OCTAVES);

    const normalAt = (sAbsM: number, uM: number): readonly [number, number, number] => {
      const e = CAPSULE_NORMAL_EPS_M;
      const dhds =
        (evalHeight(ctx, sAbsM + e, uM, TERRAIN_OCTAVES) -
          evalHeight(ctx, sAbsM - e, uM, TERRAIN_OCTAVES)) /
        (2 * e);
      const dhdu =
        (evalHeight(ctx, sAbsM, uM + e, TERRAIN_OCTAVES) -
          evalHeight(ctx, sAbsM, uM - e, TERRAIN_OCTAVES)) /
        (2 * e);
      const inv = 1 / dhypot(dhypot(dhds, dhdu), 1);
      return [-dhds * inv, -dhdu * inv, inv];
    };

    return {
      heightAt: sampleAt,
      sweepCapsule(from: RingPos, to: RingPos): CapsuleHit {
        const ds = deltaPosS(from, to, C);
        const du = to.u - from.u;
        const dh = to.h - from.h;
        const dist = dhypot(dhypot(ds, du), dh);
        const steps = Math.max(1, Math.min(CAPSULE_MAX_SWEEP_STEPS, Math.ceil(dist * 4)));
        const fromAbsS = from.ts0 * TILE_BASE_M + from.s;
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const curAbsS = fromAbsS + ds * t;
          const curU = clamp(from.u + du * t, -halfW, halfW);
          const curH = from.h + dh * t;
          const gH = evalHeight(ctx, curAbsS, curU, TERRAIN_OCTAVES);
          if (curH <= gH) {
            const hitPos = normalisePos(
              {
                ts0: Math.floor(curAbsS * INV_TILE_BASE),
                s: curAbsS - Math.floor(curAbsS * INV_TILE_BASE) * TILE_BASE_M,
                u: curU,
                h: gH,
              },
              C,
            );
            return { pos: hitPos, hitNormal: normalAt(curAbsS, curU) };
          }
        }
        return {
          pos: normalisePos({ ts0: to.ts0, s: to.s, u: clamp(to.u, -halfW, halfW), h: to.h }, C),
        };
      },
    };
  };

  return Object.freeze({
    id: terrain.id,
    label: terrain.label,
    summary: terrain.summary,
    supportsEnds: terrain.supportsEnds,
    heightAt,
    materialAt,
    sampleCoarse,
    generateTile: terrain.generateTile,
    generateOverview,
    groundFor,
  });
}
