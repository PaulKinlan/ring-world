// Lazy synchronous WebAssembly runtimes for @arcward/worldgen notable features
// (issue #1446; decision 2026-12-09-wat-wasm-for-hot-algorithms).
//
// Both `features-grid-kernel.wasm` (3,543 B) and `features-probe-kernel.wasm` (4,090 B) are
// strictly <= 4,096 bytes so `new WebAssembly.Module` compiles synchronously on main threads,
// Web Workers, and Node without async public APIs. Environments without WebAssembly compilation
// (such as Cloudflare Workers / workerd) fall back transparently to pure TypeScript.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { dcos, dsin } from '@arcward/detmath';
import {
  evalBuilderRowTerms,
  LOCAL_CELL0_M,
  LOCAL_GAIN,
  LOCAL_TILES_PER_CELL0,
  type RingContext,
  TERRAIN_OCTAVES,
} from '../../context/ring-context.ts';
import { evalRimScale } from '../../terrain/layers.ts';
import { FEATURES_GRID_KERNEL_WASM_B64, FEATURES_PROBE_KERNEL_WASM_B64 } from './bytes.ts';

const MAX_SECTOR_COLS = 128;
const MAX_SECTOR_ROWS = 48;
const MAX_SECTOR_CELLS = MAX_SECTOR_COLS * MAX_SECTOR_ROWS;
const MAX_PROVINCE_STYLES = 64;
const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_GAIN = 0.5;
const INV_TILE_BASE = 1 / TILE_BASE_M; // 2^-6, exact
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0; // 2^-6, exact
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M; // 2^-12, exact

// xxHash32 constants matching @arcward/rng & @arcward/noise bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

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

// Total octave amplitude norm matching packages/noise/src/fractal.ts bit-for-bit.
const LOCAL_OCTAVE_NORM = (() => {
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    norm += amp;
    amp *= LOCAL_GAIN;
  }
  return norm;
})();

const DIR8_COS = [1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2, 0, Math.SQRT1_2];
const DIR8_SIN = [0, Math.SQRT1_2, 1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2];

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function fillGradTables(buffer: ArrayBuffer): void {
  const gx = new Float64Array(buffer, 0, 256);
  const gy = new Float64Array(buffer, 2048, 256);
  const gradLen = Math.SQRT2;
  for (let i = 0; i < 256; i++) {
    const a = (i * 2 * Math.PI) / 256;
    gx[i] = dcos(a) * gradLen;
    gy[i] = dsin(a) * gradLen;
  }
}

interface SharedKernelTables {
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly styleTerrace: Float64Array;
  lastRingKey: string | null;
}

function populateRingTables(tables: SharedKernelTables, ctx: RingContext): boolean {
  const styleCount = ctx.provinceStyles.length;
  if (
    styleCount === 0 ||
    styleCount > MAX_PROVINCE_STYLES ||
    ctx.builderOctaves.octaves !== BUILDER_OCTAVE_COUNT ||
    ctx.builderOctaves.gain !== BUILDER_GAIN ||
    ctx.builderOctaves.firstPeriodY !== 0 ||
    ctx.localOctaves.octaves !== TERRAIN_OCTAVES ||
    ctx.localOctaves.gain !== LOCAL_GAIN ||
    ctx.localOctaves.firstPeriodY !== 0
  ) {
    return false;
  }
  if (tables.lastRingKey === ctx.ringKey) return true;
  // Clear before mutating shared linear-memory tables so a mid-loop abort never aliases the old key.
  tables.lastRingKey = null;

  for (let i = 0; i < BUILDER_OCTAVE_COUNT; i++) {
    tables.octH0Builder[i] = octaveStartH0(ctx.builderSeed, i);
  }
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    tables.octH0Fbm[i] = octaveStartH0(ctx.fbmSeed, i);
    tables.octH0Ridged[i] = octaveStartH0(ctx.ridgedSeed, i);
  }
  const styles = ctx.provinceStyles;
  const cdf = ctx.provinceCdf;
  for (let i = 0; i < styleCount; i++) {
    const s = styles[i];
    if (!s) return false;
    tables.provCdf[i] = cdf[i] as number;
    tables.styleAmp[i] = s.heightAmplitudeM;
    tables.styleRidge[i] = s.ridgeWeight;
    tables.styleTerrace[i] = s.terraceStepM;
  }
  tables.lastRingKey = ctx.ringKey;
  return true;
}

