// Zero-import, static 1-page WebAssembly runtime & TS-parity wrapper for Space-Tethers placement (#736).
import { floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isCappedCylinder, windowBandPairCount } from '../../sky/oneill.ts';
import type { SpaceTetherGroundSampler, SpaceTethersPackScratch } from '../placement.ts';
import { SPACE_TETHERS_KERNEL_WASM_B64 } from './bytes.ts';

const PAGE_BYTES = 65_536;
const MAX_CACHED_ANCHORS = 128;
const MAX_CELLS = 256;
const INSTANCE_FLOATS = 12;
const CELL_SIZE_U = 2_400;
const MIN_LAND_H_M = 2.0;
const CARDINAL_MIN_H_M = 1.0;
const FOOTPRINT_M = 24;
const WINDOW_MARGIN_M = 60;

// Offsets inside static 1-page (65,536 B) WASM linear memory (must match tethers-kernel.wat).
const OFF_CELL_S0 = 0;
const OFF_CELL_U0 = 2_048;
const OFF_CELL_S1 = 4_096;
const OFF_CELL_U1 = 6_144;
const OFF_CELL_HAS = 10_240;
const OFF_PALETTES = 10_496;
const OFF_CACHE_WORLD_S = 12_288;
const OFF_CACHE_WORLD_U = 13_312;
const OFF_CACHE_BASE_H = 14_336;
const OFF_CACHE_SPAN_H = 14_848;
const OFF_CACHE_HALF_W = 15_360;
const OFF_CACHE_PHASE = 15_872;
const OFF_CACHE_SPEED = 16_384;
const OFF_CACHE_AXIS_HUB = 16_896;
const OFF_CACHE_TINT = 17_408;
const OFF_OUT_INSTANCES = 20_480;

const TETHER_PALETTES: readonly (readonly [number, number, number])[] = [
  [0.52, 0.86, 1.0],
  [0.44, 0.94, 0.92],
  [0.68, 0.84, 1.0],
  [0.92, 0.82, 0.58],
];

// Self-contained base64 decoder LUT (no `atob` / `Buffer` dependency in render worker/Node).
const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

