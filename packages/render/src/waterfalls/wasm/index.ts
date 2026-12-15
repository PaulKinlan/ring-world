// Zero-import synchronous WASM kernel wrapper for `render/waterfalls` culling and ribbon
// mesh construction (`packages/render/src/waterfalls/{cull,ribbon}.ts`).
// Falls back cleanly to pure TS when `WebAssembly` is unavailable or synchronous compilation fails.
import { createWasmIdleController, RENDER_WASM_TIER1B_IDLE_MS } from '../../wasm-idle.ts';
import type { MistMode, VisibleWaterfall, WaterfallCameraState } from '../cull.ts';
import type { WaterfallFeature } from '../features.ts';
import { RIBBON_VERTEX_STRIDE_FLOATS, type RibbonMesh } from '../ribbon.ts';
import { WATERFALLS_KERNEL_WASM_B64 } from './bytes.ts';

const OFF_CAM = 0x00000;
const OFF_FEAT_IN = 0x00100;
const OFF_VIS_OUT = 0x06100;
const OFF_MESH_VERTS = 0x0a100;
const OFF_MESH_IDX = 0x16100;

const MAX_BATCH_FEATURES = 256;
const FEAT_F64_STRIDE = 12; // 96 bytes
const FEAT_I32_STRIDE = 24; // 96 bytes
const VIS_F64_STRIDE = 8; // 64 bytes
const VIS_I32_STRIDE = 16; // 64 bytes

const MAX_CHUNK_VERTS = 3072; // 49,152 B at 16 B/vert (0x0A100..0x160FF)
const MAX_CHUNK_INDICES = 20352; // 40,704 B at 2 B/idx (0x16100..0x1FEFF)

const MIST_MODES: readonly MistMode[] = ['none', 'billboards', 'volume'];

const B64_LUT = new Uint8Array(128).fill(255);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  let validLen = len;
  while (validLen > 0 && b64.charCodeAt(validLen - 1) === 61) validLen--;
  const out = new Uint8Array((validLen * 3) >> 2);
  let p = 0;
  for (let i = 0; i < validLen; i += 4) {
    const c0 = b64.charCodeAt(i);
    const c1 = i + 1 < validLen ? b64.charCodeAt(i + 1) : 65;
    const c2 = i + 2 < validLen ? b64.charCodeAt(i + 2) : 65;
    const c3 = i + 3 < validLen ? b64.charCodeAt(i + 3) : 65;
    const a = c0 < 128 ? (B64_LUT[c0] ?? 255) : 255;
    const b = c1 < 128 ? (B64_LUT[c1] ?? 255) : 255;
    const c = c2 < 128 ? (B64_LUT[c2] ?? 255) : 255;
    const d = c3 < 128 ? (B64_LUT[c3] ?? 255) : 255;
    if (a === 255 || b === 255) break;
    out[p++] = (a << 2) | (b >> 4);
    if (i + 2 < validLen && c !== 255) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (i + 3 < validLen && d !== 255) out[p++] = ((c & 3) << 6) | d;
  }
  return p === out.length ? out : out.slice(0, p);
}

/** Decoded bytes of the zero-import waterfalls culling & ribbon WASM kernel. */
export function getWaterfallsWasmBytes(): Uint8Array<ArrayBuffer> {
  return decodeBase64(WATERFALLS_KERNEL_WASM_B64);
}

interface WaterfallsWasmExports {
  mem: WebAssembly.Memory;
  cullWaterfalls(featCount: number): number;
  buildRibbonMeshChunk(
    uSeg: number,
    lipSeg: number,
    dropSeg: number,
    startRow: number,
    rowCount: number,
  ): number;
}

interface WaterfallsWasmKernel {
  readonly exports: WaterfallsWasmExports;
  readonly camF64: Float64Array;
  readonly camI32: Int32Array;
  readonly featF64: Float64Array;
  readonly featI32: Int32Array;
  readonly visF64: Float64Array;
  readonly visI32: Int32Array;
  readonly vertsF32: Float32Array;
  readonly idxU16: Uint16Array;
}

let cachedModule: WebAssembly.Module | null = null;
let cachedKernel: WaterfallsWasmKernel | null | undefined;

const idleCtrl = createWasmIdleController(() => {
  cachedKernel = undefined;
}, RENDER_WASM_TIER1B_IDLE_MS);

/** Releases the 2-page waterfalls WASM instance while keeping the compiled Module cached. */
export function disposeWaterfallsWasmInstance(): void {
  idleCtrl.dispose();
}

