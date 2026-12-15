// Synchronous WebAssembly geometry & foliage hull kernel runtime (#1518).
// Both `shapes-kernel.wasm` (emitTube + card/needle foliage) and `frond-kernel.wasm`
// (frond foliage) are <= 4,096 bytes with zero imports so `new WebAssembly.Module`
// compiles synchronously on browser main threads, Web Workers, and Node. Returns
// `false` cleanly so pure-TS fallbacks handle `workerd` CSP or unsupported sizes.

import type { PlantLeaf } from '@arcward/content';
import { dcosBatch, dsinBatch } from '@arcward/detmath';
import type { Pcg32 } from '@arcward/rng';
import { createWasmIdleController } from '../../../context/wasm-idle.ts';
import type { LeafBounds, LeafSite } from '../foliage.ts';
import type { TubeRing } from '../geom.ts';
import { FROND_KERNEL_WASM_B64, SHAPES_KERNEL_WASM_B64 } from './bytes.ts';

const TWO_PI = 2 * Math.PI;
const MAX_CHUNK = 128;
const MAX_TUBE_SIDES = 32;
const MAX_OUT_VERTS = 4096;
const MAX_OUT_INDICES = 16384;

// Shared WASM linear memory layout (4 pages = 262,144 bytes).
const OFF_COUNTS_I32 = 0x0380 >> 2;
const OFF_TUBE_COS = 0x0400;
const OFF_TUBE_SIN = 0x0500;
const OFF_ENTRIES = 0x0600;
const OFF_FOLIAGE_COS = 0x4600;
const OFF_FOLIAGE_SIN = 0x6600;
const OFF_SCALARS = 0x8600;
const OFF_OUT_POS = 0xa000;
const OFF_OUT_NORM = 0x16000;
const OFF_OUT_ATTR = 0x22000;
const OFF_OUT_IDX = 0x2a000;

interface ShapesExports {
  readonly mem: WebAssembly.Memory;
  emitTube(ringCount: number, radialSides: number, closeTip: number, startGlobVert: number): void;
  emitFoliageChunk(
    n: number,
    leafKind: number,
    simplified: number,
    startGlobVert: number,
    minY: number,
    maxY: number,
    maxR: number,
  ): void;
}

interface FrondExports {
  readonly mem: WebAssembly.Memory;
  emitFrondChunk(
    n: number,
    simplified: number,
    startGlobVert: number,
    minY: number,
    maxY: number,
    maxR: number,
  ): void;
}

interface KernelViews<TExports extends { readonly mem: WebAssembly.Memory }> {
  readonly module: WebAssembly.Module;
  readonly exports: TExports;
  readonly countsI32: Int32Array;
  readonly entriesF64: Float64Array;
  readonly fCosF64: Float64Array;
  readonly fSinF64: Float64Array;
  readonly scalarsF64: Float64Array;
  readonly outPosF32: Float32Array;
  readonly outNormF32: Float32Array;
  readonly outAttrF32: Float32Array;
  readonly outIdxU32: Uint32Array;
}

interface ShapesRuntimeState {
  readonly shapes: KernelViews<ShapesExports>;
  readonly frond: KernelViews<FrondExports>;
  readonly tubeCosF64: Float64Array;
  readonly tubeSinF64: Float64Array;
  cachedTubeSides: number;
  // Reusable scratch angle buffer for batch detmath calls (up to 128 * 4 = 512 angles).
  readonly angleScratch: Float64Array;
  readonly tubeAngleScratch: Float64Array;
}

export interface WasmMeshSink {
  readonly vCount: number;
  appendWasmBatch(
    vDelta: number,
    pos: Float32Array,
    norm: Float32Array,
    attr: Float32Array,
    iDelta: number,
    idx: Uint32Array,
  ): void;
}

let wasmEnabled = true;
let wasmUnavailable = false;
let cachedShapesMod: WebAssembly.Module | null = null;
let cachedFrondMod: WebAssembly.Module | null = null;
let stateCache: ShapesRuntimeState | null = null;
const idleController = createWasmIdleController(() => {
  stateCache = null;
});

