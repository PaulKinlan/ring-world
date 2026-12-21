// Full-resolution bilateral depth-aware upsample and composite WGSL (`CLOUD_COMPOSITE_*`).
import { FRAME_UNIFORMS_WGSL } from '@arcward/core';
import { CLOUD_HDR_CAP, CLOUD_PASS_UNIFORMS_WGSL } from './pass-shared.ts';
import { CLOUD_MATH_WGSL } from './wgsl-common.ts';

function buildCloudCompositeWgsl(useF16: boolean): string {
  const f16Header = useF16
    ? `enable f16;\nalias cf16 = f16;\nalias cvec3 = vec3<f16>;`
    : `alias cf16 = f32;\nalias cvec3 = vec3<f32>;`;
  return /* wgsl */ `
${f16Header}
${FRAME_UNIFORMS_WGSL}
${CLOUD_MATH_WGSL}
${CLOUD_PASS_UNIFORMS_WGSL}

const CLOUD_HDR_CAP: f32 = ${CLOUD_HDR_CAP};

override CLOUD_SHADOW_OVERLAY: bool = false;

fn clampCloudHdr(rgb: vec3<f32>) -> vec3<f32> {
  // Ordered comparison strips NaN and negative radiance even under Apple Metal 3 fast-math,
  // and keeping the division in f32 avoids f16 +Inf * 0 = NaN black squares.
  let nonNeg = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let clean = min(nonNeg, vec3<f32>(1e20));
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(
    1.0,
    CLOUD_HDR_CAP / max(peak, 1e-4),
    peak > CLOUD_HDR_CAP,
  );
  return clean * scale;
}

fn sanitizeCloudAlpha(a: f32) -> f32 {
  return select(1.0, clamp(a, 0.0, 1.0), a >= 0.0);
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cu: CloudPassUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var cloudColorTex: texture_2d<f32>;
@group(0) @binding(4) var cloudDepthTex: texture_2d<f32>;
@group(0) @binding(5) var shadowMapTex: texture_2d<f32>;
@group(0) @binding(6) var clampSampler: sampler;
@group(0) @binding(7) var<storage, read> tileFlags: array<u32>;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) clip1: vec4<f32>,
  @location(1) @interpolate(flat, either) isMixed: u32,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32, @location(0) tilePacked: u32) -> VOut {
  // Either draw a single 32x32 non-empty cloud tile (tilePacked != 0xFFFFFFFF) or the
  // horizon-clipped strip fallback when shadowOverlay or custom cloudScale disables tile culling.
  var x: f32;
  var y: f32;
  var isMixed: u32 = 1u;
  if (tilePacked == 0xFFFFFFFFu) {
    x = select(-1.0, 1.0, (vid & 1u) != 0u);
    y = select(1.0, cu.hifi.y, (vid & 2u) != 0u);
  } else {
    let txU = tilePacked & 0xFFFFu;
    let tyU = tilePacked >> 16u;
    let tilesX = (u32(cu.sizes.x) + 31u) >> 5u;
    let tIdx = tyU * tilesX + txU;
    isMixed = select(1u, (tileFlags[tIdx] >> 1u) & 1u, tIdx < arrayLength(&tileFlags));
    let tx = f32(txU);
    let ty = f32(tyU);
    let px0 = tx * 32.0;
    let px1 = min((tx + 1.0) * 32.0, cu.sizes.x);
    let py0 = ty * 32.0;
    let py1 = min((ty + 1.0) * 32.0, cu.sizes.y);
    let px = select(px0, px1, (vid & 1u) != 0u);
    let py = select(py0, py1, (vid & 2u) != 0u);
    x = px * cu.invSizes.x * 2.0 - 1.0;
    y = 1.0 - py * cu.invSizes.y * 2.0;
  }
  var out: VOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.clip1 = frame.invViewProj * vec4<f32>(x + frame.jitter.x, y + frame.jitter.y, 1.0, 1.0);
  out.isMixed = isMixed;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  // Optional workbench diagnostic inset showing top-down cloud transmittance.
  if (CLOUD_SHADOW_OVERLAY && cu.controls.x > 0.5) {
    let insetSize: f32 = 220.0;
    let margin: f32 = 16.0;
    let localX = in.pos.x - margin;
    let localY = (cu.sizes.y - margin) - in.pos.y;
    if (localX >= 0.0 && localX <= insetSize && localY >= 0.0 && localY <= insetSize) {
      if (localX < 2.0 || localX > insetSize - 2.0 || localY < 2.0 || localY > insetSize - 2.0) {
        return vec4<f32>(0.7, 0.82, 1.0, 0.0);
      }
      let sUv = vec2<f32>(localX, localY) / insetSize;
      let tr = textureSampleLevel(shadowMapTex, clampSampler, sUv, 0.0).x;
      let shade = mix(0.06, 1.15, tr);
      let centerDist = abs(sUv - vec2<f32>(0.5)) * insetSize;
      if ((centerDist.x < 1.0 && centerDist.y < 6.0) || (centerDist.y < 1.0 && centerDist.x < 6.0)) {
        return vec4<f32>(1.4, 0.45, 0.25, 0.0);
      }
      return vec4<f32>(shade, shade, shade * 1.03, 0.0);
    }
  }

  // Sample the L2-resident quarter-res cloud color FIRST: if all 4 bilinear neighbors are clear
  // (a >= 0.9995 and zero radiance), return identity blend without touching full-res depthTex.
  // Returning vec4(0,0,0,1) instead of discard preserves Apple Metal 3 AFBC compression and FPK
  // under (one, src-alpha) blending.
  let uv = in.pos.xy * cu.invSizes.xy;
  let lin = textureSampleLevel(cloudColorTex, clampSampler, uv, 0.0);
  if (lin.a >= 0.9995 && lin.r + lin.g + lin.b <= 0.0005) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  let maxDistM = max(cu.range.x, 1000.0);
  let depthMax = max(vec2<i32>(textureDimensions(depthTex)) - vec2<i32>(1), vec2<i32>(0));
  let depthPx = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthMax);
  let depth = textureLoad(depthTex, depthPx, 0);
  if (depth <= 0.0) {
    if (in.isMixed == 0u) {
      let linCapped = vec3<f32>(cvec3(clampCloudHdr(lin.rgb)));
      return vec4<f32>(linCapped, sanitizeCloudAlpha(lin.a));
    }
    // Single hardware bilinear depth check reuses lin already in register on boundary/mixed tiles.
    let bd = textureSampleLevel(cloudDepthTex, clampSampler, uv, 0.0);
    if (bd.z <= 0.001) {
      return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    if (bd.z >= 0.999 && bd.y >= maxDistM * 0.001 - 0.1) {
      let linCapped = vec3<f32>(cvec3(clampCloudHdr(lin.rgb)));
      return vec4<f32>(linCapped, sanitizeCloudAlpha(lin.a));
    }
  }

  var tLimit = maxDistM;
  if (depth > 0.0) {
    if (abs(in.clip1.w) <= 1e-6) {
      return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let ray = in.clip1.xyz / in.clip1.w;
    if (cu.controls.w > 0.0 && ray.z <= 0.0) {
      return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let nearLen = length(ray);
    if (cu.controls.w > 0.0 && nearLen < cu.controls.w * depth) {
      return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    let rawLimit = nearLen / max(depth, 1e-30);
    // Distant Ring Arch / far horizon (>= maxDistM) on interior sky tiles sits behind all clouds;
    // reuse hardware bilinear cloudColorTex directly, matching depth <= 0.0 sky pixels.
    if (in.isMixed == 0u && rawLimit >= maxDistM - 0.05) {
      return vec4<f32>(vec3<f32>(cvec3(clampCloudHdr(lin.rgb))), sanitizeCloudAlpha(lin.a));
    } else if (rawLimit >= maxDistM - 0.05) {
      let bd = textureSampleLevel(cloudDepthTex, clampSampler, uv, 0.0);
      if (bd.z <= 0.001) { return vec4<f32>(0.0, 0.0, 0.0, 1.0); }
      if (bd.z >= 0.999 && bd.y >= maxDistM * 0.001 - 0.1) { return vec4<f32>(vec3<f32>(cvec3(clampCloudHdr(lin.rgb))), sanitizeCloudAlpha(lin.a)); }
    }
    tLimit = min(rawLimit, maxDistM);
    let invNear = 1.0 / max(nearLen, 1e-12);
    let dx = ray.x * invNear;
    let dz = ray.z * invNear;
    let h0 = cu.shell0.x;
    let invTwoR = cu.atmosTint.w;
    if (h0 < cu.layer.x) {
      let denom = 2.0 * dx * dx * invTwoR;
      let tPeak = select(tLimit, min(tLimit, dz / max(denom, 1e-12)), denom > 1e-12);
      let hMax = h0 + dz * tPeak - (dx * tPeak) * (dx * tPeak) * invTwoR;
      if (hMax <= cu.layer.x) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
      }
    } else if (h0 > cu.layer.y) {
      let hEnd = h0 + dz * tLimit - (dx * tLimit) * (dx * tLimit) * invTwoR;
      if (hEnd >= cu.layer.y) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
      }
    }
  }

  // Compact 4-tap depth-aware bilateral upsample for silhouette edges and far terrain behind clouds.
  let qCoord = uv * cu.sizes.zw - vec2<f32>(0.5);
  let qBase = vec2<i32>(floor(qCoord));
  let maxIdx = max(vec2<i32>(i32(cu.sizes.z) - 1, i32(cu.sizes.w) - 1), vec2<i32>(0));
  let frac = fract(qCoord);
  let tLimitKm = tLimit * 0.001;
  let invTolKm = 1000.0 / max(0.08 * tLimit, 40.0);
  // Keep 4-tap bilateral weight accumulation in f32 so steep depth edges (wSum in (1e-5, 1.53e-5))
  // never underflow f16 normals or overflow 1.0 / wSum (> 65504) to +Inf/NaN before HDR clamping.
  var acc = vec4<f32>(0.0);
  var wSum: f32 = 0.0;
  var bestCol = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  var bestErr: f32 = 1e30;

  let cx = vec2<i32>(clamp(qBase.x, 0, maxIdx.x), min(qBase.x + 1, maxIdx.x));
  let cy = vec2<i32>(clamp(qBase.y, 0, maxIdx.y), min(qBase.y + 1, maxIdx.y));
  for (var k: i32 = 0; k < 4; k = k + 1) {
    let ox = k & 1; let oy = k >> 1;
    let c = vec2<i32>(select(cx.x, cx.y, ox != 0), select(cy.x, cy.y, oy != 0));
    let qd = textureLoad(cloudDepthTex, c, 0);
    if (qd.z > 0.5) {
      let rawQc = textureLoad(cloudColorTex, c, 0);
      let qc = vec4<f32>(clampCloudHdr(rawQc.rgb), sanitizeCloudAlpha(rawQc.a));
      let err = abs(tLimitKm - qd.y);
      if (err < bestErr) { bestErr = err; bestCol = qc; }
      let wx = select(1.0 - frac.x, frac.x, ox != 0); let wy = select(1.0 - frac.y, frac.y, oy != 0);
      let rel = err * invTolKm;
      let w = (wx * wy) / (1.0 + rel * rel * 6.0);
      acc = acc + qc * w; wSum = wSum + w;
    }
  }

  var result = bestCol;
  if (wSum > 1e-5) {
    result = acc / wSum;
  } else if (bestErr >= 1e29) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
  let finalRgb = vec3<f32>(cvec3(clampCloudHdr(result.rgb)));
  return vec4<f32>(finalRgb, sanitizeCloudAlpha(result.a));
}
`;
}

export const CLOUD_COMPOSITE_WGSL = buildCloudCompositeWgsl(false);
export const CLOUD_COMPOSITE_F16_WGSL = buildCloudCompositeWgsl(true);
