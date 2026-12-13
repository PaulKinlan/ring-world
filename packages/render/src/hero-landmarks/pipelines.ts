// Shader composition, M1.5 prepass + lit pipelines, and GPU buffer lifecycle for HeroLandmarksPass (#5716).
import { FRAME_UNIFORMS_WGSL, RENDER_TARGETS } from '@arcward/core';
import { AmbientResources, ambientSampleWgsl } from '../ambient/resources.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { CYLINDER_MATH_WGSL, composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import landmarksBodyWgsl from './landmarks.wgsl?raw';
import { buildAllHeroLandmarkMeshes } from './meshes.ts';
import {
  HERO_LANDMARK_INSTANCE_BYTES,
  HERO_LANDMARK_MAX_VISIBLE,
  HERO_LANDMARK_VERTEX_BYTES,
  type HeroLandmarkMeshRange,
} from './placement.ts';

const HL_F32_ALIASES = [
  'alias hlf16 = f32;',
  'alias hlvec2 = vec2<f32>;',
  'alias hlvec3 = vec3<f32>;',
  'alias hlvec4 = vec4<f32>;',
].join('\n');

const HL_F16_ALIASES = [
  'enable f16;',
  'alias hlf16 = f16;',
  'alias hlvec2 = vec2<f16>;',
  'alias hlvec3 = vec3<f16>;',
  'alias hlvec4 = vec4<f16>;',
].join('\n');

// Safe numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_INDEX = 0x10;
const GPU_USAGE_VERTEX = 0x20;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const HL_PARAMS_BYTES = 16;

/**
 * Composes WGSL for `HeroLandmarksPass`, enabling `shader-f16` packed varyings & shadow sampling
 * when supported by the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildHeroLandmarksShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? HL_F16_ALIASES : HL_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    OCTAHEDRAL_WGSL,
    shadowAtWgsl(1, useF16),
    ambientSampleWgsl(2),
    landmarksBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const HERO_LANDMARKS_SHADER_WGSL = buildHeroLandmarksShaderWgsl(false);

/** Full composed `shader-f16` WGSL shader source for hardware `shader-f16` devices. */
export const HERO_LANDMARKS_SHADER_F16_WGSL = buildHeroLandmarksShaderWgsl(true);

/** Hue-preserving HDR ceiling enforced in `landmarks.wgsl` (`clampLandmarkHdr`). */
export const HERO_LANDMARKS_HDR_CAP = 8.0;

export interface HeroLandmarksGpuResources {
  readonly device: GPUDevice;
  readonly usingF16: boolean;
  readonly layout: GPUBindGroupLayout;
  readonly prepassSolid: GPURenderPipeline;
  readonly prepassFade: GPURenderPipeline;
  readonly litSolid: GPURenderPipeline;
  readonly litFade: GPURenderPipeline;
  readonly litEqual: GPURenderPipeline;
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly instanceBuffer: GPUBuffer;
  readonly paramsBuffer: GPUBuffer;
  readonly meshRanges: readonly HeroLandmarkMeshRange[];
  readonly shadows: ShadowResources;
  readonly ambient: AmbientResources;
}

function compilePipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : Promise.resolve(device.createRenderPipeline(desc));
}

export function destroyHeroLandmarksGpu(res: HeroLandmarksGpuResources | null): void {
  if (!res) return;
  try {
    res.vertexBuffer.destroy();
  } catch {}
  try {
    res.indexBuffer.destroy();
  } catch {}
  try {
    res.instanceBuffer.destroy();
  } catch {}
  try {
    res.paramsBuffer.destroy();
  } catch {}
  try {
    res.shadows.release();
  } catch {}
  try {
    res.ambient.release();
  } catch {}
}

