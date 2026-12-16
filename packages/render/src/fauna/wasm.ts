// Synchronous zero-import WAT/WASM runner for `packFaunaBatchInto` (`packages/render/src/fauna/wasm/`).
// Decodes inline base64 bytecode (< 4 KiB) synchronously once per realm via `new WebAssembly.Module`,
// guards memory growth cleanly, and returns `-1` when WASM is unavailable (e.g. `workerd` CSP)
// so callers fall back transparently to pure-TS `packFaunaBatchIntoTs`.
import { TILE_BASE_M } from '@arcward/core';
import { createWasmIdleController, RENDER_WASM_TIER1_IDLE_MS } from '../wasm-idle.ts';
import {
  FAUNA_INSTANCE_FLOATS,
  FAUNA_PLAN_COUNT,
  FAUNA_PLAN_ID,
  type FaunaRenderBatch,
  type FaunaSpeciesRenderSpec,
} from './types.ts';
import { FAUNA_BATCH_KERNEL_WASM_B64, FAUNA_BATCH_KERNEL_WASM_BYTES } from './wasm/bytes.ts';

export interface FaunaPackScratchLike {
  readonly bucketLens: Int32Array;
  readonly bucketOffsets: Int32Array;
  readonly outInstances: Float32Array;
  totalPacked: number;
}

const WASM_PAGE_BYTES = 65_536;
export const FAUNA_WASM_INITIAL_PAGES = 2;
export const FAUNA_WASM_MAX_PAGES = 64;
const MAX_WASM_MEMORY_BYTES = FAUNA_WASM_MAX_PAGES * WASM_PAGE_BYTES;
const CFG_HEADER_BYTES = 256;
const LENS_BYTES = 20;
const SPECIES_FLOATS = 12;

let moduleAttempted = false;
let compiledModule: WebAssembly.Module | null = null;
let cachedRunner: FaunaWasmRunner | null = null;
let runnerAttempted = false;
let wasmEnabled = true;

const idleCtrl = createWasmIdleController(() => {
  cachedRunner = null;
  runnerAttempted = false;
}, RENDER_WASM_TIER1_IDLE_MS);

/** Releases the resident fauna WASM instance & linear memory while keeping Module cached. */
export function disposeFaunaWasmInstance(): void {
  idleCtrl.dispose();
}

/** Returns resident fauna WASM linear memory bytes when instantiated, or `0` when idle/disposed. */
export function getFaunaWasmMemoryBytesForTest(): number {
  return cachedRunner === null ? 0 : cachedRunner.memoryBytes();
}

/** Resets fauna WASM module/instance caches and cancels any active idle timer (tests only). */
export function resetFaunaWasmForTests(): void {
  idleCtrl.clear();
  cachedRunner = null;
  runnerAttempted = false;
  compiledModule = null;
  moduleAttempted = false;
}

/** Test helper verifying transparent pure-TS fallback (`workerd` / CSP without WASM). */
export function setFaunaWasmEnabledForTests(enabled: boolean): void {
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
  const B = (globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } }).Buffer;
  if (!B) {
    throw new Error('Cannot decode fauna WASM bytes: neither atob nor Buffer is available');
  }
  const buf = B.from(b64, 'base64');
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

/**
 * Compiles the `<= 4,096 B` zero-import fauna packing module synchronously (cached per realm).
 * Returns `null` cleanly if WebAssembly compilation is disallowed or unsupported.
 */
export function getFaunaBatchWasmModule(): WebAssembly.Module | null {
  if (moduleAttempted) return compiledModule;
  moduleAttempted = true;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      return null;
    }
    const bytes = decodeBase64Bytes(FAUNA_BATCH_KERNEL_WASM_B64);
    if (bytes.byteLength !== FAUNA_BATCH_KERNEL_WASM_BYTES) {
      return null;
    }
    compiledModule = new WebAssembly.Module(bytes);
  } catch {
    compiledModule = null;
  }
  return compiledModule;
}

export function isFaunaWasmSupported(): boolean {
  return getRunner() !== null;
}

function align16(n: number): number {
  return (n + 15) & ~15;
}

function clampPbrChannel(v: number): number {
  if (!Number.isFinite(v)) return 0.18;
  return Math.min(0.65, Math.max(0.02, v));
}

