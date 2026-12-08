// Fixed-capacity LRU tile layer pool and WebGPU texture-array cache (`r32float` heights,
// `rg16float` dimensionless slopes, `rgba8unorm-srgb` pre-baked material albedo+roughness),
// bounded by quality and uploadBytesPerFrame.
//
// TileLayerPool and UploadBudget are pure (tested in Node without WebGPU); GpuTileCache wraps
// them with the actual WebGPU 2d-array textures.
import {
  memMetric,
  type Quality,
  type RingKey,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  type TileKey,
  tileEdgeM,
  tileKeyString,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  DEFAULT_TERRAIN_MATERIALS,
  linearToSrgbByte,
  MAX_TERRAIN_MATERIALS,
  packTerrainMaterials,
  packTerrainMaterialsRgba8Srgb,
  resolveCoastalFallbackMaterial,
  resolveWaterMaterial,
  type TerrainMaterialColor,
} from './materials.ts';

export const WATER_LEVEL_M = 0;

export const HEIGHT_TILE_BYTES = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES * 4; // 67 * 67 * 4 = 17,956
export const SLOPE_TILE_BYTES = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4; // 65 * 65 * rg16float = 16,900
export const MATERIAL_TILE_BYTES = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4; // 65 * 65 * rgba8unorm-srgb = 16,900
export const TILE_UPLOAD_BYTES = HEIGHT_TILE_BYTES + SLOPE_TILE_BYTES + MATERIAL_TILE_BYTES; // 51,756 bytes

const _f32Scratch = new Float32Array(1);
const _u32Scratch = new Uint32Array(_f32Scratch.buffer);
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function floatToHalf(val: number): number {
  _f32Scratch[0] = val;
  const x = _u32Scratch[0] ?? 0;
  const sign = (x >>> 16) & 0x8000;
  let mantissa = x & 0x007fffff;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mantissa = (mantissa | 0x00800000) >> (1 - exp);
    return sign | ((mantissa + 0x00001000) >> 13);
  }
  if (exp >= 31) {
    return (x & 0x7fffffff) > 0x7f800000 ? sign | 0x7e00 : sign | 0x7bff;
  }
  const rounded = mantissa + 0x00000fff + ((mantissa >> 13) & 1);
  if (rounded >= 0x00800000) {
    exp++;
    if (exp >= 31) return sign | 0x7bff;
    return sign | (exp << 10);
  }
  return sign | (exp << 10) | (rounded >> 13);
}

const COAST_DILATION_RADIUS = 5;
const DRY_BLEND_PASSES = 4;
const TEXEL_COUNT = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
const _coastAcc = new Float64Array(5);
const _workR = new Float32Array(TEXEL_COUNT);
const _workG = new Float32Array(TEXEL_COUNT);
const _workB = new Float32Array(TEXEL_COUNT);
const _workA = new Float32Array(TEXEL_COUNT);
const _dryR = new Float32Array(TEXEL_COUNT);
const _dryG = new Float32Array(TEXEL_COUNT);
const _dryB = new Float32Array(TEXEL_COUNT);
const _dryA = new Float32Array(TEXEL_COUNT);
const _filled = new Uint8Array(TEXEL_COUNT);
const _nextFilled = new Uint8Array(TEXEL_COUNT);

