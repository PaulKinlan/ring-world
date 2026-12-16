// Shared WGSL composition, WebGPU bitflag helpers, option/override types, and zero-alloc upload helpers.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { ambientSampleWgsl } from '../ambient/resources.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { CYLINDER_MATH_WGSL, composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import {
  type createFaunaPackScratch,
  type FaunaHorizontalFrustum,
  packFaunaBatchInto,
  partitionFaunaInstancesByLod,
} from './batch.ts';
import faunaBodyWgsl from './fauna.wgsl?raw';
import { type createModularFaunaDrawScratch, packModularFaunaInto } from './modular/draw.ts';
import type { ModularFaunaAtlas } from './modular-atlas.ts';
import {
  FAUNA_FLAG,
  FAUNA_INSTANCE_BYTES,
  FAUNA_INSTANCE_FLOATS,
  FAUNA_LOD_DISTANCES_M,
  type FaunaLodLevel,
  type FaunaMeshRange,
  type FaunaRenderBatch,
  MAX_VISIBLE_FAUNA,
} from './types.ts';

type FaunaPackScratch = ReturnType<typeof createFaunaPackScratch>;
type ModularDrawScratch = ReturnType<typeof createModularFaunaDrawScratch>;

/** Feature flag gating procedural fauna rendering (`?flags=fauna`). */
export const flag = FAUNA_FLAG;

const FAUNA_F32_ALIASES = [
  'alias ff16 = f32;',
  'alias fvec2 = vec2<f32>;',
  'alias fvec3 = vec3<f32>;',
  'alias fvec4 = vec4<f32>;',
].join('\n');

const FAUNA_F16_ALIASES = [
  'enable f16;',
  'alias ff16 = f16;',
  'alias fvec2 = vec2<f16>;',
  'alias fvec3 = vec3<f16>;',
  'alias fvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `FaunaPass`, enabling `shader-f16` packed varyings and indirect/rim
 * shading when supported by the adapter (`f32` fallback for SwiftShader/non-f16).
 */
export function buildFaunaShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? FAUNA_F16_ALIASES : FAUNA_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    OCTAHEDRAL_WGSL,
    shadowAtWgsl(1, useF16),
    ambientSampleWgsl(2),
    faunaBodyWgsl,
  );
}

/** Full composed WGSL shader source (f32 fallback exported for unit/browser inspection). */
export const FAUNA_SHADER_WGSL = buildFaunaShaderWgsl(false);

/** Hardware `shader-f16` WGSL shader variant exported for inspection and unit tests. */
export const FAUNA_SHADER_F16_WGSL = buildFaunaShaderWgsl(true);

/** Optional per-plan GLB mesh override matching `#5230` (`fauna-glb-override-pipeline`). */
export interface FaunaPlanOverrideMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
  readonly lodRanges: readonly [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange];
}

export interface UploadedPlanOverride {
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly lodRanges: readonly [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange];
}

/** Optional constructor settings for `FaunaPass`. */
export interface FaunaPassOptions {
  /** Initial `prefers-reduced-motion` state freezing locomotion and bioluminescent pulse. */
  readonly reducedMotion?: boolean;
  /** Enables per-species modular `MorphologyGenome` assembly (default `true`; `false` mirrors `?flags=no-modular-fauna`). */
  readonly modularFauna?: boolean;
}

export const FAUNA_PARAMS_BYTES = 16;
/** Contact shadow fade-out distance (metres) for grounded & low-hovering fauna. */
export const FAUNA_CONTACT_SHADOW_DIST_M = 85;
/** Body plans that cast grounded contact AO discs (`0` grazer, `3` burrower, `4` construct). */
export const FAUNA_CONTACT_SHADOW_PLANS = [0, 3, 4] as const;

// Spec-defined WebGPU bitflag fallbacks for headless Node runtimes without browser globals.
const GPU_SHADER_STAGE_VERTEX = 0x1;
const GPU_SHADER_STAGE_FRAGMENT = 0x2;
const GPU_BUFFER_USAGE_COPY_DST = 0x8;
const GPU_BUFFER_USAGE_INDEX = 0x10;
const GPU_BUFFER_USAGE_VERTEX = 0x20;
const GPU_BUFFER_USAGE_UNIFORM = 0x40;
const GPU_BUFFER_USAGE_STORAGE = 0x80;

export function safeDispose(fn?: () => void): void {
  try {
    fn?.();
  } catch {}
}

export function gpuShaderStageBits(): { VERTEX: number; FRAGMENT: number } {
  const s = (globalThis as { GPUShaderStage?: { VERTEX?: number; FRAGMENT?: number } })
    .GPUShaderStage;
  return {
    VERTEX: s?.VERTEX ?? GPU_SHADER_STAGE_VERTEX,
    FRAGMENT: s?.FRAGMENT ?? GPU_SHADER_STAGE_FRAGMENT,
  };
}

export function gpuBufferUsageBits() {
  const u = (globalThis as { GPUBufferUsage?: Partial<typeof GPUBufferUsage> }).GPUBufferUsage;
  return {
    VERTEX: u?.VERTEX ?? GPU_BUFFER_USAGE_VERTEX,
    INDEX: u?.INDEX ?? GPU_BUFFER_USAGE_INDEX,
    STORAGE: u?.STORAGE ?? GPU_BUFFER_USAGE_STORAGE,
    UNIFORM: u?.UNIFORM ?? GPU_BUFFER_USAGE_UNIFORM,
    COPY_DST: u?.COPY_DST ?? GPU_BUFFER_USAGE_COPY_DST,
  };
}

