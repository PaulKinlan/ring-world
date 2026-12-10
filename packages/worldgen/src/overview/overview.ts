// Whole-ring low-detail overview map for the sky pass (task worldgen-overview; design 03, 04).
// Built directly from sampleCoarse so the arch in the sky matches what is on the ground.
import type { OverviewData, RingSpec } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { ringV1SampleCoarse } from '../terrain/layers.ts';
import { fillOverviewBandWasm } from './wasm/runtime.ts';

/**
 * Default overview texture dimensions `[width, height]` derived from ring geometry
 * (never switching on ring-class ids, per decision 2026-12-08-open-ring-classes):
 * - Width along `s` scales with radius (great 16384, orbital/tuned 8192, small/bishop 4096).
 * - Height across `u` scales with apparent angular width `W / R` (wide arch 64, thin ribbon 32).
 *
 * Pass `maxWidth` (e.g. `device.limits.maxTextureDimension2D`) to clamp width to a GPU limit.
 */
export function overviewSize(
  spec: RingSpec,
  maxWidth = 16384,
): readonly [width: number, height: number] {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('overviewSize: spec must be an object');
  }
  if (!Number.isFinite(spec.radiusM) || spec.radiusM <= 0) {
    throw new RangeError(`overviewSize: radiusM (${spec.radiusM}) must be finite and > 0`);
  }
  if (!Number.isFinite(spec.widthM) || spec.widthM <= 0) {
    throw new RangeError(`overviewSize: widthM (${spec.widthM}) must be finite and > 0`);
  }
  if (!Number.isFinite(maxWidth) || maxWidth < 1) {
    throw new RangeError(`overviewSize: maxWidth (${maxWidth}) must be finite and >= 1`);
  }
  let width = spec.radiusM >= 1e10 ? 16384 : spec.radiusM >= 2e7 ? 8192 : 4096;
  const height = spec.widthM / spec.radiusM >= 0.03 ? 64 : 32;
  const cap = Math.floor(maxWidth);
  while (width > cap && width > 1) width >>>= 1;
  return [width, height];
}

/** Normalised `(sNorm, uNorm)` coordinate of overview texel `(x, y)` centre. */
export function overviewTexelCoords(
  x: number,
  y: number,
  width: number,
  height: number,
): { sNorm: number; uNorm: number } {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new RangeError(`overviewTexelCoords: coordinates (${x}, ${y}) must be finite`);
  }
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new RangeError(
      `overviewTexelCoords: dimensions (${width}x${height}) must be finite and > 0`,
    );
  }
  const sNorm = (x + 0.5) / width;
  const uNorm = ((y + 0.5) / height) * 2 - 1;
  if (!Number.isFinite(sNorm) || !Number.isFinite(uNorm)) {
    throw new RangeError(
      `overviewTexelCoords: result overflows finite range for (${x}, ${y}) / (${width}x${height})`,
    );
  }
  return {
    sNorm: sNorm === 0 ? 0 : sNorm,
    // Row 0 = uNorm -1 (u = -W/2), row height - 1 = uNorm +1 (u = +W/2), matching sky.wgsl.
    uNorm: uNorm === 0 ? 0 : uNorm,
  };
}

/** Split `[0, height)` into up to `bands` contiguous `[start, end)` row ranges for JobPool dispatch. */
export function splitOverviewRows(height: number, bands: number): [number, number][] {
  if (!Number.isSafeInteger(height) || height < 1) {
    throw new RangeError(`splitOverviewRows: height (${height}) must be a positive safe integer`);
  }
  if (!Number.isFinite(bands) || bands < 1) {
    throw new RangeError(`splitOverviewRows: bands (${bands}) must be >= 1`);
  }
  const n = Math.min(height, Math.floor(bands));
  const base = Math.floor(height / n);
  const rem = height % n;
  const out: [number, number][] = [];
  let start = 0;
  for (let i = 0; i < n; i++) {
    const end = start + base + (i < rem ? 1 : 0);
    if (end > start) out.push([start, end]);
    start = end;
  }
  return out;
}

/** Non-dispatching canonical `ring-v1` overview generator (used by `ringV1Generator`). */
export function generateRingV1Overview(
  ctx: RingContext,
  width: number,
  height: number,
  rows?: readonly [number, number],
): OverviewData {
  return generateOverviewImpl(ctx, width, height, rows, true);
}

