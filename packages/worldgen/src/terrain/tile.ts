// Terrain tile generator: produces heights (67x67 with 1-sample border for normals),
// materials (65x65) and minH/maxH. Allocation per tile is limited to the result arrays.
import {
  floorMod,
  quantiseWaterFlow,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  type TileKey,
  WATER_KIND_IDS,
} from '@arcward/core';
import { dhypot } from '@arcward/detmath';
import { evalBuilderRowTerms, type RingContext } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { clearCarveSet } from '../water/carve/point-cache.ts';
import { carveTileGridWasm } from '../water/carve/tile-wasm/runtime.ts';
import { carveInSet, createCarveSet, emptyWaterInfo, gatherRegion } from '../water/carve/valley.ts';
import {
  assertTileLevel,
  classifyMaterialAtSnowLine,
  evalBaseHeightNormalised,
  evalBaseHeightNormalisedTs,
  evalCoarseBaseAtHoisted,
  evalRimScale,
  GULLY_MIN_OCTAVES,
  octavesForLevel,
  snowLineForUAbs,
} from './layers.ts';
import { fillTileBaseHeightsTs } from './tile-base-ts.ts';
import { fillTileBaseHeightsV2Ts } from './tile-base-v2-ts.ts';
import { resolveTerrainVersion } from './v2.ts';
import { classifyTileMaterialsWasm, fillTileBaseHeightsWasm } from './wasm/runtime.ts';
import { fillTileBaseHeightsV2Wasm } from './wasm/v2-runtime.ts';

// Reusable 67-element column coordinate scratch (overwritten per tile; Float64Array keeps
// exact integer ts0 even at great-ring scale where ts0 ~ 7e10 < 2^53).
const colTs0 = new Float64Array(TILE_HEIGHT_SAMPLES);
const colS = new Float64Array(TILE_HEIGHT_SAMPLES);
const colSAbs = new Float64Array(TILE_HEIGHT_SAMPLES);
const colXB = new Float64Array(TILE_HEIGHT_SAMPLES);
const rowBuilder = { yB: 0, bands: 0 };
const tileSet = createCarveSet();
const info = emptyWaterInfo();
const EMPTY_WATER_SURFACE = new Float32Array(0);

/** Non-dispatching canonical `ring-v1` tile generator (used by `ringV1Generator`). */
export function generateRingV1Tile(ctx: RingContext, key: TileKey): TileData {
  return generateTileImpl(ctx, key, true, false);
}

/** Generate one terrain tile at `key` with exact shared edges and borders. */
export function generateTile(ctx: RingContext, key: TileKey): TileData {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    Array.isArray(ctx.spec)
  ) {
    throw new RangeError('generateTile: invalid RingContext');
  }
  if (!key || typeof key !== 'object' || Array.isArray(key)) {
    throw new RangeError('generateTile: invalid TileKey');
  }
  const custom = resolveNonDefaultGenerator(ctx.spec);
  if (custom) return custom.generateTile(ctx, key);
  return generateTileImpl(ctx, key, true, true);
}

/**
 * Pure-TypeScript reference path for `generateTile`, kept bit-identical to the WASM kernel
 * for parity verification, speedup benchmarks, and environments without dynamic Wasm.
 */
export function generateTileTs(ctx: RingContext, key: TileKey): TileData {
  return generateTileImpl(ctx, key, false, true);
}

