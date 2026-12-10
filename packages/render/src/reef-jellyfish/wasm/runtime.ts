// Zero-import WebAssembly runtime & SoA cache bridge for `packages/render/src/reef-jellyfish`.
// Accelerates cold shallow-lagoon cell hashing/expansion (`i64` SplitMix64, 0 BigInt allocs)
// and 60 Hz warm frame distance selection/packing (`f32` SIMD-friendly output) using 1 static
// 64 KiB linear page (0 `memory.grow`, pure-JS `B64_LUT`) with transparent pure-TS fallback.
import { RENDER_JELLYFISH_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum cached jellyfish records held in the 64 KiB static linear page. */
export const JELLYFISH_WASM_MAX_RECORDS = 192;

/** Maximum concentric disc candidate cells in radius `+-7` (`(2*7+1)^2 = 225 <= 256`). */
export const JELLYFISH_WASM_MAX_CANDIDATE_CELLS = 256;

const OFF_CAND_BLOOM_S = 0;
const OFF_CAND_BLOOM_U = 2048;
const OFF_CAND_CHILD_COUNT = 6144;
const OFF_ACC_CAND_INDEX = 7168;
const OFF_ACC_H_C = 8192;

const OFF_REC_ABS_S = 10240;
const OFF_REC_U = 11776;
const OFF_REC_SUB_H = 13312;
const OFF_REC_DRIFT_SPAN = 14848;
const OFF_REC_BELL_SIZE = 16384;
const OFF_REC_PHASE = 17920;
const OFF_REC_PULSE_FREQ = 19456;
const OFF_REC_DRIFT_ANGLE = 20992;
const OFF_REC_VARIANT = 22528;
const OFF_OUT_PACKED = 28672;

// Pure-JS base64 decoder lookup table (zero `atob` or Node `Buffer` dependency).
const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

/** Pure-JS RFC 4648 base64 decoder (zero `atob` / Node `Buffer`). */
export function decodeBase64Pure(b64: string): Uint8Array {
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  const outLen = (len * 3) >> 2;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  let bits = 0;
  let bitCount = 0;
  for (let i = 0; i < len; i++) {
    const code = b64.charCodeAt(i);
    const val = code < 128 ? (B64_LUT[code] ?? -1) : -1;
    if (val < 0) continue;
    bits = (bits << 6) | val;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      out[outPos++] = (bits >>> bitCount) & 0xff;
    }
  }
  return outPos === outLen ? out : out.subarray(0, outPos);
}

const DECODED_WASM_BYTES = decodeBase64Pure(RENDER_JELLYFISH_KERNEL_WASM_B64);

/** Exact byte length of compiled `jellyfish-kernel.wasm` (`<= 4,096 B`). */
export const JELLYFISH_KERNEL_WASM_BYTE_LENGTH = DECODED_WASM_BYTES.byteLength;

export interface JellyfishRecordLike {
  absS: number;
  u: number;
  subHM: number;
  driftSpanM: number;
  bellSizeM: number;
  phase: number;
  pulseFreqHz: number;
  driftAngleRad: number;
  variant: number;
}

export interface JellyfishScratchLike {
  readonly packed: Float32Array;
  readonly records: JellyfishRecordLike[];
  recordCount: number;
}

interface JellyfishKernelExports {
  readonly memory: WebAssembly.Memory;
  prep_cells(
    camCellS: number,
    camCellU: number,
    cellsAround: number,
    actualCellS: number,
    circumferenceM: number,
    uLimit: number,
    spawnThresh: number,
    maxPerBloom: number,
    windowPairs: number,
    seedLo: number,
    seedHi: number,
  ): number;
  expand_blooms(
    accCount: number,
    circumferenceM: number,
    uLimit: number,
    maxPerBloom: number,
    windowPairs: number,
  ): number;
  pack_instances(
    recCount: number,
    camAbsS: number,
    camU: number,
    circumferenceM: number,
    maxR: number,
    cap: number,
  ): number;
}

interface JellyfishWasmInstance {
  readonly exports: JellyfishKernelExports;
  readonly candBloomS: Float64Array;
  readonly candBloomU: Float64Array;
  readonly candChildCount: Int32Array;
  readonly accCandIndex: Int32Array;
  readonly accHC: Float64Array;
  readonly recAbsS: Float64Array;
  readonly recU: Float64Array;
  readonly recSubH: Float64Array;
  readonly recDriftSpan: Float64Array;
  readonly recBellSize: Float64Array;
  readonly recPhase: Float64Array;
  readonly recPulseFreq: Float64Array;
  readonly recDriftAngle: Float64Array;
  readonly recVariant: Float64Array;
  readonly outPacked: Float32Array;
}

