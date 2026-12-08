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
  let frac = clamp(fCoord - vec2<f32>(base), vec2<f32>(0.0), vec2<f32>(1.0));
  let invSigma = 1.0 / max(0.15, linearDepthM * 0.06);

  var sumAo: f32 = 0.0;
  var sumW: f32 = 0.0;
  let s00 = unpack2x16float(textureLoad(packedTex, clamp(base, vec2<i32>(0), maxCoord), 0).r);
  let s10 = unpack2x16float(textureLoad(packedTex, clamp(base + vec2<i32>(1, 0), vec2<i32>(0), maxCoord), 0).r);
  let s01 = unpack2x16float(textureLoad(packedTex, clamp(base + vec2<i32>(0, 1), vec2<i32>(0), maxCoord), 0).r);
  let s11 = unpack2x16float(textureLoad(packedTex, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), maxCoord), 0).r);

  let d00 = abs(s00.y - linearDepthM) * invSigma;
  let d10 = abs(s10.y - linearDepthM) * invSigma;
  let d01 = abs(s01.y - linearDepthM) * invSigma;
  let d11 = abs(s11.y - linearDepthM) * invSigma;

  let fx = frac.x;
  let ifx = 1.0 - fx;
  let fy = frac.y;
  let ify = 1.0 - fy;
  let w00 = ifx * ify * exp2(-d00 * d00 * 1.44269504);
  let w10 = fx * ify * exp2(-d10 * d10 * 1.44269504);
  let w01 = ifx * fy * exp2(-d01 * d01 * 1.44269504);
  let w11 = fx * fy * exp2(-d11 * d11 * 1.44269504);

  sumAo = s00.x * w00 + s10.x * w10 + s01.x * w01 + s11.x * w11;
  sumW = w00 + w10 + w01 + w11;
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
  let maxFull = vec2<i32>(textureDimensions(depthTex)) - vec2<i32>(1);
  let fCoord = uv * vec2<f32>(halfDims) - vec2<f32>(0.25);
  let base = vec2<i32>(floor(fCoord));
  let frac = clamp(fCoord - vec2<f32>(base), vec2<f32>(0.0), vec2<f32>(1.0));
  let invSigma = 1.0 / max(0.15, linearDepthM * 0.06);

  let c00 = clamp(base, vec2<i32>(0), maxHalf);
  let c10 = clamp(base + vec2<i32>(1, 0), vec2<i32>(0), maxHalf);
  let c01 = clamp(base + vec2<i32>(0, 1), vec2<i32>(0), maxHalf);
  let c11 = clamp(base + vec2<i32>(1, 1), vec2<i32>(0), maxHalf);

  let d00 = textureLoad(depthTex, min(c00 * 2, maxFull), 0);
  let d10 = textureLoad(depthTex, min(c10 * 2, maxFull), 0);
  let d01 = textureLoad(depthTex, min(c01 * 2, maxFull), 0);
  let d11 = textureLoad(depthTex, min(c11 * 2, maxFull), 0);

  let z00 = select(1e30, nearM / d00, d00 > 0.0);
  let z10 = select(1e30, nearM / d10, d10 > 0.0);
  let z01 = select(1e30, nearM / d01, d01 > 0.0);
  let z11 = select(1e30, nearM / d11, d11 > 0.0);

  let e00 = abs(z00 - linearDepthM) * invSigma;
  let e10 = abs(z10 - linearDepthM) * invSigma;
  let e01 = abs(z01 - linearDepthM) * invSigma;
  let e11 = abs(z11 - linearDepthM) * invSigma;

  let fx = frac.x;
  let ifx = 1.0 - fx;
  let fy = frac.y;
  let ify = 1.0 - fy;
  let w00 = ifx * ify * exp2(-e00 * e00 * 1.44269504);
  let w10 = fx * ify * exp2(-e10 * e10 * 1.44269504);
  let w01 = ifx * fy * exp2(-e01 * e01 * 1.44269504);
  let w11 = fx * fy * exp2(-e11 * e11 * 1.44269504);

  let a00 = textureLoad(ambientTex, c00, 0).r;
  let a10 = textureLoad(ambientTex, c10, 0).r;
  let a01 = textureLoad(ambientTex, c01, 0).r;
  let a11 = textureLoad(ambientTex, c11, 0).r;
  let sumAo = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
  let sumW = w00 + w10 + w01 + w11;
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
