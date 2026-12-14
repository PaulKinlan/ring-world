// Bounded level-0 tile generator & patcher for the `#5988` pump basin (`<= 12` tiles).
// Shares the exact same `patchPumpBasinTileData` solver used by `@arcward/sim`.
import {
  floorMod,
  type Ground,
  type RingSpec,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type Water,
} from '@arcward/core';
import {
  PUMP_BASIN_HALF_S_M,
  PUMP_BASIN_HALF_U_M,
  PUMP_BASIN_MAX_ACTIVE_TILES,
  type PumpBasinSite,
  patchPumpBasinTileData,
  tileOverlapsPumpBasin,
} from '@arcward/sim';
import { createWater, groundFor, heightAt, materialAt, ringContext } from '@arcward/worldgen';

export interface PumpBasinWorldgenEnv {
  readonly ctx: ReturnType<typeof ringContext> | null;
  readonly baseGround: Ground;
  readonly baseWater: Water | null;
}

export interface PumpBasinBaseTilePack {
  readonly baseGround: Ground;
  readonly baseWater: Water | null;
  readonly baseTiles: readonly TileData[];
}

export function resolveBaseWorldgenForBasin(spec: RingSpec): PumpBasinWorldgenEnv {
  let ctx: ReturnType<typeof ringContext> | null = null;
  let baseGround: Ground = {
    heightAt: () => 0,
    sweepCapsule: (_from, to) => ({ pos: to }),
  };
  let baseWater: Water | null = null;
  try {
    ctx = ringContext(spec);
    baseGround = groundFor(ctx);
    baseWater = createWater(ctx);
  } catch {
    ctx = null;
  }
  return { ctx, baseGround, baseWater };
}

function buildBaseLevel0Tile(
  ringKeyStr: string,
  ts: number,
  tu: number,
  ctx: ReturnType<typeof ringContext> | null,
): TileData {
  const hN = TILE_HEIGHT_SAMPLES;
  const mN = TILE_MATERIAL_SAMPLES;
  const heights = new Float32Array(hN * hN);
  const material = new Uint8Array(mN * mN);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < hN; row++) {
    const u = tu * TILE_BASE_M + (row - 1);
    for (let col = 0; col < hN; col++) {
      const h = ctx ? heightAt(ctx, ts, col - 1, u) : 0;
      const safeH = Number.isFinite(h) ? h : 0;
      heights[row * hN + col] = safeH;
      if (safeH < minH) minH = safeH;
      if (safeH > maxH) maxH = safeH;
    }
  }

  for (let row = 0; row < mN; row++) {
    const u = tu * TILE_BASE_M + row;
    for (let col = 0; col < mN; col++) {
      const m = ctx ? materialAt(ctx, ts, col, u) : 1;
      material[row * mN + col] = Number.isFinite(m) ? m : 1;
    }
  }

  return {
    key: { level: 0, ts, tu },
    ringKey: ringKeyStr,
    heights,
    material,
    minH: Number.isFinite(minH) ? minH : 0,
    maxH: Number.isFinite(maxH) ? maxH : 0,
  };
}

/** Collects and caches only the level-0 base tiles intersecting `site` (`<= 12` tiles max). */
export function buildBoundedBaseTilesForBasin(
  spec: RingSpec,
  site: PumpBasinSite,
  env: PumpBasinWorldgenEnv = resolveBaseWorldgenForBasin(spec),
): PumpBasinBaseTilePack {
  const { ctx, baseGround, baseWater } = env;
  if (!site.supported) {
    return { baseGround, baseWater, baseTiles: [] };
  }

  const C = spec.circumferenceM;
  const totalTilesS = Math.max(1, Math.round(C / TILE_BASE_M));
  const minTsRaw = Math.floor((site.centerAbsS - PUMP_BASIN_HALF_S_M) / TILE_BASE_M);
  const maxTsRaw = Math.floor((site.centerAbsS + PUMP_BASIN_HALF_S_M) / TILE_BASE_M);
  const minTu = Math.floor((site.centerU - PUMP_BASIN_HALF_U_M) / TILE_BASE_M);
  const maxTu = Math.floor((site.centerU + PUMP_BASIN_HALF_U_M) / TILE_BASE_M);

  const tiles: TileData[] = [];
  for (let tu = minTu; tu <= maxTu; tu++) {
    for (let rawTs = minTsRaw; rawTs <= maxTsRaw; rawTs++) {
      if (tiles.length >= PUMP_BASIN_MAX_ACTIVE_TILES) break;
      const ts = floorMod(rawTs, totalTilesS);
      const key = { level: 0, ts, tu };
      if (!tileOverlapsPumpBasin(key, site, C)) continue;
      tiles.push(buildBaseLevel0Tile(site.ringKey, ts, tu, ctx));
    }
  }
  return { baseGround, baseWater, baseTiles: tiles };
}

/** Recomputes patched `TileData[]` for the bounded basin from authoritative `fillProgress`. */
export function buildPatchedTilesForFill(
  spec: RingSpec,
  site: PumpBasinSite,
  wrappedGround: Ground,
  pack: PumpBasinBaseTilePack,
  fillProgress: number,
): TileData[] {
  if (!site.supported || pack.baseTiles.length === 0) return [];
  const out: TileData[] = [];
  for (const baseTile of pack.baseTiles) {
    const patched = patchPumpBasinTileData(
      baseTile,
      site,
      wrappedGround,
      fillProgress,
      spec.circumferenceM,
      pack.baseWater,
    );
    if (patched) out.push(patched);
  }
  return out;
}