export async function initHeroLandmarksGpu(
  device: GPUDevice,
  shouldAbort: () => boolean,
): Promise<HeroLandmarksGpuResources | null> {
  let vertexBuffer: GPUBuffer | null = null;
  let indexBuffer: GPUBuffer | null = null;
  let instanceBuffer: GPUBuffer | null = null;
  let paramsBuffer: GPUBuffer | null = null;
  let shadows: ShadowResources | null = null;
  let ambient: AmbientResources | null = null;

  try {
    const atlas = buildAllHeroLandmarkMeshes();
    const usingF16 =
      typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const module = device.createShaderModule({
      label: 'hero-landmarks',
      code: usingF16 ? HERO_LANDMARKS_SHADER_F16_WGSL : HERO_LANDMARKS_SHADER_WGSL,
    });

    const layout = device.createBindGroupLayout({
      label: 'hero-landmarks',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    shadows = ShadowResources.acquire(device);
    ambient = AmbientResources.acquire(device);

    const prepassLayout = device.createPipelineLayout({
      label: 'hero-landmarks-prepass',
      bindGroupLayouts: [layout],
    });
    const litLayout = device.createPipelineLayout({
      label: 'hero-landmarks',
      bindGroupLayouts: [layout, shadows.layout, ambient.layout],
    });

    const vertex: GPUVertexState = {
      module,
      entryPoint: 'vsHeroLandmark',
      buffers: [
        {
          arrayStride: HERO_LANDMARK_VERTEX_BYTES,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x4' },
            { shaderLocation: 1, offset: 16, format: 'float32x4' },
          ],
        },
      ],
    };
    const primitive: GPUPrimitiveState = {
      topology: 'triangle-list',
      cullMode: 'back',
      frontFace: 'cw',
    };
    const writeDepth: GPUDepthStencilState = {
      format: SCENE_DEPTH_FORMAT,
      depthWriteEnabled: true,
      depthCompare: 'greater',
    };
    const equalDepth: GPUDepthStencilState = {
      format: SCENE_DEPTH_FORMAT,
      depthWriteEnabled: false,
      depthCompare: 'equal',
    };
    const prepassTargets: GPUColorTargetState[] = [
      { format: RENDER_TARGETS.normalRoughness.format },
      { format: RENDER_TARGETS.motion.format },
    ];
    const litTargets: GPUColorTargetState[] = [{ format: SCENE_COLOR_FORMAT }];

    const [prepassSolid, prepassFade, litSolid, litFade, litEqual] = await Promise.all([
      compilePipeline(device, {
        label: 'hero-landmarks.prepass',
        layout: prepassLayout,
        vertex,
        fragment: { module, entryPoint: 'fsHeroLandmarkPrepass', targets: prepassTargets },
        depthStencil: writeDepth,
        primitive,
      }),
      compilePipeline(device, {
        label: 'hero-landmarks.prepass.fade',
        layout: prepassLayout,
        vertex,
        fragment: { module, entryPoint: 'fsHeroLandmarkPrepassFade', targets: prepassTargets },
        depthStencil: writeDepth,
        primitive,
      }),
      compilePipeline(device, {
        label: 'hero-landmarks',
        layout: litLayout,
        vertex,
        fragment: { module, entryPoint: 'fsHeroLandmark', targets: litTargets },
        depthStencil: writeDepth,
        primitive,
      }),
      compilePipeline(device, {
        label: 'hero-landmarks.fade',
        layout: litLayout,
        vertex,
        fragment: { module, entryPoint: 'fsHeroLandmarkFade', targets: litTargets },
        depthStencil: writeDepth,
        primitive,
      }),
      compilePipeline(device, {
        label: 'hero-landmarks.equal',
        layout: litLayout,
        vertex,
        fragment: { module, entryPoint: 'fsHeroLandmark', targets: litTargets },
        depthStencil: equalDepth,
        primitive,
      }),
    ]);

    if (shouldAbort()) {
      shadows.release();
      ambient.release();
      return null;
    }

    vertexBuffer = device.createBuffer({
      label: 'hero-landmarks-vertices',
      size: atlas.vertices.byteLength,
      usage: GPU_USAGE_VERTEX | GPU_USAGE_COPY_DST,
    });
    device.queue.writeBuffer(vertexBuffer, 0, atlas.vertices as Float32Array<ArrayBuffer>);

    indexBuffer = device.createBuffer({
      label: 'hero-landmarks-indices',
      size: atlas.indices.byteLength,
      usage: GPU_USAGE_INDEX | GPU_USAGE_COPY_DST,
    });
    device.queue.writeBuffer(indexBuffer, 0, atlas.indices as Uint32Array<ArrayBuffer>);

    instanceBuffer = device.createBuffer({
      label: 'hero-landmarks-instances',
      size: HERO_LANDMARK_MAX_VISIBLE * HERO_LANDMARK_INSTANCE_BYTES,
      usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
    });
    paramsBuffer = device.createBuffer({
      label: 'hero-landmarks-params',
      size: HL_PARAMS_BYTES,
      usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
    });

    if (shouldAbort()) {
      vertexBuffer.destroy();
      indexBuffer.destroy();
      instanceBuffer.destroy();
      paramsBuffer.destroy();
      shadows.release();
      ambient.release();
      return null;
    }

    return {
      device,
      usingF16,
      layout,
      prepassSolid,
      prepassFade,
      litSolid,
      litFade,
      litEqual,
      vertexBuffer,
      indexBuffer,
      instanceBuffer,
      paramsBuffer,
      meshRanges: atlas.ranges,
      shadows,
      ambient,
    };
  } catch (err) {
    try {
      vertexBuffer?.destroy();
    } catch {}
    try {
      indexBuffer?.destroy();
    } catch {}
    try {
      instanceBuffer?.destroy();
    } catch {}
    try {
      paramsBuffer?.destroy();
    } catch {}
    try {
      shadows?.release();
    } catch {}
    try {
      ambient?.release();
    } catch {}
    throw err;
  }
}