function generateTileImpl(
  ctx: RingContext,
  key: TileKey,
  useWasm: boolean,
  allowV2: boolean,
): TileData {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    Array.isArray(ctx.spec)
  ) {
    throw new RangeError('generateTile: invalid RingContext');
  }
  if (!key || typeof key !== 'object' || Array.isArray(key)) {
    throw new RangeError('generateTile: invalid TileKey');
  }
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`tile coordinates (${ts}, ${tu}) must be safe integers`);
  }

  const step = 1 << level; // Sample spacing in metres (1 at L0, 4096 at L12).
  const octaveEnd = octavesForLevel(level);
  const coarseOnly = octaveEnd <= 0;
  const tilesAround0 = ctx.tilesAround0;
  if (
    !Number.isFinite(tilesAround0) ||
    tilesAround0 < step ||
    !Number.isFinite(ctx.invTilesAround0) ||
    !(ctx.invTilesAround0 > 0) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !(ctx.invHalfWidthM > 0) ||
    !Array.isArray(ctx.provinceStyles) ||
    ctx.provinceStyles.length === 0 ||
    !ctx.materialsById
  ) {
    throw new RangeError('generateTile: degenerate RingContext dimensions');
  }
  // Wrap `ts` modulo the level tile count before multiplying by `step` so large safe-integer
  // indices never overflow MAX_SAFE_INTEGER on `ts * step` or `baseTs0 + carry` (#899).
  const wrappedTs = floorMod(ts, tilesAround0 / step);
  const baseTs0 = wrappedTs * step; // Exact integer in [0, tilesAround0) since tilesAround0 is a multiple of 2^12.

  const invTilesAround0 = ctx.invTilesAround0;
  const builderPeriodS = ctx.builderPeriodS;
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const offsetM = (col - 1) * step;
    const carry = Math.floor(offsetM / TILE_BASE_M);
    const rawTs = baseTs0 + carry;
    const ts0c = rawTs >= 0 && rawTs < tilesAround0 ? rawTs : floorMod(rawTs, tilesAround0);
    const sc = offsetM - carry * TILE_BASE_M;
    colTs0[col] = ts0c;
    colS[col] = sc;
    colSAbs[col] = ts0c * TILE_BASE_M + sc;
  }

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  const nMat = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
  let waterSurface: Float32Array | undefined;
  let waterFlow: Int8Array | undefined;
  let waterKind: Uint8Array | undefined;

  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  const baseTuVert = tu * TILE_QUADS;
  const isV2 = allowV2 && resolveTerrainVersion(ctx) === 2;

  const wasmBaseH = useWasm
    ? isV2
      ? fillTileBaseHeightsV2Wasm(ctx, baseTs0, baseTuVert, step, octaveEnd)
      : fillTileBaseHeightsWasm(ctx, colTs0, colS, baseTuVert, step, octaveEnd)
    : null;
  const baseHeights =
    wasmBaseH ??
    (isV2
      ? fillTileBaseHeightsV2Ts(ctx, baseTs0, baseTuVert, step, octaveEnd)
      : fillTileBaseHeightsTs(ctx, colTs0, colS, baseTuVert, step, octaveEnd));
  if (baseHeights === null && coarseOnly) {
    // Rare boundary fallback when fast path rejects out-of-range coords.
    const invTileBase = 1 / TILE_BASE_M;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      let sNorm = ((colTs0[col] as number) + (colS[col] as number) * invTileBase) * invTilesAround0;
      if (sNorm >= 1) sNorm = 0;
      colXB[col] = sNorm * builderPeriodS;
    }
  }

  try {
    if (coarseOnly && isV2) {
      // L12 fallback root tiles (step = 4096 m, 262 km edge) are coarser than province
      // river/valley reaches (<= 0.45 * cellM). Skip building province/fine drainage networks
      // on v2 while keeping tileSet.ctx set so sea classification (base < waterLevelM) runs
      // identically in WASM and TS (#6561). L0..L11 and all v1 tiles stay bit-identical.
      tileSet.ctx = ctx;
      tileSet.provinces.length = 0;
      tileSet.fineGrid = null;
    } else {
      // The provinces whose water reaches this tile (border samples included), then each sample
      // carved exactly as a single-place query would carve it.
      gatherRegion(
        ctx,
        baseTs0 * TILE_BASE_M + (TILE_QUADS / 2) * step,
        (TILE_QUADS / 2 + 1) * step,
        (baseTuVert - 1) * step,
        (baseTuVert + TILE_QUADS + 1) * step,
        tileSet,
      );
    }
    const gullies = octaveEnd >= GULLY_MIN_OCTAVES;
    let anyWater = false;

    const invHalfW = ctx.invHalfWidthM;
    const wasmCarved =
      useWasm && wasmBaseH !== null
        ? carveTileGridWasm(ctx, tileSet, colSAbs, baseTuVert, step, wasmBaseH, gullies, heights)
        : null;

    if (wasmCarved !== null) {
      minH = wasmCarved.minH;
      maxH = wasmCarved.maxH;
      anyWater = wasmCarved.anyWater;
      waterSurface = wasmCarved.waterSurface;
      waterFlow = wasmCarved.waterFlow;
      waterKind = wasmCarved.waterKind;
    } else {
      for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
        const u = (baseTuVert + (row - 1)) * step;
        const rowOff = row * TILE_HEIGHT_SAMPLES;
        const interiorRow = row >= 1 && row <= TILE_MATERIAL_SAMPLES;
        let rowYB = 0;
        let rowBands = 0;
        let rowRimScale = 0;
        if (baseHeights === null && coarseOnly) {
          const uNorm = u * invHalfW;
          evalBuilderRowTerms(
            ctx.builderSkew,
            ctx.builderBandPhase,
            ctx.builderBandAmp,
            uNorm,
            rowBuilder,
          );
          rowYB = rowBuilder.yB;
          rowBands = rowBuilder.bands;
          rowRimScale = evalRimScale(uNorm < 0 ? -uNorm : uNorm);
        }
        for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
          const base =
            baseHeights !== null
              ? (baseHeights[rowOff + col] as number)
              : coarseOnly
                ? evalCoarseBaseAtHoisted(ctx, colXB[col] as number, rowYB, rowBands, rowRimScale)
                : (useWasm ? evalBaseHeightNormalised : evalBaseHeightNormalisedTs)(
                    ctx,
                    colTs0[col] as number,
                    colS[col] as number,
                    u,
                    octaveEnd,
                  );
          const interior = interiorRow && col >= 1 && col <= TILE_MATERIAL_SAMPLES;
          const h = carveInSet(
            tileSet,
            colSAbs[col] as number,
            u,
            base,
            gullies,
            interior ? info : null,
          );
          const hf = Math.fround(h);
          heights[rowOff + col] = hf;
          if (hf < minH) minH = hf;
          if (hf > maxH) maxH = hf;
          if (interior && info.kind !== WATER_KIND_IDS.none) {
            if (!anyWater) {
              waterSurface = new Float32Array(nMat);
              waterSurface.fill(Number.NaN);
              waterFlow = new Int8Array(nMat * 2);
              waterKind = new Uint8Array(nMat);
              anyWater = true;
            }
            const m = (row - 1) * TILE_MATERIAL_SAMPLES + (col - 1);
            (waterKind as Uint8Array)[m] = info.kind;
            (waterSurface as Float32Array)[m] = info.surfaceM;
            if (info.flowS !== 0) (waterFlow as Int8Array)[2 * m] = quantiseWaterFlow(info.flowS);
            if (info.flowU !== 0)
              (waterFlow as Int8Array)[2 * m + 1] = quantiseWaterFlow(info.flowU);
          }
        }
      }
    }

    // Materials at the 65x65 tile vertices, using central-difference slope from the 67x67
    // height grid so adjacent tiles compute bit-for-bit identical slopes and materials on edges.
    if (
      !useWasm ||
      !classifyTileMaterialsWasm(
        ctx,
        heights,
        anyWater && waterSurface ? waterSurface : EMPTY_WATER_SURFACE,
        anyWater,
        baseTuVert,
        step,
        material,
      )
    ) {
      const invTwoStep = 0.5 / step;
      for (let vy = 0; vy < TILE_MATERIAL_SAMPLES; vy++) {
        const row = vy + 1;
        const u = (baseTuVert + vy) * step;
        const uAbs = Math.abs(u * invHalfW);
        const snowLineM = snowLineForUAbs(uAbs);
        const hRow = row * TILE_HEIGHT_SAMPLES;
        const hPrev = (row - 1) * TILE_HEIGHT_SAMPLES;
        const hNext = (row + 1) * TILE_HEIGHT_SAMPLES;
        const mRow = vy * TILE_MATERIAL_SAMPLES;
        for (let vx = 0; vx < TILE_MATERIAL_SAMPLES; vx++) {
          const col = vx + 1;
          const hCenter = heights[hRow + col] as number;
          const dhds =
            ((heights[hRow + col + 1] as number) - (heights[hRow + col - 1] as number)) *
            invTwoStep;
          const dhdu =
            ((heights[hNext + col] as number) - (heights[hPrev + col] as number)) * invTwoStep;
          const sq = dhds * dhds + dhdu * dhdu;
          const slope = Number.isFinite(sq) ? Math.sqrt(sq) : dhypot(dhds, dhdu);
          material[mRow + vx] = classifyMaterialAtSnowLine(
            ctx,
            hCenter,
            slope,
            snowLineM,
            anyWater && waterSurface ? (waterSurface[mRow + vx] as number) : Number.NaN,
          );
        }
      }
    }

    const safeMinH = Number.isFinite(minH) ? minH : 0;
    const safeMaxH = Number.isFinite(maxH) ? maxH : 0;
    return {
      key: { level, ts, tu },
      ringKey: ctx.ringKey,
      heights,
      material,
      minH: safeMinH,
      maxH: safeMaxH,
      // Dry tiles leave the optional water arrays out.
      ...(anyWater && waterSurface && waterFlow && waterKind
        ? { waterSurface, waterFlow, waterKind }
        : {}),
    };
  } finally {
    clearCarveSet(tileSet);
  }
}
