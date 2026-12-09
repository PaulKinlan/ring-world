// Zero-import synchronous WebAssembly runtime bridge for WingtipTrailsPass placement (#736, #2794).
// Environments blocking runtime Wasm compilation or disabling WebAssembly fall back cleanly to TS.
import { WINGTIP_TRAILS_KERNEL_WASM_B64 } from './bytes.ts';

export const WINGTIP_TRAILS_WASM_MAX_OUT = 512;

const PARAMS_I32_OFFSET = 128;
const OUT_OFFSET = 256;
const OUT_INSTANCE_FLOATS = 16;

interface WingtipTrailsKernelExports {
  readonly mem: WebAssembly.Memory;
  packWingtipTrails(): number;
}

export interface WingtipTrailsWasmRuntime {
  readonly exports: WingtipTrailsKernelExports;
  readonly paramsF64: Float64Array;
  readonly paramsI32: Int32Array;
  readonly outInstances: Float32Array;
}

const B64_LUT = (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

export function decodeWingtipTrailsWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  const out = new Uint8Array(new ArrayBuffer((end * 3) >>> 2));
  let p = 0;
  for (let i = 0; i < end; ) {
    const a = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const b = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const c = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    const d = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (c >= 0) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[p++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, p) as Uint8Array<ArrayBuffer>;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedRuntime: WingtipTrailsWasmRuntime | null | undefined;
let forceTsFallback = false;

export function getWingtipTrailsWasmBytes(): Uint8Array<ArrayBuffer> {
  if (!cachedBytes) {
    cachedBytes = decodeWingtipTrailsWasmBase64(WINGTIP_TRAILS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function setForceWingtipTrailsWasmFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function resetWingtipTrailsWasmCacheForTests(): void {
  cachedRuntime = undefined;
}

export function getWingtipTrailsWasmRuntime(): WingtipTrailsWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (
    typeof WebAssembly !== 'object' ||
    WebAssembly === null ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    cachedRuntime = null;
    return null;
  }
  try {
    const mod = new WebAssembly.Module(getWingtipTrailsWasmBytes());
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as WingtipTrailsKernelExports;
    if (!exp.mem || typeof exp.packWingtipTrails !== 'function') {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    cachedRuntime = {
      exports: exp,
      paramsF64: new Float64Array(buf, 0, 16),
      paramsI32: new Int32Array(buf, PARAMS_I32_OFFSET, 16),
      outInstances: new Float32Array(
        buf,
        OUT_OFFSET,
        WINGTIP_TRAILS_WASM_MAX_OUT * OUT_INSTANCE_FLOATS,
      ),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}
