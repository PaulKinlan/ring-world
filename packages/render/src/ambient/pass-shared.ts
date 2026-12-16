// Shared constants, public types, safe teardown helpers, and GTAO uniform packing for AmbientPass.
import {
  type FrameContext,
  GPU_PASS_BUDGETS_MS,
  PASS_ORDER,
  type QualityLevel,
  RENDER_TARGETS,
} from '@arcward/core';
import { DEFAULT_GTAO_CONFIG, type GtaoConfig } from './gtao.ts';
import { GTAO_UNIFORM_BYTES } from './gtao-shader.ts';
import type { AmbientResources } from './resources.ts';

export const PASS_ORDER_AMBIENT = PASS_ORDER.ambient;
export const AMBIENT_TARGET_FORMAT = RENDER_TARGETS.ambient.format;
export const AMBIENT_HERO_GPU_BUDGET_MS = GPU_PASS_BUDGETS_MS.hero.ambient;

/** Feature flag gate until `#152 render-hifi-integration` switches M1.5 AO on unconditionally. */
export const flag = 'render-ambient';

export const GPU_STAGE_FRAGMENT =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 2;
export const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 4;
export const GPU_BUF_COPY_SRC =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x0004;
export const GPU_BUF_COPY_DST =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
export const GPU_BUF_UNIFORM =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
export const GPU_BUF_STORAGE =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;
export const GPU_TEX_COPY_SRC =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
export const GPU_TEX_COPY_DST =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
export const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
export const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;
export const GPU_TEX_RENDER =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.RENDER_ATTACHMENT : 0x10;

/**
 * External G-buffer hook for standalone workbenches and tests until `#152 render-hifi-integration`
 * populates `ctx.targets` on every frame.
 */
export interface AmbientExternalInputs {
  depthView?: GPUTextureView;
  normalRoughnessView: GPUTextureView;
  motionView: GPUTextureView;
  /** Optional `r8unorm` half-res output override; if omitted an owned fallback texture is written. */
  ambientView?: GPUTextureView;
  /** Optional `COPY_DST` `r8unorm` texture handle enabling zero-render-pass `csPackR8` + `copyBufferToTexture`. */
  ambientTexture?: GPUTexture;
  /** Internal resolution width matching `depthView`/`normalRoughnessView`. Defaults to `ctx.width`. */
  internalWidth?: number;
  /** Internal resolution height matching `depthView`/`normalRoughnessView`. Defaults to `ctx.height`. */
  internalHeight?: number;
}

export interface AmbientPassOptions {
  /** Freezes temporal R2 noise rotation under `prefers-reduced-motion` (`false` by default). */
  readonly reducedMotion?: boolean;
}

export interface AmbientPassStats {
  tier: QualityLevel;
  enabled: boolean;
  internalWidth: number;
  internalHeight: number;
  halfWidth: number;
  halfHeight: number;
  historyValid: boolean;
  frameIndex: number;
  lastEncodeCpuMs: number;
  vramBytes: number;
}

export interface AmbientPipelineHandles {
  device: GPUDevice | null;
  resources: AmbientResources | null;
  ringKey: string;
  computeBgl: GPUBindGroupLayout | null;
  gtaoPipeline: GPUComputePipeline | null;
  denoisePipeline: GPUComputePipeline | null;
  denoiseDirectBgl: GPUBindGroupLayout | null;
  denoiseDirectPipeline: GPUComputePipeline | null;
  packBgl: GPUBindGroupLayout | null;
  packPipeline: GPUComputePipeline | null;
  blitBgl: GPUBindGroupLayout | null;
  blitPipeline: GPURenderPipeline | null;
  uniformBuffer: GPUBuffer | null;
  packParamsBuf: GPUBuffer | null;
  usingF16: boolean;
  pendingPipelines: number;
  initPromise: Promise<void> | null;
  initGen: number;
}

export function align256(n: number): number {
  return (n + 255) & ~255;
}

export function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export function safeRelease(resources: AmbientResources | null | undefined): void {
  try {
    resources?.release();
  } catch {
    // Ignore teardown errors on device loss.
  }
}

export function firstValidDim(
  a: number | undefined,
  b: number | undefined,
  c: number | undefined,
): number {
  if (a !== undefined && Number.isFinite(a) && a >= 1) return Math.floor(a);
  if (b !== undefined && Number.isFinite(b) && b >= 1) return Math.floor(b);
  if (c !== undefined && Number.isFinite(c) && c >= 1) return Math.floor(c);
  return 1;
}

export interface AmbientUniformScratch {
  readonly uniformF32: Float32Array<ArrayBuffer>;
  readonly uniformU32: Uint32Array<ArrayBuffer>;
  readonly lastUploadedUniformU32: Uint32Array<ArrayBuffer>;
  hasUploadedUniforms: boolean;
  lastUploadedBytes: number;
}

