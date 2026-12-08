// Hierarchical-depth screen-space reflection engine, reversed-Z max Hi-Z pyramid, temporal
// 3x3-clamped reprojection resolve, and pure CPU geometry helpers (docs/tasks/render-reflections.md).
import {
  FRAME_UNIFORMS_WGSL,
  QUALITY_LEVEL_OF,
  QUALITY_TIERS,
  type Quality,
  RENDER_TARGETS,
  renderTargetExtent,
} from '@arcward/core';
import { composeWgsl } from '../wgsl/compose.ts';
import { DEPTH_RECONSTRUCT_WGSL } from '../wgsl/depth.ts';
import { OCTAHEDRAL_WGSL } from '../wgsl/octahedral.ts';
import hizWgsl from './hiz.wgsl?raw';
import { PROBE_MIPS } from './probe.ts';
import ssrBodyWgsl from './ssr.wgsl?raw';

const REFLECTION_FORMAT = RENDER_TARGETS.reflection.format;

export const HIZ_MAX_MIPS = 6;
export const DEFAULT_EDGE_MARGIN = 0.16;
export const DEFAULT_MAX_ROUGHNESS = 0.55;
export const DEFAULT_MAX_TRACE_DIST_M = 25_000;
export const DEFAULT_TEMPORAL_ALPHA = 0.82;

const WG_SIZE = 8;
const SSR_PARAMS_FLOATS = 24; // 6 vec4<f32>
const SSR_PARAMS_BYTES = SSR_PARAMS_FLOATS * 4; // 96
const RESOLVE_PARAMS_BYTES = 16;
const WET_FLAG_ZERO = new Uint32Array([0]);

export const HIZ_WGSL = hizWgsl;
export const SSR_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  OCTAHEDRAL_WGSL,
  DEPTH_RECONSTRUCT_WGSL,
  ssrBodyWgsl,
);

/** 5-tap cross neighborhood-clamped temporal reflection resolver (runs inside the same compute pass). */
export const SSR_RESOLVE_WGSL = /* wgsl */ `
struct ResolveParams {
  width: u32,
  height: u32,
  alpha: f32,
  pad: f32,
};

@group(0) @binding(0) var<uniform> rp: ResolveParams;
@group(0) @binding(1) var curTex: texture_2d<f32>;
@group(0) @binding(2) var prevTex: texture_2d<f32>;
@group(0) @binding(3) var motionTex: texture_2d<f32>;
@group(0) @binding(4) var linSampler: sampler;
@group(0) @binding(5) var dstTex: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8, 1)
fn csResolve(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= rp.width || gid.y >= rp.height) {
    return;
  }
  let px = vec2<i32>(gid.xy);
  let cur = textureLoad(curTex, px, 0);
  // Early-out non-water pixels (csWaterSsr writes exact 0.0; probe always has > 0 radiance).
  if (cur.r + cur.g + cur.b + cur.a <= 0.0 || rp.alpha <= 0.001) {
    textureStore(dstTex, px, cur);
    return;
  }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) / vec2<f32>(f32(rp.width), f32(rp.height));
  let motion = textureSampleLevel(motionTex, linSampler, uv, 0.0).xy;
  let prevUv = uv - motion;
  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    textureStore(dstTex, px, cur);
    return;
  }
  let maxPx = vec2<i32>(i32(rp.width) - 1, i32(rp.height) - 1);
  let nL = textureLoad(curTex, vec2<i32>(max(px.x - 1, 0), px.y), 0).rgb;
  let nR = textureLoad(curTex, vec2<i32>(min(px.x + 1, maxPx.x), px.y), 0).rgb;
  let nU = textureLoad(curTex, vec2<i32>(px.x, max(px.y - 1, 0)), 0).rgb;
  let nD = textureLoad(curTex, vec2<i32>(px.x, min(px.y + 1, maxPx.y)), 0).rgb;
  let boxMin = min(cur.rgb, min(min(nL, nR), min(nU, nD)));
  let boxMax = max(cur.rgb, max(max(nL, nR), max(nU, nD)));
  let prev = textureSampleLevel(prevTex, linSampler, prevUv, 0.0);
  let clampedRgb = clamp(prev.rgb, boxMin, boxMax);
  let blend = clamp(rp.alpha, 0.0, 0.95);
  let outRgb = mix(cur.rgb, clampedRgb, blend);
  let outConf = mix(cur.a, prev.a, blend);
  textureStore(dstTex, px, vec4<f32>(outRgb, outConf));
}
`;

export const OPAQUE_COMPOSITE_WGSL = /* wgsl */ `
@group(0) @binding(0) var wetTex: texture_2d<f32>;
@group(0) @binding(1) var wetSampler: sampler;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsFull(@builtin(vertex_index) vi: u32) -> VOut {
  let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
  var o: VOut;
  o.pos = vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2<f32>(p.x, 1.0 - p.y);
  return o;
}

@fragment
fn fsAdd(in: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(wetTex, wetSampler, in.uv, 0.0).rgb;
  return vec4<f32>(c, 0.0);
}
`;

export interface HiZMipSize {
  readonly width: number;
  readonly height: number;
}

export interface SsrTierConfig {
  readonly scale: number;
  readonly maxSteps: number;
  readonly binarySteps: number;
  readonly ssrOpaque: boolean;
}

export interface ProjectedPoint {
  readonly uvX: number;
  readonly uvY: number;
  readonly depth: number;
  readonly clipW: number;
}

export interface FlatMirrorTraceResult {
  readonly mirrorPointCamRel: readonly [number, number, number];
  readonly mirrorUv: readonly [number, number];
  readonly mirrorPx: readonly [number, number];
  readonly reflectedTargetUv: readonly [number, number];
}

function finiteOr(x: number, fallback: number): number {
  return Number.isFinite(x) ? x : fallback;
}

function clamp(x: number, lo: number, hi: number, fallback = lo): number {
  if (!Number.isFinite(x)) return fallback;
  return Math.min(hi, Math.max(lo, x));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x)) return 0;
  const span = edge1 - edge0;
  if (!(span > 0)) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

