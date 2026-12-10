// The registry through which other passes hand in what casts a shadow into the cascades.
//
// FOR THE AUTHORS OF A PASS THAT CASTS SHADOWS (render-trees, props, structures)
//
// The shadow pass (order 50) owns the cascade maps. Once a frame, for each cascade, it
// opens a depth-only render pass, binds that cascade's uniform at group 0, and calls
// `drawShadow(pass, cascade, ctx)` on every registered caster. To cast shadows:
//
// 1. Build a depth-only pipeline (no colour targets; leave `fragment` out unless you
//    discard, as alpha-tested leaves do) with:
//      layout:       device.createPipelineLayout({ bindGroupLayouts: [
//                      shadowCasterLayout(device),   // group 0: the cascade, bound for you
//                      yours, ...                    // group 1 and up: whatever you need
//                    ] })
//      depthStencil: SHADOW_DEPTH_STENCIL            // SHADOW_MAP_FORMAT, 'less', biased
//      primitive:    { topology: 'triangle-list', frontFace: SHADOW_FRONT_FACE, cullMode: ... }
//      multisample:  count 1 (the default)
//    Front faces wind clockwise in the map, as on screen, so the same index buffer serves
//    both. Cull back faces for closed meshes; use 'none' for cards and leaves.
// 2. Start the vertex shader with SHADOW_CASTER_WGSL and return
//    `shadowCasterClip(p)`, where `p` is the vertex position relative to the camera, in
//    metres, in the local frame (x = +s, y = +u, z = up): the same position you multiply
//    by `frame.viewProj` in your lit pass. Do not multiply by `shadowCascade.viewProj`
//    yourself: the function also keeps a caster that is nearer the star than the map's
//    near plane (CASTER_REACH_M in cascades.ts) from being clipped away.
// 3. Register once, in your pass's `init`, and keep the returned function for `destroy`:
//      this.#unregister = registerShadowCaster(device, {
//        name: 'trees',
//        prepareShadow: (ctx, cascades) => { ... },  // optional
//        drawShadow: (pass, cascade, ctx) => { ... },
//      });
//
// `drawShadow` runs inside an open render pass: set your pipeline, your own bind groups
// (group 1 and up; never group 0), buffers, and draw. `ctx.frameUniforms` is already
// written for this frame, so a bind group over it gives you `frame.originToCamera` and
// the rest. Indirect draws are the normal way: `pass.drawIndexedIndirect(args, offset)`.
// Allocate nothing per frame.
//
// `prepareShadow` runs once a frame before any cascade pass is open, so this is where a
// compute cull or a `writeBuffer` of indirect arguments goes (encode on `ctx.encoder`).
// `cascades` (CascadeFrame, cascades.ts) has the count, each cascade's matrix and, for
// culling, each cascade's sphere and the direction to the star: an instance can shade
// cascade i only if it is within `radius + its own radius` of the line through the
// sphere's centre along the star direction. Do NOT cull shadow casters with the camera
// frustum: a tree behind the camera shades the ground in front of it.
//
// The shadow pass runs before your own pass in the frame, so in the first frame after
// your pass starts you may have nothing ready: draw nothing, it is not an error. A caster
// that throws is dropped for the rest of the session and reported through obs; the others
// carry on. With no caster registered, or the star below the horizon, no cascade pass is
// opened at all and `drawShadow` is not called.
//
// Bias: the depth state pushes each caster away from the star by SHADOW_DEPTH_BIAS_SLOPE_SCALE
// times its depth slope per texel, so a lit surface does not shade itself. Do not add a
// bias of your own in the vertex shader.
import type { FrameContext } from '@arcward/core';
import { CASTER_REACH_M, type CascadeFrame } from './cascades.ts';
import { MAX_CASCADES, SHADOW_MAP_FORMAT } from './layout.ts';
import { tryCullShadowAabbsWasm, tryCullShadowSpheresWasm } from './wasm/runtime.ts';