// Fast allocation-free separable [1, 2, 1] dry-material feathering (strictly excluding water
// texels and restricting boundary texels to shared edges so adjacent tiles agree bit-for-bit).
function blendMixedDryMaterials(matIds: Uint8Array, waterId: number): void {
  const n = TILE_MATERIAL_SAMPLES;
  const maxIdx = n - 1;
  for (let pass = 0; pass < DRY_BLEND_PASSES; pass++) {
    // Horizontal pass: ix = 0 and ix = maxIdx keep their values (no inward leak onto vertical seams).
    for (let iy = 0; iy < n; iy++) {
      const row = iy * n;
      _dryR[row] = _workR[row] ?? 0;
      _dryG[row] = _workG[row] ?? 0;
      _dryB[row] = _workB[row] ?? 0;
      _dryA[row] = _workA[row] ?? 0;
      const last = row + maxIdx;
      _dryR[last] = _workR[last] ?? 0;
      _dryG[last] = _workG[last] ?? 0;
      _dryB[last] = _workB[last] ?? 0;
      _dryA[last] = _workA[last] ?? 0;
      for (let ix = 1; ix < maxIdx; ix++) {
        const idx = row + ix;
        if ((matIds[idx] ?? 0) === waterId) continue;
        const cR = _workR[idx] ?? 0;
        const cG = _workG[idx] ?? 0;
        const cB = _workB[idx] ?? 0;
        const cA = _workA[idx] ?? 0;
        const lDry = (matIds[idx - 1] ?? 0) !== waterId;
        const rDry = (matIds[idx + 1] ?? 0) !== waterId;
        const lR = lDry ? (_workR[idx - 1] ?? cR) : cR;
        const lG = lDry ? (_workG[idx - 1] ?? cG) : cG;
        const lB = lDry ? (_workB[idx - 1] ?? cB) : cB;
        const lA = lDry ? (_workA[idx - 1] ?? cA) : cA;
        const rR = rDry ? (_workR[idx + 1] ?? cR) : cR;
        const rG = rDry ? (_workG[idx + 1] ?? cG) : cG;
        const rB = rDry ? (_workB[idx + 1] ?? cB) : cB;
        const rA = rDry ? (_workA[idx + 1] ?? cA) : cA;
        _dryR[idx] = 0.25 * lR + 0.5 * cR + 0.25 * rR;
        _dryG[idx] = 0.25 * lG + 0.5 * cG + 0.25 * rG;
        _dryB[idx] = 0.25 * lB + 0.5 * cB + 0.25 * rB;
        _dryA[idx] = 0.25 * lA + 0.5 * cA + 0.25 * rA;
      }
    }
    // Vertical pass: iy = 0 and iy = maxIdx keep their values (no inward leak onto horizontal seams).
    for (let ix = 0; ix < n; ix++) {
      _workR[ix] = _dryR[ix] ?? 0;
      _workG[ix] = _dryG[ix] ?? 0;
      _workB[ix] = _dryB[ix] ?? 0;
      _workA[ix] = _dryA[ix] ?? 0;
      const top = maxIdx * n + ix;
      _workR[top] = _dryR[top] ?? 0;
      _workG[top] = _dryG[top] ?? 0;
      _workB[top] = _dryB[top] ?? 0;
      _workA[top] = _dryA[top] ?? 0;
    }
    for (let iy = 1; iy < maxIdx; iy++) {
      const row = iy * n;
      for (let ix = 0; ix < n; ix++) {
        const idx = row + ix;
        if ((matIds[idx] ?? 0) === waterId) continue;
        const cR = _dryR[idx] ?? 0;
        const cG = _dryG[idx] ?? 0;
        const cB = _dryB[idx] ?? 0;
        const cA = _dryA[idx] ?? 0;
        const uDry = (matIds[idx - n] ?? 0) !== waterId;
        const dDry = (matIds[idx + n] ?? 0) !== waterId;
        const uR = uDry ? (_dryR[idx - n] ?? cR) : cR;
        const uG = uDry ? (_dryG[idx - n] ?? cG) : cG;
        const uB = uDry ? (_dryB[idx - n] ?? cB) : cB;
        const uA = uDry ? (_dryA[idx - n] ?? cA) : cA;
        const dR = dDry ? (_dryR[idx + n] ?? cR) : cR;
        const dG = dDry ? (_dryG[idx + n] ?? cG) : cG;
        const dB = dDry ? (_dryB[idx + n] ?? cB) : cB;
        const dA = dDry ? (_dryA[idx + n] ?? cA) : cA;
        _workR[idx] = 0.25 * uR + 0.5 * cR + 0.25 * dR;
        _workG[idx] = 0.25 * uG + 0.5 * cG + 0.25 * dG;
        _workB[idx] = 0.25 * uB + 0.5 * cB + 0.25 * dB;
        _workA[idx] = 0.25 * uA + 0.5 * cA + 0.25 * dA;
      }
    }
  }
}

function accumulateFilledNeighbor(
  filled: Uint8Array,
  nx: number,
  ny: number,
  acc: Float64Array,
): void {
  if (nx < 0 || nx >= TILE_MATERIAL_SAMPLES || ny < 0 || ny >= TILE_MATERIAL_SAMPLES) return;
  const idx = ny * TILE_MATERIAL_SAMPLES + nx;
  if (filled[idx] === 0) return;
  acc[0] = (acc[0] ?? 0) + (_workR[idx] ?? 0);
  acc[1] = (acc[1] ?? 0) + (_workG[idx] ?? 0);
  acc[2] = (acc[2] ?? 0) + (_workB[idx] ?? 0);
  acc[3] = (acc[3] ?? 0) + (_workA[idx] ?? 0);
  acc[4] = (acc[4] ?? 0) + 1;
}

function accumulateEdgeRestricted(
  ix: number,
  iy: number,
  filled: Uint8Array,
  acc: Float64Array,
): void {
  const onLeftOrRight = ix === 0 || ix === TILE_MATERIAL_SAMPLES - 1;
  const onBottomOrTop = iy === 0 || iy === TILE_MATERIAL_SAMPLES - 1;
  if (onLeftOrRight && onBottomOrTop) return;
  if (onLeftOrRight) {
    accumulateFilledNeighbor(filled, ix, iy - 1, acc);
    accumulateFilledNeighbor(filled, ix, iy + 1, acc);
    return;
  }
  accumulateFilledNeighbor(filled, ix - 1, iy, acc);
  accumulateFilledNeighbor(filled, ix + 1, iy, acc);
}

