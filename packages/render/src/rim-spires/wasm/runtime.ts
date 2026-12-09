// Zero-import, static 1-page WebAssembly runtime & TS-parity wrapper for Rim-Spires placement (#736).
import type { RingSpec } from '@arcward/core';
import { TILE_BASE_M } from '@arcward/core';
import type { RimSpiresPackResult, RimSpiresPackScratch } from '../placement.ts';
import { RIM_SPIRES_KERNEL_WASM_B64 } from './bytes.ts';

const PAGE_BYTES = 65_536;
const MAX_INSTANCES = 128;
const INSTANCE_FLOATS = 16;

// Offsets inside static 1-page (65,536 B) WASM linear memory (must match spires-kernel.wat).
const OFF_PALETTES = 0;
const OFF_OUT_COUNTS = 128;
const OFF_OUT_INSTANCES = 256;

const SPIRE_PALETTES: readonly (readonly [number, number, number])[] = [
  [0.24, 0.27, 0.33],
  [0.32, 0.31, 0.29],
  [0.36, 0.28, 0.23],
  [0.26, 0.3, 0.31],
];

// Self-contained base64 decoder LUT (no `atob` / `Buffer` dependency in render worker/Node).
const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

export function decodeRimSpiresWasmBase64(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const len = clean.length;
  if (len === 0 || (len & 3) !== 0) {
    throw new Error(`Invalid base64 WASM payload length: ${len}`);
  }
  let pad = 0;
  if (clean.charCodeAt(len - 1) === 61) pad++;
  if (clean.charCodeAt(len - 2) === 61) pad++;
  const outLen = (len >> 2) * 3 - pad;
  const out = new Uint8Array(outLen);
  let oi = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = B64_LUT[clean.charCodeAt(i)] ?? -1;
    const c1 = B64_LUT[clean.charCodeAt(i + 1)] ?? -1;
    const c2Raw = clean.charCodeAt(i + 2);
    const c3Raw = clean.charCodeAt(i + 3);
    const c2 = c2Raw === 61 ? 0 : (B64_LUT[c2Raw] ?? -1);
    const c3 = c3Raw === 61 ? 0 : (B64_LUT[c3Raw] ?? -1);
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      throw new Error(`Invalid base64 character at offset ${i}`);
    }
    const v = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[oi++] = (v >>> 16) & 0xff;
    if (c2Raw !== 61 && oi < outLen) out[oi++] = (v >>> 8) & 0xff;
    if (c3Raw !== 61 && oi < outLen) out[oi++] = v & 0xff;
  }
  return out;
}

interface SpiresWasmExports {
  readonly mem: WebAssembly.Memory;
  readonly packSpires: (
    C: number,
    halfW: number,
    rimH: number,
    cellsAroundF: number,
    actualCellS: number,
    spanCells: number,
    airThickM: number,
    hasClouds: number,
    baseCloudAlpha: number,
    baseInwardDepthM: number,
    hazeDistRefM: number,
    seedU32: number,
    camTs0: number,
    camS: number,
    camU: number,
    camCellSF: number,
    fwdS: number,
    fwdU: number,
    coneCos: number,
    closeKeepSq: number,
    maxInstances: number,
  ) => number;
}

interface SpiresWasmRuntime {
  readonly exports: SpiresWasmExports;
  readonly outCounts: Int32Array;
  readonly outInstances: Float32Array;
}

let cachedBytes: Uint8Array | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: SpiresWasmRuntime | null = null;
let compileFailed = false;
let disabledForTest = false;