/**
 * Generate the whole-ring overview map (or a contiguous band of rows `[start, end)` for
 * splitting across a worker pool). Dispatches to the active pluggable `WorldGenerator`.
 *
 * - `albedo`: RGBA8 linear RGB bytes (`Math.round(clamp(c, 0, 1) * 255)`), `A = 255` water / `0` land.
 * - `heights`: Float32 metres above sea level datum.
 * - Row `y = 0` maps to `uNorm = -1` (`-W/2`); row `height - 1` maps to `uNorm = +1` (`+W/2`).
 */
export function generateOverview(
  ctx: RingContext,
  width: number,
  height: number,
  rows?: readonly [number, number],
): OverviewData {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    typeof ctx.ringKey !== 'string' ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    Array.isArray(ctx.spec)
  ) {
    throw new RangeError('generateOverview: ctx must be a valid RingContext');
  }
  const custom = resolveNonDefaultGenerator(ctx.spec);
  if (custom) return custom.generateOverview(ctx, width, height, rows);
  return generateOverviewImpl(ctx, width, height, rows, true);
}

/**
 * Pure-TypeScript reference path for `generateOverview`, kept bit-identical to the WASM kernel
 * for parity verification, speedup benchmarks, and environments without dynamic Wasm.
 */
export function generateOverviewTs(
  ctx: RingContext,
  width: number,
  height: number,
  rows?: readonly [number, number],
): OverviewData {
  return generateOverviewImpl(ctx, width, height, rows, false);
}

function generateOverviewImpl(
  ctx: RingContext,
  width: number,
  height: number,
  rows: readonly [number, number] | undefined,
  useWasm: boolean,
): OverviewData {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    typeof ctx.ringKey !== 'string' ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    Array.isArray(ctx.spec)
  ) {
    throw new RangeError('generateOverview: ctx must be a valid RingContext');
  }
  if (!Number.isSafeInteger(width) || width < 1) {
    throw new RangeError(`generateOverview: width (${width}) must be a positive safe integer`);
  }
  if (!Number.isSafeInteger(height) || height < 1) {
    throw new RangeError(`generateOverview: height (${height}) must be a positive safe integer`);
  }
  if (rows !== undefined && (!Array.isArray(rows) || rows.length < 2)) {
    throw new RangeError('generateOverview: rows must be a [start, end) tuple');
  }
  const r0 = rows ? rows[0] : 0;
  const r1 = rows ? rows[1] : height;
  if (!Number.isSafeInteger(r0) || !Number.isSafeInteger(r1) || r0 < 0 || r1 < r0 || r1 > height) {
    throw new RangeError(`generateOverview: rows [${r0}, ${r1}) out of range for height ${height}`);
  }

  const rowCount = r1 - r0;
  const total = width * rowCount;
  if (!Number.isSafeInteger(total * 4)) {
    throw new RangeError(
      `generateOverview: texel buffer size (${width}x${rowCount}) exceeds safe integer range`,
    );
  }
  const albedo = new Uint8Array(total * 4);
  const heights = new Float32Array(total);

  if (
    rowCount > 0 &&
    (!useWasm || !fillOverviewBandWasm(ctx, width, height, r0, r1, heights, albedo))
  ) {
    let idx = 0;
    for (let y = r0; y < r1; y++) {
      const uNorm = ((y + 0.5) / height) * 2 - 1;
      for (let x = 0; x < width; x++) {
        const sNorm = (x + 0.5) / width;
        const sample = ringV1SampleCoarse(ctx, sNorm, uNorm);
        heights[idx] = Math.fround(sample.heightM);
        const aOff = idx * 4;
        albedo[aOff] = Math.round(clamp(sample.albedo[0], 0, 1) * 255);
        albedo[aOff + 1] = Math.round(clamp(sample.albedo[1], 0, 1) * 255);
        albedo[aOff + 2] = Math.round(clamp(sample.albedo[2], 0, 1) * 255);
        albedo[aOff + 3] = sample.water ? 255 : 0;
        idx++;
      }
    }
  }

  return {
    ringKey: ctx.ringKey,
    width,
    height,
    rows: [r0, r1],
    albedo,
    heights,
  };
}
