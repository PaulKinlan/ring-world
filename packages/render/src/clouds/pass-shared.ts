// Shared constants, WGSL uniform block, public interfaces, and GPU/runtime handle containers for `CloudsPass`.
import type { RingPos, RingSpec } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import type { HifiAtmosphereResources } from '../atmosphere-hifi/tiers.ts';
import { mat4 } from '../frame/camera.ts';
import type { ShadowResources } from '../shadows/resources.ts';
import { type CloudLayer, STAND_IN_LAYER } from './model.ts';
import type { CloudNoise, CloudNoiseOptions, WeatherUpdateInput } from './noise.ts';
import type { CloudShadowEncodeInput, CloudShadowMap } from './shadowmap.ts';
import { DEFAULT_WIND_MPS } from './wgsl-common.ts';

export const PASS_UNIFORM_FLOATS = 64; // mat4x4 (16) + 12 * vec4 (48)
export const PASS_UNIFORM_BYTES = PASS_UNIFORM_FLOATS * 4; // 256
export const HIFI_SKYLIGHT_BYTES = 64; // 4 * vec4<f32>
export const TELEPORT_RESET_M = 5_000;
export const TIME_JUMP_RESET_S = 10;

/** Hue-preserving linear HDR radiance ceiling for sunlit cloud forward-scatter & silver lining. */
export const CLOUD_HDR_CAP = 6.0;

// Numeric WebGPU bitflag fallbacks so headless Node environments without DOM GPU globals work cleanly.
export const GPU_STAGE_VERTEX =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x01;
export const GPU_STAGE_FRAGMENT =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x02;
export const GPU_STAGE_COMPUTE =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x04;
export const GPU_BUF_COPY_DST =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
export const GPU_BUF_VERTEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : 0x20;
export const GPU_BUF_UNIFORM =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;
export const GPU_BUF_STORAGE =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x80;
export const GPU_BUF_INDIRECT =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDIRECT : 0x100;
export const GPU_TEX_COPY_SRC =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_SRC : 0x01;
export const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;
export const GPU_TEX_STORAGE =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;

export const CLOUD_PASS_UNIFORMS_WGSL = /* wgsl */ `
struct CloudPassUniforms {
  fallbackPrevViewProj: mat4x4<f32>,
  // x: baseM, y: topM, z: coverage, w: density
  layer: vec4<f32>,
  // x: h0 (m), y: R (m), z: rc (1 - h0 / R), w: cBaseOverR
  shell0: vec4<f32>,
  // x: cTopOverR, y: verticalTau, z: invAirThicknessM, w: airThicknessM
  shell1: vec4<f32>,
  // xy: weatherCentreRel (cam-rel m), z: invWeatherExtentM, w: typeModStrength
  weather: vec4<f32>,
  // xy: wrapped shapeOffset uv (s, u), zw: wrapped detailOffset uv (s, u)
  noiseOffset: vec4<f32>,
  // x: fullW, y: fullH, z: qW, w: qH
  sizes: vec4<f32>,
  // x: invFullW, y: invFullH, z: invQW, w: invQH
  invSizes: vec4<f32>,
  // xyz: tintRGB, w: invTwoR = 1 / (2 * (R - h0)) for fast parabolic height inside 70 km
  atmosTint: vec4<f32>,
  // x: historyFrames, y: historyReset (1/0), z: useFallbackPrevVp (1/0), w: jitterFrame (0..63)
  temporal: vec4<f32>,
  // x: shadowOverlay (1/0), y: detailStrength (1/0), z: jitterEnabled (1/0), w: minDistBaseM
  controls: vec4<f32>,
  // x: useHifiAtmos (1/0), y: compositeBottomClipY (-1 full screen .. +1 clipped), z: scissorH, w: sparseEnabled
  hifi: vec4<f32>,
  // x: maxDistM (70 km eye-level .. 150 km flying), y: fadeStartM, z: fadeEndM, w: horizonDissolve
  range: vec4<f32>,
};
`;

export interface HifiAtmosphereSource {
  readonly resources: HifiAtmosphereResources | null;
}

export interface CloudsPassStats {
  quarterWidth: number;
  quarterHeight: number;
  shadowMapSize: number;
  weatherUpdates: number;
  historyResets: number;
  lastEncodeCpuMs: number;
  active: boolean;
  usingHifiAtmosphere: boolean;
}