export function writeAmbientUniforms(
  scratch: AmbientUniformScratch,
  device: GPUDevice | null,
  uniformBuffer: GPUBuffer | null,
  cfg: GtaoConfig,
  ctx: FrameContext,
  internalW: number,
  internalH: number,
  halfW: number,
  halfH: number,
  frameIndex: number,
  historyValid: boolean,
  reducedMotion: boolean,
): void {
  const yaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
  const pitch = Number.isFinite(ctx.view.pitch) ? ctx.view.pitch : 0;
  const fovY =
    Number.isFinite(ctx.view.fovRad) && ctx.view.fovRad > 1e-4 && ctx.view.fovRad < Math.PI - 1e-4
      ? ctx.view.fovRad
      : (60 * Math.PI) / 180;
  const aspect = internalW / Math.max(1, internalH);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const tanHalf = Math.tan(fovY * 0.5);
  const f = 1 / Math.max(1e-5, tanHalf);
  const f32 = scratch.uniformF32;
  const u32 = scratch.uniformU32;
  const safeCfg = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);
  const fadeStartM = Math.max(0, safeCfg(cfg.fadeStartM, DEFAULT_GTAO_CONFIG.fadeStartM));
  const fadeEndM = Math.max(fadeStartM + 1, safeCfg(cfg.fadeEndM, DEFAULT_GTAO_CONFIG.fadeEndM));
  const slices = Math.max(
    1,
    Math.min(16, Math.floor(safeCfg(cfg.slices, DEFAULT_GTAO_CONFIG.slices))),
  );
  const stepsPerSide = Math.max(
    1,
    Math.min(16, Math.floor(safeCfg(cfg.stepsPerSide, DEFAULT_GTAO_CONFIG.stepsPerSide))),
  );
  const radiusM = Math.max(0.05, safeCfg(cfg.radiusM, DEFAULT_GTAO_CONFIG.radiusM));
  const falloffRatio = Math.max(
    0,
    Math.min(0.95, safeCfg(cfg.falloffStartRatio, DEFAULT_GTAO_CONFIG.falloffStartRatio)),
  );
  const biasRad = Math.max(0, safeCfg(cfg.horizonBiasRad, DEFAULT_GTAO_CONFIG.horizonBiasRad));
  const startM = radiusM * falloffRatio;

  // Matches camera.ts basis (right = (-sin yaw, cos yaw, 0), forward = (cp*cy, cp*sy, sp)).
  f32[0] = -sy;
  f32[1] = cy;
  f32[2] = 0;
  f32[3] = tanHalf * aspect;

  f32[4] = -sp * cy;
  f32[5] = -sp * sy;
  f32[6] = cp;
  f32[7] = tanHalf;

  f32[8] = cp * cy;
  f32[9] = cp * sy;
  f32[10] = sp;
  f32[11] = f;

  f32[12] = radiusM;
  f32[13] = falloffRatio;
  f32[14] = Math.max(1, safeCfg(cfg.maxScreenRadiusPx, DEFAULT_GTAO_CONFIG.maxScreenRadiusPx));
  f32[15] = biasRad;

  f32[16] = fadeStartM;
  f32[17] = fadeEndM;
  f32[18] = Math.max(0, Math.min(1, safeCfg(cfg.temporalAlpha, DEFAULT_GTAO_CONFIG.temporalAlpha)));
  f32[19] = Math.max(0, safeCfg(cfg.varianceGamma, DEFAULT_GTAO_CONFIG.varianceGamma));

  u32[20] = halfW >>> 0;
  u32[21] = halfH >>> 0;
  u32[22] = internalW >>> 0;
  u32[23] = internalH >>> 0;

  u32[24] = slices >>> 0;
  u32[25] = stepsPerSide >>> 0;
  u32[26] = reducedMotion ? 0 : frameIndex >>> 0;
  u32[27] = historyValid ? 1 : 0;

  f32[28] = Math.max(0.1, safeCfg(cfg.power, DEFAULT_GTAO_CONFIG.power));
  f32[29] = Math.sin(biasRad);
  f32[30] = startM;
  f32[31] = 1 / Math.max(1e-4, radiusM - startM);

  let changed = !scratch.hasUploadedUniforms;
  if (!changed) {
    const prev = scratch.lastUploadedUniformU32;
    for (let i = 0; i < u32.length; i++) {
      if (u32[i] !== prev[i]) {
        changed = true;
        break;
      }
    }
  }
  if (changed) {
    scratch.lastUploadedUniformU32.set(u32);
    scratch.hasUploadedUniforms = true;
    scratch.lastUploadedBytes = GTAO_UNIFORM_BYTES;
    device?.queue.writeBuffer(uniformBuffer as GPUBuffer, 0, f32);
  } else {
    scratch.lastUploadedBytes = 0;
  }
}