export function decodeSpaceTethersWasmBase64(b64: string): Uint8Array {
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

interface TethersWasmExports {
  readonly mem: WebAssembly.Memory;
  readonly prepareCells: (
    centerCellSF: number,
    centerCellUF: number,
    cellCountSF: number,
    minDcs: number,
    maxDcs: number,
    radU: number,
    cellSizeS: number,
    cellCullR2: number,
    C: number,
    halfWidth: number,
    seedU32: number,
    pairs: number,
    dHalf: number,
    dFull: number,
  ) => number;
  readonly commitAnchor: (
    cellIdx: number,
    cachedIdx: number,
    bestK: number,
    bestH: number,
    R: number,
    capped: number,
    seedU32: number,
  ) => void;
  readonly packVisible: (
    cachedCount: number,
    cap: number,
    camTs0: number,
    camS: number,
    camU: number,
    C: number,
    maxDist2: number,
    fadeStartM: number,
    safeDrawDist: number,
    conditionGain: number,
  ) => number;
}

interface TethersWasmRuntime {
  readonly exports: TethersWasmExports;
  readonly cellS0: Float64Array;
  readonly cellU0: Float64Array;
  readonly cellS1: Float64Array;
  readonly cellU1: Float64Array;
  readonly cellHas: Uint8Array;
  readonly cacheWorldS: Float64Array;
  readonly cacheWorldU: Float64Array;
  readonly cacheBaseH: Float32Array;
  readonly cacheSpanH: Float32Array;
  readonly cacheHalfW: Float32Array;
  readonly cachePhase: Float32Array;
  readonly cacheSpeed: Float32Array;
  readonly cacheAxisHub: Uint8Array;
  readonly cacheTint: Float32Array;
  readonly outInstances: Float32Array;
  ownerScratch: SpaceTethersPackScratch | null;
}

let cachedBytes: Uint8Array | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: TethersWasmRuntime | null = null;
let compileFailed = false;
let disabledForTest = false;

export function getSpaceTethersWasmBytes(): Uint8Array {
  if (!cachedBytes) {
    cachedBytes = decodeSpaceTethersWasmBase64(SPACE_TETHERS_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function setSpaceTethersWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetSpaceTethersWasmForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  compileFailed = false;
  disabledForTest = false;
}

export function getSpaceTethersWasmModule(): WebAssembly.Module | null {
  if (disabledForTest || compileFailed || typeof WebAssembly !== 'object') return null;
  if (cachedModule) return cachedModule;
  try {
    const raw = getSpaceTethersWasmBytes();
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    cachedModule = new WebAssembly.Module(copy);
    return cachedModule;
  } catch {
    compileFailed = true;
    return null;
  }
}

function getSpaceTethersWasmRuntime(): TethersWasmRuntime | null {
  if (disabledForTest || compileFailed || typeof WebAssembly !== 'object') return null;
  if (cachedRuntime) return cachedRuntime;
  const mod = getSpaceTethersWasmModule();
  if (!mod) return null;
  try {
    if (WebAssembly.Module.imports(mod).length !== 0) {
      compileFailed = true;
      return null;
    }
    const inst = new WebAssembly.Instance(mod, {});
    const ex = inst.exports as unknown as Partial<TethersWasmExports>;
    if (
      !(ex.mem instanceof WebAssembly.Memory) ||
      ex.mem.buffer.byteLength !== PAGE_BYTES ||
      typeof ex.prepareCells !== 'function' ||
      typeof ex.commitAnchor !== 'function' ||
      typeof ex.packVisible !== 'function'
    ) {
      compileFailed = true;
      return null;
    }
    const buf = ex.mem.buffer;
    const palettes = new Float64Array(buf, OFF_PALETTES, 16);
    for (let i = 0; i < TETHER_PALETTES.length; i++) {
      const p = TETHER_PALETTES[i];
      if (!p) continue;
      const base = i * 4;
      palettes[base] = p[0];
      palettes[base + 1] = p[1];
      palettes[base + 2] = p[2];
      palettes[base + 3] = 0;
    }
    cachedRuntime = {
      exports: ex as TethersWasmExports,
      cellS0: new Float64Array(buf, OFF_CELL_S0, MAX_CELLS),
      cellU0: new Float64Array(buf, OFF_CELL_U0, MAX_CELLS),
      cellS1: new Float64Array(buf, OFF_CELL_S1, MAX_CELLS),
      cellU1: new Float64Array(buf, OFF_CELL_U1, MAX_CELLS),
      cellHas: new Uint8Array(buf, OFF_CELL_HAS, MAX_CELLS),
      cacheWorldS: new Float64Array(buf, OFF_CACHE_WORLD_S, MAX_CACHED_ANCHORS),
      cacheWorldU: new Float64Array(buf, OFF_CACHE_WORLD_U, MAX_CACHED_ANCHORS),
      cacheBaseH: new Float32Array(buf, OFF_CACHE_BASE_H, MAX_CACHED_ANCHORS),
      cacheSpanH: new Float32Array(buf, OFF_CACHE_SPAN_H, MAX_CACHED_ANCHORS),
      cacheHalfW: new Float32Array(buf, OFF_CACHE_HALF_W, MAX_CACHED_ANCHORS),
      cachePhase: new Float32Array(buf, OFF_CACHE_PHASE, MAX_CACHED_ANCHORS),
      cacheSpeed: new Float32Array(buf, OFF_CACHE_SPEED, MAX_CACHED_ANCHORS),
      cacheAxisHub: new Uint8Array(buf, OFF_CACHE_AXIS_HUB, MAX_CACHED_ANCHORS),
      cacheTint: new Float32Array(buf, OFF_CACHE_TINT, MAX_CACHED_ANCHORS * 3),
      outInstances: new Float32Array(buf, OFF_OUT_INSTANCES, 32 * INSTANCE_FLOATS),
      ownerScratch: null,
    };
    return cachedRuntime;
  } catch {
    compileFailed = true;
    return null;
  }
}

function hashU32(xIn: number): number {
  let x = xIn >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function ringSeedU32(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return hashU32(lo ^ Math.imul(hi, 0x9e3779b1));
  }
  const n = typeof seed === 'number' && Number.isFinite(seed) ? Math.trunc(seed) : 0;
  return hashU32(n >>> 0);
}

function sampleDryGround(
  sampler: SpaceTetherGroundSampler,
  ring: RingSpec,
  worldS: number,
  uM: number,
): number {
  const C = ring.circumferenceM;
  const wS = floorMod(worldS, C);
  const ts0 = Math.floor(wS / TILE_BASE_M);
  const sOff = wS - ts0 * TILE_BASE_M;
  return sampler(ring, ts0, sOff, uM);
}

function checkCandidate(
  sampler: SpaceTetherGroundSampler,
  ring: RingSpec,
  candS: number,
  candU: number,
  bestH: number,
): number {
  const hC = sampleDryGround(sampler, ring, candS, candU);
  if (!Number.isFinite(hC) || hC <= MIN_LAND_H_M || hC <= bestH) {
    return Number.NEGATIVE_INFINITY;
  }
  const hN = sampleDryGround(sampler, ring, candS + FOOTPRINT_M, candU);
  if (!Number.isFinite(hN) || hN <= CARDINAL_MIN_H_M) return Number.NEGATIVE_INFINITY;
  const hS = sampleDryGround(sampler, ring, candS - FOOTPRINT_M, candU);
  if (!Number.isFinite(hS) || hS <= CARDINAL_MIN_H_M) return Number.NEGATIVE_INFINITY;
  const hE = sampleDryGround(sampler, ring, candS, candU + FOOTPRINT_M);
  if (!Number.isFinite(hE) || hE <= CARDINAL_MIN_H_M) return Number.NEGATIVE_INFINITY;
  const hW = sampleDryGround(sampler, ring, candS, candU - FOOTPRINT_M);
  if (!Number.isFinite(hW) || hW <= CARDINAL_MIN_H_M) return Number.NEGATIVE_INFINITY;
  return hC;
}

function syncCacheOut(
  rt: TethersWasmRuntime,
  scratch: SpaceTethersPackScratch,
  cached: number,
): void {
  if (cached <= 0) return;
  scratch.cacheWorldS.set(rt.cacheWorldS.subarray(0, cached));
  scratch.cacheWorldU.set(rt.cacheWorldU.subarray(0, cached));
  scratch.cacheBaseH.set(rt.cacheBaseH.subarray(0, cached));
  scratch.cacheSpanH.set(rt.cacheSpanH.subarray(0, cached));
  scratch.cacheHalfW.set(rt.cacheHalfW.subarray(0, cached));
  scratch.cachePhase.set(rt.cachePhase.subarray(0, cached));
  scratch.cacheSpeed.set(rt.cacheSpeed.subarray(0, cached));
  scratch.cacheAxisHub.set(rt.cacheAxisHub.subarray(0, cached));
  scratch.cacheTint.set(rt.cacheTint.subarray(0, cached * 3));
}

function syncCacheIn(rt: TethersWasmRuntime, scratch: SpaceTethersPackScratch): void {
  const cached = scratch.cacheCount;
  if (cached <= 0) return;
  rt.cacheWorldS.set(scratch.cacheWorldS.subarray(0, cached));
  rt.cacheWorldU.set(scratch.cacheWorldU.subarray(0, cached));
  rt.cacheBaseH.set(scratch.cacheBaseH.subarray(0, cached));
  rt.cacheSpanH.set(scratch.cacheSpanH.subarray(0, cached));
  rt.cacheHalfW.set(scratch.cacheHalfW.subarray(0, cached));
  rt.cachePhase.set(scratch.cachePhase.subarray(0, cached));
  rt.cacheSpeed.set(scratch.cacheSpeed.subarray(0, cached));
  rt.cacheAxisHub.set(scratch.cacheAxisHub.subarray(0, cached));
  rt.cacheTint.set(scratch.cacheTint.subarray(0, cached * 3));
}

/**
 * Runs the WASM Space-Tethers placement kernel or returns `null` so the caller falls back cleanly
 * to the pure TypeScript path.
 */
export function packSpaceTethersWasm(
  scratch: SpaceTethersPackScratch,
  ring: RingSpec,
  camTs0: number,
  camS: number,
  camU: number,
  C: number,
  R: number,
  cellCountS: number,
  cellSizeS: number,
  centerCellS: number,
  centerCellU: number,
  safeDrawDist: number,
  maxDist2: number,
  fadeStartM: number,
  conditionGain: number,
  cap: number,
  groundSampler: SpaceTetherGroundSampler,
): number | null {
  if (
    cap > 24 ||
    cellCountS > 0x7fff_ffff ||
    Math.abs(centerCellS) > 1e14 ||
    Math.abs(centerCellU) > 1e14
  ) {
    return null;
  }

  const dFull = WINDOW_MARGIN_M / C;
  if (dFull >= 0.9) return null;

  const rt = getSpaceTethersWasmRuntime();
  if (!rt) return null;

  const cacheHit =
    scratch.cacheRing === ring &&
    scratch.cacheSampler === groundSampler &&
    scratch.cacheCenterCellS === centerCellS &&
    scratch.cacheCenterCellU === centerCellU &&
    scratch.cacheDrawDistM === safeDrawDist;

  if (!cacheHit) {
    const rawRadS = Math.min(10, Math.ceil(safeDrawDist / Math.max(cellSizeS, 100)) + 1);
    const maxHalfNeg = Math.floor((cellCountS - 1) / 2);
    const maxHalfPos = Math.floor(cellCountS / 2);
    const minDcs = -Math.min(rawRadS, maxHalfNeg);
    const maxDcs = Math.min(rawRadS, maxHalfPos);
    const radU = Math.min(10, Math.ceil(safeDrawDist / CELL_SIZE_U) + 1);
    const cellCullR = safeDrawDist + Math.max(cellSizeS, CELL_SIZE_U) * 1.5;
    const cellCullR2 = cellCullR * cellCullR;
    const halfWidth = Number.isFinite(ring.widthM) ? Math.max(0, ring.widthM * 0.5 - 180) : 25_000;
    const capped = isCappedCylinder(ring) ? 1 : 0;
    const pairs = capped && (ring.bands ?? 1) >= 2 ? windowBandPairCount(ring) : 0;
    const seedU32 = ringSeedU32(ring.seed);
    const dHalf = (WINDOW_MARGIN_M * 0.5) / C;

    const activeCells = rt.exports.prepareCells(
      centerCellS,
      centerCellU,
      cellCountS,
      minDcs,
      maxDcs,
      radU,
      cellSizeS,
      cellCullR2,
      C,
      halfWidth,
      seedU32,
      pairs,
      dHalf,
      dFull,
    );
    // Bail out safely to TS if an extreme grid saturates the 256-cell scratch table.
    if (activeCells >= MAX_CELLS) {
      return null;
    }

    let cached = 0;
    for (let i = 0; i < activeCells && cached < MAX_CACHED_ANCHORS; i++) {
      const has = rt.cellHas[i] ?? 0;
      let bestH = Number.NEGATIVE_INFINITY;
      let bestK = -1;

      if ((has & 1) !== 0) {
        const h0 = checkCandidate(groundSampler, ring, rt.cellS0[i] ?? 0, rt.cellU0[i] ?? 0, bestH);
        if (Number.isFinite(h0)) {
          bestH = h0;
          bestK = 0;
        }
      }

      if ((has & 2) !== 0) {
        const h1 = checkCandidate(groundSampler, ring, rt.cellS1[i] ?? 0, rt.cellU1[i] ?? 0, bestH);
        if (Number.isFinite(h1)) {
          bestH = h1;
          bestK = 1;
        }
      }

      if (bestK >= 0) {
        rt.exports.commitAnchor(i, cached++, bestK, bestH, R, capped, seedU32);
      }
    }

    syncCacheOut(rt, scratch, cached);
    scratch.cacheRing = ring;
    scratch.cacheSampler = groundSampler;
    scratch.cacheCenterCellS = centerCellS;
    scratch.cacheCenterCellU = centerCellU;
    scratch.cacheDrawDistM = safeDrawDist;
    scratch.cacheCount = cached;
    rt.ownerScratch = scratch;
  } else if (rt.ownerScratch !== scratch) {
    if (scratch.cacheCount > MAX_CACHED_ANCHORS) return null;
    syncCacheIn(rt, scratch);
    rt.ownerScratch = scratch;
  }

  const cachedCount = scratch.cacheCount;
  if (cachedCount <= 0) return 0;

  const count = rt.exports.packVisible(
    cachedCount,
    cap,
    camTs0,
    camS,
    camU,
    C,
    maxDist2,
    fadeStartM,
    safeDrawDist,
    conditionGain,
  );
  if (count > 0) {
    scratch.instances.set(rt.outInstances.subarray(0, count * INSTANCE_FLOATS));
  }
  return count;
}