function accumulateAllNeighbors(
  ix: number,
  iy: number,
  filled: Uint8Array,
  acc: Float64Array,
): void {
  accumulateFilledNeighbor(filled, ix - 1, iy, acc);
  accumulateFilledNeighbor(filled, ix + 1, iy, acc);
  accumulateFilledNeighbor(filled, ix, iy - 1, acc);
  accumulateFilledNeighbor(filled, ix, iy + 1, acc);
  if ((acc[4] ?? 0) === 0) {
    accumulateFilledNeighbor(filled, ix - 1, iy - 1, acc);
    accumulateFilledNeighbor(filled, ix + 1, iy - 1, acc);
    accumulateFilledNeighbor(filled, ix - 1, iy + 1, acc);
    accumulateFilledNeighbor(filled, ix + 1, iy + 1, acc);
  }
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

  let hasWater = false;
  let hasLand = false;
  let firstDryId = -1;
  let hasMixedDry = false;
  for (let i = 0; i < texelCount; i++) {
    const id = matIds[i] ?? 0;
    if (id === waterId) {
      hasWater = true;
    } else {
      hasLand = true;
      if (firstDryId < 0) firstDryId = id;
      else if (id !== firstDryId) hasMixedDry = true;
    }
  }

  let uploadHeights: Float32Array;
  const invTwoStep = 0.5 / (tileEdgeM(data.key.level) / TILE_QUADS);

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
            if ((matIds[mRow + ix] ?? 0) === waterId) {
              const rawH = heightScratch[hRow + ix] ?? sentinelM;
              if (rawH <= waterLevelM && rawH > sentinelM) {
                heightScratch[hRow + ix] = sentinelM;
              }
            }
          }
        }
      }
      uploadHeights = heightScratch;
    }
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      const hRow = (iy + 1) * TILE_HEIGHT_SAMPLES + 1;
      const outBase = iy * TILE_MATERIAL_SAMPLES * 2;
      for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
        const idx = hRow + ix;
        const dhds = ((heights[idx + 1] ?? 0) - (heights[idx - 1] ?? 0)) * invTwoStep;
        const dhdu =
          ((heights[idx + TILE_HEIGHT_SAMPLES] ?? 0) - (heights[idx - TILE_HEIGHT_SAMPLES] ?? 0)) *
          invTwoStep;
        slopeScratch[outBase + ix * 2] = floatToHalf(dhds);
        slopeScratch[outBase + ix * 2 + 1] = floatToHalf(dhdu);
      }
    }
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
        heightScratch[i] = Math.max(heights[i] ?? 0, waterLevelM);
      }
      slopeSrc = heightScratch;
      uploadHeights = heightScratch;
    }

    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      const hRow = (iy + 1) * TILE_HEIGHT_SAMPLES + 1;
      const mRow = iy * TILE_MATERIAL_SAMPLES;
      const outBase = mRow * 2;
      for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
        const o = outBase + ix * 2;
        if (hasWater && (matIds[mRow + ix] ?? 0) === waterId) {
          slopeScratch[o] = 0;
          slopeScratch[o + 1] = 0;
          continue;
        }
        const idx = hRow + ix;
        const dhds = ((slopeSrc[idx + 1] ?? 0) - (slopeSrc[idx - 1] ?? 0)) * invTwoStep;
        const dhdu =
          ((slopeSrc[idx + TILE_HEIGHT_SAMPLES] ?? 0) -
            (slopeSrc[idx - TILE_HEIGHT_SAMPLES] ?? 0)) *
          invTwoStep;
        slopeScratch[o] = floatToHalf(dhds);
        slopeScratch[o + 1] = floatToHalf(dhdu);
      }
    }

    if (hasWater) {
      for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
        const hRow = (iy + 1) * TILE_HEIGHT_SAMPLES + 1;
        const mRow = iy * TILE_MATERIAL_SAMPLES;
        for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
          if ((matIds[mRow + ix] ?? 0) === waterId) {
            heightScratch[hRow + ix] = sentinelM;
          }
        }
      }
    }
  }

  if ((!hasWater || !hasLand) && !hasMixedDry) {
    if (IS_LITTLE_ENDIAN) {
      for (let i = 0; i < texelCount; i++) {
        materialScratchU32[i] = paletteU32[matIds[i] ?? 0] ?? 0;
      }
    } else {
      for (let i = 0; i < texelCount; i++) {
        const so = (matIds[i] ?? 0) * 4;
        const do_ = i * 4;
        materialScratch[do_] = paletteBytes[so] ?? 0;
        materialScratch[do_ + 1] = paletteBytes[so + 1] ?? 0;
        materialScratch[do_ + 2] = paletteBytes[so + 2] ?? 0;
        materialScratch[do_ + 3] = paletteBytes[so + 3] ?? 0;
      }
    }
    return uploadHeights;
  }

  // Feather transitions between mixed dry materials (e.g. sand <-> grass <-> rock) using an
  // edge-consistent stencil before coastal dilation so boundaries blend gradually at every LOD.
  for (let i = 0; i < texelCount; i++) {
    const id = matIds[i] ?? 0;
    if (id !== waterId) {
      const po = id * 4;
      _workR[i] = linearPalette[po] ?? 0;
      _workG[i] = linearPalette[po + 1] ?? 0;
      _workB[i] = linearPalette[po + 2] ?? 0;
      _workA[i] = linearPalette[po + 3] ?? 0;
      _filled[i] = 1;
    } else {
      _filled[i] = 0;
    }
  }

  if (hasMixedDry) {
    blendMixedDryMaterials(matIds, waterId);
  }

  if (hasWater) {
    const maxIdx = TILE_MATERIAL_SAMPLES - 1;
    for (let pass = 0; pass < COAST_DILATION_RADIUS; pass++) {
      let anyChanged = false;
      _nextFilled.set(_filled);
      for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
        const mRow = iy * TILE_MATERIAL_SAMPLES;
        const isYEdge = iy === 0 || iy === maxIdx;
        for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
          const mIdx = mRow + ix;
          if (_filled[mIdx] !== 0) continue;
          const isXEdge = ix === 0 || ix === maxIdx;
          if (isXEdge && isYEdge) continue; // Corner texels never pull from tile-private neighbors.
          _coastAcc.fill(0);
          if (isXEdge || isYEdge) {
            // Shared edges pull strictly along the shared boundary so adjacent tiles agree bit-for-bit.
            accumulateEdgeRestricted(ix, iy, _filled, _coastAcc);
          } else {
            accumulateAllNeighbors(ix, iy, _filled, _coastAcc);
          }
          const count = _coastAcc[4] ?? 0;
          if (count > 0) {
            const inv = 1 / count;
            _workR[mIdx] = (_coastAcc[0] ?? 0) * inv;
            _workG[mIdx] = (_coastAcc[1] ?? 0) * inv;
            _workB[mIdx] = (_coastAcc[2] ?? 0) * inv;
            _workA[mIdx] = (_coastAcc[3] ?? 0) * inv;
            _nextFilled[mIdx] = 1;
            anyChanged = true;
          }
        }
      }
      _filled.set(_nextFilled);
      if (!anyChanged) break;
    }

    // Fallback for boundary water texels that are within stride-2 distance (<= 2) of strictly
    // interior dry land when the shared boundary itself had no land within radius 3. Along the
    // shared seam itself h = 0 so fs renders waterMaterial, while coarse triangles sloping upward
    // from the boundary into this tile still shed water blue. Skip when preserveSeabed is true
    // because suppressing shoreWater would expose a seam between mixed and all-water neighbors.
    if (!preserveSeabed) {
      const fbOff = coastalFallbackId * 4;
      const fbR = linearPalette[fbOff] ?? 0.55;
      const fbG = linearPalette[fbOff + 1] ?? 0.45;
      const fbB = linearPalette[fbOff + 2] ?? 0.3;
      const fbA = linearPalette[fbOff + 3] ?? 0.9;
      for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
        const mRow = iy * TILE_MATERIAL_SAMPLES;
        const isYEdge = iy === 0 || iy === maxIdx;
        for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
          const mIdx = mRow + ix;
          if (_filled[mIdx] !== 0) continue;
          const isXEdge = ix === 0 || ix === maxIdx;
          if (!isXEdge && !isYEdge) continue;
          if (isXEdge && isYEdge) {
            _coastAcc.fill(0);
            accumulateAllNeighbors(ix, iy, _filled, _coastAcc);
            if ((_coastAcc[4] ?? 0) > 0) {
              _workR[mIdx] = fbR;
              _workG[mIdx] = fbG;
              _workB[mIdx] = fbB;
              _workA[mIdx] = fbA;
              _filled[mIdx] = 1;
            }
            continue;
          }
          // Check raw interior dry land within stride-2 + filter footprint (<= 4 texels inward).
          let rSum = 0;
          let gSum = 0;
          let bSum = 0;
          let aSum = 0;
          let cnt = 0;
          for (let dy = -4; dy <= 4; dy++) {
            const ny = iy + dy;
            if (ny < 0 || ny >= TILE_MATERIAL_SAMPLES) continue;
            for (let dx = -4; dx <= 4; dx++) {
              const nx = ix + dx;
              if (nx < 0 || nx >= TILE_MATERIAL_SAMPLES) continue;
              const nId = matIds[ny * TILE_MATERIAL_SAMPLES + nx] ?? 0;
              if (nId !== waterId) {
                const po = nId * 4;
                rSum += linearPalette[po] ?? 0;
                gSum += linearPalette[po + 1] ?? 0;
                bSum += linearPalette[po + 2] ?? 0;
                aSum += linearPalette[po + 3] ?? 0;
                cnt++;
              }
            }
          }
          if (cnt > 0) {
            const inv = 1 / cnt;
            _workR[mIdx] = rSum * inv;
            _workG[mIdx] = gSum * inv;
            _workB[mIdx] = bSum * inv;
            _workA[mIdx] = aSum * inv;
            _filled[mIdx] = 1;
          }
        }
      }
    }
  }

  for (let i = 0; i < texelCount; i++) {
    const do_ = i * 4;
    if (_filled[i] !== 0) {
      materialScratch[do_] = linearToSrgbByte(_workR[i] ?? 0);
      materialScratch[do_ + 1] = linearToSrgbByte(_workG[i] ?? 0);
      materialScratch[do_ + 2] = linearToSrgbByte(_workB[i] ?? 0);
      materialScratch[do_ + 3] = Math.max(
        0,
        Math.min(255, Math.round(Math.max(0, Math.min(1, _workA[i] ?? 0)) * 255)),
      );
    } else {
      const so = waterId * 4;
      materialScratch[do_] = paletteBytes[so] ?? 0;
      materialScratch[do_ + 1] = paletteBytes[so + 1] ?? 0;
      materialScratch[do_ + 2] = paletteBytes[so + 2] ?? 0;
      materialScratch[do_ + 3] = paletteBytes[so + 3] ?? 0;
    }
  }
  return uploadHeights;
}

