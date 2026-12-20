// Synchronous WAT/WASM accelerator for `?flags=building` (`packBuildingBatchInto` &
// `buildAllBuildingMeshes`), backed by `building-kernel.wasm` (<= 4,096 B, 0 imports, 8 pages).
// Falls back transparently to scalar TS in `workerd` or environments disallowing sync WebAssembly.

import { createWasmIdleController, RENDER_WASM_TIER1_IDLE_MS } from '../wasm-idle.ts';
import type { BuildingPackScratch } from './batch.ts';
import {
  BUILDING_INSTANCE_FLOATS,
  BUILDING_PART_COUNT,
  BUILDING_PART_KINDS,
  BUILDING_VERTEX_FLOATS,
  type BuildingMeshBuffers,
  type BuildingMeshRange,
  type BuildingRenderBatch,
} from './types.ts';
import { BUILDING_KERNEL_WASM_B64 } from './wasm/bytes.ts';

export const BUILDING_WASM_MAX_INPUT = 8192;
export const BUILDING_WASM_MAX_VISIBLE = 4096;
export const BUILDING_WASM_MEMORY_PAGES = 8;
const BUILDING_WASM_CHUNK_CAP = 4096;
const LOCAL_PART_COUNT = BUILDING_PART_COUNT;
const LOCAL_INSTANCE_FLOATS = BUILDING_INSTANCE_FLOATS;

const FLAG_HAS_TS0 = 1;
const FLAG_HAS_SCALE = 2;
const FLAG_HAS_SX = 4;
const FLAG_HAS_SY = 8;
const FLAG_HAS_SZ = 16;
const FLAG_HAS_PITCH = 32;
const FLAG_HAS_SHELTERED = 64;
const FLAG_HAS_WEATHER = 128;
const FLAG_HAS_SEED = 256;
const FLAG_HAS_TINT_R = 512;
const FLAG_HAS_TINT_G = 1024;
const FLAG_HAS_TINT_B = 2048;
const FLAG_HAS_PROVINCE = 4096;
const FLAG_HAS_PREVIEW = 8192;
const FLAG_GATHERED_SRC = 16384;

const COUNTS_I32 = 64 >> 2;
const OFFSETS_I32 = 96 >> 2;
const MESH_STATE_I32 = 160 >> 2;
const GHOST_COUNTS_I32 = 176 >> 2;
const GHOST_OFFSETS_I32 = 208 >> 2;

// Aliased 256 KiB region (1024..263167): Pass-1 TS0/S/U, Mesh verts/indices, Pass-2 OUT_INST.
const IN_TS0_F64 = 1024 >> 3;
const IN_S_F64 = 33792 >> 3;
const IN_U_F64 = 66560 >> 3;
const MESH_VERTS_F32 = 1024 >> 2;
const MESH_INDICES_U16 = 33792 >> 1;
const OUT_INST_F32 = 1024 >> 2;

// Persistent columns + visible buckets (263168..521215) for CAP_P2 = 4096.
const IN_H_F32 = 263168 >> 2;
const IN_YAW_F32 = 279552 >> 2;
const IN_PITCH_F32 = 295936 >> 2;
const IN_SX_F32 = 312320 >> 2;
const IN_SY_F32 = 328704 >> 2;
const IN_SZ_F32 = 345088 >> 2;
const IN_SCALE_F32 = 361472 >> 2;
const IN_TINT_R_F32 = 377856 >> 2;
const IN_TINT_G_F32 = 394240 >> 2;
const IN_TINT_B_F32 = 410624 >> 2;
const IN_WEATHER_F32 = 427008 >> 2;
const IN_SEED_U32 = 443392 >> 2;
const IN_KIND_U8 = 459776;
const IN_SHELTERED_U8 = 463872;
const IN_PREVIEW_U8 = 467968;
const B_IDX_I32 = 472064 >> 2;