/** Returns tier-appropriate SSR resolution, march iteration budget and opaque tracing switch. */
export function ssrConfigForQuality(quality: Quality): SsrTierConfig {
  const level = QUALITY_LEVEL_OF[quality];
  return {
    scale: QUALITY_TIERS[level].reflectionScale,
    maxSteps: level === 'laptop' ? 20 : 32,
    binarySteps: level === 'laptop' ? 4 : 5,
    ssrOpaque: QUALITY_TIERS[level].ssrOpaque,
  };
}

/** Computes progressive half-resolution-rooted Hi-Z mip dimensions (ceiling rounded, >= 1). */
export function computeHiZMips(
  sceneWidth: number,
  sceneHeight: number,
  maxMips: number = HIZ_MAX_MIPS,
): HiZMipSize[] {
  const out: HiZMipSize[] = [];
  let w = Number.isFinite(sceneWidth) && sceneWidth >= 1 ? Math.floor(sceneWidth) : 1;
  let h = Number.isFinite(sceneHeight) && sceneHeight >= 1 ? Math.floor(sceneHeight) : 1;
  const count = Number.isFinite(maxMips)
    ? Math.max(1, Math.min(16, Math.floor(maxMips)))
    : HIZ_MAX_MIPS;
  for (let i = 0; i < count; i++) {
    w = Math.max(1, Math.ceil(w * 0.5));
    h = Math.max(1, Math.ceil(h * 0.5));
    out.push({ width: w, height: h });
  }
  return out;
}

/** Reflects incident direction `incident` (pointing toward surface) about unit `normal`. */
export function reflectDirection(
  incident: readonly [number, number, number],
  normal: readonly [number, number, number],
): [number, number, number] {
  if (
    !Number.isFinite(incident[0]) ||
    !Number.isFinite(incident[1]) ||
    !Number.isFinite(incident[2]) ||
    !Number.isFinite(normal[0]) ||
    !Number.isFinite(normal[1]) ||
    !Number.isFinite(normal[2])
  ) {
    return [0, 0, 1];
  }
  const dot = incident[0] * normal[0] + incident[1] * normal[1] + incident[2] * normal[2];
  const rx = incident[0] - 2 * dot * normal[0];
  const ry = incident[1] - 2 * dot * normal[1];
  const rz = incident[2] - 2 * dot * normal[2];
  const len = Math.max(Math.hypot(rx, ry, rz), 1e-9);
  return [rx / len, ry / len, rz / len];
}

/** Projects a camera-relative 3D point via column-major `viewProj` into screen UV + reversed Z. */
export function projectCamRel(
  pos: readonly [number, number, number],
  viewProj: ArrayLike<number>,
): ProjectedPoint {
  if (!Number.isFinite(pos[0]) || !Number.isFinite(pos[1]) || !Number.isFinite(pos[2])) {
    return { uvX: -10, uvY: -10, depth: 0, clipW: 0 };
  }
  const m = viewProj;
  const x = (m[0] ?? 0) * pos[0] + (m[4] ?? 0) * pos[1] + (m[8] ?? 0) * pos[2] + (m[12] ?? 0);
  const y = (m[1] ?? 0) * pos[0] + (m[5] ?? 0) * pos[1] + (m[9] ?? 0) * pos[2] + (m[13] ?? 0);
  const z = (m[2] ?? 0) * pos[0] + (m[6] ?? 0) * pos[1] + (m[10] ?? 0) * pos[2] + (m[14] ?? 0);
  const w = (m[3] ?? 0) * pos[0] + (m[7] ?? 0) * pos[1] + (m[11] ?? 0) * pos[2] + (m[15] ?? 0);
  if (
    !Number.isFinite(w) ||
    w <= 1e-6 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return { uvX: -10, uvY: -10, depth: 0, clipW: Number.isFinite(w) ? w : 0 };
  }
  return {
    uvX: (x / w) * 0.5 + 0.5,
    uvY: 0.5 - (y / w) * 0.5,
    depth: z / w,
    clipW: w,
  };
}

/** Exact full-precision ray-plane intersection distance in camera-relative local space (#349). */
export function intersectWaterPlaneCamRel(
  rayDir: readonly [number, number, number],
  waterHeightCamRelM: number,
  maxDistM: number = 150_000,
): number {
  if (
    !Number.isFinite(waterHeightCamRelM) ||
    !Number.isFinite(rayDir[2]) ||
    !Number.isFinite(maxDistM)
  ) {
    return -1;
  }
  if (Math.abs(waterHeightCamRelM) < 1e-6) return 0;
  const dz = rayDir[2];
  if ((waterHeightCamRelM < 0 && dz >= -1e-6) || (waterHeightCamRelM > 0 && dz <= 1e-6)) {
    return -1;
  }
  const t = waterHeightCamRelM / dz;
  return t >= 0 && t <= maxDistM ? t : -1;
}

/**
 * Cancellation-free Citardauq ray-cylinder water intersection distance mirroring
 * `intersectWaterDist` in `ssr.wgsl` (#349). Converges smoothly to the flat plane at large `R`.
 */
export function intersectWaterCylinderCamRel(
  rayDir: readonly [number, number, number],
  camHeightM: number,
  waterHeightM: number,
  radiusM: number,
  maxDistM: number = 150_000,
): number {
  if (
    !Number.isFinite(rayDir[0]) ||
    !Number.isFinite(rayDir[1]) ||
    !Number.isFinite(rayDir[2]) ||
    !Number.isFinite(camHeightM) ||
    !Number.isFinite(waterHeightM) ||
    !Number.isFinite(radiusM) ||
    !Number.isFinite(maxDistM)
  ) {
    return -1;
  }
  const relH = waterHeightM - camHeightM;
  const R = Math.max(radiusM, 1000);
  if (Math.abs(relH) < 1e-6) return 0;
  const len = Math.max(Math.hypot(rayDir[0], rayDir[1], rayDir[2]), 1e-12);
  const dx = rayDir[0] / len;
  const dz = rayDir[2] / len;
  const a = dx * dx + dz * dz;
  const relRatio = relH / R;
  const b = (1 + relRatio) * dz;
  const c = relH * (2 + relRatio);
  const disc = b * b - (a / R) * c;
  if (!(disc >= 0)) return -1;
  const root = Math.sqrt(disc);
  let dist = -1;
  if (relH < 0 && b < 0) {
    dist = -c / Math.max(-b + root, 1e-9);
  } else if (relH < 0 && a > 1e-12) {
    dist = (b + root) * (R / a);
  } else if (relH > 0 && b > 0) {
    dist = c / Math.max(b + root, 1e-9);
  }
  return dist >= 0 && dist <= maxDistM ? dist : -1;
}

