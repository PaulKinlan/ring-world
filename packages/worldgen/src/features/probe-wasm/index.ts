// Synchronous zero-import WAT/WASM runtime bridge for `collectBlockWaterfalls`
// (`packages/worldgen/src/features/probe-wasm/index.ts`).
//
// `probe-waterfall-kernel.wasm` is 230 bytes (<= 4,096 B cap) with static fixed 2-page
// linear memory (131,072 B, never grown) so `new WebAssembly.Module` compiles synchronously
// across Node, browser Workers, and main threads. Environments blocking runtime WebAssembly
// compilation fall back transparently to pure TypeScript.
import { PROBE_WATERFALL_KERNEL_WASM_B64 } from './bytes.ts';

export const PROBE_WATERFALL_CHUNK_SEGS = 4096;
/** Measured Node V8-JIT crossover where chunked WASM prefiltering beats TS (~1.8x at n=64, ~2.5x at n>=512). */
export const PROBE_WATERFALL_WASM_MIN_SEGS = 64;

const FLAGS_BYTE_OFFSET = 0;
const SA_BYTE_OFFSET = 4096;
const SB_BYTE_OFFSET = 36864;
const OUT_IDX_BYTE_OFFSET = 69632;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

export function decodeProbeWasmB64(b64: string): Uint8Array<ArrayBuffer> {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  const outLen = (end * 3) >> 2;
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let p = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < end; i++) {
    const code = b64.charCodeAt(i);
    const val = code < 128 ? (B64_LUT[code] ?? -1) : -1;
    if (val < 0) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[p++] = (acc >> bits) & 0xff;
    }
  }
  return out;
}

interface ProbeWaterfallKernelExports {
  mem: WebAssembly.Memory;
  filterWaterfallCandidates(n: number, dryMask: number, minDrop: number): number;
}

export interface ProbeWaterfallWasmRuntime {
  readonly mem: WebAssembly.Memory;
  readonly filterWaterfallCandidates: (n: number, dryMask: number, minDrop: number) => number;
  readonly flags: Uint8Array;
  readonly sa: Float64Array;
  readonly sb: Float64Array;
  readonly outIdx: Int32Array;
}

const PROBE_WATERFALL_IDLE_RELEASE_MS = 250;

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null | undefined;
let cachedRuntime: ProbeWaterfallWasmRuntime | null | undefined;
let idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let forceTsFallback = false;

/** Toggle pure-TS waterfall fallback (used by parity tests). */
export function setForceProbeWaterfallTsFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

function clearIdleReleaseTimer(): void {
  if (idleReleaseTimer !== null) {
    clearTimeout(idleReleaseTimer);
    idleReleaseTimer = null;
  }
}

/** Releases the 2-page waterfall filter WASM instance while keeping the compiled Module cached. */
export function disposeProbeWaterfallWasmInstance(): void {
  clearIdleReleaseTimer();
  cachedRuntime = undefined;
}

function scheduleIdleRelease(): void {
  clearIdleReleaseTimer();
  if (typeof setTimeout !== 'function') return;
  const timer = setTimeout(() => {
    idleReleaseTimer = null;
    cachedRuntime = undefined;
  }, PROBE_WATERFALL_IDLE_RELEASE_MS);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  idleReleaseTimer = timer;
}

export function getProbeWaterfallKernelWasmBytes(): Uint8Array<ArrayBuffer> {
  if (!cachedBytes) {
    cachedBytes = decodeProbeWasmB64(PROBE_WATERFALL_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

function getProbeWaterfallModule(): WebAssembly.Module | null {
  if (cachedModule !== undefined) return cachedModule;
  if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
    cachedModule = null;
    return null;
  }
  try {
    cachedModule = new WebAssembly.Module(getProbeWaterfallKernelWasmBytes());
    return cachedModule;
  } catch {
    cachedModule = null;
    return null;
  }
}

function initRuntime(): ProbeWaterfallWasmRuntime | null {
  const mod = getProbeWaterfallModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as ProbeWaterfallKernelExports;
    const buf = exports.mem.buffer;
    return {
      mem: exports.mem,
      filterWaterfallCandidates: exports.filterWaterfallCandidates,
      flags: new Uint8Array(buf, FLAGS_BYTE_OFFSET, PROBE_WATERFALL_CHUNK_SEGS),
      sa: new Float64Array(buf, SA_BYTE_OFFSET, PROBE_WATERFALL_CHUNK_SEGS),
      sb: new Float64Array(buf, SB_BYTE_OFFSET, PROBE_WATERFALL_CHUNK_SEGS),
      outIdx: new Int32Array(buf, OUT_IDX_BYTE_OFFSET, PROBE_WATERFALL_CHUNK_SEGS),
    };
  } catch {
    return null;
  }
}

export function isProbeWaterfallWasmAvailable(): boolean {
  if (forceTsFallback) return false;
  return getProbeWaterfallModule() !== null;
}

/**
 * Returns the fixed-memory synchronous WASM runtime for `collectBlockWaterfalls`, or `null`
 * when TS fallback is forced or WebAssembly compilation is unavailable.
 */
export function getProbeWaterfallWasmRuntime(): ProbeWaterfallWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime === undefined) {
    cachedRuntime = initRuntime();
  }
  if (!cachedRuntime) return null;
  scheduleIdleRelease();
  return cachedRuntime;
}
