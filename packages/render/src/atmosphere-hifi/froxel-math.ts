// Pure CPU/WGSL math, temporal jitter/reprojection/cut-reset helpers, and cloud-shadow
// reference evaluation for volumetric froxels (`froxel-temporal.ts` & `froxel.wgsl`, #5376).
import { absS } from '@arcward/core';
import { TELEPORT_RESET_M } from '../frame/hifi-hooks.ts';
import { clamp, smoothstep } from './model.ts';

export const DEFAULT_VOLUMETRIC_FROXEL_W = 64;
export const DEFAULT_VOLUMETRIC_FROXEL_H = 36;
export const DEFAULT_TEMPORAL_BLEND = 0.88;
export const DEFAULT_CLOUD_EDGE_FADE = 0.08;
export const DEFAULT_CLOUD_SHAFT_STRENGTH = 0.85;
export const DEFAULT_VALLEY_MIST_DENSITY = 0.35;
export const DEFAULT_VALLEY_MIST_SCALE_HEIGHT_M = 240;
/** Single-frame displacement limit (m) aligned with `TELEPORT_RESET_M` so continuous fast flight reprojects smoothly (#6280). */
export const FROXEL_TELEPORT_RESET_M = TELEPORT_RESET_M;
const FROXEL_RAPID_TURN_RESET_RAD = 0.55;

export const FROXEL_VOLUMETRIC_UNIFORM_FLOATS = 32; // mat4x4 + 4 vec4 = 128 B
export const FROXEL_VOLUMETRIC_UNIFORM_BYTES = FROXEL_VOLUMETRIC_UNIFORM_FLOATS * 4;

const GOLDEN_RATIO_CONJ = 0.6180339887498949;
const TWO_PI = Math.PI * 2;

export const FROXEL_VOLUMETRIC_UNIFORMS_WGSL = /* wgsl */ `
struct FroxelVolumetricUniforms {
  cloudMatrix: mat4x4<f32>,
  // x: cloudEnabled (0/1), y: cloudEdgeFade, z: temporalBlend (0..0.95), w: jitterPhase (0..1)
  params0: vec4<f32>,
  // x: cloudShaftStrength (0..1), y: valleyMistDensity (>= 0), z: valleyMistScaleH (m), w: historyReset (0/1)
  params1: vec4<f32>,
  // xyz: camDelta = curCam - prevCam (m) in local cam-rel basis, w: prevMaxDistM
  camDelta: vec4<f32>,
  // x: prevFroxelW, y: prevFroxelH, z: prevFroxelSlices, w: frameIndex
  prevDims: vec4<f32>,
};
`;

export interface FroxelVolumetricOptions {
  enabled?: boolean;
  froxelW?: number;
  froxelH?: number;
  temporalBlend?: number;
  cloudShaftStrength?: number;
  valleyMistDensity?: number;
  valleyMistScaleHeightM?: number;
}

export interface FroxelCloudShadowInput {
  view?: GPUTextureView | null;
  matrix?: Float32Array;
  enabled?: boolean;
  edgeFade?: number;
  shaftStrength?: number;
}

export interface FroxelCloudShadowContext {
  cloudShadowView?: GPUTextureView | null;
  cloudShadowMatrix?: Float32Array;
  cloudShadowEnabled?: boolean;
  cloudShadowEdgeFade?: number;
  cloudShadowShaftStrength?: number;
  frameIndex?: number;
}

export interface FroxelCamPose {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly yaw: number;
  readonly pitch: number;
}

interface FroxelTemporalStepResult {
  readonly historyReset: 0 | 1;
  readonly effectiveBlend: number;
  readonly stepM: number;
  readonly angularDeltaRad: number;
  readonly jitterPhase: number;
  readonly camDeltaS: number;
  readonly camDeltaU: number;
  readonly camDeltaH: number;
}

interface FroxelReprojectionCpuResult {
  readonly valid: boolean;
  readonly uv: readonly [number, number];
  readonly zUv: number;
  readonly weight: number;
}

