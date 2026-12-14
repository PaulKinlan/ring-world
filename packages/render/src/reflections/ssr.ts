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
import {
  type HdrRgbStorageFormat,
  MAX_RG11B10_FLOAT,
  selectHdrRgbStorageFormat,
} from '../device/capabilities.ts';
import { deviceSupportsSubgroup32 } from '../device/subgroups.ts';
import { composeWgsl } from '../wgsl/compose.ts';
import { DEPTH_RECONSTRUCT_WGSL } from '../wgsl/depth.ts';
import { OCTAHEDRAL_WGSL } from '../wgsl/octahedral.ts';
import hizWgsl from './hiz.wgsl?raw';
import { PROBE_MIPS } from './probe.ts';
import ssrBodyWgsl from './ssr.wgsl?raw';
import {
  buildSsrClassifyWgsl,
  SSR_CLASSIFY_SUBGROUP_WGSL,
  SSR_CLASSIFY_WGSL,
} from './ssr-classify-wgsl.ts';
import {
  buildSsrResolveWgsl,
  OPAQUE_COMPOSITE_WGSL,
  SSR_RESOLVE_F16_WGSL,
  SSR_RESOLVE_WGSL,
} from './ssr-resolve-wgsl.ts';

export {
  buildSsrClassifyWgsl,
  buildSsrResolveWgsl,
  OPAQUE_COMPOSITE_WGSL,
  SSR_CLASSIFY_SUBGROUP_WGSL,
  SSR_CLASSIFY_WGSL,
  SSR_RESOLVE_F16_WGSL,
  SSR_RESOLVE_WGSL,
};

const REFLECTION_FORMAT = RENDER_TARGETS.reflection.format;

export const HIZ_MAX_MIPS = 6;
export const DEFAULT_EDGE_MARGIN = 0.16;
export const DEFAULT_MAX_ROUGHNESS = 0.55;
export const DEFAULT_MAX_TRACE_DIST_M = 25_000;
export const DEFAULT_TEMPORAL_ALPHA = 0.82;

const WG_SIZE = 8;
const TILE_PX = 16;
const QUARTER_TRACE_MIN_WIDTH = 640;
const CHECKER_TRACE_MIN_WIDTH = 1920;
const SSR_PARAMS_FLOATS = 32; // 8 vec4<f32>
const SSR_PARAMS_BYTES = SSR_PARAMS_FLOATS * 4; // 128
const RESOLVE_PARAMS_BYTES = 32; // 8 u32/f32
const INDIRECT_SLOTS = 7;
const INDIRECT_BYTES = INDIRECT_SLOTS * 16; // 112 bytes (6 compute slots + 1 drawIndirect slot at byte 96)
const WET_DRAW_INDIRECT_OFFSET = 96;
const WET_FLAG_ZERO = new Uint32Array([0]);

export const HIZ_WGSL = hizWgsl;
export const SSR_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  OCTAHEDRAL_WGSL,
  DEPTH_RECONSTRUCT_WGSL,
  ssrBodyWgsl,
);

function replaceExactOnce(src: string, target: string, replacement: string): string {
  const idx = src.indexOf(target);
  if (idx < 0) {
    throw new Error(`buildSsrWgsl missing expected WGSL slice: ${target.slice(0, 64)}`);
  }
  return `${src.slice(0, idx)}${replacement}${src.slice(idx + target.length)}`;
}

const SSR_STORAGE_DECL = 'var rawOut: texture_storage_2d<rgba16float, write>;';

/**
 * Returns the SSR compute WGSL module, optionally enabling half-precision (`shader-f16`) on
 * HDR probe/color blending while keeping ray marching, depth, and fade math in `f32`,
 * optionally switching `rawOut` to `rg11b10ufloat` (`-50%` VRAM & bandwidth on RGB-only wet opaque),
 * and optionally enabling `subgroups` to coalesce `csWetOpaqueSsr` `wetFlag` atomic checks.
 */
export function buildSsrWgsl(
  useShaderF16: boolean,
  storageFormat: HdrRgbStorageFormat = 'rgba16float',
  useSubgroups = false,
): string {
  const applyFormat = (src: string): string => {
    if (storageFormat !== 'rg11b10ufloat') return src;
    if (!src.includes('65504.0')) {
      throw new Error('buildSsrWgsl missing expected sanitizeSsrRgb 65504.0 clamp');
    }
    return replaceExactOnce(
      src,
      SSR_STORAGE_DECL,
      'var rawOut: texture_storage_2d<rg11b10ufloat, write>;',
    ).replaceAll('65504.0', MAX_RG11B10_FLOAT.toFixed(1));
  };
  const applySubgroups = (src: string): string => {
    if (!useSubgroups) return src;
    let sg = `enable subgroups;\n${src}`;
    if (sg.startsWith('enable subgroups;\nenable f16;\n')) {
      sg = `enable f16;\nenable subgroups;\n${sg.slice('enable subgroups;\nenable f16;\n'.length)}`;
    }
    sg = replaceExactOnce(
      sg,
      `fn csWetOpaqueSsr(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
)`,
      `fn csWetOpaqueSsr(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(subgroup_invocation_id) sgId: u32,
)`,
    );
    sg = replaceExactOnce(
      sg,
      `  if (threadWet && atomicLoad(&wetFlag) == 0u) {
    atomicStore(&wetFlag, 1u);
  }`,
      `  if (subgroupAny(threadWet) && sgId == 0u && atomicLoad(&wetFlag) == 0u) {
    atomicStore(&wetFlag, 1u);
  }`,
    );
    return sg;
  };
  if (!useShaderF16) return applySubgroups(applyFormat(SSR_WGSL));
  let code = `enable f16;\n${SSR_WGSL}`;
  code = replaceExactOnce(
    code,
    `fn sampleProbe(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
  let uv = octEncode(dir);
  let lod = clamp(roughness, 0.0, 1.0) * sp.hiz.z;
  return sanitizeSsrRgb(textureSampleLevel(probeTex, probeSampler, uv, lod).rgb);
}`,
    `fn sampleProbe(dir: vec3<f32>, roughness: f32) -> vec3<f16> {
  let uv = octEncode(dir);
  let lod = clamp(roughness, 0.0, 1.0) * sp.hiz.z;
  return vec3<f16>(sanitizeSsrRgb(textureSampleLevel(probeTex, probeSampler, uv, lod).rgb));
}`,
  );
  code = replaceExactOnce(
    code,
    `  if (probeOnlyFlag || roughFade <= 0.002) {
    let viewRayProbe = normalize(unprojectReversedZ(ndc, 1.0, frame.invViewProj));
    var reflProbe = reflect(viewRayProbe, waveN);
    reflProbe.z = max(reflProbe.z, 0.004);
    reflProbe = normalize(reflProbe);
    let probeCol = sampleProbe(reflProbe, roughness);
    textureStore(rawOut, outPx, vec4<f32>(probeCol, 0.0));
    return;
  }`,
    `  if (probeOnlyFlag || roughFade <= 0.002) {
    let viewRayProbe = normalize(unprojectReversedZ(ndc, 1.0, frame.invViewProj));
    var reflProbe = reflect(viewRayProbe, waveN);
    reflProbe.z = max(reflProbe.z, 0.004);
    reflProbe = normalize(reflProbe);
    let probeCol = sampleProbe(reflProbe, roughness);
    textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(probeCol), 0.0));
    return;
  }`,
  );
  code = replaceExactOnce(
    code,
    `  if (originDist < 0.0 || baseWeight <= 0.002) {
    let probeCol = sampleProbe(reflDir, roughness);
    textureStore(rawOut, outPx, vec4<f32>(probeCol, 0.0));
    return;
  }`,
    `  if (originDist < 0.0 || baseWeight <= 0.002) {
    let probeCol = sampleProbe(reflDir, roughness);
    textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(probeCol), 0.0));
    return;
  }`,
  );
  code = replaceExactOnce(
    code,
    `  var outCol: vec3<f32>;
  if (hit.w > 0.5 && hit.z >= 0.999) {
    outCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
  } else if (hit.w > 0.5 && hit.z > 0.0) {
    let probeCol = sampleProbe(reflDir, roughness);
    let hitCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
    outCol = mix(probeCol, hitCol, hit.z);
  } else {
    outCol = sampleProbe(reflDir, roughness);
  }
  textureStore(rawOut, outPx, vec4<f32>(outCol, hit.z));`,
    `  var outCol: vec3<f16>;
  if (hit.w > 0.5 && hit.z >= 0.999) {
    outCol = vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb));
  } else if (hit.w > 0.5 && hit.z > 0.0) {
    let probeCol = sampleProbe(reflDir, roughness);
    let hitCol = vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb));
    outCol = mix(probeCol, hitCol, f16(hit.z));
  } else {
    outCol = sampleProbe(reflDir, roughness);
  }
  textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(outCol), hit.z));`,
  );
  code = replaceExactOnce(code, 'var reflCol: vec3<f32>;', 'var reflCol: vec3<f16>;');
  code = replaceExactOnce(
    code,
    `            if (hit.w > 0.5 && hit.z >= 0.999) {
              reflCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
            } else {
              let probeCol = sampleProbe(reflDir, roughness);
              if (hit.w > 0.5 && hit.z > 0.0) {
                let hitCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
                reflCol = mix(probeCol, hitCol, hit.z);
              } else {
                reflCol = probeCol;
              }
            }`,
    `            if (hit.w > 0.5 && hit.z >= 0.999) {
              reflCol = vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb));
            } else {
              let probeCol = sampleProbe(reflDir, roughness);
              if (hit.w > 0.5 && hit.z > 0.0) {
                let hitCol = vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb));
                reflCol = mix(probeCol, hitCol, f16(hit.z));
              } else {
                reflCol = probeCol;
              }
            }`,
  );
  code = replaceExactOnce(
    code,
    `          let col = reflCol * scale;
          textureStore(rawOut, outPx, vec4<f32>(col, 1.0));
          if (col.x + col.y + col.z > 1e-5) {`,
    `          let col = reflCol * f16(scale);
          textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(col), 1.0));
          if (col.x + col.y + col.z > 1e-5h) {`,
  );
  return applySubgroups(applyFormat(code));
}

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
  readonly hasWaterSurface?: boolean;
}

