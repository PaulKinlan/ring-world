// Tile height/slope/material CPU+WASM baking helpers for GpuTileCache.
import {
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  tileEdgeM,
} from '@arcward/core';
import { bakeMixedAndCoastalMaterialBytes } from './cache-coast.ts';
import {
  clampHalfFinite,
  floatToHalf,
  getSlopeF16View,
  HALF_MAX_FINITE,
  halfToFloat,
  IS_LITTLE_ENDIAN,
  WATER_LEVEL_M,
} from './cache-shared.ts';
import { bakeTerrainLayerWasm } from './cache-wasm.ts';

function clampHalfInline(v: number): number {
  return v >= -HALF_MAX_FINITE && v <= HALF_MAX_FINITE ? v : clampHalfFinite(v);
}

/** Bakes 65x65 rg16float slopes directly from `src`, or adds `(src - base)` delta slopes when `base` is set. */
function updateSlopesFromHeights(
  src: Float32Array,
  base: Float32Array | null,
  mats: Uint8Array,
  wId: number,
  skipW: boolean,
  inv2: number,
  out: Uint16Array,
): void {
  const f16 = getSlopeF16View(out);
  const hs = TILE_HEIGHT_SAMPLES;
  if (!base && f16) {
    const wSkip = skipW ? wId : -1;
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      const hRow = (iy + 1) * hs + 1;
      const mRow = iy * TILE_MATERIAL_SAMPLES;
      const outBase = mRow * 2;
      for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
        const o = outBase + ix * 2;
        if ((mats[mRow + ix] as number) === wSkip) {
          out[o] = 0;
          out[o + 1] = 0;
          continue;
        }
        const idx = hRow + ix;
        f16[o] = clampHalfInline(((src[idx + 1] as number) - (src[idx - 1] as number)) * inv2);
        f16[o + 1] = clampHalfInline(
          ((src[idx + hs] as number) - (src[idx - hs] as number)) * inv2,
        );
      }
    }
    return;
  }
  for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
    const hRow = (iy + 1) * hs + 1;
    const mRow = iy * TILE_MATERIAL_SAMPLES;
    const outBase = mRow * 2;
    for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
      const o = outBase + ix * 2;
      if (skipW && (mats[mRow + ix] as number) === wId) {
        if (!base) {
          out[o] = 0;
          out[o + 1] = 0;
        }
        continue;
      }
      const idx = hRow + ix;
      let dS = (src[idx + 1] as number) - (src[idx - 1] as number);
      let dU = (src[idx + hs] as number) - (src[idx - hs] as number);
      if (base) {
        dS -= (base[idx + 1] as number) - (base[idx - 1] as number);
        dU -= (base[idx + hs] as number) - (base[idx - hs] as number);
        if (dS === 0 && dU === 0) continue;
      }
      const pS = base ? (f16 ? (f16[o] as number) : halfToFloat(out[o] as number)) : 0;
      const pU = base ? (f16 ? (f16[o + 1] as number) : halfToFloat(out[o + 1] as number)) : 0;
      const dhds = clampHalfInline(pS + dS * inv2);
      const dhdu = clampHalfInline(pU + dU * inv2);
      if (f16) {
        f16[o] = dhds;
        f16[o + 1] = dhdu;
      } else {
        out[o] = floatToHalf(dhds);
        out[o + 1] = floatToHalf(dhdu);
      }
    }
  }
}

/** Adds softened height deltas into `slopeScratch`, preserving coastal & elevated river slopes (#6383). */
export function syncSoftenedLayerSlopes(
  uploadHeights: Float32Array,
  bakedHeights: Float32Array,
  data: TileData,
  waterId: number,
  preserveSeabed: boolean,
  hasWater: boolean,
  slopeScratch: Uint16Array,
): boolean {
  if (uploadHeights === bakedHeights) return false;
  const inv2 = 0.5 / (tileEdgeM(data.key.level) / TILE_QUADS);
  updateSlopesFromHeights(
    uploadHeights,
    bakedHeights,
    data.material,
    waterId,
    !preserveSeabed && hasWater,
    inv2,
    slopeScratch,
  );
  return true;
}

/**
 * Prepares clamped surface heights, flat-ocean slopes, and coastal bleed-free sRGB material
 * bytes into caller-provided scratch buffers (zero heap allocation).
 * Returns the Float32Array height buffer to upload into `heightTex`.
 */
