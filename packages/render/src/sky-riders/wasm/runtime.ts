// Synchronous zero-import WASM runtime for `packSkyRidersInto` (`packages/render/src/sky-riders/placement.ts`).
// Pure-JS `B64_LUT` `atob`-free decoder, static 1-page (64 KiB) linear memory (`0` `memory.grow`),
// zero per-call heap allocations, and automatic `null` fallback to pure TS when `WebAssembly`
// is unavailable or inputs exceed the exact Cody-Waite / finite coordinate domain.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { windowBandPairCount } from '../../sky/oneill.ts';
import { SKY_RIDERS_KERNEL_WASM_B64, SKY_RIDERS_KERNEL_WASM_BYTES } from './bytes.ts';

const SKY_RIDERS_CELL_M = 840;
const SKY_RIDERS_DEFAULT_DRAW_DIST_M = 2_400;
const SKY_RIDERS_FADE_START_FRAC = 0.8;
const SKY_RIDER_INSTANCE_FLOATS = 16;

const MAX_WASM_CANDIDATES = 240;
const MAX_WASM_CRAFT = 260; // 52 * 5 = 260 craft max per batch (zero mid-patrol truncation)
const MAX_CRAFT_PER_PATROL = 5;
const MAX_FULL_PATROLS_PER_BATCH = MAX_WASM_CRAFT / MAX_CRAFT_PER_PATROL; // 52
const CAND_STRIDE_F64 = 11; // 88 bytes per candidate patrol
const MAX_CODY_WAITE_TIME_S = 1e7;
const MAX_SAFE_COORD = 1e100;

const PARAMS_F64_OFFSET = 256;
const PARAMS_I32_OFFSET = 448;
const CANDIDATES_OFFSET = 512;
const GROUND_H_OFFSET = 21_632;
const OUT_CRAFT_OFFSET = 23_552;

const B64_LUT = new Uint8Array(128).fill(255);
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LUT[B64_ALPHABET.charCodeAt(i)] = i;
}

/** Pure-JS `atob`-free base64 decoder using static `B64_LUT`. */
export function decodeSkyRidersWasmB64(b64: string): Uint8Array<ArrayBuffer> {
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

interface SkyRidersWasmExports {
  readonly memory: WebAssembly.Memory;
  readonly gather_patrol_candidates: () => number;
  readonly pack_patrol_craft_range: (
    startCand: number,
    endCand: number,
    maxToWrite: number,
  ) => number;
}

interface SkyRidersWasmState {
  readonly exports: SkyRidersWasmExports;
  readonly paramsF64: Float64Array;
  readonly paramsI32: Int32Array;
  readonly candF64: Float64Array;
  readonly groundF64: Float64Array;
  readonly outF32: Float32Array;
}

export type SkyRiderWasmGroundSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface SkyRidersWasmPackResult {
  craftCount: number;
  patrolCount: number;
}

let cachedState: SkyRidersWasmState | null = null;
let initAttempted = false;

/** Resets cached WASM state so unit tests can exercise fallback paths (`WebAssembly === undefined`). */
export function resetSkyRidersWasmRuntimeForTest(): void {
  cachedState = null;
  initAttempted = false;
}

/** Returns true when the synchronous zero-import WASM kernel instantiated cleanly. */
export function isSkyRidersWasmAvailable(): boolean {
  return getSkyRidersWasmState() !== null;
}

function getSkyRidersWasmState(): SkyRidersWasmState | null {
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
    const bytes = decodeSkyRidersWasmB64(SKY_RIDERS_KERNEL_WASM_B64);
    if (bytes.byteLength !== SKY_RIDERS_KERNEL_WASM_BYTES) {
      cachedState = null;
      return null;
    }
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as SkyRidersWasmExports;
    if (
      !exports?.memory ||
      typeof exports.gather_patrol_candidates !== 'function' ||
      typeof exports.pack_patrol_craft_range !== 'function'
    ) {
      cachedState = null;
      return null;
    }
    const buf = exports.memory.buffer;
    cachedState = {
      exports,
      paramsF64: new Float64Array(buf, PARAMS_F64_OFFSET, 22),
      paramsI32: new Int32Array(buf, PARAMS_I32_OFFSET, 6),
      candF64: new Float64Array(buf, CANDIDATES_OFFSET, MAX_WASM_CANDIDATES * CAND_STRIDE_F64),
      groundF64: new Float64Array(buf, GROUND_H_OFFSET, MAX_WASM_CANDIDATES),
      outF32: new Float32Array(buf, OUT_CRAFT_OFFSET, MAX_WASM_CRAFT * SKY_RIDER_INSTANCE_FLOATS),
    };
    return cachedState;
  } catch {
    cachedState = null;
    return null;
  }
}

/**
 * Synchronous zero-import WASM implementation of `packSkyRidersInto`.
 * Returns `null` cleanly to trigger pure-TS fallback when WebAssembly is unavailable or inputs
 * exceed the kernel's finite Cody-Waite domain.
 */
