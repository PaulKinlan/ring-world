// Zero-import WebAssembly runtime & SoA cache bridge for `packages/render/src/brash-ice`.
// Accelerates cold 441-cell square-spiral bathymetry prep/eval and warm 60 Hz anchor
// wrap/packing with static 2-page memory (131,072 B, 0 `memory.grow`, pure-JS `B64_LUT`)
// and transparent pure-TS fallback.
import { RENDER_BRASH_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum grid cells supported by the static 2-page WASM layout (`(2*16+1)^2 = 1089 <= 1096`). */
export const BRASH_WASM_MAX_CELLS = 1096;

/** Maximum packed output instances per single WASM call (`128 * 12` floats). */
export const BRASH_WASM_MAX_PACKED = 128;

const OFF_CAND_CELL_S = 0;
const OFF_CAND_CELL_U = 4384;
const OFF_CAND_ABS_S = 8768;
const OFF_CAND_ABS_U = 17536;
const OFF_CAND_RSPAN = 26304;
const OFF_ACC_CAND_IDX = 35072;
const OFF_ACC_H = 39456;
const OFF_ANC_ABS_S = 48224;
const OFF_ANC_ABS_U = 56992;
const OFF_ANC_ATTR = 65760;
const OFF_OUT_PACKED = 109600;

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

const DECODED_WASM_BYTES = decodeBase64Pure(RENDER_BRASH_KERNEL_WASM_B64);

/** Exact compiled byte length of `brash-kernel.wasm` (`<= 4,096 B`). */
export const BRASH_KERNEL_WASM_BYTE_LENGTH = DECODED_WASM_BYTES.byteLength;

export interface BrashAnchorSnapshot {
  readonly absS: number;
  readonly absU: number;
  readonly baseZ: number;
  readonly halfSpanM: number;
  readonly cosYaw: number;
  readonly sinYaw: number;
  readonly aspect: number;
  readonly pancakeBias: number;
  readonly intensity: number;
  readonly phase01: number;
  readonly depthWeight: number;
  readonly seed01: number;
}

interface BrashKernelExports {
  readonly memory: WebAssembly.Memory;
  prep_cells(
    centerCellS: number,
    centerCellU: number,
    totalCellsS: number,
    cellSizeM: number,
    gridRadius: number,
    C: number,
    halfWidth: number,
    effSpawn: number,
    windowPairs: number,
    seedLo: number,
  ): number;
  eval_cells(accCount: number, seedLo: number, biomeScale: number): number;
  pack_instances(
    anchorCount: number,
    camS: number,
    camU: number,
    C: number,
    farDistSq: number,
    maxInstances: number,
  ): number;
}

interface BrashWasmInstance {
  readonly exports: BrashKernelExports;
  readonly candCellS: Int32Array;
  readonly candCellU: Int32Array;
  readonly candAbsS: Float64Array;
  readonly candAbsU: Float64Array;
  readonly candRSpan: Float64Array;
  readonly accCandIdx: Int32Array;
  readonly accH: Float64Array;
  readonly ancAbsS: Float64Array;
  readonly ancAbsU: Float64Array;
  readonly ancAttr: Float32Array;
  readonly outPacked: Float32Array;
}

interface CacheBackupSoA {
  count: number;
  version: number;
  readonly absS: Float64Array;
  readonly absU: Float64Array;
  readonly attr: Float32Array;
}

let wasmEnabled = true;
let wasmInitAttempted = false;
let wasmInstance: BrashWasmInstance | null = null;

const backups = new WeakMap<object, CacheBackupSoA>();
let nextVersion = 1;
let cachedOwner: object | null = null;
let cachedVersion = -1;

function ensureInstance(): BrashWasmInstance | null {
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
    const exp = inst.exports as unknown as BrashKernelExports;
    if (
      !(exp.memory instanceof WebAssembly.Memory) ||
      typeof exp.prep_cells !== 'function' ||
      typeof exp.eval_cells !== 'function' ||
      typeof exp.pack_instances !== 'function'
    ) {
      wasmInstance = null;
      return null;
    }
    const buf = exp.memory.buffer;
    wasmInstance = {
      exports: exp,
      candCellS: new Int32Array(buf, OFF_CAND_CELL_S, BRASH_WASM_MAX_CELLS),
      candCellU: new Int32Array(buf, OFF_CAND_CELL_U, BRASH_WASM_MAX_CELLS),
      candAbsS: new Float64Array(buf, OFF_CAND_ABS_S, BRASH_WASM_MAX_CELLS),
      candAbsU: new Float64Array(buf, OFF_CAND_ABS_U, BRASH_WASM_MAX_CELLS),
      candRSpan: new Float64Array(buf, OFF_CAND_RSPAN, BRASH_WASM_MAX_CELLS),
      accCandIdx: new Int32Array(buf, OFF_ACC_CAND_IDX, BRASH_WASM_MAX_CELLS),
      accH: new Float64Array(buf, OFF_ACC_H, BRASH_WASM_MAX_CELLS),
      ancAbsS: new Float64Array(buf, OFF_ANC_ABS_S, BRASH_WASM_MAX_CELLS),
      ancAbsU: new Float64Array(buf, OFF_ANC_ABS_U, BRASH_WASM_MAX_CELLS),
      ancAttr: new Float32Array(buf, OFF_ANC_ATTR, BRASH_WASM_MAX_CELLS * 10),
      outPacked: new Float32Array(buf, OFF_OUT_PACKED, BRASH_WASM_MAX_PACKED * 12),
    };
  } catch {
    wasmInstance = null;
  }
  return wasmInstance;
}