/** Given a camera-relative point above a horizontal mirror at `waterHeightCamRelM`, finds the mirror pixel showing it. */
export function traceFlatMirrorScreenPoint(opts: {
  readonly targetCamRel: readonly [number, number, number];
  readonly waterHeightCamRelM: number;
  readonly viewProj: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
}): FlatMirrorTraceResult | null {
  const [tx, ty, tz] = opts.targetCamRel;
  const wz = opts.waterHeightCamRelM;
  if (
    !Number.isFinite(tx) ||
    !Number.isFinite(ty) ||
    !Number.isFinite(tz) ||
    !Number.isFinite(wz) ||
    !Number.isFinite(opts.width) ||
    !Number.isFinite(opts.height)
  ) {
    return null;
  }
  // Virtual mirrored image across z = wz sits at (tx, ty, 2*wz - tz).
  const virtualZ = 2 * wz - tz;
  if (Math.abs(virtualZ) < 1e-6) return null;
  const frac = wz / virtualZ;
  if (frac <= 0 || frac >= 1) return null;
  const mx = tx * frac;
  const my = ty * frac;
  const mirrorProj = projectCamRel([mx, my, wz], opts.viewProj);
  const targetProj = projectCamRel(opts.targetCamRel, opts.viewProj);
  if (
    mirrorProj.clipW <= 0 ||
    mirrorProj.uvX < 0 ||
    mirrorProj.uvX > 1 ||
    mirrorProj.uvY < 0 ||
    mirrorProj.uvY > 1
  ) {
    return null;
  }
  return {
    mirrorPointCamRel: [mx, my, wz],
    mirrorUv: [mirrorProj.uvX, mirrorProj.uvY],
    mirrorPx: [Math.floor(mirrorProj.uvX * opts.width), Math.floor(mirrorProj.uvY * opts.height)],
    reflectedTargetUv: [targetProj.uvX, targetProj.uvY],
  };
}

/** Smoothly fades SSR confidence to 0 across a normalized border margin of the screen. */
export function screenEdgeFade(
  uvX: number,
  uvY: number,
  margin: number = DEFAULT_EDGE_MARGIN,
): number {
  if (!Number.isFinite(uvX) || !Number.isFinite(uvY)) return 0;
  const safeMargin = Number.isFinite(margin) ? Math.max(margin, 1e-4) : DEFAULT_EDGE_MARGIN;
  const edge = Math.max(Math.abs(uvX - 0.5), Math.abs(uvY - 0.5)) * 2;
  return 1 - smoothstep(1 - safeMargin, 1, edge);
}

/** Smoothly fades SSR confidence to 0 as roughness rises toward `maxRoughness`. */
export function roughnessFade(
  roughness: number,
  maxRoughness: number = DEFAULT_MAX_ROUGHNESS,
): number {
  if (!Number.isFinite(roughness)) return 0;
  const safeMax = Number.isFinite(maxRoughness)
    ? Math.max(maxRoughness, 1e-4)
    : DEFAULT_MAX_ROUGHNESS;
  return 1 - smoothstep(safeMax * 0.55, safeMax, roughness);
}

export interface SsrPrepareOptions {
  readonly frameUniforms: GPUBuffer;
  readonly sceneCopyView: GPUTextureView;
  readonly depthView: GPUTextureView;
  readonly waterSurfaceView: GPUTextureView;
  readonly waterDepthView: GPUTextureView | null;
  readonly normalRoughnessView: GPUTextureView | null;
  readonly motionView: GPUTextureView | null;
  readonly probeView: GPUTextureView;
  readonly probeSampler: GPUSampler;
  readonly sceneWidth: number;
  readonly sceneHeight: number;
  readonly quality: Quality;
  readonly waterHeightCamRelM: number;
  readonly ringRadiusM: number;
  readonly waterRoughness: number;
  readonly maxTraceDistM: number;
  readonly probeOnly: boolean;
  readonly temporalAlpha: number;
  readonly resetHistory: boolean;
  readonly frameIndex: number;
  readonly enableWetOpaque: boolean;
}

/** Owns the Hi-Z pyramid, raw & temporally ping-ponged reflection targets, and compute pipelines. */
export class SsrEngine {
  readonly #device: GPUDevice;
  readonly #linSampler: GPUSampler;
  readonly #dummyWaterDepth: GPUTexture;
  readonly #dummyWaterDepthView: GPUTextureView;
  readonly #dummyRgba: GPUTexture;
  readonly #dummyRgbaView: GPUTextureView;
  readonly #dummyMotion: GPUTexture;
  readonly #dummyMotionView: GPUTextureView;
  readonly #hizInitLayout: GPUBindGroupLayout;
  readonly #hizDownLayout: GPUBindGroupLayout;
  readonly #hizInitPipe: GPUComputePipeline;
  readonly #hizDownPipe: GPUComputePipeline;
  readonly #ssrLayout: GPUBindGroupLayout;
  readonly #waterPipe: GPUComputePipeline;
  readonly #opaquePipe: GPUComputePipeline;
  readonly #resolveLayout: GPUBindGroupLayout;
  readonly #resolvePipe: GPUComputePipeline;
  readonly #compositeLayout: GPUBindGroupLayout;
  readonly #compositePipes = new Map<GPUTextureFormat, GPURenderPipeline>();
  readonly #compositeMod: GPUShaderModule;
  readonly #compositePipeLayout: GPUPipelineLayout;
  readonly #ssrParamsBuf: GPUBuffer;
  readonly #ssrParamsData = new Float32Array(SSR_PARAMS_FLOATS);
  readonly #resolveParamsBuf: GPUBuffer;
  readonly #resolveParamsU32 = new Uint32Array(4);
  readonly #resolveParamsF32 = new Float32Array(this.#resolveParamsU32.buffer);
  readonly #wetFlagBuf: GPUBuffer;
  readonly #wetFlagStaging: GPUBuffer;
  readonly #compAttachment: GPURenderPassColorAttachment;
  readonly #compPassDesc: GPURenderPassDescriptor;

