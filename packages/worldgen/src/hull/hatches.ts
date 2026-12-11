// Sparse deterministic exterior hull hatches anchored strictly to verified Builders'
// undercroft junction chambers (docs/tasks/worldgen-hull.md, docs/design/60-the-hull-walk.md).
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { dsqrt } from '@arcward/detmath';
import { sectorSizeM } from '@arcward/ringspec';
import { caveSampleInto, createCaveSample, isCavePosInOneillWindow } from '../caves/index.ts';
import type { RingContext } from '../context/ring-context.ts';
import { sectorBoundsFor } from '../features/sector.ts';
import { heightAt } from '../terrain/layers.ts';
import { baseFoundationHeightAt, FOUNDATION_SHELL_MARGIN_M } from '../volume/foundation.ts';
import { evalCoreHullSurfaceInto } from './cells.ts';
import {
  createHullSurfaceSample,
  getHullContext,
  HULL_HATCH_RADIUS_M,
  HULL_UNDERCROFT_GRID_M,
  HULL_UNDERCROFT_TILES_PER_CELL,
  type HullContext,
  type HullHatch,
  type HullSector,
  hashHullCell2,
  isValidHullContext,
  normaliseHullTS,
  u32ToUnit,
} from './types.ts';

const MAX_HATCH_CACHE = 4_096;
/** Height above `floorH` inside the 6 m tall undercroft junction hall (`floorH + 2.5 m`). */
const UNDERCROFT_CHAMBER_CLEAR_M = 2.5;
/** Exterior hatch recess offset relative to local hull deck (`-0.45 m` inward well). */
export const HULL_HATCH_RECESS_M = -0.45;
const UNDERCROFT_MIN_COVER_M = 15;
const HALF_PI = 1.5707963267948966;

const scratchCave = createCaveSample();
const scratchHull = createHullSurfaceSample();
const scratchNorm: [number, number, number] = [0, 0, 0];

/**
 * Evaluates the single sparse airlock hatch (if any) inside hatch super-cell `(hx, hu)`.
 * Every candidate junction sits on an exact 512 m Builders' undercroft intersection (`ts0 = 8 * gx`,
 * `s = 0`, `u = 512 * gu`, offset `1..6` strictly inside the 8×8 super-cell so exterior hatch
 * collars never bleed across super-cell borders) and is verified live via `caveSampleInto`.
 */
