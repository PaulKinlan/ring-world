// Lazy synchronous WebAssembly runtime for @arcward/worldgen 3D cave SDF evaluation
// (issue #1387).
//
// `caves-kernel.wasm` is strictly <= 4,096 bytes with zero external imports so
// `new WebAssembly.Module` compiles synchronously on browser main threads, Web Workers,
// and Node. Environments that disallow dynamic Wasm compilation (e.g. Cloudflare Workers)
// fall back transparently to the pure-TypeScript path in `sdf.ts`.
import type { EntranceHit } from '../entrances.ts';
import type { CaveContext, CaveKind, CaveSample, CaveTheme } from '../types.ts';
import { CAVES_KERNEL_WASM_B64 } from './bytes.ts';

const MEM_BASE_OUTPUT = 4096;
const MAX_WASM_OUTPUT_BYTES = 16 * 1024 * 1024;
/**
 * Largest |u| / |h| (metres) handed to the kernel. `caves-kernel.wat` floors `u / 16..128`
 * and `h / >= 7` into `i32.trunc_f64_s`, which traps (RuntimeError) outside int32 and on NaN,
 * and the lattice x-indices go through `i64.trunc_f64_u`, which traps below 0. At 2^32 m
 * every such operand stays below 2^30; beyond it (or on NaN) we skip the kernel and let the
 * bit-identical TypeScript reference in `sdf.ts` answer instead of relying on trap unwinding.
 */
const WASM_SAFE_ABS_M = 4_294_967_296;
/** Lattice x-indices must be exact non-negative integers for `i64.trunc_f64_u`. */
const WASM_SAFE_MAX_IX = Number.MAX_SAFE_INTEGER;

const KIND_BY_ID: readonly CaveKind[] = [
  'none',
  'tunnel',
  'cavern',
  'sinkhole',
  'undercroft',
  'starwell',
];

const THEME_BY_ID: readonly CaveTheme[] = [
  'root-hall',
  'ember-tube',
  'ice-hollow',
  'sea-cave',
  'slot-cave',
  'undercroft',
];

