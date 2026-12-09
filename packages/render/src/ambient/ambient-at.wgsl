// Ambient occlusion hook included by M1.5 lit passes (docs/tasks/render-ambient.md, design 34).
// Contract: returned visibility is in [0, 1] (`1.0` = open sky) and MUST scale only the indirect
// ambient (sky and bounce) term — NEVER direct star light.
//
// `combineAmbientOcclusion`, `applyAmbientOcclusion`, and `upsampleAmbientPacked` are pure helpers
// with no fixed bindings so callers and `render-hifi-integration` (`#152`) can wire them directly
// to their bind-group slots alongside `ambientAt(...)`.

fn combineAmbientOcclusion(bakedHorizonAo: f32, screenGtao: f32, gtaoStrength: f32) -> f32 {
  let baked = clamp(bakedHorizonAo, 0.0, 1.0);
  let s = clamp(gtaoStrength, 0.0, 1.0);
  if (s <= 0.0) {
    return baked;
  }
  let gtao = mix(1.0, clamp(screenGtao, 0.0, 1.0), s);
  let prod = baked * gtao;
  let low = min(baked, gtao);
  return clamp(0.5 * (prod + low), 0.0, 1.0);
}

// Applies occlusion strictly to indirect ambient lighting while preserving direct star radiance.
fn applyAmbientOcclusion(directLight: vec3<f32>, ambientLight: vec3<f32>, ao: f32) -> vec3<f32> {
  return directLight + ambientLight * clamp(ao, 0.0, 1.0);
}

// 4-tap depth-weighted joint bilateral upsample from the half-resolution packed `(ao, linZ)`
// `r32uint` texture produced by AmbientPass (avoids bleeding occlusion across foreground edges).
fn upsampleAmbientPacked(
  uv: vec2<f32>,
  linearDepthM: f32,
  packedTex: texture_2d<u32>,
) -> f32 {
  let dims = textureDimensions(packedTex);
  let maxCoord = vec2<i32>(dims) - vec2<i32>(1);
  // Align with csGtao's centerFull = gid.xy * 2 sample position ((gid + 0.25) / dims).
  let fCoord = uv * vec2<f32>(dims) - vec2<f32>(0.25);
  let base = vec2<i32>(floor(fCoord));
  let x0 = clamp(base.x, 0, maxCoord.x);
  let y0 = clamp(base.y, 0, maxCoord.y);
  let x1 = clamp(base.x + 1, 0, maxCoord.x);
  let y1 = clamp(base.y + 1, 0, maxCoord.y);
  let s00 = unpack2x16float(textureLoad(packedTex, vec2<i32>(x0, y0), 0).r);
  let s10 = unpack2x16float(textureLoad(packedTex, vec2<i32>(x1, y0), 0).r);
  let s01 = unpack2x16float(textureLoad(packedTex, vec2<i32>(x0, y1), 0).r);
  let s11 = unpack2x16float(textureLoad(packedTex, vec2<i32>(x1, y1), 0).r);

  let ao4 = vec4<f32>(s00.x, s10.x, s01.x, s11.x);
  let aoMin = min(min(ao4.x, ao4.y), min(ao4.z, ao4.w));
  let aoMax = max(max(ao4.x, ao4.y), max(ao4.z, ao4.w));
  if (aoMax - aoMin <= 5e-4) {
    return clamp(s00.x, 0.0, 1.0);
  }

  let frac = clamp(fCoord - vec2<f32>(base), vec2<f32>(0.0), vec2<f32>(1.0));
  let invSigma = 1.0 / max(0.15, linearDepthM * 0.06);
  let d = abs(vec4<f32>(s00.y, s10.y, s01.y, s11.y) - linearDepthM) * invSigma;
  let fx = frac.x;
  let ifx = 1.0 - fx;
  let fy = frac.y;
  let ify = 1.0 - fy;
  let bilin = vec4<f32>(ifx * ify, fx * ify, ifx * fy, fx * fy);
  let w = bilin * exp2(-d * d * 1.44269504);

  let sumAo = dot(ao4, w);
  let sumW = dot(w, vec4<f32>(1.0));
  return select(s00.x, clamp(sumAo / sumW, 0.0, 1.0), sumW > 1e-4);
}