export function evalHatchSuperCell(
  ctx: RingContext,
  hctx: HullContext,
  hx: number,
  hu: number,
): HullHatch | null {
  const periodS = hctx.hatchPeriodS;
  const wHx = floorMod(hx, periodS);
  const key = `${wHx},${hu}`;
  const cached = hctx.hatchCellCache.get(key);
  if (cached !== undefined) return cached;

  const cellUM = hctx.hatchCellUM;
  const juncS = hctx.hatchJunctionsS;
  const juncU = hctx.hatchJunctionsU;
  const uRough = (hu + 0.5) * cellUM;
  if (Math.abs(uRough) > ctx.halfWidthM * 0.94) {
    cacheHatch(hctx, key, null);
    return null;
  }

  // Sparse spawn gate (~50% of valid super-cells host a hatch).
  const hGate = hashHullCell2(hctx.hatchSeed, wHx, hu, 0x01);
  if (u32ToUnit(hGate) >= 0.5) {
    cacheHatch(hctx, key, null);
    return null;
  }

  const S = sectorSizeM(ctx.spec);
  const countS = Math.max(1, Math.ceil(ctx.spec.circumferenceM / S));
  const halfW = ctx.halfWidthM;
  const maxU = halfW * 0.88;
  const undercroftCountS = Math.max(
    1,
    Math.floor(ctx.tilesAround0 / HULL_UNDERCROFT_TILES_PER_CELL),
  );
  const innerSpanS = Math.max(1, juncS - 2);
  const innerSpanU = Math.max(1, juncU - 2);

  // Probe up to 6 interior undercroft junctions inside this super-cell (offsets 1..junc-2).
  for (let probe = 0; probe < 6; probe++) {
    const hPick = hashHullCell2(hctx.hatchSeed, wHx, hu, 0x10 + probe * 7);
    const localGx = 1 + ((hPick & 0xffff) % innerSpanS);
    const localGu = 1 + (((hPick >>> 16) & 0xffff) % innerSpanU);
    const gx = floorMod(wHx * juncS + localGx, undercroftCountS);
    const gu = hu * juncU + localGu;
    const ts0 = floorMod(gx * HULL_UNDERCROFT_TILES_PER_CELL, ctx.tilesAround0);
    const u = gu * HULL_UNDERCROFT_GRID_M;

    if (Math.abs(u) > maxU) continue;
    if (isCavePosInOneillWindow(ctx.spec, ts0, 0, 0.02)) continue;

    const surfaceH = heightAt(ctx, ts0, 0, u);
    if (!Number.isFinite(surfaceH)) continue;
    const foundationH = baseFoundationHeightAt(ctx, ts0, 0, u, surfaceH);
    if (!Number.isFinite(foundationH)) continue;
    const floorH = foundationH + FOUNDATION_SHELL_MARGIN_M;
    if (surfaceH - floorH < UNDERCROFT_MIN_COVER_M) continue;

    const undercroftH = floorH + UNDERCROFT_CHAMBER_CLEAR_M;
    caveSampleInto(ctx, ts0, 0, u, undercroftH, surfaceH, foundationH, scratchCave);
    if (!(scratchCave.carveM > 0 && scratchCave.kind === 'undercroft')) continue;

    // Evaluate outer hull elevation at this column (core relief + hatch recess).
    normaliseHullTS(ctx.tilesAround0, ctx.invTilesAround0, ts0, 0, scratchNorm);
    evalCoreHullSurfaceInto(
      ctx,
      hctx,
      scratchNorm[0],
      scratchNorm[1],
      scratchNorm[2],
      u,
      2,
      scratchHull,
    );
    const outerH = scratchHull.heightM - HULL_HATCH_RECESS_M;
    if (!(outerH < foundationH)) continue;

    const absS = ts0 * TILE_BASE_M;
    const sectorI = Math.min(countS - 1, Math.max(0, Math.floor(absS / S)));
    const sectorJ = Math.floor(u / S + 0.5);
    const seed = hashHullCell2(hctx.hatchSeed, gx, gu, 0x99);
    const orientQuad = (seed >>> 2) & 3;

    const hatch: HullHatch = {
      id: `hh:${gx}:${gu}`,
      seed: seed & 0x7fff_ffff || 1,
      pos: { ts0, s: 0, u, h: outerH },
      undercroftPos: { ts0, s: 0, u, h: undercroftH },
      foundationH,
      surfaceH,
      shaftLengthM: undercroftH - outerH,
      radiusM: HULL_HATCH_RADIUS_M,
      orientationRad: orientQuad * HALF_PI,
      undercroftFlooded: scratchCave.flooded,
      sectorI,
      sectorJ,
    };
    cacheHatch(hctx, key, hatch);
    return hatch;
  }

  cacheHatch(hctx, key, null);
  return null;
}

function cacheHatch(hctx: HullContext, key: string, val: HullHatch | null): void {
  if (hctx.hatchCellCache.size >= MAX_HATCH_CACHE) {
    hctx.hatchCellCache.clear();
  }
  hctx.hatchCellCache.set(key, val);
}

/** Resolves a `HullSector` (`i` or `{ i, j }`) into one or more valid sector bounds rectangles. */
export function resolveHullSectorBounds(
  ctx: RingContext,
  sector: HullSector,
): readonly ReturnType<typeof sectorBoundsFor>[] {
  if (typeof sector === 'number') {
    if (!Number.isSafeInteger(sector)) return [];
    const S = sectorSizeM(ctx.spec);
    const countS = Math.max(1, Math.ceil(ctx.spec.circumferenceM / S));
    if (sector < 0 || sector >= countS) return [];
    const halfW = ctx.halfWidthM;
    const jMin = Math.floor(-halfW / S + 0.5);
    const jMax = Math.ceil(halfW / S - 0.5);
    const out: ReturnType<typeof sectorBoundsFor>[] = [];
    for (let j = jMin; j <= jMax; j++) {
      try {
        out.push(sectorBoundsFor(ctx.spec, sector, j));
      } catch {
        // Skip boundary j rows that produce empty bounds.
      }
    }
    return out;
  }
  if (
    !sector ||
    typeof sector !== 'object' ||
    !Number.isSafeInteger(sector.i) ||
    !Number.isSafeInteger(sector.j)
  ) {
    return [];
  }
  try {
    return [sectorBoundsFor(ctx.spec, sector.i, sector.j)];
  } catch {
    return [];
  }
}