/** Deterministic sub-slice jitter phase in `[0.1, 0.9]` (`0.5` when invalid/off). */
export function haltonFroxelJitter(frameIndex: number): number {
  if (!Number.isFinite(frameIndex) || frameIndex < 0) return 0.5;
  const frac = (Math.floor(frameIndex) * GOLDEN_RATIO_CONJ) % 1;
  return 0.1 + frac * 0.8;
}

/** Ring-wrap-safe displacement `(cur - prev)` in metres along `(s, u, h)`. */
export function computeFroxelCamDeltaM(
  prev: FroxelCamPose,
  cur: FroxelCamPose,
  ringCircumferenceM: number,
): readonly [number, number, number] {
  const rawDs =
    absS({ ts0: cur.ts0, s: cur.s, u: cur.u, h: cur.h }) -
    absS({ ts0: prev.ts0, s: prev.s, u: prev.u, h: prev.h });
  let ds = rawDs;
  if (Number.isFinite(ringCircumferenceM) && ringCircumferenceM > 0) {
    const halfC = 0.5 * ringCircumferenceM;
    ds =
      ((((rawDs + halfC) % ringCircumferenceM) + ringCircumferenceM) % ringCircumferenceM) - halfC;
  }
  return [ds, cur.u - prev.u, cur.h - prev.h];
}

function wrapAngleDeltaRad(a: number, b: number): number {
  const diff = (a - b) % TWO_PI;
  const wrapped = diff > Math.PI ? diff - TWO_PI : diff < -Math.PI ? diff + TWO_PI : diff;
  return Math.abs(wrapped);
}

/**
 * Computes temporal jitter, reprojection camera delta, and anti-streaking reset/velocity
 * damping weights for the current froxel frame.
 */
export function computeFroxelTemporalStep(params: {
  temporalEnabled: boolean;
  baseBlend: number;
  frameIndex: number;
  prevPose: FroxelCamPose | null;
  curPose: FroxelCamPose;
  ringCircumferenceM: number;
  forceReset: boolean;
  teleportResetM?: number;
  rapidTurnResetRad?: number;
}): FroxelTemporalStepResult {
  if (!params.temporalEnabled) {
    return {
      historyReset: 1,
      effectiveBlend: 0,
      stepM: 0,
      angularDeltaRad: 0,
      jitterPhase: 0.5,
      camDeltaS: 0,
      camDeltaU: 0,
      camDeltaH: 0,
    };
  }
  const baseBlend = clamp(params.baseBlend, 0, 0.95);
  const jitterPhase = haltonFroxelJitter(params.frameIndex);
  if (params.forceReset || !params.prevPose || baseBlend <= 0) {
    return {
      historyReset: 1,
      effectiveBlend: 0,
      stepM: 0,
      angularDeltaRad: 0,
      jitterPhase,
      camDeltaS: 0,
      camDeltaU: 0,
      camDeltaH: 0,
    };
  }
  const [ds, du, dh] = computeFroxelCamDeltaM(
    params.prevPose,
    params.curPose,
    params.ringCircumferenceM,
  );
  const stepM = Math.hypot(ds, du, dh);
  const angularDeltaRad =
    wrapAngleDeltaRad(params.curPose.yaw, params.prevPose.yaw) +
    Math.abs(params.curPose.pitch - params.prevPose.pitch);
  const teleportLimit = params.teleportResetM ?? FROXEL_TELEPORT_RESET_M;
  const turnLimit = params.rapidTurnResetRad ?? FROXEL_RAPID_TURN_RESET_RAD;

  if (
    !Number.isFinite(stepM) ||
    !Number.isFinite(angularDeltaRad) ||
    stepM >= teleportLimit ||
    angularDeltaRad >= turnLimit
  ) {
    return {
      historyReset: 1,
      effectiveBlend: 0,
      stepM: Number.isFinite(stepM) ? stepM : 0,
      angularDeltaRad: Number.isFinite(angularDeltaRad) ? angularDeltaRad : 0,
      jitterPhase,
      camDeltaS: 0,
      camDeltaU: 0,
      camDeltaH: 0,
    };
  }

  // Attenuate temporal history smoothly during brisk flight or pan so rays stay sharp.
  const transDamp = clamp(1 - stepM / 20, 0.25, 1);
  const rotDamp = clamp(1 - angularDeltaRad / 0.45, 0.25, 1);
  return {
    historyReset: 0,
    effectiveBlend: baseBlend * transDamp * rotDamp,
    stepM,
    angularDeltaRad,
    jitterPhase,
    camDeltaS: ds,
    camDeltaU: du,
    camDeltaH: dh,
  };
}

