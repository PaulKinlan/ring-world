// Synchronous zero-import WAT/WASM runner for `packPlantTile` (`residency.ts`) and
// `interleaveTreeVertices` (`meshes.ts`). Compiles < 4 KiB bytecode synchronously once per realm
// via `new WebAssembly.Module` and returns `null`/`-1` seamlessly when WebAssembly is disallowed
// (`workerd` CSP) so callers fall back transparently to pure-TS implementations.
import { PLANT_INSTANCE_FLOATS, type PlantTile, type TreeMesh } from '@arcward/core';
import { TREES_KERNEL_WASM_B64, TREES_KERNEL_WASM_BYTES } from './wasm/bytes.ts';

export interface PackedTileMetaLike {
  count: number;
  minH: number;
  maxH: number;
  variantMaskLo: number;
  variantMaskHi: number;
}

const WASM_PAGE_BYTES = 65_536;
const CFG_BYTES = 128;
const LUT_SPECIES_CAP = 128;
const LUT_BYTES = LUT_SPECIES_CAP * 4 * 4; // 128 species * 4 variants * 4 B = 2,048 B
const TREE_VERTEX_FLOATS = 8;
const PACKED_U32S = 4;

let moduleAttempted = false;
let compiledModule: WebAssembly.Module | null = null;
let runnerAttempted = false;
let cachedRunner: TreesWasmRunner | null = null;
let wasmEnabled = true;

/** Test helper verifying transparent pure-TS fallback (`workerd` / CSP without WASM). */
export function setTreesWasmEnabledForTests(enabled: boolean): void {
  wasmEnabled = enabled;
}

function decodeBase64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const buf = Buffer.from(b64, 'base64');
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

/**
 * Compiles the `<= 4,096 B` zero-import trees WASM module synchronously once per realm.
 * Returns `null` cleanly if WebAssembly compilation is unavailable or blocked.
 */
export function getTreesWasmModule(): WebAssembly.Module | null {
  if (moduleAttempted) return compiledModule;
  moduleAttempted = true;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      return null;
    }
    const bytes = decodeBase64Bytes(TREES_KERNEL_WASM_B64);
    if (bytes.byteLength !== TREES_KERNEL_WASM_BYTES) {
      return null;
    }
    compiledModule = new WebAssembly.Module(bytes);
  } catch {
    compiledModule = null;
  }
  return compiledModule;
}

export function isTreesWasmSupported(): boolean {
  return wasmEnabled && getRunner() !== null;
}

function align8(n: number): number {
  return (n + 7) & ~7;
}

interface TreesWasmRunner {
  packPlantTile(
    tile: PlantTile,
    rawCount: number,
    maxByOut: number,
    out: Uint32Array,
    variantSlotOf: (species: number, variant: number) => number,
  ): PackedTileMetaLike | null;
  interleaveTreeVertices(mesh: TreeMesh, vertexCount: number, out: Float32Array): number;
}