export { SHADOW_MAP_FORMAT };

/** The group at which the shadow pass binds the cascade uniform. Casters use groups 1 and up. */
export const SHADOW_CASTER_GROUP = 0;

/** Size of the `ShadowCascade` uniform (SHADOW_CASTER_WGSL). */
export const SHADOW_CASTER_UNIFORM_FLOATS = 20;
export const SHADOW_CASTER_UNIFORM_BYTES = SHADOW_CASTER_UNIFORM_FLOATS * 4; // 80

/**
 * Constant depth bias, in units of the smallest step depth32float can hold at the
 * caster's depth: it only breaks exact ties. The slope-scaled term does the work.
 */
export const SHADOW_DEPTH_BIAS = 4;
/** Depth bias per unit of depth slope (depth change across one texel of the map). */
export const SHADOW_DEPTH_BIAS_SLOPE_SCALE = 1.6;

/**
 * The depth state every caster pipeline uses. Depth 0 is nearest the star and the maps
 * are cleared to 1, so the nearest caster wins with 'less'; the bias moves casters away
 * from the star.
 */
export const SHADOW_DEPTH_STENCIL: Readonly<GPUDepthStencilState> = Object.freeze({
  format: SHADOW_MAP_FORMAT,
  depthWriteEnabled: true,
  depthCompare: 'less',
  depthBias: SHADOW_DEPTH_BIAS,
  depthBiasSlopeScale: SHADOW_DEPTH_BIAS_SLOPE_SCALE,
  depthBiasClamp: 0,
});

/** Front faces wind clockwise in a cascade map, as they do on screen (frame/camera.ts). */
export const SHADOW_FRONT_FACE: GPUFrontFace = 'cw';

/**
 * Prepend to a caster's vertex shader. `shadowCasterClip(p)` takes a camera-relative
 * position (metres, local frame) to the clip position for the cascade being drawn.
 */
export const SHADOW_CASTER_WGSL = /* wgsl */ `
struct ShadowCascade {
  viewProj: mat4x4<f32>, // camera-relative position to this cascade's clip space: xy in -1..1, z in 0..1 (0 nearest the star)
  info: vec4<f32>,       // x: cascade index, y: side of one texel (m), z: metres spanned by depth 0..1, w: texels per side
};
@group(${SHADOW_CASTER_GROUP}) @binding(0) var<uniform> shadowCascade: ShadowCascade;

fn shadowCasterClip(p: vec3<f32>) -> vec4<f32> {
  var clip = shadowCascade.viewProj * vec4<f32>(p, 1.0);
  // Nearer the star than the near plane: flatten onto it instead of being clipped. It
  // still shades everything behind it, which is all the map covers.
  clip.z = max(clip.z, 0.0);
  return clip;
}
`;

/** Something that draws depth into the cascade maps. See the top of this file. */
export interface ShadowCaster {
  /** For error reports. */
  readonly name: string;
  /**
   * Optional bitmask (bit `i` = cascade `i`) of cascades this caster will draw into on the
   * current frame, updated during `prepareShadow`. When omitted, `CascadeShadowPart` assumes
   * the caster may draw into every active cascade.
   */
  readonly activeCascadeMask?: number;
  /**
   * Once a frame, before any cascade pass is open, only when cascades will be drawn.
   * Cull, write indirect arguments, encode compute on `ctx.encoder`.
   */
  prepareShadow?(ctx: FrameContext, cascades: CascadeFrame): void;
  /**
   * Draw depth for cascade `cascade` (0 is nearest the camera) into `pass`, which is open,
   * has group 0 bound and the viewport set to the whole map.
   */
  drawShadow(pass: GPURenderPassEncoder, cascade: number, ctx: FrameContext): void;
}

interface Registry {
  readonly casters: ShadowCaster[];
  layout: GPUBindGroupLayout | null;
}

const byDevice = new WeakMap<GPUDevice, Registry>();

