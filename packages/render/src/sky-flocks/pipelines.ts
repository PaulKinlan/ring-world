import { RENDER_TARGETS } from '@arcward/core';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { SKY_BIRD_VERTEX_BYTES } from './placement.ts';

export async function compileSkyBirdPipelines(
  device: GPUDevice,
  module: GPUShaderModule,
  layout: GPUPipelineLayout,
) {
  const buffers: GPUVertexBufferLayout[] = [
    {
      arrayStride: SKY_BIRD_VERTEX_BYTES,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x4' },
        { shaderLocation: 1, offset: 16, format: 'float32x4' },
      ],
    },
  ];
  async function compile(stage: 'forward' | 'prepass' | 'equal', dither: boolean) {
    const prepass = stage === 'prepass';
    const desc: GPURenderPipelineDescriptor = {
      label: `sky-flocks-${stage}${dither ? '-dither' : ''}`,
      layout,
      vertex: {
        module,
        entryPoint: 'vsSkyBird',
        buffers,
        constants: { SF_PREPASS: prepass ? 1 : 0 },
      },
      fragment: {
        module,
        entryPoint: prepass ? 'fsSkyBirdDepth' : 'fsSkyBird',
        constants: { SF_ENABLE_DITHER: dither ? 1 : 0 },
        targets: prepass
          ? [
              { format: RENDER_TARGETS.normalRoughness.format },
              { format: RENDER_TARGETS.motion.format },
            ]
          : [{ format: SCENE_COLOR_FORMAT }],
      },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: stage !== 'equal',
        depthCompare: stage === 'equal' ? 'equal' : 'greater',
      },
      primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'cw' },
    };
    if (typeof device.createRenderPipelineAsync === 'function') {
      return device.createRenderPipelineAsync(desc).catch(() => device.createRenderPipeline(desc));
    }
    return device.createRenderPipeline(desc);
  }
  // Depth already contains the screen-door mask; the equal draw never needs discard.
  const [forward, forwardFade, depth, depthFade, equal] = await Promise.all([
    compile('forward', false),
    compile('forward', true),
    compile('prepass', false),
    compile('prepass', true),
    compile('equal', false),
  ]);
  return { forward, forwardFade, depth, depthFade, equal };
}