export function tryPackSkyRidersWasm(
  ring: RingSpec,
  seedU32: number,
  cam: RingPos,
  camYaw: number,
  fovRad: number,
  drawDistanceM: number,
  patrolTimeS: number,
  out: Float32Array,
  groundSampler: SkyRiderWasmGroundSampler,
  outResult?: SkyRidersWasmPackResult,
): number | null {
  const state = getSkyRidersWasmState();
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
    if (outResult) {
      outResult.craftCount = 0;
      outResult.patrolCount = 0;
    }
    return 0;
  }

  const maxCraft = Math.floor(out.length / SKY_RIDER_INSTANCE_FLOATS);
  if (maxCraft <= 0) {
    if (outResult) {
      outResult.craftCount = 0;
      outResult.patrolCount = 0;
    }
    return 0;
  }

  const safeTime = Number.isFinite(patrolTimeS) ? patrolTimeS : 0;
  if (
    Math.abs(safeTime) > MAX_CODY_WAITE_TIME_S ||
    C >= MAX_SAFE_COORD ||
    Math.abs(cam.ts0) >= MAX_SAFE_COORD ||
    Math.abs(cam.s) >= MAX_SAFE_COORD ||
    Math.abs(cam.u) >= MAX_SAFE_COORD ||
    Math.abs(cam.h) >= MAX_SAFE_COORD
  ) {
    return null;
  }

  const maxDist = Number.isFinite(drawDistanceM)
    ? Math.max(300, Math.min(4_500, drawDistanceM))
    : SKY_RIDERS_DEFAULT_DRAW_DIST_M;
  const fadeStart = maxDist * SKY_RIDERS_FADE_START_FRAC;
  const maxDistSq = maxDist * maxDist;

  const cellsAround = Math.max(1, Math.round(C / SKY_RIDERS_CELL_M));
  const actualCellS = C / cellsAround;
  const isCylinder = ring.ends === 'caps';
  const maxPatrolAltM = isCylinder ? Math.min(340, Math.max(75, ring.radiusM * 0.36)) : 340;
  if (!Number.isFinite(maxPatrolAltM)) return null;

  const halfSafeW = W * 0.44;
  const camAbsS = floorMod(cam.ts0 * TILE_BASE_M + cam.s, C);
  const camCellS = Math.floor(camAbsS / actualCellS);
  const camCellU = Math.floor(cam.u / SKY_RIDERS_CELL_M);
  if (!Number.isFinite(camCellS) || !Number.isFinite(camCellU)) {
    return null;
  }

  const radiusS = Math.min(Math.floor(cellsAround / 2), Math.ceil(maxDist / actualCellS) + 1);
  const radiusU = Math.ceil(maxDist / SKY_RIDERS_CELL_M) + 1;
  const evenRingDedup = cellsAround <= radiusS * 2 && cellsAround % 2 === 0 ? 1 : 0;

  const safeYaw = Number.isFinite(camYaw) ? camYaw : 0;
  const fwdS = Math.cos(safeYaw);
  const fwdU = Math.sin(safeYaw);
  const safeFov = Number.isFinite(fovRad) && fovRad > 0.1 && fovRad < Math.PI ? fovRad : 1.2;
  const coneCos = Math.cos(Math.min(Math.PI * 0.85, safeFov * 0.85 + 0.42));

  const pF64 = state.paramsF64;
  pF64[0] = C;
  pF64[1] = halfSafeW;
  pF64[2] = maxDist;
  pF64[3] = fadeStart;
  pF64[4] = maxDistSq;
  pF64[5] = cellsAround;
  pF64[6] = actualCellS;
  pF64[7] = maxPatrolAltM;
  pF64[8] = safeTime;
  pF64[9] = cam.ts0;
  pF64[10] = cam.s;
  pF64[11] = cam.u;
  pF64[12] = cam.h;
  pF64[13] = fwdS;
  pF64[14] = fwdU;
  pF64[15] = coneCos;
  pF64[16] = camCellS;
  pF64[17] = camCellU;
  pF64[18] = (maxDist + 320) * (maxDist + 320);
  pF64[19] = (maxDist + 60) * (maxDist + 60);
  pF64[20] = Math.max(35, Math.min(218, maxPatrolAltM - 42));
  pF64[21] = halfSafeW + 420;

  const pI32 = state.paramsI32;
  pI32[0] = seedU32 | 0;
  pI32[1] = windowBandPairCount(ring);
  pI32[2] = radiusS;
  pI32[3] = radiusU;
  pI32[4] = evenRingDedup;
  pI32[5] = 0;

  const candCount = state.exports.gather_patrol_candidates();
  if (candCount <= 0) {
    if (outResult) {
      outResult.craftCount = 0;
      outResult.patrolCount = 0;
    }
    return 0;
  }
  if (candCount >= MAX_WASM_CANDIDATES) return null;

  const candF64 = state.candF64;
  const groundF64 = state.groundF64;
  const outF32 = state.outF32;

  let count = 0;
  let patrols = 0;
  let idx = 0;
  while (idx < candCount && count < maxCraft) {
    const remaining = maxCraft - count;
    const batchMax =
      remaining <= MAX_WASM_CRAFT
        ? Math.floor((remaining - 1) / MAX_CRAFT_PER_PATROL) + 1
        : MAX_FULL_PATROLS_PER_BATCH;
    const batch = Math.min(candCount - idx, batchMax);
    const end = idx + batch;
    for (let k = idx; k < end; k++) {
      const base = k * CAND_STRIDE_F64;
      const leadAbsS = candF64[base] ?? 0;
      const leadAbsU = candF64[base + 1] ?? 0;
      const lTs0 = Math.floor(leadAbsS / TILE_BASE_M);
      const lS = leadAbsS - lTs0 * TILE_BASE_M;
      groundF64[k] = groundSampler(ring, lTs0, lS, leadAbsU);
    }
    const maxToWrite = Math.min(remaining, MAX_WASM_CRAFT);
    const written = state.exports.pack_patrol_craft_range(idx, end, maxToWrite);
    patrols += pI32[5] ?? 0;
    if (written > 0) {
      const floats = written * SKY_RIDER_INSTANCE_FLOATS;
      const dstBase = count * SKY_RIDER_INSTANCE_FLOATS;
      for (let i = 0; i < floats; i++) {
        out[dstBase + i] = outF32[i] ?? 0;
      }
      count += written;
    }
    idx = end;
  }

  if (outResult) {
    outResult.craftCount = count;
    outResult.patrolCount = patrols;
  }
  return count;
}
