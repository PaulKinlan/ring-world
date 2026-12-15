// Lazy synchronous WebAssembly runtime for Living Ring Pass-2 plant placement, habitat scoring,
// counting radix sort, spatial collision filtering, and instance packing (Refs #736, #2376).
// Strictly <= 4,096 bytes with zero host imports so `new WebAssembly.Module` compiles
// synchronously on browser main threads, Web Workers, and Node; returns `null` cleanly where
// sync Wasm compilation is disallowed (falling back to retained pure-TypeScript paths).
// Synchronous collation/fallback kernel with bounded 1,000 ms idle-instance disposal.
import { createWasmIdleController } from '../../context/wasm-idle.ts';
import { LIFE_PASS2_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum Pass-1 survivors supported inside `life-pass2-kernel` static buffers. */
export const MAX_LIFE_PASS2_CANDIDATES = 8192;

/** Maximum cells per chunk for `evalSpeciesHabitatBatch`. */
export const MAX_LIFE_HABITAT_BATCH = 2048;

interface LifePass2Exports {
  readonly mem: WebAssembly.Memory;
  set_ring_params(
    builderSeaOffset: number,
    waterLevelM: number,
    foundationBandM: number,
    mcSnow: number,
    mcRock: number,
    mcSand: number,
    mcGrass: number,
  ): void;
  set_species_params(
    altMinM: number,
    altMaxM: number,
    altEdgeM: number,
    waterAffinity: number,
    slopeMaxRise: number,
    allowedMask: number,
  ): void;
  is_outside_gully_band(
    lx: number,
    ly: number,
    negEy: number,
    ex: number,
    gullySeed: number,
    bandHalfM: number,
  ): number;
  eval_post_h(
    h: number,
    uAbs: number,
    uAccept: number,
    preWeight: number,
    preCover: number,
  ): number;
  eval_dhds_upper(hPlusS: number, hMinusS: number, h: number, uAccept: number): number;
  eval_final_accept(
    hPlusU: number,
    hMinusU: number,
    h: number,
    uAbs: number,
    uAccept: number,
    surfaceM: number,
  ): number;
  eval_species_habitat_batch(count: number, densityPerM2: number): void;
  sort_candidates(count: number): void;
  reset_cell_heads(): void;
  is_blocked_in_cell(cellIdx: number, ds: number, du: number): number;
  emit_instance(
    idx: number,
    cellIdx: number,
    h: number,
    attrSeedEff: number,
    cellLo: number,
    cellU: number,
  ): number;
}

export interface LifePass2Kernel {
  readonly orderI32: Int32Array;
  readonly candRankU32: Uint32Array;
  readonly candSpI32: Int32Array;
  readonly candCellU16: Uint16Array;
  readonly candDsF32: Float32Array;
  readonly candDuF32: Float32Array;
  readonly outInstancesF32: Float32Array;
  readonly batchInF64: Float64Array;
  readonly batchOutF64: Float64Array;

  ensureRingParams(
    ringKey: string,
    builderSeaOffset: number,
    waterLevelM: number,
    foundationBandM: number,
    mcSnow: number,
    mcRock: number,
    mcSand: number,
    mcGrass: number,
  ): void;
  ensureSpeciesParams(
    ringKey: string,
    spIndex: number,
    altMinM: number,
    altMaxM: number,
    altEdgeM: number,
    waterAffinity: number,
    slopeMaxRise: number,
    allowedMask: number,
  ): void;
  isOutsideGullyBand(
    lx: number,
    ly: number,
    negEy: number,
    ex: number,
    gullySeed: number,
    bandHalfM: number,
  ): number;
  evalPostH(h: number, uAbs: number, uAccept: number, preWeight: number, preCover: number): number;
  evalDhdsUpper(hPlusS: number, hMinusS: number, h: number, uAccept: number): number;
  evalFinalAccept(
    hPlusU: number,
    hMinusU: number,
    h: number,
    uAbs: number,
    uAccept: number,
    surfaceM: number,
  ): number;
  evalSpeciesHabitatBatch(count: number, densityPerM2: number): void;
  sortCandidates(count: number): void;
  resetCellHeads(): void;
  isBlockedInCell(cellIdx: number, ds: number, du: number): number;
  emitInstance(
    idx: number,
    cellIdx: number,
    h: number,
    attrSeedEff: number,
    cellLo: number,
    cellU: number,
  ): number;
}

const ORDER_BYTE_OFF = 51200;
const RANK_BYTE_OFF = 83968;
const SP_BYTE_OFF = 116736;
const CELL_BYTE_OFF = 149504;
const DS_BYTE_OFF = 198656;
const DU_BYTE_OFF = 231424;
const OUT_BYTE_OFF = 264192;
const OUT_MAX_FLOATS = 4096 * 8;
const BATCH_IN_BYTE_OFF = 395264;
const BATCH_OUT_BYTE_OFF = 526336;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let wasmSupportedCache: boolean | null = null;
let wasmEnabled = true;
let compiledModule: WebAssembly.Module | null = null;
let cachedKernel: LifePass2Kernel | null = null;
const idleController = createWasmIdleController(() => {
  cachedKernel = null;
});

/** Releases the 9-page `life-pass2-kernel` WASM instance while keeping the compiled Module cached. */
export function disposeLifePass2WasmInstance(): void {
  idleController.dispose();
}

/** Check whether synchronous WebAssembly compilation is available in this runtime. */
export function isLifePass2WasmSupported(): boolean {
  if (wasmSupportedCache !== null) return wasmSupportedCache;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    wasmSupportedCache = false;
    return false;
  }
  try {
    const mod = getLifePass2WasmModule();
    wasmSupportedCache = mod !== null;
  } catch {
    wasmSupportedCache = false;
  }
  return wasmSupportedCache;
}

