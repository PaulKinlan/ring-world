// Zero-import synchronous WASM runtime for `packages/worldgen/src/ecology/migration.ts`.
// Pure-JS LUT base64 decoder, static 6-page linear memory (0 memory.grow), zero per-call
// heap allocations on `evalFlowStencilWasm`, and batch `scanCorridorsWasm` for grids <= 2,048 cells.
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { WORLDGEN_MIGRATION_KERNEL_WASM_B64 } from './bytes.ts';

export const MIGRATION_WASM_MAX_BYTES = 4096;
export const MIGRATION_WASM_MAX_PAGES = 6;
export const MIGRATION_WASM_MAX_CELLS = 2048;
export const MIGRATION_WASM_MAX_SPECIES = 32;

const INV_Q16 = 1 / 65_536;

interface MigrationWasmExports {
  readonly mem: WebAssembly.Memory;
  evalFlowStencil(
    spCount: number,
    row: number,
    rows: number,
    habitatFilterId: number,
    inGlass: number,
    westInGlass: number,
    eastInGlass: number,
    tempDeltaC: number,
    wetScale: number,
    waveS: number,
    waveU: number,
  ): void;
  scanCorridors(
    cols: number,
    rows: number,
    spCount: number,
    habitatFilterId: number,
    hasRingGlass: number,
    skipGlassCols: number,
    tempDeltaC: number,
    wetScale: number,
    waveS: number,
    waveUBase: number,
  ): number;
}

export interface MigrationWasmRuntime {
  readonly wasmByteLength: number;
  readonly exports: MigrationWasmExports;
  readonly optTempTenths: Int16Array;
  readonly invTempTolQ16: Uint16Array;
  readonly optWet: Float64Array;
  readonly migRate: Float64Array;
  readonly habIds: Uint8Array;
  readonly roleIds: Uint8Array;
  readonly outCell: Float64Array;
  readonly stBaseTempC: Int16Array;
  readonly stBaseWetQ16: Uint16Array;
  readonly stDamageQ16: Uint16Array;
  readonly stCurrent: Uint16Array;
  readonly stSuitQ16: Uint16Array;
  readonly gridBaseTempC: Int16Array;
  readonly gridBaseWetQ16: Uint16Array;
  readonly gridDamageQ16: Uint16Array;
  readonly colInGlass: Uint8Array;
  readonly gridCurrent: Uint16Array;
  readonly gridSuitQ16: Uint16Array;
  readonly corridorBufI32: Int32Array;
  readonly corridorBufF64: Float64Array;
  lastFoodWeb: object | null;
  lastGrid: object | null;
}

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/** Pure-JS lookup-table base64 decoder safe in Browser, Worker, and Node environments. */
export function decodeMigrationWasmB64(b64: string): Uint8Array<ArrayBuffer> {
  let cleanLen = b64.length;
  while (cleanLen > 0 && b64.charCodeAt(cleanLen - 1) === 61) cleanLen--;
  if (cleanLen === 0 || (cleanLen & 3) === 1) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  const outLen = (cleanLen * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let p = 0;
  for (let i = 0; i < cleanLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const a = c0 < 128 ? (B64_LUT[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LUT[c1] ?? -1) : -1;
    const c2 = i + 2 < cleanLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < cleanLen ? b64.charCodeAt(i + 3) : 65;
    const c = i + 2 < cleanLen ? (c2 < 128 ? (B64_LUT[c2] ?? -1) : -1) : 0;
    const d = i + 3 < cleanLen ? (c3 < 128 ? (B64_LUT[c3] ?? -1) : -1) : 0;
    if (a < 0 || b < 0 || c < 0 || d < 0) return new Uint8Array(new ArrayBuffer(0));
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < cleanLen) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < cleanLen) out[p++] = ((c & 3) << 6) | d;
  }
  return out;
}

export function getMigrationWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeMigrationWasmB64(WORLDGEN_MIGRATION_KERNEL_WASM_B64);
}

let forceTsFallback = false;
let cachedModule: WebAssembly.Module | null = null;
let cachedByteLength = 0;
let cachedRuntime: MigrationWasmRuntime | null | undefined;
const idleController = createWasmIdleController(() => {
  if (cachedRuntime) cachedRuntime = undefined;
});

