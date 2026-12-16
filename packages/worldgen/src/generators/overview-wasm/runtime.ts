// Synchronous <= 4,096 B WAT/WASM overview band generator for closed-cylinder worlds
// (`oneill-habitat-v1`, `oneill-banded-v1`, `topopolis-v1`, issue #5281).
// Compiles synchronously on browser main threads, Web Workers, and Node with zero WASM imports;
// falls back transparently to pure TypeScript when WebAssembly is disabled or unavailable.
import { floorMod, type OverviewData } from '@arcward/core';
import { clamp, dcos, dsin, smoothstep } from '@arcward/detmath';
import { LOCAL_CELL0_M, type RingContext, TERRAIN_OCTAVES } from '../../context/ring-context.ts';
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import {
  BAND_MULLION_HALF_PHASE,
  DEFAULT_BANDED_PAIRS,
  resolveCylinderBandPairs,
} from '../oneill-banded-math.ts';
import { decodeOneillWasmBase64, resolveOverviewBand, sumOctaveNorm } from '../wasm/runtime.ts';
import { CYLINDER_OVERVIEW_KERNEL_WASM_B64 } from './bytes.ts';

export type CylinderOverviewKind = 'oneill-habitat-v1' | 'oneill-banded-v1' | 'topopolis-v1';

const TWO_PI = 2 * Math.PI;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const COARSE_OCTAVES = 3;
const END_CAP_FOOTHILL_START = 0.84;
const LAND_SHOULDER_PHASE = 0.065;
const WINDOW_DECK_HEIGHT_M = -8.0;
const MULLION_RIB_HEIGHT_M = 2.5;
const DEFAULT_ONEILL_RADIUS_M = 3_259.5;
const DEFAULT_TOPOPOLIS_RADIUS_M = 88_658;
const TOPOPOLIS_RIVER_COUNT = 4;
const TOPOPOLIS_MEANDER_SWING = 0.08;
const TOPOPOLIS_MEANDER_WAVELENGTHS_PER_CIRC = 1.5;
const TOPOPOLIS_BARRIER_START = 0.9;
const TOPOPOLIS_RIVER_HALF_WIDTH = 0.012;
const TOPOPOLIS_RIVER_BANK = 0.03;

const FALLBACK_ALBEDO: readonly [number, number, number] = [0.26, 0.44, 0.22];
const WATER_ALBEDO: readonly [number, number, number] = [0.06, 0.2, 0.36];
const WINDOW_GLAZE_ALBEDO: readonly [number, number, number] = [0.14, 0.22, 0.3];
const MULLION_STEEL_ALBEDO: readonly [number, number, number] = [0.36, 0.4, 0.44];

const MAX_BLOCK_COLS = 512;
const MAX_BLOCK_ROWS = 64;
const MAX_BLOCK_TEXELS = 4096;
const MAX_OCTAVES = 8;
const MAX_MATERIALS = 16;

// xxHash32 constants matching packages/noise/src/hash.ts bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

// Static linear memory offsets matching cylinder-overview-kernel.wat (3 pages = 196,608 B).
const OFF_GX = 0;
const OFF_GY = 2048;
const OFF_OCT_H0_BUILDER = 4096;
const OFF_OCT_H0_FBM = 4128;
const OFF_OCT_H0_RIDGED = 4160;
const OFF_MAT_RGBA = 4192;
const OFF_ROW_RIVER_CENTRE = 4256;
const OFF_COL_MACRO_X = 6304;
const OFF_COL_LX = 10400;
const OFF_COL_STREAM_B = 14496;
const OFF_COL_WIN_BASE = 18592;
const OFF_COL_SHOULDER_T = 22688;
const OFF_COL_SHOULDER_SHELF = 26784;
const OFF_COL_SNORM = 26784;
const OFF_COL_WIN = 30880;
const OFF_COL_EDGE_CLASS = 31392;
const OFF_COL_WIN_RGBA = 31904;
const OFF_ROW_UNORM = 33952;
const OFF_ROW_MACRO_Y = 34464;
const OFF_ROW_LY = 34976;
const OFF_ROW_BASE_H = 35488;
const OFF_ROW_STREAM_A = 36000;
const OFF_ROW_WIN_SILL = 36512;
const OFF_ROW_BARRIER_T = 37024;
const OFF_OUT_HEIGHTS = 98304;
const OFF_OUT_ALBEDO = 131072;

