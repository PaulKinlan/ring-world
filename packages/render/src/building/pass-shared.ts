// Shared WGSL composition, WebGPU descriptors, pipeline constants, and cleanup helpers for BuildingPass.
import { FRAME_UNIFORMS_WGSL, type FrameContext } from '@arcward/core';
import { ambientSampleWgsl } from '../ambient/resources.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import buildingBodyWgsl from './building.wgsl?raw';
import { BUILDING_FLAG, BUILDING_VERTEX_BYTES } from './types.ts';

/** Feature flag gating modular building structures (`?flags=building`). */
export const flag = BUILDING_FLAG;

const BLDG_F32_ALIASES = [
  'alias b_f = f32;',
  'alias b_v2 = vec2<f32>;',
  'alias b_v3 = vec3<f32>;',
  'alias b_v4 = vec4<f32>;',
].join('\n');
const BLDG_F16_ALIASES = [
  'enable f16;',
  'alias b_f = f16;',
  'alias b_v2 = vec2<f16>;',
  'alias b_v3 = vec3<f16>;',
  'alias b_v4 = vec4<f16>;',
].join('\n');

/** Builds `BuildingPass` WGSL source with optional `shader-f16` color-ALU precision. */
export function buildBuildingShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? BLDG_F16_ALIASES : BLDG_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    shadowAtWgsl(1, useF16),
    ambientSampleWgsl(2),
    buildingBodyWgsl,
  );
}

export const BUILDING_SHADER_WGSL = buildBuildingShaderWgsl(false);
export const BUILDING_SHADER_F16_WGSL = buildBuildingShaderWgsl(true);

/** Hue-preserving linear HDR radiance ceiling for sunlit masonry/alloy specular & hearth beacons. */
export const BUILDING_HDR_CAP = 3.2;

export interface BuildingPassOptions {
  /** Freezes hearth beacon warmth breathing for `prefers-reduced-motion: reduce`. */
  readonly reducedMotion?: boolean;
  /** Optional initial draw distance override (metres, clamped to `[60, 800]`). */
  readonly drawDistanceM?: number;
}

export const BUILDING_PARAMS_BYTES = 16;
export const SPEC_SLOT_COUNT = 64;
export const DEFAULT_SPEC_KEY = 15;

export const GPU_STAGE_VERTEX = 0x1;
export const GPU_STAGE_FRAGMENT = 0x2;
export const GPU_USAGE_COPY_DST = 0x08;
export const GPU_USAGE_INDEX = 0x10;
export const GPU_USAGE_VERTEX = 0x20;
export const GPU_USAGE_UNIFORM = 0x40;
export const GPU_USAGE_STORAGE = 0x80;

export function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export function safeRelease(resource: { release(): void } | null | undefined): void {
  try {
    resource?.release();
  } catch {
    // Ignore teardown errors on already-released shared GPU resources.
  }
}

export const VERTEX_BUFFERS: GPUVertexBufferLayout[] = [
  {
    arrayStride: BUILDING_VERTEX_BYTES,
    stepMode: 'vertex',
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x4' },
      { shaderLocation: 1, offset: 16, format: 'float32x4' },
    ],
  },
];

export const COLOR_TARGETS: GPUColorTargetState[] = [{ format: SCENE_COLOR_FORMAT }];

const GHOST_COLOR_TARGETS: GPUColorTargetState[] = [
  {
    format: SCENE_COLOR_FORMAT,
    blend: {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    },
  },
];

export const PRIMITIVE_STATE: GPUPrimitiveState = {
  topology: 'triangle-list',
  frontFace: 'cw',
  cullMode: 'back',
};

export const DEPTH_STENCIL_STATE: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: true,
  depthCompare: 'greater',
};

// `greater-equal` keeps ghosts visible when aimed directly at an already-placed identical part.
const GHOST_DEPTH_STENCIL_STATE: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'greater-equal',
};

export function hasValidBuildingEncodeContext(ctx: FrameContext): boolean {
  return Boolean(
    ctx?.view &&
      ctx.frameUniforms &&
      Number.isFinite(ctx.width) &&
      Number.isFinite(ctx.height) &&
      ctx.width >= 1 &&
      ctx.height >= 1,
  );
}

export function buildBuildingSpecPipelineDesc(
  pipeLayout: GPUPipelineLayout,
  mod: GPUShaderModule,
  specKey: number,
  hasAmbient: boolean,
  hasWeathering: boolean,
  hasBeacon: boolean,
  hasPitch: boolean,
  uniformScale: boolean,
  largeRing: boolean,
): GPURenderPipelineDescriptor {
  return {
    label: `building-s${specKey}`,
    layout: pipeLayout,
    vertex: {
      module: mod,
      entryPoint: 'vsBuilding',
      constants: {
        BLDG_HAS_BEACON: hasBeacon ? 1 : 0,
        BLDG_HAS_PITCH: hasPitch ? 1 : 0,
        BLDG_UNIFORM_SCALE: uniformScale ? 1 : 0,
        BLDG_LARGE_RING: largeRing ? 1 : 0,
      },
      buffers: VERTEX_BUFFERS,
    },
    fragment: {
      module: mod,
      entryPoint: 'fsBuilding',
      constants: {
        BLDG_HAS_AMBIENT: hasAmbient ? 1 : 0,
        BLDG_HAS_WEATHERING: hasWeathering ? 1 : 0,
        BLDG_HAS_BEACON: hasBeacon ? 1 : 0,
      },
      targets: COLOR_TARGETS,
    },
    primitive: PRIMITIVE_STATE,
    depthStencil: DEPTH_STENCIL_STATE,
  };
}

export function buildBuildingGhostPipelineDesc(
  pipeLayout: GPUPipelineLayout,
  mod: GPUShaderModule,
  largeRing: boolean,
): GPURenderPipelineDescriptor {
  return {
    label: largeRing ? 'building-ghost-lr' : 'building-ghost',
    layout: pipeLayout,
    vertex: {
      module: mod,
      entryPoint: 'vsBuilding',
      constants: {
        BLDG_HAS_BEACON: 0,
        BLDG_HAS_PITCH: 1,
        BLDG_UNIFORM_SCALE: 0,
        BLDG_LARGE_RING: largeRing ? 1 : 0,
      },
      buffers: VERTEX_BUFFERS,
    },
    fragment: {
      module: mod,
      entryPoint: 'fsBuilding',
      constants: { BLDG_HAS_AMBIENT: 0, BLDG_HAS_WEATHERING: 0, BLDG_HAS_BEACON: 0 },
      targets: GHOST_COLOR_TARGETS,
    },
    primitive: PRIMITIVE_STATE,
    depthStencil: GHOST_DEPTH_STENCIL_STATE,
  };
}
