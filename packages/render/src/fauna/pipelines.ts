import { RENDER_TARGETS } from '@arcward/core';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { FAUNA_VERTEX_BYTES } from './types.ts';

/** Share vertex state between the prepass and lit variants for exact depth equality. */
export async function compileFaunaPipelines(
  device: GPUDevice,
  code: string,
  layout: GPUPipelineLayout,
  depthLayout: GPUPipelineLayout,
) {
  const module = device.createShaderModule({ label: 'fauna', code });
  const litTargets = [{ format: SCENE_COLOR_FORMAT }];
  const depthFragment: GPUFragmentState = {
    module,
    entryPoint: 'fsFaunaPrepass',
    targets: [
      { format: RENDER_TARGETS.normalRoughness.format },
      { format: RENDER_TARGETS.motion.format },
    ],
  };
  const equalDepth: GPUDepthStencilState = {
    format: SCENE_DEPTH_FORMAT,
    depthWriteEnabled: false,
    depthCompare: 'equal',
  };
  const bodyDesc: GPURenderPipelineDescriptor = {
    label: 'fauna',
    layout,
    vertex: {
      module,
      entryPoint: 'vsFauna',
      buffers: [
        {
          arrayStride: FAUNA_VERTEX_BYTES,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x4' },
            { shaderLocation: 1, offset: 16, format: 'float32x4' },
            { shaderLocation: 2, offset: 32, format: 'float32x4' },
          ],
        },
      ],
    },
    fragment: { module, entryPoint: 'fsFauna', targets: litTargets },
    depthStencil: { format: SCENE_DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater' },
    primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'cw' },
  };
  const constants = { FAUNA_IS_FAR: 1 };
  const farDesc: GPURenderPipelineDescriptor = {
    ...bodyDesc,
    label: 'fauna-far',
    vertex: { ...bodyDesc.vertex, constants },
    fragment: { module, entryPoint: 'fsFauna', targets: litTargets, constants },
  };
  const shadowDesc: GPURenderPipelineDescriptor = {
    label: 'fauna-contact-shadow',
    layout,
    vertex: { module, entryPoint: 'vsFaunaShadow' },
    fragment: {
      module,
      entryPoint: 'fsFaunaShadow',
      targets: [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ],
    },
    depthStencil: {
      format: SCENE_DEPTH_FORMAT,
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  };
  const compile = (desc: GPURenderPipelineDescriptor) =>
    typeof device.createRenderPipelineAsync === 'function'
      ? device.createRenderPipelineAsync(desc)
      : device.createRenderPipeline(desc);
  const [body, far, shadow, depth, depthFar, equal, equalFar] = await Promise.all([
    compile(bodyDesc),
    compile(farDesc),
    compile(shadowDesc),
    compile({ ...bodyDesc, label: 'fauna-prepass', layout: depthLayout, fragment: depthFragment }),
    compile({
      ...farDesc,
      label: 'fauna-prepass-far',
      layout: depthLayout,
      fragment: depthFragment,
    }),
    compile({ ...bodyDesc, label: 'fauna-equal', depthStencil: equalDepth }),
    compile({ ...farDesc, label: 'fauna-equal-far', depthStencil: equalDepth }),
  ]);
  return { body, far, shadow, depth, depthFar, equal, equalFar };
}