function initWaterfallsWasmKernel(): WaterfallsWasmKernel | null {
  try {
    if (
      typeof WebAssembly !== 'object' ||
      WebAssembly === null ||
      typeof WebAssembly.Module !== 'function' ||
      typeof WebAssembly.Instance !== 'function'
    ) {
      return null;
    }
    if (!cachedModule) {
      cachedModule = new WebAssembly.Module(getWaterfallsWasmBytes());
    }
    const inst = new WebAssembly.Instance(cachedModule);
    const exports = inst.exports as Partial<WaterfallsWasmExports>;
    if (
      !exports.mem ||
      typeof exports.cullWaterfalls !== 'function' ||
      typeof exports.buildRibbonMeshChunk !== 'function'
    ) {
      return null;
    }
    const buf = exports.mem.buffer;
    return {
      exports: exports as WaterfallsWasmExports,
      camF64: new Float64Array(buf, OFF_CAM, 16),
      camI32: new Int32Array(buf, OFF_CAM, 32),
      featF64: new Float64Array(buf, OFF_FEAT_IN, MAX_BATCH_FEATURES * FEAT_F64_STRIDE),
      featI32: new Int32Array(buf, OFF_FEAT_IN, MAX_BATCH_FEATURES * FEAT_I32_STRIDE),
      visF64: new Float64Array(buf, OFF_VIS_OUT, MAX_BATCH_FEATURES * VIS_F64_STRIDE),
      visI32: new Int32Array(buf, OFF_VIS_OUT, MAX_BATCH_FEATURES * VIS_I32_STRIDE),
      vertsF32: new Float32Array(
        buf,
        OFF_MESH_VERTS,
        MAX_CHUNK_VERTS * RIBBON_VERTEX_STRIDE_FLOATS,
      ),
      idxU16: new Uint16Array(buf, OFF_MESH_IDX, MAX_CHUNK_INDICES),
    };
  } catch {
    return null;
  }
}

function getWaterfallsWasmKernel(): WaterfallsWasmKernel | null {
  if (cachedKernel === undefined) {
    cachedKernel = initWaterfallsWasmKernel();
  }
  if (cachedKernel !== null) idleCtrl.touch();
  return cachedKernel;
}

/** Clears the cached synchronous WASM instance so runtime fallback can be exercised in tests. */
export function resetWaterfallsWasmCacheForTests(): void {
  idleCtrl.clear();
  cachedModule = null;
  cachedKernel = undefined;
}

/**
 * Builds the canonical indexed ribbon mesh via synchronous zero-import WASM.
 * Returns `null` when WASM is unavailable or a single row exceeds chunk memory.
 */
export function tryBuildRibbonMeshWasm(
  uSegments: number,
  lipSegments: number,
  dropSegments: number,
): RibbonMesh | null {
  const kernel = getWaterfallsWasmKernel();
  if (!kernel) return null;

  const cols = uSegments + 1;
  const vSegments = lipSegments + dropSegments;
  const rows = vSegments + 1;
  const vertexCount = cols * rows;
  const indexCount = uSegments * vSegments * 6;

  const maxVertRows = Math.floor(MAX_CHUNK_VERTS / cols);
  const maxIdxRows = Math.floor(MAX_CHUNK_INDICES / (uSegments * 6));
  const chunkRows = Math.min(maxVertRows, maxIdxRows);
  if (chunkRows <= 0) return null;

  const vertices = new Float32Array(vertexCount * RIBBON_VERTEX_STRIDE_FLOATS);
  const indices = new Uint16Array(indexCount);

  for (let startRow = 0; startRow < rows; startRow += chunkRows) {
    const vertsWritten = kernel.exports.buildRibbonMeshChunk(
      uSegments,
      lipSegments,
      dropSegments,
      startRow,
      chunkRows,
    );
    const idxWritten = kernel.camI32[30] ?? 0;
    if (vertsWritten > 0) {
      vertices.set(
        kernel.vertsF32.subarray(0, vertsWritten * RIBBON_VERTEX_STRIDE_FLOATS),
        startRow * cols * RIBBON_VERTEX_STRIDE_FLOATS,
      );
    }
    if (idxWritten > 0) {
      indices.set(kernel.idxU16.subarray(0, idxWritten), startRow * uSegments * 6);
    }
  }

  return { vertices, indices, vertexCount, indexCount };
}

function kindToId(kind: WaterfallFeature['kind']): number {
  switch (kind) {
    case 'rimCascade':
      return 1;
    case 'dryCascade':
      return 2;
    case 'rapids':
      return 3;
    default:
      return 0;
  }
}

/**
 * Populates surviving `VisibleWaterfall` records into `pool` and `visible` (unsorted) via WASM.
 * Returns `true` when WASM handled culling, or `false` to fall back cleanly to pure TS.
 */
