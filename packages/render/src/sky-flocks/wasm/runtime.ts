// Synchronous zero-import WASM runtime for `packSkyFlocksInto` (`packages/render/src/sky-flocks/placement.ts`).
// Pure-JS `B64_LUT` `atob`-free decoder, static 1-page (64 KiB) linear memory (`0` `memory.grow`),
// zero per-call heap allocations, and automatic `null` fallback to pure TS when `WebAssembly`
// is unavailable or inputs exceed the exact Cody-Waite / finite coordinate domain.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { windowBandPairCount } from '../../sky/oneill.ts';
import { SKY_FLOCKS_KERNEL_WASM_B64, SKY_FLOCKS_KERNEL_WASM_BYTES } from './bytes.ts';

const SKY_FLOCK_CELL_M = 640;
const SKY_FLOCK_DEFAULT_DRAW_DIST_M = 2_000;
const SKY_FLOCK_FADE_START_FRAC = 0.8;
const SKY_BIRD_INSTANCE_FLOATS = 12;

const MAX_WASM_CANDIDATES = 320;
const MAX_WASM_BIRDS = 960; // 60 * 16 = 960 birds max per batch (zero mid-flock truncation)
const MAX_BIRDS_PER_FLOCK = 16;
const MAX_FULL_FLOCKS_PER_BATCH = MAX_WASM_BIRDS / MAX_BIRDS_PER_FLOCK; // 60
const MAX_CODY_WAITE_TIME_S = 1e7;
const MAX_SAFE_COORD = 1e100;

const PARAMS_F64_OFFSET = 128;
const PARAMS_I32_OFFSET = 256;
const CANDIDATES_OFFSET = 512;
const GROUND_H_OFFSET = 16_384;
const OUT_BIRDS_OFFSET = 19_456;

const B64_LUT = new Uint8Array(128).fill(255);
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

/** Pure-JS `atob`-free base64 decoder using static `B64_LUT`. */
export function decodeSkyFlocksWasmB64(b64: string): Uint8Array<ArrayBuffer> {
  let cleanLen = 0;
  let pad = 0;
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i);
    if (c === 61) {
      pad++;
    } else if (c < 128 && B64_LUT[c] !== 255) {
      cleanLen++;
    }
  }
  const totalQuartets = (cleanLen + pad) >> 2;
  const outLen = Math.max(0, totalQuartets * 3 - pad);
  const out = new Uint8Array(outLen);
  let outIdx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < b64.length && outIdx < outLen; i++) {
    const c = b64.charCodeAt(i);
    if (c === 61) break;
    if (c >= 128) continue;
    const v = B64_LUT[c] ?? 255;
    if (v === 255) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIdx++] = (acc >>> bits) & 0xff;
    }
  }
  return out;
}

interface SkyFlocksWasmExports {
  readonly memory: WebAssembly.Memory;
  readonly gather_flock_candidates: () => number;
  readonly pack_flock_birds_range: (
    startCand: number,
    endCand: number,
    maxToWrite: number,
  ) => number;
}

interface SkyFlocksWasmState {
  readonly exports: SkyFlocksWasmExports;
  readonly paramsF64: Float64Array;
  readonly paramsI32: Int32Array;
  readonly candF64: Float64Array;
  readonly groundF64: Float64Array;
  readonly outF32: Float32Array;
}

let cachedState: SkyFlocksWasmState | null = null;
let initAttempted = false;

/** Resets cached WASM state so unit tests can exercise fallback paths (`WebAssembly === undefined`). */
export function resetSkyFlocksWasmRuntimeForTest(): void {
  cachedState = null;
  initAttempted = false;
}

/** Returns true when the synchronous zero-import WASM kernel instantiated cleanly. */
export function isSkyFlocksWasmAvailable(): boolean {
  return getSkyFlocksWasmState() !== null;
}

function getSkyFlocksWasmState(): SkyFlocksWasmState | null {
  if (initAttempted) return cachedState;
  initAttempted = true;
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    cachedState = null;
    return null;
  }
  try {
    const bytes = decodeSkyFlocksWasmB64(SKY_FLOCKS_KERNEL_WASM_B64);
    if (bytes.byteLength !== SKY_FLOCKS_KERNEL_WASM_BYTES) {
      cachedState = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as SkyFlocksWasmExports;
    if (
      !exports?.memory ||
      typeof exports.gather_flock_candidates !== 'function' ||
      typeof exports.pack_flock_birds_range !== 'function'
    ) {
      cachedState = null;
      return null;
    }
    const buf = exports.memory.buffer;
    cachedState = {
      exports,
      paramsF64: new Float64Array(buf, PARAMS_F64_OFFSET, 22),
      paramsI32: new Int32Array(buf, PARAMS_I32_OFFSET, 5),
      candF64: new Float64Array(buf, CANDIDATES_OFFSET, MAX_WASM_CANDIDATES * 6),
      groundF64: new Float64Array(buf, GROUND_H_OFFSET, MAX_WASM_CANDIDATES),
      outF32: new Float32Array(buf, OUT_BIRDS_OFFSET, MAX_WASM_BIRDS * SKY_BIRD_INSTANCE_FLOATS),
    };
    return cachedState;
  } catch {
    cachedState = null;
    return null;
  }
}