export interface TerrainQualityConfig {
  /** Number of resident layers in the height & material texture arrays. */
  capacity: number;
  /** Maximum tile bytes uploaded to the GPU in a single frame. */
  uploadBytesPerFrame: number;
}

/**
 * Computes terrain cache sizing for a quality level, clamped to the device's
 * maxTextureArrayLayers limit (256 by default in WebGPU when higher limits aren't requested).
 */
export function qualityTerrainConfig(
  quality: Quality,
  maxTextureArrayLayers = 256,
): TerrainQualityConfig {
  const maxLayers = Math.max(1, Math.floor(maxTextureArrayLayers));
  if (quality === 'high') {
    return {
      capacity: Math.min(512, maxLayers),
      uploadBytesPerFrame: 512 * 1024,
    };
  }
  return {
    capacity: Math.min(256, maxLayers),
    uploadBytesPerFrame: 256 * 1024,
  };
}

/** Enforces a per-frame upload byte cap (at most uploadBytesPerFrame uploaded per frame). */
export class UploadBudget {
  #limitBytes: number;
  #usedBytes = 0;

  constructor(limitBytes: number) {
    this.#limitBytes = Math.max(0, Math.floor(limitBytes));
  }

  get limitBytes(): number {
    return this.#limitBytes;
  }

