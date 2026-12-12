// WGSL composition and runtime GPU feature/path specialization for half-res GTAO + temporal
// bilateral denoising (Refs #5376, #4798, #4722).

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

const CS_GTAO_ENTRY_BEGIN = '// @gtao-entry-begin';
const CS_GTAO_ENTRY_END = '// @gtao-entry-end';
const CS_BILAT_BEGIN = '// @gtao-bilat-begin';
const CS_BILAT_END = '// @gtao-bilat-end';

export interface GtaoShaderOptions {
  /** Emit `enable subgroups;` + uniform-control-flow `subgroupAll` sky/far early exits. */
  readonly subgroups?: boolean;
  /** Replace shared-memory `tileAoZ` + `workgroupBarrier()` with lock-free L1 loads & sky early exit. */
  readonly directBilateral?: boolean;
}

function replaceBetween(src: string, startMarker: string, endMarker: string, body: string): string {
  const s = src.indexOf(startMarker);
  const e = src.indexOf(endMarker);
  if (s < 0 || e <= s) {
    throw new Error(`gtao.wgsl marker pair not found: ${startMarker} .. ${endMarker}`);
  }
  return `${src.slice(0, s)}${body}${src.slice(e + endMarker.length)}`;
}

function buildDirectBilateralWgsl(useSubgroups: boolean): string {
  const subgroupSkyExit = useSubgroups
    ? '\n  if (subgroupAll(!isSurface)) {\n    return;\n  }'
    : '';
  return /* wgsl */ `// Lock-free L1-cached 3x3 Gaussian-bilateral + temporal variance clamp (zero workgroupBarrier,
// 1-load wave exit on sky/far pixels, and early bypass on unoccluded surfaces).
@compute @workgroup_size(16, 8)
fn csTemporalBilateral(@builtin(global_invocation_id) gid: vec3<u32>) {
  let halfSizeI = vec2<i32>(i32(cfg.dims.x), i32(cfg.dims.y));
  let maxHalf = max(halfSizeI - vec2<i32>(1), vec2<i32>(0));
  let inBounds = gid.x < cfg.dims.x && gid.y < cfg.dims.y;
  let coord = vec2<i32>(gid.xy);
  var center = bilat_v2(gt_f(1.0), gt_f(MAX_PACKED_DEPTH_M));
  if (inBounds) {
    center = bilat_v2(unpack2x16float(textureLoad(auxIn, coord, 0).r));
  }
  let centerAo = gt_f(center.x);
  let centerZ = f32(center.y);
  let isSurface =
    inBounds && centerZ < MAX_PACKED_DEPTH_M * 0.99 && centerZ < cfg.temporalParams.y;
  if (inBounds && !isSurface) {
    textureStore(packedOut, coord, vec4<u32>(packAoDepth(1.0, centerZ), 0u, 0u, 0u));
  }${subgroupSkyExit}
  if (!isSurface) {
    return;
  }

  let x0 = max(coord.x - 1, 0);
  let y0 = max(coord.y - 1, 0);
  let x1 = min(coord.x + 1, maxHalf.x);
  let y1 = min(coord.y + 1, maxHalf.y);
  let n0 = bilat_v2(unpack2x16float(textureLoad(auxIn, vec2<i32>(coord.x, y0), 0).r));
  let n1 = bilat_v2(unpack2x16float(textureLoad(auxIn, vec2<i32>(x0, coord.y), 0).r));
  let n2 = bilat_v2(unpack2x16float(textureLoad(auxIn, vec2<i32>(x1, coord.y), 0).r));
  let n3 = bilat_v2(unpack2x16float(textureLoad(auxIn, vec2<i32>(coord.x, y1), 0).r));
  let d0 = bilat_v2(unpack2x16float(textureLoad(auxIn, vec2<i32>(x0, y0), 0).r));
  let d1 = bilat_v2(unpack2x16float(textureLoad(auxIn, vec2<i32>(x1, y0), 0).r));
  let d2 = bilat_v2(unpack2x16float(textureLoad(auxIn, vec2<i32>(x0, y1), 0).r));
  let d3 = bilat_v2(unpack2x16float(textureLoad(auxIn, vec2<i32>(x1, y1), 0).r));
  let axAo = gt_v4(gt_f(n0.x), gt_f(n1.x), gt_f(n2.x), gt_f(n3.x));
  let diAo = gt_v4(gt_f(d0.x), gt_f(d1.x), gt_f(d2.x), gt_f(d3.x));
  let axMin = min(min(axAo.x, axAo.y), min(axAo.z, axAo.w));
  let diMin = min(min(diAo.x, diAo.y), min(diAo.z, diAo.w));
  if (centerAo >= gt_f(0.9999) && min(axMin, diMin) >= gt_f(0.9999)) {
    textureStore(packedOut, coord, vec4<u32>(packAoDepth(1.0, centerZ), 0u, 0u, 0u));
    return;
  }

  let depthSigma = max(0.12, centerZ * 0.05);
  let depthK = -INV_LN2 / (depthSigma * depthSigma);
  let maxDiffZ = 2.2 * depthSigma;
  let axDz = abs(vec4<f32>(f32(n0.y), f32(n1.y), f32(n2.y), f32(n3.y)) - centerZ);
  let diDz = abs(vec4<f32>(f32(d0.y), f32(d1.y), f32(d2.y), f32(d3.y)) - centerZ);
  let axW = gt_v4(exp2((axDz * axDz) * depthK) * 0.5);
  let diW = gt_v4(exp2((diDz * diDz) * depthK) * 0.25);
  let ones4 = gt_v4(gt_f(1.0));
  let aoAccum = centerAo + dot(axAo, axW) + dot(diAo, diW);
  let wAccum = gt_f(1.0) + dot(axW, ones4) + dot(diW, ones4);
  let axC = select(gt_v4(centerAo), axAo, axDz < vec4<f32>(maxDiffZ));
  let diC = select(gt_v4(centerAo), diAo, diDz < vec4<f32>(maxDiffZ));
  let m1 = f32(centerAo) + f32(dot(axC, ones4)) + f32(dot(diC, ones4));
  let axC32 = vec4<f32>(axC);
  let diC32 = vec4<f32>(diC);
  let m2 = f32(centerAo) * f32(centerAo) + dot(axC32, axC32) + dot(diC32, diC32);

  let spatialAo = aoAccum / max(gt_f(1e-4), wAccum);
  var finalAo: gt_f = spatialAo;

  if ((cfg.controls.w & 1u) != 0u && m1 < 8.999) {
    let maxFull = max(vec2<i32>(i32(cfg.dims.z) - 1, i32(cfg.dims.w) - 1), vec2<i32>(0));
    let fullCoord = min(coord * 2, maxFull);
    let motion = textureLoad(motionTex, fullCoord, 0).rg;
    let halfSizeF = max(vec2<f32>(halfSizeI), vec2<f32>(1.0));
    let uv = (vec2<f32>(coord) + vec2<f32>(0.5)) / halfSizeF;
    var prevUv = uv - motion;
    if (abs(motion.x) >= 1.5 || abs(motion.y) >= 1.5) {
      let fullUv =
        (vec2<f32>(fullCoord) + vec2<f32>(0.5)) /
        max(vec2<f32>(f32(cfg.dims.z), f32(cfg.dims.w)), vec2<f32>(1.0));
      let ndcX = fullUv.x * 2.0 - 1.0 - frame.jitter.x;
      let ndcY = 1.0 - fullUv.y * 2.0 - frame.jitter.y;
      let camRel =
        cfg.camRightAndInvFa.xyz * (ndcX * cfg.camRightAndInvFa.w * centerZ) +
        cfg.camUpAndInvF.xyz * (ndcY * cfg.camUpAndInvF.w * centerZ) +
        cfg.camFwdAndF.xyz * centerZ;
      let prevClip = frame.prevViewProj * vec4<f32>(camRel, 1.0);
      if (prevClip.w > 1e-5) {
        let pNdc = prevClip.xy / prevClip.w;
        prevUv = vec2<f32>(pNdc.x * 0.5 + 0.5, 0.5 - pNdc.y * 0.5);
      } else {
        prevUv = vec2<f32>(-1.0, -1.0);
      }
    }
    if (prevUv.x >= 0.0 && prevUv.x <= 1.0 && prevUv.y >= 0.0 && prevUv.y <= 1.0) {
      let prevCoord = clamp(vec2<i32>(floor(prevUv * halfSizeF)), vec2<i32>(0), maxHalf);
      let prev = unpack2x16float(textureLoad(historyPrev, prevCoord, 0).r);
      let relErr = abs(prev.y - centerZ);
      if (relErr <= max(0.15, centerZ * 0.08)) {
        let mean = m1 * (1.0 / 9.0);
        let sigma = sqrt(max(0.0, m2 * (1.0 / 9.0) - mean * mean));
        let gamma = max(cfg.temporalParams.w, 0.0);
        let prevClamped = gt_f(clamp(prev.x, max(0.0, mean - gamma * sigma), min(1.0, mean + gamma * sigma)));
        finalAo = mix(prevClamped, spatialAo, gt_f(cfg.temporalParams.z));
      }
    }
  }

  textureStore(packedOut, coord, vec4<u32>(packAoDepth(f32(finalAo), centerZ), 0u, 0u, 0u));
}`;
}