interface BuildingKernelExports {
  readonly mem: WebAssembly.Memory;
  cull_reset(): void;
  cull_chunk(
    baseIdx: number,
    limit: number,
    maxCap: number,
    camTs0: number,
    camS: number,
    camU: number,
    camH: number,
    circM: number,
    maxDistSq: number,
    flags: number,
  ): number;
  pack_visible(flags: number, provR: number, provG: number, provB: number): number;
  pack_building_batch(
    limit: number,
    maxCap: number,
    camTs0: number,
    camS: number,
    camU: number,
    camH: number,
    circM: number,
    maxDistSq: number,
    flags: number,
    provR: number,
    provG: number,
    provB: number,
  ): number;
  mesh_reset(): void;
  mesh_set_base(): void;
  mesh_push_prism(
    cx: number,
    cy: number,
    cz: number,
    hx: number,
    hy: number,
    hz: number,
    topScaleX: number,
    topScaleY: number,
    accent: number,
    rough: number,
  ): void;
}

interface BuildingWasmRuntime {
  readonly exports: BuildingKernelExports;
  readonly i32: Int32Array;
  readonly u32: Uint32Array;
  readonly u16: Uint16Array;
  readonly u8: Uint8Array;
  readonly f32: Float32Array;
  readonly f64: Float64Array;
}

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: BuildingWasmRuntime | null = null;
let wasmUnavailable = false;
let disabledForTest = false;

const idleCtrl = createWasmIdleController(() => {
  runtime = null;
}, RENDER_WASM_TIER1_IDLE_MS);

/** Releases the 8-page building WASM instance while keeping the compiled Module cached. */
export function disposeBuildingWasmInstance(): void {
  idleCtrl.dispose();
}

