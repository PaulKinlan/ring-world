// Zero-import WebAssembly 60 Hz placement & culling kernel for `packages/render/src/migration-flocks`.
// Static 1-page memory (65,536 B, 0 `memory.grow`, pure-JS `B64_LUT`) with transparent pure-TS fallback.
import { createWasmIdleController, RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import { RENDER_FLOCKS_KERNEL_WASM_B64 } from './bytes.ts';

/** Maximum migratory bird instances supported per single static-memory WASM pack (`320 * 12` f32s). */
export const FLOCKS_WASM_MAX_INSTANCES = 320;

const OFF_COUNTERS = 0;
const OFF_OUT_INSTANCES = 64;

let b64Lut: Int16Array | null = null;

function getB64Lut(): Int16Array {
  if (b64Lut) return b64Lut;
  const lut = new Int16Array(128).fill(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    lut[alphabet.charCodeAt(i)] = i;
  }
  b64Lut = lut;
  return lut;
}

/** Pure-JS RFC 4648 base64 decoder (zero `atob` / Node `Buffer`). */
export function decodeBase64Pure(b64: string): Uint8Array {
  const lut = getB64Lut();
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  const outLen = (len * 3) >> 2;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  let bits = 0;
  let bitCount = 0;
  for (let i = 0; i < len; i++) {
    const code = b64.charCodeAt(i);
    const val = code < 128 ? (lut[code] ?? -1) : -1;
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

function base64DecodedByteLength(b64: string): number {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  return (end * 3) >> 2;
}

let decodedWasmBytes: Uint8Array | null = null;

function getDecodedWasmBytes(): Uint8Array {
  if (!decodedWasmBytes) {
    decodedWasmBytes = decodeBase64Pure(RENDER_FLOCKS_KERNEL_WASM_B64);
  }
  return decodedWasmBytes;
}

/** Exact compiled byte length of `flocks-kernel.wasm` (`<= 4,096 B`). */
export const FLOCKS_KERNEL_WASM_BYTE_LENGTH = base64DecodedByteLength(
  RENDER_FLOCKS_KERNEL_WASM_B64,
);

export interface MigrationFlocksWasmCounters {
  visibleCount: number;
  skeinCount: number;
  thermalCount: number;
  frustumCulledClusters: number;
  excludedOptionBThermals: number;
}

interface FlocksKernelExports {
  readonly memory: WebAssembly.Memory;
  pack_flocks(
    camS: number,
    camU: number,
    camH: number,
    fx: number,
    fy: number,
    fz: number,
    rx: number,
    ry: number,
    rz: number,
    ux: number,
    uy: number,
    uz: number,
    tanHalfX: number,
    tanHalfY: number,
    safeTime: number,
    seedLo: number,
    circM: number,
    hasCirc: number,
    halfWidth: number,
    windowPairs: number,
    intensity: number,
    seasonNorm: number,
    corridorHeading: number,
    maxInstances: number,
    maxDistM: number,
    altCeil: number,
  ): number;
}

interface FlocksWasmInstance {
  readonly exports: FlocksKernelExports;
  readonly counters: Int32Array;
  readonly outInstances: Float32Array;
}

let wasmEnabled = true;
let wasmInitAttempted = false;
let cachedModule: WebAssembly.Module | null = null;
let wasmInstance: FlocksWasmInstance | null = null;

/** Releases the live 64 KiB linear memory instance on idle while retaining the compiled Module. */
export function disposeMigrationFlocksWasmInstance(): void {
  idleCtrl.clear();
  if (wasmInstance) {
    wasmInitAttempted = false;
    wasmInstance = null;
  }
}

const idleCtrl = createWasmIdleController(
  disposeMigrationFlocksWasmInstance,
  RENDER_WASM_TIER1B_IDLE_MS,
);

function ensureInstance(): FlocksWasmInstance | null {
  if (!wasmEnabled) return null;
  if (wasmInitAttempted) {
    if (wasmInstance) idleCtrl.touch();
    return wasmInstance;
  }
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
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(getDecodedWasmBytes() as unknown as BufferSource);
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as unknown as FlocksKernelExports;
    if (!(exp.memory instanceof WebAssembly.Memory) || typeof exp.pack_flocks !== 'function') {
      wasmInstance = null;
      return null;
    }
    const buf = exp.memory.buffer;
    wasmInstance = {
      exports: exp,
      counters: new Int32Array(buf, OFF_COUNTERS, 8),
      outInstances: new Float32Array(buf, OFF_OUT_INSTANCES, FLOCKS_WASM_MAX_INSTANCES * 12),
    };
    idleCtrl.touch();
  } catch {
    wasmInstance = null;
  }
  return wasmInstance;
}

/** True when WebAssembly is supported and `flocks-kernel.wasm` compiles synchronously. */
export function isMigrationFlocksWasmAvailable(): boolean {
  const prev = wasmEnabled;
  wasmEnabled = true;
  const inst = ensureInstance();
  wasmEnabled = prev;
  return inst !== null;
}

/** True when the WASM fast path is enabled and actively compiled. */
export function isMigrationFlocksWasmActive(): boolean {
  return ensureInstance() !== null;
}

/** Enables or disables the WASM fast path (used by parity and fallback tests). */
export function setMigrationFlocksWasmEnabled(enabled: boolean): void {
  wasmEnabled = Boolean(enabled);
}

/** Resets lazy module compilation for unit tests. */
export function resetMigrationFlocksWasmRuntimeForTest(): void {
  idleCtrl.clear();
  wasmEnabled = true;
  wasmInitAttempted = false;
  cachedModule = null;
  wasmInstance = null;
}

/**
 * Runs the 5x5 migration cluster cull + up-to-320-bird trig/pack loop inside WASM.
 * Returns `true` if WASM handled packing, or `false` to use the pure-TS fallback.
 */
export function packMigrationFlocksWasm(
  outInstances: Float32Array,
  outResult: MigrationFlocksWasmCounters,
  camS: number,
  camU: number,
  camH: number,
  fx: number,
  fy: number,
  fz: number,
  rx: number,
  ry: number,
  rz: number,
  ux: number,
  uy: number,
  uz: number,
  tanHalfX: number,
  tanHalfY: number,
  safeTime: number,
  seedLo: number,
  circM: number,
  hasCirc: boolean,
  halfWidth: number,
  windowPairs: number,
  intensity: number,
  seasonNorm: number,
  corridorHeading: number,
  maxInstances: number,
  maxDistM: number,
  altCeil: number,
): boolean {
  const inst = ensureInstance();
  if (!inst || maxInstances > FLOCKS_WASM_MAX_INSTANCES) return false;

  const visible = inst.exports.pack_flocks(
    camS,
    camU,
    camH,
    fx,
    fy,
    fz,
    rx,
    ry,
    rz,
    ux,
    uy,
    uz,
    tanHalfX,
    tanHalfY,
    safeTime,
    seedLo | 0,
    hasCirc ? circM : 0,
    hasCirc ? 1 : 0,
    halfWidth,
    windowPairs,
    intensity,
    seasonNorm,
    corridorHeading,
    maxInstances,
    maxDistM,
    altCeil,
  );

  if (visible > 0) {
    outInstances.set(inst.outInstances.subarray(0, visible * 12));
  }
  outResult.visibleCount = inst.counters[0] ?? 0;
  outResult.skeinCount = inst.counters[1] ?? 0;
  outResult.thermalCount = inst.counters[2] ?? 0;
  outResult.frustumCulledClusters = inst.counters[3] ?? 0;
  outResult.excludedOptionBThermals = inst.counters[4] ?? 0;
  return true;
}