function buildSubgroupGtaoEntryWgsl(): string {
  return /* wgsl */ `@compute @workgroup_size(8, 32)
fn csGtao(@builtin(global_invocation_id) gid: vec3<u32>) {
  let inBounds = gid.x < cfg.dims.x && gid.y < cfg.dims.y;
  let fullSizeI = vec2<i32>(i32(cfg.dims.z), i32(cfg.dims.w));
  let maxFull = max(fullSizeI - vec2<i32>(1), vec2<i32>(0));
  // Checkerboard-free texel center inside the 2x2 internal footprint.
  let centerFull = min(vec2<i32>(gid.xy * 2u), maxFull);
  var centerDepth: f32 = 0.0;
  if (inBounds) {
    centerDepth = textureLoad(depthTex, centerFull, 0);
  }
  let linZ = select(MAX_PACKED_DEPTH_M, REVERSED_Z_NEAR_M / centerDepth, centerDepth > 0.0);
  let fadeStart = cfg.temporalParams.x;
  let fadeEnd = cfg.temporalParams.y;
  let needsWork = inBounds && centerDepth > 0.0 && linZ < fadeEnd;
  if (inBounds && !needsWork) {
    textureStore(packedOut, vec2<i32>(gid.xy), vec4<u32>(packAoDepth(1.0, linZ), 0u, 0u, 0u));
  }
  if (subgroupAll(!needsWork)) {
    return;
  }
  if (!needsWork) {
    return;
  }`;
}

