// Lazy synchronous WebAssembly runtime for @arcward/worldgen ecology grid & stepping
// (issues #1339, #736).
//
// Both `ecology-step-kernel.wasm` (<= 4,096 B) and `ecology-kernel.wasm` (2,140 B <= 4,096 B)
// ship with zero external imports so `new WebAssembly.Module` compiles synchronously on browser
// main threads, Web Workers, and Node. Environments that disallow dynamic Wasm compilation
// (e.g. Cloudflare Workers) fall back transparently to pure TypeScript.
import { ECOLOGY_MAX_SPECIES } from '../layout.ts';
import { ECOLOGY_KERNEL_WASM_B64, ECOLOGY_STEP_KERNEL_WASM_B64 } from './bytes.ts';

const MEM_BASE_DYNAMIC = 4096;
const MAX_WASM_BYTES = 32 * 1024 * 1024;
const MAX_WASM_LINKS = 256;
const TARGET_BAND_CELLS = 2048;

// Fixed header byte offsets inside linear memory [0, 4096).
const OFF_ROLE_IDS = 0;
const OFF_OPT_TEMP = 64;
const OFF_INV_TOL = 128;
const OFF_CARRYING = 192;
const OFF_MIG_RATE = 256;
const OFF_EFF_GROWTH = 320;
const OFF_BASE_MORT = 384;
const OFF_LINK_CONS = 1024;
const OFF_LINK_RES = 1280;
const OFF_LINK_INTAKE = 1536;
const OFF_LINK_EFF = 2048;

const FLAG_TEMP_SHIFT = 1;
const FLAG_WET_SHIFT = 2;
const FLAG_RUN_BIOLOGY = 4;
const FLAG_GROWTH_ACTIVE = 8;
const FLAG_INTAKE_ACTIVE = 16;
const FLAG_MORTALITY_ACTIVE = 32;
const FLAG_HAS_RECYCLERS = 64;

// Comfortably bounds |tC - optT| + margin inside signed i32 while matching TS saturation.
const SEASON_TEMP_SATURATE = 1_000_000_000;

// Pure-JS base64 LUT decode (no host `atob` dependency so bare Workers / sandboxes work identically).
const B64_LUT = new Uint8Array(128);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

export function decodeBase64NoAtob(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  let pad = 0;
  if (len > 0 && b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const outLen = ((len * 3) >> 2) - pad;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let outPos = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i) & 127] ?? 0;
    const b = B64_LUT[b64.charCodeAt(i + 1) & 127] ?? 0;
    const c = B64_LUT[b64.charCodeAt(i + 2) & 127] ?? 0;
    const d = B64_LUT[b64.charCodeAt(i + 3) & 127] ?? 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (outPos < outLen) out[outPos++] = (triple >>> 16) & 0xff;
    if (outPos < outLen) out[outPos++] = (triple >>> 8) & 0xff;
    if (outPos < outLen) out[outPos++] = triple & 0xff;
  }
  return out;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  return decodeBase64NoAtob(b64);
}

interface EcologyKernelExports {
  mem: WebAssembly.Memory;
  stepEcologyBand(
    bCols: number,
    rows: number,
    spCount: number,
    linkCount: number,
    curPtr: number,
    suitPtr: number,
    tempPtr: number,
    nextPtr: number,
    dmgPtr: number,
    colSuitPtr: number,
    seasonTempDelta: number,
    wetBlend: number,
    damageRecovery: number,
    flags: number,
  ): void;
}

interface EcologyKernelRuntime {
  readonly exports: EcologyKernelExports;
  buffer: ArrayBuffer;
  u16: Uint16Array;
  i16: Int16Array;
  roleIds: Uint8Array;
  optTemp: Int16Array;
  invTol: Uint16Array;
  carrying: Uint16Array;
  migRate: Uint16Array;
  effGrowth: Uint16Array;
  baseMort: Uint16Array;
  linkCons: Uint8Array;
  linkRes: Uint8Array;
  linkIntake: Uint16Array;
  linkEff: Uint16Array;
}

