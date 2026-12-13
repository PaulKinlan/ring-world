// Composed WGSL shader strings for WaterPass (lit/prepass surface + underwater overlay).
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { REFLECTION_AT_WGSL } from '../reflections/pass.ts';
import { SEASON_LOOK_WGSL } from '../season-look/index.ts';
import { composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import waterBodyWgsl from './water.wgsl?raw';

export const WATER_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  SEASON_LOOK_WGSL,
  OCTAHEDRAL_WGSL,
  REFLECTION_AT_WGSL,
  waterBodyWgsl,
);

export const WATER_SHADER_F16_WGSL = `enable f16;\n${WATER_SHADER_WGSL.replace(
  'alias wf16 = f32;\nalias wvec2 = vec2<f32>;\nalias wvec3 = vec3<f32>;\nalias wvec4 = vec4<f32>;',
  'alias wf16 = f16;\nalias wvec2 = vec2<f16>;\nalias wvec3 = vec3<f16>;\nalias wvec4 = vec4<f16>;',
)}`;

export const UNDERWATER_FOG_WGSL = /* wgsl */ `
struct UnderwaterParams {
  // xyz: absorptionPerM, w: submersionDepthM
  absorptionAndDepth: vec4<f32>,
  // xyz: deep underwater scatter tint (linear), w: nearM
  tintAndNear: vec4<f32>,
  // xyz: emissiveRGB, w: sunVis (0..1)
  emissiveAndSun: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uw: UnderwaterParams;
@group(0) @binding(1) var depthTex: texture_depth_2d;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(i & 2u) * 2.0 - 1.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(depthTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(pos.xy), vec2<i32>(0), max(vec2<i32>(0), dims - vec2<i32>(1)));
  let rawD = textureLoad(depthTex, px, 0);
  let distM = select(120.0, min(120.0, uw.tintAndNear.w / max(rawD, 1e-6)), rawD > 0.0);
  let meanAbs = max(0.08, (uw.absorptionAndDepth.x + uw.absorptionAndDepth.y + uw.absorptionAndDepth.z) * 0.42);
  let depthAtten = exp(-uw.absorptionAndDepth.w * 0.09);
  let fog = 1.0 - exp(-distM * meanAbs);
  let lightGain = (0.18 + 0.82 * uw.emissiveAndSun.w) * depthAtten;
  let col = uw.tintAndNear.xyz * lightGain + uw.emissiveAndSun.xyz * 0.85;
  let alpha = clamp(0.18 + fog * 0.80, 0.0, 0.96);
  return vec4<f32>(col, alpha);
}
`;

export function drawWaterLitMesh(
  pass: GPURenderPassEncoder,
  indexBuffer: GPUBuffer,
  prepassMidIndexBuffer: GPUBuffer | null,
  coarseIndexBuffer: GPUBuffer | null,
  indexCount: number,
  prepassMidIndexCount: number,
  coarseIndexCount: number,
  nearCount: number,
  midCount: number,
  midLitCount: number,
  coarseCount: number,
): void {
  const fineCount = nearCount + midCount + midLitCount;
  if (fineCount > 0) {
    if (prepassMidIndexBuffer && (midCount > 0 || midLitCount > 0)) {
      if (nearCount > 0) {
        pass.setIndexBuffer(indexBuffer, 'uint16');
        pass.drawIndexed(indexCount, nearCount, 0, 0, 0);
      }
      if (midCount > 0) {
        pass.setIndexBuffer(prepassMidIndexBuffer, 'uint16');
        pass.drawIndexed(prepassMidIndexCount, midCount, 0, 0, nearCount);
      }
      if (midLitCount > 0) {
        if (coarseIndexBuffer) {
          pass.setIndexBuffer(coarseIndexBuffer, 'uint16');
          pass.drawIndexed(coarseIndexCount, midLitCount, 0, 0, nearCount + midCount);
        } else {
          pass.setIndexBuffer(prepassMidIndexBuffer, 'uint16');
          pass.drawIndexed(prepassMidIndexCount, midLitCount, 0, 0, nearCount + midCount);
        }
      }
    } else {
      pass.setIndexBuffer(indexBuffer, 'uint16');
      pass.drawIndexed(indexCount, fineCount, 0, 0, 0);
    }
  }
  if (coarseCount > 0 && coarseIndexBuffer) {
    pass.setIndexBuffer(coarseIndexBuffer, 'uint16');
    pass.drawIndexed(coarseIndexCount, coarseCount, 0, 0, fineCount);
  }
}

export interface WaterBindGroupSlot {
  group: GPUBindGroup | null;
  uniforms: GPUBuffer | null;
  bed: GPUTextureView | null;
  meta: GPUTextureView | null;
  sceneCopy: GPUTextureView | null;
  reflection: GPUTextureView | null;
  probe: GPUTextureView | null;
}

export function safeDestroy(resource: { destroy(): void } | null): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device destroy errors so remaining handles still clear.
  }
}

export function emptyBindGroupSlot(): WaterBindGroupSlot {
  return {
    group: null,
    uniforms: null,
    bed: null,
    meta: null,
    sceneCopy: null,
    reflection: null,
    probe: null,
  };
}
