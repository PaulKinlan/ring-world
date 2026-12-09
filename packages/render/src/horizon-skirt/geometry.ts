// Pure layout, radial-range, and uniform packing helpers for the curved overview horizon skirt
// (issue #266 PR 2 of 2). Draws behind resident CDLOD terrain (reversed-Z depthCompare: 'greater')
// using already-streamed OverviewData so teleporting or switching rings avoids raw sky gaps beneath
// distant terrain edges. Hot calculations run in the zero-import WebAssembly kernel
// (`./wasm/skirt-kernel.wat`) with transparent pure-TS fallback.
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { ringFraction } from '../frame/view.ts';
import { getSkirtKernel, MAX_SKIRT_BATCH, SKIRT_BATCH_ARG_STRIDE } from './wasm/runtime.ts';

/** Feature flag gating OverviewSkirtPass during rollout (`?flags=overview-skirt`). */
export const SKIRT_FLAG = 'overview-skirt';
/** Draw right after TerrainPass (200) and before SkyPass / AtmospherePass so Early-Z skips covered tiles. */
export const SKIRT_PASS_ORDER = 210;
/** Circumferential segments around the camera-centred exponential polar grid. */
export const SKIRT_ANGULAR_SEGS = 160;
/** Exponential radial rings from `innerM` out to `outerM` (160 * 32 * 2 = 10,240 triangles). */
export const SKIRT_RADIAL_RINGS = 32;
/** Total procedural triangle index count across the exponential polar skirt grid (`160 * 32 * 6 = 30,720`). */
export const SKIRT_VERTEX_COUNT = SKIRT_ANGULAR_SEGS * SKIRT_RADIAL_RINGS * 6;
/** Index count matching the indexed draw call (`SKIRT_ANGULAR_SEGS * SKIRT_RADIAL_RINGS * 6 = 30,720`). */
export const SKIRT_INDEX_COUNT = SKIRT_VERTEX_COUNT;
/** Unique vertices in the shared `(ANGULAR_SEGS + 1) x (RADIAL_RINGS + 1)` polar grid (`5,313`). */
export const SKIRT_UNIQUE_VERTEX_COUNT = (SKIRT_ANGULAR_SEGS + 1) * (SKIRT_RADIAL_RINGS + 1);
/** Uniform buffer layout size in float32 lanes (5 × vec4<f32> = 80 bytes). */
export const SKIRT_UNIFORM_FLOATS = 20;
export const SKIRT_UNIFORM_BYTES = SKIRT_UNIFORM_FLOATS * 4;

/** Default inner radius (metres) around the camera where the fallback skirt starts. */
export const SKIRT_INNER_MIN_M = 256;
/** Default outer horizon radius cap (metres), clamped further to one quarter of ring circumference. */
export const SKIRT_OUTER_MAX_M = 280_000;
/** Vertical downward bias (metres) + distance slope keeping the skirt strictly beneath settled CDLOD tiles. */
export const SKIRT_BIAS_BASE_M = 18;
export const SKIRT_BIAS_SLOPE = 0.008;
/** Distance cap (metres) beyond which downward bias stops growing so far mountains do not sink below the horizon. */
export const SKIRT_BIAS_MAX_RADIUS_M = 24_000;

