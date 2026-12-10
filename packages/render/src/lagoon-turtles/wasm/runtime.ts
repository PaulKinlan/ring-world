// Zero-import WebAssembly runtime & SoA cache bridge for `packages/render/src/lagoon-turtles`.
// Accelerates cold shallow-reef cell hashing/expansion (`i64` SplitMix64, 0 BigInt allocs)
// and warm 60 Hz distance sorting/packing (`Float32Array` output) using 1 static 64 KiB page
// (0 `memory.grow`, pure-JS `B64_LUT`) with transparent pure-TS fallback.
import { RENDER_TURTLES_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum cached sea-turtle records held in the static 64 KiB linear page. */
export const TURTLES_WASM_MAX_RECORDS = 128;

/** Maximum concentric square shell candidate cells (`+-7` -> 225 <= 256). */
export const TURTLES_WASM_MAX_CANDIDATE_CELLS = 256;

const OFF_CAND_CENTER_S = 0;
const OFF_CAND_CENTER_U = 2048;
const OFF_CAND_CHILD_COUNT = 6144;
const OFF_ACC_CAND_INDEX = 7168;
const OFF_ACC_CENTER_H = 8192;

const OFF_REC_ABS_S = 10240;
const OFF_REC_U = 11264;
const OFF_REC_SUB_H = 12288;
const OFF_REC_SHELL_LEN = 13312;
const OFF_REC_HEADING = 14336;
const OFF_REC_SWIM_SPAN = 15360;
const OFF_REC_STROKE_FREQ = 16384;
const OFF_REC_PHASE = 17408;
const OFF_REC_VARIANT = 18432;
const OFF_REC_SPEED_RAD_S = 19456;
const OFF_REC_DEPTH_VIS = 20480;
const OFF_OUT_PACKED = 24576;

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

const DECODED_WASM_BYTES = decodeBase64Pure(RENDER_TURTLES_KERNEL_WASM_B64);

/** Exact compiled byte length of `turtles-kernel.wasm` (`<= 4,096 B`). */
export const TURTLES_KERNEL_WASM_BYTE_LENGTH = DECODED_WASM_BYTES.byteLength;

export interface TurtleRecordLike {
  absS: number;
  u: number;
  subHM: number;
  shellLenM: number;
  headingRad: number;
  swimSpanM: number;
  strokeFreqHz: number;
  phase: number;
  variant: number;
  speedRadS: number;
  depthVis: number;
}

export interface TurtlesScratchLike {
  readonly packed: Float32Array;
  readonly records: TurtleRecordLike[];
  recordCount: number;
}

interface TurtlesKernelExports {
  readonly memory: WebAssembly.Memory;
  prep_cells(
    camCellS: number,
    camCellU: number,
    cellsAround: number,
    actualCellS: number,
    circumferenceM: number,
    uLimit: number,
    spawnChance: number,
    isReefRich: number,
    windowPairs: number,
    seedLo: number,
    seedHi: number,
  ): number;
  expand_cells(
    accCount: number,
    actualCellS: number,
    circumferenceM: number,
    uLimit: number,
    isReefRich: number,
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

interface TurtlesWasmInstance {
  readonly exports: TurtlesKernelExports;
  readonly candCenterS: Float64Array;
  readonly candCenterU: Float64Array;
  readonly candChildCount: Int32Array;
  readonly accCandIndex: Int32Array;
  readonly accCenterH: Float64Array;
  readonly recAbsS: Float64Array;
  readonly recU: Float64Array;
  readonly recSubH: Float64Array;
  readonly recShellLen: Float64Array;
  readonly recHeading: Float64Array;
  readonly recSwimSpan: Float64Array;
  readonly recStrokeFreq: Float64Array;
  readonly recPhase: Float64Array;
  readonly recVariant: Float64Array;
  readonly recSpeedRadS: Float64Array;
  readonly recDepthVis: Float64Array;
  readonly outPacked: Float32Array;
}

let wasmEnabled = true;
let wasmInitAttempted = false;
let wasmInstance: TurtlesWasmInstance | null = null;

const scratchVersions = new WeakMap<object, number>();
let nextVersion = 1;
let cachedOwner: object | null = null;
let cachedVersion = -1;

function ensureInstance(): TurtlesWasmInstance | null {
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
    const exp = inst.exports as unknown as TurtlesKernelExports;
    if (
      !(exp.memory instanceof WebAssembly.Memory) ||
      typeof exp.prep_cells !== 'function' ||
      typeof exp.expand_cells !== 'function' ||
      typeof exp.pack_instances !== 'function'
    ) {
      wasmInstance = null;
      return null;
    }
    const buf = exp.memory.buffer;
    wasmInstance = {
      exports: exp,
      candCenterS: new Float64Array(buf, OFF_CAND_CENTER_S, TURTLES_WASM_MAX_CANDIDATE_CELLS),
      candCenterU: new Float64Array(buf, OFF_CAND_CENTER_U, TURTLES_WASM_MAX_CANDIDATE_CELLS),
      candChildCount: new Int32Array(buf, OFF_CAND_CHILD_COUNT, TURTLES_WASM_MAX_CANDIDATE_CELLS),
      accCandIndex: new Int32Array(buf, OFF_ACC_CAND_INDEX, TURTLES_WASM_MAX_CANDIDATE_CELLS),
      accCenterH: new Float64Array(buf, OFF_ACC_CENTER_H, TURTLES_WASM_MAX_CANDIDATE_CELLS),
      recAbsS: new Float64Array(buf, OFF_REC_ABS_S, TURTLES_WASM_MAX_RECORDS),
      recU: new Float64Array(buf, OFF_REC_U, TURTLES_WASM_MAX_RECORDS),
      recSubH: new Float64Array(buf, OFF_REC_SUB_H, TURTLES_WASM_MAX_RECORDS),
      recShellLen: new Float64Array(buf, OFF_REC_SHELL_LEN, TURTLES_WASM_MAX_RECORDS),
      recHeading: new Float64Array(buf, OFF_REC_HEADING, TURTLES_WASM_MAX_RECORDS),
      recSwimSpan: new Float64Array(buf, OFF_REC_SWIM_SPAN, TURTLES_WASM_MAX_RECORDS),
      recStrokeFreq: new Float64Array(buf, OFF_REC_STROKE_FREQ, TURTLES_WASM_MAX_RECORDS),
      recPhase: new Float64Array(buf, OFF_REC_PHASE, TURTLES_WASM_MAX_RECORDS),
      recVariant: new Float64Array(buf, OFF_REC_VARIANT, TURTLES_WASM_MAX_RECORDS),
      recSpeedRadS: new Float64Array(buf, OFF_REC_SPEED_RAD_S, TURTLES_WASM_MAX_RECORDS),
      recDepthVis: new Float64Array(buf, OFF_REC_DEPTH_VIS, TURTLES_WASM_MAX_RECORDS),
      outPacked: new Float32Array(buf, OFF_OUT_PACKED, 64 * 12),
    };
  } catch {
    wasmInstance = null;
  }
  return wasmInstance;
}

/** True when WebAssembly is supported and `turtles-kernel.wasm` compiles synchronously. */
export function isLagoonTurtlesWasmAvailable(): boolean {
  const prev = wasmEnabled;
  wasmEnabled = true;
  const inst = ensureInstance();
  wasmEnabled = prev;
  return inst !== null;
}

/** True when the WASM fast path is enabled and actively compiled. */
export function isLagoonTurtlesWasmActive(): boolean {
  return ensureInstance() !== null;
}

/** Enables or disables the WASM fast path (used by parity and fallback tests). */
export function setLagoonTurtlesWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
  cachedOwner = null;
  cachedVersion = -1;
}

/** Resets lazy module compilation and cache ownership for unit tests. */
export function resetLagoonTurtlesWasmRuntimeForTest(): void {
  wasmEnabled = true;
  wasmInitAttempted = false;
  wasmInstance = null;
  cachedOwner = null;
  cachedVersion = -1;
}

/** Bumps scratch cache generation whenever pure-TS repopulates `scratch.records`. */
export function markLagoonTurtlesScratchUpdated(scratch: object): void {
  const ver = nextVersion++;
  scratchVersions.set(scratch, ver);
  cachedOwner = null;
  cachedVersion = -1;
}

function syncScratchRecordsToWasm(inst: TurtlesWasmInstance, scratch: TurtlesScratchLike): void {
  const n = Math.min(scratch.recordCount, TURTLES_WASM_MAX_RECORDS);
  for (let i = 0; i < n; i++) {
    const r = scratch.records[i];
    if (!r) continue;
    inst.recAbsS[i] = r.absS;
    inst.recU[i] = r.u;
    inst.recSubH[i] = r.subHM;
    inst.recShellLen[i] = r.shellLenM;
    inst.recHeading[i] = r.headingRad;
    inst.recSwimSpan[i] = r.swimSpanM;
    inst.recStrokeFreq[i] = r.strokeFreqHz;
    inst.recPhase[i] = r.phase;
    inst.recVariant[i] = r.variant;
    inst.recSpeedRadS[i] = r.speedRadS;
    inst.recDepthVis[i] = r.depthVis;
  }
}

export interface TurtlesColdPrepHandle {
  readonly candCount: number;
  readonly candCenterS: Float64Array;
  readonly candCenterU: Float64Array;
  readonly candChildCount: Int32Array;
  readonly accCandIndex: Int32Array;
  readonly accCenterH: Float64Array;
  commit(accCount: number): number;
}

/**
 * Prepares cold shallow-reef candidate cells inside static WASM linear memory using native `i64`
 * SplitMix64 (`0` BigInt allocations), returning `null` if WASM is disabled or unavailable.
 */
export function beginLagoonTurtlesColdScanWasm(
  scratch: TurtlesScratchLike,
  camCellS: number,
  camCellU: number,
  cellsAround: number,
  actualCellS: number,
  circumferenceM: number,
  uLimit: number,
  spawnChance: number,
  isReefRich: boolean,
  windowPairs: number,
  seed: bigint,
): TurtlesColdPrepHandle | null {
  const inst = ensureInstance();
  if (!inst) return null;

  const seedU64 = BigInt.asUintN(64, seed);
  const seedLo = Number(seedU64 & 0xffffffffn) | 0;
  const seedHi = Number((seedU64 >> 32n) & 0xffffffffn) | 0;
  const richFlag = isReefRich ? 1 : 0;

  const candCount = inst.exports.prep_cells(
    camCellS,
    camCellU,
    cellsAround,
    actualCellS,
    circumferenceM,
    uLimit,
    spawnChance,
    richFlag,
    windowPairs,
    seedLo,
    seedHi,
  );

  return {
    candCount,
    candCenterS: inst.candCenterS,
    candCenterU: inst.candCenterU,
    candChildCount: inst.candChildCount,
    accCandIndex: inst.accCandIndex,
    accCenterH: inst.accCenterH,
    commit(accCount: number): number {
      const recCount =
        accCount > 0
          ? inst.exports.expand_cells(
              accCount,
              actualCellS,
              circumferenceM,
              uLimit,
              richFlag,
              windowPairs,
            )
          : 0;
      scratch.recordCount = recCount;
      for (let i = 0; i < recCount; i++) {
        const rec = scratch.records[i];
        if (!rec) break;
        rec.absS = inst.recAbsS[i] as number;
        rec.u = inst.recU[i] as number;
        rec.subHM = inst.recSubH[i] as number;
        rec.shellLenM = inst.recShellLen[i] as number;
        rec.headingRad = inst.recHeading[i] as number;
        rec.swimSpanM = inst.recSwimSpan[i] as number;
        rec.strokeFreqHz = inst.recStrokeFreq[i] as number;
        rec.phase = inst.recPhase[i] as number;
        rec.variant = inst.recVariant[i] as number;
        rec.speedRadS = inst.recSpeedRadS[i] as number;
        rec.depthVis = inst.recDepthVis[i] as number;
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
 * Packs cached sea-turtle records directly in WASM (zero JS sort/pack on warm frames).
 * Returns visible instance count or `-1` when WASM is disabled/unavailable.
 */
export function packLagoonTurtlesWasm(
  scratch: TurtlesScratchLike,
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

  const clampedCap = Math.min(cap, 64);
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