/** Owns the Hi-Z pyramid, raw & temporally ping-ponged reflection targets, and compute pipelines. */
export class SsrEngine {
  readonly #device: GPUDevice;
  readonly #linSampler: GPUSampler;
  readonly #nearestSampler: GPUSampler;
  readonly #dummyWaterDepth: GPUTexture;
  readonly #dummyWaterDepthView: GPUTextureView;
  readonly #dummyRgba: GPUTexture;
  readonly #dummyRgbaView: GPUTextureView;
  readonly #dummyMotion: GPUTexture;
  readonly #dummyMotionView: GPUTextureView;
  readonly #hizInitLayout: GPUBindGroupLayout;
  readonly #hizInitPipe: GPUComputePipeline;
  readonly #classifyLayout: GPUBindGroupLayout;
  readonly #classifyPipe: GPUComputePipeline;
  readonly #ssrLayout: GPUBindGroupLayout;
  readonly #wetFormat: HdrRgbStorageFormat;
  readonly #wetLayout: GPUBindGroupLayout;
  readonly #tileReadLayout: GPUBindGroupLayout;
  readonly #ssrMod: GPUShaderModule;
  readonly #ssrPipeLayout: GPUPipelineLayout;
  readonly #wetMod: GPUShaderModule;
  readonly #wetPipeLayout: GPUPipelineLayout;
  readonly #ssrSpecPipes = new Map<number, GPUComputePipeline>();
  readonly #ssrSpecPending = new Set<number>();
  readonly #waterPipe: GPUComputePipeline;
  readonly #waterQuarterPipe: GPUComputePipeline;
  readonly #waterCheckerPipe: GPUComputePipeline;
  readonly #clearWaterPipe: GPUComputePipeline;
  readonly #opaquePipe: GPUComputePipeline;
  readonly #clearWetPipe: GPUComputePipeline;
  readonly #resolveLayout: GPUBindGroupLayout;
  readonly #resolvePipe: GPUComputePipeline;
  readonly #resolveQuarterPipe: GPUComputePipeline;
  readonly #resolveCheckerPipe: GPUComputePipeline;
  readonly #clearResolvePipe: GPUComputePipeline;
  readonly #compositeLayout: GPUBindGroupLayout;
  readonly #compositePipes = new Map<GPUTextureFormat, GPURenderPipeline>();
  readonly #compositeFullPipes = new Map<GPUTextureFormat, GPURenderPipeline>();
  readonly #compositeMod: GPUShaderModule;
  readonly #compositePipeLayout: GPUPipelineLayout;
  readonly #ssrParamsBuf: GPUBuffer;
  readonly #ssrParamsData = new Float32Array(SSR_PARAMS_FLOATS);
  readonly #ssrParamsU32 = new Uint32Array(this.#ssrParamsData.buffer);
  readonly #lastUploadedSsrU32 = new Uint32Array(SSR_PARAMS_FLOATS);
  readonly #resolveParamsBuf: GPUBuffer;
  readonly #resolveParamsU32 = new Uint32Array(8);
  readonly #resolveParamsF32 = new Float32Array(this.#resolveParamsU32.buffer);
  readonly #lastUploadedResolveU32 = new Uint32Array(8);
  #hasUploadedSsrParams = false;
  #hasUploadedResolveParams = false;
  #lastUploadedBytes = 0;
  #usingF16 = false;
  #usingSubgroupClassify = false;
  #usingSubgroupSsr = false;
  readonly #wetFlagBuf: GPUBuffer;
  readonly #wetFlagStaging: GPUBuffer;
  readonly #indirectBuf: GPUBuffer;
  readonly #indirectInitBuf: GPUBuffer;
  readonly #indirectResetU32 = new Uint32Array(INDIRECT_SLOTS * 4);
  readonly #compAttachment: GPURenderPassColorAttachment;
  readonly #compPassDesc: GPURenderPassDescriptor;

  #sceneW = 0;
  #sceneH = 0;
  #reflW = 0;
  #reflH = 0;
  #wetW = 0;
  #wetH = 0;
  #tilesX = 0;
  #tilesY = 0;
  #hizW = 0;
  #hizH = 0;
  #hizTex: GPUTexture | null = null;
  #hizView: GPUTextureView | null = null;
  #hizUniform: GPUBuffer | null = null;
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

  #tileStateBuf: GPUBuffer | null = null;
  #waterTilesBuf: GPUBuffer | null = null;
  #clearWaterTilesBuf: GPUBuffer | null = null;
  #wetTilesBuf: GPUBuffer | null = null;
  #clearWetTilesBuf: GPUBuffer | null = null;
  #tileReadBg: GPUBindGroup | null = null;
  #classifyBg: GPUBindGroup | null = null;
  #boundClassifyRefs: [unknown, unknown] = [null, null];

  #waterBg: GPUBindGroup | null = null;
  #opaqueBg: GPUBindGroup | null = null;
  #resolveBgs: [GPUBindGroup, GPUBindGroup] | null = null;
  #boundMotion: GPUTextureView | null = null;
  #boundResolveWs: GPUTextureView | null = null;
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
  #ssrHizEnabled = false;
  #ssrTemporal = true;
  #ssrProbeOnly = false;
  #ssrUseWaterDepth = false;
  #runResolve = false;
  #runQuarterTrace = false;
  #runCheckerTrace = false;
  #runWetOpaque = false;
  #wetClassifyRan = false;
  #waterActive = true;
  #waterDirty = true;
  #sameRes = false;
  #destroyed = false;

