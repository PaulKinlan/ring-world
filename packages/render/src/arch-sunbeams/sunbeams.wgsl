// Volumetric crepuscular light shafts (`?flags=arch-sunbeams`, order 342).
// Prepended with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Uses cylinderCamRelPos + reversed-Z depthTex / HW early-Z occlusion, hue-preserving HDR cap,
// and zero depthStencilAttachment on depthless sharedColorPass hosts.

const SB_TWO_PI: f32 = 6.283185307179586;
const SB_HDR_CAP: f32 = 1.85;
// Compile-time specialization: `true` on read-only-depth sharedColorPass pipelines where hardware
// reversed-Z `depthCompare: 'greater-equal'` performs Early-Z rejection without per-pixel depth loads.
override SB_HW_DEPTH: bool = false;

struct SunbeamUniforms {
  // x: active shaft count, y: timeS, z: reducedMotion (0 or 1), w: driftHz (<= 0.25 Hz)
  info: vec4<f32>,
  // xyz: normalized local sun direction (upward along shaft), w: penumbraFactor
  sunDir: vec4<f32>,
  // rgb: star colour tint, w: densityAndSkyScale
  tint: vec4<f32>,
};

struct SunbeamShaftData {
  // x: ds, y: du, z: baseH, w: radiusM
  base: vec4<f32>,
  // x: lengthM, y: intensity, z: paletteId (0=amber-gold, 1=zenith-crisp), w: phaseOffset
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sb: SunbeamUniforms;
@group(0) @binding(2) var<storage, read> shafts: array<SunbeamShaftData>;
@group(0) @binding(3) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: sbvec3,
  @location(2) @interpolate(flat, either) phase: f32,
};

fn sbShaftPalette(paletteId: f32, vFrac: f32) -> sbvec3 {
  if (paletteId < 0.5) {
    // Warm amber-gold terminator & shadow-square penumbra shaft.
    let groundCol = sbvec3(sbf16(1.00), sbf16(0.76), sbf16(0.36));
    let upperCol = sbvec3(sbf16(1.00), sbf16(0.92), sbf16(0.68));
    return mix(groundCol, upperCol, sbf16(vFrac));
  }
  // Crisp sky-scattered zenith god-ray.
  let groundCol = sbvec3(sbf16(0.82), sbf16(0.94), sbf16(1.00));
  let upperCol = sbvec3(sbf16(0.98), sbf16(0.99), sbf16(1.00));
  return mix(groundCol, upperCol, sbf16(vFrac));
}