export type SkyFlockWasmGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

/**
 * Evaluates & packs circling thermal bird flocks via the zero-import static-memory WASM kernel.
 * Returns packed bird count on success, or `null` to signal automatic fallback to pure TS.
 */
export function packSkyFlocksWasm(
  ring: RingSpec,
  seedU32: number,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  orbitTimeS: number,
  out: Float32Array,
  groundSampler: SkyFlockWasmGroundSampler,
): number | null {
  const state = getSkyFlocksWasmState();
  if (!state) return null;

  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(W) ||
    W <= 0 ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(cam.h)
  ) {
    return 0;
  }

  const maxBirds = Math.floor(out.length / SKY_BIRD_INSTANCE_FLOATS);
  if (maxBirds <= 0) return 0;

  const safeTime = Number.isFinite(orbitTimeS) ? orbitTimeS : 0;
  if (
    Math.abs(safeTime) > MAX_CODY_WAITE_TIME_S ||
    C >= MAX_SAFE_COORD ||
    Math.abs(cam.ts0) >= MAX_SAFE_COORD ||
    Math.abs(cam.s) >= MAX_SAFE_COORD
  ) {
    return null;
  }

  const maxDist = Number.isFinite(drawDistanceM)
    ? Math.max(250, Math.min(4_000, drawDistanceM))
    : SKY_FLOCK_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * SKY_FLOCK_FADE_START_FRAC;
  const maxDistSq = maxDist * maxDist;

  const cellsAround = Math.max(1, Math.round(C / SKY_FLOCK_CELL_M));
  const actualCellS = C / cellsAround;
  const isCylinder = ring.ends === 'caps';
  const maxFlockAltM =
    isCylinder && Number.isFinite(ring.radiusM)
      ? Math.min(700, Math.max(90, ring.radiusM * 0.42))
      : 700;
  const halfSafeW = W * 0.44;

  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / SKY_FLOCK_CELL_M);
  if (!Number.isFinite(camCellS) || !Number.isFinite(camCellU)) {
    return null;
  }

  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / SKY_FLOCK_CELL_M) + 1;
  const evenRingDedup = cellsAround <= radiusS * 2 && cellsAround % 2 === 0 ? 1 : 0;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.85, safeFov * 0.85 + 0.38));

  const pF64 = state.paramsF64;
  pF64[0] = C;
  pF64[1] = halfSafeW;
  pF64[2] = maxDist;
  pF64[3] = fadeStart;
  pF64[4] = maxDistSq;
  pF64[5] = cellsAround;
  pF64[6] = actualCellS;
  pF64[7] = maxFlockAltM;
  pF64[8] = safeTime;
  pF64[9] = cam.ts0;
  pF64[10] = cam.s;
  pF64[11] = cam.u;
  pF64[12] = cam.h;
  pF64[13] = fwdS;
  pF64[14] = fwdU;
  pF64[15] = coneCos;
  // Byte offset 280 = 128 + 19 * 8; byte offset 288 = 128 + 20 * 8
  pF64[19] = camCellS;
  pF64[20] = camCellU;

  const pI32 = state.paramsI32;
  pI32[0] = seedU32 | 0;
  pI32[1] = windowBandPairCount(ring);
  pI32[2] = radiusS;
  pI32[3] = radiusU;
  pI32[4] = evenRingDedup;

  const candCount = state.exports.gather_flock_candidates();
  if (candCount <= 0) return 0;
  if (candCount >= MAX_WASM_CANDIDATES) return null;

  const candF64 = state.candF64;
  const groundF64 = state.groundF64;
  const outF32 = state.outF32;

  let count = 0;
  let idx = 0;
  while (idx < candCount && count < maxBirds) {
    const remaining = maxBirds - count;
    const batchMax =
      remaining <= MAX_WASM_BIRDS
        ? Math.floor((remaining - 1) / MAX_BIRDS_PER_FLOCK) + 1
        : MAX_FULL_FLOCKS_PER_BATCH;
    const batch = Math.min(candCount - idx, batchMax);
    const end = idx + batch;
    for (let k = idx; k < end; k++) {
      const base = k * 6;
      groundF64[k] = groundSampler(
        ring,
        candF64[base + 1] ?? 0,
        candF64[base + 2] ?? 0,
        candF64[base + 3] ?? 0,
      );
    }
    const maxToWrite = Math.min(remaining, MAX_WASM_BIRDS);
    const written = state.exports.pack_flock_birds_range(idx, end, maxToWrite);
    if (written > 0) {
      const floats = written * SKY_BIRD_INSTANCE_FLOATS;
      const dstBase = count * SKY_BIRD_INSTANCE_FLOATS;
      for (let i = 0; i < floats; i++) {
        out[dstBase + i] = outF32[i] ?? 0;
      }
      count += written;
    }
    idx = end;
  }

  return count;
}