/** Releases the 8-page shapes + frond WASM instances while keeping compiled Modules cached. */
export function disposeShapesWasmInstances(): void {
  idleController.dispose();
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function instantiateKernel<TExports extends { readonly mem: WebAssembly.Memory }>(
  module: WebAssembly.Module,
): KernelViews<TExports> | null {
  try {
    const instance = new WebAssembly.Instance(module);
    const exports = instance.exports as unknown as TExports;
    const buf = exports.mem.buffer;
    return {
      module,
      exports,
      countsI32: new Int32Array(buf, 0, OFF_COUNTS_I32 + 2),
      entriesF64: new Float64Array(buf, OFF_ENTRIES, MAX_CHUNK * 16),
      fCosF64: new Float64Array(buf, OFF_FOLIAGE_COS, MAX_CHUNK * 8),
      fSinF64: new Float64Array(buf, OFF_FOLIAGE_SIN, MAX_CHUNK * 8),
      scalarsF64: new Float64Array(buf, OFF_SCALARS, MAX_CHUNK * 5),
      outPosF32: new Float32Array(buf, OFF_OUT_POS, MAX_OUT_VERTS * 3),
      outNormF32: new Float32Array(buf, OFF_OUT_NORM, MAX_OUT_VERTS * 3),
      outAttrF32: new Float32Array(buf, OFF_OUT_ATTR, MAX_OUT_VERTS * 2),
      outIdxU32: new Uint32Array(buf, OFF_OUT_IDX, MAX_OUT_INDICES),
    };
  } catch {
    return null;
  }
}

function ensureCompiledModules(): boolean {
  if (wasmUnavailable) return false;
  if (cachedShapesMod !== null && cachedFrondMod !== null) return true;
  if (
    typeof WebAssembly === 'undefined' ||
    typeof WebAssembly.Module !== 'function' ||
    typeof WebAssembly.Instance !== 'function'
  ) {
    wasmUnavailable = true;
    return false;
  }
  try {
    if (cachedShapesMod === null) {
      cachedShapesMod = new WebAssembly.Module(decodeBase64(SHAPES_KERNEL_WASM_B64));
    }
    if (cachedFrondMod === null) {
      cachedFrondMod = new WebAssembly.Module(decodeBase64(FROND_KERNEL_WASM_B64));
    }
    return true;
  } catch {
    wasmUnavailable = true;
    return false;
  }
}

function getRuntimeState(): ShapesRuntimeState | null {
  if (!wasmEnabled || wasmUnavailable) return null;
  if (stateCache !== null) {
    idleController.touch();
    return stateCache;
  }
  if (!ensureCompiledModules() || cachedShapesMod === null || cachedFrondMod === null) {
    return null;
  }
  try {
    const shapes = instantiateKernel<ShapesExports>(cachedShapesMod);
    if (!shapes) {
      wasmUnavailable = true;
      return null;
    }
    const frond = instantiateKernel<FrondExports>(cachedFrondMod);
    if (!frond) {
      wasmUnavailable = true;
      return null;
    }
    const sBuf = shapes.exports.mem.buffer;
    stateCache = {
      shapes,
      frond,
      tubeCosF64: new Float64Array(sBuf, OFF_TUBE_COS, MAX_TUBE_SIDES),
      tubeSinF64: new Float64Array(sBuf, OFF_TUBE_SIN, MAX_TUBE_SIDES),
      cachedTubeSides: -1,
      angleScratch: new Float64Array(MAX_CHUNK * 4),
      tubeAngleScratch: new Float64Array(MAX_TUBE_SIDES),
    };
    idleController.touch();
    return stateCache;
  } catch {
    wasmUnavailable = true;
    stateCache = null;
    return null;
  }
}

/** Toggle WASM acceleration on/off (primarily for TS parity & fallback tests). */
export function setShapesWasmEnabled(enabled: boolean): void {
  wasmEnabled = enabled;
}

/** Whether WASM acceleration is currently enabled (respects `setShapesWasmEnabled`). */
export function isShapesWasmEnabled(): boolean {
  return wasmEnabled;
}

/** Whether synchronous compilation/instantiation succeeded in this runtime. */
export function isShapesWasmSupported(): boolean {
  return getRuntimeState() !== null;
}

/** Compiled modules for worker-pool pre-compilation inspection, or `null` if unavailable. */
export function getShapesWasmModules(): {
  shapes: WebAssembly.Module | null;
  frond: WebAssembly.Module | null;
} {
  const st = getRuntimeState();
  return st ? { shapes: st.shapes.module, frond: st.frond.module } : { shapes: null, frond: null };
}

function flushBatch<TExports extends { readonly mem: WebAssembly.Memory }>(
  sink: WasmMeshSink,
  kv: KernelViews<TExports>,
): boolean {
  const vDelta = kv.countsI32[OFF_COUNTS_I32] ?? 0;
  const iDelta = kv.countsI32[OFF_COUNTS_I32 + 1] ?? 0;
  if (vDelta < 0 || vDelta > MAX_OUT_VERTS || iDelta < 0 || iDelta > MAX_OUT_INDICES) {
    return false;
  }
  if (vDelta === 0 && iDelta === 0) return true;
  sink.appendWasmBatch(vDelta, kv.outPosF32, kv.outNormF32, kv.outAttrF32, iDelta, kv.outIdxU32);
  return true;
}

/**
 * Emit a tapered tube mesh via `shapes-kernel.wasm`. Returns `false` when WASM
 * is disabled, unsupported (e.g. `workerd`), or the tube exceeds fixed scratch capacity.
 */
export function tryEmitTubeWasm(
  sink: WasmMeshSink,
  rings: readonly TubeRing[],
  radialSides: number,
  closeTip: boolean,
): boolean {
  const st = getRuntimeState();
  if (!st || !sink || !Array.isArray(rings)) return false;
  const ringCount = rings.length;
  if (
    !Number.isInteger(radialSides) ||
    ringCount < 2 ||
    ringCount > MAX_CHUNK ||
    radialSides < 3 ||
    radialSides > MAX_TUBE_SIDES
  ) {
    return false;
  }
  const vTotal = ringCount * radialSides + (closeTip ? 1 : 0);
  const iTotal = (ringCount - 1) * radialSides * 6 + (closeTip ? radialSides * 3 : 0);
  if (
    vTotal > MAX_OUT_VERTS ||
    iTotal > MAX_OUT_INDICES ||
    !Number.isSafeInteger(sink.vCount) ||
    sink.vCount < 0 ||
    sink.vCount + vTotal > 0xffff_ffff
  ) {
    return false;
  }

  for (let r = 0; r < ringCount; r++) {
    const ring = rings[r];
    if (!ring?.pos || !ring.dir || !ring.u || !ring.v) return false;
  }

  if (st.cachedTubeSides !== radialSides) {
    const angles = st.tubeAngleScratch.subarray(0, radialSides);
    for (let k = 0; k < radialSides; k++) {
      angles[k] = (k / radialSides) * TWO_PI;
    }
    dcosBatch(angles, st.tubeCosF64.subarray(0, radialSides));
    dsinBatch(angles, st.tubeSinF64.subarray(0, radialSides));
    st.cachedTubeSides = radialSides;
  }

  const entries = st.shapes.entriesF64;
  for (let r = 0; r < ringCount; r++) {
    const ring = rings[r] as TubeRing;
    const base = r * 16;
    entries[base] = ring.pos.x;
    entries[base + 1] = ring.pos.y;
    entries[base + 2] = ring.pos.z;
    entries[base + 3] = ring.dir.x;
    entries[base + 4] = ring.dir.y;
    entries[base + 5] = ring.dir.z;
    entries[base + 6] = ring.u.x;
    entries[base + 7] = ring.u.y;
    entries[base + 8] = ring.u.z;
    entries[base + 9] = ring.v.x;
    entries[base + 10] = ring.v.y;
    entries[base + 11] = ring.v.z;
    entries[base + 12] = ring.radius;
    entries[base + 13] = ring.slope;
    entries[base + 14] = ring.sway;
    entries[base + 15] = ring.lockGround ? 1 : 0;
  }

  try {
    st.shapes.exports.emitTube(ringCount, radialSides, closeTip ? 1 : 0, sink.vCount);
    return flushBatch(sink, st.shapes);
  } catch {
    return false;
  }
}

function packLeafSites(
  entries: Float64Array,
  sites: readonly LeafSite[],
  start: number,
  count: number,
): void {
  for (let i = 0; i < count; i++) {
    const s = sites[start + i] as LeafSite;
    const base = i * 16;
    entries[base] = s.pos.x;
    entries[base + 1] = s.pos.y;
    entries[base + 2] = s.pos.z;
    entries[base + 3] = s.dir.x;
    entries[base + 4] = s.dir.y;
    entries[base + 5] = s.dir.z;
    entries[base + 6] = s.upHint.x;
    entries[base + 7] = s.upHint.y;
    entries[base + 8] = s.upHint.z;
    entries[base + 9] = s.radius;
    entries[base + 10] = s.sway;
    entries[base + 11] = s.archDrop;
    entries[base + 12] = s.flattenY;
    entries[base + 13] = s.widthScale;
  }
}

function packCardChunk(
  st: ShapesRuntimeState,
  sites: readonly LeafSite[],
  start: number,
  count: number,
  rng: Pcg32,
  simplified: boolean,
): void {
  const kv = st.shapes;
  const angles = st.angleScratch.subarray(0, count * 4);
  const scalars = kv.scalarsF64;
  for (let i = 0; i < count; i++) {
    const site = sites[start + i] as LeafSite;
    const rotOffset = rng.nextFloat() * TWO_PI;
    const rxScale = simplified ? 1.12 : 1.02 + rng.range(-0.1, 0.18);
    const scBase = i * 5;
    scalars[scBase] = rxScale;
    const aBase = i * 4;
    for (let k = 0; k < 4; k++) {
      const jitter = simplified ? 0 : rng.range(-0.18, 0.18);
      angles[aBase + k] = rotOffset + (k / 4) * TWO_PI + jitter;
      const radialScale = simplified ? 1 : rng.range(0.84, 1.16);
      scalars[scBase + 1 + k] = site.radius * rxScale * radialScale;
    }
  }
  dcosBatch(angles, kv.fCosF64.subarray(0, count * 4));
  dsinBatch(angles, kv.fSinF64.subarray(0, count * 4));
}

function packNeedleChunk(
  st: ShapesRuntimeState,
  sites: readonly LeafSite[],
  start: number,
  count: number,
  rng: Pcg32,
  simplified: boolean,
): void {
  if (simplified) return;
  const kv = st.shapes;
  const angles = st.angleScratch.subarray(0, count);
  const scalars = kv.scalarsF64;
  for (let i = 0; i < count; i++) {
    const site = sites[start + i] as LeafSite;
    const scBase = i * 2;
    scalars[scBase] = site.radius * rng.range(1.65, 2.05);
    scalars[scBase + 1] = site.radius * rng.range(0.32, 0.44) * site.widthScale;
    angles[i] = rng.range(0.36, 0.54);
  }
  dcosBatch(angles, kv.fCosF64.subarray(0, count));
  dsinBatch(angles, kv.fSinF64.subarray(0, count));
}

function packFrondChunk(
  kv: KernelViews<FrondExports>,
  sites: readonly LeafSite[],
  start: number,
  count: number,
  rng: Pcg32,
  simplified: boolean,
): void {
  if (simplified) return;
  const scalars = kv.scalarsF64;
  for (let i = 0; i < count; i++) {
    const site = sites[start + i] as LeafSite;
    const scBase = i * 2;
    scalars[scBase] = site.radius * rng.range(1.65, 2.02);
    scalars[scBase + 1] = site.radius * rng.range(0.3, 0.4) * site.widthScale;
  }
}

/**
 * Emit all foliage clusters/fronds for `sites` via WASM hull kernels, chunked in
 * lockstep RNG order so output is bit-for-bit identical to the pure-TS emitter.
 * Returns `false` if WASM is unavailable/disabled so `foliage.ts` runs its TS path.
 */
export function tryEmitFoliageSitesWasm(
  sink: WasmMeshSink,
  leafKind: PlantLeaf,
  sites: readonly LeafSite[],
  rng: Pcg32,
  bounds: LeafBounds,
  simplified: boolean,
): boolean {
  const st = getRuntimeState();
  if (
    !st ||
    !sink ||
    !bounds ||
    !rng ||
    !Array.isArray(sites) ||
    (leafKind !== 'card' && leafKind !== 'needle' && leafKind !== 'frond')
  ) {
    return false;
  }
  if (sites.length === 0) return true;
  if (!Number.isSafeInteger(sink.vCount) || sink.vCount < 0) return false;
  // Upper bound of vertices emitted per site (frond=16, card/needle<=12) to guard u32 wrap upfront.
  if (sink.vCount + sites.length * 16 > 0xffff_ffff) return false;
  for (let i = 0; i < sites.length; i++) {
    const s = sites[i];
    if (!s?.pos || !s.dir || !s.upHint) return false;
  }

  const simpFlag = simplified ? 1 : 0;
  const maxY = Number.isFinite(bounds.maxY) ? bounds.maxY : Number.POSITIVE_INFINITY;
  const minY = Math.min(Number.isFinite(bounds.minY) ? bounds.minY : maxY, maxY);
  const maxR = Number.isFinite(bounds.maxR) ? Math.max(0, bounds.maxR) : Number.POSITIVE_INFINITY;

  try {
    for (let start = 0; start < sites.length; start += MAX_CHUNK) {
      const count = Math.min(MAX_CHUNK, sites.length - start);
      if (leafKind === 'frond') {
        packLeafSites(st.frond.entriesF64, sites, start, count);
        packFrondChunk(st.frond, sites, start, count, rng, simplified);
        st.frond.exports.emitFrondChunk(count, simpFlag, sink.vCount, minY, maxY, maxR);
        if (!flushBatch(sink, st.frond)) return false;
      } else {
        const kindId = leafKind === 'card' ? 0 : 1;
        packLeafSites(st.shapes.entriesF64, sites, start, count);
        if (kindId === 0) {
          packCardChunk(st, sites, start, count, rng, simplified);
        } else {
          packNeedleChunk(st, sites, start, count, rng, simplified);
        }
        st.shapes.exports.emitFoliageChunk(count, kindId, simpFlag, sink.vCount, minY, maxY, maxR);
        if (!flushBatch(sink, st.shapes)) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}