export function getRimSpiresWasmBytes(): Uint8Array {
  if (!cachedBytes) {
    cachedBytes = decodeRimSpiresWasmBase64(RIM_SPIRES_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function setRimSpiresWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetRimSpiresWasmForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  compileFailed = false;
  disabledForTest = false;
}

export function getRimSpiresWasmModule(): WebAssembly.Module | null {
  if (disabledForTest || compileFailed || typeof WebAssembly !== 'object') return null;
  if (cachedModule) return cachedModule;
  try {
    const raw = getRimSpiresWasmBytes();
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    cachedModule = new WebAssembly.Module(copy);
    return cachedModule;
  } catch {
    compileFailed = true;
    return null;
  }
}

function getRimSpiresWasmRuntime(): SpiresWasmRuntime | null {
  if (disabledForTest || compileFailed || typeof WebAssembly !== 'object') return null;
  if (cachedRuntime) return cachedRuntime;
  const mod = getRimSpiresWasmModule();
  if (!mod) return null;
  try {
    if (WebAssembly.Module.imports(mod).length !== 0) {
      compileFailed = true;
      return null;
    }
    const inst = new WebAssembly.Instance(mod, {});
    const ex = inst.exports as unknown as Partial<SpiresWasmExports>;
    if (
      !(ex.mem instanceof WebAssembly.Memory) ||
      ex.mem.buffer.byteLength !== PAGE_BYTES ||
      typeof ex.packSpires !== 'function'
    ) {
      compileFailed = true;
      return null;
    }
    const buf = ex.mem.buffer;
    const palettes = new Float64Array(buf, OFF_PALETTES, 16);
    for (let i = 0; i < SPIRE_PALETTES.length; i++) {
      const p = SPIRE_PALETTES[i];
      if (!p) continue;
      const base = i * 4;
      palettes[base] = p[0];
      palettes[base + 1] = p[1];
      palettes[base + 2] = p[2];
      palettes[base + 3] = 0;
    }
    cachedRuntime = {
      exports: ex as SpiresWasmExports,
      outCounts: new Int32Array(buf, OFF_OUT_COUNTS, 2),
      outInstances: new Float32Array(buf, OFF_OUT_INSTANCES, MAX_INSTANCES * INSTANCE_FLOATS),
    };
    return cachedRuntime;
  } catch {
    compileFailed = true;
    return null;
  }
}

/**
 * Executes the WASM Rim-Spires placement kernel or returns `null` to trigger the pure TS
 * fallback path identically.
 */
export function packRimSpiresWasm(
  _ring: RingSpec,
  scratch: RimSpiresPackScratch,
  C: number,
  halfW: number,
  rimH: number,
  cellsAround: number,
  actualCellS: number,
  spanCells: number,
  airThickM: number,
  hasClouds: boolean,
  baseCloudAlpha: number,
  baseInwardDepthM: number,
  hazeDistRefM: number,
  seedU32: number,
  camTs0: number,
  camS: number,
  camU: number,
  camCellS: number,
  fwdS: number,
  fwdU: number,
  coneCos: number,
  closeKeepSq: number,
  maxInstances: number,
  outResult?: RimSpiresPackResult,
): number | null {
  if (
    maxInstances > MAX_INSTANCES ||
    cellsAround > 0x7fff_ffff ||
    Math.abs(camCellS) > 1e14 ||
    Math.abs(camTs0 * TILE_BASE_M + camS) > C * 1.1
  ) {
    return null;
  }
  if (maxInstances <= 0) return 0;

  const rt = getRimSpiresWasmRuntime();
  if (!rt) return null;

  const count = rt.exports.packSpires(
    C,
    halfW,
    rimH,
    cellsAround,
    actualCellS,
    spanCells,
    airThickM,
    hasClouds ? 1 : 0,
    baseCloudAlpha,
    baseInwardDepthM,
    hazeDistRefM,
    seedU32,
    camTs0,
    camS,
    camU,
    camCellS,
    fwdS,
    fwdU,
    coneCos,
    closeKeepSq,
    maxInstances,
  );

  if (count > 0) {
    scratch.instances.set(rt.outInstances.subarray(0, count * INSTANCE_FLOATS));
  }
  if (outResult) {
    outResult.totalCount = count;
    outResult.spinwardCount = rt.outCounts[0] ?? 0;
    outResult.antispinwardCount = rt.outCounts[1] ?? 0;
  }
  return count;
}
