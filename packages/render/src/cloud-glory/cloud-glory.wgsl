// Aviation anti-solar cloud glory & concentric 1st/2nd-order Mie diffraction corona shader
// (`?flags=cloud-glory`, order 344). Strictly reversed-Z depth-gated (`sceneDepth > 1e-6`) via
// hardware Early-Z (`CG_EARLY_Z`, `depthCompare: 'less'`) in coalesced `readOnlyDepth` passes or
// `textureLoad(depthTex)` in depthless/standalone passes so open sky emits exact 0 radiance.
// Draws a tight 3D tangent-plane 12-gon around the anti-solar cone (eliminating >90% of off-cone
// pixels) with conditional `shader-f16` (pure-`f32` fallback), vectorized `exp2` Gaussians,
// zero extra textures, and zero screen-space gradient ops.

override CG_EARLY_Z: bool = false;

struct CloudGloryUniforms {
  // xyz: camera forward unit vector, w: tan(fovY / 2)
  camForward: vec4<f32>,
  // xyz: camera right unit vector (left-handed: (-sin(yaw), cos(yaw), 0)), w: viewport aspect ratio
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: timeS (strictly 0 when reducedMotion)
  camUp: vec4<f32>,
  // xyz: unit anti-solar direction (-sunDir), w: gloryStrength [0, 1]
  antiSunAndStrength: vec4<f32>,
  // xyz: star/sun tint RGB, w: WCAG-calm max HDR cap (<= 0.30)
  sunTint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> cg: CloudGloryUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ray: vec3<f32>,
  @location(1) @interpolate(flat) drift: vec2<f32>,
};

const CG_RAD_TO_DEG: f32 = 57.29577951308232;
const CG_TWO_PI: f32 = 6.283185307179586;
// Circumscribed tangent-plane 12-gon around 12.58 deg cone (cos = 0.9760; >0.43 deg margin past
// active outerEnv cutoff at 12.15 deg): rPoly = (sqrt(1 - 0.9760^2) / 0.9760) / cos(pi / 12).
const CG_POLY_R: f32 = 0.2309595;
const CG_POLY_STEP: f32 = 0.52359878;
// outerEnv <= 0.002 at thetaDeg = 12.148 deg => len2 = 1 / cos^2(12.148 deg) = 1.04632; padded to 1.0470.
const CG_OUTER_LEN2_MAX: f32 = 1.0470;
// Reversed-Z depth gate matching `sceneDepth > 1e-6` under `depthCompare: 'less'`.
const CG_DEPTH_Z: f32 = 1e-6;

// Pre-folded Gaussian constants k = sqrt(0.5 * log2(e)) / sigma so exp(-0.5 * ((t - c) / s)^2) == exp2(-((t - c) * k)^2).
const CG_KA: cg_f = cg_f(0.62912726);
const CG_AUR_W: cg_v3 = cg_v3(cg_f(0.24), cg_f(0.2304), cg_f(0.2112));
const CG_C1: cg_v3 = cg_v3(cg_f(4.65), cg_f(3.70), cg_f(2.85));
const CG_K1: cg_v3 = cg_v3(cg_f(0.96513841), cg_f(1.08887410), cg_f(1.24900265));
const CG_W1: cg_v3 = cg_v3(cg_f(0.253), cg_f(0.2112), cg_f(0.2464));
const CG_C2: cg_v3 = cg_v3(cg_f(9.35), cg_f(8.25), cg_f(7.25));
const CG_K2: cg_v3 = cg_v3(cg_f(0.80887791), cg_f(0.88471021), cg_f(0.96513841));
const CG_W2: cg_v3 = cg_v3(cg_f(0.1026), cg_f(0.0893), cg_f(0.0988));

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let antiSun = cg.antiSunAndStrength.xyz;
  let refUp = select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(1.0, 0.0, 0.0), abs(antiSun.z) > 0.92);
  let rawT1 = cross(refUp, antiSun);
  let t1 = rawT1 * inverseSqrt(max(dot(rawT1, rawT1), 1e-12));
  let t2 = cross(antiSun, t1);

  let tri = vid / 3u;
  let corner = vid % 3u;
  var ray = antiSun;
  if (corner > 0u) {
    let idx = tri + select(0u, 1u, corner == 2u);
    let ang = f32(idx) * CG_POLY_STEP;
    ray = antiSun + (t1 * cos(ang) + t2 * sin(ang)) * CG_POLY_R;
  }

  let cz = dot(ray, cg.camForward.xyz);
  let cx = dot(ray, cg.camRight.xyz) / max(cg.camRight.w * cg.camForward.w, 1e-6);
  let cy = dot(ray, cg.camUp.xyz) / max(cg.camForward.w, 1e-6);

  let dRaw = cg.camUp.w * 0.22;
  let d1 = dRaw - floor(dRaw / CG_TWO_PI) * CG_TWO_PI;
  let d2Raw = dRaw * 0.75;
  let d2 = d2Raw - floor(d2Raw / CG_TWO_PI) * CG_TWO_PI;

  var out: VOut;
  out.pos = vec4<f32>(cx, cy, CG_DEPTH_Z * cz, cz);
  out.ray = ray;
  out.drift = vec2<f32>(d1, d2);
  return out;
}

