// Shared constants, half-float/sRGB conversion utilities, quality config, and upload budget for GpuTileCache.
import {
  type Quality,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  tileEdgeM,
} from '@arcward/core';
import { linearToSrgbByte } from './materials.ts';

export const WATER_LEVEL_M = 0;
export const LAYER_HEIGHT_FLOATS = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;

/** Conservative per-layer tile specialization flags baked once at tile upload time. */
export const TILE_LAYER_FLAG_SLOPE_20 = 1 << 0;
export const TILE_LAYER_FLAG_SLOPE_28 = 1 << 1;
export const TILE_LAYER_FLAG_WET = 1 << 2;
export const TILE_LAYER_FLAG_WATER = 1 << 3;
export const TILE_LAYER_FLAG_SNOW_MAT = 1 << 4;
export const TILE_LAYER_FLAG_CANOPY = 1 << 5;

const SLOPE_20_GRAD_SQ_THRESHOLD = 0.52; // 1 - 1/sqrt(1 + 0.52) ~= 0.189 (conservative for 0.20 triplanar gate)
const SLOPE_28_GRAD_SQ_THRESHOLD = 0.85; // 1 - 1/sqrt(1 + 0.85) ~= 0.265 (conservative for 0.28 geology gate)

/**
 * Computes conservative per-tile surface specialization flags (zero heap allocation).
 * Used to skip unreachable steep geology/triplanar/wet/snow/canopy shader work at draw time.
 */
export function computeTileLayerMetaFlags(
  data: TileData,
  waterId: number,
  snowPaletteMask: Uint8Array,
  waterLevelM = WATER_LEVEL_M,
): number {
  let flags = 0;
  if (data.minH < 12.0) flags |= TILE_LAYER_FLAG_WET;
  if (data.minH <= waterLevelM + 0.15) flags |= TILE_LAYER_FLAG_WATER;
  if (data.maxH > 2.0) flags |= TILE_LAYER_FLAG_CANOPY;

  const matIds = data.material;
  const texelCount = matIds.length;
  for (let i = 0; i < texelCount; i++) {
    const id = matIds[i] as number;
    if (id === waterId) {
      flags |= TILE_LAYER_FLAG_WATER;
    } else if ((snowPaletteMask[id] ?? 0) !== 0) {
      flags |= TILE_LAYER_FLAG_SNOW_MAT;
    }
    if (
      (flags & (TILE_LAYER_FLAG_WATER | TILE_LAYER_FLAG_SNOW_MAT)) ===
      (TILE_LAYER_FLAG_WATER | TILE_LAYER_FLAG_SNOW_MAT)
    ) {
      break;
    }
  }

  const heights = data.heights;
  const invTwoStep = 0.5 / (tileEdgeM(data.key.level) / TILE_QUADS);
  let maxG2 = 0;
  for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
    const hRow = (iy + 1) * TILE_HEIGHT_SAMPLES + 1;
    for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
      const idx = hRow + ix;
      const gx = ((heights[idx + 1] as number) - (heights[idx - 1] as number)) * invTwoStep;
      const gy =
        ((heights[idx + TILE_HEIGHT_SAMPLES] as number) -
          (heights[idx - TILE_HEIGHT_SAMPLES] as number)) *
        invTwoStep;
      const g2 = gx * gx + gy * gy;
      if (g2 > maxG2) {
        maxG2 = g2;
        if (maxG2 > SLOPE_28_GRAD_SQ_THRESHOLD) {
          return flags | TILE_LAYER_FLAG_SLOPE_20 | TILE_LAYER_FLAG_SLOPE_28;
        }
      }
    }
  }
  if (maxG2 > SLOPE_20_GRAD_SQ_THRESHOLD) flags |= TILE_LAYER_FLAG_SLOPE_20;
  return flags;
}

export const HEIGHT_TILE_BYTES = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES * 4; // 67 * 67 * 4 = 17,956
export const SLOPE_TILE_BYTES = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4; // 65 * 65 * rg16float = 16,900
export const MATERIAL_TILE_BYTES = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4; // 65 * 65 * rgba8unorm-srgb = 16,900
export const TILE_UPLOAD_BYTES = HEIGHT_TILE_BYTES + SLOPE_TILE_BYTES + MATERIAL_TILE_BYTES; // 51,756 bytes

const _f32Scratch = new Float32Array(1);
const _u32Scratch = new Uint32Array(_f32Scratch.buffer);
export const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
export const HALF_MAX_FINITE = 65504;