interface GridKernelExports {
  mem: WebAssembly.Memory;
  fillSectorBaseHeights(
    nx: number,
    ny: number,
    builderPeriodS: number,
    builderSeaOffset: number,
    provincePeriodS: number,
    provinceSeed: number,
    styleCount: number,
    localPeriodS: number,
    octaveEnd: number,
    localNorm: number,
  ): void;
}

interface GridKernelRuntime extends SharedKernelTables {
  readonly exports: GridKernelExports;
  readonly colSNorm: Float64Array;
  readonly colXB: Float64Array;
  readonly colXL: Float64Array;
  readonly rowUNorm: Float64Array;
  readonly rowYB: Float64Array;
  readonly rowBands: Float64Array;
  readonly rowRimScale: Float64Array;
  readonly rowYL: Float64Array;
  readonly outBaseH: Float64Array;
}

interface ProbeKernelExports {
  mem: WebAssembly.Memory;
  resetCache(): void;
  evalBaseAt(absS: number, u: number, octaveEnd: number): number;
  snapFindBaseCandidate(
    startK: number,
    sSafe: number,
    uSafe: number,
    sLo: number,
    sHi: number,
    uLo: number,
    uHi: number,
    radiusM: number,
  ): number;
  evalVistaEye17(absS: number, u: number, h0: number, detailed: number): number;
  evalStencil8(ps: number, pu: number, spanM: number, octaveEnd: number): void;
}

interface ProbeKernelRuntime extends SharedKernelTables {
  readonly exports: ProbeKernelExports;
  readonly scalarF64: Float64Array;
  readonly scalarI32: Int32Array;
  readonly outF64: Float64Array;
  lastSpecKey: string;
}

let cachedGridBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedProbeBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedGridModule: WebAssembly.Module | null = null;
let cachedProbeModule: WebAssembly.Module | null = null;
let gridRuntime: GridKernelRuntime | null = null;
let probeRuntime: ProbeKernelRuntime | null = null;
let wasmUnavailable = false;
const rowBuilderScratch = { yB: 0, bands: 0 };

/** Returns the raw compiled `features-grid-kernel.wasm` bytes (<= 4,096 B). */
export function getFeaturesGridKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedGridBytes === null) cachedGridBytes = decodeBase64(FEATURES_GRID_KERNEL_WASM_B64);
  return cachedGridBytes;
}

/** Returns the raw compiled `features-probe-kernel.wasm` bytes (<= 4,096 B). */
export function getFeaturesProbeKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedProbeBytes === null) cachedProbeBytes = decodeBase64(FEATURES_PROBE_KERNEL_WASM_B64);
  return cachedProbeBytes;
}