/** CPU reference mirror of WGSL `froxelReprojectHistory` for Node tests. */
export function reprojectFroxelPointCpu(
  camRelEnd: readonly [number, number, number],
  prevViewProj: ArrayLike<number>,
  camDelta: readonly [number, number, number],
  prevMaxDistM: number,
  prevSlices: number,
): FroxelReprojectionCpuResult {
  const px = camRelEnd[0];
  const py = camRelEnd[1];
  const pz = camRelEnd[2];
  const cx =
    (prevViewProj[0] ?? 0) * px +
    (prevViewProj[4] ?? 0) * py +
    (prevViewProj[8] ?? 0) * pz +
    (prevViewProj[12] ?? 0);
  const cy =
    (prevViewProj[1] ?? 0) * px +
    (prevViewProj[5] ?? 0) * py +
    (prevViewProj[9] ?? 0) * pz +
    (prevViewProj[13] ?? 0);
  const cw =
    (prevViewProj[3] ?? 0) * px +
    (prevViewProj[7] ?? 0) * py +
    (prevViewProj[11] ?? 0) * pz +
    (prevViewProj[15] ?? 0);

  if (!Number.isFinite(cw) || cw <= 1e-5) {
    return { valid: false, uv: [0, 0], zUv: 0, weight: 0 };
  }
  const ndcX = cx / cw;
  const ndcY = cy / cw;
  const u = ndcX * 0.5 + 0.5;
  const v = 0.5 - ndcY * 0.5;
  if (u <= 0 || u >= 1 || v <= 0 || v >= 1) {
    return { valid: false, uv: [clamp(u, 0, 1), clamp(v, 0, 1)], zUv: 0, weight: 0 };
  }
  const safeMax = Math.max(prevMaxDistM, 1);
  const prevDist = Math.hypot(px + camDelta[0], py + camDelta[1], pz + camDelta[2]);
  if (prevDist > safeMax * 1.02) {
    return { valid: false, uv: [u, v], zUv: 1, weight: 0 };
  }
  const edge = Math.min(u, 1 - u, v, 1 - v);
  const edgeWeight = smoothstep(0, 0.06, edge);
  const slices = Math.max(prevSlices, 1);
  const wNorm = Math.sqrt(clamp(prevDist / safeMax, 0, 1));
  const zUv = (0.5 + wNorm * (slices - 1)) / slices;
  return { valid: true, uv: [u, v], zUv, weight: edgeWeight };
}

/** CPU mirror of WGSL `froxelSampleCloudShadow` for Node parity verification. */
export function evalCloudShadowCpu(
  camRelPos: readonly [number, number, number],
  cloudMatrix: ArrayLike<number>,
  enabled: boolean,
  edgeFade: number,
  shaftStrength: number,
  sampleTexel: (u: number, v: number) => number,
): number {
  if (!enabled) return 1;
  const px = camRelPos[0];
  const py = camRelPos[1];
  const pz = camRelPos[2];
  const u =
    (cloudMatrix[0] ?? 0) * px +
    (cloudMatrix[4] ?? 0) * py +
    (cloudMatrix[8] ?? 0) * pz +
    (cloudMatrix[12] ?? 0);
  const v =
    (cloudMatrix[1] ?? 0) * px +
    (cloudMatrix[5] ?? 0) * py +
    (cloudMatrix[9] ?? 0) * pz +
    (cloudMatrix[13] ?? 0);
  if (u <= 0 || u >= 1 || v <= 0 || v >= 1) return 1;
  const edge = Math.min(u, 1 - u, v, 1 - v);
  const fade = smoothstep(0, Math.max(edgeFade, 1e-4), edge);
  const tr = clamp(sampleTexel(u, v), 0, 1);
  const shadowed = 1 + (tr - 1) * fade;
  return 1 + (shadowed - 1) * clamp(shaftStrength, 0, 1);
}