/**
 * Builds the composed half-res GTAO + temporal bilateral WGSL with optional `shader-f16` math,
 * optional `texture-formats-tier1` fused direct `r8unorm` storage output (`#4798`), optional
 * `subgroups` wave-uniform sky/far early exits, and optional lock-free L1 direct bilateral filtering.
 */
export function buildGtaoShaderWgsl(
  enableF16: boolean,
  directR8Storage = false,
  opts: GtaoShaderOptions = {},
): string {
  const useSubgroups = Boolean(opts.subgroups);
  const directBilateral = Boolean(opts.directBilateral);
  let body = composeWgsl(FRAME_UNIFORMS_WGSL, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL, gtaoWgsl);
  if (useSubgroups) {
    body = replaceBetween(
      body,
      CS_GTAO_ENTRY_BEGIN,
      CS_GTAO_ENTRY_END,
      buildSubgroupGtaoEntryWgsl(),
    );
  }
  if (directBilateral) {
    body = replaceBetween(
      body,
      CS_BILAT_BEGIN,
      CS_BILAT_END,
      buildDirectBilateralWgsl(useSubgroups),
    );
  }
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
  if (enableF16) {
    body = `enable f16;\n${body
      .replace('alias gt_f = f32;', 'alias gt_f = f16;')
      .replace('alias gt_v2 = vec2<f32>;', 'alias gt_v2 = vec2<f16>;')
      .replace('alias gt_v3 = vec3<f32>;', 'alias gt_v3 = vec3<f16>;')
      .replace('alias gt_v4 = vec4<f32>;', 'alias gt_v4 = vec4<f16>;')
      .replace('alias bilat_v2 = vec2<f32>;', 'alias bilat_v2 = vec2<f16>;')}`;
  }
  if (useSubgroups) {
    body = `enable subgroups;\n${body}`;
  }
  return body;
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
