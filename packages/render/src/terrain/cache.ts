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
  TILE_LEVELS,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  type TileKey,
  tileEdgeM,
  tileKeyString,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { bakeTerrainLayerWasm } from './cache-wasm.ts';
import { computeTileGeometricCurvatureM } from './curvature-cdlod.ts';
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
const LAYER_HEIGHT_FLOATS = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES;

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

/**
 * Softens isolated upward V-cusp peaks and coarse LOD pyramid spikes once at tile upload time
 * (0.000 ms runtime GPU cost). Operates purely inside the `67x67` 1-texel overlap apron (`[1..65]`
 * reading from immutable `src[ix+-1, iy+-1]`), keeping tile border seams bit-exact while leaving
 * oceans, shorelines (`<= waterLevelM + 1.5 m`), flat planes, and gentle slopes untouched (#6183).
 */
export function softenPointyRenderHeights(
  src: Float32Array,
  dst: Float32Array,
  stepM: number,
  waterLevelM = WATER_LEVEL_M,
): Float32Array {
  if (src.length < LAYER_HEIGHT_FLOATS || dst.length < LAYER_HEIGHT_FLOATS || stepM <= 0) {
    return src;
  }
  const shoreLo = waterLevelM + 1.5;
  const invShoreBand = 1 / 6;
  const cuspThresh = Math.max(0.22, 0.032 * stepM);
  const spikeThresh = cuspThresh * 0.45;
  const coarseBlend = Math.min(1, Math.max(0, (stepM - 4) / 28)) * 0.24;

  let changed = false;
  for (let iy = 1; iy < TILE_HEIGHT_SAMPLES - 1; iy++) {
    const row = iy * TILE_HEIGHT_SAMPLES;
    for (let ix = 1; ix < TILE_HEIGHT_SAMPLES - 1; ix++) {
      const idx = row + ix;
      const r = src[idx] as number;
      if (!(r > shoreLo)) continue;
      const hW = Math.max(src[idx - 1] as number, waterLevelM);
      const hE = Math.max(src[idx + 1] as number, waterLevelM);
      const hS = Math.max(src[idx - TILE_HEIGHT_SAMPLES] as number, waterLevelM);
      const hN = Math.max(src[idx + TILE_HEIGHT_SAMPLES] as number, waterLevelM);
      const hMidS = 0.5 * (hW + hE);
      const hMidU = 0.5 * (hS + hN);
      const hAvg = 0.5 * (hMidS + hMidU);
      const excess = r - hAvg;
      if (excess <= 0) continue;
      const lapS = r - hMidS;
      const lapU = r - hMidU;
      const spikeExcess = Math.max(0, Math.min(lapS, lapU) - spikeThresh);
      const crestExcess = Math.max(0, excess - cuspThresh);
      const rawDelta = spikeExcess * 0.72 + crestExcess * 0.44 + excess * coarseBlend;
      if (rawDelta <= 0) continue;
      if (!changed) {
        dst.set(src.length === LAYER_HEIGHT_FLOATS ? src : src.subarray(0, LAYER_HEIGHT_FLOATS));
        changed = true;
      }
      const st = Math.min(1, (r - shoreLo) * invShoreBand);
      const shoreW = st * st * (3 - 2 * st);
      const delta = Math.min(excess, rawDelta * shoreW);
      dst[idx] = r - delta;
    }
  }
  return changed ? dst : src;
}

const _f32Scratch = new Float32Array(1);
const _u32Scratch = new Uint32Array(_f32Scratch.buffer);
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const HALF_MAX_FINITE = 65504;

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

function getSlopeF16View(slopeScratch: Uint16Array): Float16ArrayLike | null {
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

function fastLinearToSrgbByte(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 0) return 0;
  if (linear >= 1) return 255;
  return SRGB_SQRT_LUT[(Math.sqrt(linear) * SRGB_LUT_MAX + 0.5) | 0] as number;
}

function clampHalfFinite(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v > HALF_MAX_FINITE) return HALF_MAX_FINITE;
  if (v < -HALF_MAX_FINITE) return -HALF_MAX_FINITE;
  return v;
}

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
const _workR = new Float32Array(TEXEL_COUNT);
const _workG = new Float32Array(TEXEL_COUNT);
const _workB = new Float32Array(TEXEL_COUNT);
const _workA = new Float32Array(TEXEL_COUNT);
const _dryR = new Float32Array(TEXEL_COUNT);
const _dryG = new Float32Array(TEXEL_COUNT);
const _dryB = new Float32Array(TEXEL_COUNT);
const _dryA = new Float32Array(TEXEL_COUNT);
const _filled = new Uint8Array(TEXEL_COUNT);
const _frontierA = new Uint16Array(TEXEL_COUNT);
const _frontierB = new Uint16Array(TEXEL_COUNT);
const _newlyFilled = new Uint16Array(TEXEL_COUNT);
const _queuedStamp = new Uint32Array(TEXEL_COUNT);
let _dilationStamp = 0;

function nextDilationStamp(): number {
  _dilationStamp = (_dilationStamp + 1) >>> 0;
  if (_dilationStamp === 0) {
    _queuedStamp.fill(0);
    _dilationStamp = 1;
  }
  return _dilationStamp;
}

