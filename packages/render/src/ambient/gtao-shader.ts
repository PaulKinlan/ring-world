// WGSL composition and runtime `shader-f16` / direct-`r8unorm` specialization for half-res GTAO +
// lock-free L1 temporal bilateral denoising (Refs #5376, #4798, #4722).

import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import ambientAtWgsl from './ambient-at.wgsl?raw';
import gtaoWgsl from './gtao.wgsl?raw';

export const GTAO_UNIFORM_BYTES = 128;
export const PACK_R8_UNIFORM_BYTES = 16;

const GTAO_PACKED_OUT_DECL =
  '@group(0) @binding(7) var packedOut: texture_storage_2d<r32uint, write>;';
const GTAO_EARLY_STORE_DECL =
  '    textureStore(packedOut, coord, vec4<u32>(packAoDepth(1.0, centerZ), 0u, 0u, 0u));';
const GTAO_FINAL_STORE_DECL =
  '  textureStore(packedOut, coord, vec4<u32>(packAoDepth(f32(finalAo), centerZ), 0u, 0u, 0u));';

/**
 * Builds the composed half-res GTAO + temporal bilateral WGSL with optional `shader-f16` math
 * and optional `texture-formats-tier1` fused direct `r8unorm` storage output (`#4798`), removing
 * the separate `csPackR8` dispatch, staging buffer, and `copyBufferToTexture` pass.
 */
export function buildGtaoShaderWgsl(enableF16: boolean, directR8Storage = false): string {
  let body = composeWgsl(FRAME_UNIFORMS_WGSL, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL, gtaoWgsl);
  if (directR8Storage) {
    if (
      !body.includes(GTAO_PACKED_OUT_DECL) ||
      !body.includes(GTAO_EARLY_STORE_DECL) ||
      !body.includes(GTAO_FINAL_STORE_DECL)
    ) {
      throw new Error('gtao.wgsl direct r8unorm storage anchor not found');
    }
    body = body
      .replace(
        GTAO_PACKED_OUT_DECL,
        `${GTAO_PACKED_OUT_DECL}\n@group(0) @binding(8) var ambientOut: texture_storage_2d<r8unorm, write>;`,
      )
      .replaceAll(
        GTAO_EARLY_STORE_DECL,
        `${GTAO_EARLY_STORE_DECL}\n    textureStore(ambientOut, coord, vec4<f32>(1.0, 0.0, 0.0, 1.0));`,
      )
      .replace(
        GTAO_FINAL_STORE_DECL,
        [
          '  let outAo = select(1.0, clamp(f32(finalAo), 0.0, 1.0), f32(finalAo) >= 0.0);',
          '  textureStore(packedOut, coord, vec4<u32>(packAoDepth(outAo, centerZ), 0u, 0u, 0u));',
          '  textureStore(ambientOut, coord, vec4<f32>(outAo, 0.0, 0.0, 1.0));',
        ].join('\n'),
      );
  }
  if (!enableF16) return body;
  return `enable f16;\n${body
    .replace('alias gt_f = f32;', 'alias gt_f = f16;')
    .replace('alias gt_v2 = vec2<f32>;', 'alias gt_v2 = vec2<f16>;')
    .replace('alias gt_v3 = vec3<f32>;', 'alias gt_v3 = vec3<f16>;')
    .replace('alias gt_v4 = vec4<f32>;', 'alias gt_v4 = vec4<f16>;')
    .replace('alias bilat_v2 = vec2<f32>;', 'alias bilat_v2 = vec2<f16>;')}`;
}

/** Composed half-res GTAO + temporal bilateral compute WGSL module source (`f32` baseline). */
export const GTAO_SHADER_WGSL = buildGtaoShaderWgsl(false);
/** Composed half-res GTAO + temporal bilateral compute WGSL module source (`shader-f16` bilateral). */
export const GTAO_SHADER_F16_WGSL = buildGtaoShaderWgsl(true);