export function setIdentityMat4(out: Float32Array, offset = 0): void {
  out.fill(0, offset, offset + 16);
  out[offset] = 1;
  out[offset + 5] = 1;
  out[offset + 10] = 1;
  out[offset + 15] = 1;
}

const GPU_STAGE_COMPUTE_BIT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x04;
const FROXEL_FORMAT: GPUTextureFormat = 'rgba16float';

export const BASE_FROXEL_LAYOUT_ENTRIES: GPUBindGroupLayoutEntry[] = [
  { binding: 0, visibility: GPU_STAGE_COMPUTE_BIT, buffer: { type: 'uniform' } },
  { binding: 1, visibility: GPU_STAGE_COMPUTE_BIT, buffer: { type: 'uniform' } },
  { binding: 2, visibility: GPU_STAGE_COMPUTE_BIT, sampler: { type: 'filtering' } },
  { binding: 3, visibility: GPU_STAGE_COMPUTE_BIT, texture: { sampleType: 'float' } },
  { binding: 4, visibility: GPU_STAGE_COMPUTE_BIT, texture: { sampleType: 'float' } },
  {
    binding: 5,
    visibility: GPU_STAGE_COMPUTE_BIT,
    storageTexture: { access: 'write-only', format: FROXEL_FORMAT, viewDimension: '3d' },
  },
];

export const VOL_FROXEL_LAYOUT_ENTRIES: GPUBindGroupLayoutEntry[] = [
  ...BASE_FROXEL_LAYOUT_ENTRIES,
  { binding: 6, visibility: GPU_STAGE_COMPUTE_BIT, buffer: { type: 'uniform' } },
  { binding: 7, visibility: GPU_STAGE_COMPUTE_BIT, texture: { sampleType: 'float' } },
  {
    binding: 8,
    visibility: GPU_STAGE_COMPUTE_BIT,
    texture: { sampleType: 'float', viewDimension: '3d' },
  },
];

interface FroxelVolumetricPackInput {
  readonly cloudMode: 0 | 1 | 2;
  readonly cloudMatrix: ArrayLike<number> | null;
  readonly cloudEdgeFade: number;
  readonly cloudShaftStrength: number;
  readonly valleyMistDensity: number;
  readonly valleyMistScaleH: number;
  readonly step: FroxelTemporalStepResult;
  readonly prevMaxDistM: number;
  readonly prevDims: readonly [number, number, number];
  readonly frameIndex: number;
}

/** Packs 128-byte `FroxelVolumetricUniforms` and returns whether its bytes changed vs `prev`. */
export function packFroxelVolumetricUniforms(
  out: Float32Array,
  prev: Float32Array,
  hasUploaded: boolean,
  input: FroxelVolumetricPackInput,
): boolean {
  if (input.cloudMode === 1 && input.cloudMatrix && input.cloudMatrix.length >= 16) {
    for (let i = 0; i < 16; i++) out[i] = input.cloudMatrix[i] ?? 0;
  } else {
    setIdentityMat4(out, 0);
  }
  out[16] = input.cloudMode;
  out[17] = input.cloudEdgeFade;
  out[18] = input.step.effectiveBlend;
  out[19] = input.step.jitterPhase;
  out[20] = clamp(input.cloudShaftStrength, 0, 1);
  out[21] = Math.max(0, input.valleyMistDensity);
  out[22] = Math.max(25, input.valleyMistScaleH);
  out[23] = input.step.historyReset;
  out[24] = input.step.camDeltaS;
  out[25] = input.step.camDeltaU;
  out[26] = input.step.camDeltaH;
  out[27] = input.prevMaxDistM;
  out[28] = input.prevDims[0];
  out[29] = input.prevDims[1];
  out[30] = input.prevDims[2];
  out[31] = input.frameIndex;
  if (!hasUploaded) return true;
  for (let i = 0; i < FROXEL_VOLUMETRIC_UNIFORM_FLOATS; i++) {
    if (out[i] !== prev[i]) return true;
  }
  return false;
}

