// Shared zero-dependency AudioWorklet-safe base64 decoder and lazy synchronous
// WebAssembly.Module cache for `@arcward/audio` (`<= 4,096 B` kernels, 0 imports).

const B64_LOOKUP = /* @__PURE__ */ (() => {
  const table = new Int8Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    table[chars.charCodeAt(i)] = i;
  }
  return table;
})();

/** Decodes standard base64 into bytes without relying on `atob` or Node `Buffer`. */
export function decodeWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61) len--;
  const out = new Uint8Array(new ArrayBuffer((len * 3) >>> 2));
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const c2 = i + 2 < len ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < len ? b64.charCodeAt(i + 3) : 65;
    const a = c0 < 128 ? (B64_LOOKUP[c0] ?? -1) : -1;
    const b = c1 < 128 ? (B64_LOOKUP[c1] ?? -1) : -1;
    const c = c2 < 128 ? (B64_LOOKUP[c2] ?? -1) : -1;
    const d = c3 < 128 ? (B64_LOOKUP[c3] ?? -1) : -1;
    if (a < 0 || b < 0 || c < 0 || d < 0) {
      throw new Error('Invalid base64 character in embedded audio WASM module');
    }
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    out[p++] = (triple >>> 16) & 0xff;
    if (i + 2 < len) out[p++] = (triple >>> 8) & 0xff;
    if (i + 3 < len) out[p++] = triple & 0xff;
  }
  return out;
}

export function decodedBase64ByteLength(b64: string): number {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  return (end * 3) >> 2;
}

export interface WasmMemoryViews {
  readonly instance: WebAssembly.Instance;
  readonly memory: WebAssembly.Memory;
  readonly buffer: ArrayBuffer;
  readonly u8: Uint8Array;
  readonly i32: Int32Array;
  readonly u32: Uint32Array;
  readonly f32: Float32Array;
  readonly f64: Float64Array;
}

interface CachedWasmKernel {
  readonly byteLength: number;
  getBytes(): Uint8Array<ArrayBuffer>;
  getModule(): WebAssembly.Module | null;
  isAvailable(): boolean;
  setDisabledForTest(disabled: boolean): void;
  isDisabledForTest(): boolean;
  resetForTests(): void;
  instantiate(): WasmMemoryViews | null;
}

/**
 * Creates a lazily compiled synchronous `WebAssembly.Module` loader for a `<= 4,096 B`
 * zero-import audio kernel. Never compiles at module import time (Design 70 §4).
 */
export function createCachedWasmKernel(b64: string): CachedWasmKernel {
  let bytes: Uint8Array<ArrayBuffer> | null = null;
  let mod: WebAssembly.Module | null | undefined;
  let disabled = false;
  const byteLength = decodedBase64ByteLength(b64);

  const getBytes = (): Uint8Array<ArrayBuffer> => {
    if (!bytes) bytes = decodeWasmBase64(b64);
    return bytes;
  };

  const getModule = (): WebAssembly.Module | null => {
    if (disabled) return null;
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
      return null;
    }
    if (mod !== undefined) return mod;
    try {
      mod = new WebAssembly.Module(getBytes() as Uint8Array<ArrayBuffer>);
      return mod;
    } catch {
      mod = null;
      return null;
    }
  };

  return {
    byteLength,
    getBytes,
    getModule,
    isAvailable: () => getModule() !== null,
    setDisabledForTest: (flag: boolean) => {
      disabled = flag;
    },
    isDisabledForTest: () => disabled,
    resetForTests: () => {
      disabled = false;
      mod = undefined;
    },
    instantiate: (): WasmMemoryViews | null => {
      const m = getModule();
      if (!m) return null;
      try {
        const instance = new WebAssembly.Instance(m, {});
        const memory = instance.exports.mem as WebAssembly.Memory | undefined;
        if (!(memory instanceof WebAssembly.Memory)) return null;
        const buffer = memory.buffer;
        return {
          instance,
          memory,
          buffer,
          u8: new Uint8Array(buffer),
          i32: new Int32Array(buffer),
          u32: new Uint32Array(buffer),
          f32: new Float32Array(buffer),
          f64: new Float64Array(buffer),
        };
      } catch {
        return null;
      }
    },
  };
}