export interface CloudsPassOptions {
  noise?: CloudNoiseOptions;
  shadowExtentM?: number;
  shadowSize?: number;
  layer?: Partial<CloudLayer>;
  /** Freezes wind drift and temporal step jitter for motion-sensitive viewers. */
  reducedMotion?: boolean;
}

/** Creates the preallocated GPU handle and CPU scratch container for a `CloudsPass` instance. */
export function createCloudRuntimeState(opts: CloudsPassOptions) {
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  const compPassDesc: GPURenderPassDescriptor = {
    label: 'clouds composite',
    colorAttachments: [colorAttachment],
  };
  const sunDirScratch: [number, number, number] = [0, 0, 1];
  const layerScratch: CloudLayer = {
    baseM: STAND_IN_LAYER.baseM,
    topM: STAND_IN_LAYER.topM,
    coverage: STAND_IN_LAYER.coverage,
    density: STAND_IN_LAYER.density,
  };
  return {
    opts,
    layer: { ...STAND_IN_LAYER, ...opts.layer } as CloudLayer,
    stats: {
      quarterWidth: 0,
      quarterHeight: 0,
      shadowMapSize: 0,
      weatherUpdates: 0,
      historyResets: 0,
      lastEncodeCpuMs: 0,
      active: false,
      usingHifiAtmosphere: false,
    } as CloudsPassStats,
    cylinderSources: false,
    enabled: true,
    detailEnabled: true,
    reprojectEnabled: true,
    jitterEnabled: true,
    shadowOverlay: false,
    windMps: [DEFAULT_WIND_MPS[0], DEFAULT_WIND_MPS[1]] as [number, number],
    windTimeOverrideS: null as number | null,
    sunDirOverride: null as [number, number, number] | null,
    typeModStrength: 1,
    lightSample: createLightSample(),
    sunDirScratch,
    uniformData: new Float32Array(PASS_UNIFORM_FLOATS),
    cloudShadowMatrix: new Float32Array(16),
    prevVpF64: mat4(),
    layerScratch,
    fallbackVpOut: { useFallback: false, jumped: false },
    weatherInputScratch: {
      camAbsSM: 0,
      camUM: 0,
      windOffsetSM: 0,
      windOffsetUM: 0,
      coverage: 0,
      seed: 0,
    } as WeatherUpdateInput,
    shadowInputScratch: {
      noise: undefined as unknown as CloudNoise,
      layer: layerScratch,
      level: 'laptop',
      sunDir: sunDirScratch,
      enabled: false,
      camAbsSM: 0,
      camUM: 0,
      camHM: 0,
      shapeOffsetU: 0,
      shapeOffsetV: 0,
      typeModStrength: 1,
    } as CloudShadowEncodeInput,
    computePassDesc: { label: 'clouds compute' } as GPUComputePassDescriptor,
    lastPriorShadowCpuMs: 0,
    device: null as GPUDevice | null,
    ring: null as RingSpec | null,
    noise: null as CloudNoise | null,
    shadow: null as CloudShadowMap | null,
    shadows: null as ShadowResources | null,
    uniformBuffer: null as GPUBuffer | null,
    marchLayout: null as GPUBindGroupLayout | null,
    atmoLayout: null as GPUBindGroupLayout | null,
    reprojLayout: null as GPUBindGroupLayout | null,
    compLayout: null as GPUBindGroupLayout | null,
    marchPipeLayout: null as GPUPipelineLayout | null,
    compPipeLayout: null as GPUPipelineLayout | null,
    marchMod: null as GPUShaderModule | null,
    compMod: null as GPUShaderModule | null,
    marchPipes: null as Record<'laptop' | 'hero', GPUComputePipeline> | null,
    marchSpecPipes: Array(32).fill(null) as (GPUComputePipeline | null)[],
    marchSpecPendingMask: new Uint16Array(4),
    marchSpecFailedMask: new Uint16Array(4),
    pendingSpecPromises: new Set<Promise<void>>(),
    usingF16: false,
    usingF16Reproj: false,
    usingSubgroupReproj: false,
    lastUploadedBytes: 0,
    lastUploadedUniforms: new Float32Array(PASS_UNIFORM_FLOATS),
    hasUploadedUniforms: false,
    reducedMotion: Boolean(opts.reducedMotion),
    frozenWindTimeS: null as number | null,
    frozenSunTimeS: null as number | null,
    reprojPipe: null as GPUComputePipeline | null,
    compPipe: null as GPURenderPipeline | null,
    compPipeReadOnly: null as GPURenderPipeline | null,
    compPipeOverlay: null as GPURenderPipeline | null,
    compPipeReadOnlyOverlay: null as GPURenderPipeline | null,
    compOverlayPendingMask: 0,
    compOverlayFailedMask: 0,
    hasPreparedFrameInputs: false,
    fallbackAtmoParams: null as GPUBuffer | null,
    fallbackSkyLight: null as GPUBuffer | null,
    fallbackTex2d: null as GPUTexture | null,
    fallbackTex3d: null as GPUTexture | null,
    atmoFallbackBg: null as GPUBindGroup | null,
    atmoLiveBg: null as GPUBindGroup | null,
    atmoResources: null as HifiAtmosphereResources | null,
    atmoSource: null as HifiAtmosphereSource | null,
    atmoManual: false,
    boundAtmoParams: null as GPUBuffer | null,
    boundAtmoSkyLight: null as GPUBuffer | null,
    boundAtmoTrans: null as GPUTextureView | null,
    boundAtmoSkyView: null as GPUTextureView | null,
    boundAtmoFroxel: null as GPUTextureView | null,
    boundAtmoSampler: null as GPUSampler | null,
    prevUsingHifi: false,
    rawColor: null as GPUTexture | null,
    rawDepth: null as GPUTexture | null,
    rawColorView: null as GPUTextureView | null,
    rawDepthView: null as GPUTextureView | null,
    histColor: null as [GPUTexture, GPUTexture] | null,
    histDepth: null as [GPUTexture, GPUTexture] | null,
    histColorViews: null as [GPUTextureView, GPUTextureView] | null,
    histDepthViews: null as [GPUTextureView, GPUTextureView] | null,
    tileFlagsBuf: null as GPUBuffer | null,
    tileCoordsBuf: null as GPUBuffer | null,
    tileFlagsBytes: 0,
    indirectArgsBuf: null as GPUBuffer | null,
    fullQuadInstanceBuf: null as GPUBuffer | null,
    marchBg: null as GPUBindGroup | null,
    reprojBgs: null as [GPUBindGroup, GPUBindGroup] | null,
    compBgs: null as [GPUBindGroup, GPUBindGroup] | null,
    boundDepthView: null as GPUTextureView | null,
    boundFrameUniforms: null as GPUBuffer | null,
    boundShadowView: null as GPUTextureView | null,
    fullW: 0,
    fullH: 0,
    qW: 0,
    qH: 0,
    histRead: 0,
    histWrittenMaxQY: [0, 0] as [number, number],
    frameSlot: 0,
    resetNext: true,
    hasPrevCam: false,
    prevTs0: 0,
    prevS: 0,
    prevU: 0,
    prevH: 0,
    prevYaw: 0,
    prevPitch: 0,
    prevFov: 0,
    prevAspect: 1,
    prevTimeS: 0,
    lastShadowCleared: false,
    initGen: 0,
    preparedShadowSeq: -1,
    preparedShadowCpuMs: 0,
    preparedCompSeq: -1,
    preparedCompCpuMs: 0,
    preparedCompActive: false,
    preparedCompScissorH: 0,
    preparedCompUseSparse: 0,
    preparedCompWriteIdx: 0 as 0 | 1,
    preparedActive: false,
    preparedShapeOffsetU: 0,
    preparedShapeOffsetV: 0,
    preparedDetailOffsetU: 0,
    preparedDetailOffsetV: 0,
    colorAttachment,
    compPassDesc,
    retireTexPrev: [] as GPUTexture[],
    retireTexNow: [] as GPUTexture[],
    retireBufPrev: [] as GPUBuffer[],
    retireBufNow: [] as GPUBuffer[],
    camPosScratch: { ts0: 0, s: 0, u: 0, h: 0 } as RingPos,
  };
}

export type CloudRuntimeState = ReturnType<typeof createCloudRuntimeState>;