/** Releases the 6-page migration WASM instance while keeping the compiled Module cached. */
export function disposeMigrationWasmInstance(): void {
  idleController.dispose();
}

export function setForceMigrationTsFallback(enabled: boolean): void {
  forceTsFallback = enabled;
}

export function resetMigrationWasmForTests(): void {
  idleController.clear();
  forceTsFallback = false;
  cachedRuntime = undefined;
}

function initMigrationWasmRuntime(): MigrationWasmRuntime | null {
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    return null;
  }
  try {
    if (cachedModule === null) {
      const bytes = getMigrationWasmBytes();
      if (bytes.byteLength === 0 || bytes.byteLength > MIGRATION_WASM_MAX_BYTES) {
        return null;
      }
      const mod = new WebAssembly.Module(bytes);
      if (WebAssembly.Module.imports(mod).length !== 0) {
        return null;
      }
      cachedModule = mod;
      cachedByteLength = bytes.byteLength;
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as unknown as MigrationWasmExports;
    if (
      !exports.mem ||
      typeof exports.evalFlowStencil !== 'function' ||
      typeof exports.scanCorridors !== 'function'
    ) {
      return null;
    }
    const buf = exports.mem.buffer;
    if (buf.byteLength > MIGRATION_WASM_MAX_PAGES * 65_536) {
      return null;
    }
    return {
      wasmByteLength: cachedByteLength,
      exports,
      optTempTenths: new Int16Array(buf, 0, MIGRATION_WASM_MAX_SPECIES),
      invTempTolQ16: new Uint16Array(buf, 64, MIGRATION_WASM_MAX_SPECIES),
      optWet: new Float64Array(buf, 128, MIGRATION_WASM_MAX_SPECIES),
      migRate: new Float64Array(buf, 384, MIGRATION_WASM_MAX_SPECIES),
      habIds: new Uint8Array(buf, 640, MIGRATION_WASM_MAX_SPECIES),
      roleIds: new Uint8Array(buf, 672, MIGRATION_WASM_MAX_SPECIES),
      outCell: new Float64Array(buf, 704, 8),
      stBaseTempC: new Int16Array(buf, 1024, 5),
      stBaseWetQ16: new Uint16Array(buf, 1040, 5),
      stDamageQ16: new Uint16Array(buf, 1056, 5),
      stCurrent: new Uint16Array(buf, 1088, 5 * MIGRATION_WASM_MAX_SPECIES),
      stSuitQ16: new Uint16Array(buf, 1408, 5 * MIGRATION_WASM_MAX_SPECIES),
      gridBaseTempC: new Int16Array(buf, 2048, MIGRATION_WASM_MAX_CELLS),
      gridBaseWetQ16: new Uint16Array(buf, 6144, MIGRATION_WASM_MAX_CELLS),
      gridDamageQ16: new Uint16Array(buf, 10240, MIGRATION_WASM_MAX_CELLS),
      colInGlass: new Uint8Array(buf, 14336, MIGRATION_WASM_MAX_CELLS),
      gridCurrent: new Uint16Array(
        buf,
        16384,
        MIGRATION_WASM_MAX_CELLS * MIGRATION_WASM_MAX_SPECIES,
      ),
      gridSuitQ16: new Uint16Array(
        buf,
        147456,
        MIGRATION_WASM_MAX_CELLS * MIGRATION_WASM_MAX_SPECIES,
      ),
      corridorBufI32: new Int32Array(buf, 294912, (MIGRATION_WASM_MAX_CELLS * 48) / 4),
      corridorBufF64: new Float64Array(buf, 294912, (MIGRATION_WASM_MAX_CELLS * 48) / 8),
      lastFoodWeb: null,
      lastGrid: null,
    };
  } catch {
    return null;
  }
}

export function getMigrationWasmRuntime(): MigrationWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === undefined) {
    cachedRuntime = initMigrationWasmRuntime();
  }
  if (cachedRuntime !== null) idleController.touch();
  return cachedRuntime;
}

export function isMigrationWasmActive(): boolean {
  return getMigrationWasmRuntime() !== null;
}