function clampPositive(v: number, fallback: number): number {
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

interface CachedSpeciesPalette {
  readonly len: number;
  readonly firstBodyLen: number;
  readonly lastBodyLen: number;
  readonly firstCruise: number;
  readonly lastCruise: number;
  readonly f32: Float32Array;
}

const speciesPaletteCache = new WeakMap<readonly FaunaSpeciesRenderSpec[], CachedSpeciesPalette>();

function writeSpeciesSpecToF32(
  sp: FaunaSpeciesRenderSpec | undefined,
  dst: Float32Array,
  off: number,
): void {
  if (!sp) {
    dst[off + 11] = 0;
    return;
  }
  const planId = FAUNA_PLAN_ID[sp.bodyPlan] ?? 0;
  const scaleM = clampPositive(sp.bodyLengthM, 1.4);
  const behindPad = Math.max(14, scaleM * 4);
  const heightRatio = clampPositive(sp.shoulderHeightM, scaleM * 0.7) / scaleM;
  const cruise = clampPositive(sp.cruiseSpeedMps, 4.0);
  dst[off + 0] = planId;
  dst[off + 1] = scaleM;
  dst[off + 2] = behindPad;
  dst[off + 3] = Math.min(1.6, Math.max(0.5, heightRatio));
  dst[off + 4] = cruise;
  dst[off + 5] = clampPbrChannel(sp.baseRgb?.[0] ?? Number.NaN);
  dst[off + 6] = clampPbrChannel(sp.baseRgb?.[1] ?? Number.NaN);
  dst[off + 7] = clampPbrChannel(sp.baseRgb?.[2] ?? Number.NaN);
  dst[off + 8] = clampPbrChannel(sp.accentRgb?.[0] ?? Number.NaN);
  dst[off + 9] = clampPbrChannel(sp.accentRgb?.[1] ?? Number.NaN);
  dst[off + 10] = clampPbrChannel(sp.accentRgb?.[2] ?? Number.NaN);
  dst[off + 11] = 1;
}

function encodeSpeciesPaletteInto(
  species: readonly FaunaSpeciesRenderSpec[],
  memF32: Float32Array,
  dstOffF32: number,
): void {
  const n = species.length;
  // Direct inline write for small species catalogs guarantees freshness even on in-place test mutations.
  if (n <= 16) {
    let off = dstOffF32;
    for (let k = 0; k < n; k++) {
      writeSpeciesSpecToF32(species[k], memF32, off);
      off += SPECIES_FLOATS;
    }
    return;
  }

  const cached = speciesPaletteCache.get(species);
  const first = species[0];
  const last = species[n - 1];
  const firstBodyLen = first ? first.bodyLengthM : -1;
  const lastBodyLen = last ? last.bodyLengthM : -1;
  const firstCruise = first ? first.cruiseSpeedMps : -1;
  const lastCruise = last ? last.cruiseSpeedMps : -1;

  if (
    cached &&
    cached.len === n &&
    cached.firstBodyLen === firstBodyLen &&
    cached.lastBodyLen === lastBodyLen &&
    cached.firstCruise === firstCruise &&
    cached.lastCruise === lastCruise
  ) {
    memF32.set(cached.f32, dstOffF32);
    return;
  }

  const f32 = new Float32Array(n * SPECIES_FLOATS);
  let off = 0;
  for (let k = 0; k < n; k++) {
    writeSpeciesSpecToF32(species[k], f32, off);
    off += SPECIES_FLOATS;
  }
  speciesPaletteCache.set(species, {
    len: n,
    firstBodyLen,
    lastBodyLen,
    firstCruise,
    lastCruise,
    f32,
  });
  memF32.set(f32, dstOffF32);
}

interface FaunaWasmRunner {
  memoryBytes(): number;
  pack(
    batch: FaunaRenderBatch,
    cam: { readonly ts0: number; readonly s: number; readonly u: number; readonly h: number },
    yawRad: number,
    circ: number,
    maxDistM: number,
    cap: number,
    limit: number,
    scratch: FaunaPackScratchLike,
  ): number;
}

function createRunner(): FaunaWasmRunner | null {
  const mod = getFaunaBatchWasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod, {});
    const memory = inst.exports.memory as WebAssembly.Memory | undefined;
    const packFn = inst.exports.pack_fauna as ((cfgPtr: number) => number) | undefined;
    if (!(memory instanceof WebAssembly.Memory) || typeof packFn !== 'function') {
      return null;
    }

    let cachedBuf: ArrayBuffer | null = null;
    let dv: DataView | null = null;
    let memF64 = new Float64Array(0);
    let memF32 = new Float32Array(0);
    let memI32 = new Int32Array(0);
    let memU16 = new Uint16Array(0);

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
        const deltaBytes = neededBytes - buf.byteLength;
        const addPages = Math.ceil(deltaBytes / WASM_PAGE_BYTES);
        try {
          memory.grow(addPages);
        } catch {
          return false;
        }
        buf = memory.buffer;
      }
      if (buf !== cachedBuf) {
        cachedBuf = buf;
        dv = new DataView(buf);
        memF64 = new Float64Array(buf);
        memF32 = new Float32Array(buf);
        memI32 = new Int32Array(buf);
        memU16 = new Uint16Array(buf);
      }
      return dv !== null;
    };

    const copyF64 = (
      src: Float64Array | Float32Array | Int32Array,
      len: number,
      bytePtr: number,
    ): void => {
      const dstOff = bytePtr >>> 3;
      if (src.length === len) {
        memF64.set(src, dstOff);
      } else {
        memF64.set(src.subarray(0, len), dstOff);
      }
    };

    const copyF32 = (src: Float32Array, len: number, bytePtr: number): void => {
      const dstOff = bytePtr >>> 2;
      if (src.length === len) {
        memF32.set(src, dstOff);
      } else {
        memF32.set(src.subarray(0, len), dstOff);
      }
    };

    const copyU16 = (src: Uint16Array, len: number, bytePtr: number): void => {
      const dstOff = bytePtr >>> 1;
      if (src.length === len) {
        memU16.set(src, dstOff);
      } else {
        memU16.set(src.subarray(0, len), dstOff);
      }
    };

    return {
      memoryBytes(): number {
        return memory.buffer.byteLength;
      },
      pack(batch, cam, yawRad, circ, maxDistM, cap, limit, scratch): number {
        const speciesCount = batch.species.length;
        const ts0Arr = batch.ts0;
        const ts0Len = ts0Arr !== undefined && ts0Arr.length >= limit ? limit : 0;
        const pitchArr = batch.pitchRad;
        const pitchLen = pitchArr !== undefined && pitchArr.length >= limit ? limit : 0;
        const speedArr = batch.speedMps;
        const speedLen = speedArr ? Math.min(limit, speedArr.length) : 0;
        const velSArr = batch.velS;
        const velUArr = batch.velU;
        const velLen = velSArr && velUArr ? Math.min(limit, velSArr.length, velUArr.length) : 0;
        const phaseArr = batch.phaseOffset ?? batch.gaitPhase;
        const phaseLen = phaseArr ? Math.min(limit, phaseArr.length) : 0;
        const slopeSArr = batch.groundSlopeS;
        const slopeUArr = batch.groundSlopeU;
        const slopeLen =
          slopeSArr && slopeUArr ? Math.min(limit, slopeSArr.length, slopeUArr.length) : 0;

        let cursor = CFG_HEADER_BYTES;
        const lensPtr = cursor;
        cursor = align16(cursor + LENS_BYTES);
        const offsPtr = cursor;
        cursor = align16(cursor + LENS_BYTES);
        const cursPtr = cursor;
        cursor = align16(cursor + LENS_BYTES);

        const speciesPtr = cursor;
        cursor = align16(cursor + speciesCount * SPECIES_FLOATS * 4);
        const ts0Ptr = cursor;
        cursor = align16(cursor + ts0Len * 8);
        const sPtr = cursor;
        cursor = align16(cursor + limit * 8);
        const uPtr = cursor;
        cursor = align16(cursor + limit * 8);
        const hPtr = cursor;
        cursor = align16(cursor + limit * 4);
        const yawPtr = cursor;
        cursor = align16(cursor + limit * 4);
        const pitchPtr = cursor;
        cursor = align16(cursor + pitchLen * 4);
        const speedPtr = cursor;
        cursor = align16(cursor + speedLen * 4);
        const velSPtr = cursor;
        cursor = align16(cursor + velLen * 4);
        const velUPtr = cursor;
        cursor = align16(cursor + velLen * 4);
        const phasePtr = cursor;
        cursor = align16(cursor + phaseLen * 4);
        const slopeSPtr = cursor;
        cursor = align16(cursor + slopeLen * 4);
        const slopeUPtr = cursor;
        cursor = align16(cursor + slopeLen * 4);
        const spIdPtr = cursor;
        cursor = align16(cursor + limit * 2);
        const candPtr = cursor;
        cursor = align16(cursor + cap * 16);
        const outPtr = cursor;
        cursor = align16(cursor + cap * FAUNA_INSTANCE_FLOATS * 4);

        if (!ensureMemory(cursor) || !dv) return -1;

        // Write f64 header params (`offset=0..80`, aligned 8 bytes).
        const halfCirc = circ * 0.5;
        const tiles = circ / TILE_BASE_M;
        const halfTiles = tiles * 0.5;
        const safeYaw = Number.isFinite(yawRad) ? yawRad : 0;
        memF64[0] = circ;
        memF64[1] = halfCirc;
        memF64[2] = tiles;
        memF64[3] = halfTiles;
        memF64[4] = cam.ts0;
        memF64[5] = cam.s;
        memF64[6] = cam.u;
        memF64[7] = cam.h;
        memF64[8] = maxDistM * maxDistM;
        memF64[9] = Math.cos(safeYaw);
        memF64[10] = Math.sin(safeYaw);

        // Write lengths & pointers (`offset=88..184`, aligned 4 bytes).
        memI32[22] = limit;
        memI32[23] = cap;
        memI32[24] = speciesCount;
        memI32[25] = ts0Len;
        memI32[26] = pitchLen;
        memI32[27] = speedLen;
        memI32[28] = velLen;
        memI32[29] = phaseLen;

        memI32[30] = speciesPtr;
        memI32[31] = ts0Ptr;
        memI32[32] = sPtr;
        memI32[33] = uPtr;
        memI32[34] = hPtr;
        memI32[35] = yawPtr;
        memI32[36] = pitchPtr;
        memI32[37] = speedPtr;
        memI32[38] = velSPtr;
        memI32[39] = velUPtr;
        memI32[40] = phasePtr;
        memI32[41] = spIdPtr;
        memI32[42] = candPtr;
        memI32[43] = outPtr;
        memI32[44] = lensPtr;
        memI32[45] = offsPtr;
        memI32[46] = cursPtr;
        memI32[47] = slopeLen;
        memI32[48] = slopeSPtr;
        memI32[49] = slopeUPtr;

        // Marshal species palette cleanly (direct for small rings, cached memcpy for large catalogs).
        encodeSpeciesPaletteInto(batch.species, memF32, speciesPtr >>> 2);

        // Bulk native TypedArray copies into WASM linear memory (0 per-element JS loops).
        if (ts0Len > 0 && ts0Arr) copyF64(ts0Arr, ts0Len, ts0Ptr);
        copyF64(batch.s, limit, sPtr);
        copyF64(batch.u, limit, uPtr);
        copyF32(batch.h, limit, hPtr);
        copyF32(batch.yawRad, limit, yawPtr);
        if (pitchLen > 0 && pitchArr) copyF32(pitchArr, pitchLen, pitchPtr);
        if (speedLen > 0 && speedArr) copyF32(speedArr, speedLen, speedPtr);
        if (velLen > 0 && velSArr && velUArr) {
          copyF32(velSArr, velLen, velSPtr);
          copyF32(velUArr, velLen, velUPtr);
        }
        if (phaseLen > 0 && phaseArr) copyF32(phaseArr, phaseLen, phasePtr);
        if (slopeLen > 0 && slopeSArr && slopeUArr) {
          copyF32(slopeSArr, slopeLen, slopeSPtr);
          copyF32(slopeUArr, slopeLen, slopeUPtr);
        }
        copyU16(batch.speciesId, limit, spIdPtr);

        const packed = packFn(0);
        if (packed < 0 || packed > cap) return -1;

        const lensBase = lensPtr >>> 2;
        const offsBase = offsPtr >>> 2;
        for (let p = 0; p < FAUNA_PLAN_COUNT; p++) {
          scratch.bucketLens[p] = memI32[lensBase + p] as number;
          scratch.bucketOffsets[p] = memI32[offsBase + p] as number;
        }
        if (packed > 0) {
          const outStart = outPtr >>> 2;
          const outLen = packed * FAUNA_INSTANCE_FLOATS;
          scratch.outInstances.set(memF32.subarray(outStart, outStart + outLen));
        }
        scratch.totalPacked = packed;
        return packed;
      },
    };
  } catch {
    return null;
  }
}

function getRunner(): FaunaWasmRunner | null {
  if (runnerAttempted) {
    if (cachedRunner !== null) idleCtrl.touch();
    return cachedRunner;
  }
  runnerAttempted = true;
  cachedRunner = createRunner();
  if (cachedRunner !== null) idleCtrl.touch();
  return cachedRunner;
}

/**
 * Executes the WASM fauna cull/bucket/pack kernel when available. Returns `>= 0` packed
 * instance count on success, or `-1` when WASM is unavailable or fails so caller falls back
 * transparently to `packFaunaBatchIntoTs`.
 */
export function packFaunaBatchIntoWasm(
  batch: FaunaRenderBatch,
  cam: { readonly ts0: number; readonly s: number; readonly u: number; readonly h: number },
  yawRad: number,
  circ: number,
  maxDistM: number,
  cap: number,
  limit: number,
  scratch: FaunaPackScratchLike,
): number {
  if (!wasmEnabled) return -1;
  const runner = getRunner();
  if (!runner) return -1;
  try {
    const packed = runner.pack(batch, cam, yawRad, circ, maxDistM, cap, limit, scratch);
    idleCtrl.touch();
    return packed;
  } catch {
    return -1;
  }
}
