// WGSL composition and static WebGPU pipeline state descriptors for InscriptionPass.
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { SKY_LIGHT_WGSL } from '../sky/light-compat.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import inscriptionsBodyWgsl from './inscriptions.wgsl?raw';

/** Builds the inscriptions OBB decal WGSL shader (pure `f32` fallback or optional `shader-f16` hybrid). */
export function buildInscriptionsShaderWgsl(useShaderF16 = false): string {
  const body = useShaderF16
    ? inscriptionsBodyWgsl
        .replace('alias insf16 = f32;', 'alias insf16 = f16;')
        .replace('alias insvec3 = vec3<f32>;', 'alias insvec3 = vec3<f16>;')
    : inscriptionsBodyWgsl;
  const composed = composeWgsl(
    FRAME_UNIFORMS_WGSL,
    DEPTH_RECONSTRUCT_WGSL,
    OCTAHEDRAL_WGSL,
    SKY_LIGHT_WGSL,
    body,
  );
  return useShaderF16 ? `enable f16;\n${composed}` : composed;
}

/** Full composed pure-`f32` WGSL shader source. */
export const INSCRIPTIONS_SHADER_WGSL = buildInscriptionsShaderWgsl(false);

/** Full composed `shader-f16` WGSL shader source for Apple Metal 3 / f16-capable GPUs. */
export const INSCRIPTIONS_SHADER_F16_WGSL = buildInscriptionsShaderWgsl(true);

/** Hue-preserving HDR radiance cap (matches WGSL `INSC_HDR_CAP`). */
export const INSCRIPTIONS_HDR_CAP = 1.65;

export const COLOR_TARGET_STATE: GPUColorTargetState = {
  format: SCENE_COLOR_FORMAT,
  blend: {
    color: {
      srcFactor: 'src-alpha',
      dstFactor: 'one-minus-src-alpha',
      operation: 'add',
    },
    alpha: {
      srcFactor: 'one',
      dstFactor: 'one-minus-src-alpha',
      operation: 'add',
    },
  },
};

export const PRIMITIVE_STATE: GPUPrimitiveState = {
  topology: 'triangle-list',
  frontFace: 'ccw',
  // `batch.ts` builds `bitangent = cross(normal, tangent)` (det +1, the opposite handedness
  // to world-markings), which flips the cube winding: `cullMode: 'back'` drops the OBB's
  // near faces and keeps its far faces, which pass reversed-Z `less-equal` behind the surface.
  cullMode: 'back',
};

export const DEPTH_STENCIL_STATE: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'less-equal',
};
