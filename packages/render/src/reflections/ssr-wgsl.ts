// WGSL shader assembly and specialization helpers for SSR and Hi-Z compute passes (docs/tasks/render-reflections.md).
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { type HdrRgbStorageFormat, MAX_RG11B10_FLOAT } from '../device/capabilities.ts';
import { composeWgsl } from '../wgsl/compose.ts';
import { DEPTH_RECONSTRUCT_WGSL } from '../wgsl/depth.ts';
import { OCTAHEDRAL_WGSL } from '../wgsl/octahedral.ts';
import hizWgsl from './hiz.wgsl?raw';
import ssrBodyWgsl from './ssr.wgsl?raw';
import {
  buildSsrClassifyWgsl,
  SSR_CLASSIFY_SUBGROUP_WGSL,
  SSR_CLASSIFY_WGSL,
} from './ssr-classify-wgsl.ts';
import {
  buildSsrResolveWgsl,
  OPAQUE_COMPOSITE_WGSL,
  SSR_RESOLVE_F16_WGSL,
  SSR_RESOLVE_WGSL,
} from './ssr-resolve-wgsl.ts';

export {
  buildSsrClassifyWgsl,
  buildSsrResolveWgsl,
  OPAQUE_COMPOSITE_WGSL,
  SSR_CLASSIFY_SUBGROUP_WGSL,
  SSR_CLASSIFY_WGSL,
  SSR_RESOLVE_F16_WGSL,
  SSR_RESOLVE_WGSL,
};

export const HIZ_WGSL = hizWgsl;
export const SSR_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  OCTAHEDRAL_WGSL,
  DEPTH_RECONSTRUCT_WGSL,
  ssrBodyWgsl,
);

function replaceExactOnce(src: string, target: string, replacement: string): string {
  const idx = src.indexOf(target);
  if (idx < 0) {
    throw new Error(`buildSsrWgsl missing expected WGSL slice: ${target.slice(0, 64)}`);
  }
  return `${src.slice(0, idx)}${replacement}${src.slice(idx + target.length)}`;
}

const SSR_STORAGE_DECL = 'var rawOut: texture_storage_2d<rgba16float, write>;';

/**
 * Returns the SSR compute WGSL module, optionally enabling half-precision (`shader-f16`) on
 * HDR probe/color blending while keeping ray marching, depth, and fade math in `f32`,
 * optionally switching `rawOut` to `rg11b10ufloat` (`-50%` VRAM & bandwidth on RGB-only wet opaque),
 * and optionally enabling `subgroups` to coalesce `csWetOpaqueSsr` `wetFlag` atomic checks.
 */