function createRunner(): TreesWasmRunner | null {
  const mod = getTreesWasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod, {});
    const memory = inst.exports.memory as WebAssembly.Memory | undefined;
    const packStepFn = inst.exports.pack_plant_tile_step as
      | ((cfgPtr: number) => number)
      | undefined;
    const interleaveFn = inst.exports.interleave_tree_vertices as
      | ((
          vertexCount: number,
          normLen: number,
          attrsLen: number,
          posPtr: number,
          normPtr: number,
          attrsPtr: number,
          outPtr: number,
        ) => number)
      | undefined;

    if (
      !(memory instanceof WebAssembly.Memory) ||
      typeof packStepFn !== 'function' ||
      typeof interleaveFn !== 'function'
    ) {
      return null;
    }

    let cachedBuf: ArrayBuffer | null = null;
    let memF64 = new Float64Array(0);
    let memF32 = new Float32Array(0);
    let memI32 = new Int32Array(0);
    let memU32 = new Uint32Array(0);

    const ensureMemory = (neededBytes: number): boolean => {
      let buf = memory.buffer;
      if (neededBytes > buf.byteLength) {
        const addPages = Math.ceil((neededBytes - buf.byteLength) / WASM_PAGE_BYTES);
        try {
          memory.grow(addPages);
        } catch {
          return false;
        }
        buf = memory.buffer;
      }
      if (buf !== cachedBuf) {
        cachedBuf = buf;
        memF64 = new Float64Array(buf);
        memF32 = new Float32Array(buf);
        memI32 = new Int32Array(buf);
        memU32 = new Uint32Array(buf);
      }
      return true;
    };

    const copyF32 = (src: Float32Array, countFloats: number, bytePtr: number): void => {
      const dst = bytePtr >>> 2;
      if (src.length === countFloats) {
        memF32.set(src, dst);
      } else {
        memF32.set(src.subarray(0, countFloats), dst);
      }
    };

    return {
      packPlantTile(tile, rawCount, maxByOut, out, variantSlotOf): PackedTileMetaLike | null {
        const lutPtr = CFG_BYTES;
        const srcPtr = lutPtr + LUT_BYTES;
        const srcFloats = rawCount * PLANT_INSTANCE_FLOATS;
        const outPtr = align8(srcPtr + srcFloats * 4);
        const totalBytes = outPtr + maxByOut * PACKED_U32S * 4;
        if (!ensureMemory(totalBytes)) return null;

        // Reset LUT (-2 = unseen) and copy source floats in native memcpy.
        const lutBaseI32 = lutPtr >>> 2;
        memI32.fill(-2, lutBaseI32, lutBaseI32 + LUT_SPECIES_CAP * 4);
        copyF32(tile.instances, srcFloats, srcPtr);

        memI32[0] = rawCount;
        memI32[1] = maxByOut;
        memI32[2] = srcPtr;
        memI32[3] = outPtr;
        memI32[4] = lutPtr;
        memI32[5] = LUT_SPECIES_CAP;
        memI32[6] = 0; // i
        memI32[7] = 0; // written
        memI32[8] = 0; // maskLo
        memI32[9] = 0; // maskHi
        memF64[5] = Number.POSITIVE_INFINITY; // minH (byte 40)
        memF64[6] = Number.NEGATIVE_INFINITY; // maxH (byte 48)
        memI32[16] = 0; // hasResolvedSlot (byte 64)
        memI32[17] = -1; // resolvedSlot (byte 68)

        while (packStepFn(0) === 1) {
          const sp = memI32[14] as number;
          const v = memI32[15] as number;
          const rawSlot = variantSlotOf(sp, v);
          const normSlot = rawSlot >= 0 && rawSlot < 64 ? rawSlot : -1;
          if (sp >= 0 && sp < LUT_SPECIES_CAP) {
            memI32[lutBaseI32 + sp * 4 + v] = normSlot;
          }
          memI32[17] = normSlot;
          memI32[16] = 1;
        }

        const written = memI32[7] as number;
        if (written > 0) {
          const outStart = outPtr >>> 2;
          out.set(memU32.subarray(outStart, outStart + written * PACKED_U32S));
        }

        return {
          count: written,
          minH: written > 0 ? (memF64[5] as number) : 0,
          maxH: written > 0 ? (memF64[6] as number) : 0,
          variantMaskLo: (memI32[8] as number) >>> 0,
          variantMaskHi: (memI32[9] as number) >>> 0,
        };
      },

      interleaveTreeVertices(mesh, vertexCount, out): number {
        const posNeeded = vertexCount * 3;
        const normLen = mesh.normals.length;
        const attrsLen = mesh.attrs.length;
        const posPtr = CFG_BYTES;
        const normPtr = align8(posPtr + posNeeded * 4);
        const attrsPtr = align8(normPtr + normLen * 4);
        const outPtr = align8(attrsPtr + attrsLen * 4);
        const totalBytes = outPtr + vertexCount * TREE_VERTEX_FLOATS * 4;
        if (!ensureMemory(totalBytes)) return -1;

        copyF32(mesh.positions, posNeeded, posPtr);
        if (normLen > 0) copyF32(mesh.normals, normLen, normPtr);
        if (attrsLen > 0) copyF32(mesh.attrs, attrsLen, attrsPtr);

        const writtenVerts = interleaveFn(
          vertexCount,
          normLen,
          attrsLen,
          posPtr,
          normPtr,
          attrsPtr,
          outPtr,
        );
        if (writtenVerts !== vertexCount) return -1;

        const outBase = outPtr >>> 2;
        const copyLen = Math.min(out.length, vertexCount * TREE_VERTEX_FLOATS);
        if (copyLen > 0) {
          out.set(memF32.subarray(outBase, outBase + copyLen));
        }
        return vertexCount;
      },
    };
  } catch {
    return null;
  }
}

function getRunner(): TreesWasmRunner | null {
  if (runnerAttempted) return cachedRunner;
  runnerAttempted = true;
  cachedRunner = createRunner();
  return cachedRunner;
}

/**
 * Executes the WASM `packPlantTile` kernel when enabled/available. Returns `null` when
 * WASM is disabled/unavailable or fails so caller falls back cleanly to `packPlantTileTs`.
 */
export function packPlantTileWasm(
  tile: PlantTile,
  rawCount: number,
  maxByOut: number,
  out: Uint32Array,
  variantSlotOf: (species: number, variant: number) => number,
): PackedTileMetaLike | null {
  if (!wasmEnabled) return null;
  const runner = getRunner();
  if (!runner) return null;
  try {
    return runner.packPlantTile(tile, rawCount, maxByOut, out, variantSlotOf);
  } catch {
    return null;
  }
}

/**
 * Executes the WASM `interleaveTreeVertices` kernel when enabled/available. Returns `-1`
 * when unavailable/disabled so caller falls back cleanly to `interleaveTreeVerticesTs`.
 */
export function interleaveTreeVerticesWasm(
  mesh: TreeMesh,
  vertexCount: number,
  out: Float32Array,
): number {
  if (!wasmEnabled) return -1;
  const runner = getRunner();
  if (!runner) return -1;
  try {
    return runner.interleaveTreeVertices(mesh, vertexCount, out);
  } catch {
    return -1;
  }
}