let wasmEnabled = true;
let wasmInitAttempted = false;
let wasmInstance: JellyfishWasmInstance | null = null;

const scratchVersions = new WeakMap<object, number>();
let nextVersion = 1;
let cachedOwner: object | null = null;
let cachedVersion = -1;

function ensureInstance(): JellyfishWasmInstance | null {
  if (!wasmEnabled) return null;
  if (wasmInitAttempted) return wasmInstance;
  wasmInitAttempted = true;
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    wasmInstance = null;
    return null;
  }
  try {
    const mod = new WebAssembly.Module(DECODED_WASM_BYTES as unknown as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as JellyfishKernelExports;
    if (
      !(exp.memory instanceof WebAssembly.Memory) ||
      typeof exp.prep_cells !== 'function' ||
      typeof exp.expand_blooms !== 'function' ||
      typeof exp.pack_instances !== 'function'
    ) {
      wasmInstance = null;
      return null;
    }
    const buf = exp.memory.buffer;
    wasmInstance = {
      exports: exp,
      candBloomS: new Float64Array(buf, OFF_CAND_BLOOM_S, JELLYFISH_WASM_MAX_CANDIDATE_CELLS),
      candBloomU: new Float64Array(buf, OFF_CAND_BLOOM_U, JELLYFISH_WASM_MAX_CANDIDATE_CELLS),
      candChildCount: new Int32Array(buf, OFF_CAND_CHILD_COUNT, JELLYFISH_WASM_MAX_CANDIDATE_CELLS),
      accCandIndex: new Int32Array(buf, OFF_ACC_CAND_INDEX, JELLYFISH_WASM_MAX_CANDIDATE_CELLS),
      accHC: new Float64Array(buf, OFF_ACC_H_C, JELLYFISH_WASM_MAX_CANDIDATE_CELLS),
      recAbsS: new Float64Array(buf, OFF_REC_ABS_S, JELLYFISH_WASM_MAX_RECORDS),
      recU: new Float64Array(buf, OFF_REC_U, JELLYFISH_WASM_MAX_RECORDS),
      recSubH: new Float64Array(buf, OFF_REC_SUB_H, JELLYFISH_WASM_MAX_RECORDS),
      recDriftSpan: new Float64Array(buf, OFF_REC_DRIFT_SPAN, JELLYFISH_WASM_MAX_RECORDS),
      recBellSize: new Float64Array(buf, OFF_REC_BELL_SIZE, JELLYFISH_WASM_MAX_RECORDS),
      recPhase: new Float64Array(buf, OFF_REC_PHASE, JELLYFISH_WASM_MAX_RECORDS),
      recPulseFreq: new Float64Array(buf, OFF_REC_PULSE_FREQ, JELLYFISH_WASM_MAX_RECORDS),
      recDriftAngle: new Float64Array(buf, OFF_REC_DRIFT_ANGLE, JELLYFISH_WASM_MAX_RECORDS),
      recVariant: new Float64Array(buf, OFF_REC_VARIANT, JELLYFISH_WASM_MAX_RECORDS),
      outPacked: new Float32Array(buf, OFF_OUT_PACKED, 96 * 12),
    };
  } catch {
    wasmInstance = null;
  }
  return wasmInstance;
}

/** True when WebAssembly is supported and `jellyfish-kernel.wasm` compiles synchronously. */
export function isReefJellyfishWasmAvailable(): boolean {
  const prev = wasmEnabled;
  wasmEnabled = true;
  const inst = ensureInstance();
  wasmEnabled = prev;
  return inst !== null;
}

/** True when the WASM fast path is enabled and actively compiled. */
export function isReefJellyfishWasmActive(): boolean {
  return ensureInstance() !== null;
}

/** Enables or disables the WASM fast path (used by parity and fallback tests). */
export function setReefJellyfishWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
  cachedOwner = null;
  cachedVersion = -1;
}

/** Resets lazy module compilation and cache ownership for unit tests. */
export function resetReefJellyfishWasmRuntimeForTest(): void {
  wasmEnabled = true;
  wasmInitAttempted = false;
  wasmInstance = null;
  cachedOwner = null;
  cachedVersion = -1;
}

/** Bumps scratch cache generation whenever pure-TS repopulates `scratch.records`. */
export function markReefJellyfishScratchUpdated(scratch: object): void {
  const ver = nextVersion++;
  scratchVersions.set(scratch, ver);
  cachedOwner = null;
  cachedVersion = -1;
}

