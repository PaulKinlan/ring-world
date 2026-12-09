// Zero-import synchronous WASM loader for terrain CDLOD `selectTilesInto`.
// Memory layout matches `packages/render/src/terrain/wasm/select-kernel.wat` (11 fixed pages).
import { TERRAIN_SELECT_WASM_B64 } from './wasm/bytes.ts';

export const TERRAIN_SELECT_WASM_MEMORY_PAGES = 11;
export const TERRAIN_SELECT_WASM_MAX_TILES = 8192;
export const TERRAIN_SELECT_WASM_TILE_STRIDE = 9;

const OFF_HDR = 0x0000;
const OFF_CFG = 0x0020;
const OFF_PLANES = 0x0100;
const OFF_OUT_TILES = 0x14000;

export const TERRAIN_SELECT_FLAG_FRUSTUM = 1;
export const TERRAIN_SELECT_FLAG_BOUNDS_QUERY = 2;
export const TERRAIN_SELECT_FLAG_EXPLICIT_BOUNDS = 4;
export const TERRAIN_SELECT_FLAG_HAS_CAP = 8;

export interface TerrainSelectWasmKernel {
  readonly memory: WebAssembly.Memory;
  /** i32 header over bytes 0x0000..0x0010: [status, count, queryLevel, reserved]. */
  readonly hdr: Int32Array;
  /** f64 view over bytes 0x0000..0x0020 (queryTs @ index 2, queryTu @ index 3). */
  readonly queryCoords: Float64Array;
  /** Input parameter vector `cfg[0..25]` @ 0x0020. */
  readonly cfg: Float64Array;
  /** Precomputed 8 frustum planes (32 f64s) @ 0x0100. */
  readonly planes: Float64Array;
  /** Packed SelectedTile output rows (`8192 * 9` f64s) @ 0x14000. */
  readonly outTiles: Float64Array;
  selectBegin(): number;
  selectResume(hasBounds: number, minH: number, maxH: number): number;
}

interface RawKernelExports {
  memory: WebAssembly.Memory;
  select_begin(): number;
  select_resume(hasBounds: number, minH: number, maxH: number): number;
}

/** Decodes embedded base64 `.wasm` bytes without relying on Node `Buffer`. */
export function decodeTerrainSelectWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const B = (
    globalThis as {
      Buffer?: { from(input: string, encoding: string): Uint8Array };
    }
  ).Buffer;
  if (!B) {
    throw new Error(
      'Cannot decode terrain select WASM bytes: neither atob nor Buffer is available',
    );
  }
  const buf = B.from(b64, 'base64');
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

let cachedKernel: TerrainSelectWasmKernel | null | undefined;
let forcedFallbackForTesting = false;

/** Forces the JS fallback path in `selectTilesInto` (testing `workerd` CSP behavior). */
export function setTerrainSelectWasmFallbackForTesting(disabled: boolean): void {
  forcedFallbackForTesting = disabled;
}

function buildKernel(): TerrainSelectWasmKernel | null {
  try {
    const bytes = decodeTerrainSelectWasmBase64(TERRAIN_SELECT_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as RawKernelExports;
    const buf = exp.memory.buffer;
    return {
      memory: exp.memory,
      hdr: new Int32Array(buf, OFF_HDR, 4),
      queryCoords: new Float64Array(buf, OFF_HDR, 4),
      cfg: new Float64Array(buf, OFF_CFG, 26),
      planes: new Float64Array(buf, OFF_PLANES, 32),
      outTiles: new Float64Array(
        buf,
        OFF_OUT_TILES,
        TERRAIN_SELECT_WASM_MAX_TILES * TERRAIN_SELECT_WASM_TILE_STRIDE,
      ),
      selectBegin: exp.select_begin,
      selectResume: exp.select_resume,
    };
  } catch {
    return null;
  }
}

/**
 * Returns the cached synchronous zero-import WASM kernel, or `null` when runtime CSP
 * blocks `new WebAssembly.Module` (e.g., Cloudflare `workerd`).
 */
export function getTerrainSelectWasmKernel(): TerrainSelectWasmKernel | null {
  if (forcedFallbackForTesting) return null;
  if (cachedKernel === undefined) {
    cachedKernel = buildKernel();
  }
  return cachedKernel;
}