function registryOf(device: GPUDevice): Registry {
  let r = byDevice.get(device);
  if (!r) {
    r = { casters: [], layout: null };
    byDevice.set(device, r);
  }
  return r;
}

/**
 * Adds `caster` to the shadow pass of `device`. Returns the function that removes it
 * again (safe to call twice). Registering the same object twice keeps one entry.
 */
export function registerShadowCaster(device: GPUDevice, caster: ShadowCaster): () => void {
  const list = registryOf(device).casters;
  if (!list.includes(caster)) list.push(caster);
  return () => unregisterShadowCaster(device, caster);
}

/** Removes `caster` if it is registered. The shadow pass uses this to drop one that throws. */
export function unregisterShadowCaster(device: GPUDevice, caster: ShadowCaster): void {
  const list = registryOf(device).casters;
  const i = list.indexOf(caster);
  if (i >= 0) list.splice(i, 1);
}

/**
 * The casters registered for `device`, in the order they registered. The live list: do
 * not keep it across frames and do not change it.
 */
export function shadowCasters(device: GPUDevice): readonly ShadowCaster[] {
  return registryOf(device).casters;
}

/**
 * The layout of group 0 in every caster pipeline: binding 0 is the `ShadowCascade`
 * uniform. One object per device, so pipelines and the shadow pass always agree.
 */
const STAGE_VERTEX_FRAGMENT = 0x1 | 0x2;

export function shadowCasterLayout(device: GPUDevice): GPUBindGroupLayout {
  const r = registryOf(device);
  if (!r.layout) {
    const visibility =
      typeof GPUShaderStage !== 'undefined'
        ? GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT
        : STAGE_VERTEX_FRAGMENT;
    r.layout = device.createBindGroupLayout({
      label: 'shadow cascade',
      entries: [
        {
          binding: 0,
          visibility,
          buffer: { type: 'uniform', minBindingSize: SHADOW_CASTER_UNIFORM_BYTES },
        },
      ],
    });
  }
  return r.layout;
}

function clampCullCount(
  casterCount: number,
  coordsLen: number,
  stride: number,
  outMasks: Uint32Array | Int32Array | Uint8Array,
): number {
  if (!Number.isFinite(casterCount) || casterCount <= 0) return 0;
  return Math.max(
    0,
    Math.min(Math.floor(casterCount), Math.floor(coordsLen / stride), outMasks.length),
  );
}

