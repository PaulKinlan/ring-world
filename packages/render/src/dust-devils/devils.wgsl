// Tapered helical dust-devil vortices drifting over sunlit plains (`?flags=dust-devils`, order 354).
// Prepended with FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts. Uses cylinderCamRelPos and
// explicit reversed-Z depthTex occlusion (zero depthStencilAttachment) to coalesce cleanly.

const DD_TWO_PI: f32 = 6.283185307179586;

struct DustDevilUniforms {
  // x: active devil count, y: timeS, z: reducedMotion (0 or 1), w: maxPulseHz (<= 0.25 Hz)
  info: vec4<f32>,
  // xyz: camera right vector, w: sunLitAirGain
  camRight: vec4<f32>,
  // xyz: camera up vector, w: ribbonsPerDevil
  camUp: vec4<f32>,
};

struct DustDevilData {
  // x: ds, y: du, z: groundH, w: radiusM
  baseAndRadius: vec4<f32>,
  // x: heightM, y: intensity, z: toneId (0=ochre, 1=terracotta, 2=limestone, 3=silt), w: phaseOffset
  shapeAndTone: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> dd: DustDevilUniforms;
@group(0) @binding(2) var<storage, read> devils: array<DustDevilData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec3<f32>,
  @location(2) @interpolate(flat) mode: f32,
};