/** Structural view of `EcologyGrid` fields consumed by the Wasm ecology kernel. */
export interface EcologyWasmGridView {
  readonly layout: {
    readonly cols: number;
    readonly rows: number;
    readonly speciesCount: number;
  };
  readonly current: Uint16Array;
  readonly next: Uint16Array;
  readonly suitabilityQ16: Uint16Array;
  readonly baseTempC: Int16Array;
  readonly damageQ16: Uint16Array;
  readonly optTempTenths: Int16Array;
  readonly invTempTolQ16: Uint16Array;
  readonly foodWeb: {
    readonly roleIds: Uint8Array;
    readonly carryingScaleQ16: Uint16Array;
    readonly linkConsumer: Uint8Array;
    readonly linkResource: Uint8Array;
    readonly linkEfficiencyQ16: Uint16Array;
  };
}

function bindViews(exports: EcologyKernelExports): EcologyKernelRuntime {
  const { buffer } = exports.mem;
  return {
    exports,
    buffer,
    u16: new Uint16Array(buffer),
    i16: new Int16Array(buffer),
    roleIds: new Uint8Array(buffer, OFF_ROLE_IDS, ECOLOGY_MAX_SPECIES),
    optTemp: new Int16Array(buffer, OFF_OPT_TEMP, ECOLOGY_MAX_SPECIES),
    invTol: new Uint16Array(buffer, OFF_INV_TOL, ECOLOGY_MAX_SPECIES),
    carrying: new Uint16Array(buffer, OFF_CARRYING, ECOLOGY_MAX_SPECIES),
    migRate: new Uint16Array(buffer, OFF_MIG_RATE, ECOLOGY_MAX_SPECIES),
    effGrowth: new Uint16Array(buffer, OFF_EFF_GROWTH, ECOLOGY_MAX_SPECIES),
    baseMort: new Uint16Array(buffer, OFF_BASE_MORT, ECOLOGY_MAX_SPECIES),
    linkCons: new Uint8Array(buffer, OFF_LINK_CONS, MAX_WASM_LINKS),
    linkRes: new Uint8Array(buffer, OFF_LINK_RES, MAX_WASM_LINKS),
    linkIntake: new Uint16Array(buffer, OFF_LINK_INTAKE, MAX_WASM_LINKS),
    linkEff: new Uint16Array(buffer, OFF_LINK_EFF, MAX_WASM_LINKS),
  };
}