/** Return whether Pass-2 Living Ring WebAssembly acceleration is currently enabled. */
export function isLifePass2WasmEnabled(): boolean {
  return wasmEnabled;
}

/** Enable or disable the `life-pass2-kernel` WASM path (testing / fallback verification). */
export function setLifePass2WasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

/** Compile or return the cached `life-pass2-kernel` `WebAssembly.Module` (`null` if unsupported). */
export function getLifePass2WasmModule(): WebAssembly.Module | null {
  if (compiledModule !== null) return compiledModule;
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    return null;
  }
  try {
    compiledModule = new WebAssembly.Module(decodeBase64(LIFE_PASS2_KERNEL_WASM_B64));
    return compiledModule;
  } catch {
    return null;
  }
}

function buildKernel(): LifePass2Kernel | null {
  const mod = getLifePass2WasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const ex = inst.exports as unknown as LifePass2Exports;
    const buf = ex.mem.buffer;

    const orderI32 = new Int32Array(buf, ORDER_BYTE_OFF, MAX_LIFE_PASS2_CANDIDATES);
    const candRankU32 = new Uint32Array(buf, RANK_BYTE_OFF, MAX_LIFE_PASS2_CANDIDATES);
    const candSpI32 = new Int32Array(buf, SP_BYTE_OFF, MAX_LIFE_PASS2_CANDIDATES);
    const candCellU16 = new Uint16Array(buf, CELL_BYTE_OFF, MAX_LIFE_PASS2_CANDIDATES);
    const candDsF32 = new Float32Array(buf, DS_BYTE_OFF, MAX_LIFE_PASS2_CANDIDATES);
    const candDuF32 = new Float32Array(buf, DU_BYTE_OFF, MAX_LIFE_PASS2_CANDIDATES);
    const outInstancesF32 = new Float32Array(buf, OUT_BYTE_OFF, OUT_MAX_FLOATS);
    const batchInF64 = new Float64Array(buf, BATCH_IN_BYTE_OFF, MAX_LIFE_HABITAT_BATCH * 8);
    const batchOutF64 = new Float64Array(buf, BATCH_OUT_BYTE_OFF, MAX_LIFE_HABITAT_BATCH);

    let activeRingKey = '';
    let activeSpeciesRingKey = '';
    let activeSpeciesIdx = -1;

    return {
      orderI32,
      candRankU32,
      candSpI32,
      candCellU16,
      candDsF32,
      candDuF32,
      outInstancesF32,
      batchInF64,
      batchOutF64,

      ensureRingParams(
        ringKey,
        builderSeaOffset,
        waterLevelM,
        foundationBandM,
        mcSnow,
        mcRock,
        mcSand,
        mcGrass,
      ) {
        if (activeRingKey === ringKey) return;
        activeRingKey = ringKey;
        ex.set_ring_params(
          builderSeaOffset,
          waterLevelM,
          foundationBandM,
          mcSnow,
          mcRock,
          mcSand,
          mcGrass,
        );
      },

      ensureSpeciesParams(
        ringKey,
        spIndex,
        altMinM,
        altMaxM,
        altEdgeM,
        waterAffinity,
        slopeMaxRise,
        allowedMask,
      ) {
        if (activeSpeciesRingKey === ringKey && activeSpeciesIdx === spIndex) return;
        activeSpeciesRingKey = ringKey;
        activeSpeciesIdx = spIndex;
        ex.set_species_params(altMinM, altMaxM, altEdgeM, waterAffinity, slopeMaxRise, allowedMask);
      },

      isOutsideGullyBand: ex.is_outside_gully_band,
      evalPostH: ex.eval_post_h,
      evalDhdsUpper: ex.eval_dhds_upper,
      evalFinalAccept: ex.eval_final_accept,
      evalSpeciesHabitatBatch: ex.eval_species_habitat_batch,
      sortCandidates: ex.sort_candidates,
      resetCellHeads: ex.reset_cell_heads,
      isBlockedInCell: ex.is_blocked_in_cell,
      emitInstance: ex.emit_instance,
    };
  } catch {
    return null;
  }
}

/** Return the lazily-instantiated `LifePass2Kernel`, or `null` when disabled or unsupported. */
export function getLifePass2Kernel(): LifePass2Kernel | null {
  if (!wasmEnabled) return null;
  if (cachedKernel === null) {
    cachedKernel = buildKernel();
  }
  if (cachedKernel !== null) idleController.touch();
  return cachedKernel;
}