// Metal-3 fast-math-safe ordered-comparison f32 hue-preserving HDR cap (no self-equality).
fn clampCloudGloryHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let safeCap = select(0.30, min(maxHdr, 4.0), maxHdr > 0.0 && maxHdr <= 1e20);
  let r = select(select(0.0, safeCap, rgb.r > 1e20), rgb.r, rgb.r >= 0.0 && rgb.r <= 1e20);
  let g = select(select(0.0, safeCap, rgb.g > 1e20), rgb.g, rgb.g >= 0.0 && rgb.g <= 1e20);
  let b = select(select(0.0, safeCap, rgb.b > 1e20), rgb.b, rgb.b >= 0.0 && rgb.b <= 1e20);
  let clean = vec3<f32>(r, g, b);
  let peak = max(clean.r, max(clean.g, clean.b));
  let scale = select(1.0, safeCap / max(peak, 1e-6), peak > safeCap);
  return clean * scale;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  // Strictly reversed-Z depth-gated: when not hardware Early-Z culled, open empty sky
  // (depth <= 1e-6) emits exact 0 radiance.
  if (!CG_EARLY_Z) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x <= 0 || dims.y <= 0) {
      return vec4<f32>(0.0);
    }
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (!(sceneDepth > 1e-6)) {
      return vec4<f32>(0.0);
    }
  }

  // Every polygon vertex lies on the tangent plane dot(ray, antiSun) == 1, so perspective-correct
  // interpolation preserves dot(in.ray, antiSun) == 1 and cosAnti == inverseSqrt(dot(in.ray, in.ray)).
  let len2 = dot(in.ray, in.ray);
  if (!(len2 <= CG_OUTER_LEN2_MAX) || !(len2 >= 0.5)) {
    return vec4<f32>(0.0);
  }
  let invLen = inverseSqrt(max(len2, 1.0));

  // Exact small-angle algebraic arc distance in degrees (accurate to <0.2% across 0..12.6 deg).
  let thetaDegF = sqrt(max(2.0 * (1.0 - invLen), 0.0)) * CG_RAD_TO_DEG;
  let outerEnv = cg_f(1.0 - smoothstep(10.2, 12.2, thetaDegF));
  if (!(outerEnv > cg_f(0.002))) {
    return vec4<f32>(0.0);
  }

  let thetaH = cg_f(thetaDegF);

  // 1. 0-degree bright central aureole (Mie backscatter / Heiligenschein core).
  let da = thetaH * CG_KA;
  let aureoleRgb = CG_AUR_W * exp2(-(da * da));

  // 2. 1st-order Mie diffraction glory (~2.5..5.5 deg, concentric inner-blue -> green -> outer-red).
  let d1 = (cg_v3(thetaH) - CG_C1) * CG_K1;
  let order1Rgb = exp2(-(d1 * d1)) * CG_W1;

  // 3. Softer 2nd-order diffraction ring (~7.0..10.2 deg, concentric inner-blue -> green -> outer-red).
  let d2 = (cg_v3(thetaH) - CG_C2) * CG_K2;
  let order2Rgb = exp2(-(d2 * d2)) * CG_W2;

  // Gentle mist-shimmer modulation (frozen cleanly to 0 drift when reducedMotion freezes timeS = 0).
  let rdH = cg_v3(in.ray * invLen);
  let shimmer = cg_f(0.88)
    + cg_f(0.07) * sin(rdH.x * cg_f(19.0) + rdH.y * cg_f(13.0) + cg_f(in.drift.x))
    + cg_f(0.05) * cos(rdH.y * cg_f(23.0) - rdH.x * cg_f(17.0) - cg_f(in.drift.y));

  let strength = select(0.0, clamp(cg.antiSunAndStrength.w, 0.0, 2.0), cg.antiSunAndStrength.w > 0.0 && cg.antiSunAndStrength.w <= 1e20);
  let tintR = select(1.0, min(cg.sunTint.r, 4.0), cg.sunTint.r >= 0.0 && cg.sunTint.r <= 1e20);
  let tintG = select(1.0, min(cg.sunTint.g, 4.0), cg.sunTint.g >= 0.0 && cg.sunTint.g <= 1e20);
  let tintB = select(1.0, min(cg.sunTint.b, 4.0), cg.sunTint.b >= 0.0 && cg.sunTint.b <= 1e20);
  let gain = strength * f32(outerEnv) * f32(shimmer);
  let rawRgb = vec3<f32>(aureoleRgb + order1Rgb + order2Rgb) * vec3<f32>(tintR, tintG, tintB) * gain;
  let capped = clampCloudGloryHdr(rawRgb, cg.sunTint.w);
  return vec4<f32>(capped, 0.0);
}
