// Zero-import synchronous WebAssembly SIMD runtime bridge for `shadows/cascades.ts` and
// `shadows/casters.ts` (#736).
// Environments that disallow synchronous Wasm compilation or lack Wasm SIMD fall back
// transparently to pure TypeScript reference implementations.
import { createWasmIdleController, RENDER_WASM_TIER1_IDLE_MS } from '../../wasm-idle.ts';
import { CASCADES_KERNEL_WASM_B64 } from './bytes.ts';

export const SHADOW_WASM_MAX_CASCADES = 4;
export const SHADOW_WASM_BATCH_MAX = 2048;

// Byte / typed-array offsets matching `cascades-kernel.wat` fixed 2-page static memory (131,072 B).
const OFF_VP_F32 = 128 >> 2;
const OFF_FAR_F32 = 384 >> 2;
const OFF_INFO_F32 = 400 >> 2;
const OFF_FRAME_FAR_F64 = 416 >> 3;
const OFF_FRAME_SPHERE_F64 = 448 >> 3;
const OFF_FRAME_TEXEL_F64 = 576 >> 3;
const OFF_FRAME_DEPTH_F64 = 608 >> 3;
const OFF_FRAME_SUN_F64 = 640 >> 3;
const OFF_OUT_I32 = 672 >> 2;

const OFF_CULL_SX_F64 = 1024 >> 3;
const OFF_CULL_SY_F64 = 1056 >> 3;
const OFF_CULL_SZ_F64 = 1088 >> 3;
const OFF_CULL_SR_F64 = 1120 >> 3;
const OFF_CULL_SUN_F64 = 1152 >> 3;
const OFF_CULL_COUNTS_I32 = 1184 >> 2;
const OFF_CULL_VP_SOA_F64 = 1280 >> 3;
const OFF_CULL_CLIPZ_MIN_F64 = 1664 >> 3;
const OFF_CULL_IN_F64 = 2048 >> 3;
const OFF_CULL_IN_F32 = 2048 >> 2;
const OFF_CULL_OUT_U32 = 100352 >> 2;

interface ShadowCascadesKernelExports {
  readonly mem: WebAssembly.Memory;
  computeCascades(): number;
  cullSpheres(casterCount: number, isF32: number): number;
  cullAabbs(casterCount: number, isF32: number): number;
}

export interface ShadowCascadesWasmRuntime {
  readonly exports: ShadowCascadesKernelExports;
  readonly f64: Float64Array;
  readonly f32: Float32Array;
  readonly i32: Int32Array;
  readonly u32: Uint32Array;
  readonly vpViews: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  readonly farViews: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  readonly infoView: Float32Array;
  readonly frameFarViews: readonly [Float64Array, Float64Array, Float64Array, Float64Array];
  readonly frameSphereViews: readonly [Float64Array, Float64Array, Float64Array, Float64Array];
  readonly frameTexelViews: readonly [Float64Array, Float64Array, Float64Array, Float64Array];
  readonly frameDepthViews: readonly [Float64Array, Float64Array, Float64Array, Float64Array];
  readonly frameSunView: Float64Array;
}