export interface GridForMigrationWasm {
  readonly layout: {
    readonly cols: number;
    readonly rows: number;
    readonly cellCount: number;
    readonly speciesCount: number;
  };
  readonly foodWeb: {
    readonly species: readonly { readonly optimalWetnessQ16: number }[];
    readonly migrationRateQ16: Uint16Array;
    readonly habitatIds: Uint8Array;
    readonly roleIds: Uint8Array;
  };
  readonly optTempTenths: Int16Array;
  readonly invTempTolQ16: Uint16Array;
  readonly baseTempC: Int16Array;
  readonly baseWetnessQ16: Uint16Array;
  readonly damageQ16: Uint16Array;
  readonly suitabilityQ16: Uint16Array;
  readonly current: Uint16Array;
}

export function syncSpeciesTables(rt: MigrationWasmRuntime, grid: GridForMigrationWasm): void {
  const fw = grid.foodWeb;
  if (rt.lastFoodWeb === fw) return;
  const spCount = grid.layout.speciesCount;
  for (let s = 0; s < spCount; s++) {
    rt.optTempTenths[s] = grid.optTempTenths[s] ?? 0;
    rt.invTempTolQ16[s] = grid.invTempTolQ16[s] ?? 0;
    const sp = fw.species[s];
    rt.optWet[s] = sp ? sp.optimalWetnessQ16 * INV_Q16 : 0.5;
    rt.migRate[s] = (fw.migrationRateQ16[s] ?? 0) * INV_Q16;
    rt.habIds[s] = fw.habitatIds[s] ?? 0;
    rt.roleIds[s] = fw.roleIds[s] ?? 0;
  }
  rt.lastFoodWeb = fw;
}

export function evalFlowStencilWasm(
  grid: GridForMigrationWasm,
  cellC: number,
  cellW: number,
  cellE: number,
  cellS: number,
  cellN: number,
  row: number,
  rows: number,
  habitatFilterId: number,
  inGlass: boolean,
  westInGlass: boolean,
  eastInGlass: boolean,
  tempDeltaC: number,
  wetScale: number,
  waveS: number,
  waveU: number,
  outVec: {
    dirS: number;
    dirU: number;
    intensity: number;
    forageIndex: number;
    dominantSlot: number;
  },
): boolean {
  const rt = getMigrationWasmRuntime();
  if (!rt) return false;
  const spCount = grid.layout.speciesCount;
  if (spCount <= 0 || spCount > MIGRATION_WASM_MAX_SPECIES) return false;

  syncSpeciesTables(rt, grid);

  const cur = grid.current;
  const suit = grid.suitabilityQ16;
  const bt = grid.baseTempC;
  const bw = grid.baseWetnessQ16;
  const dmg = grid.damageQ16;

  rt.stBaseTempC[0] = bt[cellC] ?? 0;
  rt.stBaseTempC[1] = bt[cellW] ?? 0;
  rt.stBaseTempC[2] = bt[cellE] ?? 0;
  rt.stBaseTempC[3] = bt[cellS] ?? 0;
  rt.stBaseTempC[4] = bt[cellN] ?? 0;

  rt.stBaseWetQ16[0] = bw[cellC] ?? 0;
  rt.stBaseWetQ16[1] = bw[cellW] ?? 0;
  rt.stBaseWetQ16[2] = bw[cellE] ?? 0;
  rt.stBaseWetQ16[3] = bw[cellS] ?? 0;
  rt.stBaseWetQ16[4] = bw[cellN] ?? 0;

  rt.stDamageQ16[0] = dmg[cellC] ?? 0;
  rt.stDamageQ16[1] = dmg[cellW] ?? 0;
  rt.stDamageQ16[2] = dmg[cellE] ?? 0;
  rt.stDamageQ16[3] = dmg[cellS] ?? 0;
  rt.stDamageQ16[4] = dmg[cellN] ?? 0;

  const stCur = rt.stCurrent;
  const stSuit = rt.stSuitQ16;
  const b0 = cellC * spCount;
  const b1 = cellW * spCount;
  const b2 = cellE * spCount;
  const b3 = cellS * spCount;
  const b4 = cellN * spCount;
  const o2 = spCount * 2;
  const o3 = spCount * 3;
  const o4 = spCount * 4;
  for (let s = 0; s < spCount; s++) {
    stCur[s] = cur[b0 + s] ?? 0;
    stCur[spCount + s] = cur[b1 + s] ?? 0;
    stCur[o2 + s] = cur[b2 + s] ?? 0;
    stCur[o3 + s] = cur[b3 + s] ?? 0;
    stCur[o4 + s] = cur[b4 + s] ?? 0;

    stSuit[s] = suit[b0 + s] ?? 0;
    stSuit[spCount + s] = suit[b1 + s] ?? 0;
    stSuit[o2 + s] = suit[b2 + s] ?? 0;
    stSuit[o3 + s] = suit[b3 + s] ?? 0;
    stSuit[o4 + s] = suit[b4 + s] ?? 0;
  }

  rt.exports.evalFlowStencil(
    spCount,
    row,
    rows,
    habitatFilterId,
    inGlass ? 1 : 0,
    westInGlass ? 1 : 0,
    eastInGlass ? 1 : 0,
    tempDeltaC,
    wetScale,
    waveS,
    waveU,
  );

  outVec.dirS = rt.outCell[0] ?? 1;
  outVec.dirU = rt.outCell[1] ?? 0;
  outVec.intensity = rt.outCell[2] ?? 0;
  outVec.forageIndex = rt.outCell[3] ?? 0;
  outVec.dominantSlot = Math.trunc(rt.outCell[4] ?? -1);
  return true;
}

