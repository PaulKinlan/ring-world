// Pure CPU configuration, Hi-Z sizing, geometry intersection, and fade helpers for SSR (docs/tasks/render-reflections.md).
import { QUALITY_LEVEL_OF, QUALITY_TIERS, type Quality, RENDER_TARGETS } from '@arcward/core';

export const REFLECTION_FORMAT = RENDER_TARGETS.reflection.format;

export const HIZ_MAX_MIPS = 6;
export const DEFAULT_EDGE_MARGIN = 0.16;
export const DEFAULT_MAX_ROUGHNESS = 0.55;
export const DEFAULT_MAX_TRACE_DIST_M = 25_000;
export const DEFAULT_TEMPORAL_ALPHA = 0.82;

export const WG_SIZE = 8;
export const TILE_PX = 16;
export const QUARTER_TRACE_MIN_WIDTH = 640;
export const CHECKER_TRACE_MIN_WIDTH = 1920;
export const SSR_PARAMS_FLOATS = 32; // 8 vec4<f32>
export const SSR_PARAMS_BYTES = SSR_PARAMS_FLOATS * 4; // 128
export const RESOLVE_PARAMS_BYTES = 32; // 8 u32/f32
export const INDIRECT_SLOTS = 7;
export const INDIRECT_BYTES = INDIRECT_SLOTS * 16; // 112 bytes (6 compute slots + 1 drawIndirect slot at byte 96)
export const WET_DRAW_INDIRECT_OFFSET = 96;
export const WET_FLAG_ZERO = new Uint32Array([0]);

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

export function finiteOr(x: number, fallback: number): number {
  return Number.isFinite(x) ? x : fallback;
}

export function clamp(x: number, lo: number, hi: number, fallback = lo): number {
  if (!Number.isFinite(x)) return fallback;
  return Math.min(hi, Math.max(lo, x));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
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