function hashSeed(seed32: number): number {
  return (seed32 + P5 + 8) | 0;
}

function hashLane(h: number, v: number): number {
  const next = (h + Math.imul(v, P3)) | 0;
  return Math.imul((next << 17) | (next >>> 15), P4);
}

function hashY(h: number, y: number): number {
  let acc = hashLane(h, y);
  acc ^= acc >>> 15;
  acc = Math.imul(acc, P2);
  acc ^= acc >>> 13;
  acc = Math.imul(acc, P3);
  acc ^= acc >>> 16;
  return acc >>> 0;
}

function octaveStartH0(seed32: number, octaveIndex: number): number {
  const octSeed = hashY(hashLane(hashSeed(seed32 | 0), octaveIndex), OCTAVE_TAG) | 0;
  return hashSeed(octSeed);
}

function packRgbaU32(rgb: readonly [number, number, number], alphaByte: number): number {
  const r = Math.round(clamp(rgb[0], 0, 1) * 255);
  const g = Math.round(clamp(rgb[1], 0, 1) * 255);
  const b = Math.round(clamp(rgb[2], 0, 1) * 255);
  return (r | (g << 8) | (b << 16) | ((alphaByte & 0xff) << 24)) >>> 0;
}

const WATER_RGBA_U32 = packRgbaU32(WATER_ALBEDO, 255);
const GLAZE_RGBA_U32 = packRgbaU32(WINDOW_GLAZE_ALBEDO, 0);
const MULLION_RGBA_U32 = packRgbaU32(MULLION_STEEL_ALBEDO, 0);

interface CylinderOverviewKernelExports {
  readonly mem: WebAssembly.Memory;
  evalCylinderOverviewBlock(...args: number[]): void;
}