function compileModule(bytes: Uint8Array<ArrayBuffer>): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    return new WebAssembly.Module(bytes);
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function getGridRuntime(): GridKernelRuntime | null {
  if (gridRuntime !== null) return gridRuntime;
  if (wasmUnavailable) return null;
  if (cachedGridModule === null) cachedGridModule = compileModule(getFeaturesGridKernelWasmBytes());
  if (cachedGridModule === null) return null;
  try {
    dsin(0);
    const instance = new WebAssembly.Instance(cachedGridModule, { env: { dsin } });
    const exports = instance.exports as unknown as GridKernelExports;
    const { buffer } = exports.mem;
    fillGradTables(buffer);
    gridRuntime = {
      exports,
      octH0Builder: new Int32Array(buffer, 4096, 4),
      octH0Fbm: new Int32Array(buffer, 4112, 16),
      octH0Ridged: new Int32Array(buffer, 4176, 16),
      provCdf: new Float64Array(buffer, 4240, MAX_PROVINCE_STYLES),
      styleAmp: new Float64Array(buffer, 4752, MAX_PROVINCE_STYLES),
      styleRidge: new Float64Array(buffer, 5264, MAX_PROVINCE_STYLES),
      styleTerrace: new Float64Array(buffer, 5776, MAX_PROVINCE_STYLES),
      colSNorm: new Float64Array(buffer, 6400, MAX_SECTOR_COLS),
      colXB: new Float64Array(buffer, 7424, MAX_SECTOR_COLS),
      colXL: new Float64Array(buffer, 8448, MAX_SECTOR_COLS),
      rowUNorm: new Float64Array(buffer, 9472, MAX_SECTOR_ROWS),
      rowYB: new Float64Array(buffer, 9856, MAX_SECTOR_ROWS),
      rowBands: new Float64Array(buffer, 10240, MAX_SECTOR_ROWS),
      rowRimScale: new Float64Array(buffer, 10624, MAX_SECTOR_ROWS),
      rowYL: new Float64Array(buffer, 11008, MAX_SECTOR_ROWS),
      outBaseH: new Float64Array(buffer, 16384, MAX_SECTOR_CELLS),
      lastRingKey: null,
    };
    return gridRuntime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function getProbeRuntime(): ProbeKernelRuntime | null {
  if (probeRuntime !== null) return probeRuntime;
  if (wasmUnavailable) return null;
  if (cachedProbeModule === null)
    cachedProbeModule = compileModule(getFeaturesProbeKernelWasmBytes());
  if (cachedProbeModule === null) return null;
  try {
    dsin(0);
    dcos(0);
    const instance = new WebAssembly.Instance(cachedProbeModule, { env: { dsin, dcos } });
    const exports = instance.exports as unknown as ProbeKernelExports;
    const { buffer } = exports.mem;
    fillGradTables(buffer);

    new Float64Array(buffer, 6432, 8).set(DIR8_COS);
    new Float64Array(buffer, 6496, 8).set(DIR8_SIN);
    new Float64Array(buffer, 6624, 4).set([120, 480, 1800, 5200]);
    new Float64Array(buffer, 6656, 2).set([140, 620]);
    new Float64Array(buffer, 6672, 3).set([0.25, 0.55, 1.0]);

    probeRuntime = {
      exports,
      octH0Builder: new Int32Array(buffer, 4096, 4),
      octH0Fbm: new Int32Array(buffer, 4112, 16),
      octH0Ridged: new Int32Array(buffer, 4176, 16),
      provCdf: new Float64Array(buffer, 4240, MAX_PROVINCE_STYLES),
      styleAmp: new Float64Array(buffer, 4752, MAX_PROVINCE_STYLES),
      styleRidge: new Float64Array(buffer, 5264, MAX_PROVINCE_STYLES),
      styleTerrace: new Float64Array(buffer, 5776, MAX_PROVINCE_STYLES),
      scalarF64: new Float64Array(buffer, 6288, 14),
      scalarI32: new Int32Array(buffer, 6400, 3),
      outF64: new Float64Array(buffer, 7168, 32),
      lastRingKey: null,
      lastSpecKey: '',
    };
    return probeRuntime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function ensureProbeScalars(rt: ProbeKernelRuntime, ctx: RingContext): boolean {
  const spec = ctx.spec;
  if (
    !Number.isFinite(spec.circumferenceM) ||
    !(spec.circumferenceM > 0) ||
    !Number.isFinite(spec.radiusM) ||
    !(spec.radiusM > 0) ||
    !Number.isFinite(ctx.halfWidthM) ||
    !(ctx.halfWidthM > 0) ||
    !Number.isFinite(ctx.tilesAround0) ||
    !(ctx.tilesAround0 > 0)
  ) {
    return false;
  }
  const tablesFresh = rt.lastRingKey !== ctx.ringKey;
  if (!populateRingTables(rt, ctx)) return false;

  const sf = rt.scalarF64;
  const si = rt.scalarI32;
  // Detect geometry changes too (same seed across modified circumference/width specs in tests).
  const specKey = `${ctx.ringKey}|${spec.circumferenceM}|${spec.widthM}|${spec.radiusM}|${ctx.waterLevelM}`;
  if (tablesFresh || rt.lastSpecKey !== specKey) {
    rt.lastSpecKey = specKey;
    sf[0] = spec.circumferenceM;
    sf[1] = ctx.invTilesAround0;
    sf[2] = ctx.halfWidthM;
    sf[3] = ctx.invHalfWidthM;
    sf[4] = ctx.builderPeriodS;
    sf[5] = ctx.builderSkew;
    sf[6] = ctx.builderBandPhase;
    sf[7] = ctx.builderBandAmp;
    sf[8] = ctx.builderSeaOffset;
    sf[9] = ctx.localPeriodS;
    sf[10] = LOCAL_OCTAVE_NORM;
    sf[11] = ctx.waterLevelM;
    sf[12] = 0.5 / spec.radiusM;
    sf[13] = ctx.tilesAround0;
    si[0] = ctx.provincePeriodS | 0;
    si[1] = hashSeed(ctx.provinceSeed | 0);
    si[2] = ctx.provinceStyles.length | 0;
    rt.exports.resetCache();
  }
  return true;
}

/** Returns true when both synchronous features WAT kernels are active in this runtime. */
export function isFeaturesWasmAvailable(): boolean {
  return getGridRuntime() !== null && getProbeRuntime() !== null;
}

/**
 * Evaluates all `(nx x ny)` sector coarse lattice base heights via `features-grid-kernel.wasm`,
 * matching `evalBaseHeightNormalised` bit-for-bit. Returns `false` if Wasm is unavailable.
 */
export function fillSectorBaseHeightsWasm(
  ctx: RingContext,
  xs: Float64Array,
  ys: Float64Array,
  nx: number,
  ny: number,
  octaveEnd: number,
  outHeights: Float64Array,
): boolean {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !(xs instanceof Float64Array) ||
    !(ys instanceof Float64Array) ||
    !(outHeights instanceof Float64Array) ||
    !Number.isInteger(nx) ||
    !Number.isInteger(ny) ||
    nx < 1 ||
    ny < 1 ||
    nx > MAX_SECTOR_COLS ||
    ny > MAX_SECTOR_ROWS ||
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES ||
    xs.length < nx ||
    ys.length < ny ||
    outHeights.length < nx * ny
  ) {
    return false;
  }
  const C = ctx.spec.circumferenceM;
  const tilesAround0 = ctx.tilesAround0;
  const invHalfW = ctx.invHalfWidthM;
  if (
    !Number.isFinite(C) ||
    !(C > 0) ||
    !Number.isFinite(tilesAround0) ||
    !(tilesAround0 > 0) ||
    !Number.isFinite(invHalfW)
  ) {
    return false;
  }
  const rt = getGridRuntime();
  if (rt === null || !populateRingTables(rt, ctx)) return false;

  const invTilesAround0 = ctx.invTilesAround0;
  const builderPeriodS = ctx.builderPeriodS;
  const localPeriodS = ctx.localPeriodS;
  const colSNorm = rt.colSNorm;
  const colXB = rt.colXB;
  const colXL = rt.colXL;

  for (let ix = 0; ix < nx; ix++) {
    const absS = xs[ix] as number;
    if (!Number.isFinite(absS)) return false;
    const wrapped = absS >= 0 && absS < C ? absS : floorMod(absS, C);
    let ts0 = Math.floor(wrapped * INV_TILE_BASE);
    let s = wrapped - ts0 * TILE_BASE_M;
    if (s >= TILE_BASE_M) {
      s = 0;
      ts0 += 1;
    } else if (s < 0) {
      s = 0;
    }
    if (ts0 < 0 || ts0 >= tilesAround0) {
      ts0 = floorMod(ts0, tilesAround0);
    }
    const tilePosS = ts0 + s * INV_TILE_BASE;
    let sNorm = tilePosS * invTilesAround0;
    if (sNorm >= 1) sNorm = 0;
    colSNorm[ix] = sNorm;
    colXB[ix] = sNorm * builderPeriodS;
    let xL = tilePosS * INV_LOCAL_TILES;
    if (xL >= localPeriodS) xL = 0;
    colXL[ix] = xL;
  }

  const builderSkew = ctx.builderSkew;
  const builderBandPhase = ctx.builderBandPhase;
  const builderBandAmp = ctx.builderBandAmp;
  const rowUNorm = rt.rowUNorm;
  const rowYB = rt.rowYB;
  const rowBands = rt.rowBands;
  const rowRimScale = rt.rowRimScale;
  const rowYL = rt.rowYL;

  for (let iy = 0; iy < ny; iy++) {
    const u = ys[iy] as number;
    if (!Number.isFinite(u)) return false;
    const uNorm = u * invHalfW;
    rowUNorm[iy] = uNorm;
    evalBuilderRowTerms(builderSkew, builderBandPhase, builderBandAmp, uNorm, rowBuilderScratch);
    rowYB[iy] = rowBuilderScratch.yB;
    rowBands[iy] = rowBuilderScratch.bands;
    rowRimScale[iy] = evalRimScale(uNorm < 0 ? -uNorm : uNorm);
    rowYL[iy] = u * INV_LOCAL_CELL0;
  }

  try {
    rt.exports.fillSectorBaseHeights(
      nx,
      ny,
      builderPeriodS,
      ctx.builderSeaOffset,
      ctx.provincePeriodS,
      ctx.provinceSeed | 0,
      ctx.provinceStyles.length,
      localPeriodS,
      octaveEnd,
      LOCAL_OCTAVE_NORM,
    );
  } catch {
    return false;
  }
  const count = nx * ny;
  outHeights.set(rt.outBaseH.subarray(0, count));
  return true;
}

/**
 * Evaluates `baseHeightAtAbs(ctx, absS, u, octaveEnd)` synchronously via `features-probe-kernel.wasm`,
 * or returns `null` if unavailable.
 */
export function evalBaseHeightAbsWasm(
  ctx: RingContext,
  absS: number,
  u: number,
  octaveEnd: number,
): number | null {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES
  ) {
    return null;
  }
  const rt = getProbeRuntime();
  if (rt === null || !ensureProbeScalars(rt, ctx)) return null;
  const C = ctx.spec.circumferenceM;
  const safeAbsS = absS < -C || absS >= 2 * C ? floorMod(absS, C) : absS;
  try {
    return rt.exports.evalBaseAt(safeAbsS, u, octaveEnd);
  } catch {
    return null;
  }
}

/**
 * Evaluates `evalVistaEye17(ctx, absS, u, h0, detailed)` in one WASM call, or returns `null`.
 */
export function evalVistaEye17Wasm(
  ctx: RingContext,
  absS: number,
  u: number,
  h0: number,
  detailed: boolean,
): number | null {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h0)
  ) {
    return null;
  }
  const rt = getProbeRuntime();
  if (rt === null || !ensureProbeScalars(rt, ctx)) return null;
  const C = ctx.spec.circumferenceM;
  const safeAbsS = absS < -C || absS >= 2 * C ? floorMod(absS, C) : absS;
  try {
    return rt.exports.evalVistaEye17(safeAbsS, u, h0, detailed ? 1 : 0);
  } catch {
    return null;
  }
}

