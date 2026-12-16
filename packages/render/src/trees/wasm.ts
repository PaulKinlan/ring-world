// Synchronous zero-import WAT/WASM runner for `packPlantTile` (`residency.ts`),
// `interleaveTreeVertices` (`meshes.ts`), and `selectPlantTilesInto` (`residency.ts`).
// Compiles < 4 KiB bytecode synchronously once per realm via `new WebAssembly.Module` and returns
// `null`/`-1` seamlessly when WebAssembly is disallowed (`workerd` CSP) so callers fall back
// transparently to pure-TS implementations.
import {
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
  type TileKey,
  type TreeMesh,
} from '@arcward/core';
import { createWasmIdleController, RENDER_WASM_TIER1_IDLE_MS } from '../wasm-idle.ts';
import { TREES_KERNEL_WASM_B64, TREES_KERNEL_WASM_BYTES } from './wasm/bytes.ts';

export interface PackedTileMetaLike {
  count: number;
  minH: number;
  maxH: number;
  variantMaskLo: number;
  variantMaskHi: number;
}

export interface SelectedPlantTileLike {
  key: TileKey;
  keyStr: string;
  originCamRelS: number;
  originCamRelU: number;
  minDistM: number;
  maxDistM: number;
  inView: boolean;
}

export interface PlantSelectScratchLike {
  tiles: SelectedPlantTileLike[];
  count: number;
}

export interface SelectPlantTilesWasmInput {
  readonly camTs0: number;
  readonly camS: number;
  readonly camU: number;
  readonly circ: number;
  readonly halfW: number;
  readonly maxDistSq: number;
  readonly cy: number;
  readonly sy: number;
  readonly lNx: number;
  readonly lNy: number;
  readonly rNx: number;
  readonly rNy: number;
  readonly behindCut: number;
  readonly camTs2: number;
  readonly nAround: number;
  readonly span: number;
  readonly tuStart: number;
  readonly tuEnd: number;
  readonly useWedge: boolean;
}

const WASM_PAGE_BYTES = 65_536;
const MAX_WASM_MEMORY_BYTES = 64 * WASM_PAGE_BYTES;
const CFG_BYTES = 128;
const SELECT_CFG_BYTES = 256;
const SELECT_REC_BYTES = 56;
const LUT_SPECIES_CAP = 128;
const LUT_BYTES = LUT_SPECIES_CAP * 4 * 4; // 128 species * 4 variants * 4 B = 2,048 B
const TREE_VERTEX_FLOATS = 8;
const PACKED_U32S = 4;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Uint8Array(128).fill(255);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

let moduleAttempted = false;
let compiledModule: WebAssembly.Module | null = null;
let runnerAttempted = false;
let cachedRunner: TreesWasmRunner | null = null;
let wasmEnabled = true;

const idleController = createWasmIdleController(() => {
  cachedRunner = null;
  runnerAttempted = false;
}, RENDER_WASM_TIER1_IDLE_MS);

/** Test helper verifying transparent pure-TS fallback (`workerd` / CSP without WASM). */
export function setTreesWasmEnabledForTests(enabled: boolean): void {
  wasmEnabled = enabled;
}

/** Disposes cached WASM linear-memory instance while keeping the compiled module cached. */
export function disposeTreesWasmInstance(): void {
  idleController.dispose();
}

/** Returns current active linear memory byte length (`0` when no instance is alive). */
export function getTreesWasmMemoryBytesForTest(): number {
  return cachedRunner ? cachedRunner.getMemoryBytes() : 0;
}

/** Clears idle timers and cached runner instance for test isolation. */
export function resetTreesWasmForTests(): void {
  idleController.clear();
  cachedRunner = null;
  runnerAttempted = false;
  wasmEnabled = true;
}