// Fast allocation-free separable [1, 2, 1] dry-material feathering (strictly excluding water
// texels and restricting boundary texels to shared edges so adjacent tiles agree bit-for-bit).
// Restricts passes to the exact expanded bounding box around dry-to-dry transitions (radius 4),
// outside which the affine [0.25, 0.5, 0.25] stencil is an exact bit-identical identity.
function blendMixedDryMaterials(matIds: Uint8Array, waterId: number, hasWater: boolean): void {
  const n = TILE_MATERIAL_SAMPLES;
  const maxIdx = n - 1;

  // Locate tight bounding box of adjacent dry-to-dry material transitions.
  let minX = n;
  let maxX = -1;
  let minY = n;
  let maxY = -1;
  for (let iy = 0; iy < n; iy++) {
    const row = iy * n;
    for (let ix = 0; ix < n; ix++) {
      const idx = row + ix;
      const id = matIds[idx] as number;
      if (hasWater && id === waterId) continue;
      let differs = false;
      if (ix < maxIdx) {
        const rid = matIds[idx + 1] as number;
        if (rid !== id && (!hasWater || rid !== waterId)) {
          differs = true;
          if (ix + 1 > maxX) maxX = ix + 1;
        }
      }
      if (iy < maxIdx) {
        const did = matIds[idx + n] as number;
        if (did !== id && (!hasWater || did !== waterId)) {
          differs = true;
          if (iy + 1 > maxY) maxY = iy + 1;
        }
      }
      if (differs) {
        if (ix < minX) minX = ix;
        if (ix > maxX) maxX = ix;
        if (iy < minY) minY = iy;
        if (iy > maxY) maxY = iy;
      }
    }
  }
  if (maxX < minX) return;

  const y0 = Math.max(0, minY - DRY_BLEND_PASSES);
  const y1 = Math.min(maxY + DRY_BLEND_PASSES, maxIdx);
  const x0 = Math.max(0, minX - DRY_BLEND_PASSES);
  const x1 = Math.min(maxX + DRY_BLEND_PASSES, maxIdx);
  const hx0 = Math.max(x0, 1);
  const hx1 = Math.min(x1, maxIdx - 1);
  const vy0 = Math.max(y0, 1);
  const vy1 = Math.min(y1, maxIdx - 1);
  // Include the 1-row top/bottom halo read by the vertical pass (vy0 - 1 .. vy1 + 1) so
  // `_dry*` never retains stale values from an earlier tile bake on internal transition boxes.
  const hy0 = Math.max(0, vy0 - 1);
  const hy1 = Math.min(maxIdx, vy1 + 1);

  if (!hasWater) {
    // Purely dry mixed tile: sliding registers cut loads 3x and skip every waterId check.
    for (let pass = 0; pass < DRY_BLEND_PASSES; pass++) {
      for (let iy = hy0; iy <= hy1; iy++) {
        const row = iy * n;
        const leftEdge = row + (hx0 - 1);
        const rightEdge = row + (hx1 + 1);
        _dryR[leftEdge] = _workR[leftEdge] as number;
        _dryG[leftEdge] = _workG[leftEdge] as number;
        _dryB[leftEdge] = _workB[leftEdge] as number;
        _dryA[leftEdge] = _workA[leftEdge] as number;
        _dryR[rightEdge] = _workR[rightEdge] as number;
        _dryG[rightEdge] = _workG[rightEdge] as number;
        _dryB[rightEdge] = _workB[rightEdge] as number;
        _dryA[rightEdge] = _workA[rightEdge] as number;
        if (hx0 <= hx1) {
          let lR = _workR[leftEdge] as number;
          let lG = _workG[leftEdge] as number;
          let lB = _workB[leftEdge] as number;
          let lA = _workA[leftEdge] as number;
          let cR = _workR[leftEdge + 1] as number;
          let cG = _workG[leftEdge + 1] as number;
          let cB = _workB[leftEdge + 1] as number;
          let cA = _workA[leftEdge + 1] as number;
          for (let ix = hx0; ix <= hx1; ix++) {
            const idx = row + ix;
            const rR = _workR[idx + 1] as number;
            const rG = _workG[idx + 1] as number;
            const rB = _workB[idx + 1] as number;
            const rA = _workA[idx + 1] as number;
            _dryR[idx] = 0.25 * lR + 0.5 * cR + 0.25 * rR;
            _dryG[idx] = 0.25 * lG + 0.5 * cG + 0.25 * rG;
            _dryB[idx] = 0.25 * lB + 0.5 * cB + 0.25 * rB;
            _dryA[idx] = 0.25 * lA + 0.5 * cA + 0.25 * rA;
            lR = cR;
            lG = cG;
            lB = cB;
            lA = cA;
            cR = rR;
            cG = rG;
            cB = rB;
            cA = rA;
          }
        }
      }
      const topEdgeRow = (vy0 - 1) * n;
      const botEdgeRow = (vy1 + 1) * n;
      for (let ix = x0; ix <= x1; ix++) {
        _workR[topEdgeRow + ix] = _dryR[topEdgeRow + ix] as number;
        _workG[topEdgeRow + ix] = _dryG[topEdgeRow + ix] as number;
        _workB[topEdgeRow + ix] = _dryB[topEdgeRow + ix] as number;
        _workA[topEdgeRow + ix] = _dryA[topEdgeRow + ix] as number;
        _workR[botEdgeRow + ix] = _dryR[botEdgeRow + ix] as number;
        _workG[botEdgeRow + ix] = _dryG[botEdgeRow + ix] as number;
        _workB[botEdgeRow + ix] = _dryB[botEdgeRow + ix] as number;
        _workA[botEdgeRow + ix] = _dryA[botEdgeRow + ix] as number;
      }
      for (let iy = vy0; iy <= vy1; iy++) {
        const row = iy * n;
        for (let ix = x0; ix <= x1; ix++) {
          const idx = row + ix;
          _workR[idx] =
            0.25 * (_dryR[idx - n] as number) +
            0.5 * (_dryR[idx] as number) +
            0.25 * (_dryR[idx + n] as number);
          _workG[idx] =
            0.25 * (_dryG[idx - n] as number) +
            0.5 * (_dryG[idx] as number) +
            0.25 * (_dryG[idx + n] as number);
          _workB[idx] =
            0.25 * (_dryB[idx - n] as number) +
            0.5 * (_dryB[idx] as number) +
            0.25 * (_dryB[idx + n] as number);
          _workA[idx] =
            0.25 * (_dryA[idx - n] as number) +
            0.5 * (_dryA[idx] as number) +
            0.25 * (_dryA[idx + n] as number);
        }
      }
    }
    return;
  }

  for (let pass = 0; pass < DRY_BLEND_PASSES; pass++) {
    // Horizontal pass: ix = 0 and ix = maxIdx keep their values (no inward leak onto vertical seams).
    for (let iy = hy0; iy <= hy1; iy++) {
      const row = iy * n;
      const leftEdge = row + (hx0 - 1);
      const rightEdge = row + (hx1 + 1);
      _dryR[leftEdge] = _workR[leftEdge] as number;
      _dryG[leftEdge] = _workG[leftEdge] as number;
      _dryB[leftEdge] = _workB[leftEdge] as number;
      _dryA[leftEdge] = _workA[leftEdge] as number;
      _dryR[rightEdge] = _workR[rightEdge] as number;
      _dryG[rightEdge] = _workG[rightEdge] as number;
      _dryB[rightEdge] = _workB[rightEdge] as number;
      _dryA[rightEdge] = _workA[rightEdge] as number;
      for (let ix = hx0; ix <= hx1; ix++) {
        const idx = row + ix;
        if ((matIds[idx] as number) === waterId) continue;
        const cR = _workR[idx] as number;
        const cG = _workG[idx] as number;
        const cB = _workB[idx] as number;
        const cA = _workA[idx] as number;
        const lDry = (matIds[idx - 1] as number) !== waterId;
        const rDry = (matIds[idx + 1] as number) !== waterId;
        const lR = lDry ? (_workR[idx - 1] as number) : cR;
        const lG = lDry ? (_workG[idx - 1] as number) : cG;
        const lB = lDry ? (_workB[idx - 1] as number) : cB;
        const lA = lDry ? (_workA[idx - 1] as number) : cA;
        const rR = rDry ? (_workR[idx + 1] as number) : cR;
        const rG = rDry ? (_workG[idx + 1] as number) : cG;
        const rB = rDry ? (_workB[idx + 1] as number) : cB;
        const rA = rDry ? (_workA[idx + 1] as number) : cA;
        _dryR[idx] = 0.25 * lR + 0.5 * cR + 0.25 * rR;
        _dryG[idx] = 0.25 * lG + 0.5 * cG + 0.25 * rG;
        _dryB[idx] = 0.25 * lB + 0.5 * cB + 0.25 * rB;
        _dryA[idx] = 0.25 * lA + 0.5 * cA + 0.25 * rA;
      }
    }
    // Vertical pass: iy = 0 and iy = maxIdx keep their values (no inward leak onto horizontal seams).
    const topEdgeRow = (vy0 - 1) * n;
    const botEdgeRow = (vy1 + 1) * n;
    for (let ix = x0; ix <= x1; ix++) {
      _workR[topEdgeRow + ix] = _dryR[topEdgeRow + ix] as number;
      _workG[topEdgeRow + ix] = _dryG[topEdgeRow + ix] as number;
      _workB[topEdgeRow + ix] = _dryB[topEdgeRow + ix] as number;
      _workA[topEdgeRow + ix] = _dryA[topEdgeRow + ix] as number;
      _workR[botEdgeRow + ix] = _dryR[botEdgeRow + ix] as number;
      _workG[botEdgeRow + ix] = _dryG[botEdgeRow + ix] as number;
      _workB[botEdgeRow + ix] = _dryB[botEdgeRow + ix] as number;
      _workA[botEdgeRow + ix] = _dryA[botEdgeRow + ix] as number;
    }
    for (let iy = vy0; iy <= vy1; iy++) {
      const row = iy * n;
      for (let ix = x0; ix <= x1; ix++) {
        const idx = row + ix;
        if ((matIds[idx] as number) === waterId) continue;
        const cR = _dryR[idx] as number;
        const cG = _dryG[idx] as number;
        const cB = _dryB[idx] as number;
        const cA = _dryA[idx] as number;
        const uDry = (matIds[idx - n] as number) !== waterId;
        const dDry = (matIds[idx + n] as number) !== waterId;
        const uR = uDry ? (_dryR[idx - n] as number) : cR;
        const uG = uDry ? (_dryG[idx - n] as number) : cG;
        const uB = uDry ? (_dryB[idx - n] as number) : cB;
        const uA = uDry ? (_dryA[idx - n] as number) : cA;
        const dR = dDry ? (_dryR[idx + n] as number) : cR;
        const dG = dDry ? (_dryG[idx + n] as number) : cG;
        const dB = dDry ? (_dryB[idx + n] as number) : cB;
        const dA = dDry ? (_dryA[idx + n] as number) : cA;
        _workR[idx] = 0.25 * uR + 0.5 * cR + 0.25 * dR;
        _workG[idx] = 0.25 * uG + 0.5 * cG + 0.25 * dG;
        _workB[idx] = 0.25 * uB + 0.5 * cB + 0.25 * dB;
        _workA[idx] = 0.25 * uA + 0.5 * cA + 0.25 * dA;
      }
    }
  }
}