function normalizeReachM(reachM: number): number {
  if (reachM === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  return Number.isFinite(reachM) && reachM > 0 ? reachM : 0;
}

/**
 * Batch-culls packed camera-relative caster bounding spheres `(cx, cy, cz, radius)` against
 * `cascades` along the star ray, writing per-caster cascade bitmasks into `outMasks` and
 * returning the number of unculled casters (`mask !== 0`). Allocates nothing per call.
 */
export function cullShadowCasterSpheres(
  cascades: CascadeFrame,
  spheres: Float32Array | Float64Array,
  casterCount: number,
  outMasks: Uint32Array | Int32Array | Uint8Array,
  reachM: number = CASTER_REACH_M,
): number {
  const safeCount = clampCullCount(casterCount, spheres.length, 4, outMasks);
  if (safeCount === 0) return 0;
  const count = Math.min(MAX_CASCADES, Math.max(0, cascades.count | 0));
  const sunZ = cascades.sun[2] ?? 0;
  if (count === 0 || !(sunZ > 0)) {
    outMasks.fill(0, 0, safeCount);
    return 0;
  }
  const safeReach = normalizeReachM(reachM);
  const wasmActive = tryCullShadowSpheresWasm(
    cascades,
    count,
    spheres,
    safeCount,
    outMasks,
    safeReach,
  );
  if (wasmActive >= 0) return wasmActive;
  return cullShadowCasterSpheresTs(cascades, spheres, safeCount, outMasks, safeReach);
}

/** Pure TypeScript reference implementation of `cullShadowCasterSpheres`. */
export function cullShadowCasterSpheresTs(
  cascades: CascadeFrame,
  spheres: Float32Array | Float64Array,
  casterCount: number,
  outMasks: Uint32Array | Int32Array | Uint8Array,
  reachM: number = CASTER_REACH_M,
): number {
  const safeCount = clampCullCount(casterCount, spheres.length, 4, outMasks);
  if (safeCount === 0) return 0;
  const count = Math.min(MAX_CASCADES, Math.max(0, cascades.count | 0));
  const sunX = cascades.sun[0] ?? 0;
  const sunY = cascades.sun[1] ?? 0;
  const sunZ = cascades.sun[2] ?? 0;
  if (count === 0 || !(sunZ > 0)) {
    outMasks.fill(0, 0, safeCount);
    return 0;
  }
  const safeReach = normalizeReachM(reachM);
  const cSpheres = cascades.sphere;
  let activeCount = 0;

  for (let i = 0; i < safeCount; i++) {
    const si = i * 4;
    const cx = spheres[si] ?? 0;
    const cy = spheres[si + 1] ?? 0;
    const cz = spheres[si + 2] ?? 0;
    const cr = spheres[si + 3] ?? 0;
    let mask = 0;
    if (
      cr >= 0 &&
      Number.isFinite(cx) &&
      Number.isFinite(cy) &&
      Number.isFinite(cz) &&
      Number.isFinite(cr)
    ) {
      for (let c = 0; c < count; c++) {
        const o = c * 4;
        const sx = cSpheres[o] ?? 0;
        const sy = cSpheres[o + 1] ?? 0;
        const sz = cSpheres[o + 2] ?? 0;
        const sr = cSpheres[o + 3] ?? 0;
        if (!(sr > 0)) continue;
        const rx = cx - sx;
        const ry = cy - sy;
        const rz = cz - sz;
        const rSum = sr + cr;
        const proj = rx * sunX + ry * sunY + rz * sunZ;
        if (proj < -rSum || proj > rSum + safeReach) continue;
        const perpSq = rx * rx + ry * ry + rz * rz - proj * proj;
        if (perpSq <= rSum * rSum) {
          mask |= 1 << c;
        }
      }
    }
    outMasks[i] = mask;
    if (mask !== 0) activeCount++;
  }
  return activeCount;
}

/**
 * Batch-culls packed camera-relative AABBs `(minX, minY, minZ, maxX, maxY, maxZ)` against
 * each active cascade's orthographic clip bounds (`x, y in [-1, 1]`, `z <= 1` and upstream
 * `reachM`), writing per-caster cascade bitmasks into `outMasks` and returning the active count.
 * Allocates nothing per call.
 */
export function cullShadowCasterAabbs(
  cascades: CascadeFrame,
  aabbs: Float32Array | Float64Array,
  casterCount: number,
  outMasks: Uint32Array | Int32Array | Uint8Array,
  reachM: number = CASTER_REACH_M,
): number {
  const safeCount = clampCullCount(casterCount, aabbs.length, 6, outMasks);
  if (safeCount === 0) return 0;
  const count = Math.min(MAX_CASCADES, Math.max(0, cascades.count | 0));
  const sunZ = cascades.sun[2] ?? 0;
  if (count === 0 || !(sunZ > 0)) {
    outMasks.fill(0, 0, safeCount);
    return 0;
  }
  const safeReach = normalizeReachM(reachM);
  const wasmActive = tryCullShadowAabbsWasm(
    cascades,
    count,
    aabbs,
    safeCount,
    outMasks,
    safeReach,
    CASTER_REACH_M,
  );
  if (wasmActive >= 0) return wasmActive;
  return cullShadowCasterAabbsTs(cascades, aabbs, safeCount, outMasks, safeReach);
}

/** Pure TypeScript reference implementation of `cullShadowCasterAabbs`. */
export function cullShadowCasterAabbsTs(
  cascades: CascadeFrame,
  aabbs: Float32Array | Float64Array,
  casterCount: number,
  outMasks: Uint32Array | Int32Array | Uint8Array,
  reachM: number = CASTER_REACH_M,
): number {
  const safeCount = clampCullCount(casterCount, aabbs.length, 6, outMasks);
  if (safeCount === 0) return 0;
  const count = Math.min(MAX_CASCADES, Math.max(0, cascades.count | 0));
  const sunZ = cascades.sun[2] ?? 0;
  if (count === 0 || !(sunZ > 0)) {
    outMasks.fill(0, 0, safeCount);
    return 0;
  }
  const safeReach = normalizeReachM(reachM);
  const vp = cascades.viewProj;
  const dr = cascades.depthRangeM;
  const isInfReach = safeReach === Number.POSITIVE_INFINITY;
  let activeCount = 0;

  for (let i = 0; i < safeCount; i++) {
    const ai = i * 6;
    const minX = aabbs[ai] ?? 0;
    const minY = aabbs[ai + 1] ?? 0;
    const minZ = aabbs[ai + 2] ?? 0;
    const maxX = aabbs[ai + 3] ?? 0;
    const maxY = aabbs[ai + 4] ?? 0;
    const maxZ = aabbs[ai + 5] ?? 0;
    let mask = 0;
    if (
      Number.isFinite(minX) &&
      Number.isFinite(minY) &&
      Number.isFinite(minZ) &&
      Number.isFinite(maxX) &&
      Number.isFinite(maxY) &&
      Number.isFinite(maxZ) &&
      minX <= maxX &&
      minY <= maxY &&
      minZ <= maxZ
    ) {
      const px = 0.5 * (minX + maxX);
      const py = 0.5 * (minY + maxY);
      const pz = 0.5 * (minZ + maxZ);
      const ex = 0.5 * (maxX - minX);
      const ey = 0.5 * (maxY - minY);
      const ez = 0.5 * (maxZ - minZ);
      for (let c = 0; c < count; c++) {
        const mo = c * 16;
        const m0 = vp[mo] ?? 0;
        const m4 = vp[mo + 4] ?? 0;
        const m8 = vp[mo + 8] ?? 0;
        const m12 = vp[mo + 12] ?? 0;
        const cx = m0 * px + m4 * py + m8 * pz + m12;
        const rx = Math.abs(m0) * ex + Math.abs(m4) * ey + Math.abs(m8) * ez;
        if (cx + rx < -1 || cx - rx > 1) continue;

        const m1 = vp[mo + 1] ?? 0;
        const m5 = vp[mo + 5] ?? 0;
        const m9 = vp[mo + 9] ?? 0;
        const m13 = vp[mo + 13] ?? 0;
        const cy = m1 * px + m5 * py + m9 * pz + m13;
        const ry = Math.abs(m1) * ex + Math.abs(m5) * ey + Math.abs(m9) * ez;
        if (cy + ry < -1 || cy - ry > 1) continue;

        const m2 = vp[mo + 2] ?? 0;
        const m6 = vp[mo + 6] ?? 0;
        const m10 = vp[mo + 10] ?? 0;
        const m14 = vp[mo + 14] ?? 0;
        const cz = m2 * px + m6 * py + m10 * pz + m14;
        const rz = Math.abs(m2) * ex + Math.abs(m6) * ey + Math.abs(m10) * ez;
        const depthSpan = dr[c] ?? 0;
        const clipZMin =
          !isInfReach && Number.isFinite(depthSpan) && depthSpan > 0
            ? (CASTER_REACH_M - safeReach) / depthSpan
            : Number.NEGATIVE_INFINITY;
        if (cz + rz >= clipZMin && cz - rz <= 1) {
          mask |= 1 << c;
        }
      }
    }
    outMasks[i] = mask;
    if (mask !== 0) activeCount++;
  }
  return activeCount;
}