  get usedBytes(): number {
    return this.#usedBytes;
  }

  setLimit(limitBytes: number): void {
    this.#limitBytes = Math.max(0, Math.floor(limitBytes));
  }

  beginFrame(): void {
    this.#usedBytes = 0;
  }

  canConsume(bytes: number): boolean {
    return this.#usedBytes + bytes <= this.#limitBytes;
  }

  tryConsume(bytes: number): boolean {
    if (this.#usedBytes + bytes > this.#limitBytes) return false;
    this.#usedBytes += bytes;
    return true;
  }
}

export interface TileSlot {
  readonly layer: number;
  occupied: boolean;
  keyStr: string;
  ringKey: RingKey;
  level: number;
  ts: number;
  tu: number;
  minH: number;
  maxH: number;
  centerH: number;
  lastUsedFrame: number;
  // Intrusive doubly-linked list indices (-1 = none). head = MRU, tail = LRU.
  prev: number;
  next: number;
}

/**
 * Fixed-size LRU pool of texture-array layer indices. O(1) lookup, touch, and eviction,
 * zero per-frame allocations after construction, and same-frame protection so an upload
 * never overwrites a layer actively drawn in the current frame.
 */
export class TileLayerPool {
  readonly capacity: number;
  readonly #slots: TileSlot[];
  readonly #byKey = new Map<string, number>();
  readonly #free: number[];
  #head = -1;
  #tail = -1;
  #size = 0;
  #evictions = 0;