/**
 * Computes the dilated coastal color for one unfilled non-corner texel `mIdx = iy * n + ix`
 * using the exact edge-restricted / 4-cardinal-then-4-diagonal rule. Returns true if filled.
 */
function tryFillCoastalTexel(mIdx: number, ix: number, iy: number): boolean {
  const n = TILE_MATERIAL_SAMPLES;
  const maxIdx = n - 1;
  const isXEdge = ix === 0 || ix === maxIdx;
  const isYEdge = iy === 0 || iy === maxIdx;
  if (isXEdge && isYEdge) return false;

  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  let cnt = 0;

  if (isXEdge) {
    // Shared vertical seam: pull strictly along the seam (iy - 1, iy + 1).
    const up = mIdx - n;
    if ((_filled[up] as number) !== 0) {
      r += _workR[up] as number;
      g += _workG[up] as number;
      b += _workB[up] as number;
      a += _workA[up] as number;
      cnt++;
    }
    const dn = mIdx + n;
    if ((_filled[dn] as number) !== 0) {
      r += _workR[dn] as number;
      g += _workG[dn] as number;
      b += _workB[dn] as number;
      a += _workA[dn] as number;
      cnt++;
    }
  } else if (isYEdge) {
    // Shared horizontal seam: pull strictly along the seam (ix - 1, ix + 1).
    const lt = mIdx - 1;
    if ((_filled[lt] as number) !== 0) {
      r += _workR[lt] as number;
      g += _workG[lt] as number;
      b += _workB[lt] as number;
      a += _workA[lt] as number;
      cnt++;
    }
    const rt = mIdx + 1;
    if ((_filled[rt] as number) !== 0) {
      r += _workR[rt] as number;
      g += _workG[rt] as number;
      b += _workB[rt] as number;
      a += _workA[rt] as number;
      cnt++;
    }
  } else {
    // Strictly interior texel: all 8 neighbors are guaranteed in bounds.
    const l = mIdx - 1;
    const ri = mIdx + 1;
    const u = mIdx - n;
    const d = mIdx + n;
    if ((_filled[l] as number) !== 0) {
      r += _workR[l] as number;
      g += _workG[l] as number;
      b += _workB[l] as number;
      a += _workA[l] as number;
      cnt++;
    }
    if ((_filled[ri] as number) !== 0) {
      r += _workR[ri] as number;
      g += _workG[ri] as number;
      b += _workB[ri] as number;
      a += _workA[ri] as number;
      cnt++;
    }
    if ((_filled[u] as number) !== 0) {
      r += _workR[u] as number;
      g += _workG[u] as number;
      b += _workB[u] as number;
      a += _workA[u] as number;
      cnt++;
    }
    if ((_filled[d] as number) !== 0) {
      r += _workR[d] as number;
      g += _workG[d] as number;
      b += _workB[d] as number;
      a += _workA[d] as number;
      cnt++;
    }
    if (cnt === 0) {
      const ul = u - 1;
      const ur = u + 1;
      const dl = d - 1;
      const dr = d + 1;
      if ((_filled[ul] as number) !== 0) {
        r += _workR[ul] as number;
        g += _workG[ul] as number;
        b += _workB[ul] as number;
        a += _workA[ul] as number;
        cnt++;
      }
      if ((_filled[ur] as number) !== 0) {
        r += _workR[ur] as number;
        g += _workG[ur] as number;
        b += _workB[ur] as number;
        a += _workA[ur] as number;
        cnt++;
      }
      if ((_filled[dl] as number) !== 0) {
        r += _workR[dl] as number;
        g += _workG[dl] as number;
        b += _workB[dl] as number;
        a += _workA[dl] as number;
        cnt++;
      }
      if ((_filled[dr] as number) !== 0) {
        r += _workR[dr] as number;
        g += _workG[dr] as number;
        b += _workB[dr] as number;
        a += _workA[dr] as number;
        cnt++;
      }
    }
  }

  if (cnt === 0) return false;
  const inv = 1 / cnt;
  _workR[mIdx] = r * inv;
  _workG[mIdx] = g * inv;
  _workB[mIdx] = b * inv;
  _workA[mIdx] = a * inv;
  return true;
}

