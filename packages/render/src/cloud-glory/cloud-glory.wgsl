// Aviation anti-solar cloud glory & concentric 1st/2nd-order Mie diffraction corona shader
// (`?flags=cloud-glory`, order 344). Strictly reversed-Z depth-gated (`sceneDepth > 1e-6`) so it
// shimmers exclusively over lower mist, cloud tops, or sunlit terrain and never paints open sky.
// Pure algebraic rings, zero screen-space derivatives, zero extra textures.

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
  @location(0) ndc: vec2<f32>,
};

const CG_RAD_TO_DEG: f32 = 57.29577951308232;
// cos(12.6 deg) ~ 0.9759: broad early-out skipping >95% of pixels outside the glory cone.
const CG_OUTER_COS_MIN: f32 = 0.9755;

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let x = select(-1.0, 3.0, vid == 1u);
  let y = select(-1.0, 3.0, vid == 2u);
  var out: VOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.ndc = vec2<f32>(x, y);
  return out;
}

fn cgGauss(thetaDeg: f32, centerDeg: f32, sigmaDeg: f32) -> f32 {
  let d = (thetaDeg - centerDeg) / sigmaDeg;
  return exp(-0.5 * d * d);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  // Strictly reversed-Z depth-gated: open empty sky (depth <= 1e-6) emits exact 0 radiance.
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (sceneDepth <= 1e-6) {
    return vec4<f32>(0.0);
  }

  let tanHalf = cg.camForward.w;
  let aspect = cg.camRight.w;
  let rawDir = cg.camForward.xyz
    + cg.camRight.xyz * (in.ndc.x * aspect * tanHalf)
    + cg.camUp.xyz * (in.ndc.y * tanHalf);
  let len2 = dot(rawDir, rawDir);
  if (len2 <= 1e-8) {
    return vec4<f32>(0.0);
  }
  let rd = rawDir * inverseSqrt(len2);

  let antiSun = cg.antiSunAndStrength.xyz;
  let cosAnti = clamp(dot(rd, antiSun), -1.0, 1.0);
  if (cosAnti < CG_OUTER_COS_MIN) {
    return vec4<f32>(0.0);
  }

  // Exact small-angle algebraic arc distance in degrees (accurate to <0.2% across 0..12.6 deg).
  let thetaDeg = sqrt(max(2.0 * (1.0 - cosAnti), 0.0)) * CG_RAD_TO_DEG;
  let outerEnv = 1.0 - smoothstep(10.2, 12.2, thetaDeg);
  if (outerEnv <= 0.002) {
    return vec4<f32>(0.0);
  }

  // 1. 0-degree bright central aureole (Mie backscatter / Heiligenschein core).
  let aureole = cgGauss(thetaDeg, 0.0, 1.35);
  let aureoleRgb = vec3<f32>(1.00, 0.96, 0.88) * (aureole * 0.24);

  // 2. 1st-order Mie diffraction glory (~2.5..5.5 deg, concentric inner-blue -> green -> outer-red).
  let r1 = cgGauss(thetaDeg, 4.65, 0.88);
  let g1 = cgGauss(thetaDeg, 3.70, 0.78);
  let b1 = cgGauss(thetaDeg, 2.85, 0.68);
  let order1Rgb = vec3<f32>(r1 * 1.15, g1 * 0.96, b1 * 1.12) * 0.22;

  // 3. Softer 2nd-order diffraction ring (~7.0..10.2 deg, concentric inner-blue -> green -> outer-red).
  let r2 = cgGauss(thetaDeg, 9.35, 1.05);
  let g2 = cgGauss(thetaDeg, 8.25, 0.96);
  let b2 = cgGauss(thetaDeg, 7.25, 0.88);
  let order2Rgb = vec3<f32>(r2 * 1.08, g2 * 0.94, b2 * 1.04) * 0.095;

  // Gentle mist-shimmer modulation (frozen cleanly to 0 drift when reducedMotion freezes timeS = 0).
  let drift = cg.camUp.w * 0.22;
  let shimmer = 0.88 + 0.07 * sin(rd.x * 19.0 + rd.y * 13.0 + drift)
    + 0.05 * cos(rd.y * 23.0 - rd.x * 17.0 - drift * 0.75);

  let rawRgb = (aureoleRgb + order1Rgb + order2Rgb)
    * cg.sunTint.rgb
    * (cg.antiSunAndStrength.w * outerEnv * shimmer);
  let capped = min(rawRgb, vec3<f32>(cg.sunTint.w));
  return vec4<f32>(capped, 0.0);
}
