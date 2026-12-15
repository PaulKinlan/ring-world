// Shared pipeline descriptor builders for OverviewSkirtPass (#266, #1090, #6149).
import { RENDER_TARGETS } from '@arcward/core';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { SKIRT_ANGULAR_SEGS, SKIRT_RADIAL_RINGS } from './geometry.ts';

const SKIRT_PRIMITIVE: GPUPrimitiveState = {
  topology: 'triangle-list',
  frontFace: 'ccw',
  cullMode: 'none',
};

const SKIRT_PREPASS_TARGETS: GPUColorTargetState[] = [
  { format: RENDER_TARGETS.normalRoughness.format },
  { format: RENDER_TARGETS.motion.format },
];

const SKIRT_COLOR_TARGETS: GPUColorTargetState[] = [{ format: SCENE_COLOR_FORMAT }];

interface BaseSkirtPipelines {
  readonly module: GPUShaderModule;
  readonly pipeline: GPURenderPipeline;
  readonly pipelineEqual: GPURenderPipeline;
  readonly prepassPipeline: GPURenderPipeline;
}

/** Builds the three unspecialized baseline pipelines (`greater`, `equal`, and `prepass`) concurrently. */
export async function createBaseSkirtPipelines(
  device: GPUDevice,
  pipelineLayout: GPUPipelineLayout,
  code: string,
  useF16: boolean,
): Promise<BaseSkirtPipelines> {
  const module = device.createShaderModule({
    label: useF16 ? 'horizon-skirt wgsl.f16' : 'horizon-skirt wgsl',
    code,
  });
  const vertBaseConstants = {
    ANGULAR_SEGS: SKIRT_ANGULAR_SEGS,
    RADIAL_RINGS: SKIRT_RADIAL_RINGS,
    SKIRT_USE_SPEC: 0,
  };
  const fragBaseConstants = { SKIRT_USE_SPEC: 0 };
  // Equal-depth pass only runs after fsPrepass populated depth, so discard is redundant and
  // disabling it restores hardware Early-Z/HSR (#6149).
  const fragEqualBaseConstants = { SKIRT_USE_SPEC: 0, SKIRT_ALLOW_DISCARD: 0 };
  const vertexState: GPUVertexState = { module, entryPoint: 'vs', constants: vertBaseConstants };
  const compile = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
    typeof device.createRenderPipelineAsync === 'function'
      ? device.createRenderPipelineAsync(desc)
      : Promise.resolve(device.createRenderPipeline(desc));

  const [pipeline, pipelineEqual, prepassPipeline] = await Promise.all([
    compile({
      label: 'horizon-skirt pipeline',
      layout: pipelineLayout,
      vertex: vertexState,
      fragment: {
        module,
        entryPoint: 'fs',
        constants: fragBaseConstants,
        targets: SKIRT_COLOR_TARGETS,
      },
      primitive: SKIRT_PRIMITIVE,
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
    }),
    compile({
      label: 'horizon-skirt pipeline.equal',
      layout: pipelineLayout,
      vertex: vertexState,
      fragment: {
        module,
        entryPoint: 'fs',
        constants: fragEqualBaseConstants,
        targets: SKIRT_COLOR_TARGETS,
      },
      primitive: SKIRT_PRIMITIVE,
      depthStencil: { format: SCENE_DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'equal' },
    }),
    compile({
      label: 'horizon-skirt pipeline.prepass',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vsPrepass', constants: vertBaseConstants },
      fragment: {
        module,
        entryPoint: 'fsPrepass',
        constants: fragBaseConstants,
        targets: SKIRT_PREPASS_TARGETS,
      },
      primitive: SKIRT_PRIMITIVE,
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
    }),
  ]);

  return { module, pipeline, pipelineEqual, prepassPipeline };
}

/** Builds a specialized prepass pipeline descriptor for `(hasWater, hasBands)` overrides. */
export function buildSpecializedSkirtPrepassDesc(
  pipelineLayout: GPUPipelineLayout,
  module: GPUShaderModule,
  idx: number,
  hasWater: boolean,
  hasBands: boolean,
): GPURenderPipelineDescriptor {
  const hasWaterBit = hasWater ? 1 : 0;
  const vertConstants = {
    ANGULAR_SEGS: SKIRT_ANGULAR_SEGS,
    RADIAL_RINGS: SKIRT_RADIAL_RINGS,
    SKIRT_USE_SPEC: 1,
    SKIRT_HAS_WATER: hasWaterBit,
  };
  const fragConstants: Record<string, number> = hasBands
    ? { SKIRT_USE_SPEC: 1, SKIRT_HAS_WATER: hasWaterBit }
    : { SKIRT_USE_SPEC: 1, SKIRT_HAS_WATER: hasWaterBit, SKIRT_ALLOW_DISCARD: 0 };
  return {
    label: `horizon-skirt pipeline.prepass.spec(${idx})`,
    layout: pipelineLayout,
    vertex: { module, entryPoint: 'vsPrepass', constants: vertConstants },
    fragment: {
      module,
      entryPoint: 'fsPrepass',
      constants: fragConstants,
      targets: SKIRT_PREPASS_TARGETS,
    },
    primitive: SKIRT_PRIMITIVE,
    depthStencil: { format: SCENE_DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater' },
  };
}

/** Builds specialized `greater` + `equal` color pipeline descriptors for `(hasAir, hasWater)`. */
export function buildSpecializedSkirtColorDescs(
  pipelineLayout: GPUPipelineLayout,
  module: GPUShaderModule,
  idx: number,
  hasAir: boolean,
  hasWater: boolean,
): [GPURenderPipelineDescriptor, GPURenderPipelineDescriptor] {
  const hasWaterBit = hasWater ? 1 : 0;
  const vertConstants = {
    ANGULAR_SEGS: SKIRT_ANGULAR_SEGS,
    RADIAL_RINGS: SKIRT_RADIAL_RINGS,
    SKIRT_USE_SPEC: 1,
    SKIRT_HAS_WATER: hasWaterBit,
  };
  const fragConstants = {
    SKIRT_USE_SPEC: 1,
    SKIRT_HAS_AIR: hasAir ? 1 : 0,
    SKIRT_HAS_WATER: hasWaterBit,
  };
  const vertex: GPUVertexState = { module, entryPoint: 'vs', constants: vertConstants };
  return [
    {
      label: `horizon-skirt pipeline.spec(${idx})`,
      layout: pipelineLayout,
      vertex,
      fragment: {
        module,
        entryPoint: 'fs',
        constants: fragConstants,
        targets: SKIRT_COLOR_TARGETS,
      },
      primitive: SKIRT_PRIMITIVE,
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
    },
    {
      label: `horizon-skirt pipeline.equal.spec(${idx})`,
      layout: pipelineLayout,
      vertex,
      fragment: {
        module,
        entryPoint: 'fs',
        constants: { ...fragConstants, SKIRT_ALLOW_DISCARD: 0 },
        targets: SKIRT_COLOR_TARGETS,
      },
      primitive: SKIRT_PRIMITIVE,
      depthStencil: { format: SCENE_DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'equal' },
    },
  ];
}
