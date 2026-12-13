// Billboard shader composition and pipeline compilation for `ExplorerAvatarsPass`.
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import avatarsBodyWgsl from './avatars.wgsl?raw';

const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;

const AVATAR_F32_ALIASES = [
  'alias avf16 = f32;',
  'alias avvec2 = vec2<f32>;',
  'alias avvec3 = vec3<f32>;',
  'alias avvec4 = vec4<f32>;',
].join('\n');
const AVATAR_F16_ALIASES = [
  'enable f16;',
  'alias avf16 = f16;',
  'alias avvec2 = vec2<f16>;',
  'alias avvec3 = vec3<f16>;',
  'alias avvec4 = vec4<f16>;',
].join('\n');

/** Builds composed `ExplorerAvatarsPass` WGSL with optional hardware `shader-f16` ALU. */
export function buildExplorerAvatarsShaderWgsl(useF16 = false): string {
  return `${useF16 ? AVATAR_F16_ALIASES : AVATAR_F32_ALIASES}\n${FRAME_UNIFORMS_WGSL}\n${CYLINDER_MATH_WGSL}\n${avatarsBodyWgsl}`;
}

export const EXPLORER_AVATARS_SHADER_WGSL = buildExplorerAvatarsShaderWgsl(false);
export const EXPLORER_AVATARS_SHADER_F16_WGSL = buildExplorerAvatarsShaderWgsl(true);

function compileAvatarPipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : Promise.resolve(device.createRenderPipeline(desc));
}

export async function createBillboardPipelines(device: GPUDevice): Promise<{
  readonly layout: GPUBindGroupLayout;
  readonly depthless: GPURenderPipeline;
  readonly readOnlyDepth: GPURenderPipeline;
  readonly useF16: boolean;
}> {
  const layout = device.createBindGroupLayout({
    label: 'explorer-avatars',
    entries: [
      { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
      {
        binding: 1,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
      { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      {
        binding: 3,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        texture: { sampleType: 'depth' },
      },
    ],
  });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const targets: GPUColorTargetState[] = [
    {
      format: SCENE_COLOR_FORMAT,
      blend: {
        color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
        alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
      },
    },
  ];
  const compilePair = async (tryF16: boolean): Promise<[GPURenderPipeline, GPURenderPipeline]> => {
    const module = device.createShaderModule({
      label: tryF16 ? 'explorer-avatars.f16' : 'explorer-avatars',
      code: tryF16 ? EXPLORER_AVATARS_SHADER_F16_WGSL : EXPLORER_AVATARS_SHADER_WGSL,
    });
    const depthlessDesc: GPURenderPipelineDescriptor = {
      label: tryF16 ? 'explorer-avatars.f16' : 'explorer-avatars',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs', constants: { AV_HW_DEPTH: 0 } },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: { AV_HW_DEPTH: 0 },
        targets,
      },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
    };
    const roDesc: GPURenderPipelineDescriptor = {
      ...depthlessDesc,
      label: tryF16 ? 'explorer-avatars.f16 (ro-depth, hw-z)' : 'explorer-avatars (ro-depth, hw-z)',
      vertex: { module, entryPoint: 'vs', constants: { AV_HW_DEPTH: 1 } },
      fragment: {
        module,
        entryPoint: 'fs',
        constants: { AV_HW_DEPTH: 1 },
        targets,
      },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      },
    };
    return await Promise.all([
      compileAvatarPipeline(device, depthlessDesc),
      compileAvatarPipeline(device, roDesc),
    ]);
  };

  let useF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
  let depthless: GPURenderPipeline;
  let readOnlyDepth: GPURenderPipeline;
  try {
    [depthless, readOnlyDepth] = await compilePair(useF16);
  } catch (err) {
    if (!useF16) throw err;
    useF16 = false;
    [depthless, readOnlyDepth] = await compilePair(false);
  }
  return { layout, depthless, readOnlyDepth, useF16 };
}
