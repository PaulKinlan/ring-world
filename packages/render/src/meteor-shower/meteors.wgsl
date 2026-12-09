// Upper-atmosphere meteoroid entry streaks & ionized plasma trails (`?flags=meteor-shower`, order 350).
// Prepended with FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts. Uses deltaPosS-backed
// coordinates + cylinderCamRelPos + reversed-Z depthTex occlusion and zero depthStencilAttachment.

const MS_TWO_PI: f32 = 6.283185307179586;

struct MeteorUniforms {
  // x: active node count, y: timeS, z: reducedMotion (0 or 1), w: glideRateHz (<= 0.25 Hz)
  info: vec4<f32>,
  // rgb: tint, w: segment count
  tint: vec4<f32>,
  // x: twilightFade, y: dropScale
  atmosphere: vec4<f32>,
};

struct MeteorNodeData {
  // x: ds, y: du, z: h, w: widthM
  base: vec4<f32>,
  // xyz: dir * lengthM, w: intensity
  trail: vec4<f32>,
  // x: paletteId (0=bolide white-cyan, 1=emerald oxygen, 2=amber sodium), y: dropM, z: phaseSeed, w: scale
  attrs: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ms: MeteorUniforms;
@group(0) @binding(2) var<storage, read> nodes: array<MeteorNodeData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec3<f32>,
  @location(2) @interpolate(flat) paletteId: f32,
};

fn msPalette(paletteId: f32, vCoord: f32) -> vec3<f32> {
  if (paletteId < 0.5) {
    // Incandescent white-cyan bolide cooling into cobalt ion plasma.
    return mix(vec3<f32>(1.00, 0.99, 0.94), vec3<f32>(0.34, 0.78, 1.00), vCoord);
  }
  if (paletteId < 1.5) {
    // Atomic oxygen green-emerald ablation wake.
    return mix(vec3<f32>(0.96, 1.00, 0.90), vec3<f32>(0.26, 0.96, 0.64), vCoord);
  }
  // Sodium/silicate golden amber streak fading into magenta-violet.
  return mix(vec3<f32>(1.00, 0.90, 0.52), vec3<f32>(0.86, 0.44, 0.98), vCoord);
}

fn msSafeNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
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
  out.paletteId = 0.0;

  let activeCount = u32(max(ms.info.x, 0.0) + 0.5);
  if (iid >= activeCount) {
    return out;
  }

  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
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

  let headRel = cylinderCamRelPos(n.base.x, n.base.y, n.base.z, frame.cameraRing.z, frame.ring.x);
  if (dot(headRel, headRel) <= 1e-8) {
    return out;
  }

  let segCount = max(ms.tint.w, 1.0);
  let segIdx = f32(vid >> 1u);
  let vCoord = clamp(segIdx / segCount, 0.0, 1.0);
  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);

  // Subtle upward curve back toward high entry altitude (positive h curvature along tail).
  let dropH = n.attrs.y * ms.atmosphere.y;
  let arcLift = dropH * (vCoord * vCoord);
  let arcSlope = 2.0 * dropH * vCoord / max(trailLen, 1.0);

  let pDs = n.base.x - fwdDir.x * (vCoord * trailLen);
  let pDu = n.base.y - fwdDir.y * (vCoord * trailLen);
  let pH = n.base.z - fwdDir.z * (vCoord * trailLen) + arcLift;

  let axialRel = cylinderCamRelPos(pDs, pDu, pH, frame.cameraRing.z, frame.ring.x);
  let axialLen2 = dot(axialRel, axialRel);
  if (axialLen2 <= 1e-8) {
    return out;
  }
  let toCam = -axialRel * inverseSqrt(axialLen2);

  let rawTan = vec3<f32>(fwdDir.x, fwdDir.y, fwdDir.z - arcSlope);
  let tangent = msSafeNorm3(rawTan, fwdDir);
  let fallbackAxis = select(
    vec3<f32>(0.0, 0.0, 1.0),
    vec3<f32>(0.0, 1.0, 0.0),
    abs(tangent.z) > 0.92,
  );
  let fallbackSide = msSafeNorm3(cross(tangent, fallbackAxis), vec3<f32>(0.0, 1.0, 0.0));
  let side = msSafeNorm3(cross(tangent, toCam), fallbackSide);

  // Tapering luminous bolide head into thin ionized wake.
  let headBulge = select(1.0, 1.35, vCoord < 0.18);
  let halfW = max(n.base.w, 1.0) * 0.5 * headBulge * (1.0 - 0.68 * vCoord);
  let worldPos = axialRel + side * (uCoord * halfW);
  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  let reducedMotion = ms.info.z > 0.5;
  let rateHz = select(clamp(ms.info.w, 0.0, 0.25), 0.0, reducedMotion);
  let glide = select(
    0.85 + 0.15 * sin(ms.info.y * rateHz * MS_TWO_PI + n.attrs.z),
    0.92,
    reducedMotion,
  );

  out.pos = clip;
  out.uv = vec2<f32>(uCoord, vCoord);
  out.color = msPalette(n.attrs.x, vCoord) * ms.tint.rgb * (intensity * glide * n.attrs.w);
  out.paletteId = n.attrs.x;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (in.pos.z < sceneDepth) {
    return vec4<f32>(0.0);
  }

  let absU = abs(in.uv.x);
  if (absU >= 1.0) {
    return vec4<f32>(0.0);
  }

  let v = clamp(in.uv.y, 0.0, 1.0);
  let u2 = absU * absU;
  let coreProfile = (1.0 - u2) * (1.0 - u2);
  let headGlow = (1.0 - smoothstep(0.0, 0.16, v)) * 0.65;
  let tailFade = smoothstep(0.0, 0.04, v) * (1.0 - smoothstep(0.18, 1.0, v));
  let strength = (coreProfile * tailFade + coreProfile * headGlow) * 0.95;

  return vec4<f32>(in.color * strength, 0.0);
}