/** True when WebAssembly is supported and `brash-kernel.wasm` compiles synchronously. */
export function isBrashIceWasmAvailable(): boolean {
  const prev = wasmEnabled;
  wasmEnabled = true;
  const inst = ensureInstance();
  wasmEnabled = prev;
  return inst !== null;
}

/** True when the WASM fast path is enabled and actively compiled. */
export function isBrashIceWasmActive(): boolean {
  return ensureInstance() !== null;
}

/** Enables or disables the WASM fast path (used by parity and fallback tests). */
export function setBrashIceWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
  cachedOwner = null;
  cachedVersion = -1;
}

/** Resets lazy module compilation and cache ownership for unit tests. */
export function resetBrashIceWasmRuntimeForTest(): void {
  wasmEnabled = true;
  wasmInitAttempted = false;
  wasmInstance = null;
  cachedOwner = null;
  cachedVersion = -1;
}

function getOrAllocBackup(owner: object): CacheBackupSoA {
  let b = backups.get(owner);
  if (!b) {
    b = {
      count: 0,
      version: 0,
      absS: new Float64Array(BRASH_WASM_MAX_CELLS),
      absU: new Float64Array(BRASH_WASM_MAX_CELLS),
      attr: new Float32Array(BRASH_WASM_MAX_CELLS * 10),
    };
    backups.set(owner, b);
  }
  return b;
}

/** Clears cached WASM SoA state for `owner`. */
export function clearBrashIceWasmCache(owner: object): void {
  const b = backups.get(owner);
  if (b) {
    b.count = 0;
    b.version = nextVersion++;
  }
  if (cachedOwner === owner) {
    cachedOwner = null;
    cachedVersion = -1;
  }
}

/** Records a pure-TS cold anchor list into the backup SoA so WASM can resume mid-stream cleanly. */
export function syncBrashIceAnchorsFromTs(
  owner: object,
  anchors: readonly BrashAnchorSnapshot[],
): void {
  const b = getOrAllocBackup(owner);
  const n = Math.min(anchors.length, BRASH_WASM_MAX_CELLS);
  b.count = n;
  for (let i = 0; i < n; i++) {
    const a = anchors[i];
    if (!a) continue;
    b.absS[i] = a.absS;
    b.absU[i] = a.absU;
    const base = i * 10;
    b.attr[base] = a.baseZ;
    b.attr[base + 1] = a.halfSpanM;
    b.attr[base + 2] = a.cosYaw;
    b.attr[base + 3] = a.sinYaw;
    b.attr[base + 4] = a.aspect;
    b.attr[base + 5] = a.pancakeBias;
    b.attr[base + 6] = a.intensity;
    b.attr[base + 7] = a.phase01;
    b.attr[base + 8] = a.depthWeight;
    b.attr[base + 9] = a.seed01;
  }
  b.version = nextVersion++;
  if (cachedOwner === owner) {
    cachedOwner = null;
    cachedVersion = -1;
  }
}