/** Enqueues unfilled 8-neighbors of newly filled texels for the next BFS dilation wave. */
function collectNextFrontier(
  newlyFilled: Uint16Array,
  newCount: number,
  outFrontier: Uint16Array,
): number {
  const n = TILE_MATERIAL_SAMPLES;
  const maxIdx = n - 1;
  const stamp = nextDilationStamp();
  let fLen = 0;
  for (let k = 0; k < newCount; k++) {
    const idx = newlyFilled[k] as number;
    const iy = (idx / n) | 0;
    const ix = idx - iy * n;
    const y0 = iy > 0 ? iy - 1 : 0;
    const y1 = iy < maxIdx ? iy + 1 : maxIdx;
    const x0 = ix > 0 ? ix - 1 : 0;
    const x1 = ix < maxIdx ? ix + 1 : maxIdx;
    for (let ny = y0; ny <= y1; ny++) {
      const nRow = ny * n;
      for (let nx = x0; nx <= x1; nx++) {
        const nIdx = nRow + nx;
        if ((_filled[nIdx] as number) === 0 && (_queuedStamp[nIdx] as number) !== stamp) {
          _queuedStamp[nIdx] = stamp;
          outFrontier[fLen++] = nIdx;
        }
      }
    }
  }
  return fLen;
}