fn ddToneColor(toneId: f32) -> vec3<f32> {
  if (toneId < 0.5) {
    // Warm ochre ring-plain dust funnel.
    return vec3<f32>(0.96, 0.67, 0.34);
  }
  if (toneId < 1.5) {
    // Iron-rich terracotta canyon silt.
    return vec3<f32>(0.94, 0.48, 0.30);
  }
  if (toneId < 2.5) {
    // Sunlit pale limestone karst dust.
    return vec3<f32>(0.92, 0.84, 0.68);
  }
  // Alluvial basin fine silt cloud.
  return vec3<f32>(0.82, 0.72, 0.52);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.color = vec3<f32>(0.0);
  out.mode = 0.0;

  let ribbonsPerDevil = max(u32(dd.camUp.w + 0.5), 1u);
  let devilIdx = iid / ribbonsPerDevil;
  let subIdx = iid % ribbonsPerDevil;
  let activeCount = u32(max(dd.info.x, 0.0) + 0.5);
  if (devilIdx >= activeCount) {
    return out;
  }

  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let d = devils[devilIdx];
  let ds = d.baseAndRadius.x;
  let du = d.baseAndRadius.y;
  let baseH = d.baseAndRadius.z;
  let radiusM = max(d.baseAndRadius.w, 3.0);
  let heightM = max(d.shapeAndTone.x, 14.0);
  let intensity = clamp(d.shapeAndTone.y, 0.0, 2.0);
  let toneId = d.shapeAndTone.z;
  let phaseOffset = d.shapeAndTone.w;
  if (intensity <= 0.02) {
    return out;
  }

  let horizDist2 = ds * ds + du * du;
  if (horizDist2 > 6500.0 * 6500.0) {
    return out;
  }

  let reducedMotion = dd.info.z > 0.5;
  let timeS = select(dd.info.y, 0.0, reducedMotion);
  let pulseHz = select(clamp(dd.info.w, 0.0, 0.25), 0.0, reducedMotion);
  let airGain = clamp(dd.camRight.w, 0.05, 1.5);

  let isCapWisp = subIdx >= 10u;
  let laneCount = select(10.0, 4.0, isCapWisp);
  let lane = f32(select(subIdx, subIdx - 10u, isCapWisp));
  let laneFrac = lane / laneCount;

  // Helical upward funnel transport; frozen cleanly under reducedMotion.
  let swirlCycles = select(0.16 * intensity, 0.0, reducedMotion);
  let hBase = fract(laneFrac + phaseOffset + timeS * swirlCycles * 0.55);
  let segSpan = select(0.20, 0.14, isCapWisp);
  let h0 = select(hBase, 0.68 + 0.24 * hBase, isCapWisp);
  let h1 = min(h0 + segSpan, 1.0);

  let edgeFade0 = smoothstep(0.0, 0.12, h0) * (1.0 - smoothstep(0.78, 1.0, h0));
  let edgeFade1 = smoothstep(0.0, 0.12, h1) * (1.0 - smoothstep(0.78, 1.0, h1));
  if (max(edgeFade0, edgeFade1) <= 0.01) {
    return out;
  }

  // Tapered funnel profile: narrow turbulent base widening smoothly toward top anvil cloud.
  let funnel0 = 0.28 + 0.88 * h0 * h0;
  let funnel1 = 0.28 + 0.88 * h1 * h1;
  let turns = 3.2;
  let swirlRate = select(0.25 * intensity * DD_TWO_PI, 0.0, reducedMotion);
  let theta0 = phaseOffset * DD_TWO_PI + h0 * turns * DD_TWO_PI + timeS * swirlRate;
  let theta1 = phaseOffset * DD_TWO_PI + h1 * turns * DD_TWO_PI + timeS * swirlRate;

  let ds0 = ds + cos(theta0) * radiusM * funnel0;
  let du0 = du + sin(theta0) * radiusM * funnel0;
  let ds1 = ds + cos(theta1) * radiusM * funnel1;
  let du1 = du + sin(theta1) * radiusM * funnel1;

  let p0 = cylinderCamRelPos(ds0, du0, baseH + h0 * heightM, frame.cameraRing.z, frame.ring.x);
  let p1 = cylinderCamRelPos(ds1, du1, baseH + h1 * heightM, frame.cameraRing.z, frame.ring.x);
  let pMid = 0.5 * (p0 + p1);
  let segVec = p1 - p0;
  let segLen2 = dot(segVec, segVec);
  let midLen2 = dot(pMid, pMid);
  if (segLen2 <= 1e-8 || midLen2 <= 1e-8) {
    return out;
  }
  let tangent = segVec * inverseSqrt(segLen2);
  let toCam = -pMid * inverseSqrt(midLen2);
  var side = cross(tangent, toCam);
  let sideLen2 = dot(side, side);
  if (sideLen2 > 1e-8) {
    side = side * inverseSqrt(sideLen2);
  } else {
    side = dd.camRight.xyz;
  }

  let halfWidth = clamp(radiusM * select(0.22, 0.34, isCapWisp) * (0.45 + 0.75 * h0), 0.8, 12.0);
  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);
  let vCoord = select(0.0, 1.0, (vid & 2u) != 0u);
  let axialPos = mix(p0, p1, vCoord);
  let worldPos = axialPos + side * (uCoord * halfWidth);

  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (clip.w <= 1e-4) {
    return out;
  }

  let shimmer = sin(timeS * pulseHz * DD_TWO_PI + (laneFrac + phaseOffset) * DD_TWO_PI);
  let pulse = select(0.84 + 0.16 * shimmer, 0.90, reducedMotion);
  let distFade = 1.0 - smoothstep(2800.0, 6200.0, sqrt(max(horizDist2, 1.0)));
  let alpha = clamp(intensity * airGain * max(edgeFade0, edgeFade1) * pulse * distFade, 0.0, 1.2);

  out.pos = clip;
  out.uv = vec2<f32>(uCoord, vCoord * 2.0 - 1.0);
  out.color = ddToneColor(toneId) * alpha;
  out.mode = select(0.0, 1.0, isCapWisp);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u2 = in.uv.x * in.uv.x;
  let v2 = in.uv.y * in.uv.y;
  if (u2 >= 1.0 || v2 >= 1.0) {
    return vec4<f32>(0.0);
  }

  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x <= 0 || dims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (in.pos.z < sceneDepth) {
    return vec4<f32>(0.0);
  }

  let radial = (1.0 - u2) * (1.0 - u2);
  let axial = 1.0 - v2 * v2;
  let dustCore = (1.0 - u2) * (1.0 - u2) * (1.0 - u2) * 0.55;
  let energy = (radial + dustCore) * axial * select(1.0, 0.78, in.mode > 0.5);
  return vec4<f32>(in.color * energy, 0.0);
}