export interface SkirtRange {
  readonly innerM: number;
  readonly outerM: number;
  readonly logRatio: number;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function numOrNaN(v: number | undefined): number {
  return typeof v === 'number' ? v : Number.NaN;
}

/** Pure-TS implementation of {@link computeSkirtRange} used as fallback and differential reference. */
export function computeSkirtRangeTs(ring: RingSpec): SkirtRange {
  const rawCirc =
    typeof ring?.circumferenceM === 'number' &&
    Number.isFinite(ring.circumferenceM) &&
    ring.circumferenceM > 0
      ? ring.circumferenceM
      : 2_000;
  const circ = Math.max(2_000, rawCirc);
  const outerM = Math.min(SKIRT_OUTER_MAX_M, circ * 0.25);
  const innerM = Math.min(SKIRT_INNER_MIN_M, outerM * 0.125);
  const logRatio = Math.log(Math.max(1.0001, outerM / Math.max(1, innerM)));
  return { innerM, outerM, logRatio };
}

/** Computes safe inner/outer radial bounds (metres) scaled to `ring.circumferenceM`. */
export function computeSkirtRange(ring: RingSpec): SkirtRange {
  const kernel = getSkirtKernel();
  if (kernel !== null) {
    kernel.exports.compute_skirt_range(numOrNaN(ring?.circumferenceM));
    const r = kernel.scalarRangeF64;
    return { innerM: r[0] ?? 0, outerM: r[1] ?? 0, logRatio: r[2] ?? 0 };
  }
  return computeSkirtRangeTs(ring);
}

/** Pure-TS implementation of {@link packSkirtUniforms} used as fallback and differential reference. */
export function packSkirtUniformsTs(
  ring: RingSpec,
  camPos: RingPos,
  overviewWidth: number,
  overviewHeight: number,
  maxMip: number,
  out: Float32Array,
  options?: { readonly biasBaseM?: number; readonly biasSlope?: number },
): void {
  const circ = Math.max(
    1,
    typeof ring?.circumferenceM === 'number' &&
      Number.isFinite(ring.circumferenceM) &&
      ring.circumferenceM > 0
      ? ring.circumferenceM
      : 1,
  );
  const halfW = Math.max(
    1,
    typeof ring?.widthM === 'number' && Number.isFinite(ring.widthM) && ring.widthM > 0
      ? 0.5 * ring.widthM
      : 1,
  );
  const ts0 = finiteOr(camPos?.ts0, 0);
  const s = finiteOr(camPos?.s, 0);
  const rawSNorm = ringFraction(ts0, s, circ);
  const camSNorm = Number.isFinite(rawSNorm) && rawSNorm >= 0 && rawSNorm < 1 ? rawSNorm : 0;
  const camU = finiteOr(camPos?.u, 0);
  const camH = finiteOr(camPos?.h, 0);
  const range = computeSkirtRangeTs(ring);
  const biasBaseM = finiteOr(options?.biasBaseM, SKIRT_BIAS_BASE_M);
  const biasSlope = finiteOr(options?.biasSlope, SKIRT_BIAS_SLOPE);
  const tint = ring?.atmosphere?.tintRGB;
  const hasAir =
    typeof ring?.atmosphere?.density === 'number' &&
    Number.isFinite(ring.atmosphere.density) &&
    ring.atmosphere.density > 0
      ? 1
      : 0;
  const ow = Number.isFinite(overviewWidth) && overviewWidth > 0 ? overviewWidth : 1;
  const oh = Number.isFinite(overviewHeight) && overviewHeight > 0 ? overviewHeight : 1;

  // cam: x = camSNorm [0,1), y = camH (m), z = uMinRel (m), w = uMaxRel (m)
  out[0] = camSNorm;
  out[1] = camH;
  out[2] = -halfW - camU;
  out[3] = halfW - camU;
  // ring: x = 1 / circ, y = 1 / halfW, z = camUNorm, w = waterLevelM (datum = 0)
  out[4] = 1 / circ;
  out[5] = 1 / halfW;
  out[6] = camU / halfW;
  out[7] = 0;
  // radial: x = innerM, y = log(outerM / innerM), z = biasBaseM, w = biasSlope
  out[8] = range.innerM;
  out[9] = range.logRatio;
  out[10] = biasBaseM;
  out[11] = biasSlope;
  // tex: x = 1 / width, y = 1 / height, z = maxMip, w = hasAir
  out[12] = 1 / ow;
  out[13] = 1 / oh;
  out[14] = Math.max(0, finiteOr(maxMip, 0));
  out[15] = hasAir;
  // tint: xyz = linear atmosphere tint, w = 1 / (outerM) for mip/relief selection
  out[16] = Math.max(0, finiteOr(tint?.[0], 0));
  out[17] = Math.max(0, finiteOr(tint?.[1], 0));
  out[18] = Math.max(0, finiteOr(tint?.[2], 0));
  out[19] = 1 / range.outerM;
}

/**
 * Packs float64-reduced camera coordinates, rim bounds, exponential radial spacing, overview
 * inverse texel sizes, and atmosphere tint into `out` (`length >= SKIRT_UNIFORM_FLOATS`).
 */
export function packSkirtUniforms(
  ring: RingSpec,
  camPos: RingPos,
  overviewWidth: number,
  overviewHeight: number,
  maxMip: number,
  out: Float32Array,
  options?: { readonly biasBaseM?: number; readonly biasSlope?: number },
): void {
  const kernel = getSkirtKernel();
  if (kernel !== null) {
    const tint = ring?.atmosphere?.tintRGB;
    kernel.exports.pack_skirt_uniforms(
      numOrNaN(ring?.circumferenceM),
      numOrNaN(ring?.widthM),
      numOrNaN(camPos?.ts0),
      numOrNaN(camPos?.s),
      numOrNaN(camPos?.u),
      numOrNaN(camPos?.h),
      numOrNaN(overviewWidth),
      numOrNaN(overviewHeight),
      numOrNaN(maxMip),
      numOrNaN(options?.biasBaseM),
      numOrNaN(options?.biasSlope),
      numOrNaN(ring?.atmosphere?.density),
      numOrNaN(tint?.[0]),
      numOrNaN(tint?.[1]),
      numOrNaN(tint?.[2]),
      TILE_BASE_M,
    );
    const src = kernel.scalarUniformsF32;
    if (out.length === SKIRT_UNIFORM_FLOATS) {
      out.set(src);
    } else {
      for (let i = 0; i < SKIRT_UNIFORM_FLOATS; i++) out[i] = src[i] ?? 0;
    }
    return;
  }
  packSkirtUniformsTs(ring, camPos, overviewWidth, overviewHeight, maxMip, out, options);
}

const SKIRT_INDEX_TILE_COLS = 16;

/** Pure-TS implementation of {@link buildSkirtIndicesInto} used as fallback and differential reference. */
export function buildSkirtIndicesIntoTs(out: Uint16Array): Uint16Array {
  const stride = SKIRT_ANGULAR_SEGS + 1;
  let ptr = 0;
  for (let aBase = 0; aBase < SKIRT_ANGULAR_SEGS; aBase += SKIRT_INDEX_TILE_COLS) {
    const aEnd = Math.min(SKIRT_ANGULAR_SEGS, aBase + SKIRT_INDEX_TILE_COLS);
    for (let ri = 0; ri < SKIRT_RADIAL_RINGS; ri++) {
      for (let ai = aBase; ai < aEnd; ai++) {
        const v00 = ri * stride + ai;
        const v10 = (ri + 1) * stride + ai;
        const v11 = (ri + 1) * stride + (ai + 1);
        const v01 = ri * stride + (ai + 1);
        out[ptr++] = v00;
        out[ptr++] = v10;
        out[ptr++] = v11;
        out[ptr++] = v00;
        out[ptr++] = v11;
        out[ptr++] = v01;
      }
    }
  }
  return out;
}

/** Pure-TS implementation of {@link buildSkirtIndices}. */
export function buildSkirtIndicesTs(): Uint16Array {
  return buildSkirtIndicesIntoTs(new Uint16Array(SKIRT_INDEX_COUNT));
}

/** Writes the tiled uint16 skirt index buffer into caller-owned `out` (`length >= SKIRT_INDEX_COUNT`). */
export function buildSkirtIndicesInto(out: Uint16Array): Uint16Array {
  const kernel = getSkirtKernel();
  if (kernel !== null) {
    const written = kernel.exports.build_skirt_indices(
      SKIRT_ANGULAR_SEGS,
      SKIRT_RADIAL_RINGS,
      SKIRT_INDEX_TILE_COLS,
    );
    if (written === SKIRT_INDEX_COUNT) {
      out.set(kernel.indicesU16.subarray(0, SKIRT_INDEX_COUNT));
      return out;
    }
  }
  return buildSkirtIndicesIntoTs(out);
}

/**
 * Builds the static `uint16` triangle index buffer sharing polar-grid corner vertices across
 * adjacent quads (`30,720` indices referencing `5,313` unique vertices instead of `30,720` VS runs),
 * ordered in 16-segment radial strips so adjacent ring vertices stay hot in the post-T&L cache.
 */
export function buildSkirtIndices(): Uint16Array {
  return buildSkirtIndicesInto(new Uint16Array(SKIRT_INDEX_COUNT));
}

/**
 * Batch {@link computeSkirtRange}: computes `count` `[innerM, outerM, logRatio]` triples from
 * `circMs` into packed `outRanges` (`3 * count` f64s), chunked in WASM with transparent TS fallback.
 */
export function computeSkirtRangeBatch(
  circMs: Float64Array,
  outRanges: Float64Array,
  count = Math.min(circMs.length, (outRanges.length / 3) | 0),
): Float64Array {
  const n = Math.max(0, count | 0);
  const kernel = getSkirtKernel();
  if (kernel !== null && n > 0) {
    const args = kernel.batchArgsF64;
    const dst = kernel.batchRangeF64;
    for (let base = 0; base < n; base += MAX_SKIRT_BATCH) {
      const chunk = Math.min(MAX_SKIRT_BATCH, n - base);
      args.set(circMs.subarray(base, base + chunk));
      kernel.exports.compute_skirt_range_batch(chunk);
      outRanges.set(dst.subarray(0, chunk * 3), base * 3);
    }
    return outRanges;
  }
  for (let i = 0; i < n; i++) {
    const r = computeSkirtRangeTs({ circumferenceM: circMs[i] ?? Number.NaN } as RingSpec);
    const o = i * 3;
    outRanges[o] = r.innerM;
    outRanges[o + 1] = r.outerM;
    outRanges[o + 2] = r.logRatio;
  }
  return outRanges;
}

/**
 * Batch {@link packSkirtUniforms}: packs `count` uniform blocks (`20 * count` f32s) from
 * `16`-float64-stride `argsF64` (`[circM, widthM, ts0, s, u, h, ow, oh, maxMip, biasBase, biasSlope, density, tintR, tintG, tintB, pad]`).
 */
export function packSkirtUniformsBatch(
  argsF64: Float64Array,
  outUniforms: Float32Array,
  count = Math.min(
    (argsF64.length / SKIRT_BATCH_ARG_STRIDE) | 0,
    (outUniforms.length / SKIRT_UNIFORM_FLOATS) | 0,
  ),
): Float32Array {
  const n = Math.max(0, count | 0);
  const kernel = getSkirtKernel();
  if (kernel !== null && n > 0) {
    const args = kernel.batchArgsF64;
    const dst = kernel.batchUniformsF32;
    for (let base = 0; base < n; base += MAX_SKIRT_BATCH) {
      const chunk = Math.min(MAX_SKIRT_BATCH, n - base);
      const argFloats = chunk * SKIRT_BATCH_ARG_STRIDE;
      args.set(
        argsF64.subarray(base * SKIRT_BATCH_ARG_STRIDE, base * SKIRT_BATCH_ARG_STRIDE + argFloats),
      );
      kernel.exports.pack_skirt_uniforms_batch(chunk, TILE_BASE_M);
      outUniforms.set(dst.subarray(0, chunk * SKIRT_UNIFORM_FLOATS), base * SKIRT_UNIFORM_FLOATS);
    }
    return outUniforms;
  }
  const tmpTint: [number, number, number] = [0, 0, 0];
  const tmpRing = {
    circumferenceM: 0,
    widthM: 0,
    atmosphere: { density: 0, tintRGB: tmpTint },
  };
  const tmpPos = { ts0: 0, s: 0, u: 0, h: 0 };
  const tmpOpts = { biasBaseM: 0, biasSlope: 0 };
  for (let i = 0; i < n; i++) {
    const a = i * SKIRT_BATCH_ARG_STRIDE;
    tmpRing.circumferenceM = argsF64[a] ?? Number.NaN;
    tmpRing.widthM = argsF64[a + 1] ?? Number.NaN;
    tmpPos.ts0 = argsF64[a + 2] ?? Number.NaN;
    tmpPos.s = argsF64[a + 3] ?? Number.NaN;
    tmpPos.u = argsF64[a + 4] ?? Number.NaN;
    tmpPos.h = argsF64[a + 5] ?? Number.NaN;
    tmpOpts.biasBaseM = argsF64[a + 9] ?? Number.NaN;
    tmpOpts.biasSlope = argsF64[a + 10] ?? Number.NaN;
    tmpRing.atmosphere.density = argsF64[a + 11] ?? Number.NaN;
    tmpTint[0] = argsF64[a + 12] ?? Number.NaN;
    tmpTint[1] = argsF64[a + 13] ?? Number.NaN;
    tmpTint[2] = argsF64[a + 14] ?? Number.NaN;
    packSkirtUniformsTs(
      tmpRing as unknown as RingSpec,
      tmpPos as unknown as RingPos,
      argsF64[a + 6] ?? Number.NaN,
      argsF64[a + 7] ?? Number.NaN,
      argsF64[a + 8] ?? Number.NaN,
      outUniforms.subarray(i * SKIRT_UNIFORM_FLOATS, (i + 1) * SKIRT_UNIFORM_FLOATS),
      tmpOpts,
    );
  }
  return outUniforms;
}