  #sceneW = 0;
  #sceneH = 0;
  #reflW = 0;
  #reflH = 0;
  #wetW = 0;
  #wetH = 0;
  #hizTex: GPUTexture | null = null;
  #hizMipViews: GPUTextureView[] = [];
  #hizUniforms: GPUBuffer[] = [];
  #hizDownBgs: GPUBindGroup[] = [];
  #hizInitBg: GPUBindGroup | null = null;
  #hizBoundDepth: GPUTextureView | null = null;

  #rawTex: GPUTexture | null = null;
  #rawView: GPUTextureView | null = null;
  #histTex: [GPUTexture, GPUTexture] | null = null;
  #histViews: [GPUTextureView, GPUTextureView] | null = null;
  #histIndex = 0;
  #historyValid = false;

  #wetTex: GPUTexture | null = null;
  #wetView: GPUTextureView | null = null;
  #wetCompositeBg: GPUBindGroup | null = null;

  #waterBg: GPUBindGroup | null = null;
  #opaqueBg: GPUBindGroup | null = null;
  #resolveBgs: [GPUBindGroup, GPUBindGroup] | null = null;
  #boundMotion: GPUTextureView | null = null;
  #boundNrView: GPUTextureView | null = null;
  #boundDims: [number, number, number, number] = [0, 0, 0, 0];
  #boundRefs: unknown[] = [];

  #retiredTextures: GPUTexture[] = [];
  #retiredBuffers: GPUBuffer[] = [];
  #wetDryStreak = 0;
  #wetReadPending = false;
  #prevWetEnabled = false;
  #wetGen = 0;

  #runHiZ = false;
  #runResolve = false;
  #runWetOpaque = false;
  #hizMipSizes: HiZMipSize[] = [];
  #destroyed = false;