export function bakeTerrainLayer(
  data: TileData,
  waterId: number,
  linearPalette: Float32Array,
  paletteBytes: Uint8Array,
  paletteU32: Uint32Array,
  heightScratch: Float32Array,
  slopeScratch: Uint16Array,
  materialScratch: Uint8Array,
  materialScratchU32: Uint32Array,
  waterLevelM = WATER_LEVEL_M,
  coastalFallbackId = 1,
  preserveSeabed = false,
): Float32Array {
  const matIds = data.material;
  const heights = data.heights;
  const texelCount = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
  const sentinelM = waterLevelM - 1e-3;
  const invTwoStep = 0.5 / (tileEdgeM(data.key.level) / TILE_QUADS);

  const wasmOut = bakeTerrainLayerWasm(
    data,
    waterId,
    invTwoStep,
    linearPalette,
    paletteU32,
    heightScratch,
    slopeScratch,
    materialScratch,
    materialScratchU32,
    waterLevelM,
    coastalFallbackId,
    preserveSeabed,
  );
  if (wasmOut !== null) return wasmOut;

  let hasWater = false;
  let hasLand = false;
  let firstDryId = -1;
  let hasMixedDry = false;
  let uniform = false;
  if ((matIds.byteOffset & 3) === 0 && texelCount >= 4) {
    const firstByte = matIds[0] ?? 0;
    const expectedU32 = (firstByte * 0x01010101) >>> 0;
    const matU32 = new Uint32Array(matIds.buffer, matIds.byteOffset, texelCount >> 2);
    uniform = (matIds[texelCount - 1] ?? 0) === firstByte;
    for (let j = 0; uniform && j < matU32.length; j++) {
      if ((matU32[j] as number) !== expectedU32) uniform = false;
    }
    if (uniform) {
      if (firstByte === waterId) hasWater = true;
      else {
        hasLand = true;
        firstDryId = firstByte;
      }
    }
  }
  if (!uniform) {
    for (let i = 0; i < texelCount; i++) {
      const id = matIds[i] ?? 0;
      if (id === waterId) hasWater = true;
      else {
        hasLand = true;
        if (firstDryId < 0) firstDryId = id;
        else if (id !== firstDryId) {
          hasMixedDry = true;
          if (hasWater) break;
        }
      }
    }
  }

  let uploadHeights: Float32Array;

  if (preserveSeabed) {
    if (!hasWater && data.minH >= waterLevelM) {
      uploadHeights = heights;
    } else {
      heightScratch.set(heights);
      if (hasWater) {
        // Keep deep carved seabeds intact while ensuring exact water-level sea texels stay
        // strictly below waterLevelM so far M1 flat-water restoration still detects them.
        for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
          const hRow = (iy + 1) * TILE_HEIGHT_SAMPLES + 1;
          const mRow = iy * TILE_MATERIAL_SAMPLES;
          for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
            if ((matIds[mRow + ix] as number) === waterId) {
              const rawH = heightScratch[hRow + ix] as number;
              if (rawH <= waterLevelM && rawH > sentinelM) {
                heightScratch[hRow + ix] = sentinelM;
              }
            }
          }
        }
      }
      uploadHeights = heightScratch;
    }
    updateSlopesFromHeights(heights, null, matIds, waterId, false, invTwoStep, slopeScratch);
  } else if (hasWater && !hasLand) {
    heightScratch.fill(sentinelM);
    slopeScratch.fill(0);
    uploadHeights = heightScratch;
  } else {
    let slopeSrc: Float32Array;
    if (!hasWater && data.minH >= waterLevelM) {
      slopeSrc = heights;
      uploadHeights = heights;
    } else {
      for (let i = 0; i < heightScratch.length; i++) {
        const h = heights[i] as number;
        heightScratch[i] = Math.max(h, waterLevelM);
      }
      slopeSrc = heightScratch;
      uploadHeights = heightScratch;
    }

    updateSlopesFromHeights(slopeSrc, null, matIds, waterId, hasWater, invTwoStep, slopeScratch);

    if (hasWater) {
      for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
        const hRow = (iy + 1) * TILE_HEIGHT_SAMPLES + 1;
        const mRow = iy * TILE_MATERIAL_SAMPLES;
        for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
          if ((matIds[mRow + ix] as number) === waterId) {
            // Preserve true submerged seabed depths (< waterLevelM) on mixed coastal tiles so
            // distant coastlines interpolate smooth sub-quad contours (#1055), while keeping
            // elevated water-tagged texels (e.g. waterfall plunge pools in M1) at sentinelM.
            const rawH = heights[hRow + ix] as number;
            heightScratch[hRow + ix] = rawH <= waterLevelM ? Math.min(rawH, sentinelM) : sentinelM;
          }
        }
      }
    }
  }

  if ((!hasWater || !hasLand) && !hasMixedDry) {
    const uniformId = hasWater ? waterId : Math.max(firstDryId, 0);
    if (IS_LITTLE_ENDIAN) {
      materialScratchU32.fill(paletteU32[uniformId] ?? 0);
    } else {
      const so = uniformId * 4;
      const b0 = paletteBytes[so] ?? 0;
      const b1 = paletteBytes[so + 1] ?? 0;
      const b2 = paletteBytes[so + 2] ?? 0;
      const b3 = paletteBytes[so + 3] ?? 0;
      for (let i = 0; i < texelCount; i++) {
        const do_ = i * 4;
        materialScratch[do_] = b0;
        materialScratch[do_ + 1] = b1;
        materialScratch[do_ + 2] = b2;
        materialScratch[do_ + 3] = b3;
      }
    }
    return uploadHeights;
  }

  bakeMixedAndCoastalMaterialBytes(
    matIds,
    waterId,
    hasWater,
    hasMixedDry,
    preserveSeabed,
    linearPalette,
    paletteBytes,
    paletteU32,
    coastalFallbackId,
    materialScratch,
    materialScratchU32,
  );
  return uploadHeights;
}
