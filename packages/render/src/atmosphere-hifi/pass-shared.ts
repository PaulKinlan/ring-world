// Shared shader builders, GPU constants, lifecycle helpers, and CPU diagnostic path for AtmosphereHifiPass.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  QUALITY_LEVEL_OF,
  type QualityLevel,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import commonWgsl from './common.wgsl?raw';
import froxelBodyWgsl from './froxel.wgsl?raw';
import { FROXEL_VOLUMETRIC_UNIFORMS_WGSL } from './froxel-temporal.ts';
import { HIFI_MULTI_SCATTER_SCALE_WGSL } from './lut-shaders.ts';
import { buildMultiScatterLutCpu, buildSkyViewLutCpu, buildTransmittanceLutCpu } from './luts.ts';
import { HIFI_SKYLIGHT_WGSL, integrateSkyLightCpu } from './skylight.ts';
import skylightBodyWgsl from './skylight.wgsl?raw';
import { HIFI_ATMOS_QUALITY_SETTINGS, type HifiArtDials, type SkyLightSample } from './tiers.ts';
import { HIFI_ATMOS_UNIFORM_FLOATS, packHifiAtmosUniforms } from './uniforms.ts';
import { hifiPrecisionHeaderWgsl } from './wgsl-precision.ts';

/** Builds the order-20 froxel compute shader with `f16` or `f32` precision aliases. */
export function buildHifiFroxelShaderWgsl(useF16 = false): string {
  return `${hifiPrecisionHeaderWgsl(useF16)}\n${FRAME_UNIFORMS_WGSL}\n${SKY_LIGHT_WGSL}\n${commonWgsl}\n${HIFI_MULTI_SCATTER_SCALE_WGSL}\n${FROXEL_VOLUMETRIC_UNIFORMS_WGSL}\n${froxelBodyWgsl}`;
}

/** Builds the order-20 skylight compute shader with `f16` or `f32` precision aliases. */
export function buildHifiSkyLightShaderWgsl(useF16 = false): string {
  return `${hifiPrecisionHeaderWgsl(useF16)}\n${FRAME_UNIFORMS_WGSL}\n${SKY_LIGHT_WGSL}\n${commonWgsl}\n${HIFI_SKYLIGHT_WGSL}\n${skylightBodyWgsl}`;
}

export const HIFI_FROXEL_SHADER_WGSL = buildHifiFroxelShaderWgsl(false);
export const HIFI_SKYLIGHT_SHADER_WGSL = buildHifiSkyLightShaderWgsl(false);

export const LUT_FORMAT: GPUTextureFormat = 'rgba16float';
export const SKYLIGHT_BUFFER_BYTES = 64; // 4 vec4<f32> = 64 bytes

// Numeric WebGPU bitflag fallbacks so headless Node environments without DOM GPU globals work cleanly.
export const GPU_STAGE_COMPUTE =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x04;
export const GPU_BUF_MAP_READ =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x01;
export const GPU_BUF_COPY_SRC =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x04;
export const GPU_BUF_COPY_DST =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
export const GPU_BUF_UNIFORM =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;
export const GPU_BUF_STORAGE =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x80;
export const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
export const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;
export const GPU_MAP_READ = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 0x01;

export interface AtmosphereHifiPrepareStats {
  lutRebuilds: number;
  skyViewRebuilds: number;
  froxelUpdates: number;
  froxelHistoryResets?: number;
  froxelW?: number;
  froxelH?: number;
  volumetricsEnabled?: boolean;
  tier: QualityLevel;
  lastEncodeCpuMs: number;
  enabled: boolean;
  skyLight: SkyLightSample;
}

export function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore secondary GPU teardown errors (e.g., lost device).
  }
}

/** Opt-in synchronous CPU SkyLight diagnostic mirror (never called on the render hot path). */
export function computeDiagnosticSkyLightSample(
  dials: HifiArtDials,
  tierOverride: QualityLevel | null,
  cylinderSources: boolean,
  ctx: {
    ring: RingSpec;
    view: Pick<FrameContext['view'], 'ts0' | 's' | 'u' | 'h'>;
    timeS: number;
    quality: FrameContext['quality'];
  },
): SkyLightSample {
  const tier = tierOverride ?? QUALITY_LEVEL_OF[ctx.quality];
  const cfg = HIFI_ATMOS_QUALITY_SETTINGS[tier];
  const tmpOut = new Float32Array(HIFI_ATMOS_UNIFORM_FLOATS);
  const tmpBlock = new Float32Array(16);
  const tmpLight = createLightSample();
  const packed = packHifiAtmosUniforms(
    ctx.ring,
    dials,
    cfg,
    ctx.view.ts0,
    ctx.view.s,
    ctx.view.u,
    ctx.view.h,
    ctx.timeS,
    tmpLight,
    tmpBlock,
    tmpOut,
    cylinderSources,
  );
  const skyVis = packed.skyVis;
  const trans = buildTransmittanceLutCpu(packed.params, 64, 16, 24);
  const ms = buildMultiScatterLutCpu(packed.params, trans, 16, 12);
  const sv = buildSkyViewLutCpu(
    packed.params,
    trans,
    ms,
    ctx.view.h,
    packed.sunDir,
    skyVis,
    64,
    32,
    16,
  );
  return integrateSkyLightCpu(
    ctx.ring,
    packed.params,
    trans,
    sv,
    packed.camSNorm,
    ctx.view.u,
    ctx.view.h,
    ctx.timeS,
    packed.sunDir,
    packed.sunVisible,
    cylinderSources,
  );
}