/** Pure-JS `atob`-free / `Buffer`-free base64 decoder safe in Node, browsers, and `workerd`. */
function decodeBase64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  let pad = 0;
  if (len > 0 && b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const outLen = Math.max(0, ((len * 3) >> 2) - pad);
  const out = new Uint8Array(new ArrayBuffer(outLen));
  let oi = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = b64.charCodeAt(i + 1);
    const c2 = i + 2 < len ? b64.charCodeAt(i + 2) : 61;
    const c3 = i + 3 < len ? b64.charCodeAt(i + 3) : 61;
    const v0 = c0 < 128 ? (B64_LUT[c0] ?? 255) : 255;
    const v1 = c1 < 128 ? (B64_LUT[c1] ?? 255) : 255;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? (B64_LUT[c2] ?? 255) : 255;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? (B64_LUT[c3] ?? 255) : 255;
    const triplet = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (oi < outLen) out[oi++] = (triplet >>> 16) & 0xff;
    if (oi < outLen && c2 !== 61) out[oi++] = (triplet >>> 8) & 0xff;
    if (oi < outLen && c3 !== 61) out[oi++] = triplet & 0xff;
  }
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
  getMemoryBytes(): number;
  packPlantTile(
    tile: PlantTile,
    rawCount: number,
    maxByOut: number,
    out: Uint32Array,
    variantSlotOf: (species: number, variant: number) => number,
  ): PackedTileMetaLike | null;
  interleaveTreeVertices(mesh: TreeMesh, vertexCount: number, out: Float32Array): number;
  selectPlantTiles(input: SelectPlantTilesWasmInput, scratch: PlantSelectScratchLike): number;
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
    const selectFn = inst.exports.select_plant_tiles as ((cfgPtr: number) => number) | undefined;

    if (
      !(memory instanceof WebAssembly.Memory) ||
      typeof packStepFn !== 'function' ||
      typeof interleaveFn !== 'function' ||
      typeof selectFn !== 'function'
    ) {
      return null;
    }

    let cachedBuf: ArrayBuffer | null = null;
    let memF64 = new Float64Array(0);
    let memF32 = new Float32Array(0);
    let memI32 = new Int32Array(0);
    let memU32 = new Uint32Array(0);

    const ensureMemory = (neededBytes: number): boolean => {
      if (
        !Number.isSafeInteger(neededBytes) ||
        neededBytes < 0 ||
        neededBytes > MAX_WASM_MEMORY_BYTES
      ) {
        return false;
      }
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
      getMemoryBytes(): number {
        return memory.buffer.byteLength;
      },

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

      selectPlantTiles(input, scratch): number {
        const sTiles = Math.min(input.nAround, input.span * 2 + 1);
        const uTiles = Math.max(0, input.tuEnd - input.tuStart + 1);
        const capNeed = sTiles * uTiles;
        if (!Number.isFinite(capNeed) || capNeed > 16_384) return -1;
        const outCap = Math.max(1, capNeed);
        const idxPtr = SELECT_CFG_BYTES;
        const recPtr = align8(idxPtr + outCap * 4);
        const totalBytes = recPtr + outCap * SELECT_REC_BYTES;
        if (!ensureMemory(totalBytes)) return -1;

        memF64[0] = input.camTs0;
        memF64[1] = input.camS;
        memF64[2] = input.camU;
        memF64[3] = input.circ;
        memF64[4] = input.halfW;
        memF64[5] = input.maxDistSq;
        memF64[6] = input.cy;
        memF64[7] = input.sy;
        memF64[8] = input.lNx;
        memF64[9] = input.lNy;
        memF64[10] = input.rNx;
        memF64[11] = input.rNy;
        memF64[12] = input.behindCut;
        memF64[13] = input.camTs2;
        memF64[14] = input.nAround;
        memF64[15] = input.span;
        memF64[16] = input.tuStart;
        memF64[17] = input.tuEnd;
        memI32[36] = input.useWedge ? 1 : 0;
        memI32[37] = outCap;
        memI32[38] = idxPtr;
        memI32[39] = recPtr;

        const count = selectFn(0);
        const idxBaseI32 = idxPtr >>> 2;
        const tiles = scratch.tiles;
        for (let k = 0; k < count; k++) {
          const recIdx = memI32[idxBaseI32 + k] as number;
          const bytePtr = recPtr + recIdx * SELECT_REC_BYTES;
          const f = bytePtr >>> 3;
          const w = bytePtr >>> 2;
          const ts = memF64[f + 4] as number;
          const tu = memF64[f + 5] as number;
          let slot = tiles[k];
          if (!slot) {
            slot = {
              key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
              keyStr: '',
              originCamRelS: 0,
              originCamRelU: 0,
              minDistM: 0,
              maxDistM: 0,
              inView: true,
            };
            tiles[k] = slot;
          }
          if (slot.key.ts !== ts || slot.key.tu !== tu || slot.keyStr === '') {
            slot.key.ts = ts;
            slot.key.tu = tu;
            slot.keyStr = `2/${ts}/${tu}`;
          }
          slot.originCamRelS = memF64[f] as number;
          slot.originCamRelU = memF64[f + 1] as number;
          slot.minDistM = memF64[f + 2] as number;
          slot.maxDistM = memF64[f + 3] as number;
          slot.inView = (memI32[w + 12] as number) !== 0;
        }
        scratch.count = count;
        return count;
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
  idleController.touch();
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
  idleController.touch();
  try {
    return runner.interleaveTreeVertices(mesh, vertexCount, out);
  } catch {
    return -1;
  }
}

/**
 * Executes the WASM `select_plant_tiles` kernel when enabled/available. Returns `-1` when
 * WASM is disabled/unavailable or fails so caller falls back cleanly to `selectPlantTilesTs`.
 */
export function selectPlantTilesWasm(
  input: SelectPlantTilesWasmInput,
  scratch: PlantSelectScratchLike,
): number {
  if (!wasmEnabled) return -1;
  const runner = getRunner();
  if (!runner) return -1;
  idleController.touch();
  try {
    return runner.selectPlantTiles(input, scratch);
  } catch {
    return -1;
  }
}
