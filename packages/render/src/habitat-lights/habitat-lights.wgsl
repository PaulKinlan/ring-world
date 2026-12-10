// Instanced nocturnal settlement clusters, coastal harbor lights & ridgeway lanterns
// (`?flags=habitat-lights`, order 292). Prepended by `pass.ts` with f16/f32 type aliases
// (`hlf16`, `hlvec2..hlvec4`), FRAME_UNIFORMS_WGSL, and CYLINDER_MATH_WGSL.
//
// Design invariants:
// - Additive HDR soft radial point-sprites coalesced into `sharedColorPass` (`depthWriteEnabled: false`,
//   `depthCompare: 'greater-equal'`, reversed-Z occluded by foreground ridges & structures).
// - Zero geometric shrinking with distance: physical glow radius projects naturally with a soft
//   minimum legible pinpoint floor while intensity smoothly attenuates across 6.5..8.0 km.
// - Calm atmospheric twinkle (`0.22..0.32 Hz <= 0.35 Hz`), strictly frozen to exact 0-px delta
//   when `reducedMotion` sets `hlParams.config.y = 0.0`. Zero `pow()` calls.

struct HabitatLightsParams {
  // x: animTimeS (wrapped), y: motionScale (0 when reducedMotion, 1 otherwise),
  // z: nightGain [0..1] (smoothly 0 above sunVis 0.35), w: reserved
  config: vec4<f32>,
};

struct HabitatLightInstance {
  // xyz: camera-relative tangent ds, du, absolute h (m); w: physical halo radiusM
  posRadius: vec4<f32>,
  // rgb: pre-scaled warm amber/gold linear radiance (R > G > B), w: twinkle phase [0..1]
  colorPhase: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> hlParams: HabitatLightsParams;
@group(0) @binding(2) var<storage, read> hlLights: array<HabitatLightInstance>;

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: hlvec2,
  @location(1) radiance: hlvec3,
};

const HABITAT_LIGHTS_HDR_CAP: f32 = 2.4;

const QUAD_CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-1.0, -1.0),
  vec2<f32>(1.0, -1.0),
  vec2<f32>(1.0, 1.0),
  vec2<f32>(-1.0, -1.0),
  vec2<f32>(1.0, 1.0),
  vec2<f32>(-1.0, 1.0),
);

// Hue-preserving NaN-safe HDR clamp for nocturnal settlement lamps & harbor lanterns.
fn clampHabitatLightHdr(rgb: vec3<f32>) -> vec3<f32> {
  let finite = select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0));
  let peak = max(finite.x, max(finite.y, finite.z));
  if (peak <= HABITAT_LIGHTS_HDR_CAP) {
    return finite;
  }
  return finite * (HABITAT_LIGHTS_HDR_CAP / peak);
}

@vertex
fn vsHabitatLight(
  @builtin(vertex_index) vertIdx: u32,
  @builtin(instance_index) instIdx: u32,
) -> VOut {
  var out: VOut;
  let nightGain = clamp(hlParams.config.z, 0.0, 1.0);
  if (nightGain <= 0.002) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let light = hlLights[instIdx];
  let worldDs = light.posRadius.x;
  let worldDu = light.posRadius.y;
  let worldH = light.posRadius.z;
  let radiusM = max(0.8, light.posRadius.w);

  // Curved ringworld / O'Neill cylinder tangent transform matching Terrain/Models/Landmarks.
  let invR = 1.0 / max(1000.0, frame.ring.x);
  let theta = worldDs * invR;
  let halfTheta = 0.5 * theta;
  let s1 = sincSafe(theta);
  let s2 = sincSafe(halfTheta);
  let sinTheta = theta * s1;
  let sinHalf = halfTheta * s2;
  let camRelPos = vec3<f32>(
    worldDs * s1 - worldH * sinTheta,
    worldDu,
    (worldH - frame.cameraRing.z) + worldDs * (s2 * sinHalf) - 2.0 * worldH * (sinHalf * sinHalf),
  );

  let centerClip = frame.viewProj * vec4<f32>(camRelPos, 1.0);
  if (
    centerClip.w <= 0.25 ||
    abs(centerClip.x) > centerClip.w * 1.16 ||
    abs(centerClip.y) > centerClip.w * 1.16
  ) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let hasInternal = frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5;
  let vpSize = select(frame.viewport.xy, frame.internalSize.xy, hasInternal);
  let invVp = select(frame.viewport.zw, frame.internalSize.zw, hasInternal);

  // Project physical world halo radius into NDC with a crisp pinpoint floor (2.8 px) so
  // distant 5..8 km harbors shimmer naturally without sub-pixel aliasing or sudden popping.
  let focalY = max(0.25, abs(frame.viewProj[1].y));
  let projNdcY = (radiusM * focalY) / centerClip.w;
  let minNdcY = 5.6 * invVp.y;
  let maxNdcY = 0.14;
  let ndcHalfY = clamp(max(projNdcY, minNdcY), minNdcY, maxNdcY);
  let aspect = max(0.25, vpSize.x * invVp.y);
  let ndcHalfX = ndcHalfY / aspect;

  // Distance attenuation keeps close lamps warm & non-blinding while distant harbors stay luminous.
  let distM = length(camRelPos);
  let pinScale = min(1.0, projNdcY / max(ndcHalfY, 1e-5));
  let distAtten = mix(0.42, 1.0, pinScale) * (1.0 / (1.0 + distM * 0.00018));

  // Restrained low-frequency atmospheric twinkle (0.20..0.31 Hz <= 0.35 Hz), frozen cleanly at
  // 1.0 (0-px delta) when reducedMotion sets hlParams.config.y == 0.
  let motionScale = clamp(hlParams.config.y, 0.0, 1.0);
  let phase = light.colorPhase.w;
  let rateHz = 0.20 + phase * 0.11;
  let twinkleAngle = (hlParams.config.x * rateHz + phase) * 6.2831853 * motionScale;
  let twinkle = mix(1.0, 0.91 + 0.09 * sin(twinkleAngle), motionScale);

  let corner = QUAD_CORNERS[vertIdx];
  let clipXY = centerClip.xy + vec2<f32>(corner.x * ndcHalfX, corner.y * ndcHalfY) * centerClip.w;
  // Cap HDR radiance hue-safely before f16 varying cast for WCAG-calm night legibility & bloom friendliness.
  let radiance = clampHabitatLightHdr(light.colorPhase.rgb * (nightGain * distAtten * twinkle));

  out.clipPos = vec4<f32>(clipXY, centerClip.z, centerClip.w);
  out.uv = hlvec2(corner);
  out.radiance = hlvec3(radiance);
  return out;
}

@fragment
fn fsHabitatLight(in: VOut) -> @location(0) vec4<f32> {
  let r2 = dot(in.uv, in.uv);
  // Additive blend (one / one, alpha zero / one) with depthWriteEnabled: false: returning 0.0
  // outside the unit disc is an exact no-op while keeping hardware TBDR Early-Z active.
  if (r2 >= hlf16(1.0)) {
    return vec4<f32>(0.0);
  }

  // Dual-lobe incandescent core + soft warm atmospheric halo (algebraic falloff + exp, zero pow).
  let core = exp(r2 * hlf16(-13.5));
  let edge = hlf16(1.0) - r2;
  let halo = edge * edge * edge * hlf16(0.36);
  let col = clampHabitatLightHdr(vec3<f32>(in.radiance) * f32(core + halo));
  return vec4<f32>(col, 0.0);
}