function refreshViewsIfGrown(rt: EcologyKernelRuntime): boolean {
  try {
    const { buffer } = rt.exports.mem;
    if (rt.buffer === buffer) return true;
    const fresh = bindViews(rt.exports);
    rt.buffer = fresh.buffer;
    rt.u16 = fresh.u16;
    rt.i16 = fresh.i16;
    rt.roleIds = fresh.roleIds;
    rt.optTemp = fresh.optTemp;
    rt.invTol = fresh.invTol;
    rt.carrying = fresh.carrying;
    rt.migRate = fresh.migRate;
    rt.effGrowth = fresh.effGrowth;
    rt.baseMort = fresh.baseMort;
    rt.linkCons = fresh.linkCons;
    rt.linkRes = fresh.linkRes;
    rt.linkIntake = fresh.linkIntake;
    rt.linkEff = fresh.linkEff;
    return true;
  } catch {
    return false;
  }
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: EcologyKernelRuntime | null = null;
let wasmUnavailable = false;

/** Returns the raw compiled `ecology-step-kernel.wasm` bytes (<= 4,096 bytes). */
export function getEcologyKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(ECOLOGY_STEP_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WebAssembly module, or returns null if unavailable. */
export function getEcologyKernelWasmModule(): WebAssembly.Module | null {
  if (wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getEcologyKernelWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Installs a pre-compiled ecology kernel module transferred across workers. */
export function seedEcologyKernelWasmModule(mod: WebAssembly.Module): void {
  if (cachedModule === null && mod instanceof WebAssembly.Module) {
    cachedModule = mod;
    wasmUnavailable = false;
  }
}

function getRuntime(): EcologyKernelRuntime | null {
  if (runtime !== null) return runtime;
  if (wasmUnavailable) return null;
  const mod = getEcologyKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as EcologyKernelExports;
    runtime = bindViews(exports);
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Returns true when the synchronous WAT ecology kernel is available in this runtime. */
export function isEcologyWasmAvailable(): boolean {
  return getRuntime() !== null;
}

function align8(n: number): number {
  return (n + 7) & ~7;
}

function clampSeasonDeltaI32(delta: number): number {
  if (delta > SEASON_TEMP_SATURATE) return SEASON_TEMP_SATURATE;
  if (delta < -SEASON_TEMP_SATURATE) return -SEASON_TEMP_SATURATE;
  return delta | 0;
}

/**
 * Advances columns `[startCol, startCol + colCount)` inside the WebAssembly ecology kernel
 * with zero JS heap allocations, matching pure-TS `stepEcologyColsTs` bit-for-bit.
 * Returns `false` if Wasm is unavailable or inputs exceed kernel fixed table bounds.
 */
export function stepEcologyColsWasm(
  grid: EcologyWasmGridView,
  startCol: number,
  colCount: number,
  effMigRate: Uint16Array,
  effGrowth: Uint16Array,
  effBaseMort: Uint16Array,
  effLinkIntake: Uint16Array,
  seasonTempDelta: number,
  wetBlend: number,
  hasTempShift: boolean,
  hasWetShift: boolean,
  runBiology: boolean,
  growthActive: boolean,
  intakeActive: boolean,
  mortalityActive: boolean,
  hasRecyclers: boolean,
  damageRecovery: number,
): boolean {
  const { cols, rows, speciesCount } = grid.layout;
  const fw = grid.foodWeb;
  const linkCons = fw.linkConsumer;
  const linkCount = linkCons.length;
  if (
    !Number.isSafeInteger(cols) ||
    cols <= 0 ||
    !Number.isSafeInteger(rows) ||
    rows <= 0 ||
    !Number.isSafeInteger(startCol) ||
    !Number.isSafeInteger(colCount) ||
    startCol < 0 ||
    colCount <= 0 ||
    startCol + colCount > cols ||
    !Number.isSafeInteger(speciesCount) ||
    speciesCount <= 0 ||
    speciesCount > ECOLOGY_MAX_SPECIES ||
    linkCount > MAX_WASM_LINKS
  ) {
    return false;
  }

  const totalCells = cols * rows;
  const totalSlots = totalCells * speciesCount;
  if (
    !Number.isSafeInteger(totalSlots) ||
    grid.current.length < totalSlots ||
    grid.next.length < totalSlots ||
    grid.suitabilityQ16.length < totalSlots ||
    grid.baseTempC.length < totalCells ||
    grid.damageQ16.length < totalCells ||
    grid.optTempTenths.length < speciesCount ||
    grid.invTempTolQ16.length < speciesCount ||
    fw.roleIds.length < speciesCount ||
    fw.carryingScaleQ16.length < speciesCount ||
    effMigRate.length < speciesCount ||
    effGrowth.length < speciesCount ||
    effBaseMort.length < speciesCount ||
    (intakeActive &&
      linkCount > 0 &&
      (fw.linkResource.length < linkCount ||
        effLinkIntake.length < linkCount ||
        fw.linkEfficiencyQ16.length < linkCount))
  ) {
    return false;
  }

  const rt = getRuntime();
  if (rt === null || !refreshViewsIfGrown(rt)) return false;

  const maxBandCols = Math.min(colCount, Math.max(1, Math.floor(TARGET_BAND_CELLS / rows)));
  const colSpStride = rows * speciesCount;
  const maxHaloCols = maxBandCols + 2;

  const estBytes =
    MEM_BASE_DYNAMIC +
    maxHaloCols * colSpStride * 4 +
    (hasTempShift ? maxHaloCols * rows * 2 : 0) +
    maxBandCols * colSpStride * 2 +
    (runBiology ? maxBandCols * rows * 2 : 0) +
    (hasTempShift || hasWetShift ? 3 * colSpStride * 2 : 0) +
    64;
  if (!Number.isSafeInteger(estBytes) || estBytes > MAX_WASM_BYTES) {
    return false;
  }

  const curPtr = MEM_BASE_DYNAMIC;
  const suitPtr = align8(curPtr + maxHaloCols * colSpStride * 2);
  const tempPtr = align8(suitPtr + maxHaloCols * colSpStride * 2);
  const nextPtr = align8(tempPtr + (hasTempShift ? maxHaloCols * rows * 2 : 0));
  const dmgPtr = align8(nextPtr + maxBandCols * colSpStride * 2);
  const colSuitPtr = align8(dmgPtr + (runBiology ? maxBandCols * rows * 2 : 0));
  const totalBytes = colSuitPtr + (hasTempShift || hasWetShift ? 3 * colSpStride * 2 : 0);
  if (totalBytes > MAX_WASM_BYTES) return false;

  if (totalBytes > rt.buffer.byteLength) {
    const pagesNeeded = Math.ceil((totalBytes - rt.buffer.byteLength) / 65_536);
    try {
      rt.exports.mem.grow(pagesNeeded);
    } catch {
      return false;
    }
    if (!refreshViewsIfGrown(rt)) return false;
  }

  // Upload per-step hoisted species & trophic-link tables into [0, 4096).
  rt.roleIds.set(fw.roleIds.subarray(0, speciesCount));
  rt.optTemp.set(grid.optTempTenths.subarray(0, speciesCount));
  rt.invTol.set(grid.invTempTolQ16.subarray(0, speciesCount));
  rt.carrying.set(fw.carryingScaleQ16.subarray(0, speciesCount));
  rt.migRate.set(effMigRate.subarray(0, speciesCount));
  rt.effGrowth.set(effGrowth.subarray(0, speciesCount));
  rt.baseMort.set(effBaseMort.subarray(0, speciesCount));
  if (intakeActive && linkCount > 0) {
    rt.linkCons.set(linkCons.subarray(0, linkCount));
    rt.linkRes.set(fw.linkResource.subarray(0, linkCount));
    rt.linkIntake.set(effLinkIntake.subarray(0, linkCount));
    rt.linkEff.set(fw.linkEfficiencyQ16.subarray(0, linkCount));
  }

  const flags =
    (hasTempShift ? FLAG_TEMP_SHIFT : 0) |
    (hasWetShift ? FLAG_WET_SHIFT : 0) |
    (runBiology ? FLAG_RUN_BIOLOGY : 0) |
    (growthActive ? FLAG_GROWTH_ACTIVE : 0) |
    (intakeActive ? FLAG_INTAKE_ACTIVE : 0) |
    (mortalityActive ? FLAG_MORTALITY_ACTIVE : 0) |
    (hasRecyclers ? FLAG_HAS_RECYCLERS : 0);

  const clampedDelta = hasTempShift ? clampSeasonDeltaI32(seasonTempDelta) : 0;
  const copyOutDmg = runBiology && damageRecovery > 0;
  const u16 = rt.u16;
  const i16 = rt.i16;
  const curWord = curPtr >>> 1;
  const suitWord = suitPtr >>> 1;
  const tempWord = tempPtr >>> 1;
  const nextWord = nextPtr >>> 1;
  const dmgWord = dmgPtr >>> 1;

  const {
    current: curArr,
    suitabilityQ16: suitArr,
    baseTempC: tempArr,
    next: nextArr,
    damageQ16: damageArr,
  } = grid;
  const stepBandFn = rt.exports.stepEcologyBand;
  const endCol = startCol + colCount;

  for (let bStart = startCol; bStart < endCol; bStart += maxBandCols) {
    const bCols = Math.min(maxBandCols, endCol - bStart);
    const westCol = bStart === 0 ? cols - 1 : bStart - 1;
    const lastCol = bStart + bCols - 1;
    const eastCol = lastCol + 1 === cols ? 0 : lastCol + 1;
    const bandSpLen = bCols * colSpStride;

    u16.set(curArr.subarray(westCol * colSpStride, (westCol + 1) * colSpStride), curWord);
    u16.set(
      curArr.subarray(bStart * colSpStride, (bStart + bCols) * colSpStride),
      curWord + colSpStride,
    );
    u16.set(
      curArr.subarray(eastCol * colSpStride, (eastCol + 1) * colSpStride),
      curWord + colSpStride + bandSpLen,
    );

    u16.set(suitArr.subarray(westCol * colSpStride, (westCol + 1) * colSpStride), suitWord);
    u16.set(
      suitArr.subarray(bStart * colSpStride, (bStart + bCols) * colSpStride),
      suitWord + colSpStride,
    );
    u16.set(
      suitArr.subarray(eastCol * colSpStride, (eastCol + 1) * colSpStride),
      suitWord + colSpStride + bandSpLen,
    );

    if (hasTempShift) {
      const bandRowLen = bCols * rows;
      i16.set(tempArr.subarray(westCol * rows, (westCol + 1) * rows), tempWord);
      i16.set(tempArr.subarray(bStart * rows, (bStart + bCols) * rows), tempWord + rows);
      i16.set(tempArr.subarray(eastCol * rows, (eastCol + 1) * rows), tempWord + rows + bandRowLen);
    }

    if (runBiology) {
      u16.set(damageArr.subarray(bStart * rows, (bStart + bCols) * rows), dmgWord);
    }

    try {
      stepBandFn(
        bCols,
        rows,
        speciesCount,
        linkCount,
        curPtr,
        suitPtr,
        tempPtr,
        nextPtr,
        dmgPtr,
        colSuitPtr,
        clampedDelta,
        wetBlend,
        damageRecovery,
        flags,
      );
    } catch {
      return false;
    }

    nextArr.set(u16.subarray(nextWord, nextWord + bandSpLen), bStart * colSpStride);
    if (copyOutDmg) {
      damageArr.set(u16.subarray(dmgWord, dmgWord + bCols * rows), bStart * rows);
    }
  }

  return true;
}

// ============================================================================
// ecology-kernel.wasm (2,140 B <= 4,096 B, 0 imports, 4 static pages = 256 KiB)
// Accelerates food-web packing, suitability fill, strided i64 mass sum & season forcing.
// ============================================================================

export const ECOLOGY_GRID_BATCH_CELLS = 512;
const GRID_MASS_CHUNK_U16 = 98_304;
const GRID_MASS_OFFSET_BYTES = 65_536;

interface EcologyGridKernelExports {
  mem: WebAssembly.Memory;
  packSpeciesSuitParams(spCount: number): void;
  quantiseFloatBatchQ16(count: number): void;
  fillSuitabilityBatch(cellCount: number, spCount: number): void;
  sumSpeciesMassStrided(
    basePtr: number,
    cellCount: number,
    spCount: number,
    spSlot: number,
  ): bigint;
  evalSeasonForcing(
    cleanStep: number,
    safeStepS: number,
    period: number,
    phaseOff: number,
    tempAmp: number,
    wetAmp: number,
    insAmp: number,
  ): void;
}

interface EcologyGridKernelRuntime {
  readonly exports: EcologyGridKernelExports;
  readonly spOptTempC: Float64Array;
  readonly spOptWetQ16: Float64Array;
  readonly spHabitatId: Uint8Array;
  readonly spTempTolC: Float64Array;
  readonly outOptTempTenths: Int16Array;
  readonly outInvTempTolQ16: Uint16Array;
  readonly seasonOut: Int32Array;
  readonly spFloatIn: Float64Array;
  readonly outQ16: Uint16Array;
  readonly cellTempC: Float64Array;
  readonly cellWetQ16: Float64Array;
  readonly cellLandQ16: Float64Array;
  readonly outSuitQ16: Uint16Array;
  readonly massScratchU16: Uint16Array;
}

let cachedGridBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedGridModule: WebAssembly.Module | null = null;
let gridRuntime: EcologyGridKernelRuntime | null = null;
let gridWasmUnavailable = false;
let forceGridTsFallback = false;

/** Test-only toggle to exercise pure-TS fallback deterministically alongside WASM. */
export function setForceEcologyGridTsFallback(force: boolean): void {
  forceGridTsFallback = force;
}

/** Returns raw `ecology-kernel.wasm` bytes (<= 4,096 B, zero imports). */
export function getEcologyGridKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedGridBytes === null) cachedGridBytes = decodeBase64NoAtob(ECOLOGY_KERNEL_WASM_B64);
  return cachedGridBytes;
}

/** Compiles and caches `ecology-kernel.wasm`, or returns null when dynamic Wasm is disallowed. */
export function getEcologyGridKernelWasmModule(): WebAssembly.Module | null {
  if (forceGridTsFallback || gridWasmUnavailable) return null;
  if (cachedGridModule !== null) return cachedGridModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      gridWasmUnavailable = true;
      return null;
    }
    cachedGridModule = new WebAssembly.Module(getEcologyGridKernelWasmBytes());
    return cachedGridModule;
  } catch {
    gridWasmUnavailable = true;
    return null;
  }
}

/** Installs a pre-compiled `ecology-kernel.wasm` module transferred across workers. */
export function seedEcologyGridKernelWasmModule(mod: WebAssembly.Module): void {
  if (cachedGridModule === null && mod instanceof WebAssembly.Module) {
    cachedGridModule = mod;
    gridWasmUnavailable = false;
  }
}

function getGridRuntime(): EcologyGridKernelRuntime | null {
  if (forceGridTsFallback || gridWasmUnavailable) return null;
  if (gridRuntime !== null) return gridRuntime;
  const mod = getEcologyGridKernelWasmModule();
  if (mod === null) return null;
  try {
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as EcologyGridKernelExports;
    const { buffer } = exports.mem;
    gridRuntime = {
      exports,
      spOptTempC: new Float64Array(buffer, 0, ECOLOGY_MAX_SPECIES),
      spOptWetQ16: new Float64Array(buffer, 512, ECOLOGY_MAX_SPECIES),
      spHabitatId: new Uint8Array(buffer, 768, ECOLOGY_MAX_SPECIES),
      spTempTolC: new Float64Array(buffer, 1024, ECOLOGY_MAX_SPECIES),
      outOptTempTenths: new Int16Array(buffer, 800, ECOLOGY_MAX_SPECIES),
      outInvTempTolQ16: new Uint16Array(buffer, 864, ECOLOGY_MAX_SPECIES),
      seasonOut: new Int32Array(buffer, 1280, 4),
      spFloatIn: new Float64Array(buffer, 1344, ECOLOGY_MAX_SPECIES),
      outQ16: new Uint16Array(buffer, 1600, ECOLOGY_MAX_SPECIES),
      cellTempC: new Float64Array(buffer, 4096, ECOLOGY_GRID_BATCH_CELLS),
      cellWetQ16: new Float64Array(buffer, 8192, ECOLOGY_GRID_BATCH_CELLS),
      cellLandQ16: new Float64Array(buffer, 12288, ECOLOGY_GRID_BATCH_CELLS),
      outSuitQ16: new Uint16Array(buffer, 16384, ECOLOGY_GRID_BATCH_CELLS * ECOLOGY_MAX_SPECIES),
      massScratchU16: new Uint16Array(buffer, GRID_MASS_OFFSET_BYTES, GRID_MASS_CHUNK_U16),
    };
    return gridRuntime;
  } catch {
    gridWasmUnavailable = true;
    return null;
  }
}

/** Returns true when `ecology-kernel.wasm` is active and not forced to TS fallback. */
export function isEcologyGridWasmAvailable(): boolean {
  return getGridRuntime() !== null;
}

/** Quantises `count` floats (`<= 32`) into Q0.16 via `ecology-kernel.wasm`. */
export function quantiseFoodWebQ16Wasm(fractions: readonly number[], out: Uint16Array): boolean {
  const count = fractions.length;
  if (count === 0) return true;
  if (count > ECOLOGY_MAX_SPECIES || out.length < count) return false;
  const rt = getGridRuntime();
  if (!rt) return false;
  for (let i = 0; i < count; i++) {
    const v = fractions[i] as number;
    if (!Number.isFinite(v)) return false;
    rt.spFloatIn[i] = v;
  }
  rt.exports.quantiseFloatBatchQ16(count);
  out.set(rt.outQ16.subarray(0, count));
  return true;
}

/** Packs species temperature tolerance parameters and uploads species metadata for suitability batching. */
export function packSpeciesSuitParamsWasm(
  optTempC: readonly number[],
  tempTolC: readonly number[],
  optWetQ16: readonly number[],
  habitatIds: Uint8Array,
  outOptTempTenths: Int16Array,
  outInvTempTolQ16: Uint16Array,
): boolean {
  const spCount = optTempC.length;
  if (spCount === 0) return true;
  if (
    spCount > ECOLOGY_MAX_SPECIES ||
    tempTolC.length < spCount ||
    optWetQ16.length < spCount ||
    habitatIds.length < spCount ||
    outOptTempTenths.length < spCount ||
    outInvTempTolQ16.length < spCount
  ) {
    return false;
  }
  const rt = getGridRuntime();
  if (!rt) return false;
  for (let sp = 0; sp < spCount; sp++) {
    const t = optTempC[sp] as number;
    const tol = tempTolC[sp] as number;
    const w = optWetQ16[sp] as number;
    if (
      !Number.isFinite(t) ||
      !Number.isFinite(tol) ||
      !Number.isFinite(w) ||
      Math.abs(t) > 10_000
    ) {
      return false;
    }
    rt.spOptTempC[sp] = t;
    rt.spTempTolC[sp] = tol;
    rt.spOptWetQ16[sp] = w;
    rt.spHabitatId[sp] = habitatIds[sp] ?? 0;
  }
  rt.exports.packSpeciesSuitParams(spCount);
  outOptTempTenths.set(rt.outOptTempTenths.subarray(0, spCount));
  outInvTempTolQ16.set(rt.outInvTempTolQ16.subarray(0, spCount));
  return true;
}

/**
 * Evaluates a batch of `cellCount <= ECOLOGY_GRID_BATCH_CELLS` cells across `spCount` species
 * inside `ecology-kernel.wasm`, assuming `packSpeciesSuitParamsWasm` was already called for the
 * current food web (or caller re-packs if interleaved across concurrent grids).
 */
export function fillSuitabilityChunkWasm(
  cellTempC: Float64Array,
  cellWetQ16: Float64Array,
  cellLandQ16: Float64Array,
  cellCount: number,
  spCount: number,
  outSuitabilityQ16: Uint16Array,
  outSlotOffset: number,
): boolean {
  if (cellCount <= 0 || spCount <= 0) return true;
  if (cellCount > ECOLOGY_GRID_BATCH_CELLS || spCount > ECOLOGY_MAX_SPECIES) return false;
  const rt = getGridRuntime();
  if (!rt) return false;
  rt.cellTempC.set(cellTempC.subarray(0, cellCount));
  rt.cellWetQ16.set(cellWetQ16.subarray(0, cellCount));
  rt.cellLandQ16.set(cellLandQ16.subarray(0, cellCount));
  rt.exports.fillSuitabilityBatch(cellCount, spCount);
  outSuitabilityQ16.set(rt.outSuitQ16.subarray(0, cellCount * spCount), outSlotOffset);
  return true;
}

/** Sums `speciesSlot` values across `cellCount` grid cells using exact 64-bit integer accumulation in WASM. */
export function sumSpeciesMassWasm(
  current: Uint16Array,
  cellCount: number,
  speciesCount: number,
  speciesSlot: number,
): bigint | null {
  if (cellCount <= 0 || speciesCount <= 0) return 0n;
  if (speciesCount > ECOLOGY_MAX_SPECIES || speciesSlot < 0 || speciesSlot >= speciesCount) {
    return null;
  }
  const rt = getGridRuntime();
  if (!rt) return null;
  const cellsPerChunk = Math.floor(GRID_MASS_CHUNK_U16 / speciesCount);
  if (cellsPerChunk <= 0) return null;
  let total = 0n;
  for (let cellStart = 0; cellStart < cellCount; cellStart += cellsPerChunk) {
    const chunkCells = Math.min(cellsPerChunk, cellCount - cellStart);
    const slotStart = cellStart * speciesCount;
    const slotCount = chunkCells * speciesCount;
    rt.massScratchU16.set(current.subarray(slotStart, slotStart + slotCount));
    total += rt.exports.sumSpeciesMassStrided(
      GRID_MASS_OFFSET_BYTES,
      chunkCells,
      speciesCount,
      speciesSlot,
    );
  }
  return total;
}

/** Evaluates seasonal forcing bit-identically inside `ecology-kernel.wasm`. */
export function evalSeasonForcingWasm(
  cleanStep: number,
  safeStepS: number,
  period: number,
  phaseOff: number,
  tempAmp: number,
  wetAmp: number,
  insAmp: number,
  out: {
    phaseQ16: number;
    tempDeltaC: number;
    wetnessScaleQ16: number;
    growthScaleQ16: number;
  },
): boolean {
  if (
    !Number.isFinite(cleanStep) ||
    !Number.isFinite(safeStepS) ||
    !Number.isFinite(period) ||
    period <= 0 ||
    !Number.isFinite(tempAmp) ||
    Math.abs(tempAmp) > 1_000_000 ||
    !Number.isFinite(wetAmp) ||
    Math.abs(wetAmp) > 1_000_000 ||
    !Number.isFinite(insAmp) ||
    Math.abs(insAmp) > 1_000_000
  ) {
    return false;
  }
  const rt = getGridRuntime();
  if (!rt) return false;
  rt.exports.evalSeasonForcing(cleanStep, safeStepS, period, phaseOff | 0, tempAmp, wetAmp, insAmp);
  out.phaseQ16 = rt.seasonOut[0] as number;
  out.tempDeltaC = rt.seasonOut[1] as number;
  out.wetnessScaleQ16 = rt.seasonOut[2] as number;
  out.growthScaleQ16 = rt.seasonOut[3] as number;
  return true;
}