const GPU_TEX_COPY_DST_BIT =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
const GPU_TEX_BIND_BIT =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;

interface FroxelFallbackTextures {
  readonly cloudTex: GPUTexture;
  readonly cloudView: GPUTextureView;
  readonly histTex: GPUTexture;
  readonly histView: GPUTextureView;
}

/** Allocates `1x1` `1.0` cloud-shadow & `1x1x1` zero-radiance history fallback textures. */
export function createFroxelFallbackTextures(device: GPUDevice): FroxelFallbackTextures {
  const usage = GPU_TEX_BIND_BIT | GPU_TEX_COPY_DST_BIT;
  const cloudTex = device.createTexture({
    label: 'atmo-hifi cloud shadow fallback 1x1',
    size: { width: 1, height: 1 },
    format: 'rgba8unorm',
    usage,
  });
  const cloudView = cloudTex.createView();
  if (typeof device.queue?.writeTexture === 'function') {
    device.queue.writeTexture(
      { texture: cloudTex },
      new Uint8Array([255, 255, 255, 255]),
      { bytesPerRow: 4 },
      { width: 1, height: 1 },
    );
  }
  const histTex = device.createTexture({
    label: 'atmo-hifi froxel history fallback 1x1x1',
    dimension: '3d',
    size: { width: 1, height: 1, depthOrArrayLayers: 1 },
    format: FROXEL_FORMAT,
    usage,
  });
  const histView = histTex.createView({ dimension: '3d' });
  if (typeof device.queue?.writeTexture === 'function') {
    device.queue.writeTexture(
      { texture: histTex },
      new Uint16Array([0, 0, 0, 0x3c00]),
      { bytesPerRow: 8, rowsPerImage: 1 },
      { width: 1, height: 1, depthOrArrayLayers: 1 },
    );
  }
  return { cloudTex, cloudView, histTex, histView };
}

const GPU_TEX_STORAGE_BIT =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.STORAGE_BINDING : 0x08;

/** Atomically allocates the primary (and optional ping-pong history) 3D `rgba16float` froxel textures. */
export function createFroxelTexturePair(
  device: GPUDevice,
  w: number,
  h: number,
  slices: number,
  pingPong: boolean,
): {
  texA: GPUTexture;
  viewA: GPUTextureView;
  texB: GPUTexture | null;
  viewB: GPUTextureView | null;
} {
  let texA: GPUTexture | null = null;
  let texB: GPUTexture | null = null;
  try {
    texA = device.createTexture({
      label: 'atmo-hifi froxel 3d',
      dimension: '3d',
      size: { width: w, height: h, depthOrArrayLayers: slices },
      format: FROXEL_FORMAT,
      usage: GPU_TEX_BIND_BIT | GPU_TEX_STORAGE_BIT,
    });
    const viewA = texA.createView({ dimension: '3d' });
    let viewB: GPUTextureView | null = null;
    if (pingPong) {
      texB = device.createTexture({
        label: 'atmo-hifi froxel 3d history',
        dimension: '3d',
        size: { width: w, height: h, depthOrArrayLayers: slices },
        format: FROXEL_FORMAT,
        usage: GPU_TEX_BIND_BIT | GPU_TEX_STORAGE_BIT,
      });
      viewB = texB.createView({ dimension: '3d' });
    }
    return { texA, viewA, texB, viewB };
  } catch (err) {
    try {
      texA?.destroy();
    } catch {
      // Ignore secondary teardown errors.
    }
    try {
      texB?.destroy();
    } catch {
      // Ignore secondary teardown errors.
    }
    throw err;
  }
}