/**
 * Evaluates 8-neighbour stencil `(hE, hW, hN, hS, hNE, hNW, hSE, hSW)` in one WASM call into
 * `outHeights[0..7]`. Returns `false` if unavailable.
 */
export function evalStencil8Wasm(
  ctx: RingContext,
  ps: number,
  pu: number,
  spanM: number,
  octaveEnd: number,
  outHeights: Float64Array,
): boolean {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !(outHeights instanceof Float64Array) ||
    !Number.isFinite(ps) ||
    !Number.isFinite(pu) ||
    !Number.isFinite(spanM) ||
    !Number.isInteger(octaveEnd) ||
    octaveEnd < 0 ||
    octaveEnd > TERRAIN_OCTAVES ||
    outHeights.length < 8
  ) {
    return false;
  }
  const rt = getProbeRuntime();
  if (rt === null || !ensureProbeScalars(rt, ctx)) return false;
  const C = ctx.spec.circumferenceM;
  const safePs = ps < -C || ps >= 2 * C ? floorMod(ps, C) : ps;
  try {
    rt.exports.evalStencil8(safePs, pu, spanM, octaveEnd);
  } catch {
    return false;
  }
  outHeights.set(rt.outF64.subarray(0, 8));
  return true;
}

/**
 * Scans `snapToStandableNear` candidate indices `[startK..24]` via `isBaseWalkableAbs` inside WASM,
 * writing the first passing `(cs, cu)` to `outCoords[0..1]` and returning its index `k` (`-1` if
 * none pass, `null` if WASM is unavailable).
 */
export function snapFindBaseCandidateWasm(
  ctx: RingContext,
  startK: number,
  sSafe: number,
  uSafe: number,
  sLo: number,
  sHi: number,
  uLo: number,
  uHi: number,
  radiusM: number,
  outCoords: Float64Array,
): number | null {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !(outCoords instanceof Float64Array) ||
    !Number.isInteger(startK) ||
    startK < 0 ||
    startK > 24 ||
    !Number.isFinite(sSafe) ||
    !Number.isFinite(uSafe) ||
    !Number.isFinite(sLo) ||
    !Number.isFinite(sHi) ||
    !Number.isFinite(uLo) ||
    !Number.isFinite(uHi) ||
    !Number.isFinite(radiusM) ||
    outCoords.length < 2
  ) {
    return null;
  }
  const rt = getProbeRuntime();
  if (rt === null || !ensureProbeScalars(rt, ctx)) return null;
  let k: number;
  try {
    k = rt.exports.snapFindBaseCandidate(startK, sSafe, uSafe, sLo, sHi, uLo, uHi, radiusM);
  } catch {
    return null;
  }
  if (k >= 0) {
    outCoords[0] = rt.outF64[0] as number;
    outCoords[1] = rt.outF64[1] as number;
  }
  return k;
}