/** Reports current active WASM linear memory bytes (`0` when idle-disposed). */
export function getBuildingWasmMemoryBytesForTest(): number {
  return runtime ? runtime.exports.mem.buffer.byteLength : 0;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Returns raw compiled `building-kernel.wasm` bytes (2,768 B <= 4,096 B). */
export function getBuildingWasmBytes(): Uint8Array<ArrayBuffer> {
  if (!cachedBytes) cachedBytes = decodeBase64(BUILDING_KERNEL_WASM_B64);
  return cachedBytes;
}

function acquireRuntime(): BuildingWasmRuntime | null {
  if (disabledForTest || wasmUnavailable) return null;
  if (runtime) {
    idleCtrl.touch();
    return runtime;
  }
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') {
    wasmUnavailable = true;
    return null;
  }
  try {
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(getBuildingWasmBytes());
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as unknown as BuildingKernelExports;
    const buf = exp.mem.buffer;
    runtime = {
      exports: exp,
      i32: new Int32Array(buf),
      u32: new Uint32Array(buf),
      u16: new Uint16Array(buf),
      u8: new Uint8Array(buf),
      f32: new Float32Array(buf),
      f64: new Float64Array(buf),
    };
    idleCtrl.touch();
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

/** Reports whether synchronous WebAssembly acceleration is currently active. */
export function isBuildingWasmActive(): boolean {
  return acquireRuntime() !== null;
}

/** Test hook simulating `workerd`/CSP fallback without dynamic WASM compilation. */
export function setBuildingWasmDisabled(disabled: boolean): void {
  disabledForTest = disabled;
}

function copyF64Range(
  dst: Float64Array,
  dstOff: number,
  src: Float64Array | Float32Array | Int32Array,
  srcOff: number,
  count: number,
): void {
  if (src instanceof Float64Array) {
    dst.set(src.subarray(srcOff, srcOff + count), dstOff);
    return;
  }
  for (let i = 0; i < count; i++) {
    dst[dstOff + i] = src[srcOff + i] ?? 0;
  }
}

function copyKindSlice(
  dst: Uint8Array,
  dstOff: number,
  src: NonNullable<BuildingRenderBatch['kindId']>,
  srcOff: number,
  count: number,
): void {
  if (src instanceof Uint8Array) {
    dst.set(src.subarray(srcOff, srcOff + count), dstOff);
    return;
  }
  for (let i = 0; i < count; i++) {
    const k = src[srcOff + i] ?? 0;
    dst[dstOff + i] = k > 4 ? 4 : Math.max(k, 0);
  }
}

function copyPreviewSlice(
  dst: Uint8Array,
  dstOff: number,
  src: NonNullable<BuildingRenderBatch['preview']>,
  srcOff: number,
  count: number,
): void {
  if (src instanceof Uint8Array) {
    dst.set(src.subarray(srcOff, srcOff + count), dstOff);
    return;
  }
  for (let i = 0; i < count; i++) {
    const pv = src[srcOff + i];
    dst[dstOff + i] = pv === 1 || pv === 2 || pv === 3 ? pv : 0;
  }
}

function gatherF32(
  dst: Float32Array,
  dstOff: number,
  src: ArrayLike<number>,
  idx: Int32Array,
  count: number,
): void {
  for (let k = 0; k < count; k++) {
    dst[dstOff + k] = src[idx[k] as number] as number;
  }
}

function gatherU32(
  dst: Uint32Array,
  dstOff: number,
  src: ArrayLike<number>,
  idx: Int32Array,
  count: number,
): void {
  for (let k = 0; k < count; k++) {
    dst[dstOff + k] = src[idx[k] as number] as number;
  }
}

/**
 * Runs Float64 SIMD wrap culling, bucket counting, prefix sums, and 64 B SIMD packing in WAT/WASM.
 * Returns visible count when accelerated, or `-1` when caller should run scalar TS fallback.
 */
export function packBuildingBatchWithWasm(
  batch: BuildingRenderBatch,
  camTs0: number,
  camS: number,
  camU: number,
  camH: number,
  circumferenceM: number,
  maxDistSq: number,
  scratch: BuildingPackScratch,
  limit: number,
): number {
  const maxCap = scratch.maxVisible;
  if (limit <= 0 || maxCap <= 0) return -1;
  if (limit > BUILDING_WASM_MAX_INPUT || maxCap > BUILDING_WASM_MAX_VISIBLE) return -1;

  const kindsArr = batch.partKindId ?? batch.kindId;
  if (!kindsArr || kindsArr.length < limit) return -1;
  if (batch.yawRad.length < limit) return -1;

  const rt = acquireRuntime();
  if (!rt) return -1;

  const ts0Arr = batch.ts0;
  const scaleArr = batch.scale;
  const sxArr = batch.scaleX;
  const syArr = batch.scaleY;
  const szArr = batch.scaleZ;
  const pitchArr = batch.pitchRad;
  const shelteredArr = batch.enclosed ?? batch.sheltered;
  const weatherArr = batch.patina ?? batch.weathering;
  const seedArr = batch.seed;
  const previewArr = batch.preview;
  const tintRArr = batch.tintR;
  const tintGArr = batch.tintG;
  const tintBArr = batch.tintB;

  if (
    (ts0Arr && ts0Arr.length < limit) ||
    (scaleArr && scaleArr.length < limit) ||
    (sxArr && sxArr.length < limit) ||
    (syArr && syArr.length < limit) ||
    (szArr && szArr.length < limit) ||
    (pitchArr && pitchArr.length < limit) ||
    (shelteredArr && shelteredArr.length < limit) ||
    (weatherArr && weatherArr.length < limit) ||
    (seedArr && seedArr.length < limit) ||
    (previewArr && previewArr.length < limit) ||
    (tintRArr && tintRArr.length < limit) ||
    (tintGArr && tintGArr.length < limit) ||
    (tintBArr && tintBArr.length < limit)
  ) {
    return -1;
  }

  let flags = 0;
  if (ts0Arr) flags |= FLAG_HAS_TS0;
  if (scaleArr) flags |= FLAG_HAS_SCALE;
  if (sxArr) flags |= FLAG_HAS_SX;
  if (syArr) flags |= FLAG_HAS_SY;
  if (szArr) flags |= FLAG_HAS_SZ;
  if (pitchArr) flags |= FLAG_HAS_PITCH;
  if (shelteredArr) flags |= FLAG_HAS_SHELTERED;
  if (weatherArr) flags |= FLAG_HAS_WEATHER;
  if (seedArr) flags |= FLAG_HAS_SEED;
  if (previewArr) flags |= FLAG_HAS_PREVIEW;
  if (tintRArr) flags |= FLAG_HAS_TINT_R;
  if (tintGArr) flags |= FLAG_HAS_TINT_G;
  if (tintBArr) flags |= FLAG_HAS_TINT_B;

  let provR = 0;
  let provG = 0;
  let provB = 0;
  if (batch.provinceTint) {
    flags |= FLAG_HAS_PROVINCE;
    provR = batch.provinceTint[0];
    provG = batch.provinceTint[1];
    provB = batch.provinceTint[2];
  }

  let visible = 0;
  if (limit <= BUILDING_WASM_CHUNK_CAP) {
    copyF64Range(rt.f64, IN_S_F64, batch.s, 0, limit);
    rt.f64.set(batch.u.subarray(0, limit), IN_U_F64);
    rt.f32.set(batch.h.subarray(0, limit), IN_H_F32);
    rt.f32.set(batch.yawRad.subarray(0, limit), IN_YAW_F32);
    copyKindSlice(rt.u8, IN_KIND_U8, kindsArr, 0, limit);

    if (ts0Arr) copyF64Range(rt.f64, IN_TS0_F64, ts0Arr, 0, limit);
    if (scaleArr) rt.f32.set(scaleArr.subarray(0, limit), IN_SCALE_F32);
    if (sxArr) rt.f32.set(sxArr.subarray(0, limit), IN_SX_F32);
    if (syArr) rt.f32.set(syArr.subarray(0, limit), IN_SY_F32);
    if (szArr) rt.f32.set(szArr.subarray(0, limit), IN_SZ_F32);
    if (pitchArr) rt.f32.set(pitchArr.subarray(0, limit), IN_PITCH_F32);
    if (shelteredArr) rt.u8.set(shelteredArr.subarray(0, limit), IN_SHELTERED_U8);
    if (weatherArr) rt.f32.set(weatherArr.subarray(0, limit), IN_WEATHER_F32);
    if (seedArr) rt.u32.set(seedArr.subarray(0, limit), IN_SEED_U32);
    if (previewArr) copyPreviewSlice(rt.u8, IN_PREVIEW_U8, previewArr, 0, limit);
    if (tintRArr) rt.f32.set(tintRArr.subarray(0, limit), IN_TINT_R_F32);
    if (tintGArr) rt.f32.set(tintGArr.subarray(0, limit), IN_TINT_G_F32);
    if (tintBArr) rt.f32.set(tintBArr.subarray(0, limit), IN_TINT_B_F32);

    visible = rt.exports.pack_building_batch(
      limit,
      maxCap,
      camTs0,
      camS,
      camU,
      camH,
      circumferenceM,
      maxDistSq,
      flags,
      provR,
      provG,
      provB,
    );
  } else {
    rt.exports.cull_reset();
    for (let off = 0; off < limit; off += BUILDING_WASM_CHUNK_CAP) {
      const len = Math.min(BUILDING_WASM_CHUNK_CAP, limit - off);
      if (ts0Arr) copyF64Range(rt.f64, IN_TS0_F64, ts0Arr, off, len);
      copyF64Range(rt.f64, IN_S_F64, batch.s, off, len);
      rt.f64.set(batch.u.subarray(off, off + len), IN_U_F64);
      rt.f32.set(batch.h.subarray(off, off + len), IN_H_F32);
      copyKindSlice(rt.u8, IN_KIND_U8, kindsArr, off, len);
      if (previewArr) copyPreviewSlice(rt.u8, IN_PREVIEW_U8, previewArr, off, len);
      visible = rt.exports.cull_chunk(
        off,
        len,
        maxCap,
        camTs0,
        camS,
        camU,
        camH,
        circumferenceM,
        maxDistSq,
        flags,
      );
      if (visible >= maxCap) break;
    }
    if (visible > 0) {
      const idx = rt.i32.subarray(B_IDX_I32, B_IDX_I32 + visible);
      gatherF32(rt.f32, IN_H_F32, batch.h, idx, visible);
      gatherF32(rt.f32, IN_YAW_F32, batch.yawRad, idx, visible);
      for (let k = 0; k < visible; k++) {
        const sIdx = idx[k] as number;
        const kind = kindsArr[sIdx] ?? 0;
        rt.u8[IN_KIND_U8 + k] = kind > 4 ? 4 : Math.max(kind, 0);
      }
      if (scaleArr) gatherF32(rt.f32, IN_SCALE_F32, scaleArr, idx, visible);
      if (sxArr) gatherF32(rt.f32, IN_SX_F32, sxArr, idx, visible);
      if (syArr) gatherF32(rt.f32, IN_SY_F32, syArr, idx, visible);
      if (szArr) gatherF32(rt.f32, IN_SZ_F32, szArr, idx, visible);
      if (pitchArr) gatherF32(rt.f32, IN_PITCH_F32, pitchArr, idx, visible);
      if (shelteredArr) {
        for (let k = 0; k < visible; k++) {
          rt.u8[IN_SHELTERED_U8 + k] = shelteredArr[idx[k] as number] ?? 0;
        }
      }
      if (weatherArr) gatherF32(rt.f32, IN_WEATHER_F32, weatherArr, idx, visible);
      if (seedArr) gatherU32(rt.u32, IN_SEED_U32, seedArr, idx, visible);
      if (previewArr) {
        for (let k = 0; k < visible; k++) {
          const pv = previewArr[idx[k] as number];
          rt.u8[IN_PREVIEW_U8 + k] = pv === 1 || pv === 2 || pv === 3 ? pv : 0;
        }
      }
      if (tintRArr) gatherF32(rt.f32, IN_TINT_R_F32, tintRArr, idx, visible);
      if (tintGArr) gatherF32(rt.f32, IN_TINT_G_F32, tintGArr, idx, visible);
      if (tintBArr) gatherF32(rt.f32, IN_TINT_B_F32, tintBArr, idx, visible);

      visible = rt.exports.pack_visible(flags | FLAG_GATHERED_SRC, provR, provG, provB);
    }
  }

  for (let p = 0; p < LOCAL_PART_COUNT; p++) {
    const cnt = visible > 0 ? (rt.i32[COUNTS_I32 + p] ?? 0) : 0;
    const off = visible > 0 ? (rt.i32[OFFSETS_I32 + p] ?? 0) : 0;
    scratch.partCounts[p] = cnt;
    scratch.partOffsets[p] = off;
    scratch.partCursors[p] = off + cnt;
    const gCnt = visible > 0 ? (rt.i32[GHOST_COUNTS_I32 + p] ?? 0) : 0;
    const gOff = visible > 0 ? (rt.i32[GHOST_OFFSETS_I32 + p] ?? 0) : 0;
    scratch.ghostCounts[p] = gCnt;
    scratch.ghostOffsets[p] = gOff;
    scratch.ghostCursors[p] = gOff + gCnt;
  }

  if (visible > 0) {
    scratch.instanceData.set(
      rt.f32.subarray(OUT_INST_F32, OUT_INST_F32 + visible * LOCAL_INSTANCE_FLOATS),
    );
  }
  return visible;
}

const PART_PRISMS: ReadonlyArray<ReadonlyArray<readonly number[]>> = [
  // 0: timber-beam
  [
    [0, 0, 0.14, 1.05, 0.14, 0.14, 0.94, 0.88, 0.08, 0.78],
    [-0.82, 0, 0.14, 0.1, 0.16, 0.16, 1.0, 1.0, 0.82, 0.42],
    [0.82, 0, 0.14, 0.1, 0.16, 0.16, 1.0, 1.0, 0.82, 0.42],
  ],
  // 1: stone-wall
  [
    [0, 0, 0.14, 1.02, 0.28, 0.14, 0.96, 0.9, 0.15, 0.88],
    [0, 0, 1.24, 0.98, 0.21, 0.96, 0.98, 0.94, 0.05, 0.84],
    [0, 0, 1.56, 1.0, 0.23, 0.07, 1.0, 1.0, 0.72, 0.65],
    [0, 0, 2.3, 1.04, 0.26, 0.1, 0.94, 0.88, 0.45, 0.72],
  ],
  // 2: roof-slate
  [
    [0, 0, 0.08, 1.1, 1.1, 0.08, 0.96, 0.96, 0.1, 0.74],
    [0, -0.32, 0.22, 1.08, 0.48, 0.07, 0.95, 0.86, 0.35, 0.68],
    [0, 0.32, 0.22, 1.08, 0.48, 0.07, 0.95, 0.86, 0.35, 0.68],
    [0, 0, 0.35, 1.12, 0.16, 0.07, 0.92, 0.72, 0.78, 0.52],
  ],
  // 3: alloy-strut
  [
    [-0.88, 0, 0.06, 0.22, 0.24, 0.06, 0.85, 0.85, 0.75, 0.34],
    [0.88, 0, 0.06, 0.22, 0.24, 0.06, 0.85, 0.85, 0.75, 0.34],
    [0, 0, 0.55, 0.96, 0.09, 0.45, 0.84, 0.78, 0.9, 0.28],
  ],
  // 4: shelter-beacon
  [
    [0, 0, 0.14, 0.36, 0.36, 0.14, 0.86, 0.86, 0.2, 0.82],
    [0, 0, 0.78, 0.15, 0.15, 0.34, 0.82, 0.82, 1.0, 0.22],
    [-0.22, -0.22, 0.74, 0.05, 0.05, 0.48, 0.9, 0.9, 0.65, 0.42],
    [0.22, -0.22, 0.74, 0.05, 0.05, 0.48, 0.9, 0.9, 0.65, 0.42],
    [0.22, 0.22, 0.74, 0.05, 0.05, 0.48, 0.9, 0.9, 0.65, 0.42],
    [-0.22, 0.22, 0.74, 0.05, 0.05, 0.48, 0.9, 0.9, 0.65, 0.42],
    [0, 0, 1.32, 0.3, 0.3, 0.1, 0.72, 0.72, 0.5, 0.52],
  ],
];

/** Builds all 5 outward-CW procedural part meshes via WAT/WASM, or returns `null` if unavailable. */
export function buildAllBuildingMeshesWithWasm(): BuildingMeshBuffers | null {
  const rt = acquireRuntime();
  if (!rt) return null;

  rt.exports.mesh_reset();
  const ranges: BuildingMeshRange[] = [];

  for (let p = 0; p < BUILDING_PART_COUNT; p++) {
    const kind = BUILDING_PART_KINDS[p] ?? 'stone-wall';
    const baseVertex = Math.trunc((rt.i32[MESH_STATE_I32] ?? 0) / BUILDING_VERTEX_FLOATS);
    const firstIndex = rt.i32[MESH_STATE_I32 + 1] ?? 0;
    rt.exports.mesh_set_base();
    const prisms = PART_PRISMS[p] ?? [];
    for (let j = 0; j < prisms.length; j++) {
      const a = prisms[j] as readonly number[];
      rt.exports.mesh_push_prism(
        a[0] ?? 0,
        a[1] ?? 0,
        a[2] ?? 0,
        a[3] ?? 0,
        a[4] ?? 0,
        a[5] ?? 0,
        a[6] ?? 1,
        a[7] ?? 1,
        a[8] ?? 0,
        a[9] ?? 0.5,
      );
    }
    const endIndex = rt.i32[MESH_STATE_I32 + 1] ?? 0;
    ranges.push({
      kind,
      kindId: p,
      firstIndex,
      indexCount: endIndex - firstIndex,
      baseVertex,
    });
  }

  const totalVertFloats = rt.i32[MESH_STATE_I32] ?? 0;
  const totalIndices = rt.i32[MESH_STATE_I32 + 1] ?? 0;
  return {
    vertices: new Float32Array(rt.f32.subarray(MESH_VERTS_F32, MESH_VERTS_F32 + totalVertFloats)),
    indices: new Uint16Array(rt.u16.subarray(MESH_INDICES_U16, MESH_INDICES_U16 + totalIndices)),
    ranges,
  };
}