  constructor(device: GPUDevice) {
    this.#device = device;
    const stageVertex = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
    const stageFragment = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
    const stageCompute = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;
    const bufMapRead =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.MAP_READ ?? 0x01) : 0x01;
    const bufCopySrc =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.COPY_SRC ?? 0x04) : 0x04;
    const bufCopyDst =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.COPY_DST ?? 0x08) : 0x08;
    const bufUniform =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.UNIFORM ?? 0x40) : 0x40;
    const bufStorage =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.STORAGE ?? 0x80) : 0x80;
    const bufIndirect =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.INDIRECT ?? 0x100) : 0x100;
    const texCopyDst = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
    const texBinding =
      typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
    let dummyWaterDepth: GPUTexture | null = null;
    let dummyRgba: GPUTexture | null = null;
    let dummyMotion: GPUTexture | null = null;
    let ssrParamsBuf: GPUBuffer | null = null;
    let resolveParamsBuf: GPUBuffer | null = null;
    let wetFlagBuf: GPUBuffer | null = null;
    let wetFlagStaging: GPUBuffer | null = null;
    let indirectBuf: GPUBuffer | null = null;
    let indirectInitBuf: GPUBuffer | null = null;
    try {
      this.#linSampler = device.createSampler({
        label: 'reflections.linear',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      this.#nearestSampler = device.createSampler({
        label: 'reflections.nearest',
        magFilter: 'nearest',
        minFilter: 'nearest',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      dummyWaterDepth = device.createTexture({
        label: 'reflections.dummyWaterDepth',
        size: { width: 1, height: 1 },
        format: RENDER_TARGETS.waterDepth.format,
        usage: texBinding | texCopyDst,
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
        usage: texBinding,
      });
      this.#dummyRgba = dummyRgba;
      this.#dummyRgbaView = dummyRgba.createView();
      dummyMotion = device.createTexture({
        label: 'reflections.dummyMotion',
        size: { width: 1, height: 1 },
        format: 'rgba16float',
        usage: texBinding,
      });
      this.#dummyMotion = dummyMotion;
      this.#dummyMotionView = dummyMotion.createView();

      ssrParamsBuf = device.createBuffer({
        label: 'reflections.ssr.params',
        size: SSR_PARAMS_BYTES,
        usage: bufUniform | bufCopyDst,
      });
      this.#ssrParamsBuf = ssrParamsBuf;
      resolveParamsBuf = device.createBuffer({
        label: 'reflections.resolve.params',
        size: RESOLVE_PARAMS_BYTES,
        usage: bufUniform | bufCopyDst,
      });
      this.#resolveParamsBuf = resolveParamsBuf;
      wetFlagBuf = device.createBuffer({
        label: 'reflections.wetFlag',
        size: 4,
        usage: bufStorage | bufCopySrc | bufCopyDst,
      });
      this.#wetFlagBuf = wetFlagBuf;
      wetFlagStaging = device.createBuffer({
        label: 'reflections.wetFlag.staging',
        size: 4,
        usage: bufMapRead | bufCopyDst,
      });
      this.#wetFlagStaging = wetFlagStaging;
      indirectBuf = device.createBuffer({
        label: 'reflections.indirect',
        size: INDIRECT_BYTES,
        usage: bufStorage | bufIndirect | bufCopyDst,
      });
      this.#indirectBuf = indirectBuf;
      indirectInitBuf = device.createBuffer({
        label: 'reflections.indirect.init',
        size: INDIRECT_BYTES,
        usage: bufCopySrc | bufCopyDst,
      });
      this.#indirectInitBuf = indirectInitBuf;

      const hizMod = device.createShaderModule({ label: 'reflections.hiz', code: HIZ_WGSL });
      this.#hizInitLayout = device.createBindGroupLayout({
        label: 'reflections.hiz.init',
        entries: [
          { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
          { binding: 1, visibility: stageCompute, texture: { sampleType: 'depth' } },
          {
            binding: 2,
            visibility: stageCompute,
            storageTexture: { access: 'write-only', format: 'r32float' },
          },
          {
            binding: 3,
            visibility: stageCompute,
            sampler: { type: 'non-filtering' },
          },
        ],
      });
      this.#hizInitPipe = device.createComputePipeline({
        label: 'reflections.hiz.init',
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#hizInitLayout] }),
        compute: { module: hizMod, entryPoint: 'csHiZQuarter' },
      });

      this.#classifyLayout = device.createBindGroupLayout({
        label: 'reflections.classify',
        entries: [
          { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
          { binding: 1, visibility: stageCompute, texture: { sampleType: 'float' } },
          { binding: 2, visibility: stageCompute, texture: { sampleType: 'float' } },
          { binding: 3, visibility: stageCompute, buffer: { type: 'storage' } },
          { binding: 4, visibility: stageCompute, buffer: { type: 'storage' } },
          { binding: 5, visibility: stageCompute, buffer: { type: 'storage' } },
          { binding: 6, visibility: stageCompute, buffer: { type: 'storage' } },
          { binding: 7, visibility: stageCompute, buffer: { type: 'storage' } },
          { binding: 8, visibility: stageCompute, buffer: { type: 'storage' } },
          {
            binding: 9,
            visibility: stageCompute,
            sampler: { type: 'non-filtering' },
          },
        ],
      });
      const classifyPipeLayout = device.createPipelineLayout({
        bindGroupLayouts: [this.#classifyLayout],
      });
      const buildClassifyPipe = (useSubgroups: boolean): GPUComputePipeline => {
        const mod = device.createShaderModule({
          label: useSubgroups ? 'reflections.classify.subgroups' : 'reflections.classify',
          code: useSubgroups ? SSR_CLASSIFY_SUBGROUP_WGSL : SSR_CLASSIFY_WGSL,
        });
        return device.createComputePipeline({
          label: useSubgroups ? 'reflections.classify.subgroups' : 'reflections.classify',
          layout: classifyPipeLayout,
          compute: { module: mod, entryPoint: 'csClassifyTiles' },
        });
      };
      const wantsSubgroupClassify = deviceSupportsSubgroup32(device);
      if (wantsSubgroupClassify) {
        try {
          this.#classifyPipe = buildClassifyPipe(true);
          this.#usingSubgroupClassify = true;
        } catch {
          this.#classifyPipe = buildClassifyPipe(false);
          this.#usingSubgroupClassify = false;
        }
      } else {
        this.#classifyPipe = buildClassifyPipe(false);
        this.#usingSubgroupClassify = false;
      }

      const ssrLayoutEntries = (format: GPUTextureFormat): GPUBindGroupLayoutEntry[] => [
        { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
        { binding: 1, visibility: stageCompute, buffer: { type: 'uniform' } },
        { binding: 2, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 3, visibility: stageCompute, texture: { sampleType: 'depth' } },
        {
          binding: 4,
          visibility: stageCompute,
          texture: { sampleType: 'unfilterable-float' },
        },
        { binding: 5, visibility: stageCompute, texture: { sampleType: 'float' } },
        {
          binding: 6,
          visibility: stageCompute,
          texture: { sampleType: 'unfilterable-float' },
        },
        { binding: 7, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 8, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 9, visibility: stageCompute, sampler: { type: 'filtering' } },
        { binding: 10, visibility: stageCompute, sampler: { type: 'filtering' } },
        {
          binding: 11,
          visibility: stageCompute,
          storageTexture: { access: 'write-only', format },
        },
        { binding: 12, visibility: stageCompute, buffer: { type: 'storage' } },
      ];
      this.#ssrLayout = device.createBindGroupLayout({
        label: 'reflections.ssr',
        entries: ssrLayoutEntries(REFLECTION_FORMAT),
      });
      this.#tileReadLayout = device.createBindGroupLayout({
        label: 'reflections.tileRead',
        entries: [
          { binding: 0, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
          { binding: 1, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
          { binding: 3, visibility: stageCompute, buffer: { type: 'read-only-storage' } },
        ],
      });
      const ssrPipeLayout = device.createPipelineLayout({
        label: 'reflections.ssr',
        bindGroupLayouts: [this.#ssrLayout, this.#tileReadLayout],
      });
      this.#ssrPipeLayout = ssrPipeLayout;

      const buildSsrPipelines = (useF16: boolean, useSubgroups: boolean) => {
        const mod = device.createShaderModule({
          label: 'reflections.ssr',
          code: buildSsrWgsl(useF16, 'rgba16float', useSubgroups),
        });
        const waterPipe = device.createComputePipeline({
          label: 'reflections.water',
          layout: ssrPipeLayout,
          compute: {
            module: mod,
            entryPoint: 'csWaterSsr',
            constants: { SSR_SAME_RES: 1 },
          },
        });
        const waterQuarterPipe = device.createComputePipeline({
          label: 'reflections.waterQuarter',
          layout: ssrPipeLayout,
          compute: {
            module: mod,
            entryPoint: 'csWaterSsrQuarter',
            constants: { SSR_SAME_RES: 0 },
          },
        });
        const waterCheckerPipe = device.createComputePipeline({
          label: 'reflections.waterChecker',
          layout: ssrPipeLayout,
          compute: {
            module: mod,
            entryPoint: 'csWaterSsrChecker',
            constants: { SSR_SAME_RES: 1 },
          },
        });
        const clearWaterPipe = device.createComputePipeline({
          label: 'reflections.clearWater',
          layout: ssrPipeLayout,
          compute: { module: mod, entryPoint: 'csClearWaterTiles' },
        });
        return {
          mod,
          waterPipe,
          waterQuarterPipe,
          waterCheckerPipe,
          clearWaterPipe,
        };
      };

      const hasShaderF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const wantsSubgroupSsr = wantsSubgroupClassify;
      let usingF16 = hasShaderF16;
      let usingSubgroupSsr = wantsSubgroupSsr;
      let built: ReturnType<typeof buildSsrPipelines>;
      if (hasShaderF16 && wantsSubgroupSsr) {
        try {
          built = buildSsrPipelines(true, true);
        } catch {
          try {
            usingSubgroupSsr = false;
            built = buildSsrPipelines(true, false);
          } catch {
            usingF16 = false;
            usingSubgroupSsr = false;
            built = buildSsrPipelines(false, false);
          }
        }
      } else if (hasShaderF16) {
        try {
          built = buildSsrPipelines(true, false);
        } catch {
          usingF16 = false;
          built = buildSsrPipelines(false, false);
        }
      } else if (wantsSubgroupSsr) {
        try {
          built = buildSsrPipelines(false, true);
        } catch {
          usingSubgroupSsr = false;
          built = buildSsrPipelines(false, false);
        }
      } else {
        built = buildSsrPipelines(false, false);
      }
      this.#usingF16 = usingF16;
      this.#usingSubgroupSsr = usingSubgroupSsr;
      this.#ssrMod = built.mod;
      this.#waterPipe = built.waterPipe;
      this.#waterQuarterPipe = built.waterQuarterPipe;
      this.#waterCheckerPipe = built.waterCheckerPipe;
      this.#ssrSpecPipes.set((0 << 6) | 1, this.#waterPipe);
      this.#ssrSpecPipes.set((1 << 6) | 0, this.#waterQuarterPipe);
      this.#ssrSpecPipes.set((2 << 6) | 1, this.#waterCheckerPipe);
      this.#clearWaterPipe = built.clearWaterPipe;

      const buildWetPipelines = (
        fmt: HdrRgbStorageFormat,
        wetLayout: GPUBindGroupLayout,
        wetPipeLayout: GPUPipelineLayout,
        wetMod: GPUShaderModule,
      ) => ({
        wetFormat: fmt,
        wetLayout,
        wetPipeLayout,
        wetMod,
        opaquePipe: device.createComputePipeline({
          label: 'reflections.wetOpaque',
          layout: wetPipeLayout,
          compute: { module: wetMod, entryPoint: 'csWetOpaqueSsr' },
        }),
        clearWetPipe: device.createComputePipeline({
          label: 'reflections.clearWet',
          layout: wetPipeLayout,
          compute: { module: wetMod, entryPoint: 'csClearWetTiles' },
        }),
      });

      const preferredWetFormat = selectHdrRgbStorageFormat(device);
      let builtWet: ReturnType<typeof buildWetPipelines>;
      if (preferredWetFormat === 'rg11b10ufloat') {
        try {
          const wetLayout = device.createBindGroupLayout({
            label: 'reflections.wetOpaque',
            entries: ssrLayoutEntries('rg11b10ufloat'),
          });
          const wetPipeLayout = device.createPipelineLayout({
            label: 'reflections.wetOpaque',
            bindGroupLayouts: [wetLayout, this.#tileReadLayout],
          });
          const wetMod = device.createShaderModule({
            label: 'reflections.wetOpaque',
            code: buildSsrWgsl(usingF16, 'rg11b10ufloat', usingSubgroupSsr),
          });
          builtWet = buildWetPipelines('rg11b10ufloat', wetLayout, wetPipeLayout, wetMod);
        } catch {
          builtWet = buildWetPipelines('rgba16float', this.#ssrLayout, ssrPipeLayout, this.#ssrMod);
        }
      } else {
        builtWet = buildWetPipelines('rgba16float', this.#ssrLayout, ssrPipeLayout, this.#ssrMod);
      }
      this.#wetFormat = builtWet.wetFormat;
      this.#wetLayout = builtWet.wetLayout;
      this.#wetPipeLayout = builtWet.wetPipeLayout;
      this.#wetMod = builtWet.wetMod;
      this.#opaquePipe = builtWet.opaquePipe;
      this.#ssrSpecPipes.set(3 << 6, this.#opaquePipe);
      this.#clearWetPipe = builtWet.clearWetPipe;

      this.#resolveLayout = device.createBindGroupLayout({
        label: 'reflections.resolve',
        entries: [
          { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
          { binding: 1, visibility: stageCompute, texture: { sampleType: 'float' } },
          { binding: 2, visibility: stageCompute, texture: { sampleType: 'float' } },
          { binding: 3, visibility: stageCompute, texture: { sampleType: 'float' } },
          { binding: 4, visibility: stageCompute, sampler: { type: 'filtering' } },
          {
            binding: 5,
            visibility: stageCompute,
            storageTexture: { access: 'write-only', format: REFLECTION_FORMAT },
          },
          { binding: 6, visibility: stageCompute, texture: { sampleType: 'float' } },
          {
            binding: 7,
            visibility: stageCompute,
            sampler: { type: 'non-filtering' },
          },
        ],
      });
      const resolvePipeLayout = device.createPipelineLayout({
        label: 'reflections.resolve',
        bindGroupLayouts: [this.#resolveLayout, this.#tileReadLayout],
      });
      const buildResolvePipelines = (useF16: boolean) => {
        const resolveMod = device.createShaderModule({
          label: 'reflections.resolve',
          code: buildSsrResolveWgsl(useF16),
        });
        const resolvePipe = device.createComputePipeline({
          label: 'reflections.resolve',
          layout: resolvePipeLayout,
          compute: { module: resolveMod, entryPoint: 'csResolve' },
        });
        const resolveQuarterPipe = device.createComputePipeline({
          label: 'reflections.resolveQuarter',
          layout: resolvePipeLayout,
          compute: { module: resolveMod, entryPoint: 'csResolveQuarter' },
        });
        const resolveCheckerPipe = device.createComputePipeline({
          label: 'reflections.resolveChecker',
          layout: resolvePipeLayout,
          compute: { module: resolveMod, entryPoint: 'csResolveChecker' },
        });
        const clearResolvePipe = device.createComputePipeline({
          label: 'reflections.clearResolve',
          layout: resolvePipeLayout,
          compute: { module: resolveMod, entryPoint: 'csClearResolveTiles' },
        });
        return { resolvePipe, resolveQuarterPipe, resolveCheckerPipe, clearResolvePipe };
      };
      let builtResolve: ReturnType<typeof buildResolvePipelines>;
      if (usingF16) {
        try {
          builtResolve = buildResolvePipelines(true);
        } catch {
          builtResolve = buildResolvePipelines(false);
        }
      } else {
        builtResolve = buildResolvePipelines(false);
      }
      this.#resolvePipe = builtResolve.resolvePipe;
      this.#resolveQuarterPipe = builtResolve.resolveQuarterPipe;
      this.#resolveCheckerPipe = builtResolve.resolveCheckerPipe;
      this.#clearResolvePipe = builtResolve.clearResolvePipe;

      this.#compositeMod = device.createShaderModule({
        label: 'reflections.composite',
        code: OPAQUE_COMPOSITE_WGSL,
      });
      this.#compositeLayout = device.createBindGroupLayout({
        label: 'reflections.composite',
        entries: [
          { binding: 0, visibility: stageFragment, texture: { sampleType: 'float' } },
          { binding: 1, visibility: stageFragment, sampler: { type: 'filtering' } },
          { binding: 2, visibility: stageVertex, buffer: { type: 'uniform' } },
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
      indirectInitBuf?.destroy();
      indirectBuf?.destroy();
      wetFlagStaging?.destroy();
      wetFlagBuf?.destroy();
      resolveParamsBuf?.destroy();
      ssrParamsBuf?.destroy();
      dummyMotion?.destroy();
      dummyRgba?.destroy();
      dummyWaterDepth?.destroy();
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

  /** Storage/sampled format of `reflections.wetOpaque` (`rg11b10ufloat` on tier-1 GPUs). */
  get wetOpaqueFormat(): HdrRgbStorageFormat {
    return this.#wetFormat;
  }

  get retiredTextureCount(): number {
    return this.#retiredTextures.length;
  }

  get wetDrySkipped(): boolean {
    return this.#wetDryStreak >= 2;
  }

  resetHistory(): void {
    this.#historyValid = false;
    this.#waterDirty = true;
    this.#wetDryStreak = 0;
    this.#wetGen++;
  }

  /**
   * True on steady-state dry hero frames (`hasWaterSurface === false`, water already cleared,
   * wet surface inactive on non-polling frames) where classify + compute + wetComposite can all
   * be skipped cleanly with zero visual change.
   */
  canSkipDryFrame(
    hasWaterSurface: boolean,
    sceneWidth: number,
    sceneHeight: number,
    quality: Quality,
    enableWetOpaque: boolean,
    normalRoughnessView: GPUTextureView | null,
    resetHistory: boolean,
    frameIndex: number,
  ): boolean {
    if (this.#destroyed || hasWaterSurface || this.#waterDirty || resetHistory) return false;
    const tier = ssrConfigForQuality(quality);
    const runWet = tier.ssrOpaque && enableWetOpaque && normalRoughnessView !== null;
    if (!runWet) return true;
    const sceneW = Number.isFinite(sceneWidth) && sceneWidth >= 1 ? Math.floor(sceneWidth) : 1;
    const sceneH = Number.isFinite(sceneHeight) && sceneHeight >= 1 ? Math.floor(sceneHeight) : 1;
    if (
      this.#sceneW !== sceneW ||
      this.#sceneH !== sceneH ||
      !this.#rawTex ||
      !this.#prevWetEnabled ||
      normalRoughnessView !== this.#boundNrView ||
      this.#wetDryStreak < 2
    ) {
      return false;
    }
    const safeFrameIdx = Number.isFinite(frameIndex) ? Math.floor(frameIndex) : 0;
    return (safeFrameIdx & 7) !== 0;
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

    const hizW = Math.max(1, Math.ceil(sceneW / 4));
    const hizH = Math.max(1, Math.ceil(sceneH / 4));
    const wetW = renderTargetExtent(sceneW, 0.5);
    const wetH = renderTargetExtent(sceneH, 0.5);
    const tilesX = Math.max(1, Math.ceil(reflW / TILE_PX));
    const tilesY = Math.max(1, Math.ceil(reflH / TILE_PX));
    const numTiles = Math.max(1, tilesX * tilesY);
    const tileBufBytes = numTiles * 4;
    const storageUsage =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.STORAGE ?? 0x80) : 0x80;
    const vertexUsage =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.VERTEX ?? 0x20) : 0x20;
    const uniformUsage =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.UNIFORM ?? 0x40) : 0x40;
    const copyDstUsage =
      typeof GPUBufferUsage !== 'undefined' ? (GPUBufferUsage.COPY_DST ?? 0x08) : 0x08;
    const texBindingStorage =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
        : 0x04 | 0x08;
    const reflUsage =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.STORAGE_BINDING |
          GPUTextureUsage.COPY_SRC
        : 0x04 | 0x08 | 0x01;

    let nextHizTex: GPUTexture | null = null;
    let nextHizUniform: GPUBuffer | null = null;
    let nextRawTex: GPUTexture | null = null;
    let nextH0: GPUTexture | null = null;
    let nextH1: GPUTexture | null = null;
    let nextWetTex: GPUTexture | null = null;
    let nextTileStateBuf: GPUBuffer | null = null;
    let nextWaterTilesBuf: GPUBuffer | null = null;
    let nextClearWaterTilesBuf: GPUBuffer | null = null;
    let nextWetTilesBuf: GPUBuffer | null = null;
    let nextClearWetTilesBuf: GPUBuffer | null = null;

    let nextHizView: GPUTextureView;
    let nextRawView: GPUTextureView;
    let nextH0View: GPUTextureView;
    let nextH1View: GPUTextureView;
    let nextWetView: GPUTextureView;
    let nextWetCompositeBg: GPUBindGroup;
    let nextTileReadBg: GPUBindGroup;

    try {
      nextHizTex = this.#device.createTexture({
        label: 'reflections.hiz',
        size: { width: hizW, height: hizH },
        mipLevelCount: 1,
        format: 'r32float',
        usage: texBindingStorage,
      });
      nextHizView = nextHizTex.createView();
      nextHizUniform = this.#device.createBuffer({
        label: 'reflections.hiz.u0',
        size: 16,
        usage: uniformUsage | copyDstUsage,
      });
      const dimScratch = new Uint32Array([sceneW, sceneH, hizW, hizH]);
      this.#device.queue.writeBuffer(nextHizUniform, 0, dimScratch);

      nextRawTex = this.#device.createTexture({
        label: 'reflections.raw',
        size: { width: reflW, height: reflH },
        format: REFLECTION_FORMAT,
        usage: reflUsage,
      });
      nextRawView = nextRawTex.createView();
      nextH0 = this.#device.createTexture({
        label: 'reflections.history0',
        size: { width: reflW, height: reflH },
        format: REFLECTION_FORMAT,
        usage: reflUsage,
      });
      nextH1 = this.#device.createTexture({
        label: 'reflections.history1',
        size: { width: reflW, height: reflH },
        format: REFLECTION_FORMAT,
        usage: reflUsage,
      });
      nextH0View = nextH0.createView();
      nextH1View = nextH1.createView();

      nextWetTex = this.#device.createTexture({
        label: 'reflections.wetOpaque',
        size: { width: wetW, height: wetH },
        format: this.#wetFormat,
        usage: texBindingStorage,
      });
      nextWetView = nextWetTex.createView();
      nextWetCompositeBg = this.#device.createBindGroup({
        label: 'reflections.wetComposite',
        layout: this.#compositeLayout,
        entries: [
          { binding: 0, resource: nextWetView },
          { binding: 1, resource: this.#linSampler },
          { binding: 2, resource: { buffer: this.#ssrParamsBuf } },
        ],
      });

      nextTileStateBuf = this.#device.createBuffer({
        label: 'reflections.tileState',
        size: tileBufBytes,
        usage: storageUsage | copyDstUsage,
      });
      nextWaterTilesBuf = this.#device.createBuffer({
        label: 'reflections.waterTiles',
        size: tileBufBytes,
        usage: storageUsage,
      });
      nextClearWaterTilesBuf = this.#device.createBuffer({
        label: 'reflections.clearWaterTiles',
        size: tileBufBytes,
        usage: storageUsage,
      });
      nextWetTilesBuf = this.#device.createBuffer({
        label: 'reflections.wetTiles',
        size: tileBufBytes,
        usage: storageUsage | vertexUsage,
      });
      nextClearWetTilesBuf = this.#device.createBuffer({
        label: 'reflections.clearWetTiles',
        size: tileBufBytes,
        usage: storageUsage,
      });
      nextTileReadBg = this.#device.createBindGroup({
        label: 'reflections.tileRead',
        layout: this.#tileReadLayout,
        entries: [
          { binding: 0, resource: { buffer: nextWaterTilesBuf } },
          { binding: 1, resource: { buffer: nextClearWaterTilesBuf } },
          { binding: 2, resource: { buffer: nextWetTilesBuf } },
          { binding: 3, resource: { buffer: nextClearWetTilesBuf } },
        ],
      });
    } catch (err) {
      nextHizTex?.destroy();
      nextHizUniform?.destroy();
      nextRawTex?.destroy();
      nextH0?.destroy();
      nextH1?.destroy();
      nextWetTex?.destroy();
      nextTileStateBuf?.destroy();
      nextWaterTilesBuf?.destroy();
      nextClearWaterTilesBuf?.destroy();
      nextWetTilesBuf?.destroy();
      nextClearWetTilesBuf?.destroy();
      throw err;
    }

    this.#releaseTargets(true);
    this.#sceneW = sceneW;
    this.#sceneH = sceneH;
    this.#reflW = reflW;
    this.#reflH = reflH;
    this.#wetW = wetW;
    this.#wetH = wetH;
    this.#tilesX = tilesX;
    this.#tilesY = tilesY;
    this.#hizW = hizW;
    this.#hizH = hizH;
    this.#historyValid = false;
    this.#waterDirty = true;
    this.#wetDryStreak = 0;
    this.#wetGen++;

    this.#hizTex = nextHizTex;
    this.#hizView = nextHizView;
    this.#hizUniform = nextHizUniform;
    this.#rawTex = nextRawTex;
    this.#rawView = nextRawView;
    this.#histTex = [nextH0, nextH1];
    this.#histViews = [nextH0View, nextH1View];
    this.#wetTex = nextWetTex;
    this.#wetView = nextWetView;
    this.#wetCompositeBg = nextWetCompositeBg;
    this.#tileStateBuf = nextTileStateBuf;
    this.#waterTilesBuf = nextWaterTilesBuf;
    this.#clearWaterTilesBuf = nextClearWaterTilesBuf;
    this.#wetTilesBuf = nextWetTilesBuf;
    this.#clearWetTilesBuf = nextClearWetTilesBuf;
    this.#tileReadBg = nextTileReadBg;

    const r = this.#indirectResetU32;
    r.fill(0);
    r[1] = Math.ceil(hizH / WG_SIZE);
    r[2] = 1;
    for (let s = 1; s < 6; s++) {
      r[s * 4 + 1] = 1;
      r[s * 4 + 2] = 1;
    }
    r[24] = 6; // drawIndirect vertexCount per active wet tile quad
    this.#device.queue.writeBuffer(this.#indirectInitBuf, 0, r);
  }

  /** True when the active SSR compute shader compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Telemetry mirror of `usingF16` (`false` after `destroy()` or on `f16 -> f32` fallback). */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  /** True when `csClassifyTiles` uses the zero-barrier SIMD32+ subgroup reduction pipeline (#4798). */
  get usingSubgroupClassify(): boolean {
    return this.#usingSubgroupClassify;
  }

  /** True when `csWetOpaqueSsr` uses SIMD32 subgroup-coalesced `wetFlag` atomics (`enable subgroups;`). */
  get usingSubgroupSsr(): boolean {
    return this.#usingSubgroupSsr;
  }

  /** Total uniform bytes uploaded by the most recent `prepare()` call (`0` when bit-identical). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** Destroys resize-retired targets from prior submitted encoders without running SSR. */
  drainRetired(): void {
    if (this.#destroyed) return;
    this.#drainRetired();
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

    const safeTemporalAlpha = finiteOr(opts.temporalAlpha, 0);
    const temporalWanted = opts.motionView !== null && safeTemporalAlpha > 0.001;
    this.#runResolve = temporalWanted;
    const alpha = this.#historyValid && temporalWanted ? clamp(safeTemporalAlpha, 0, 0.95) : 0;
    const quarterTrace = temporalWanted && !opts.probeOnly && reflW >= QUARTER_TRACE_MIN_WIDTH;
    this.#runQuarterTrace = quarterTrace;
    this.#runCheckerTrace = quarterTrace && reflW >= CHECKER_TRACE_MIN_WIDTH;

    // Quarter Hi-Z mip is 1/16th of full-res depthTex; with 8-wide exact-order parallel hizMip1
    // prefetch in traceSsr, keeping Hi-Z enabled on temporal frames as well cuts total GPU time
    // (including csHiZQuarter) by ~41-52% on Apple Metal 3 (#736).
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

    const safeFrameIdx = Number.isFinite(opts.frameIndex) ? Math.floor(opts.frameIndex) : 0;
    const wetClassify = this.#runWetOpaque && (this.#wetDryStreak < 2 || (safeFrameIdx & 7) === 0);
    this.#wetClassifyRan = wetClassify;
    const waterActive = opts.hasWaterSurface !== false;
    this.#waterActive = waterActive;
    if (waterActive) {
      this.#waterDirty = true;
    }
    const wetOnlyClassify = !waterActive && !this.#waterDirty && wetClassify;
    this.#sameRes = reflW === sceneW && reflH === sceneH;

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
    p[19] = safeFrameIdx & 63;
    p[20] = this.#hizW;
    p[21] = this.#hizH;
    p[22] = PROBE_MIPS - 1;
    p[23] = this.#runHiZ && (waterActive || this.#waterDirty) ? 1 : 0;
    p[24] = this.#tilesX;
    p[25] = this.#tilesY;
    p[26] = quarterTrace ? 1 : 0;
    p[27] = wetOnlyClassify ? 2 : wetClassify ? 1 : 0;
    p[28] = this.#wetW;
    p[29] = this.#wetH;
    p[30] = 1 / this.#wetW;
    p[31] = 1 / this.#wetH;
    this.#ssrUseWaterDepth = p[16] > 0.5;
    this.#ssrProbeOnly = p[17] > 0.5;
    this.#ssrTemporal = p[18] > 0.01;
    this.#ssrHizEnabled = p[23] > 0.5;
    let uploadedBytes = 0;
    const ssrU32 = this.#ssrParamsU32;
    const prevSsrU32 = this.#lastUploadedSsrU32;
    let ssrChanged = !this.#hasUploadedSsrParams;
    if (!ssrChanged) {
      for (let i = 0; i < ssrU32.length; i++) {
        if (ssrU32[i] !== prevSsrU32[i]) {
          ssrChanged = true;
          break;
        }
      }
    }
    if (ssrChanged) {
      prevSsrU32.set(ssrU32);
      this.#hasUploadedSsrParams = true;
      uploadedBytes += SSR_PARAMS_BYTES;
      this.#device.queue.writeBuffer(
        this.#ssrParamsBuf,
        0,
        p.buffer,
        p.byteOffset,
        SSR_PARAMS_BYTES,
      );
    }

    this.#resolveParamsU32[0] = reflW;
    this.#resolveParamsU32[1] = reflH;
    this.#resolveParamsF32[2] = alpha;
    this.#resolveParamsF32[3] = this.#runCheckerTrace
      ? 2 + ((safeFrameIdx >> 2) & 1)
      : quarterTrace
        ? 1
        : 0;
    this.#resolveParamsU32[4] = sceneW;
    this.#resolveParamsU32[5] = sceneH;
    this.#resolveParamsF32[6] = 1 / reflW;
    this.#resolveParamsF32[7] = 1 / reflH;
    const resU32 = this.#resolveParamsU32;
    const prevResU32 = this.#lastUploadedResolveU32;
    let resChanged = !this.#hasUploadedResolveParams;
    if (!resChanged) {
      for (let i = 0; i < resU32.length; i++) {
        if (resU32[i] !== prevResU32[i]) {
          resChanged = true;
          break;
        }
      }
    }
    if (resChanged) {
      prevResU32.set(resU32);
      this.#hasUploadedResolveParams = true;
      uploadedBytes += RESOLVE_PARAMS_BYTES;
      this.#device.queue.writeBuffer(this.#resolveParamsBuf, 0, this.#resolveParamsU32);
    }
    this.#lastUploadedBytes = uploadedBytes;

    if (this.#hizBoundDepth !== opts.depthView && this.#hizUniform && this.#hizView) {
      this.#hizInitBg = this.#device.createBindGroup({
        label: 'reflections.hiz.init.bg',
        layout: this.#hizInitLayout,
        entries: [
          { binding: 0, resource: { buffer: this.#hizUniform } },
          { binding: 1, resource: opts.depthView },
          { binding: 2, resource: this.#hizView },
          { binding: 3, resource: this.#nearestSampler },
        ],
      });
      this.#hizBoundDepth = opts.depthView;
    }

    const wdView = opts.waterDepthView ?? this.#dummyWaterDepthView;
    const nrView = opts.normalRoughnessView ?? this.#dummyRgbaView;
    const hizReadView = this.#hizView as GPUTextureView;

    if (
      !this.#classifyBg ||
      this.#boundClassifyRefs[0] !== opts.waterSurfaceView ||
      this.#boundClassifyRefs[1] !== nrView
    ) {
      this.#classifyBg = this.#device.createBindGroup({
        label: 'reflections.classify.bg',
        layout: this.#classifyLayout,
        entries: [
          { binding: 0, resource: { buffer: this.#ssrParamsBuf } },
          { binding: 1, resource: opts.waterSurfaceView },
          { binding: 2, resource: nrView },
          { binding: 3, resource: { buffer: this.#indirectBuf } },
          { binding: 4, resource: { buffer: this.#tileStateBuf as GPUBuffer } },
          { binding: 5, resource: { buffer: this.#waterTilesBuf as GPUBuffer } },
          { binding: 6, resource: { buffer: this.#clearWaterTilesBuf as GPUBuffer } },
          { binding: 7, resource: { buffer: this.#wetTilesBuf as GPUBuffer } },
          { binding: 8, resource: { buffer: this.#clearWetTilesBuf as GPUBuffer } },
          { binding: 9, resource: this.#nearestSampler },
        ],
      });
      this.#boundClassifyRefs[0] = opts.waterSurfaceView;
      this.#boundClassifyRefs[1] = nrView;
    }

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
      const makeBg = (label: string, dst: GPUTextureView, layout: GPUBindGroupLayout) =>
        this.#device.createBindGroup({
          label,
          layout,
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
      this.#waterBg = makeBg(
        'reflections.water.bg',
        this.#rawView as GPUTextureView,
        this.#ssrLayout,
      );
      this.#opaqueBg = makeBg(
        'reflections.wetOpaque.bg',
        this.#wetView as GPUTextureView,
        this.#wetLayout,
      );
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
    if (
      !this.#resolveBgs ||
      this.#boundMotion !== motionView ||
      this.#boundResolveWs !== opts.waterSurfaceView
    ) {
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
            { binding: 6, resource: opts.waterSurfaceView },
            { binding: 7, resource: this.#nearestSampler },
          ],
        });
      this.#resolveBgs = [makeResolveBg(hv1, hv0, 0), makeResolveBg(hv0, hv1, 1)];
      this.#boundMotion = motionView;
      this.#boundResolveWs = opts.waterSurfaceView;
    }
    this.#historyValid = temporalWanted;
  }

  /** Resets indirect counters and `wetFlag` before Pass 1 classify runs. */
  clearWetFlag(encoder: GPUCommandEncoder): void {
    if (this.#destroyed) return;
    if (typeof encoder.copyBufferToBuffer === 'function') {
      encoder.copyBufferToBuffer(this.#indirectInitBuf, 0, this.#indirectBuf, 0, INDIRECT_BYTES);
    }
    if (!this.#wetClassifyRan) return;
    if (typeof encoder.clearBuffer === 'function') {
      encoder.clearBuffer(this.#wetFlagBuf, 0, 4);
    } else {
      this.#device.queue.writeBuffer(this.#wetFlagBuf, 0, WET_FLAG_ZERO);
    }
  }

  /** Starts a non-blocking GPU->CPU readback of `wetFlag` after `encodeIntoPass`. */
  readbackWetFlag(encoder: GPUCommandEncoder): void {
    if (this.#destroyed || !this.#wetClassifyRan || this.#wetReadPending) return;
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

  /** Classifies active 16x16 water & wet-opaque tiles into indirect dispatch lists (Pass 1). */
  encodeClassifyIntoPass(pass: GPUComputePassEncoder): void {
    if (this.#destroyed || !this.#classifyBg) return;
    pass.setPipeline(this.#classifyPipe);
    pass.setBindGroup(0, this.#classifyBg);
    const wgX = this.#usingSubgroupClassify ? Math.ceil(this.#tilesX / 2) : this.#tilesX;
    pass.dispatchWorkgroups(wgX, this.#tilesY, 1);
  }

  #baselineWaterPipe(mode: 0 | 1 | 2, sameRes: boolean): GPUComputePipeline {
    const key = (mode << 6) | (sameRes ? 1 : 0);
    let pipe = this.#ssrSpecPipes.get(key);
    if (!pipe) {
      const entryPoint =
        mode === 2 ? 'csWaterSsrChecker' : mode === 1 ? 'csWaterSsrQuarter' : 'csWaterSsr';
      const label =
        mode === 2
          ? 'reflections.waterChecker'
          : mode === 1
            ? 'reflections.waterQuarter'
            : 'reflections.water';
      pipe = this.#device.createComputePipeline({
        label,
        layout: this.#ssrPipeLayout,
        compute: {
          module: this.#ssrMod,
          entryPoint,
          constants: {
            SSR_SAME_RES: sameRes ? 1 : 0,
          },
        },
      });
      this.#ssrSpecPipes.set(key, pipe);
    }
    return pipe;
  }

  #requestSpecPipe(
    specKey: number,
    fallback: GPUComputePipeline,
    label: string,
    entryPoint: string,
    constants: Record<string, number>,
    pipeLayout: GPUPipelineLayout = this.#ssrPipeLayout,
    shaderMod: GPUShaderModule = this.#ssrMod,
  ): GPUComputePipeline {
    const cached = this.#ssrSpecPipes.get(specKey);
    if (cached) return cached;
    if (
      typeof this.#device.createComputePipelineAsync === 'function' &&
      !this.#ssrSpecPending.has(specKey)
    ) {
      this.#ssrSpecPending.add(specKey);
      void this.#device
        .createComputePipelineAsync({
          label,
          layout: pipeLayout,
          compute: {
            module: shaderMod,
            entryPoint,
            constants,
          },
        })
        .then(
          (pipe) => {
            this.#ssrSpecPending.delete(specKey);
            if (!this.#destroyed) {
              this.#ssrSpecPipes.set(specKey, pipe);
            }
          },
          () => {
            this.#ssrSpecPending.delete(specKey);
          },
        );
    }
    return fallback;
  }

  #getWaterPipe(mode: 0 | 1 | 2, sameRes: boolean): GPUComputePipeline {
    const sameBit = sameRes ? 1 : 0;
    const hizBit = this.#ssrHizEnabled ? 1 : 0;
    const wdBit = this.#ssrUseWaterDepth ? 1 : 0;
    if (mode !== 0) {
      // Quarter/checker temporal shaders specialize only Hi-Z (pruning the unused Hi-Z loop) and
      // waterDepth (pruning Citardauq fallback), keeping SSR_TEMPORAL dynamic to avoid Metal 3
      // binary-search loop unrolling register pressure (#736).
      const specKey = (mode << 6) | (wdBit << 4) | (hizBit << 2) | (1 << 1) | sameBit;
      const cached = this.#ssrSpecPipes.get(specKey);
      if (cached) return cached;
      const baseline = this.#baselineWaterPipe(mode, sameRes);
      if (this.#ssrSpecPending.has(specKey)) return baseline;
      const entryPoint = mode === 2 ? 'csWaterSsrChecker' : 'csWaterSsrQuarter';
      const label = mode === 2 ? 'reflections.waterChecker' : 'reflections.waterQuarter';
      return this.#requestSpecPipe(specKey, baseline, label, entryPoint, {
        SSR_SAME_RES: sameBit,
        SSR_SPEC_HIZ: 1,
        SSR_HIZ_ENABLED: hizBit,
        SSR_SPEC_WATER_DEPTH: 1,
        SSR_USE_WATER_DEPTH: wdBit,
      });
    }
    const tempBit = this.#ssrTemporal ? 1 : 0;
    const probeBit = this.#ssrProbeOnly ? 1 : 0;
    const specKey =
      (probeBit << 5) | (wdBit << 4) | (tempBit << 3) | (hizBit << 2) | (1 << 1) | sameBit;
    const cached = this.#ssrSpecPipes.get(specKey);
    if (cached) return cached;
    const baseline = this.#baselineWaterPipe(mode, sameRes);
    if (this.#ssrSpecPending.has(specKey)) return baseline;
    return this.#requestSpecPipe(specKey, baseline, 'reflections.water', 'csWaterSsr', {
      SSR_SAME_RES: sameBit,
      SSR_USE_SPEC: 1,
      SSR_HIZ_ENABLED: hizBit,
      SSR_TEMPORAL: tempBit,
      SSR_USE_WATER_DEPTH: wdBit,
      SSR_PROBE_ONLY: probeBit,
    });
  }

  #getWetOpaquePipe(): GPUComputePipeline {
    const hizBit = this.#ssrHizEnabled ? 1 : 0;
    const probeBit = this.#ssrProbeOnly ? 1 : 0;
    const specKey = (3 << 6) | (probeBit << 5) | (hizBit << 2) | (1 << 1);
    const cached = this.#ssrSpecPipes.get(specKey);
    if (cached) return cached;
    if (this.#ssrSpecPending.has(specKey)) return this.#opaquePipe;
    return this.#requestSpecPipe(
      specKey,
      this.#opaquePipe,
      'reflections.wetOpaque',
      'csWetOpaqueSsr',
      {
        SSR_USE_SPEC: 1,
        SSR_HIZ_ENABLED: hizBit,
        SSR_PROBE_ONLY: probeBit,
      },
      this.#wetPipeLayout,
      this.#wetMod,
    );
  }

  /** Encodes indirect Hi-Z, active-tile water SSR, resolve and hero wet-opaque SSR (Pass 2). */
  encodeIntoPass(pass: GPUComputePassEncoder): void {
    if (this.#destroyed || !this.#waterBg || !this.#tileReadBg) return;
    const ind = this.#indirectBuf;
    const runWater = this.#waterActive || this.#waterDirty;
    if (runWater) {
      if (this.#runHiZ && this.#hizInitBg) {
        pass.setPipeline(this.#hizInitPipe);
        pass.setBindGroup(0, this.#hizInitBg);
        pass.dispatchWorkgroupsIndirect(ind, 0);
      }

      pass.setPipeline(this.#clearWaterPipe);
      pass.setBindGroup(0, this.#waterBg);
      pass.setBindGroup(1, this.#tileReadBg);
      pass.dispatchWorkgroupsIndirect(ind, 48);

      const mode: 0 | 1 | 2 = this.#runCheckerTrace ? 2 : this.#runQuarterTrace ? 1 : 0;
      const waterPipe = this.#getWaterPipe(mode, this.#sameRes);
      pass.setPipeline(waterPipe);
      pass.setBindGroup(0, this.#waterBg);
      pass.setBindGroup(1, this.#tileReadBg);
      pass.dispatchWorkgroupsIndirect(ind, 16);

      if (this.#runResolve) {
        const resolveBg = (this.#resolveBgs as [GPUBindGroup, GPUBindGroup])[this.#histIndex];
        pass.setPipeline(this.#clearResolvePipe);
        pass.setBindGroup(0, resolveBg);
        pass.setBindGroup(1, this.#tileReadBg);
        pass.dispatchWorkgroupsIndirect(ind, 48);

        pass.setPipeline(
          this.#runCheckerTrace
            ? this.#resolveCheckerPipe
            : this.#runQuarterTrace
              ? this.#resolveQuarterPipe
              : this.#resolvePipe,
        );
        pass.setBindGroup(0, resolveBg);
        pass.setBindGroup(1, this.#tileReadBg);
        pass.dispatchWorkgroupsIndirect(ind, 16);
      }
      if (!this.#waterActive) {
        this.#waterDirty = false;
      }
    }

    if (this.#wetClassifyRan) {
      pass.setPipeline(this.#clearWetPipe);
      pass.setBindGroup(0, this.#opaqueBg);
      pass.setBindGroup(1, this.#tileReadBg);
      pass.dispatchWorkgroupsIndirect(ind, 80);

      pass.setPipeline(this.#getWetOpaquePipe());
      pass.setBindGroup(0, this.#opaqueBg);
      pass.setBindGroup(1, this.#tileReadBg);
      pass.dispatchWorkgroupsIndirect(ind, 64);
    }
  }

  #wetCompositePipeline(format: GPUTextureFormat, indirect: boolean): GPURenderPipeline {
    const cache = indirect ? this.#compositePipes : this.#compositeFullPipes;
    let pipe = cache.get(format);
    if (pipe) return pipe;
    const targets: [GPUColorTargetState] = [
      {
        format,
        blend: {
          color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
          alpha: { operation: 'add', srcFactor: 'zero', dstFactor: 'one' },
        },
      },
    ];
    pipe = indirect
      ? this.#device.createRenderPipeline({
          label: `reflections.wetComposite.${format}`,
          layout: this.#compositePipeLayout,
          vertex: {
            module: this.#compositeMod,
            entryPoint: 'vsWetTile',
            buffers: [
              {
                arrayStride: 4,
                stepMode: 'instance',
                attributes: [{ shaderLocation: 0, offset: 0, format: 'uint32' }],
              },
            ],
          },
          fragment: { module: this.#compositeMod, entryPoint: 'fsAdd', targets },
          primitive: { topology: 'triangle-list' },
        })
      : this.#device.createRenderPipeline({
          label: `reflections.wetComposite.full.${format}`,
          layout: this.#compositePipeLayout,
          vertex: { module: this.#compositeMod, entryPoint: 'vsFull' },
          fragment: { module: this.#compositeMod, entryPoint: 'fsAdd', targets },
          primitive: { topology: 'triangle-list' },
        });
    cache.set(format, pipe);
    return pipe;
  }

  /** Additively blends hero-tier wet opaque reflections onto `colorView` (no STORAGE_BINDING needed). */
  encodeWetComposite(
    encoder: GPUCommandEncoder,
    colorView: GPUTextureView,
    format: GPUTextureFormat = REFLECTION_FORMAT,
  ): void {
    if (this.#destroyed || !this.#runWetOpaque || !this.#wetCompositeBg) return;
    if (this.#wetDryStreak >= 2) return;
    // Resolve the expected pipeline before opening the render pass so pipeline compilation
    // errors never leave an active GPURenderPassEncoder open or #compAttachment.view pinned.
    const wantIndirect = this.#wetTilesBuf !== null;
    const preferredPipe = this.#wetCompositePipeline(format, wantIndirect);
    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#compAttachment.view = colorView;
      pass = encoder.beginRenderPass(this.#compPassDesc);
      const canIndirect =
        wantIndirect &&
        typeof pass.drawIndirect === 'function' &&
        typeof pass.setVertexBuffer === 'function';
      if (canIndirect) {
        pass.setPipeline(preferredPipe);
        pass.setBindGroup(0, this.#wetCompositeBg);
        pass.setVertexBuffer(0, this.#wetTilesBuf as GPUBuffer);
        pass.drawIndirect(this.#indirectBuf, WET_DRAW_INDIRECT_OFFSET);
      } else {
        const fullPipe = wantIndirect ? this.#wetCompositePipeline(format, false) : preferredPipe;
        pass.setPipeline(fullPipe);
        pass.setBindGroup(0, this.#wetCompositeBg);
        pass.draw(3);
      }
    } finally {
      if (pass) pass.end();
      this.#compAttachment.view = undefined as unknown as GPUTextureView;
    }
  }

  #releaseTargets(retireOnly: boolean): void {
    const disposeTex = (t: GPUTexture | null) => {
      if (!t) return;
      if (retireOnly) this.#retiredTextures.push(t);
      else t.destroy();
    };
    const disposeBuf = (b: GPUBuffer | null) => {
      if (!b) return;
      if (retireOnly) this.#retiredBuffers.push(b);
      else b.destroy();
    };
    disposeTex(this.#hizTex);
    disposeBuf(this.#hizUniform);
    disposeTex(this.#rawTex);
    if (this.#histTex) {
      disposeTex(this.#histTex[0]);
      disposeTex(this.#histTex[1]);
    }
    disposeTex(this.#wetTex);
    disposeBuf(this.#tileStateBuf);
    disposeBuf(this.#waterTilesBuf);
    disposeBuf(this.#clearWaterTilesBuf);
    disposeBuf(this.#wetTilesBuf);
    disposeBuf(this.#clearWetTilesBuf);
    this.#hizTex = null;
    this.#hizView = null;
    this.#hizUniform = null;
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
    this.#tilesX = 0;
    this.#tilesY = 0;
    this.#hizW = 0;
    this.#hizH = 0;
    this.#wetCompositeBg = null;
    this.#tileStateBuf = null;
    this.#waterTilesBuf = null;
    this.#clearWaterTilesBuf = null;
    this.#wetTilesBuf = null;
    this.#clearWetTilesBuf = null;
    this.#tileReadBg = null;
    this.#classifyBg = null;
    this.#boundClassifyRefs[0] = null;
    this.#boundClassifyRefs[1] = null;
    this.#waterBg = null;
    this.#opaqueBg = null;
    this.#resolveBgs = null;
    this.#boundMotion = null;
    this.#boundResolveWs = null;
    this.#boundDims[0] = 0;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#usingF16 = false;
    this.#usingSubgroupSsr = false;
    this.#hasUploadedSsrParams = false;
    this.#hasUploadedResolveParams = false;
    this.#lastUploadedBytes = 0;
    this.#drainRetired();
    this.#releaseTargets(false);
    this.#dummyWaterDepth.destroy();
    this.#dummyRgba.destroy();
    this.#dummyMotion.destroy();
    this.#ssrParamsBuf.destroy();
    this.#resolveParamsBuf.destroy();
    this.#wetFlagBuf.destroy();
    this.#wetFlagStaging.destroy();
    this.#indirectBuf.destroy();
    this.#indirectInitBuf.destroy();
    this.#ssrSpecPipes.clear();
    this.#ssrSpecPending.clear();
    this.#compositePipes.clear();
    this.#compositeFullPipes.clear();
    this.#compAttachment.view = undefined as unknown as GPUTextureView;
  }
}