/** Materializes JS `BrashAnchorSnapshot` objects on demand (for callers inspecting `cache.anchors`). */
export function readBrashIceAnchorsForCache(owner: object, target: BrashAnchorSnapshot[]): void {
  target.length = 0;
  const b = backups.get(owner);
  if (!b || b.count <= 0) return;
  for (let i = 0; i < b.count; i++) {
    const base = i * 10;
    target.push({
      absS: b.absS[i] as number,
      absU: b.absU[i] as number,
      baseZ: b.attr[base] as number,
      halfSpanM: b.attr[base + 1] as number,
      cosYaw: b.attr[base + 2] as number,
      sinYaw: b.attr[base + 3] as number,
      aspect: b.attr[base + 4] as number,
      pancakeBias: b.attr[base + 5] as number,
      intensity: b.attr[base + 6] as number,
      phase01: b.attr[base + 7] as number,
      depthWeight: b.attr[base + 8] as number,
      seed01: b.attr[base + 9] as number,
    });
  }
}

export interface BrashColdPrepHandle {
  readonly candCount: number;
  readonly candAbsS: Float64Array;
  readonly candAbsU: Float64Array;
  readonly accCandIdx: Int32Array;
  readonly accH: Float64Array;
  commit(accCount: number): number;
}

/**
 * Prepares candidate proglacial cells inside WASM static memory; returns `null` when WASM is
 * disabled/unavailable so `BrashIceCellCache.sync` uses pure-TS fallback seamlessly.
 */
export function beginBrashIceColdScanWasm(
  owner: object,
  centerCellS: number,
  centerCellU: number,
  totalCellsS: number,
  cellSizeM: number,
  gridRadius: number,
  circumferenceM: number,
  halfWidth: number,
  effectiveSpawn: number,
  windowPairs: number,
  seedLo: number,
  biomeScale: number,
): BrashColdPrepHandle | null {
  const inst = ensureInstance();
  if (!inst || gridRadius > 16) return null;

  const seedSigned = seedLo | 0;
  const candCount = inst.exports.prep_cells(
    centerCellS,
    centerCellU,
    totalCellsS,
    cellSizeM,
    gridRadius,
    circumferenceM,
    halfWidth,
    effectiveSpawn,
    windowPairs,
    seedSigned,
  );

  return {
    candCount,
    candAbsS: inst.candAbsS,
    candAbsU: inst.candAbsU,
    accCandIdx: inst.accCandIdx,
    accH: inst.accH,
    commit(accCount: number): number {
      const anchorCount =
        accCount > 0 ? inst.exports.eval_cells(accCount, seedSigned, biomeScale) : 0;
      const b = getOrAllocBackup(owner);
      b.count = anchorCount;
      if (anchorCount > 0) {
        b.absS.set(inst.ancAbsS.subarray(0, anchorCount));
        b.absU.set(inst.ancAbsU.subarray(0, anchorCount));
        b.attr.set(inst.ancAttr.subarray(0, anchorCount * 10));
      }
      b.version = nextVersion++;
      cachedOwner = owner;
      cachedVersion = b.version;
      return anchorCount;
    },
  };
}

/**
 * Packs cached brash-ice anchors directly in WASM (zero JS objects / wrap calls on warm frames).
 * Returns visible instance count or `-1` when WASM is disabled or unavailable.
 */
export function packBrashIceWasm(
  owner: object,
  out: Float32Array,
  camS: number,
  camU: number,
  circumferenceM: number,
  farDistSq: number,
  maxInstances: number,
): number {
  const inst = ensureInstance();
  if (!inst || maxInstances > BRASH_WASM_MAX_PACKED) return -1;
  const b = backups.get(owner);
  if (!b) return -1;
  if (b.count <= 0) return 0;

  if (cachedOwner !== owner || cachedVersion !== b.version) {
    inst.ancAbsS.set(b.absS.subarray(0, b.count));
    inst.ancAbsU.set(b.absU.subarray(0, b.count));
    inst.ancAttr.set(b.attr.subarray(0, b.count * 10));
    cachedOwner = owner;
    cachedVersion = b.version;
  }

  const visible = inst.exports.pack_instances(
    b.count,
    camS,
    camU,
    circumferenceM,
    farDistSq,
    maxInstances,
  );
  if (visible > 0) {
    out.set(inst.outPacked.subarray(0, visible * 12));
  }
  return visible;
}