export function copySliceU16(dst: Uint16Array, src: Uint16Array, count: number): void {
  if (src.length === count) {
    dst.set(src);
  } else {
    for (let i = 0; i < count; i++) dst[i] = src[i] ?? 0;
  }
}

export function copySliceI16(dst: Int16Array, src: Int16Array, count: number): void {
  if (src.length === count) {
    dst.set(src);
  } else {
    for (let i = 0; i < count; i++) dst[i] = src[i] ?? 0;
  }
}

export function prepareScanCorridorsWasm(
  grid: GridForMigrationWasm,
  hasRingGlass: boolean,
  fillColGlass: ((mask: Uint8Array, cols: number) => void) | null,
): MigrationWasmRuntime | null {
  const rt = getMigrationWasmRuntime();
  if (!rt) return null;
  const { cols, rows, cellCount, speciesCount } = grid.layout;
  if (
    cols < 1 ||
    rows < 1 ||
    speciesCount <= 0 ||
    speciesCount > MIGRATION_WASM_MAX_SPECIES ||
    cellCount <= 0 ||
    cellCount > MIGRATION_WASM_MAX_CELLS
  ) {
    return null;
  }

  syncSpeciesTables(rt, grid);

  if (rt.lastGrid !== grid) {
    copySliceI16(rt.gridBaseTempC, grid.baseTempC, cellCount);
    copySliceU16(rt.gridBaseWetQ16, grid.baseWetnessQ16, cellCount);
    copySliceU16(rt.gridSuitQ16, grid.suitabilityQ16, cellCount * speciesCount);
    rt.lastGrid = grid;
  }
  copySliceU16(rt.gridDamageQ16, grid.damageQ16, cellCount);
  copySliceU16(rt.gridCurrent, grid.current, cellCount * speciesCount);

  if (hasRingGlass && fillColGlass) {
    fillColGlass(rt.colInGlass, cols);
  }

  return rt;
}

export function runScanCorridorsKernel(
  rt: MigrationWasmRuntime,
  cols: number,
  rows: number,
  spCount: number,
  habitatFilterId: number,
  hasRingGlass: boolean,
  skipGlassCols: boolean,
  tempDeltaC: number,
  wetScale: number,
  waveS: number,
  waveUBase: number,
): number {
  return rt.exports.scanCorridors(
    cols,
    rows,
    spCount,
    habitatFilterId,
    hasRingGlass ? 1 : 0,
    skipGlassCols ? 1 : 0,
    tempDeltaC,
    wetScale,
    waveS,
    waveUBase,
  );
}