/** Direct edge-only scan for remaining unfilled border water texels within 4 texels of land. */
function applyBoundaryCoastalFallback(
  matIds: Uint8Array,
  waterId: number,
  linearPalette: Float32Array,
  coastalFallbackId: number,
): void {
  const n = TILE_MATERIAL_SAMPLES;
  const maxIdx = n - 1;
  const fbOff = coastalFallbackId * 4;
  const fbR = linearPalette[fbOff] ?? 0.55;
  const fbG = linearPalette[fbOff + 1] ?? 0.45;
  const fbB = linearPalette[fbOff + 2] ?? 0.3;
  const fbA = linearPalette[fbOff + 3] ?? 0.9;

  // Evaluate the 4 corners before non-corner edge fallback so corners depend only on the
  // edge-consistent dilation state and stay symmetric across all 4 corners.
  const fillCorner = (ix: number, iy: number, dx: number, dy: number): void => {
    const mIdx = iy * n + ix;
    if ((_filled[mIdx] as number) !== 0) return;
    if (
      (_filled[iy * n + (ix + dx)] as number) !== 0 ||
      (_filled[(iy + dy) * n + ix] as number) !== 0 ||
      (_filled[(iy + dy) * n + (ix + dx)] as number) !== 0
    ) {
      _workR[mIdx] = fbR;
      _workG[mIdx] = fbG;
      _workB[mIdx] = fbB;
      _workA[mIdx] = fbA;
      _filled[mIdx] = 1;
    }
  };
  fillCorner(0, 0, 1, 1);
  fillCorner(maxIdx, 0, -1, 1);
  fillCorner(0, maxIdx, 1, -1);
  fillCorner(maxIdx, maxIdx, -1, -1);

  const fillNonCornerEdge = (ix: number, iy: number): void => {
    const mIdx = iy * n + ix;
    if ((_filled[mIdx] as number) !== 0) return;
    const y0 = iy > 4 ? iy - 4 : 0;
    const y1 = Math.min(iy + 4, maxIdx);
    const x0 = ix > 4 ? ix - 4 : 0;
    const x1 = Math.min(ix + 4, maxIdx);
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let aSum = 0;
    let cnt = 0;
    for (let ny = y0; ny <= y1; ny++) {
      const row = ny * n;
      for (let nx = x0; nx <= x1; nx++) {
        const nId = matIds[row + nx] as number;
        if (nId !== waterId) {
          const po = nId * 4;
          rSum += linearPalette[po] as number;
          gSum += linearPalette[po + 1] as number;
          bSum += linearPalette[po + 2] as number;
          aSum += linearPalette[po + 3] as number;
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
  };

  // Non-corner border texels along the 4 edges (252 texels instead of scanning 4,225).
  for (let ix = 1; ix < maxIdx; ix++) {
    fillNonCornerEdge(ix, 0);
    fillNonCornerEdge(ix, maxIdx);
  }
  for (let iy = 1; iy < maxIdx; iy++) {
    fillNonCornerEdge(0, iy);
    fillNonCornerEdge(maxIdx, iy);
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
    const slopeF16 = getSlopeF16View(slopeScratch);
    if (slopeF16) {
      for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
        const hRow = (iy + 1) * TILE_HEIGHT_SAMPLES + 1;
        const outBase = iy * TILE_MATERIAL_SAMPLES * 2;
        for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
          const idx = hRow + ix;
          slopeF16[outBase + ix * 2] = clampHalfFinite(
            ((heights[idx + 1] as number) - (heights[idx - 1] as number)) * invTwoStep,
          );
          slopeF16[outBase + ix * 2 + 1] = clampHalfFinite(
            ((heights[idx + TILE_HEIGHT_SAMPLES] as number) -
              (heights[idx - TILE_HEIGHT_SAMPLES] as number)) *
              invTwoStep,
          );
        }
      }
    } else {
      for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
        const hRow = (iy + 1) * TILE_HEIGHT_SAMPLES + 1;
        const outBase = iy * TILE_MATERIAL_SAMPLES * 2;
        for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
          const idx = hRow + ix;
          const dhds = clampHalfFinite(
            ((heights[idx + 1] as number) - (heights[idx - 1] as number)) * invTwoStep,
          );
          const dhdu = clampHalfFinite(
            ((heights[idx + TILE_HEIGHT_SAMPLES] as number) -
              (heights[idx - TILE_HEIGHT_SAMPLES] as number)) *
              invTwoStep,
          );
          slopeScratch[outBase + ix * 2] = floatToHalf(dhds);
          slopeScratch[outBase + ix * 2 + 1] = floatToHalf(dhdu);
        }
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
        const h = heights[i] as number;
        heightScratch[i] = Math.max(h, waterLevelM);
      }
      slopeSrc = heightScratch;
      uploadHeights = heightScratch;
    }

    const slopeF16 = getSlopeF16View(slopeScratch);
    if (slopeF16) {
      for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
        const hRow = (iy + 1) * TILE_HEIGHT_SAMPLES + 1;
        const mRow = iy * TILE_MATERIAL_SAMPLES;
        const outBase = mRow * 2;
        for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
          const o = outBase + ix * 2;
          if (hasWater && (matIds[mRow + ix] as number) === waterId) {
            slopeScratch[o] = 0;
            slopeScratch[o + 1] = 0;
            continue;
          }
          const idx = hRow + ix;
          slopeF16[o] = clampHalfFinite(
            ((slopeSrc[idx + 1] as number) - (slopeSrc[idx - 1] as number)) * invTwoStep,
          );
          slopeF16[o + 1] = clampHalfFinite(
            ((slopeSrc[idx + TILE_HEIGHT_SAMPLES] as number) -
              (slopeSrc[idx - TILE_HEIGHT_SAMPLES] as number)) *
              invTwoStep,
          );
        }
      }
    } else {
      for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
        const hRow = (iy + 1) * TILE_HEIGHT_SAMPLES + 1;
        const mRow = iy * TILE_MATERIAL_SAMPLES;
        const outBase = mRow * 2;
        for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
          const o = outBase + ix * 2;
          if (hasWater && (matIds[mRow + ix] as number) === waterId) {
            slopeScratch[o] = 0;
            slopeScratch[o + 1] = 0;
            continue;
          }
          const idx = hRow + ix;
          const dhds = clampHalfFinite(
            ((slopeSrc[idx + 1] as number) - (slopeSrc[idx - 1] as number)) * invTwoStep,
          );
          const dhdu = clampHalfFinite(
            ((slopeSrc[idx + TILE_HEIGHT_SAMPLES] as number) -
              (slopeSrc[idx - TILE_HEIGHT_SAMPLES] as number)) *
              invTwoStep,
          );
          slopeScratch[o] = floatToHalf(dhds);
          slopeScratch[o + 1] = floatToHalf(dhdu);
        }
      }
    }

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

  // Feather transitions between mixed dry materials (e.g. sand <-> grass <-> rock) using an
  // edge-consistent stencil before coastal dilation so boundaries blend gradually at every LOD.
  for (let i = 0; i < texelCount; i++) {
    const id = matIds[i] as number;
    if (id !== waterId) {
      const po = id * 4;
      _workR[i] = linearPalette[po] as number;
      _workG[i] = linearPalette[po + 1] as number;
      _workB[i] = linearPalette[po + 2] as number;
      _workA[i] = linearPalette[po + 3] as number;
      _filled[i] = 1;
    } else {
      _filled[i] = 0;
    }
  }

  if (hasMixedDry) {
    blendMixedDryMaterials(matIds, waterId, hasWater);
  }

  if (hasWater) {
    const n = TILE_MATERIAL_SAMPLES;
    // Pass 0: single scan with inlined neighbor checks records the exact coastline wave.
    let newCount = 0;
    for (let iy = 0; iy < n; iy++) {
      const mRow = iy * n;
      for (let ix = 0; ix < n; ix++) {
        const mIdx = mRow + ix;
        if ((_filled[mIdx] as number) !== 0) continue;
        if (tryFillCoastalTexel(mIdx, ix, iy)) {
          _newlyFilled[newCount++] = mIdx;
        }
      }
    }
    for (let k = 0; k < newCount; k++) {
      _filled[_newlyFilled[k] as number] = 1;
    }

    // Passes 1..COAST_DILATION_RADIUS-1: BFS frontier visits only unfilled 8-neighbors of the
    // previous wave (100% bit-identical to full-grid sweeps while skipping deep-water texels).
    let frontier = _frontierA;
    let nextFrontier = _frontierB;
    let frontierLen = newCount > 0 ? collectNextFrontier(_newlyFilled, newCount, frontier) : 0;

    for (let pass = 1; pass < COAST_DILATION_RADIUS && frontierLen > 0; pass++) {
      newCount = 0;
      for (let k = 0; k < frontierLen; k++) {
        const mIdx = frontier[k] as number;
        if ((_filled[mIdx] as number) !== 0) continue;
        const iy = (mIdx / n) | 0;
        const ix = mIdx - iy * n;
        if (tryFillCoastalTexel(mIdx, ix, iy)) {
          _newlyFilled[newCount++] = mIdx;
        }
      }
      if (newCount === 0) break;
      for (let k = 0; k < newCount; k++) {
        _filled[_newlyFilled[k] as number] = 1;
      }
      if (pass + 1 < COAST_DILATION_RADIUS) {
        frontierLen = collectNextFrontier(_newlyFilled, newCount, nextFrontier);
        const tmp = frontier;
        frontier = nextFrontier;
        nextFrontier = tmp;
      }
    }

    // Fallback for remaining unfilled boundary water texels within 4 texels of interior dry land.
    // Skip when preserveSeabed is true because suppressing shoreWater would expose a seam between
    // mixed and all-water neighbors.
    if (!preserveSeabed) {
      applyBoundaryCoastalFallback(matIds, waterId, linearPalette, coastalFallbackId);
    }
  }

  const waterU32 = paletteU32[waterId] ?? 0;
  const waterSo = waterId * 4;
  const w0 = paletteBytes[waterSo] ?? 0;
  const w1 = paletteBytes[waterSo + 1] ?? 0;
  const w2 = paletteBytes[waterSo + 2] ?? 0;
  const w3 = paletteBytes[waterSo + 3] ?? 0;
  for (let i = 0; i < texelCount; i++) {
    if ((_filled[i] as number) !== 0) {
      const do_ = i * 4;
      const aVal = _workA[i] as number;
      materialScratch[do_] = fastLinearToSrgbByte(_workR[i] as number);
      materialScratch[do_ + 1] = fastLinearToSrgbByte(_workG[i] as number);
      materialScratch[do_ + 2] = fastLinearToSrgbByte(_workB[i] as number);
      materialScratch[do_ + 3] = aVal <= 0 ? 0 : aVal >= 1 ? 255 : (aVal * 255 + 0.5) | 0;
    } else if (IS_LITTLE_ENDIAN) {
      materialScratchU32[i] = waterU32;
    } else {
      const do_ = i * 4;
      materialScratch[do_] = w0;
      materialScratch[do_ + 1] = w1;
      materialScratch[do_ + 2] = w2;
      materialScratch[do_ + 3] = w3;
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
  const maxLayers = Number.isFinite(maxTextureArrayLayers)
    ? Math.max(1, Math.floor(maxTextureArrayLayers))
    : 256;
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

const KNOWN_BOUNDS_CAPACITY = 4096;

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
  // Lightweight bounded history of [minH, maxH] indexed by integer (level -> tu -> ts) so
  // 3D frustum culling queries run with zero string allocations and never forget a tile's
  // height bounds upon GPU eviction (preventing cull-evict-reupload thrashing on ring arches).
  readonly #boundsByLevel: Map<number, Map<number, number>>[] = Array.from(
    { length: TILE_LEVELS },
    () => new Map<number, Map<number, number>>(),
  );
  readonly #boundsLevel = new Int8Array(KNOWN_BOUNDS_CAPACITY).fill(-1);
  readonly #boundsTs = new Float64Array(KNOWN_BOUNDS_CAPACITY);
  readonly #boundsTu = new Float64Array(KNOWN_BOUNDS_CAPACITY);
  readonly #boundsMinMax = new Float32Array(KNOWN_BOUNDS_CAPACITY * 2);
  readonly #boundsCurvature = new Float32Array(KNOWN_BOUNDS_CAPACITY);
  #boundsRingKey: RingKey = '';
  #boundsCursor = 0;
  #head = -1;
  #tail = -1;
  #size = 0;
  #evictions = 0;

  constructor(capacity: number) {
    const cap = Number.isFinite(capacity) ? Math.max(1, Math.floor(capacity)) : 1;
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
    if (Number.isFinite(frame)) {
      slot.lastUsedFrame = frame;
    }
    this.#moveToHead(slot.layer);
    return slot;
  }

  /**
   * Reserves (or reuses) a layer for `data` at `frame`. If full, evicts the least recently
   * used slot whose `lastUsedFrame < frame`. Returns null if every layer is pinned to `frame`.
   */
  allocate(data: TileData, frame: number): TileSlot | null {
    if (!Number.isFinite(frame)) return null;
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
    const safeMinH = Number.isFinite(data.minH) ? data.minH : 0;
    const safeMaxH = Number.isFinite(data.maxH) ? Math.max(safeMinH, data.maxH) : safeMinH;
    const rawCenter = data.heights[centerIdx];
    slot.minH = safeMinH;
    slot.maxH = safeMaxH;
    slot.centerH =
      rawCenter !== undefined && Number.isFinite(rawCenter)
        ? rawCenter
        : (safeMinH + safeMaxH) * 0.5;
    slot.lastUsedFrame = frame;
    this.#byKey.set(keyStr, slot.layer);
    if (Number.isFinite(data.minH) && Number.isFinite(data.maxH)) {
      const curvM = computeTileGeometricCurvatureM(data.heights, safeMinH, safeMaxH);
      this.#rememberBounds(
        data.key.level,
        data.key.ts,
        data.key.tu,
        data.ringKey,
        safeMinH,
        safeMaxH,
        curvM,
      );
    }
    return slot;
  }

  /** Writes known `[minH, maxH]` height bounds for `(level, ts, tu)` on `ringKey` (zero allocations). */
  getKnownHeightBoundsByCoords(
    level: number,
    ts: number,
    tu: number,
    ringKey: RingKey,
    out: [number, number],
  ): boolean {
    if (this.#boundsRingKey !== ringKey) return false;
    const idx = this.#boundsByLevel[level]?.get(tu)?.get(ts);
    if (idx === undefined) return false;
    out[0] = this.#boundsMinMax[idx * 2] as number;
    out[1] = this.#boundsMinMax[idx * 2 + 1] as number;
    return true;
  }

  /** Returns baked geometric coarse-vs-fine curvature deviation (m), or null. */
  getKnownCurvatureByCoords(
    level: number,
    ts: number,
    tu: number,
    ringKey: RingKey,
  ): number | null {
    const idx =
      this.#boundsRingKey === ringKey ? this.#boundsByLevel[level]?.get(tu)?.get(ts) : undefined;
    return idx === undefined ? null : (this.#boundsCurvature[idx] as number);
  }

  /** Writes known `[minH, maxH]` height bounds for `key` on `ringKey`. */
  getKnownHeightBounds(key: TileKey, ringKey: RingKey, out: [number, number]): boolean {
    return this.getKnownHeightBoundsByCoords(key.level, key.ts, key.tu, ringKey, out);
  }

  /** Unpins a slot (e.g. a fallback-only ancestor whose dependents are now covered) so it may be evicted. */
  unpinLayer(layer: number, frame: number): void {
    if (!Number.isFinite(frame)) return;
    const slot = this.#slots[layer];
    if (!slot?.occupied || slot.lastUsedFrame < frame) return;
    slot.lastUsedFrame = frame - 1;
    this.#moveToTail(layer);
  }

  /** Resets all slots without allocating new arrays. */
  clear(): void {
    this.#byKey.clear();
    this.#clearBounds();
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
      s.prev = s.next = -1;
      this.#free.push(this.capacity - 1 - i);
    }
  }

  #clearBounds(): void {
    for (let i = 0; i < this.#boundsByLevel.length; i++) this.#boundsByLevel[i]?.clear();
    this.#boundsLevel.fill(-1);
    this.#boundsCursor = 0;
    this.#boundsRingKey = '';
  }

  #rememberBounds(
    level: number,
    ts: number,
    tu: number,
    ringKey: RingKey,
    minH: number,
    maxH: number,
    curvM: number,
  ): void {
    const levelMap = this.#boundsByLevel[level];
    if (!levelMap) return;
    if (this.#boundsRingKey !== ringKey) {
      this.#clearBounds();
      this.#boundsRingKey = ringKey;
    }
    let row = levelMap.get(tu);
    if (!row) {
      row = new Map<number, number>();
      levelMap.set(tu, row);
    }
    let idx = row.get(ts);
    if (idx === undefined) {
      for (let tries = 0; tries < KNOWN_BOUNDS_CAPACITY; tries++) {
        const cand = this.#boundsCursor;
        this.#boundsCursor = (cand + 1) & (KNOWN_BOUNDS_CAPACITY - 1);
        const oldLvl = this.#boundsLevel[cand] as number;
        if (oldLvl >= 0) {
          const oldTs = this.#boundsTs[cand] as number;
          const oldTu = this.#boundsTu[cand] as number;
          if (this.#byKey.has(tileKeyString({ level: oldLvl, ts: oldTs, tu: oldTu }))) continue;
          const oldLevelMap = this.#boundsByLevel[oldLvl];
          const oldRow = oldLevelMap?.get(oldTu);
          if (oldRow) {
            oldRow.delete(oldTs);
            if (oldRow.size === 0 && oldRow !== row) oldLevelMap?.delete(oldTu);
          }
        }
        idx = cand;
        break;
      }
      if (idx === undefined) return;
      this.#boundsLevel[idx] = level;
      this.#boundsTs[idx] = ts;
      this.#boundsTu[idx] = tu;
      row.set(ts, idx);
    }
    this.#boundsMinMax[idx * 2] = minH;
    this.#boundsMinMax[idx * 2 + 1] = maxH;
    this.#boundsCurvature[idx] = curvM;
  }

  #insertHead(layer: number): void {
    const s = this.#slots[layer] as TileSlot;
    s.prev = -1;
    s.next = this.#head;
    if (this.#head !== -1) (this.#slots[this.#head] as TileSlot).prev = layer;
    else this.#tail = layer;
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
  #retirePrev: GPUTexture[] = [];
  #retireNow: GPUTexture[] = [];
  #lastFlushEncoder: GPUCommandEncoder | null = null;
  #destroyed = false;

  readonly #paletteBytes = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
  readonly #paletteU32 = new Uint32Array(this.#paletteBytes.buffer);
  readonly #linearPalette = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
  readonly #heightScratch = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  readonly #smoothHeightScratch = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  readonly #slopeScratch = new Uint16Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 2);
  readonly #materialScratch = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4);
  readonly #materialScratchU32 = new Uint32Array(this.#materialScratch.buffer);
  readonly #snowPaletteMask = new Uint8Array(MAX_TERRAIN_MATERIALS);
  #layerMetaFlags: Uint8Array;
  #layerMaxH: Float32Array;
  #layerHeights: Float32Array;
  #layerHasHeights: Uint8Array;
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
    const maxLayers = Number.isFinite(device.limits.maxTextureArrayLayers)
      ? Math.max(1, Math.floor(device.limits.maxTextureArrayLayers))
      : 256;
    const requestedCap = Number.isFinite(config.capacity) ? Math.floor(config.capacity) : 1;
    const capacity = Math.max(1, Math.min(requestedCap, maxLayers));
    this.#pool = new TileLayerPool(capacity);
    this.#layerMetaFlags = new Uint8Array(capacity);
    this.#layerMaxH = new Float32Array(capacity);
    this.#layerHeights = new Float32Array(capacity * LAYER_HEIGHT_FLOATS);
    this.#layerHasHeights = new Uint8Array(capacity);
    this.#budget = new UploadBudget(config.uploadBytesPerFrame);
    const created = this.#createTextures(capacity);
    this.#heightTex = created.heightTex;
    this.#slopeTex = created.slopeTex;
    this.#materialTex = created.materialTex;
    this.#heightView = created.heightView;
    this.#slopeView = created.slopeView;
    this.#materialView = created.materialView;
    obs.gauge(memMetric('terrain'), capacity * TILE_UPLOAD_BYTES);
  }

  /** Updates the pre-baked RGBA8 sRGB lookup table used when uploading tile material IDs. */
  setMaterialPalette(materials: readonly TerrainMaterialColor[]): void {
    this.#waterMatId = resolveWaterMaterial(materials).id;
    this.#coastalFallbackId = resolveCoastalFallbackMaterial(materials).id;
    this.#snowPaletteMask.fill(0);
    for (const m of materials) {
      if (!Number.isInteger(m.id) || m.id < 0 || m.id >= MAX_TERRAIN_MATERIALS) continue;
      const [r, g, b] = m.baseColorRGB;
      const isSnowLike =
        m.key === 'snow' ||
        m.key === 'ice' ||
        (r >= 0.45 && g >= 0.45 && b >= 0.45 && m.roughness >= 0.35);
      if (isSnowLike) this.#snowPaletteMask[m.id] = 1;
    }
    packTerrainMaterials(materials, this.#linearPalette);
    packTerrainMaterialsRgba8Srgb(materials, this.#paletteBytes);
  }

  /** Returns conservative surface specialization flags recorded for `layer` at upload time. */
  layerMetaFlags(layer: number): number {
    return this.#layerMetaFlags[layer] ?? 0xff;
  }

  /** Returns the maximum terrain height (m) recorded for `layer` at upload time. */
  layerMaxH(layer: number): number {
    return this.#layerMaxH[layer] ?? 9999;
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

  /** Number of retired texture arrays awaiting deferred destruction across submitted frames. */
  get retiredTextureCount(): number {
    return this.#retirePrev.length + this.#retireNow.length;
  }

  /**
   * Advances the 2-slot deferred retirement queue once per command encoder so texture arrays
   * replaced by `reconfigure()` stay alive until any mid-encoder consumer (e.g. GroundCoverPass
   * binding `terrainTileSource` earlier in the same encoder) finishes submitting (#1241).
   */
  flushRetired(encoder?: GPUCommandEncoder): void {
    if (encoder !== undefined) {
      if (encoder === this.#lastFlushEncoder) return;
      this.#lastFlushEncoder = encoder;
    }
    for (let i = 0; i < this.#retirePrev.length; i++) {
      try {
        this.#retirePrev[i]?.destroy();
      } catch {}
    }
    this.#retirePrev.length = 0;
    if (this.#retireNow.length > 0) {
      const tmp = this.#retirePrev;
      this.#retirePrev = this.#retireNow;
      this.#retireNow = tmp;
    }
  }

  /** Reconfigures capacity and per-frame byte budget (e.g. on quality change). */
  reconfigure(config: TerrainQualityConfig): void {
    this.#budget.setLimit(config.uploadBytesPerFrame);
    const maxLayers = Number.isFinite(this.#device.limits.maxTextureArrayLayers)
      ? Math.max(1, Math.floor(this.#device.limits.maxTextureArrayLayers))
      : 256;
    const requestedCap = Number.isFinite(config.capacity) ? Math.floor(config.capacity) : 1;
    const cap = Math.max(1, Math.min(requestedCap, maxLayers));
    if (cap === this.#pool.capacity) return;
    const created = this.#createTextures(cap);
    // Defer destruction via the 2-slot retirement queue instead of destroying synchronously
    // mid-encoder while downstream passes may still reference the previous views (#1241).
    this.#retireNow.push(this.#heightTex, this.#slopeTex, this.#materialTex);
    this.#pool = new TileLayerPool(cap);
    this.#layerMetaFlags = new Uint8Array(cap);
    this.#layerMaxH = new Float32Array(cap);
    this.#layerHeights = new Float32Array(cap * LAYER_HEIGHT_FLOATS);
    this.#layerHasHeights = new Uint8Array(cap);
    this.#heightTex = created.heightTex;
    this.#slopeTex = created.slopeTex;
    this.#materialTex = created.materialTex;
    this.#heightView = created.heightView;
    this.#slopeView = created.slopeView;
    this.#materialView = created.materialView;
    this.#generation++;
    obs.gauge(memMetric('terrain'), cap * TILE_UPLOAD_BYTES);
  }

  /** Enables or disables uploading raw submerged seabed heights/slopes instead of M1 flat clamping. */
  setPreserveSeabed(enabled: boolean): boolean {
    if (this.#preserveSeabed === enabled) return false;
    this.#preserveSeabed = enabled;
    return true;
  }

  /** Uploads a single TileData (clamped or seabed-preserving heights, baked slopes, baked sRGB material) into `layer`. */
  uploadLayer(layer: number, data: TileData): void {
    if (!Number.isInteger(layer) || layer < 0 || layer >= this.#pool.capacity) {
      throw new RangeError(
        `GpuTileCache.uploadLayer: layer ${layer} out of [0, ${this.#pool.capacity})`,
      );
    }
    const queue = this.#device.queue;
    this.#layerMetaFlags[layer] = computeTileLayerMetaFlags(
      data,
      this.#waterMatId,
      this.#snowPaletteMask,
      WATER_LEVEL_M,
    );
    this.#layerMaxH[layer] = data.maxH;
    const rawUploadHeights = bakeTerrainLayer(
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
    const stepM = tileEdgeM(data.key.level) / TILE_QUADS;
    const uploadHeights =
      data.maxH > WATER_LEVEL_M + 1.5
        ? softenPointyRenderHeights(
            rawUploadHeights,
            this.#smoothHeightScratch,
            stepM,
            WATER_LEVEL_M,
          )
        : rawUploadHeights;
    if (uploadHeights.length >= LAYER_HEIGHT_FLOATS) {
      this.#layerHeights.set(
        uploadHeights.length === LAYER_HEIGHT_FLOATS
          ? uploadHeights
          : uploadHeights.subarray(0, LAYER_HEIGHT_FLOATS),
        layer * LAYER_HEIGHT_FLOATS,
      );
      this.#layerHasHeights[layer] = 1;
    } else {
      this.#layerHasHeights[layer] = 0;
    }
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

  /**
   * Bilinearly samples cached CPU terrain elevation (metres) inside `layer` at normalized
   * tile coordinates `normS, normU in [0, 1]`, matching `terrain.wgsl`'s 67x67 texel grid.
   * Returns `null` when the layer has not been uploaded or coordinates are non-finite.
   */
  sampleLayerHeight(layer: number, normS: number, normU: number): number | null {
    if (
      !Number.isInteger(layer) ||
      layer < 0 ||
      layer >= this.#pool.capacity ||
      this.#layerHasHeights[layer] !== 1 ||
      !Number.isFinite(normS) ||
      !Number.isFinite(normU)
    ) {
      return null;
    }
    const cx = Math.max(1, Math.min(TILE_QUADS + 1, normS * TILE_QUADS + 1));
    const cy = Math.max(1, Math.min(TILE_QUADS + 1, normU * TILE_QUADS + 1));
    const ix0 = Math.min(TILE_QUADS, Math.floor(cx));
    const iy0 = Math.min(TILE_QUADS, Math.floor(cy));
    const bx = cx - ix0;
    const by = cy - iy0;
    const base = layer * LAYER_HEIGHT_FLOATS;
    const row0 = base + iy0 * TILE_HEIGHT_SAMPLES;
    const row1 = row0 + TILE_HEIGHT_SAMPLES;
    const heights = this.#layerHeights;
    const h00 = heights[row0 + ix0] as number;
    const h10 = heights[row0 + ix0 + 1] as number;
    const h01 = heights[row1 + ix0] as number;
    const h11 = heights[row1 + ix0 + 1] as number;
    if (
      !Number.isFinite(h00) ||
      !Number.isFinite(h10) ||
      !Number.isFinite(h01) ||
      !Number.isFinite(h11)
    ) {
      return null;
    }
    const h0 = h00 + (h10 - h00) * bx;
    const h1 = h01 + (h11 - h01) * bx;
    return h0 + (h1 - h0) * by;
  }

  clear(): void {
    this.#pool.clear();
    this.#layerHasHeights.fill(0);
  }

  destroy(): void {
    this.#layerHasHeights.fill(0);
    if (!this.#destroyed) {
      this.#destroyed = true;
      try {
        this.#heightTex.destroy();
      } catch {}
      try {
        this.#slopeTex.destroy();
      } catch {}
      try {
        this.#materialTex.destroy();
      } catch {}
    }
    for (let i = 0; i < this.#retirePrev.length; i++) {
      try {
        this.#retirePrev[i]?.destroy();
      } catch {}
    }
    this.#retirePrev.length = 0;
    for (let i = 0; i < this.#retireNow.length; i++) {
      try {
        this.#retireNow[i]?.destroy();
      } catch {}
    }
    this.#retireNow.length = 0;
    this.#lastFlushEncoder = null;
    this.#pool.clear();
  }

  #createTextures(capacity: number) {
    let heightTex: GPUTexture | null = null;
    let slopeTex: GPUTexture | null = null;
    let materialTex: GPUTexture | null = null;
    const texBindingCopyDst =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
        : 0x04 | 0x02;
    try {
      heightTex = this.#device.createTexture({
        label: 'terrain heights',
        size: {
          width: TILE_HEIGHT_SAMPLES,
          height: TILE_HEIGHT_SAMPLES,
          depthOrArrayLayers: capacity,
        },
        format: 'r32float',
        usage: texBindingCopyDst,
      });
      slopeTex = this.#device.createTexture({
        label: 'terrain slopes',
        size: {
          width: TILE_MATERIAL_SAMPLES,
          height: TILE_MATERIAL_SAMPLES,
          depthOrArrayLayers: capacity,
        },
        format: 'rg16float',
        usage: texBindingCopyDst,
      });
      materialTex = this.#device.createTexture({
        label: 'terrain materials',
        size: {
          width: TILE_MATERIAL_SAMPLES,
          height: TILE_MATERIAL_SAMPLES,
          depthOrArrayLayers: capacity,
        },
        format: 'rgba8unorm-srgb',
        usage: texBindingCopyDst,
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
    } catch (err) {
      heightTex?.destroy();
      slopeTex?.destroy();
      materialTex?.destroy();
      throw err;
    }
  }
}