export function computeFaunaHorizontalFrustum(
  ctx: FrameContext,
  outFrustum: { fwdS: number; fwdU: number; tanHalfFovX: number },
): FaunaHorizontalFrustum | null {
  const pitch = Number.isFinite(ctx.view.pitch) ? ctx.view.pitch : 0;
  const fovRad = Number.isFinite(ctx.view.fovRad) ? ctx.view.fovRad : 0;
  const aspect = ctx.width / ctx.height;
  if (Math.abs(pitch) <= 0.85 && fovRad > 0.05 && fovRad < 2.9 && aspect > 0.2 && aspect < 6) {
    const safeYaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
    const pitchWiden = 1 / Math.max(0.55, Math.cos(pitch));
    outFrustum.fwdS = Math.cos(safeYaw);
    outFrustum.fwdU = Math.sin(safeYaw);
    outFrustum.tanHalfFovX = Math.tan(fovRad * 0.5) * aspect * 1.22 * pitchWiden;
    return outFrustum;
  }
  return null;
}

export function syncFaunaFrameBuffers(
  device: GPUDevice,
  ctx: FrameContext,
  batch: FaunaRenderBatch,
  scratch: FaunaPackScratch,
  instanceU32: Uint32Array,
  uploadedInstanceU32: Uint32Array,
  uploadedInstanceCount: number,
  instanceBuffer: GPUBuffer,
  paramsData: Float32Array,
  paramsBuffer: GPUBuffer,
  drawDistanceM: number,
  reducedMotion: boolean,
  visible: number,
  outSync: Int32Array,
): void {
  const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
  // `paramsData` is a Float32Array: compare against the f32-rounded values, and freeze
  // `animTime = 0` under `reducedMotion` so stationary frames upload 0 bytes across timeS.
  const animTime = reducedMotion ? 0 : Math.fround(floorMod(timeS, 1024));
  // Match the packers' phaseOffset precedence. Only a live gait accumulates distance.
  const liveGait = batch.gaitPhase && !batch.phaseOffset;
  const motionMode = reducedMotion ? 0 : liveGait ? 1 : 2;
  const drawDist = Math.fround(drawDistanceM);
  const shadowDist = Math.fround(FAUNA_CONTACT_SHADOW_DIST_M);
  let uploadedBytes = 0;
  if (
    paramsData[0] !== animTime ||
    paramsData[1] !== motionMode ||
    paramsData[2] !== drawDist ||
    paramsData[3] !== shadowDist
  ) {
    paramsData[0] = animTime;
    paramsData[1] = motionMode;
    paramsData[2] = drawDist;
    paramsData[3] = shadowDist;
    device.queue.writeBuffer(paramsBuffer, 0, paramsData);
    uploadedBytes += paramsData.byteLength;
  }

  const floatCount = visible * FAUNA_INSTANCE_FLOATS;
  let instancesDirty = uploadedInstanceCount !== visible;
  if (!instancesDirty) {
    for (let w = 0; w < floatCount; w++) {
      if (instanceU32[w] !== uploadedInstanceU32[w]) {
        instancesDirty = true;
        break;
      }
    }
  }
  let nextUploadedCount = uploadedInstanceCount;
  if (instancesDirty) {
    device.queue.writeBuffer(instanceBuffer, 0, scratch.lodInstances, 0, floatCount);
    uploadedInstanceU32.set(instanceU32.subarray(0, floatCount), 0);
    nextUploadedCount = visible;
    uploadedBytes += visible * FAUNA_INSTANCE_BYTES;
  }

  outSync[0] = nextUploadedCount;
  outSync[1] = uploadedBytes;
}

export function packFaunaVisibleInstances(
  batch: FaunaRenderBatch,
  atlas: ModularFaunaAtlas | null,
  camPos: RingPos,
  yaw: number,
  ring: RingSpec,
  drawDistanceM: number,
  forcedLod: FaunaLodLevel | null,
  frustum: FaunaHorizontalFrustum | null,
  modularScratch: ModularDrawScratch,
  scratch: FaunaPackScratch,
): number {
  if (atlas?.hasActiveSlots) {
    return packModularFaunaInto(
      batch,
      atlas,
      camPos,
      yaw,
      ring,
      drawDistanceM,
      forcedLod,
      frustum,
      modularScratch,
      scratch.lodInstances,
      MAX_VISIBLE_FAUNA,
    );
  }
  const packed = packFaunaBatchInto(
    batch,
    camPos,
    yaw,
    ring,
    scratch,
    drawDistanceM,
    MAX_VISIBLE_FAUNA,
  );
  if (packed <= 0) return 0;
  return partitionFaunaInstancesByLod(
    scratch,
    camPos.h,
    FAUNA_LOD_DISTANCES_M[0],
    FAUNA_LOD_DISTANCES_M[1],
    forcedLod,
    frustum,
  );
}

export function hasValidFaunaFrameCtx(
  ctx: FrameContext,
  ring: RingSpec | null | undefined,
  batch: FaunaRenderBatch | null,
): batch is FaunaRenderBatch {
  return Boolean(
    ring &&
      ctx.frameUniforms &&
      ctx.view &&
      batch &&
      batch.count > 0 &&
      Number.isFinite(ctx.width) &&
      Number.isFinite(ctx.height) &&
      ctx.width >= 1 &&
      ctx.height >= 1,
  );
}