function syncScratchRecordsToWasm(
  inst: JellyfishWasmInstance,
  scratch: JellyfishScratchLike,
): void {
  const n = Math.min(scratch.recordCount, JELLYFISH_WASM_MAX_RECORDS);
  for (let i = 0; i < n; i++) {
    const r = scratch.records[i];
    if (!r) continue;
    inst.recAbsS[i] = r.absS;
    inst.recU[i] = r.u;
    inst.recSubH[i] = r.subHM;
    inst.recDriftSpan[i] = r.driftSpanM;
    inst.recBellSize[i] = r.bellSizeM;
    inst.recPhase[i] = r.phase;
    inst.recPulseFreq[i] = r.pulseFreqHz;
    inst.recDriftAngle[i] = r.driftAngleRad;
    inst.recVariant[i] = r.variant;
  }
}

export interface JellyfishColdPrepHandle {
  readonly candCount: number;
  readonly candBloomS: Float64Array;
  readonly candBloomU: Float64Array;
  readonly candChildCount: Int32Array;
  readonly accCandIndex: Int32Array;
  readonly accHC: Float64Array;
  commit(accCount: number): number;
}

/**
 * Prepares cold shallow-lagoon candidates inside static WASM linear memory using native `i64`
 * SplitMix64 (`0` BigInt allocations), returning `null` if WASM is disabled or unavailable.
 */
export function beginReefJellyfishColdScanWasm(
  scratch: JellyfishScratchLike,
  camCellS: number,
  camCellU: number,
  cellsAround: number,
  actualCellS: number,
  circumferenceM: number,
  uLimit: number,
  spawnThreshold: number,
  maxPerBloom: number,
  windowPairs: number,
  seed: bigint,
): JellyfishColdPrepHandle | null {
  const inst = ensureInstance();
  if (!inst) return null;

  const seedU64 = BigInt.asUintN(64, seed);
  const seedLo = Number(seedU64 & 0xffffffffn) | 0;
  const seedHi = Number((seedU64 >> 32n) & 0xffffffffn) | 0;

  const candCount = inst.exports.prep_cells(
    camCellS,
    camCellU,
    cellsAround,
    actualCellS,
    circumferenceM,
    uLimit,
    spawnThreshold,
    maxPerBloom,
    windowPairs,
    seedLo,
    seedHi,
  );

  return {
    candCount,
    candBloomS: inst.candBloomS,
    candBloomU: inst.candBloomU,
    candChildCount: inst.candChildCount,
    accCandIndex: inst.accCandIndex,
    accHC: inst.accHC,
    commit(accCount: number): number {
      const recCount =
        accCount > 0
          ? inst.exports.expand_blooms(accCount, circumferenceM, uLimit, maxPerBloom, windowPairs)
          : 0;
      scratch.recordCount = recCount;
      // Populate preallocated JS record objects so readers/fallbacks observe exact records.
      for (let i = 0; i < recCount; i++) {
        const rec = scratch.records[i];
        if (!rec) break;
        rec.absS = inst.recAbsS[i] as number;
        rec.u = inst.recU[i] as number;
        rec.subHM = inst.recSubH[i] as number;
        rec.driftSpanM = inst.recDriftSpan[i] as number;
        rec.bellSizeM = inst.recBellSize[i] as number;
        rec.phase = inst.recPhase[i] as number;
        rec.pulseFreqHz = inst.recPulseFreq[i] as number;
        rec.driftAngleRad = inst.recDriftAngle[i] as number;
        rec.variant = inst.recVariant[i] as number;
      }
      const ver = nextVersion++;
      scratchVersions.set(scratch, ver);
      cachedOwner = scratch;
      cachedVersion = ver;
      return recCount;
    },
  };
}

/**
 * Packs cached jellyfish records directly in WASM (zero JS loop / sort on warm frames).
 * Returns visible instance count or `-1` when WASM is disabled/unavailable.
 */
export function packReefJellyfishWasm(
  scratch: JellyfishScratchLike,
  camAbsS: number,
  camU: number,
  circumferenceM: number,
  maxR: number,
  cap: number,
): number {
  const inst = ensureInstance();
  if (!inst) return -1;

  const ver = scratchVersions.get(scratch) ?? -1;
  if (cachedOwner !== scratch || cachedVersion !== ver || ver < 0) {
    syncScratchRecordsToWasm(inst, scratch);
    const activeVer = ver >= 0 ? ver : nextVersion++;
    if (ver < 0) scratchVersions.set(scratch, activeVer);
    cachedOwner = scratch;
    cachedVersion = activeVer;
  }

  const clampedCap = Math.min(cap, 96);
  const visible = inst.exports.pack_instances(
    scratch.recordCount,
    camAbsS,
    camU,
    circumferenceM,
    maxR,
    clampedCap,
  );
  if (visible > 0) {
    scratch.packed.set(inst.outPacked.subarray(0, visible * 12));
  }
  return visible;
}