// 4-tap depth-weighted joint bilateral upsample directly from `ctx.targets.views.ambient`
// (`r8unorm` half-res) paired with the internal reversed-Z `depth32float` texture (requires
// `DEPTH_RECONSTRUCT_WGSL` when called via `REVERSED_Z_NEAR_M`).
fn upsampleAmbientR8(
  uv: vec2<f32>,
  linearDepthM: f32,
  nearM: f32,
  ambientTex: texture_2d<f32>,
  depthTex: texture_depth_2d,
) -> f32 {
  let halfDims = textureDimensions(ambientTex);
  let maxHalf = vec2<i32>(halfDims) - vec2<i32>(1);
  let fCoord = uv * vec2<f32>(halfDims) - vec2<f32>(0.25);
  let base = vec2<i32>(floor(fCoord));

  let x0 = clamp(base.x, 0, maxHalf.x);
  let y0 = clamp(base.y, 0, maxHalf.y);
  let x1 = clamp(base.x + 1, 0, maxHalf.x);
  let y1 = clamp(base.y + 1, 0, maxHalf.y);
  let c00 = vec2<i32>(x0, y0);
  let c10 = vec2<i32>(x1, y0);
  let c01 = vec2<i32>(x0, y1);
  let c11 = vec2<i32>(x1, y1);

  let a00 = textureLoad(ambientTex, c00, 0).r;
  let a10 = textureLoad(ambientTex, c10, 0).r;
  let a01 = textureLoad(ambientTex, c01, 0).r;
  let a11 = textureLoad(ambientTex, c11, 0).r;
  let ao4 = vec4<f32>(a00, a10, a01, a11);
  let aoMin = min(min(ao4.x, ao4.y), min(ao4.z, ao4.w));
  let aoMax = max(max(ao4.x, ao4.y), max(ao4.z, ao4.w));
  if (aoMax - aoMin <= 5e-4) {
    return clamp(a00, 0.0, 1.0);
  }

  let maxFull = vec2<i32>(textureDimensions(depthTex)) - vec2<i32>(1);
  let frac = clamp(fCoord - vec2<f32>(base), vec2<f32>(0.0), vec2<f32>(1.0));
  let invSigma = 1.0 / max(0.15, linearDepthM * 0.06);

  let d00 = textureLoad(depthTex, min(c00 * 2, maxFull), 0);
  let d10 = textureLoad(depthTex, min(c10 * 2, maxFull), 0);
  let d01 = textureLoad(depthTex, min(c01 * 2, maxFull), 0);
  let d11 = textureLoad(depthTex, min(c11 * 2, maxFull), 0);

  let z00 = select(1e30, nearM / d00, d00 > 0.0);
  let z10 = select(1e30, nearM / d10, d10 > 0.0);
  let z01 = select(1e30, nearM / d01, d01 > 0.0);
  let z11 = select(1e30, nearM / d11, d11 > 0.0);

  let e = abs(vec4<f32>(z00, z10, z01, z11) - linearDepthM) * invSigma;
  let fx = frac.x;
  let ifx = 1.0 - fx;
  let fy = frac.y;
  let ify = 1.0 - fy;
  let bilin = vec4<f32>(ifx * ify, fx * ify, ifx * fy, fx * fy);
  let w = bilin * exp2(-e * e * 1.44269504);

  let sumAo = dot(ao4, w);
  let sumW = dot(w, vec4<f32>(1.0));
  return select(a00, clamp(sumAo / sumW, 0.0, 1.0), sumW > 1e-4);
}

// Explicit-binding ambient entry point used by standalone callers and wrapped by `ambientSampleWgsl`.
// Laptop tier passes `gtaoStrength = 0.0`, returning the baked terrain horizon term unchanged.
fn ambientAtExplicit(
  uv: vec2<f32>,
  bakedHorizonAo: f32,
  linearDepthM: f32,
  gtaoStrength: f32,
  packedTex: texture_2d<u32>,
) -> f32 {
  if (gtaoStrength <= 0.0) {
    return clamp(bakedHorizonAo, 0.0, 1.0);
  }
  let screenAo = upsampleAmbientPacked(uv, linearDepthM, packedTex);
  return combineAmbientOcclusion(bakedHorizonAo, screenAo, gtaoStrength);
}

// @ambient-stub-begin
// Zero-binding compatibility entry point matching `#152 render-hifi-integration`'s 3-arg stub
// while lit passes still use group-0-only pipeline layouts. Once lit passes attach
// `AmbientResources.for(device).layout` at `@group(2)`, they include `ambientSampleWgsl(2)`.
fn ambientAt(screenUv: vec2<f32>, bakedHorizonAo: f32, linearDepthM: f32) -> f32 {
  let _uv = screenUv;
  let _z = linearDepthM;
  return clamp(bakedHorizonAo, 0.0, 1.0);
}