// atob-free pure-JS Base64 decoder safe across main thread, Workers, and Node.
const B64_LUT = /* @__PURE__ */ (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    lut[chars.charCodeAt(i)] = i;
  }
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  let end = b64.length;
  while (end > 0 && b64.charCodeAt(end - 1) === 61) end--;
  const out = new Uint8Array(new ArrayBuffer((end * 3) >>> 2));
  let p = 0;
  for (let i = 0; i < end; ) {
    const a = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const b = B64_LUT[b64.charCodeAt(i++) & 127] ?? -1;
    const c = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    const d = i < end ? (B64_LUT[b64.charCodeAt(i++) & 127] ?? -1) : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (c >= 0) out[p++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[p++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, p) as Uint8Array<ArrayBuffer>;
}

let cachedModule: WebAssembly.Module | null | undefined;
let cachedRuntime: ShadowCascadesWasmRuntime | null | undefined;
let forceTsFallback = false;

const idleCtrl = createWasmIdleController(() => {
  cachedRuntime = undefined;
}, RENDER_WASM_TIER1_IDLE_MS);

/** Releases the live shadow cascades/culling WASM instance while retaining the compiled Module. */
export function disposeShadowCascadesWasmInstance(): void {
  idleCtrl.dispose();
}

/** Reports whether the shadow cascades WASM instance is currently live (test helper). */
export function isShadowCascadesWasmInstantiatedForTest(): boolean {
  return cachedRuntime !== undefined && cachedRuntime !== null;
}

/** Forces pure-TypeScript fallback (for differential parity testing). */
export function setShadowCascadesWasmFallbackForTest(fallback: boolean): void {
  forceTsFallback = fallback;
}

/** Clears cached Wasm module/instance and cancels any pending idle timer (tests only). */
export function resetShadowCascadesWasmForTest(): void {
  idleCtrl.clear();
  cachedRuntime = undefined;
  cachedModule = undefined;
}

/** Reports whether the synchronous shadow cascades/culling Wasm SIMD kernel is active. */
export function hasShadowCascadesWasmRuntime(): boolean {
  return getShadowCascadesWasmRuntime() !== null;
}

/** Compiles and caches the zero-import static-memory Wasm runtime, or null on restricted hosts. */
export function getShadowCascadesWasmRuntime(): ShadowCascadesWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) {
    if (cachedRuntime !== null) idleCtrl.touch();
    return cachedRuntime;
  }
  if (cachedModule === undefined) {
    if (
      typeof WebAssembly !== 'object' ||
      WebAssembly === null ||
      typeof WebAssembly.Module !== 'function' ||
      typeof WebAssembly.Instance !== 'function'
    ) {
      cachedModule = null;
      cachedRuntime = null;
      return null;
    }
    try {
      const bytes = decodeBase64(CASCADES_KERNEL_WASM_B64);
      const mod = new WebAssembly.Module(bytes);
      if (WebAssembly.Module.imports(mod).length !== 0) {
        cachedModule = null;
        cachedRuntime = null;
        return null;
      }
      cachedModule = mod;
    } catch {
      cachedModule = null;
      cachedRuntime = null;
      return null;
    }
  }
  if (cachedModule === null) {
    cachedRuntime = null;
    return null;
  }
  try {
    const inst = new WebAssembly.Instance(cachedModule);
    const exp = inst.exports as unknown as ShadowCascadesKernelExports;
    if (
      !exp?.mem ||
      typeof exp.computeCascades !== 'function' ||
      typeof exp.cullSpheres !== 'function' ||
      typeof exp.cullAabbs !== 'function'
    ) {
      cachedRuntime = null;
      return null;
    }
    const buf = exp.mem.buffer;
    const f64 = new Float64Array(buf);
    const f32 = new Float32Array(buf);
    const i32 = new Int32Array(buf);
    const u32 = new Uint32Array(buf);
    cachedRuntime = {
      exports: exp,
      f64,
      f32,
      i32,
      u32,
      vpViews: [
        f32.subarray(OFF_VP_F32, OFF_VP_F32 + 16),
        f32.subarray(OFF_VP_F32, OFF_VP_F32 + 32),
        f32.subarray(OFF_VP_F32, OFF_VP_F32 + 48),
        f32.subarray(OFF_VP_F32, OFF_VP_F32 + 64),
      ],
      farViews: [
        f32.subarray(OFF_FAR_F32, OFF_FAR_F32 + 1),
        f32.subarray(OFF_FAR_F32, OFF_FAR_F32 + 2),
        f32.subarray(OFF_FAR_F32, OFF_FAR_F32 + 3),
        f32.subarray(OFF_FAR_F32, OFF_FAR_F32 + 4),
      ],
      infoView: f32.subarray(OFF_INFO_F32, OFF_INFO_F32 + 4),
      frameFarViews: [
        f64.subarray(OFF_FRAME_FAR_F64, OFF_FRAME_FAR_F64 + 1),
        f64.subarray(OFF_FRAME_FAR_F64, OFF_FRAME_FAR_F64 + 2),
        f64.subarray(OFF_FRAME_FAR_F64, OFF_FRAME_FAR_F64 + 3),
        f64.subarray(OFF_FRAME_FAR_F64, OFF_FRAME_FAR_F64 + 4),
      ],
      frameSphereViews: [
        f64.subarray(OFF_FRAME_SPHERE_F64, OFF_FRAME_SPHERE_F64 + 4),
        f64.subarray(OFF_FRAME_SPHERE_F64, OFF_FRAME_SPHERE_F64 + 8),
        f64.subarray(OFF_FRAME_SPHERE_F64, OFF_FRAME_SPHERE_F64 + 12),
        f64.subarray(OFF_FRAME_SPHERE_F64, OFF_FRAME_SPHERE_F64 + 16),
      ],
      frameTexelViews: [
        f64.subarray(OFF_FRAME_TEXEL_F64, OFF_FRAME_TEXEL_F64 + 1),
        f64.subarray(OFF_FRAME_TEXEL_F64, OFF_FRAME_TEXEL_F64 + 2),
        f64.subarray(OFF_FRAME_TEXEL_F64, OFF_FRAME_TEXEL_F64 + 3),
        f64.subarray(OFF_FRAME_TEXEL_F64, OFF_FRAME_TEXEL_F64 + 4),
      ],
      frameDepthViews: [
        f64.subarray(OFF_FRAME_DEPTH_F64, OFF_FRAME_DEPTH_F64 + 1),
        f64.subarray(OFF_FRAME_DEPTH_F64, OFF_FRAME_DEPTH_F64 + 2),
        f64.subarray(OFF_FRAME_DEPTH_F64, OFF_FRAME_DEPTH_F64 + 3),
        f64.subarray(OFF_FRAME_DEPTH_F64, OFF_FRAME_DEPTH_F64 + 4),
      ],
      frameSunView: f64.subarray(OFF_FRAME_SUN_F64, OFF_FRAME_SUN_F64 + 3),
    };
    idleCtrl.touch();
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

export interface CascadeInputLike {
  readonly sunX: number;
  readonly sunY: number;
  readonly sunZ: number;
  readonly camS: number;
  readonly camU: number;
  readonly camH: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
  readonly aspect: number;
  readonly cascades: number;
  readonly mapSize: number;
  readonly distanceM: number;
}

export interface CascadeFrameLike {
  count: number;
  mapSize: number;
  readonly viewProj: Float32Array;
  readonly farM: Float64Array;
  readonly sphere: Float64Array;
  readonly texelM: Float64Array;
  readonly depthRangeM: Float64Array;
  readonly sun: Float64Array;
}

/**
 * Executes `computeCascades` via Wasm SIMD with zero per-call allocations. Returns the
 * cascade count, or `-1` when runtime Wasm is unavailable (caller uses pure TS fallback).
 */
export function tryComputeCascadesWasm(
  input: CascadeInputLike,
  uniforms: Float32Array,
  cascadeViewProjOffset: number,
  cascadeFarOffset: number,
  cascadeInfoOffset: number,
  frame?: CascadeFrameLike,
): number {
  const rt = getShadowCascadesWasmRuntime();
  if (!rt) return -1;

  const f64 = rt.f64;
  const yaw = input.yaw;
  const pitch = input.pitch;
  const fov = Number.isFinite(input.fovRad) ? Math.min(3, Math.max(0.01, input.fovRad)) : 1.2;
  f64[0] = input.sunX;
  f64[1] = input.sunY;
  f64[2] = input.sunZ;
  f64[3] = input.camS;
  f64[4] = input.camU;
  f64[5] = input.camH;
  f64[6] = Number.isFinite(yaw) ? Math.cos(yaw) : Number.NaN;
  f64[7] = Number.isFinite(yaw) ? Math.sin(yaw) : Number.NaN;
  f64[8] = Number.isFinite(pitch) ? Math.cos(pitch) : Number.NaN;
  f64[9] = Number.isFinite(pitch) ? Math.sin(pitch) : Number.NaN;
  f64[10] = Math.tan(fov / 2);
  f64[11] = input.aspect;
  f64[12] = input.cascades;
  f64[13] = input.mapSize;
  f64[14] = input.distanceM;

  const count = rt.exports.computeCascades();
  uniforms.set(rt.infoView, cascadeInfoOffset);

  if (count === 0) {
    for (let i = 0; i < SHADOW_WASM_MAX_CASCADES; i++) uniforms[cascadeFarOffset + i] = 0;
    if (frame) {
      frame.count = 0;
      frame.mapSize = rt.i32[OFF_OUT_I32 + 1] ?? 1;
    }
    return 0;
  }

  const slot = count - 1;
  uniforms.set(rt.vpViews[slot] as Float32Array, cascadeViewProjOffset);
  for (let i = 0; i < SHADOW_WASM_MAX_CASCADES; i++) {
    uniforms[cascadeFarOffset + i] = i < count ? (rt.f32[OFF_FAR_F32 + i] ?? 0) : 0;
  }
  if (frame) {
    frame.count = count;
    frame.mapSize = rt.i32[OFF_OUT_I32 + 1] ?? 1;
    frame.viewProj.set(rt.vpViews[slot] as Float32Array);
    frame.farM.set(rt.frameFarViews[slot] as Float64Array);
    frame.sphere.set(rt.frameSphereViews[slot] as Float64Array);
    frame.texelM.set(rt.frameTexelViews[slot] as Float64Array);
    frame.depthRangeM.set(rt.frameDepthViews[slot] as Float64Array);
    frame.sun.set(rt.frameSunView);
  }
  return count;
}

function packCullParams(
  rt: ShadowCascadesWasmRuntime,
  cascades: CascadeFrameLike,
  count: number,
  reachM: number,
  casterReachM: number,
  includeViewProj: boolean,
): void {
  const f64 = rt.f64;
  const i32 = rt.i32;
  const sp = cascades.sphere;
  for (let c = 0; c < SHADOW_WASM_MAX_CASCADES; c++) {
    if (c < count) {
      const o = c * 4;
      f64[OFF_CULL_SX_F64 + c] = sp[o] ?? 0;
      f64[OFF_CULL_SY_F64 + c] = sp[o + 1] ?? 0;
      f64[OFF_CULL_SZ_F64 + c] = sp[o + 2] ?? 0;
      f64[OFF_CULL_SR_F64 + c] = sp[o + 3] ?? 0;
    } else {
      f64[OFF_CULL_SX_F64 + c] = 0;
      f64[OFF_CULL_SY_F64 + c] = 0;
      f64[OFF_CULL_SZ_F64 + c] = 0;
      f64[OFF_CULL_SR_F64 + c] = 0;
    }
  }
  f64[OFF_CULL_SUN_F64] = cascades.sun[0] ?? 0;
  f64[OFF_CULL_SUN_F64 + 1] = cascades.sun[1] ?? 0;
  f64[OFF_CULL_SUN_F64 + 2] = cascades.sun[2] ?? 0;
  f64[OFF_CULL_SUN_F64 + 3] = reachM;
  i32[OFF_CULL_COUNTS_I32] = count;
  i32[OFF_CULL_COUNTS_I32 + 1] = (1 << count) - 1;

  if (includeViewProj) {
    const vp = cascades.viewProj;
    const dr = cascades.depthRangeM;
    const isInfReach = reachM === Number.POSITIVE_INFINITY;
    for (let c = 0; c < count; c++) {
      const mo = c * 16;
      // Only cols 0..3 rows 0..2 (indices 0,1,2, 4,5,6, 8,9,10, 12,13,14) are needed for clip X/Y/Z.
      let slot = 0;
      for (let col = 0; col < 4; col++) {
        for (let row = 0; row < 3; row++) {
          f64[OFF_CULL_VP_SOA_F64 + slot * 4 + c] = vp[mo + col * 4 + row] ?? 0;
          slot++;
        }
      }
      const depthSpan = dr[c] ?? 0;
      f64[OFF_CULL_CLIPZ_MIN_F64 + c] =
        !isInfReach && Number.isFinite(depthSpan) && depthSpan > 0
          ? (casterReachM - reachM) / depthSpan
          : Number.NEGATIVE_INFINITY;
    }
  }
}

function writeOutChunk(
  rt: ShadowCascadesWasmRuntime,
  outMasks: Uint32Array | Int32Array | Uint8Array,
  offset: number,
  chunk: number,
): void {
  const src = rt.u32.subarray(OFF_CULL_OUT_U32, OFF_CULL_OUT_U32 + chunk);
  if (outMasks instanceof Uint8Array) {
    for (let i = 0; i < chunk; i++) outMasks[offset + i] = src[i] ?? 0;
  } else {
    outMasks.set(src, offset);
  }
}

/**
 * Batch-culls `(cx, cy, cz, r)` spheres against `cascades` via Wasm SIMD (`f64x2`).
 * Returns total unculled casters, or `-1` if Wasm is unavailable.
 */
export function tryCullShadowSpheresWasm(
  cascades: CascadeFrameLike,
  count: number,
  spheres: Float32Array | Float64Array,
  casterCount: number,
  outMasks: Uint32Array | Int32Array | Uint8Array,
  reachM: number,
): number {
  const rt = getShadowCascadesWasmRuntime();
  if (!rt) return -1;

  packCullParams(rt, cascades, count, reachM, 0, false);
  const isF32 = spheres instanceof Float32Array ? 1 : 0;
  let activeTotal = 0;
  for (let offset = 0; offset < casterCount; offset += SHADOW_WASM_BATCH_MAX) {
    const chunk = Math.min(SHADOW_WASM_BATCH_MAX, casterCount - offset);
    if (isF32) {
      rt.f32.set(
        (spheres as Float32Array).subarray(offset * 4, (offset + chunk) * 4),
        OFF_CULL_IN_F32,
      );
    } else {
      rt.f64.set(
        (spheres as Float64Array).subarray(offset * 4, (offset + chunk) * 4),
        OFF_CULL_IN_F64,
      );
    }
    activeTotal += rt.exports.cullSpheres(chunk, isF32);
    writeOutChunk(rt, outMasks, offset, chunk);
  }
  return activeTotal;
}

/**
 * Batch-culls `(minX, minY, minZ, maxX, maxY, maxZ)` AABBs against `cascades` via Wasm SIMD (`f64x2`).
 * Returns total unculled casters, or `-1` if Wasm is unavailable.
 */
export function tryCullShadowAabbsWasm(
  cascades: CascadeFrameLike,
  count: number,
  aabbs: Float32Array | Float64Array,
  casterCount: number,
  outMasks: Uint32Array | Int32Array | Uint8Array,
  reachM: number,
  casterReachM: number,
): number {
  const rt = getShadowCascadesWasmRuntime();
  if (!rt) return -1;

  packCullParams(rt, cascades, count, reachM, casterReachM, true);
  const isF32 = aabbs instanceof Float32Array ? 1 : 0;
  let activeTotal = 0;
  for (let offset = 0; offset < casterCount; offset += SHADOW_WASM_BATCH_MAX) {
    const chunk = Math.min(SHADOW_WASM_BATCH_MAX, casterCount - offset);
    if (isF32) {
      rt.f32.set(
        (aabbs as Float32Array).subarray(offset * 6, (offset + chunk) * 6),
        OFF_CULL_IN_F32,
      );
    } else {
      rt.f64.set(
        (aabbs as Float64Array).subarray(offset * 6, (offset + chunk) * 6),
        OFF_CULL_IN_F64,
      );
    }
    activeTotal += rt.exports.cullAabbs(chunk, isF32);
    writeOutChunk(rt, outMasks, offset, chunk);
  }
  return activeTotal;
}
