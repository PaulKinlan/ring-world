// Terrain tile generator: produces heights (67x67 with 1-sample border for normals),
// materials (65x65) and minH/maxH. Allocation per tile is limited to the result arrays.
import {
  floorMod,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  type TileKey,
} from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import {
  assertTileLevel,
  classifyMaterial,
  evalHeightNormalised,
  octavesForLevel,
} from './layers.ts';

// Reusable 67-element column coordinate scratch (overwritten per tile; Float64Array keeps
// exact integer ts0 even at great-ring scale where ts0 ~ 7e10 < 2^53).
const colTs0 = new Float64Array(TILE_HEIGHT_SAMPLES);
const colS = new Float64Array(TILE_HEIGHT_SAMPLES);

/** Generate one terrain tile at `key` with exact shared edges and borders. */
export function generateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);

  const step = 1 << level; // Sample spacing in metres (1 at L0, 4096 at L12).
  const octaveEnd = octavesForLevel(level);
  const tilesAround0 = ctx.tilesAround0;
  const baseTs0 = ts * step; // Exact integer since tileEdgeM(L) / TILE_BASE_M = 2^L = step.

  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const offsetM = (col - 1) * step;
    const carry = Math.floor(offsetM / TILE_BASE_M);
    colTs0[col] = floorMod(baseTs0 + carry, tilesAround0);
    colS[col] = offsetM - carry * TILE_BASE_M;
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);

  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  const baseTuVert = tu * TILE_QUADS;

  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const u = (baseTuVert + (row - 1)) * step;
    const rowOff = row * TILE_HEIGHT_SAMPLES;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const hf = Math.fround(
        evalHeightNormalised(ctx, colTs0[col] as number, colS[col] as number, u, octaveEnd),
      );
      heights[rowOff + col] = hf;
      if (hf < minH) minH = hf;
      if (hf > maxH) maxH = hf;
    }
  }

  // Materials at the 65x65 tile vertices, using central-difference slope from the 67x67
  // height grid so adjacent tiles compute bit-for-bit identical slopes and materials on edges.
  const invTwoStep = 0.5 / step;
  const invHalfW = ctx.invHalfWidthM;
  for (let vy = 0; vy < TILE_MATERIAL_SAMPLES; vy++) {
    const row = vy + 1;
    const u = (baseTuVert + vy) * step;
    const uAbs = Math.abs(u * invHalfW);
    const hRow = row * TILE_HEIGHT_SAMPLES;
    const hPrev = (row - 1) * TILE_HEIGHT_SAMPLES;
    const hNext = (row + 1) * TILE_HEIGHT_SAMPLES;
    const mRow = vy * TILE_MATERIAL_SAMPLES;
    for (let vx = 0; vx < TILE_MATERIAL_SAMPLES; vx++) {
      const col = vx + 1;
      const hCenter = heights[hRow + col] as number;
      const dhds =
        ((heights[hRow + col + 1] as number) - (heights[hRow + col - 1] as number)) * invTwoStep;
      const dhdu =
        ((heights[hNext + col] as number) - (heights[hPrev + col] as number)) * invTwoStep;
      const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
      material[mRow + vx] = classifyMaterial(ctx, hCenter, slope, uAbs);
    }
  }

  return {
    key: { level, ts, tu },
    ringKey: ctx.ringKey,
    heights,
    material,
    minH,
    maxH,
  };
}