  constructor(device: GPUDevice) {
    this.#device = device;
    let dummyWaterDepth: GPUTexture | null = null;
    let dummyRgba: GPUTexture | null = null;
    let dummyMotion: GPUTexture | null = null;
    let ssrParamsBuf: GPUBuffer | null = null;
    let resolveParamsBuf: GPUBuffer | null = null;
    let wetFlagBuf: GPUBuffer | null = null;
    let wetFlagStaging: GPUBuffer | null = null;
    try {
      this.#linSampler = device.createSampler({
        label: 'reflections.linear',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      dummyWaterDepth = device.createTexture({
        label: 'reflections.dummyWaterDepth',
        size: { width: 1, height: 1 },
        format: RENDER_TARGETS.waterDepth.format,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.#dummyWaterDepth = dummyWaterDepth;
      device.queue.writeTexture(
        { texture: dummyWaterDepth },
        new Float32Array([0]),
        { bytesPerRow: 4 },
        { width: 1, height: 1 },
      );
      this.#dummyWaterDepthView = dummyWaterDepth.createView();
      dummyRgba = device.createTexture({
        label: 'reflections.dummyRgba',
        size: { width: 1, height: 1 },
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      });
      this.#dummyRgba = dummyRgba;
      this.#dummyRgbaView = dummyRgba.createView();
      dummyMotion = device.createTexture({
        label: 'reflections.dummyMotion',
        size: { width: 1, height: 1 },
        format: 'rgba16float',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      });
      this.#dummyMotion = dummyMotion;
      this.#dummyMotionView = dummyMotion.createView();

      ssrParamsBuf = device.createBuffer({
        label: 'reflections.ssr.params',
        size: SSR_PARAMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.#ssrParamsBuf = ssrParamsBuf;
      resolveParamsBuf = device.createBuffer({
        label: 'reflections.resolve.params',
        size: RESOLVE_PARAMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.#resolveParamsBuf = resolveParamsBuf;
      const storageUsage = GPUBufferUsage.STORAGE ?? 0x80;
      const copySrcUsage = GPUBufferUsage.COPY_SRC ?? 0x04;
      const copyDstUsage = GPUBufferUsage.COPY_DST ?? 0x08;
      const mapReadUsage = GPUBufferUsage.MAP_READ ?? 0x01;
      wetFlagBuf = device.createBuffer({
        label: 'reflections.wetFlag',
        size: 4,
        usage: storageUsage | copySrcUsage | copyDstUsage,
      });
      this.#wetFlagBuf = wetFlagBuf;
      wetFlagStaging = device.createBuffer({
        label: 'reflections.wetFlag.staging',
        size: 4,
        usage: mapReadUsage | copyDstUsage,
      });
      this.#wetFlagStaging = wetFlagStaging;

      const hizMod = device.createShaderModule({ label: 'reflections.hiz', code: HIZ_WGSL });
      this.#hizInitLayout = device.createBindGroupLayout({
        label: 'reflections.hiz.init',
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } },
          {
            binding: 2,
            visibility: GPUShaderStage.COMPUTE,
            storageTexture: { access: 'write-only', format: 'r32float' },
          },
        ],
      });
      this.#hizDownLayout = device.createBindGroupLayout({
        label: 'reflections.hiz.down',
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          {
            binding: 2,
            visibility: GPUShaderStage.COMPUTE,
            storageTexture: { access: 'write-only', format: 'r32float' },
          },
          {
            binding: 3,
            visibility: GPUShaderStage.COMPUTE,
            texture: { sampleType: 'unfilterable-float' },
          },
        ],
      });
      this.#hizInitPipe = device.createComputePipeline({
        label: 'reflections.hiz.init',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#hizInitLayout] }),
        compute: { module: hizMod, entryPoint: 'csHiZInit' },
      });
      this.#hizDownPipe = device.createComputePipeline({
        label: 'reflections.hiz.down',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#hizDownLayout] }),
        compute: { module: hizMod, entryPoint: 'csHiZDown' },
      });

      const ssrMod = device.createShaderModule({ label: 'reflections.ssr', code: SSR_WGSL });
      this.#ssrLayout = device.createBindGroupLayout({
        label: 'reflections.ssr',
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } },
          {
            binding: 4,
            visibility: GPUShaderStage.COMPUTE,
            texture: { sampleType: 'unfilterable-float' },
          },
          { binding: 5, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
          {
            binding: 6,
            visibility: GPUShaderStage.COMPUTE,
            texture: { sampleType: 'unfilterable-float' },
          },
          { binding: 7, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
          { binding: 8, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
          { binding: 9, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
          { binding: 10, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
          {
            binding: 11,
            visibility: GPUShaderStage.COMPUTE,
            storageTexture: { access: 'write-only', format: REFLECTION_FORMAT },
          },
          { binding: 12, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const ssrPipeLayout = device.createPipelineLayout({
        label: 'reflections.ssr',
        bindGroupLayouts: [this.#ssrLayout],
      });
      this.#waterPipe = device.createComputePipeline({
        label: 'reflections.water',
        layout: ssrPipeLayout,
        compute: { module: ssrMod, entryPoint: 'csWaterSsr' },
      });
      this.#opaquePipe = device.createComputePipeline({
        label: 'reflections.wetOpaque',
        layout: ssrPipeLayout,
        compute: { module: ssrMod, entryPoint: 'csWetOpaqueSsr' },
      });

      const resolveMod = device.createShaderModule({
        label: 'reflections.resolve',
        code: SSR_RESOLVE_WGSL,
      });
      this.#resolveLayout = device.createBindGroupLayout({
        label: 'reflections.resolve',
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
          { binding: 4, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
          {
            binding: 5,
            visibility: GPUShaderStage.COMPUTE,
            storageTexture: { access: 'write-only', format: REFLECTION_FORMAT },
          },
        ],
      });
      this.#resolvePipe = device.createComputePipeline({
        label: 'reflections.resolve',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#resolveLayout] }),
        compute: { module: resolveMod, entryPoint: 'csResolve' },
      });

      this.#compositeMod = device.createShaderModule({
        label: 'reflections.composite',
        code: OPAQUE_COMPOSITE_WGSL,
      });
      this.#compositeLayout = device.createBindGroupLayout({
        label: 'reflections.composite',
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ],
      });
      this.#compositePipeLayout = device.createPipelineLayout({
        label: 'reflections.composite',
        bindGroupLayouts: [this.#compositeLayout],
      });
      this.#compAttachment = {
        view: undefined as unknown as GPUTextureView,
        loadOp: 'load',
        storeOp: 'store',
      };
      this.#compPassDesc = {
        label: 'reflections.wetComposite',
        colorAttachments: [this.#compAttachment],
      };
    } catch (err) {
      dummyWaterDepth?.destroy();
      dummyRgba?.destroy();
      dummyMotion?.destroy();
      ssrParamsBuf?.destroy();
      resolveParamsBuf?.destroy();
      wetFlagBuf?.destroy();
      wetFlagStaging?.destroy();
      throw err;
    }
  }

  get reflectionTexture(): GPUTexture | null {
    if (!this.#runResolve) return this.#rawTex;
    return this.#histTex?.[this.#histIndex] ?? null;
  }

  get reflectionView(): GPUTextureView | null {
    if (!this.#runResolve) return this.#rawView;
    return this.#histViews?.[this.#histIndex] ?? null;
  }

  get reflectionWidth(): number {
    return this.#reflW;
  }

  get reflectionHeight(): number {
    return this.#reflH;
  }

  get wetOpaqueView(): GPUTextureView | null {
    return this.#wetView;
  }

  get retiredTextureCount(): number {
    return this.#retiredTextures.length;
  }

  get wetDrySkipped(): boolean {
    return this.#wetDryStreak >= 2;
  }

  resetHistory(): void {
    this.#historyValid = false;
    this.#wetDryStreak = 0;
    this.#wetGen++;
  }

  #drainRetired(): void {
    for (let i = 0; i < this.#retiredTextures.length; i++) {
      (this.#retiredTextures[i] as GPUTexture).destroy();
    }
    this.#retiredTextures.length = 0;
    for (let i = 0; i < this.#retiredBuffers.length; i++) {
      (this.#retiredBuffers[i] as GPUBuffer).destroy();
    }
    this.#retiredBuffers.length = 0;
  }

  #ensureTargets(sceneW: number, sceneH: number, reflW: number, reflH: number): void {
    if (
      sceneW === this.#sceneW &&
      sceneH === this.#sceneH &&
      reflW === this.#reflW &&
      reflH === this.#reflH &&
      this.#rawTex
    ) {
      return;
    }

    const sizes = computeHiZMips(sceneW, sceneH, 2); // mip 0 (1/2 res) + mip 1 (1/4 res) for lean GPU skip
    const m0 = sizes[0] as HiZMipSize;
    const reflUsage =
      GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC;
    const wetW = renderTargetExtent(sceneW, 0.5);
    const wetH = renderTargetExtent(sceneH, 0.5);

    let hizTex: GPUTexture | null = null;
    const hizMipViews: GPUTextureView[] = [];
    const hizUniforms: GPUBuffer[] = [];
    const hizDownBgs: GPUBindGroup[] = [];
    let rawTex: GPUTexture | null = null;
    let rawView: GPUTextureView;
    let h0: GPUTexture | null = null;
    let h1: GPUTexture | null = null;
    let histViews: [GPUTextureView, GPUTextureView];
    let wetTex: GPUTexture | null = null;
    let wetView: GPUTextureView;
    let wetCompositeBg: GPUBindGroup;
    try {
      hizTex = this.#device.createTexture({
        label: 'reflections.hiz',
        size: { width: m0.width, height: m0.height },
        mipLevelCount: sizes.length,
        format: 'r32float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
      });
      const dimScratch = new Uint32Array(4);
      for (let i = 0; i < sizes.length; i++) {
        const sz = sizes[i] as HiZMipSize;
        hizMipViews.push(hizTex.createView({ baseMipLevel: i, mipLevelCount: 1 }));
        const u = this.#device.createBuffer({
          label: `reflections.hiz.u${i}`,
          size: 16,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        hizUniforms.push(u);
        dimScratch[0] = i === 0 ? sceneW : (sizes[i - 1] as HiZMipSize).width;
        dimScratch[1] = i === 0 ? sceneH : (sizes[i - 1] as HiZMipSize).height;
        dimScratch[2] = sz.width;
        dimScratch[3] = sz.height;
        this.#device.queue.writeBuffer(u, 0, dimScratch);
      }
      for (let i = 1; i < sizes.length; i++) {
        hizDownBgs.push(
          this.#device.createBindGroup({
            label: `reflections.hiz.down.bg${i}`,
            layout: this.#hizDownLayout,
            entries: [
              { binding: 0, resource: { buffer: hizUniforms[i] as GPUBuffer } },
              { binding: 2, resource: hizMipViews[i] as GPUTextureView },
              { binding: 3, resource: hizMipViews[i - 1] as GPUTextureView },
            ],
          }),
        );
      }

      rawTex = this.#device.createTexture({
        label: 'reflections.raw',
        size: { width: reflW, height: reflH },
        format: REFLECTION_FORMAT,
        usage: reflUsage,
      });
      rawView = rawTex.createView();
      h0 = this.#device.createTexture({
        label: 'reflections.history0',
        size: { width: reflW, height: reflH },
        format: REFLECTION_FORMAT,
        usage: reflUsage,
      });
      h1 = this.#device.createTexture({
        label: 'reflections.history1',
        size: { width: reflW, height: reflH },
        format: REFLECTION_FORMAT,
        usage: reflUsage,
      });
      histViews = [h0.createView(), h1.createView()];

      // Trace hero wet-opaque reflections at half resolution (4x fewer rays + 4x less VRAM/bandwidth)
      // and bilinearly upsample in encodeWetComposite (wet rocks have roughness >= 0.08 + normal bump).
      wetTex = this.#device.createTexture({
        label: 'reflections.wetOpaque',
        size: { width: wetW, height: wetH },
        format: REFLECTION_FORMAT,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
      });
      wetView = wetTex.createView();
      wetCompositeBg = this.#device.createBindGroup({
        label: 'reflections.wetComposite',
        layout: this.#compositeLayout,
        entries: [
          { binding: 0, resource: wetView },
          { binding: 1, resource: this.#linSampler },
        ],
      });
    } catch (err) {
      wetTex?.destroy();
      h1?.destroy();
      h0?.destroy();
      rawTex?.destroy();
      for (const u of hizUniforms) u.destroy();
      hizTex?.destroy();
      throw err;
    }

    this.#releaseTargets(true);
    this.#sceneW = sceneW;
    this.#sceneH = sceneH;
    this.#reflW = reflW;
    this.#reflH = reflH;
    this.#historyValid = false;
    this.#wetDryStreak = 0;
    this.#wetGen++;
    this.#hizMipSizes = sizes;
    this.#hizTex = hizTex;
    this.#hizMipViews = hizMipViews;
    this.#hizUniforms = hizUniforms;
    this.#hizDownBgs = hizDownBgs;
    this.#rawTex = rawTex;
    this.#rawView = rawView;
    this.#histTex = [h0, h1];
    this.#histViews = histViews;
    this.#wetW = wetW;
    this.#wetH = wetH;
    this.#wetTex = wetTex;
    this.#wetView = wetView;
    this.#wetCompositeBg = wetCompositeBg;
  }

  prepare(opts: SsrPrepareOptions): void {
    if (this.#destroyed) return;
    // Destroy targets retired on prior resize/frame now that prior command buffers were submitted (#771).
    this.#drainRetired();
    const tier = ssrConfigForQuality(opts.quality);
    const sceneW =
      Number.isFinite(opts.sceneWidth) && opts.sceneWidth >= 1 ? Math.floor(opts.sceneWidth) : 1;
    const sceneH =
      Number.isFinite(opts.sceneHeight) && opts.sceneHeight >= 1 ? Math.floor(opts.sceneHeight) : 1;
    const reflW = renderTargetExtent(sceneW, tier.scale);
    const reflH = renderTargetExtent(sceneH, tier.scale);
    this.#ensureTargets(sceneW, sceneH, reflW, reflH);

    if (opts.resetHistory) {
      this.#historyValid = false;
      this.#wetDryStreak = 0;
      this.#wetGen++;
    }
    this.#histIndex = 1 - this.#histIndex;
    const hizMip1Size = (this.#hizMipSizes[1] ?? this.#hizMipSizes[0]) as HiZMipSize;
    const hizReadView = (this.#hizMipViews[1] ?? this.#hizMipViews[0]) as GPUTextureView;

    this.#runHiZ = !opts.probeOnly && Math.min(sceneW, sceneH) >= 32;
    this.#runWetOpaque =
      tier.ssrOpaque && opts.enableWetOpaque && opts.normalRoughnessView !== null;
    if (this.#runWetOpaque && !this.#prevWetEnabled) {
      this.#wetDryStreak = 0;
      this.#wetGen++;
    }
    this.#prevWetEnabled = this.#runWetOpaque;
    if (opts.normalRoughnessView !== this.#boundNrView) {
      this.#boundNrView = opts.normalRoughnessView;
      this.#wetDryStreak = 0;
      this.#wetGen++;
    }
    const safeTemporalAlpha = finiteOr(opts.temporalAlpha, 0);
    const temporalWanted = opts.motionView !== null && safeTemporalAlpha > 0.001;
    this.#runResolve = temporalWanted;
    const alpha = this.#historyValid && temporalWanted ? clamp(safeTemporalAlpha, 0, 0.95) : 0;

    const p = this.#ssrParamsData;
    p[0] = reflW;
    p[1] = reflH;
    p[2] = 1 / reflW;
    p[3] = 1 / reflH;
    p[4] = sceneW;
    p[5] = sceneH;
    p[6] = 1 / sceneW;
    p[7] = 1 / sceneH;
    p[8] = finiteOr(opts.waterHeightCamRelM, 0);
    p[9] = Math.max(1000, finiteOr(opts.ringRadiusM, 1e8));
    p[10] = Math.max(1, finiteOr(opts.maxTraceDistM, DEFAULT_MAX_TRACE_DIST_M));
    p[11] = DEFAULT_EDGE_MARGIN;
    p[12] = tier.maxSteps;
    p[13] = tier.binarySteps;
    p[14] = DEFAULT_MAX_ROUGHNESS;
    p[15] = clamp(opts.waterRoughness, 0, 1, 0.02);
    p[16] = opts.waterDepthView ? 1 : 0;
    p[17] = opts.probeOnly ? 1 : 0;
    p[18] = alpha;
    p[19] = Number.isFinite(opts.frameIndex) ? Math.floor(opts.frameIndex) & 63 : 0;
    p[20] = hizMip1Size.width;
    p[21] = hizMip1Size.height;
    p[22] = PROBE_MIPS - 1;
    p[23] = this.#runHiZ ? 1 : 0;
    this.#device.queue.writeBuffer(this.#ssrParamsBuf, 0, p.buffer, p.byteOffset, SSR_PARAMS_BYTES);

    this.#resolveParamsU32[0] = reflW;
    this.#resolveParamsU32[1] = reflH;
    this.#resolveParamsF32[2] = alpha;
    this.#resolveParamsF32[3] = 0;
    this.#device.queue.writeBuffer(this.#resolveParamsBuf, 0, this.#resolveParamsU32);

    if (this.#hizBoundDepth !== opts.depthView) {
      this.#hizInitBg = this.#device.createBindGroup({
        label: 'reflections.hiz.init.bg',
        layout: this.#hizInitLayout,
        entries: [
          { binding: 0, resource: { buffer: this.#hizUniforms[0] as GPUBuffer } },
          { binding: 1, resource: opts.depthView },
          { binding: 2, resource: this.#hizMipViews[0] as GPUTextureView },
        ],
      });
      this.#hizBoundDepth = opts.depthView;
    }

    const wdView = opts.waterDepthView ?? this.#dummyWaterDepthView;
    const nrView = opts.normalRoughnessView ?? this.#dummyRgbaView;
    const refs = this.#boundRefs;
    const bd = this.#boundDims;
    const sameBindings =
      this.#waterBg !== null &&
      bd[0] === sceneW &&
      bd[1] === sceneH &&
      bd[2] === reflW &&
      bd[3] === reflH &&
      refs[0] === opts.frameUniforms &&
      refs[1] === opts.sceneCopyView &&
      refs[2] === opts.depthView &&
      refs[3] === opts.waterSurfaceView &&
      refs[4] === wdView &&
      refs[5] === nrView &&
      refs[6] === opts.probeView &&
      refs[7] === opts.probeSampler;

    if (!sameBindings) {
      const makeBg = (label: string, dst: GPUTextureView) =>
        this.#device.createBindGroup({
          label,
          layout: this.#ssrLayout,
          entries: [
            { binding: 0, resource: { buffer: opts.frameUniforms } },
            { binding: 1, resource: { buffer: this.#ssrParamsBuf } },
            { binding: 2, resource: opts.sceneCopyView },
            { binding: 3, resource: opts.depthView },
            { binding: 4, resource: hizReadView },
            { binding: 5, resource: opts.waterSurfaceView },
            { binding: 6, resource: wdView },
            { binding: 7, resource: nrView },
            { binding: 8, resource: opts.probeView },
            { binding: 9, resource: this.#linSampler },
            { binding: 10, resource: opts.probeSampler },
            { binding: 11, resource: dst },
            { binding: 12, resource: { buffer: this.#wetFlagBuf } },
          ],
        });
      this.#waterBg = makeBg('reflections.water.bg', this.#rawView as GPUTextureView);
      this.#opaqueBg = makeBg('reflections.wetOpaque.bg', this.#wetView as GPUTextureView);
      bd[0] = sceneW;
      bd[1] = sceneH;
      bd[2] = reflW;
      bd[3] = reflH;
      refs[0] = opts.frameUniforms;
      refs[1] = opts.sceneCopyView;
      refs[2] = opts.depthView;
      refs[3] = opts.waterSurfaceView;
      refs[4] = wdView;
      refs[5] = nrView;
      refs[6] = opts.probeView;
      refs[7] = opts.probeSampler;
    }

    const motionView = opts.motionView ?? this.#dummyMotionView;
    if (!this.#resolveBgs || this.#boundMotion !== motionView) {
      const [hv0, hv1] = this.#histViews as [GPUTextureView, GPUTextureView];
      const makeResolveBg = (prev: GPUTextureView, dst: GPUTextureView, idx: number) =>
        this.#device.createBindGroup({
          label: `reflections.resolve.bg${idx}`,
          layout: this.#resolveLayout,
          entries: [
            { binding: 0, resource: { buffer: this.#resolveParamsBuf } },
            { binding: 1, resource: this.#rawView as GPUTextureView },
            { binding: 2, resource: prev },
            { binding: 3, resource: motionView },
            { binding: 4, resource: this.#linSampler },
            { binding: 5, resource: dst },
          ],
        });
      this.#resolveBgs = [makeResolveBg(hv1, hv0, 0), makeResolveBg(hv0, hv1, 1)];
      this.#boundMotion = motionView;
    }
    this.#historyValid = temporalWanted;
  }

  /** Resets `wetFlag` before the compute pass when hero wet opaque SSR will run. */
  clearWetFlag(encoder: GPUCommandEncoder): void {
    if (this.#destroyed || !this.#runWetOpaque) return;
    if (typeof encoder.clearBuffer === 'function') {
      encoder.clearBuffer(this.#wetFlagBuf, 0, 4);
    } else {
      this.#device.queue.writeBuffer(this.#wetFlagBuf, 0, WET_FLAG_ZERO);
    }
  }

  /** Starts a non-blocking GPU->CPU readback of `wetFlag` after `encodeIntoPass`. */
  readbackWetFlag(encoder: GPUCommandEncoder): void {
    if (this.#destroyed || !this.#runWetOpaque || this.#wetReadPending) return;
    const staging = this.#wetFlagStaging;
    if (staging.mapState !== undefined && staging.mapState !== 'unmapped') return;
    if (
      typeof encoder.copyBufferToBuffer !== 'function' ||
      typeof staging.mapAsync !== 'function' ||
      typeof this.#device.queue?.onSubmittedWorkDone !== 'function'
    ) {
      return;
    }
    encoder.copyBufferToBuffer(this.#wetFlagBuf, 0, staging, 0, 4);
    this.#wetReadPending = true;
    const gen = this.#wetGen;
    const queue = this.#device.queue;
    queueMicrotask(() => {
      void queue
        .onSubmittedWorkDone()
        .then(() => {
          if (this.#destroyed || this.#wetFlagStaging !== staging) return;
          return staging.mapAsync(GPUMapMode.READ);
        })
        .then(() => {
          if (this.#destroyed || this.#wetFlagStaging !== staging) return;
          try {
            const wet = new Uint32Array(staging.getMappedRange())[0] ?? 1;
            if (gen === this.#wetGen) {
              this.#wetDryStreak = wet !== 0 ? 0 : Math.min(this.#wetDryStreak + 1, 8);
            }
          } finally {
            try {
              staging.unmap();
            } catch {
              // Buffer may already be unmapped or destroyed on device loss.
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          if (this.#wetFlagStaging === staging) this.#wetReadPending = false;
        });
    });
  }

  /** Encodes Hi-Z build, water SSR, temporal resolve and optional hero wet opaque SSR in one pass. */
  encodeIntoPass(pass: GPUComputePassEncoder): void {
    if (this.#destroyed || !this.#waterBg) return;
    if (this.#runHiZ && this.#hizInitBg) {
      const m0 = this.#hizMipSizes[0] as HiZMipSize;
      pass.setPipeline(this.#hizInitPipe);
      pass.setBindGroup(0, this.#hizInitBg);
      pass.dispatchWorkgroups(Math.ceil(m0.width / WG_SIZE), Math.ceil(m0.height / WG_SIZE), 1);
      if (this.#hizDownBgs.length > 0) {
        pass.setPipeline(this.#hizDownPipe);
        for (let i = 0; i < this.#hizDownBgs.length; i++) {
          const sz = this.#hizMipSizes[i + 1] as HiZMipSize;
          pass.setBindGroup(0, this.#hizDownBgs[i] as GPUBindGroup);
          pass.dispatchWorkgroups(Math.ceil(sz.width / WG_SIZE), Math.ceil(sz.height / WG_SIZE), 1);
        }
      }
    }

    const rWgX = Math.ceil(this.#reflW / WG_SIZE);
    const rWgY = Math.ceil(this.#reflH / WG_SIZE);
    pass.setPipeline(this.#waterPipe);
    pass.setBindGroup(0, this.#waterBg);
    pass.dispatchWorkgroups(rWgX, rWgY, 1);

    if (this.#runResolve) {
      pass.setPipeline(this.#resolvePipe);
      pass.setBindGroup(0, (this.#resolveBgs as [GPUBindGroup, GPUBindGroup])[this.#histIndex]);
      pass.dispatchWorkgroups(rWgX, rWgY, 1);
    }

    if (this.#runWetOpaque) {
      pass.setPipeline(this.#opaquePipe);
      pass.setBindGroup(0, this.#opaqueBg);
      pass.dispatchWorkgroups(Math.ceil(this.#wetW / WG_SIZE), Math.ceil(this.#wetH / WG_SIZE), 1);
    }
  }

  /** Additively blends hero-tier wet opaque reflections onto `colorView` (no STORAGE_BINDING needed). */
  encodeWetComposite(
    encoder: GPUCommandEncoder,
    colorView: GPUTextureView,
    format: GPUTextureFormat = REFLECTION_FORMAT,
  ): void {
    if (this.#destroyed || !this.#runWetOpaque || !this.#wetCompositeBg) return;
    if (this.#wetDryStreak >= 2) return;
    let pipe = this.#compositePipes.get(format);
    if (!pipe) {
      pipe = this.#device.createRenderPipeline({
        label: `reflections.wetComposite.${format}`,
        layout: this.#compositePipeLayout,
        vertex: { module: this.#compositeMod, entryPoint: 'vsFull' },
        fragment: {
          module: this.#compositeMod,
          entryPoint: 'fsAdd',
          targets: [
            {
              format,
              blend: {
                color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
                alpha: { operation: 'add', srcFactor: 'zero', dstFactor: 'one' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list' },
      });
      this.#compositePipes.set(format, pipe);
    }
    this.#compAttachment.view = colorView;
    const pass = encoder.beginRenderPass(this.#compPassDesc);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, this.#wetCompositeBg);
    pass.draw(3);
    pass.end();
  }

  #releaseTargets(retireOnly: boolean): void {
    const disposeTex = (t: GPUTexture | null) => {
      if (!t) return;
      if (retireOnly) this.#retiredTextures.push(t);
      else t.destroy();
    };
    disposeTex(this.#hizTex);
    for (const u of this.#hizUniforms) {
      if (retireOnly) this.#retiredBuffers.push(u);
      else u.destroy();
    }
    disposeTex(this.#rawTex);
    if (this.#histTex) {
      disposeTex(this.#histTex[0]);
      disposeTex(this.#histTex[1]);
    }
    disposeTex(this.#wetTex);
    this.#hizTex = null;
    this.#hizMipViews = [];
    this.#hizUniforms = [];
    this.#hizDownBgs = [];
    this.#hizInitBg = null;
    this.#hizBoundDepth = null;
    this.#rawTex = null;
    this.#rawView = null;
    this.#histTex = null;
    this.#histViews = null;
    this.#wetTex = null;
    this.#wetView = null;
    this.#wetW = 0;
    this.#wetH = 0;
    this.#wetCompositeBg = null;
    this.#waterBg = null;
    this.#opaqueBg = null;
    this.#resolveBgs = null;
    this.#boundMotion = null;
    this.#boundDims[0] = 0;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#drainRetired();
    this.#releaseTargets(false);
    this.#dummyWaterDepth.destroy();
    this.#dummyRgba.destroy();
    this.#dummyMotion.destroy();
    this.#ssrParamsBuf.destroy();
    this.#resolveParamsBuf.destroy();
    this.#wetFlagBuf.destroy();
    this.#wetFlagStaging.destroy();
    this.#compositePipes.clear();
  }
}