/** Reusable lit-pass occlusion hook WGSL (`ambientAt`, `combineAmbientOcclusion`, `applyAmbientOcclusion`). */
export const AMBIENT_AT_WGSL = ambientAtWgsl;

/** Fullscreen half-res blit unpacking `.x` visibility from `r32uint` into `r8unorm` (fallback when target lacks `COPY_DST`). */
export const AMBIENT_BLIT_WGSL = /* wgsl */ `
@group(0) @binding(0) var packedAoTex: texture_2d<u32>;

@vertex
fn vsFullscreen(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = 1.0 - f32(vid & 2u) * 2.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fsBlitAmbient(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(packedAoTex));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(1.0, 0.0, 0.0, 1.0);
  }
  let coord = clamp(vec2<i32>(fragPos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let packed = unpack2x16float(textureLoad(packedAoTex, coord, 0).r);
  let ao = select(1.0, clamp(packed.x, 0.0, 1.0), packed.x >= 0.0);
  return vec4<f32>(ao, 0.0, 0.0, 1.0);
}
`;

/**
 * Compute shader packing 4 horizontal half-res `r32uint` AO texels into one `u32` (`4 x r8unorm`
 * bytes) inside the GTAO compute pass so `copyBufferToTexture` populates `r8unorm` with zero
 * `Compute -> Render` TBDR pass transition on Apple Metal 3.
 */
export const AMBIENT_PACK_R8_WGSL = /* wgsl */ `
struct PackR8Params {
  halfW: u32,
  halfH: u32,
  u32PerRow: u32,
  pad: u32,
};

@group(0) @binding(0) var<uniform> p: PackR8Params;
@group(0) @binding(1) var packedAoTex: texture_2d<u32>;
@group(0) @binding(2) var<storage, read_write> r8Out: array<u32>;

fn loadAoScalar(x: u32, y: i32, dims: vec2<i32>) -> f32 {
  if (x >= p.halfW || dims.x <= 0 || dims.y <= 0) {
    return 0.0;
  }
  let coord = clamp(vec2<i32>(i32(x), y), vec2<i32>(0), dims - vec2<i32>(1));
  let v = unpack2x16float(textureLoad(packedAoTex, coord, 0).r).x;
  return select(1.0, clamp(v, 0.0, 1.0), v >= 0.0);
}

@compute @workgroup_size(16, 4)
fn csPackR8(@builtin(global_invocation_id) gid: vec3<u32>) {
  let x0 = gid.x * 4u;
  if (x0 >= p.halfW || gid.y >= p.halfH) {
    return;
  }
  let dims = vec2<i32>(textureDimensions(packedAoTex));
  if (dims.x <= 0 || dims.y <= 0) {
    r8Out[gid.y * p.u32PerRow + gid.x] = 0u;
    return;
  }
  let y = i32(gid.y);
  var aoVec: vec4<f32>;
  if (x0 + 3u < p.halfW && dims.x >= i32(p.halfW) && y < dims.y) {
    let xi = i32(x0);
    let raw4 = vec4<f32>(
      unpack2x16float(textureLoad(packedAoTex, vec2<i32>(xi, y), 0).r).x,
      unpack2x16float(textureLoad(packedAoTex, vec2<i32>(xi + 1, y), 0).r).x,
      unpack2x16float(textureLoad(packedAoTex, vec2<i32>(xi + 2, y), 0).r).x,
      unpack2x16float(textureLoad(packedAoTex, vec2<i32>(xi + 3, y), 0).r).x,
    );
    aoVec = select(
      vec4<f32>(1.0),
      clamp(raw4, vec4<f32>(0.0), vec4<f32>(1.0)),
      raw4 >= vec4<f32>(0.0),
    );
  } else {
    aoVec = vec4<f32>(
      loadAoScalar(x0, y, dims),
      loadAoScalar(x0 + 1u, y, dims),
      loadAoScalar(x0 + 2u, y, dims),
      loadAoScalar(x0 + 3u, y, dims),
    );
  }
  r8Out[gid.y * p.u32PerRow + gid.x] = pack4x8unorm(aoVec);
}
`;