// Native Float16Array view support (Chrome 135+, Node 24+) lets slope baking use hardware
// FP16 conversion instructions instead of software bit-twiddling per texel.
interface Float16ArrayLike {
  [index: number]: number;
  readonly length: number;
}
type Float16ArrayCtor = new (
  buffer: ArrayBufferLike,
  byteOffset?: number,
  length?: number,
) => Float16ArrayLike;
const FLOAT16_CTOR = (globalThis as { Float16Array?: Float16ArrayCtor }).Float16Array ?? null;
let _cachedSlopeBuf: ArrayBufferLike | null = null;
let _cachedSlopeOff = -1;
let _cachedSlopeLen = -1;
let _cachedSlopeF16: Float16ArrayLike | null = null;

/** Returns a cached Float16Array view over `slopeScratch` when runtime supports hardware FP16. */
export function getSlopeF16View(slopeScratch: Uint16Array): Float16ArrayLike | null {
  if (!FLOAT16_CTOR) return null;
  if (
    _cachedSlopeBuf === slopeScratch.buffer &&
    _cachedSlopeOff === slopeScratch.byteOffset &&
    _cachedSlopeLen === slopeScratch.length
  ) {
    return _cachedSlopeF16;
  }
  _cachedSlopeBuf = slopeScratch.buffer;
  _cachedSlopeOff = slopeScratch.byteOffset;
  _cachedSlopeLen = slopeScratch.length;
  _cachedSlopeF16 = new FLOAT16_CTOR(
    slopeScratch.buffer,
    slopeScratch.byteOffset,
    slopeScratch.length,
  );
  return _cachedSlopeF16;
}

// Sqrt-indexed sRGB LUT (8193 bytes): sRGB(u^2) has bounded derivative <= 308 across [0, 1],
// giving < 0.02 LSB max error while eliminating 12,675 Math.pow calls per coastal/mixed tile.
const SRGB_LUT_MAX = 8192;
const SRGB_SQRT_LUT = new Uint8Array(SRGB_LUT_MAX + 1);
for (let i = 0; i <= SRGB_LUT_MAX; i++) {
  const u = i / SRGB_LUT_MAX;
  SRGB_SQRT_LUT[i] = linearToSrgbByte(u * u);
}

/** Converts a linear `[0, 1]` channel to encoded sRGB byte via precomputed sqrt-indexed LUT. */
export function fastLinearToSrgbByte(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 0) return 0;
  if (linear >= 1) return 255;
  return SRGB_SQRT_LUT[(Math.sqrt(linear) * SRGB_LUT_MAX + 0.5) | 0] as number;
}

/** Clamps non-finite or overflow values to finite IEEE-754 binary16 range. */
export function clampHalfFinite(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v > HALF_MAX_FINITE) return HALF_MAX_FINITE;
  if (v < -HALF_MAX_FINITE) return -HALF_MAX_FINITE;
  return v;
}

/** Encodes a float32 scalar into IEEE-754 binary16 bits. */
export function floatToHalf(val: number): number {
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

/** Decodes IEEE-754 binary16 bits into a float32 number. */
export function halfToFloat(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >>> 10) & 0x1f;
  const m = h & 0x03ff;
  if (e === 0) return s * (m / 1024) * 2 ** -14;
  return e === 0x1f ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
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
  const maxLayers = Number.isFinite(maxTextureArrayLayers)
    ? Math.max(1, Math.floor(maxTextureArrayLayers))
    : 256;
  if (quality === 'high') {
    return {
      capacity: Math.min(512, maxLayers),
      uploadBytesPerFrame: 1024 * 1024,
    };
  }
  return {
    capacity: Math.min(256, maxLayers),
    uploadBytesPerFrame: 512 * 1024,
  };
}

/** Enforces a per-frame upload byte cap (at most uploadBytesPerFrame uploaded per frame). */
export class UploadBudget {
  #limitBytes: number;
  #usedBytes = 0;

  constructor(limitBytes: number) {
    this.#limitBytes = Number.isFinite(limitBytes) ? Math.max(0, Math.floor(limitBytes)) : 0;
  }

  get limitBytes(): number {
    return this.#limitBytes;
  }

  get usedBytes(): number {
    return this.#usedBytes;
  }

  setLimit(limitBytes: number): void {
    this.#limitBytes = Number.isFinite(limitBytes) ? Math.max(0, Math.floor(limitBytes)) : 0;
  }

  beginFrame(): void {
    this.#usedBytes = 0;
  }

  canConsume(bytes: number): boolean {
    if (!Number.isFinite(bytes) || bytes < 0) return false;
    return this.#usedBytes + bytes <= this.#limitBytes;
  }

  tryConsume(bytes: number): boolean {
    if (!Number.isFinite(bytes) || bytes < 0) return false;
    if (this.#usedBytes + bytes > this.#limitBytes) return false;
    this.#usedBytes += bytes;
    return true;
  }
}