interface CylinderOverviewRuntime {
  readonly exports: CylinderOverviewKernelExports;
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly matRgba: Uint32Array;
  readonly rowRiverCentre: Float64Array;
  readonly colMacroX: Float64Array;
  readonly colLx: Float64Array;
  readonly colStreamB: Float64Array;
  readonly colWinBase: Float64Array;
  readonly colShoulderT: Float64Array;
  readonly colShoulderShelf: Float64Array;
  readonly colSNorm: Float64Array;
  readonly colWin: Uint8Array;
  readonly colEdgeClass: Uint8Array;
  readonly colWinRgba: Uint32Array;
  readonly rowUNorm: Float64Array;
  readonly rowMacroY: Float64Array;
  readonly rowLy: Float64Array;
  readonly rowBaseH: Float64Array;
  readonly rowStreamA: Float64Array;
  readonly rowWinSill: Float64Array;
  readonly rowBarrierT: Float64Array;
  readonly outHeights: Float32Array;
  readonly outAlbedoBytes: Uint8Array;
  lastBuilderSeed: number | null;
  lastBuilderOct: number;
  lastFbmSeed: number | null;
  lastFbmOct: number;
  lastRidgedSeed: number | null;
  lastRidgedOct: number;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: CylinderOverviewRuntime | null = null;
let wasmUnavailable = false;
let forceTsFallback = false;
const idleController = createWasmIdleController(() => {
  cachedRuntime = null;
});

/** Releases the 3-page cylinder-overview WASM instance while keeping the compiled Module cached. */
export function disposeCylinderOverviewWasmInstance(): void {
  idleController.dispose();
}

/** Returns resident WASM linear memory bytes when instantiated, or `0` when idle/disposed. */
export function getCylinderOverviewWasmMemoryBytesForTest(): number {
  return cachedRuntime?.exports.mem.buffer.byteLength ?? 0;
}

/** Returns the raw compiled `cylinder-overview-kernel.wasm` bytes (`<= 4,096 B`). */
export function getCylinderOverviewWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeOneillWasmBase64(CYLINDER_OVERVIEW_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getCylinderOverviewWasmModule(): WebAssembly.Module | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(getCylinderOverviewWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Forces pure-TypeScript fallback (`true`) or restores WASM dispatch (`false`) in tests. */
export function setCylinderOverviewWasmDisabledForTest(disabled: boolean): void {
  forceTsFallback = disabled;
}

/** Resets cached WASM module/instance state for tests verifying fallback and lazy init. */
export function resetCylinderOverviewWasmForTest(): void {
  idleController.clear();
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  wasmUnavailable = false;
}

function syncOctaveH0(
  dst: Int32Array,
  lastSeed: number | null,
  lastOct: number,
  seed: number,
  octaves: number,
): boolean {
  if (lastSeed === seed && lastOct >= octaves) return false;
  for (let i = 0; i < octaves; i++) dst[i] = octaveStartH0(seed, i);
  return true;
}

function getRuntime(ctx: RingContext, safeLocalOct: number): CylinderOverviewRuntime | null {
  if (forceTsFallback || wasmUnavailable || typeof WebAssembly === 'undefined') return null;
  const bOct = ctx.builderOctaves;
  const lOct = ctx.localOctaves;
  if (
    bOct.lacunarity !== 2 ||
    lOct.lacunarity !== 2 ||
    bOct.firstPeriodY !== 0 ||
    (safeLocalOct === TERRAIN_OCTAVES && lOct.firstPeriodY !== 0) ||
    !Number.isInteger(bOct.octaves) ||
    bOct.octaves < 1 ||
    bOct.octaves > MAX_OCTAVES ||
    safeLocalOct < 0 ||
    safeLocalOct > MAX_OCTAVES ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    !(ctx.spec.circumferenceM > 0) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !(ctx.invHalfWidthM > 0) ||
    Math.abs(ctx.halfWidthM) >= 1e14
  ) {
    return null;
  }

  const ids = ctx.materialIds;
  if (
    ids.water >= MAX_MATERIALS ||
    ids.sand >= MAX_MATERIALS ||
    ids.grass >= MAX_MATERIALS ||
    ids.rock >= MAX_MATERIALS ||
    ids.snow >= MAX_MATERIALS ||
    ids.foundation >= MAX_MATERIALS
  ) {
    return null;
  }

  if (cachedRuntime === null) {
    const mod = getCylinderOverviewWasmModule();
    if (mod === null) return null;
    try {
      const inst = new WebAssembly.Instance(mod, {});
      const exports = inst.exports as unknown as CylinderOverviewKernelExports;
      const buf = exports.mem.buffer;
      const gx = new Float64Array(buf, OFF_GX, 256);
      const gy = new Float64Array(buf, OFF_GY, 256);
      const stepAngle = TWO_PI / 256;
      for (let i = 0; i < 256; i++) {
        const a = i * stepAngle;
        gx[i] = dcos(a) * Math.SQRT2;
        gy[i] = dsin(a) * Math.SQRT2;
      }
      cachedRuntime = {
        exports,
        octH0Builder: new Int32Array(buf, OFF_OCT_H0_BUILDER, MAX_OCTAVES),
        octH0Fbm: new Int32Array(buf, OFF_OCT_H0_FBM, MAX_OCTAVES),
        octH0Ridged: new Int32Array(buf, OFF_OCT_H0_RIDGED, MAX_OCTAVES),
        matRgba: new Uint32Array(buf, OFF_MAT_RGBA, MAX_MATERIALS),
        rowRiverCentre: new Float64Array(
          buf,
          OFF_ROW_RIVER_CENTRE,
          MAX_BLOCK_ROWS * TOPOPOLIS_RIVER_COUNT,
        ),
        colMacroX: new Float64Array(buf, OFF_COL_MACRO_X, MAX_BLOCK_COLS),
        colLx: new Float64Array(buf, OFF_COL_LX, MAX_BLOCK_COLS),
        colStreamB: new Float64Array(buf, OFF_COL_STREAM_B, MAX_BLOCK_COLS),
        colWinBase: new Float64Array(buf, OFF_COL_WIN_BASE, MAX_BLOCK_COLS),
        colShoulderT: new Float64Array(buf, OFF_COL_SHOULDER_T, MAX_BLOCK_COLS),
        colShoulderShelf: new Float64Array(buf, OFF_COL_SHOULDER_SHELF, MAX_BLOCK_COLS),
        colSNorm: new Float64Array(buf, OFF_COL_SNORM, MAX_BLOCK_COLS),
        colWin: new Uint8Array(buf, OFF_COL_WIN, MAX_BLOCK_COLS),
        colEdgeClass: new Uint8Array(buf, OFF_COL_EDGE_CLASS, MAX_BLOCK_COLS),
        colWinRgba: new Uint32Array(buf, OFF_COL_WIN_RGBA, MAX_BLOCK_COLS),
        rowUNorm: new Float64Array(buf, OFF_ROW_UNORM, MAX_BLOCK_ROWS),
        rowMacroY: new Float64Array(buf, OFF_ROW_MACRO_Y, MAX_BLOCK_ROWS),
        rowLy: new Float64Array(buf, OFF_ROW_LY, MAX_BLOCK_ROWS),
        rowBaseH: new Float64Array(buf, OFF_ROW_BASE_H, MAX_BLOCK_ROWS),
        rowStreamA: new Float64Array(buf, OFF_ROW_STREAM_A, MAX_BLOCK_ROWS),
        rowWinSill: new Float64Array(buf, OFF_ROW_WIN_SILL, MAX_BLOCK_ROWS),
        rowBarrierT: new Float64Array(buf, OFF_ROW_BARRIER_T, MAX_BLOCK_ROWS),
        outHeights: new Float32Array(buf, OFF_OUT_HEIGHTS, MAX_BLOCK_TEXELS),
        outAlbedoBytes: new Uint8Array(buf, OFF_OUT_ALBEDO, MAX_BLOCK_TEXELS * 4),
        lastBuilderSeed: null,
        lastBuilderOct: 0,
        lastFbmSeed: null,
        lastFbmOct: 0,
        lastRidgedSeed: null,
        lastRidgedOct: 0,
      };
    } catch {
      wasmUnavailable = true;
      return null;
    }
  }

  const rt = cachedRuntime;
  const bSeed = ctx.builderSeed | 0;
  if (syncOctaveH0(rt.octH0Builder, rt.lastBuilderSeed, rt.lastBuilderOct, bSeed, bOct.octaves)) {
    rt.lastBuilderSeed = bSeed;
    rt.lastBuilderOct = bOct.octaves;
  }
  if (safeLocalOct > 0) {
    const fSeed = ctx.fbmSeed | 0;
    if (syncOctaveH0(rt.octH0Fbm, rt.lastFbmSeed, rt.lastFbmOct, fSeed, safeLocalOct)) {
      rt.lastFbmSeed = fSeed;
      rt.lastFbmOct = safeLocalOct;
    }
    const rSeed = ctx.ridgedSeed | 0;
    if (syncOctaveH0(rt.octH0Ridged, rt.lastRidgedSeed, rt.lastRidgedOct, rSeed, safeLocalOct)) {
      rt.lastRidgedSeed = rSeed;
      rt.lastRidgedOct = safeLocalOct;
    }
  }
  return rt;
}

/**
 * Generates an overview band `(width, height, rows)` via synchronous WAT/WASM for
 * `oneill-habitat-v1`, `oneill-banded-v1`, or `topopolis-v1`, matching pure TS bit-for-bit.
 * Returns `null` when dynamic WebAssembly is unavailable or disabled so the caller falls back.
 */
export function generateCylinderOverviewWasm(
  kind: CylinderOverviewKind,
  ctx: RingContext,
  width: number,
  height: number,
  rows?: readonly [number, number],
): OverviewData | null {
  const safeLocalOct = Math.max(0, Math.min(TERRAIN_OCTAVES, COARSE_OCTAVES));
  const rt = getRuntime(ctx, safeLocalOct);
  if (rt === null) return null;

  const { w, h, rowStart, rowEnd } = resolveOverviewBand(width, height, rows);
  const rowCount = rowEnd - rowStart;
  const albedo = new Uint8Array(w * rowCount * 4);
  const heights = new Float32Array(w * rowCount);
  if (rowCount === 0) {
    return {
      ringKey: ctx.ringKey,
      width: w,
      height: h,
      rows: [rowStart, rowEnd],
      albedo,
      heights,
    };
  }

  const c = ctx.spec.circumferenceM;
  const isTopopolis = kind === 'topopolis-v1';
  const isBanded = kind === 'oneill-banded-v1';
  const rawRadius =
    Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0
      ? ctx.spec.radiusM
      : isTopopolis
        ? DEFAULT_TOPOPOLIS_RADIUS_M
        : DEFAULT_ONEILL_RADIUS_M;

  const amp = isTopopolis
    ? clamp(rawRadius * 0.0012, 60, 400)
    : isBanded
      ? clamp(rawRadius * 0.026, 42, 220)
      : clamp(rawRadius * 0.028, 45, 240);
  const peak = isTopopolis
    ? clamp(rawRadius * 0.02, 600, 4_000)
    : isBanded
      ? clamp(rawRadius * 0.042, 65, 300)
      : clamp(rawRadius * 0.045, 70, 320);

  const ids = ctx.materialIds;
  for (const matId of [ids.water, ids.sand, ids.grass, ids.rock, ids.snow, ids.foundation]) {
    const mat = ctx.materialsById[matId];
    const rgb = mat ? mat.baseColorRGB : FALLBACK_ALBEDO;
    rt.matRgba[matId] = packRgbaU32(rgb, 0);
  }

  const bOct = ctx.builderOctaves;
  const lOct = ctx.localOctaves;
  const builderNorm = sumOctaveNorm(bOct, bOct.octaves);
  const localNorm = safeLocalOct > 0 ? sumOctaveNorm(lOct, safeLocalOct) : 1;

  const pairs = isBanded ? resolveCylinderBandPairs(ctx.spec) || DEFAULT_BANDED_PAIRS : 0;
  const waterBias = isBanded
    ? (0.32 - clamp(ctx.spec.oceanFraction, 0, 1)) * 0.75
    : (0.35 - clamp(ctx.spec.oceanFraction, 0, 1)) * 0.85;
  const cutMul = isBanded
    ? clamp(ctx.spec.oceanFraction * 1.25, 0.12, 0.75)
    : clamp(ctx.spec.oceanFraction * 1.4, 0.15, 0.85);
  const macroScale = isBanded ? 0.6 : 0.65;
  const cutScale = isBanded ? 0.55 : 0.65;
  const localScale = isTopopolis ? 0.4 : isBanded ? 0.52 : 0.55;
  const edge0 = isTopopolis ? TOPOPOLIS_RIVER_HALF_WIDTH : isBanded ? 0.08 : 0.06;
  const edge1 = isTopopolis
    ? TOPOPOLIS_RIVER_HALF_WIDTH + TOPOPOLIS_RIVER_BANK
    : isBanded
      ? 0.32
      : 0.26;
  const rockAmpMul = isTopopolis ? 1.4 : isBanded ? 1.12 : 1.15;
  const capRockAmpMul = isBanded ? 0.9 : 0.95;

  for (let ry0 = 0; ry0 < rowCount; ry0 += MAX_BLOCK_ROWS) {
    const rh = Math.min(MAX_BLOCK_ROWS, rowCount - ry0);
    const maxColsForBlock = Math.min(MAX_BLOCK_COLS, Math.floor(MAX_BLOCK_TEXELS / rh));

    // Precompute 1D row terms once per row block.
    for (let r = 0; r < rh; r++) {
      const y = rowStart + ry0 + r;
      const rawUNorm = ((y + 0.5) / h) * 2 - 1;
      const uNorm = rawUNorm === 0 ? 0 : clamp(rawUNorm, -1, 1);
      const uM = uNorm * ctx.halfWidthM;
      rt.rowUNorm[r] = uNorm;
      rt.rowMacroY[r] = isTopopolis ? uNorm * 6.0 : uNorm * 3.0;
      rt.rowLy[r] = uM * INV_LOCAL_CELL0;

      const absU = Math.abs(uNorm);
      if (isTopopolis) {
        rt.rowBarrierT[r] = smoothstep(TOPOPOLIS_BARRIER_START, 1.0, absU);
        rt.rowBaseH[r] = 0;
        rt.rowStreamA[r] = 0;
        rt.rowWinSill[r] = 0;
        const wavelengthM = c * TOPOPOLIS_MEANDER_WAVELENGTHS_PER_CIRC;
        const rBase = r * TOPOPOLIS_RIVER_COUNT;
        for (let k = 0; k < TOPOPOLIS_RIVER_COUNT; k++) {
          const phase = (uM / wavelengthM) * TWO_PI + ctx.builderBandPhase + k * 1.7;
          rt.rowRiverCentre[rBase + k] =
            (k + 0.5) / TOPOPOLIS_RIVER_COUNT + TOPOPOLIS_MEANDER_SWING * dsin(phase);
        }
      } else {
        rt.rowBarrierT[r] = 0;
        let capLift = 0;
        if (absU > END_CAP_FOOTHILL_START) {
          const t = smoothstep(END_CAP_FOOTHILL_START, 1.0, absU);
          const terrace = t + (isBanded ? 0.05 : 0.06) * dsin(t * TWO_PI * 3);
          capLift = Math.max(0, terrace) * peak;
        }
        const terraceWave =
          (isBanded ? 0.035 : 0.04) * amp * dcos(uNorm * TWO_PI * 4) * smoothstep(0.25, 0.75, absU);
        rt.rowBaseH[r] = capLift + terraceWave;
        rt.rowStreamA[r] = isBanded
          ? 0.24 * dsin(uNorm * TWO_PI * 1.5 + ctx.builderBandPhase)
          : uNorm;
        rt.rowWinSill[r] = isBanded ? smoothstep(0.92, 1.0, absU) * 12.0 : 0;
      }
    }

    for (let x0 = 0; x0 < w; x0 += maxColsForBlock) {
      const cw = Math.min(maxColsForBlock, w - x0);
      let anyLand = 0;

      for (let col = 0; col < cw; col++) {
        const x = x0 + col;
        const rawSNorm = (x + 0.5) / w;
        const sNorm0 = rawSNorm === 0 ? 0 : floorMod(rawSNorm, 1);

        if (isBanded) {
          const sAbsM = sNorm0 * c;
          const phase = floorMod(sNorm0 * pairs, 1);
          const edgeDist = Math.min(Math.min(phase, 1 - phase), Math.abs(phase - 0.5));
          if (phase >= 0.5) {
            rt.colWin[col] = 1;
            const edgeRib = 1 - smoothstep(0.0, BAND_MULLION_HALF_PHASE, edgeDist);
            const centerDist = Math.abs(phase - 0.75);
            const centerRib = (1 - smoothstep(0.0, 0.012, centerDist)) * 0.65;
            const ribLift =
              Math.max(edgeRib, centerRib) * (MULLION_RIB_HEIGHT_M - WINDOW_DECK_HEIGHT_M);
            rt.colWinBase[col] = WINDOW_DECK_HEIGHT_M + ribLift;
            const onMullion = edgeDist < BAND_MULLION_HALF_PHASE || centerDist < 0.012;
            rt.colWinRgba[col] = onMullion ? MULLION_RGBA_U32 : GLAZE_RGBA_U32;
            rt.colEdgeClass[col] = 0;
            rt.colShoulderT[col] = -1;
          } else {
            anyLand = 1;
            rt.colWin[col] = 0;
            rt.colMacroX[col] = sNorm0 * ctx.builderPeriodS;
            rt.colLx[col] = sAbsM * INV_LOCAL_CELL0;
            rt.colStreamB[col] = (phase - 0.25) * 4.0;
            if (edgeDist < LAND_SHOULDER_PHASE) {
              const shelfT = smoothstep(0.0, LAND_SHOULDER_PHASE, edgeDist);
              rt.colShoulderT[col] = smoothstep(
                BAND_MULLION_HALF_PHASE,
                LAND_SHOULDER_PHASE,
                edgeDist,
              );
              rt.colShoulderShelf[col] = MULLION_RIB_HEIGHT_M + 14.0 * smoothstep(0.0, 0.5, shelfT);
            } else {
              rt.colShoulderT[col] = -1;
            }
            if (edgeDist < BAND_MULLION_HALF_PHASE) {
              rt.colEdgeClass[col] = 1;
            } else if (edgeDist < LAND_SHOULDER_PHASE * 0.65) {
              rt.colEdgeClass[col] = 2;
            } else {
              rt.colEdgeClass[col] = 0;
            }
          }
        } else {
          anyLand = 1;
          rt.colWin[col] = 0;
          rt.colEdgeClass[col] = 0;
          rt.colShoulderT[col] = -1;
          const sWrapM = floorMod(sNorm0 * c, c);
          const sW = sWrapM / c;
          rt.colSNorm[col] = sW;
          rt.colMacroX[col] = sW * ctx.builderPeriodS;
          rt.colLx[col] = sWrapM * INV_LOCAL_CELL0;
          rt.colStreamB[col] = isTopopolis
            ? 0
            : 0.22 * dsin(sW * TWO_PI * 2 + ctx.builderBandPhase);
        }
      }

      rt.exports.evalCylinderOverviewBlock(
        isTopopolis ? 1 : 0,
        isBanded ? 1 : 0,
        cw,
        rh,
        anyLand,
        bOct.firstPeriodX,
        bOct.octaves,
        bOct.gain,
        builderNorm,
        lOct.firstPeriodX,
        safeLocalOct,
        lOct.gain,
        localNorm,
        amp,
        peak,
        macroScale,
        waterBias,
        edge0,
        edge1,
        cutMul,
        cutScale,
        localScale,
        rockAmpMul,
        capRockAmpMul,
        WATER_RGBA_U32,
        ids.sand,
        ids.grass,
        ids.rock,
        ids.snow,
        ids.foundation,
      );

      if (cw === w) {
        const blockCount = cw * rh;
        const dstOff = ry0 * w;
        heights.set(rt.outHeights.subarray(0, blockCount), dstOff);
        albedo.set(rt.outAlbedoBytes.subarray(0, blockCount * 4), dstOff * 4);
      } else {
        const cw4 = cw * 4;
        for (let r = 0; r < rh; r++) {
          const srcHOff = r * cw;
          const dstHOff = (ry0 + r) * w + x0;
          heights.set(rt.outHeights.subarray(srcHOff, srcHOff + cw), dstHOff);
          albedo.set(rt.outAlbedoBytes.subarray(srcHOff * 4, srcHOff * 4 + cw4), dstHOff * 4);
        }
      }
    }
  }

  idleController.touch();
  return {
    ringKey: ctx.ringKey,
    width: w,
    height: h,
    rows: [rowStart, rowEnd],
    albedo,
    heights,
  };
}