export function buildSsrWgsl(
  useShaderF16: boolean,
  storageFormat: HdrRgbStorageFormat = 'rgba16float',
  useSubgroups = false,
): string {
  const applyFormat = (src: string): string => {
    if (storageFormat !== 'rg11b10ufloat') return src;
    if (!src.includes('65504.0')) {
      throw new Error('buildSsrWgsl missing expected sanitizeSsrRgb 65504.0 clamp');
    }
    return replaceExactOnce(
      src,
      SSR_STORAGE_DECL,
      'var rawOut: texture_storage_2d<rg11b10ufloat, write>;',
    ).replaceAll('65504.0', MAX_RG11B10_FLOAT.toFixed(1));
  };
  const applySubgroups = (src: string): string => {
    if (!useSubgroups) return src;
    let sg = `enable subgroups;\n${src}`;
    if (sg.startsWith('enable subgroups;\nenable f16;\n')) {
      sg = `enable f16;\nenable subgroups;\n${sg.slice('enable subgroups;\nenable f16;\n'.length)}`;
    }
    sg = replaceExactOnce(
      sg,
      `fn csWetOpaqueSsr(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
)`,
      `fn csWetOpaqueSsr(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(subgroup_invocation_id) sgId: u32,
)`,
    );
    sg = replaceExactOnce(
      sg,
      `  if (threadWet && atomicLoad(&wetFlag) == 0u) {
    atomicStore(&wetFlag, 1u);
  }`,
      `  if (subgroupAny(threadWet) && sgId == 0u && atomicLoad(&wetFlag) == 0u) {
    atomicStore(&wetFlag, 1u);
  }`,
    );
    return sg;
  };
  if (!useShaderF16) return applySubgroups(applyFormat(SSR_WGSL));
  let code = `enable f16;\n${SSR_WGSL}`;
  code = replaceExactOnce(
    code,
    `fn sampleProbe(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
  let uv = octEncode(dir);
  let lod = clamp(roughness, 0.0, 1.0) * sp.hiz.z;
  return sanitizeSsrRgb(textureSampleLevel(probeTex, probeSampler, uv, lod).rgb);
}`,
    `fn sampleProbe(dir: vec3<f32>, roughness: f32) -> vec3<f16> {
  let uv = octEncode(dir);
  let lod = clamp(roughness, 0.0, 1.0) * sp.hiz.z;
  return vec3<f16>(sanitizeSsrRgb(textureSampleLevel(probeTex, probeSampler, uv, lod).rgb));
}`,
  );
  code = replaceExactOnce(
    code,
    `  if (probeOnlyFlag || roughFade <= 0.002) {
    let viewRayProbe = normalize(unprojectReversedZ(ndc, 1.0, frame.invViewProj));
    var reflProbe = reflect(viewRayProbe, waveN);
    reflProbe.z = max(reflProbe.z, 0.004);
    reflProbe = normalize(reflProbe);
    let probeCol = sampleProbe(reflProbe, roughness);
    textureStore(rawOut, outPx, vec4<f32>(probeCol, 0.0));
    return;
  }`,
    `  if (probeOnlyFlag || roughFade <= 0.002) {
    let viewRayProbe = normalize(unprojectReversedZ(ndc, 1.0, frame.invViewProj));
    var reflProbe = reflect(viewRayProbe, waveN);
    reflProbe.z = max(reflProbe.z, 0.004);
    reflProbe = normalize(reflProbe);
    let probeCol = sampleProbe(reflProbe, roughness);
    textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(probeCol), 0.0));
    return;
  }`,
  );
  code = replaceExactOnce(
    code,
    `  if (originDist < 0.0 || baseWeight <= 0.002) {
    let probeCol = sampleProbe(reflDir, roughness);
    textureStore(rawOut, outPx, vec4<f32>(probeCol, 0.0));
    return;
  }`,
    `  if (originDist < 0.0 || baseWeight <= 0.002) {
    let probeCol = sampleProbe(reflDir, roughness);
    textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(probeCol), 0.0));
    return;
  }`,
  );
  code = replaceExactOnce(
    code,
    `  var outCol: vec3<f32>;
  if (hit.w > 0.5 && hit.z >= 0.999) {
    outCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
  } else if (hit.w > 0.5 && hit.z > 0.0) {
    let probeCol = sampleProbe(reflDir, roughness);
    let hitCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
    outCol = mix(probeCol, hitCol, hit.z);
  } else {
    outCol = sampleProbe(reflDir, roughness);
  }
  textureStore(rawOut, outPx, vec4<f32>(outCol, hit.z));`,
    `  var outCol: vec3<f16>;
  if (hit.w > 0.5 && hit.z >= 0.999) {
    outCol = vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb));
  } else if (hit.w > 0.5 && hit.z > 0.0) {
    let probeCol = sampleProbe(reflDir, roughness);
    let hitCol = vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb));
    outCol = mix(probeCol, hitCol, f16(hit.z));
  } else {
    outCol = sampleProbe(reflDir, roughness);
  }
  textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(outCol), hit.z));`,
  );
  code = replaceExactOnce(code, 'var reflCol: vec3<f32>;', 'var reflCol: vec3<f16>;');
  code = replaceExactOnce(
    code,
    `            if (hit.w > 0.5 && hit.z >= 0.999) {
              reflCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
            } else {
              let probeCol = sampleProbe(reflDir, roughness);
              if (hit.w > 0.5 && hit.z > 0.0) {
                let hitCol = sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb);
                reflCol = mix(probeCol, hitCol, hit.z);
              } else {
                reflCol = probeCol;
              }
            }`,
    `            if (hit.w > 0.5 && hit.z >= 0.999) {
              reflCol = vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb));
            } else {
              let probeCol = sampleProbe(reflDir, roughness);
              if (hit.w > 0.5 && hit.z > 0.0) {
                let hitCol = vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb));
                reflCol = mix(probeCol, hitCol, f16(hit.z));
              } else {
                reflCol = probeCol;
              }
            }`,
  );
  code = replaceExactOnce(
    code,
    `          let col = reflCol * scale;
          textureStore(rawOut, outPx, vec4<f32>(col, 1.0));
          if (col.x + col.y + col.z > 1e-5) {`,
    `          let col = reflCol * f16(scale);
          textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(col), 1.0));
          if (col.x + col.y + col.z > 1e-5h) {`,
  );
  return applySubgroups(applyFormat(code));
}