  constructor(capacity: number) {
    const cap = Math.max(1, Math.floor(capacity));
    this.capacity = cap;
    this.#slots = new Array(cap);
    this.#free = new Array(cap);
    for (let i = 0; i < cap; i++) {
      this.#slots[i] = {
        layer: i,
        occupied: false,
        keyStr: '',
        ringKey: '',
        level: 0,
        ts: 0,
        tu: 0,
        minH: 0,
        maxH: 0,
        centerH: 0,
        lastUsedFrame: -1,
        prev: -1,
        next: -1,
      };
      this.#free[i] = cap - 1 - i; // pop() returns 0, 1, 2, ...
    }
  }

  get size(): number {
    return this.#size;
  }

  get evictions(): number {
    return this.#evictions;
  }

  /** Looks up a resident tile without changing its LRU order. */
  get(key: TileKey, ringKey: RingKey): TileSlot | null {
    return this.getByString(tileKeyString(key), ringKey);
  }

  getByString(keyStr: string, ringKey: RingKey): TileSlot | null {
    const layer = this.#byKey.get(keyStr);
    if (layer === undefined) return null;
    const slot = this.#slots[layer] as TileSlot;
    return slot.occupied && slot.ringKey === ringKey ? slot : null;
  }

  /** Marks a resident tile as used in `frame` and moves it to the MRU head. */
  touch(key: TileKey, ringKey: RingKey, frame: number): TileSlot | null {
    return this.touchByString(tileKeyString(key), ringKey, frame);
  }

  touchByString(keyStr: string, ringKey: RingKey, frame: number): TileSlot | null {
    const slot = this.getByString(keyStr, ringKey);
    if (!slot) return null;
    slot.lastUsedFrame = frame;
    this.#moveToHead(slot.layer);
    return slot;
  }

  /**
   * Reserves (or reuses) a layer for `data` at `frame`. If full, evicts the least recently
   * used slot whose `lastUsedFrame < frame`. Returns null if every layer is pinned to `frame`.
   */
  allocate(data: TileData, frame: number): TileSlot | null {
    const keyStr = tileKeyString(data.key);
    const existing = this.#byKey.get(keyStr);
    let slot: TileSlot;

    if (existing !== undefined) {
      slot = this.#slots[existing] as TileSlot;
      this.#moveToHead(slot.layer);
    } else if (this.#free.length > 0) {
      const layer = this.#free.pop() as number;
      slot = this.#slots[layer] as TileSlot;
      this.#size++;
      this.#insertHead(layer);
    } else {
      // Find LRU slot not used in the current frame.
      let victim = this.#tail;
      while (victim !== -1) {
        const cand = this.#slots[victim] as TileSlot;
        if (cand.lastUsedFrame < frame) break;
        victim = cand.prev;
      }
      if (victim === -1) return null;
      slot = this.#slots[victim] as TileSlot;
      this.#byKey.delete(slot.keyStr);
      this.#evictions++;
      this.#moveToHead(victim);
    }

    const centerIdx = (TILE_HEIGHT_SAMPLES >> 1) * TILE_HEIGHT_SAMPLES + (TILE_HEIGHT_SAMPLES >> 1);
    slot.occupied = true;
    slot.keyStr = keyStr;
    slot.ringKey = data.ringKey;
    slot.level = data.key.level;
    slot.ts = data.key.ts;
    slot.tu = data.key.tu;
    slot.minH = data.minH;
    slot.maxH = data.maxH;
    slot.centerH = data.heights[centerIdx] ?? (data.minH + data.maxH) * 0.5;
    slot.lastUsedFrame = frame;
    this.#byKey.set(keyStr, slot.layer);
    return slot;
  }

  /** Unpins a slot (e.g. a fallback-only ancestor whose dependents are now covered) so it may be evicted. */
  unpinLayer(layer: number, frame: number): void {
    const slot = this.#slots[layer];
    if (!slot?.occupied) return;
    if (slot.lastUsedFrame >= frame) {
      slot.lastUsedFrame = frame - 1;
      this.#moveToTail(layer);
    }
  }

  /** Resets all slots without allocating new arrays. */
  clear(): void {
    this.#byKey.clear();
    this.#free.length = 0;
    this.#head = -1;
    this.#tail = -1;
    this.#size = 0;
    for (let i = 0; i < this.capacity; i++) {
      const s = this.#slots[i] as TileSlot;
      s.occupied = false;
      s.keyStr = '';
      s.ringKey = '';
      s.lastUsedFrame = -1;
      s.prev = -1;
      s.next = -1;
      this.#free.push(this.capacity - 1 - i);
    }
  }