function themeToId(theme: CaveTheme): number {
  switch (theme) {
    case 'root-hall':
      return 0;
    case 'ember-tube':
      return 1;
    case 'ice-hollow':
      return 2;
    case 'sea-cave':
      return 3;
    case 'slot-cave':
      return 4;
    case 'undercroft':
      return 5;
    default:
      // Unknown theme (degenerate profile) maps to root-hall instead of storing `undefined`.
      return 0;
  }
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface CavesKernelExports {
  mem: WebAssembly.Memory;
  evalCaveSample(h: number, surfaceH: number, foundationH: number): number;
  evalCaveColumnDensities(
    hStart: number,
    count: number,
    surfaceH: number,
    foundationH: number,
    outPtr: number,
  ): void;
}

interface CavesKernelRuntime {
  readonly exports: CavesKernelExports;
  buffer: ArrayBuffer;
  i32: Int32Array;
  f64: Float64Array;
  syncedEpoch: number;
  hasProvince: boolean;
  /** True when the synced column header keeps every kernel trunc operand in range. */
  columnSafe: boolean;
}

function bindRuntime(exports: CavesKernelExports): CavesKernelRuntime {
  const { buffer } = exports.mem;
  return {
    exports,
    buffer,
    i32: new Int32Array(buffer),
    f64: new Float64Array(buffer),
    syncedEpoch: -1,
    hasProvince: false,
    columnSafe: false,
  };
}

function refreshViewsIfGrown(rt: CavesKernelRuntime): boolean {
  try {
    const { buffer } = rt.exports.mem;
    if (rt.buffer === buffer) return true;
    rt.buffer = buffer;
    rt.i32 = new Int32Array(buffer);
    rt.f64 = new Float64Array(buffer);
    return true;
  } catch {
    return false;
  }
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: CavesKernelRuntime | null = null;
let wasmUnavailable = false;

/** Returns the raw compiled `caves-kernel.wasm` bytes (<= 4,096 bytes). */
export function getCavesKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(CAVES_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getCavesKernelWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getCavesKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Installs a pre-compiled caves kernel module transferred across workers. */
export function seedCavesKernelWasmModule(mod: WebAssembly.Module): void {
  if (cachedModule === null && mod instanceof WebAssembly.Module) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

function getRuntime(): CavesKernelRuntime | null {
  if (runtime !== null) return runtime;
  if (wasmUnavailable) return null;
  const mod = getCavesKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as CavesKernelExports;
    runtime = bindRuntime(exports);
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous WAT caves kernel is available in this runtime. */
export function isCavesWasmAvailable(): boolean {
  return getRuntime() !== null;
}

/** Reusable mutable column state shared zero-allocation from `sdf.ts` into Wasm linear memory. */
export interface MutableCaveColumnHeader {
  colEpoch: number;
  waterLevelM: number;
  halfWidthM: number;
  u: number;
  distS: number;
  distU: number;
  cctx: CaveContext | null;
  tunIx: number;
  tunFx: number;
  tunIy: number;
  tunFy: number;
  cavIx: number;
  cavFx: number;
  cavIy: number;
  cavFy: number;
  modIx: number;
  modFx: number;
  modIy: number;
  modFy: number;
  ent: EntranceHit | null;
  hasProvince: boolean;
  tunnelGain: number;
  cavernGain: number;
  vertStretch: number;
  theme: CaveTheme;
}

function isLatticeIndexSafe(ix: number): boolean {
  return ix >= 0 && ix <= WASM_SAFE_MAX_IX;
}

function isAbsWasmSafe(v: number): boolean {
  // Written as a range test so NaN fails it too.
  return v >= -WASM_SAFE_ABS_M && v <= WASM_SAFE_ABS_M;
}

/** Column header operands that reach `i64.trunc_f64_u` / `i32.trunc_f64_s` in the kernel. */
function isColumnWasmSafe(col: MutableCaveColumnHeader): boolean {
  return (
    isAbsWasmSafe(col.u) &&
    isLatticeIndexSafe(col.tunIx) &&
    isLatticeIndexSafe(col.cavIx) &&
    isLatticeIndexSafe(col.modIx) &&
    isAbsWasmSafe(col.tunIy) &&
    isAbsWasmSafe(col.cavIy) &&
    isAbsWasmSafe(col.modIy)
  );
}

function syncColumnIfNeeded(rt: CavesKernelRuntime, col: MutableCaveColumnHeader): void {
  if (rt.syncedEpoch === col.colEpoch || col.cctx === null) return;
  rt.columnSafe = isColumnWasmSafe(col);
  const { i32, f64 } = rt;
  const { cctx } = col;

  f64[32 >> 3] = col.waterLevelM;
  f64[40 >> 3] = col.halfWidthM;
  f64[48 >> 3] = col.u;
  f64[56 >> 3] = col.u < 0 ? -col.u : col.u;
  f64[64 >> 3] = col.distS;
  f64[72 >> 3] = col.distU;

  // Cavern grid + reset Z-plane cache.
  f64[80 >> 3] = col.cavIx;
  f64[88 >> 3] = col.cavFx;
  f64[96 >> 3] = col.cavIy;
  f64[104 >> 3] = col.cavFy;
  f64[112 >> 3] = cctx.cavernPeriodS;
  i32[120 >> 2] = cctx.cavernSeed;
  i32[128 >> 2] = 0;

  // Tunnel grid + reset A/B Z-plane caches.
  f64[160 >> 3] = col.tunIx;
  f64[168 >> 3] = col.tunFx;
  f64[176 >> 3] = col.tunIy;
  f64[184 >> 3] = col.tunFy;
  f64[192 >> 3] = cctx.tunnelPeriodS;
  i32[200 >> 2] = cctx.tunnelSeedA;
  i32[204 >> 2] = cctx.tunnelSeedB;
  i32[208 >> 2] = 0;
  i32[240 >> 2] = 0;

  // Mod grid + reset Z-plane cache.
  f64[288 >> 3] = col.modIx;
  f64[296 >> 3] = col.modFx;
  f64[304 >> 3] = col.modIy;
  f64[312 >> 3] = col.modFy;
  f64[320 >> 3] = cctx.modPeriodS;
  i32[328 >> 2] = cctx.modSeed;
  i32[336 >> 2] = 0;

  const hit = col.ent;
  if (hit !== null) {
    const e = hit.entrance;
    i32[368 >> 2] = 1;
    i32[372 >> 2] = e.kind === 'starwell' ? 1 : 0;
    i32[376 >> 2] = themeToId(e.theme);
    f64[384 >> 3] = e.radiusM;
    f64[392 >> 3] = e.topHM;
    f64[400 >> 3] = e.bottomHM;
    f64[408 >> 3] = e.depthM;
    f64[416 >> 3] = hit.distHoriz;
  } else {
    i32[368 >> 2] = 0;
  }

  i32[432 >> 2] = 0;
  rt.syncedEpoch = col.colEpoch;
  rt.hasProvince = false;
}

function syncProvince(rt: CavesKernelRuntime, col: MutableCaveColumnHeader): void {
  const { i32, f64 } = rt;
  i32[432 >> 2] = 1;
  i32[436 >> 2] = themeToId(col.theme);
  f64[440 >> 3] = col.tunnelGain;
  f64[448 >> 3] = col.cavernGain;
  f64[456 >> 3] = col.vertStretch;
  rt.hasProvince = true;
}

/**
 * Evaluates a single cave sample inside WebAssembly with zero heap allocations,
 * returning `false` if Wasm is unavailable.
 */
export function caveSampleIntoWasm(
  col: MutableCaveColumnHeader,
  h: number,
  surfaceH: number,
  foundationH: number,
  ensureProvince: () => void,
  out: CaveSample,
): boolean {
  // Missing header/output, NaN/Infinity, or trap-range heights: let the TS reference answer.
  if (
    !col ||
    col.cctx === null ||
    !out ||
    !isAbsWasmSafe(h) ||
    !Number.isFinite(surfaceH) ||
    !Number.isFinite(foundationH)
  ) {
    return false;
  }
  const rt = getRuntime();
  if (rt === null || !refreshViewsIfGrown(rt)) return false;

  syncColumnIfNeeded(rt, col);
  if (!rt.columnSafe) return false;
  if (!rt.hasProvince && col.hasProvince) {
    syncProvince(rt, col);
  }

  let carveM: number;
  try {
    carveM = rt.exports.evalCaveSample(h, surfaceH, foundationH);
    if (carveM < 0) {
      ensureProvince();
      syncProvince(rt, col);
      carveM = rt.exports.evalCaveSample(h, surfaceH, foundationH);
    }
  } catch {
    return false;
  }

  if (carveM > 0) {
    const { i32, f64 } = rt;
    out.carveM = carveM;
    out.kind = KIND_BY_ID[i32[0] as number] ?? 'none';
    out.theme = THEME_BY_ID[i32[1] as number] ?? 'root-hall';
    out.flooded = i32[2] !== 0;
    out.skylightFactor = f64[2] as number;
  } else {
    out.carveM = 0;
    out.kind = 'none';
    out.theme = 'root-hall';
    out.skylightFactor = 0;
    out.flooded = false;
  }
  return true;
}

/**
 * Evaluates a contiguous vertical column of `count` voxels starting at `hStart` in one
 * WebAssembly call, storing clamped densities matching `caveSampleInto` + `applyCavesToDensity`.
 */
export function evalCaveColumnDensitiesWasm(
  col: MutableCaveColumnHeader,
  hStart: number,
  count: number,
  surfaceH: number,
  foundationH: number,
  ensureProvince: () => void,
  outDensity: Float64Array,
  outOffset: number,
): boolean {
  if (
    !(outDensity instanceof Float64Array) ||
    !Number.isSafeInteger(count) ||
    count <= 0 ||
    !Number.isSafeInteger(outOffset) ||
    outOffset < 0 ||
    outOffset + count > outDensity.length
  ) {
    return false;
  }
  // Missing header, NaN/Infinity, or trap-range heights at either end of the column.
  if (
    !col ||
    col.cctx === null ||
    !isAbsWasmSafe(hStart) ||
    !isAbsWasmSafe(hStart + (count - 1)) ||
    !Number.isFinite(surfaceH) ||
    !Number.isFinite(foundationH)
  ) {
    return false;
  }
  const rt = getRuntime();
  if (rt === null || !refreshViewsIfGrown(rt)) return false;

  const neededBytes = MEM_BASE_OUTPUT + count * 8;
  if (!Number.isSafeInteger(neededBytes) || neededBytes > MAX_WASM_OUTPUT_BYTES) {
    return false;
  }
  if (neededBytes > rt.buffer.byteLength) {
    const pagesNeeded = Math.ceil((neededBytes - rt.buffer.byteLength) / 65_536);
    try {
      rt.exports.mem.grow(pagesNeeded);
    } catch {
      return false;
    }
    if (!refreshViewsIfGrown(rt)) return false;
  }

  syncColumnIfNeeded(rt, col);
  if (!rt.columnSafe) return false;
  if (!rt.hasProvince) {
    if (!col.hasProvince) ensureProvince();
    syncProvince(rt, col);
  }

  try {
    rt.exports.evalCaveColumnDensities(hStart, count, surfaceH, foundationH, MEM_BASE_OUTPUT);
  } catch {
    return false;
  }
  const startWord = MEM_BASE_OUTPUT >>> 3;
  const f64 = rt.f64;
  if (count <= 64) {
    for (let i = 0; i < count; i++) {
      outDensity[outOffset + i] = f64[startWord + i] as number;
    }
  } else {
    outDensity.set(f64.subarray(startWord, startWord + count), outOffset);
  }
  return true;
}