fn sbClampHdr(rgb: vec3<f32>) -> vec3<f32> {
  let safe = vec3<f32>(
    select(0.0, rgb.x, rgb.x > 0.0 && rgb.x < 1e6),
    select(0.0, rgb.y, rgb.y > 0.0 && rgb.y < 1e6),
    select(0.0, rgb.z, rgb.z > 0.0 && rgb.z < 1e6),
  );
  let peak = max(safe.x, max(safe.y, safe.z));
  return select(safe, safe * (SB_HDR_CAP / max(peak, 1e-6)), peak > SB_HDR_CAP);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.color = sbvec3(sbf16(0.0));
  out.phase = 0.0;

  let activeCount = u32(max(sb.info.x, 0.0) + 0.5);
  if (iid >= activeCount) {
    return out;
  }

  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let s = shafts[iid];
  let radiusM = max(s.base.w, 6.0);
  let lengthM = max(s.style.x, 40.0);
  let intensity = clamp(s.style.y, 0.0, 1.5);
  if (intensity <= 0.02) {
    return out;
  }

  let reducedMotion = sb.info.z > 0.5;
  let driftHz = select(clamp(sb.info.w, 0.0, 0.25), 0.0, reducedMotion);
  let driftPhase = select(sb.info.y * driftHz * SB_TWO_PI, 0.0, reducedMotion) + s.style.w * SB_TWO_PI;
  let driftOffsetS = select(sin(driftPhase) * radiusM * 0.28, 0.0, reducedMotion);

  let baseRel = cylinderCamRelPos(
    s.base.x + driftOffsetS,
    s.base.y,
    s.base.z,
    frame.cameraRing.z,
    frame.ring.x,
  );
  let dirLen2 = dot(sb.sunDir.xyz, sb.sunDir.xyz);
  var dir = vec3<f32>(0.2, 0.08, 0.976);
  if (dirLen2 > 1e-8 && dirLen2 < 1e20) {
    dir = sb.sunDir.xyz * inverseSqrt(dirLen2);
  }

  let topRel = baseRel + dir * lengthM;
  let midRel = 0.5 * (baseRel + topRel);
  let midLen2 = dot(midRel, midRel);
  if (!(midLen2 > 1e-8 && midLen2 < 1e20)) {
    return out;
  }
  let toCam = -midRel * inverseSqrt(midLen2);
  var side = cross(dir, toCam);
  let sideLen2 = dot(side, side);
  if (sideLen2 > 1e-8 && sideLen2 < 1e20) {
    side = side * inverseSqrt(sideLen2);
  } else {
    side = vec3<f32>(0.0, 1.0, 0.0);
  }

  let uCoord = select(-1.0, 1.0, (vid & 1u) != 0u);
  let vFrac = select(0.0, 1.0, (vid & 2u) != 0u);
  let spreadWidth = radiusM * mix(1.15, 0.55, vFrac);
  let worldPos = mix(baseRel, topRel, vFrac) + side * (uCoord * spreadWidth);

  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);
  if (!(clip.w > 1e-4 && clip.w < 1e12)) {
    return out;
  }

  let dist = sqrt(midLen2);
  let distFade = 1.0 - smoothstep(4200.0, 8200.0, dist);
  let shimmer = select(0.84 + 0.16 * sin(driftPhase * 0.8), 0.90, reducedMotion);
  let envScale = intensity * clamp(sb.sunDir.w + 0.35, 0.2, 1.5) * clamp(sb.tint.w, 0.1, 1.5);
  let tintClamped = clamp(sb.tint.rgb, vec3<f32>(0.0), vec3<f32>(4.0));
  let tintF = sbvec3(sbf16(tintClamped.r), sbf16(tintClamped.g), sbf16(tintClamped.b));
  let shaftScale = clamp(envScale * distFade * shimmer * 0.65, 0.0, 16.0);
  let shaftCol = sbShaftPalette(s.style.z, vFrac) * tintF * sbf16(shaftScale);

  out.pos = clip;
  out.uv = vec2<f32>(uCoord, vFrac);
  out.color = shaftCol;
  out.phase = s.style.w * SB_TWO_PI + driftPhase * 0.4;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let absU = abs(in.uv.x);
  let u2 = absU * absU;
  if (u2 >= 1.0) {
    return vec4<f32>(0.0);
  }

  if (!SB_HW_DEPTH) {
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

  let v = clamp(in.uv.y, 0.0, 1.0);
  let oneMinusU2 = 1.0 - u2;
  let radial = oneMinusU2 * oneMinusU2 * oneMinusU2;
  let bottomFade = smoothstep(0.0, 0.12, v);
  let topTaper = 1.0 - smoothstep(0.30, 1.0, v);
  let beams = 0.72 + 0.28 * sin(in.uv.x * 15.70796327 + in.phase);
  // Subtle power-free Tyndall core mist glow along mid-altitude shaft interior.
  let tyndallCore = (1.0 - smoothstep(0.0, 0.42, absU)) * smoothstep(0.08, 0.42, v) * (1.0 - smoothstep(0.55, 0.98, v)) * 0.16;
  let energy = radial * bottomFade * (topTaper * topTaper) * beams + tyndallCore * bottomFade;
  let rgb = sbClampHdr(vec3<f32>(in.color) * energy);
  return vec4<f32>(rgb, 0.0);
}