/**
 * Returns the deterministic sparse set of exterior hull airlock hatches inside `sector`.
 * Every returned hatch is verified to open into a carved Builders' undercroft junction hall.
 */
export function hullHatches(ctx: RingContext, sector: HullSector): readonly HullHatch[] {
  if (!isValidHullContext(ctx)) return [];
  const boundsList = resolveHullSectorBounds(ctx, sector);
  if (boundsList.length === 0) return [];

  const hctx = getHullContext(ctx);
  const C = ctx.spec.circumferenceM;
  const cellSM = hctx.hatchCellSM;
  const cellUM = hctx.hatchCellUM;
  const out: HullHatch[] = [];
  const seen = new Set<string>();

  for (let b = 0; b < boundsList.length; b++) {
    const bounds = boundsList[b];
    if (!bounds) continue;
    const hxMin = Math.floor(bounds.sStart / cellSM);
    const hxMax = Math.floor(Math.max(bounds.sStart, bounds.sEnd - 1e-6) / cellSM);
    const huMin = Math.floor(bounds.uStart / cellUM);
    const huMax = Math.floor(Math.max(bounds.uStart, bounds.uEnd - 1e-6) / cellUM);

    for (let hx = hxMin; hx <= hxMax; hx++) {
      if (hx < 0 || hx >= hctx.hatchPeriodS) continue;
      for (let hu = huMin; hu <= huMax; hu++) {
        const hatch = evalHatchSuperCell(ctx, hctx, hx, hu);
        if (!hatch || seen.has(hatch.id)) continue;
        const absS = floorMod(hatch.pos.ts0 * TILE_BASE_M + hatch.pos.s, C);
        if (
          absS >= bounds.sStart &&
          absS < bounds.sEnd &&
          hatch.pos.u >= bounds.uStart &&
          hatch.pos.u <= bounds.uEnd
        ) {
          seen.add(hatch.id);
          out.push(hatch);
        }
      }
    }
  }

  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

/**
 * Queries deterministic hull hatches within `radiusM` of `pos` (horizontal `(s, u)` distance,
 * wrapped cleanly across the `s = 0` seam), sorted by ascending distance then `id`.
 */
export function hullHatchesNear(
  ctx: RingContext,
  pos: RingPos,
  radiusM: number,
): readonly HullHatch[] {
  if (
    !isValidHullContext(ctx) ||
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0
  ) {
    return [];
  }

  const hctx = getHullContext(ctx);
  const C = ctx.spec.circumferenceM;
  const cellSM = hctx.hatchCellSM;
  const cellUM = hctx.hatchCellUM;
  const clampedR = Math.min(radiusM, Math.max(C * 0.5, ctx.spec.widthM));
  normaliseHullTS(ctx.tilesAround0, ctx.invTilesAround0, pos.ts0, pos.s, scratchNorm);
  const originAbsS = scratchNorm[0] * TILE_BASE_M + scratchNorm[1];
  const originPos: RingPos = { ts0: scratchNorm[0], s: scratchNorm[1], u: pos.u, h: 0 };

  const spanCellsS = Math.min(hctx.hatchPeriodS, Math.ceil(clampedR / cellSM) + 1);
  const centerHx = Math.floor(originAbsS / cellSM);
  const huMin = Math.floor((pos.u - clampedR) / cellUM);
  const huMax = Math.floor((pos.u + clampedR) / cellUM);

  const hits: { readonly hatch: HullHatch; readonly dist: number }[] = [];
  const seen = new Set<string>();

  for (let dHx = -spanCellsS; dHx <= spanCellsS; dHx++) {
    const wHx = floorMod(centerHx + dHx, hctx.hatchPeriodS);
    for (let hu = huMin; hu <= huMax; hu++) {
      const hatch = evalHatchSuperCell(ctx, hctx, wHx, hu);
      if (!hatch || seen.has(hatch.id)) continue;
      seen.add(hatch.id);
      const ds = deltaPosS(originPos, hatch.pos, C);
      const du = hatch.pos.u - pos.u;
      const dist = dsqrt(ds * ds + du * du);
      if (dist <= clampedR) {
        hits.push({ hatch, dist });
      }
    }
  }

  hits.sort((a, b) => {
    if (a.dist !== b.dist) return a.dist - b.dist;
    return a.hatch.id < b.hatch.id ? -1 : a.hatch.id > b.hatch.id ? 1 : 0;
  });
  return hits.map((h) => h.hatch);
}
