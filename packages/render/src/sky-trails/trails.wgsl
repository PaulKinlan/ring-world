// High-altitude orbital cargo contrails & stratospheric glider vapor arcs (`?flags=sky-trails`, order 353).
// Prepended with `stf16`/`stvec3` aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Uses deltaPosS-backed coordinates + cylinderCamRelPos + reversed-Z depthTex occlusion (or HW ro-depth),
// shared sunDir/sunColor Mie forward-scatter, hue-preserving HDR cap, polynomial math, and zero derivatives.

const ST_PI: f32 = 3.141592653589793;
const ST_TWO_PI: f32 = 6.283185307179586;
const ST_HDR_CAP: f32 = 2.4;

override ST_HW_DEPTH: bool = false;

struct SkyTrailUniforms {
  // x: active node count, y: timeS, z: reducedMotion (0 or 1), w: shimmerHz (<= 0.30 Hz)
  info: vec4<f32>,
  // rgb: tint, w: segments per trail
  tint: vec4<f32>,
  // x: driftPhase, y: arcScale
  motion: vec4<f32>,
};

struct SkyTrailNodeData {
  // x: ds, y: du, z: h, w: widthM
  base: vec4<f32>,
  // xyz: dir * lengthM, w: intensity
  trail: vec4<f32>,
  // x: kindId (0=cargo twin-contrail, 1=glider thermal arc), y: curveU, z: phaseSeed, w: fadeScale
  attrs: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> st: SkyTrailUniforms;
@group(0) @binding(2) var<storage, read> nodes: array<SkyTrailNodeData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec3<f32>,
  @location(2) @interpolate(flat, either) kind: f32,
};

fn stClampHdr(rgb: vec3<f32>) -> stvec3 {
  // Pre-cast clamp to [0, 64] guarantees finite f16 arithmetic even under extreme radiance.
  let finite = clamp(max(rgb, vec3<f32>(0.0)), vec3<f32>(0.0), vec3<f32>(64.0));
  let peak = max(finite.x, max(finite.y, finite.z));
  let scaled = select(finite, finite * (ST_HDR_CAP / max(peak, 1e-5)), peak > ST_HDR_CAP);
  return stvec3(stf16(scaled.x), stf16(scaled.y), stf16(scaled.z));
}

fn stPalette(kindId: f32, axialFrac: f32) -> vec3<f32> {
  if (kindId < 0.5) {
    // High-altitude orbital cargo twin-contrail: crisp silver-ice head fading into slate-cyan.
    return mix(vec3<f32>(0.84, 0.94, 1.00), vec3<f32>(0.42, 0.68, 0.98), axialFrac);
  }
  // Orbital glider vapor arc: warm sunlit gold-amber core cooling into cyan wake.
  return mix(vec3<f32>(1.00, 0.86, 0.44), vec3<f32>(0.34, 0.92, 0.98), axialFrac);
}