  #insertHead(layer: number): void {
    const s = this.#slots[layer] as TileSlot;
    s.prev = -1;
    s.next = this.#head;
    if (this.#head !== -1) {
      (this.#slots[this.#head] as TileSlot).prev = layer;
    } else {
      this.#tail = layer;
    }
    this.#head = layer;
  }

  #moveToHead(layer: number): void {
    if (layer === this.#head) return;
    const s = this.#slots[layer] as TileSlot;
    if (s.prev !== -1) (this.#slots[s.prev] as TileSlot).next = s.next;
    if (s.next !== -1) (this.#slots[s.next] as TileSlot).prev = s.prev;
    if (layer === this.#tail) this.#tail = s.prev;
    s.prev = -1;
    s.next = this.#head;
    if (this.#head !== -1) (this.#slots[this.#head] as TileSlot).prev = layer;
    else this.#tail = layer;
    this.#head = layer;
  }

  #moveToTail(layer: number): void {
    if (layer === this.#tail) return;
    const s = this.#slots[layer] as TileSlot;
    if (s.prev !== -1) (this.#slots[s.prev] as TileSlot).next = s.next;
    if (s.next !== -1) (this.#slots[s.next] as TileSlot).prev = s.prev;
    if (layer === this.#head) this.#head = s.next;
    s.next = -1;
    s.prev = this.#tail;
    if (this.#tail !== -1) (this.#slots[this.#tail] as TileSlot).next = layer;
    else this.#head = layer;
    this.#tail = layer;
  }
}

/**
 * GPU-backed terrain tile cache owning the `r32float` height texture array, `rg16float`
 * dimensionless slope texture array, and `rgba8unorm-srgb` baked material texture array,
 * paired with a TileLayerPool and UploadBudget.
 */
export class GpuTileCache {
  readonly #device: GPUDevice;
  #pool: TileLayerPool;
  readonly #budget: UploadBudget;
  #heightTex: GPUTexture;
  #slopeTex: GPUTexture;
  #materialTex: GPUTexture;
  #heightView: GPUTextureView;
  #slopeView: GPUTextureView;
  #materialView: GPUTextureView;
  #generation = 0;

  readonly #paletteBytes = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
  readonly #paletteU32 = new Uint32Array(this.#paletteBytes.buffer);
  readonly #linearPalette = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
  readonly #heightScratch = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  readonly #slopeScratch = new Uint16Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 2);
  readonly #materialScratch = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4);
  readonly #materialScratchU32 = new Uint32Array(this.#materialScratch.buffer);
  #waterMatId = 0;
  #coastalFallbackId = 1;
  #preserveSeabed: boolean;

  constructor(
    device: GPUDevice,
    config: TerrainQualityConfig,
    materials: readonly TerrainMaterialColor[] = DEFAULT_TERRAIN_MATERIALS,
    preserveSeabed = false,
  ) {
    this.#device = device;
    this.#preserveSeabed = preserveSeabed;
    this.setMaterialPalette(materials);
    const maxLayers = device.limits.maxTextureArrayLayers;
    const capacity = Math.max(1, Math.min(config.capacity, maxLayers));
    this.#pool = new TileLayerPool(capacity);
    this.#budget = new UploadBudget(config.uploadBytesPerFrame);
    const created = this.#createTextures(capacity);
    this.#heightTex = created.heightTex;
    this.#slopeTex = created.slopeTex;
    this.#materialTex = created.materialTex;
    this.#heightView = created.heightView;
    this.#slopeView = created.slopeView;
    this.#materialView = created.materialView;
    obs.count(memMetric('terrain'), capacity * TILE_UPLOAD_BYTES);
  }

  /** Updates the pre-baked RGBA8 sRGB lookup table used when uploading tile material IDs. */
  setMaterialPalette(materials: readonly TerrainMaterialColor[]): void {
    this.#waterMatId = resolveWaterMaterial(materials).id;
    this.#coastalFallbackId = resolveCoastalFallbackMaterial(materials).id;
    packTerrainMaterials(materials, this.#linearPalette);
    packTerrainMaterialsRgba8Srgb(materials, this.#paletteBytes);
  }

  get pool(): TileLayerPool {
    return this.#pool;
  }

  get budget(): UploadBudget {
    return this.#budget;
  }

  get capacity(): number {
    return this.#pool.capacity;
  }

  get heightView(): GPUTextureView {
    return this.#heightView;
  }

  get slopeView(): GPUTextureView {
    return this.#slopeView;
  }

  get materialView(): GPUTextureView {
    return this.#materialView;
  }

  /** Bumped whenever texture arrays are recreated, so bind groups refresh. */
  get generation(): number {
    return this.#generation;
  }

  /** Reconfigures capacity and per-frame byte budget (e.g. on quality change). */
  reconfigure(config: TerrainQualityConfig): void {
    this.#budget.setLimit(config.uploadBytesPerFrame);
    const cap = Math.max(1, Math.min(config.capacity, this.#device.limits.maxTextureArrayLayers));
    if (cap === this.#pool.capacity) return;
    this.#heightTex.destroy();
    this.#slopeTex.destroy();
    this.#materialTex.destroy();
    this.#pool = new TileLayerPool(cap);
    const created = this.#createTextures(cap);
    this.#heightTex = created.heightTex;
    this.#slopeTex = created.slopeTex;
    this.#materialTex = created.materialTex;
    this.#heightView = created.heightView;
    this.#slopeView = created.slopeView;
    this.#materialView = created.materialView;
    this.#generation++;
    obs.count(memMetric('terrain'), cap * TILE_UPLOAD_BYTES);
  }

  /** Enables or disables uploading raw submerged seabed heights/slopes instead of M1 flat clamping. */
  setPreserveSeabed(enabled: boolean): boolean {
    if (this.#preserveSeabed === enabled) return false;
    this.#preserveSeabed = enabled;
    return true;
  }

  /** Uploads a single TileData (clamped or seabed-preserving heights, baked slopes, baked sRGB material) into `layer`. */
  uploadLayer(layer: number, data: TileData): void {
    const queue = this.#device.queue;
    const uploadHeights = bakeTerrainLayer(
      data,
      this.#waterMatId,
      this.#linearPalette,
      this.#paletteBytes,
      this.#paletteU32,
      this.#heightScratch,
      this.#slopeScratch,
      this.#materialScratch,
      this.#materialScratchU32,
      WATER_LEVEL_M,
      this.#coastalFallbackId,
      this.#preserveSeabed,
    );
    queue.writeTexture(
      { texture: this.#heightTex, origin: { x: 0, y: 0, z: layer } },
      uploadHeights.buffer as ArrayBuffer,
      {
        offset: uploadHeights.byteOffset,
        bytesPerRow: TILE_HEIGHT_SAMPLES * 4,
        rowsPerImage: TILE_HEIGHT_SAMPLES,
      },
      { width: TILE_HEIGHT_SAMPLES, height: TILE_HEIGHT_SAMPLES, depthOrArrayLayers: 1 },
    );
    queue.writeTexture(
      { texture: this.#slopeTex, origin: { x: 0, y: 0, z: layer } },
      this.#slopeScratch.buffer,
      {
        offset: this.#slopeScratch.byteOffset,
        bytesPerRow: TILE_MATERIAL_SAMPLES * 4,
        rowsPerImage: TILE_MATERIAL_SAMPLES,
      },
      { width: TILE_MATERIAL_SAMPLES, height: TILE_MATERIAL_SAMPLES, depthOrArrayLayers: 1 },
    );
    queue.writeTexture(
      { texture: this.#materialTex, origin: { x: 0, y: 0, z: layer } },
      this.#materialScratch.buffer,
      {
        offset: this.#materialScratch.byteOffset,
        bytesPerRow: TILE_MATERIAL_SAMPLES * 4,
        rowsPerImage: TILE_MATERIAL_SAMPLES,
      },
      { width: TILE_MATERIAL_SAMPLES, height: TILE_MATERIAL_SAMPLES, depthOrArrayLayers: 1 },
    );
  }

  clear(): void {
    this.#pool.clear();
  }

  destroy(): void {
    this.#heightTex.destroy();
    this.#slopeTex.destroy();
    this.#materialTex.destroy();
    this.#pool.clear();
  }

  #createTextures(capacity: number) {
    const heightTex = this.#device.createTexture({
      label: 'terrain heights',
      size: {
        width: TILE_HEIGHT_SAMPLES,
        height: TILE_HEIGHT_SAMPLES,
        depthOrArrayLayers: capacity,
      },
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const slopeTex = this.#device.createTexture({
      label: 'terrain slopes',
      size: {
        width: TILE_MATERIAL_SAMPLES,
        height: TILE_MATERIAL_SAMPLES,
        depthOrArrayLayers: capacity,
      },
      format: 'rg16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const materialTex = this.#device.createTexture({
      label: 'terrain materials',
      size: {
        width: TILE_MATERIAL_SAMPLES,
        height: TILE_MATERIAL_SAMPLES,
        depthOrArrayLayers: capacity,
      },
      format: 'rgba8unorm-srgb',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const heightView = heightTex.createView({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: capacity,
    });
    const slopeView = slopeTex.createView({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: capacity,
    });
    const materialView = materialTex.createView({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: capacity,
    });
    return { heightTex, slopeTex, materialTex, heightView, slopeView, materialView };
  }
}