export function tryCullFeaturesWasm(
  features: readonly WaterfallFeature[],
  cam: WaterfallCameraState,
  circumferenceM: number,
  radiusM: number,
  isHero: boolean,
  pool: VisibleWaterfall[],
  visible: VisibleWaterfall[],
  fallbackEval: (
    feature: WaterfallFeature,
    cam: WaterfallCameraState,
    circumferenceM: number,
    radiusM: number,
    isHero: boolean,
    out?: VisibleWaterfall,
  ) => VisibleWaterfall | null,
): boolean {
  const kernel = getWaterfallsWasmKernel();
  if (!kernel) return false;

  const firstFeature = features[0];
  if (!firstFeature) return true;
  if (
    !cam ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(radiusM) ||
    !(radiusM > 0) ||
    !Number.isFinite(cam.camTs0) ||
    !Number.isFinite(cam.camS) ||
    !Number.isFinite(cam.camU) ||
    !Number.isFinite(cam.camH) ||
    !Number.isFinite(cam.yaw) ||
    !Number.isFinite(cam.pitch) ||
    !Number.isFinite(cam.fovRad) ||
    !(cam.fovRad > 0 && cam.fovRad < Math.PI) ||
    !Number.isFinite(cam.aspect) ||
    !(cam.aspect > 0) ||
    !Number.isFinite(cam.heightPx) ||
    !(cam.heightPx > 0)
  ) {
    return true;
  }

  const tiles = circumferenceM / 64;
  if (!Number.isFinite(tiles) || tiles <= 0) return false;

  const cy = Math.cos(cam.yaw);
  const sy = Math.sin(cam.yaw);
  const cp = Math.cos(cam.pitch);
  const sp = Math.sin(cam.pitch);
  const tanHalfY = Math.tan(cam.fovRad * 0.5);
  const tanHalfDiag = Math.hypot(tanHalfY * Math.max(1, cam.aspect), tanHalfY);
  const halfDiag = Math.atan(tanHalfDiag);
  const alpha = halfDiag + 0.08;
  const focalPx = (0.5 * Math.max(1, cam.heightPx)) / Math.max(1e-4, tanHalfY);

  const camF64 = kernel.camF64;
  camF64[0] = cam.camTs0;
  camF64[1] = cam.camS;
  camF64[2] = cam.camU;
  camF64[3] = cam.camH;
  camF64[4] = circumferenceM;
  camF64[5] = 1 / Math.max(1000, radiusM);
  camF64[6] = tiles;
  camF64[7] = cp * cy;
  camF64[8] = cp * sy;
  camF64[9] = sp;
  camF64[10] = alpha;
  camF64[11] = Math.cos(alpha);
  camF64[12] = Math.sin(alpha);
  camF64[13] = focalPx;
  camF64[14] = isHero ? 1 : 0;

  const featF64 = kernel.featF64;
  const featI32 = kernel.featI32;
  const visF64 = kernel.visF64;
  const visI32 = kernel.visI32;
  let poolIdx = 0;

  for (let start = 0; start < features.length; ) {
    let batchCount = 0;
    while (start < features.length && batchCount < MAX_BATCH_FEATURES) {
      const i = start++;
      const f = features[i] as WaterfallFeature;
      if (!f || f.kind === 'rapids') continue;
      const fBase = batchCount * FEAT_F64_STRIDE;
      const iBase = batchCount * FEAT_I32_STRIDE;
      featF64[fBase] = f.ts0;
      featF64[fBase + 1] = f.s;
      featF64[fBase + 2] = f.u;
      featF64[fBase + 3] = f.lipH;
      featF64[fBase + 4] = f.dropM;
      featF64[fBase + 5] = f.widthM;
      featF64[fBase + 6] = f.chuteRunM;
      featF64[fBase + 7] = f.flowDirS;
      featF64[fBase + 8] = f.flowDirU;
      featF64[fBase + 9] = f.dischargeM3s;
      featI32[iBase + 20] = kindToId(f.kind);
      featI32[iBase + 21] = i;
      batchCount++;
    }
    if (batchCount === 0) break;

    const survivors = kernel.exports.cullWaterfalls(batchCount);
    for (let k = 0; k < survivors; k++) {
      const fBase = k * VIS_F64_STRIDE;
      const iBase = k * VIS_I32_STRIDE;
      const origIdx = visI32[iBase] ?? 0;
      const modeOrFlag = visI32[iBase + 1] ?? 0;
      const f = features[origIdx] as WaterfallFeature;

      let slot = pool[poolIdx];
      if (!slot) {
        slot = {
          feature: firstFeature,
          lipMinusCamS: 0,
          lipMinusCamU: 0,
          distanceM: 0,
          projectedHeightPx: 0,
          projectedWidthPx: 0,
          opacityScale: 0,
          mistMode: 'none',
          volumeWeight: 0,
        };
        pool[poolIdx] = slot;
      }

      if (modeOrFlag < 0) {
        const vis = fallbackEval(f, cam, circumferenceM, radiusM, isHero, slot);
        if (vis) {
          visible.push(vis);
          poolIdx++;
        }
        continue;
      }

      slot.feature = f;
      slot.lipMinusCamS = visF64[fBase + 1] ?? 0;
      slot.lipMinusCamU = visF64[fBase + 2] ?? 0;
      slot.distanceM = visF64[fBase + 3] ?? 0;
      slot.projectedHeightPx = visF64[fBase + 4] ?? 0;
      slot.projectedWidthPx = visF64[fBase + 5] ?? 0;
      slot.opacityScale = visF64[fBase + 6] ?? 0;
      slot.volumeWeight = visF64[fBase + 7] ?? 0;
      slot.mistMode = MIST_MODES[modeOrFlag] ?? 'none';
      visible.push(slot);
      poolIdx++;
    }
  }

  return true;
}