fn safeNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  if (len2 <= 1e-8) {
    return fallback;
  }
  return v * inverseSqrt(len2);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.color = vec3<f32>(0.0);
  out.kind = 0.0;

  let activeCount = u32(max(st.info.x, 0.0) + 0.5);
  if (iid >= activeCount) {
    return out;
  }

  if (!ST_HW_DEPTH) {
    let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
    if (depthDims.x <= 0 || depthDims.y <= 0) {
      return out;
    }
  }

  let n = nodes[iid];
  let intensity = clamp(n.trail.w, 0.0, 2.0);
  if (intensity <= 0.02) {
    return out;
  }

  let trailLen2 = dot(n.trail.xyz, n.trail.xyz);
  if (trailLen2 <= 1e-8) {
    return out;
  }
  let trailLen = sqrt(trailLen2);
  let fwdDir = n.trail.xyz / trailLen;

  // Guard degenerate trail head coinciding with camera origin.
  let headRel = cylinderCamRelPos(n.base.x, n.base.y, n.base.z, frame.cameraRing.z, frame.ring.x);
  if (dot(headRel, headRel) <= 1e-8) {
    return out;
  }

  let segCount = max(st.tint.w, 1.0);
  let segIdx = f32(vid >> 1u);
  let vCoord = clamp(segIdx / segCount, 0.0, 1.0);
  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);

  // Horizontal unit vector perpendicular to heading in cylindrical (s, u) coordinates.
  let horizLen2 = fwdDir.x * fwdDir.x + fwdDir.y * fwdDir.y;
  var horizPerp = vec2<f32>(0.0, 1.0);
  if (horizLen2 > 1e-8) {
    let invH = inverseSqrt(horizLen2);
    horizPerp = vec2<f32>(-fwdDir.y * invH, fwdDir.x * invH);
  }

  // Smooth lateral glider/cargo curve along the orbital Arch.
  let curveU = n.attrs.y * st.motion.y;
  let curveDisp = sin(vCoord * ST_PI) * curveU;
  let curveSlope = cos(vCoord * ST_PI) * (ST_PI * curveU / max(trailLen, 1.0));

  let arcDs = n.base.x - fwdDir.x * (vCoord * trailLen) + horizPerp.x * curveDisp;
  let arcDu = n.base.y - fwdDir.y * (vCoord * trailLen) + horizPerp.y * curveDisp;
  let arcH = n.base.z - fwdDir.z * (vCoord * trailLen);

  let axialRel = cylinderCamRelPos(arcDs, arcDu, arcH, frame.cameraRing.z, frame.ring.x);
  let axialLen2 = dot(axialRel, axialRel);
  if (axialLen2 <= 1e-8) {
    return out;
  }
  let toCam = -axialRel * inverseSqrt(axialLen2);

  let rawTan = vec3<f32>(
    fwdDir.x - horizPerp.x * curveSlope,
    fwdDir.y - horizPerp.y * curveSlope,
    fwdDir.z,
  );
  let tangent = safeNorm3(rawTan, fwdDir);

  let fallbackAxis = select(
    vec3<f32>(0.0, 0.0, 1.0),
    vec3<f32>(0.0, 1.0, 0.0),
    abs(tangent.z) > 0.92,
  );
  let fallbackSide = safeNorm3(cross(tangent, fallbackAxis), vec3<f32>(0.0, 1.0, 0.0));
  let side = safeNorm3(cross(tangent, toCam), fallbackSide);

  let halfWidth = max(n.base.w, 1.0) * 0.5 * (1.0 - 0.52 * vCoord);
  let worldPos = axialRel + side * (uCoord * halfWidth);
  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  let reducedMotion = st.info.z > 0.5;
  let shimmerHz = select(clamp(st.info.w, 0.0, 0.30), 0.0, reducedMotion);
  let phase = select(
    st.info.y * shimmerHz * ST_TWO_PI + n.attrs.z - vCoord * 2.2,
    n.attrs.z,
    reducedMotion,
  );
  let pulse = select(0.86 + 0.14 * sin(phase), 0.90, reducedMotion);

  // Shared sunlight & polynomial Mie forward-scatter (bounded at solar opposition).
  let rayDir = -toCam;
  let sunDir = safeNorm3(frame.sunDir.xyz, vec3<f32>(0.0, 0.0, 1.0));
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let fwd = max(dot(rayDir, sunDir), 0.0);
  let fwd2 = fwd * fwd;
  let fwd4 = fwd2 * fwd2;
  let sunBoost = 1.0 + sunVis * (0.28 + 0.45 * fwd4);
  let sunRad = clamp(max(frame.sunColor.rgb, vec3<f32>(0.0)), vec3<f32>(0.0), vec3<f32>(4.0));
  let sunPeak = max(max(sunRad.x, max(sunRad.y, sunRad.z)), 1e-4);
  let sunTint = mix(vec3<f32>(1.0), sunRad / sunPeak, 0.35 * sunVis);

  let rawColor =
    stPalette(n.attrs.x, vCoord) * st.tint.rgb * sunTint * (intensity * pulse * n.attrs.w * sunBoost);
  let cappedColor = stClampHdr(rawColor);

  out.pos = clip;
  out.uv = vec2<f32>(uCoord, vCoord);
  out.color = vec3<f32>(f32(cappedColor.x), f32(cappedColor.y), f32(cappedColor.z));
  out.kind = n.attrs.x;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  if (!ST_HW_DEPTH) {
    let dims = vec2<i32>(textureDimensions(depthTex, 0));
    if (dims.x <= 0 || dims.y <= 0) {
      return vec4<f32>(0.0);
    }
    let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (in.pos.z < sceneDepth) {
      return vec4<f32>(0.0);
    }
  }

  let absU = abs(in.uv.x);
  if (absU >= 1.0) {
    return vec4<f32>(0.0);
  }

  let v = clamp(in.uv.y, 0.0, 1.0);
  let axialFade = smoothstep(0.0, 0.06, v) * (1.0 - smoothstep(0.28, 1.0, v));

  var crossProfile = 0.0;
  if (in.kind < 0.5) {
    // Twin condensation contrail cores at +/- 0.52 with soft inner wake.
    let coreDist = clamp(abs(absU - 0.52) / 0.28, 0.0, 1.0);
    let twinCore = (1.0 - coreDist * coreDist);
    let innerWake = (1.0 - absU * absU) * 0.22;
    crossProfile = twinCore * twinCore + innerWake;
  } else {
    // Sleek orbital glider vapor arc with tight glowing centerline.
    let u2 = absU * absU;
    crossProfile = (1.0 - u2) * (1.0 - u2);
  }

  let weight = stf16(clamp(crossProfile * axialFade * 0.88, 0.0, 4.0));
  let baseRgb = stClampHdr(in.color);
  let emissive = baseRgb * weight;
  let clamped = stClampHdr(vec3<f32>(f32(emissive.x), f32(emissive.y), f32(emissive.z)));
  return vec4<f32>(f32(clamped.x), f32(clamped.y), f32(clamped.z), 0.0);
}
