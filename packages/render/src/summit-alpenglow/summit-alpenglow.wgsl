// High-Peak Sunset & Sunrise Rose-Coral Alpenglow Atmospheric Halo (`?flags=summit-alpenglow`,
// order 384 = PASS_ORDER.clouds + 74).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw (`draw(6, visible)`), WCAG-calm additive blending (`one`, `one`),
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, exact `cylinderCamRelPos`,
// left-handed Arcward camera-facing billboard basis, zero power calls, zero fragment derivatives,
// strict `smoothstep(lo < hi)`, HDR cap (`<= 0.28`), and exact 0-px `reducedMotion` freeze.

struct SummitAlpenglowUniforms {
  // x: animTimeS (strictly 0 under reducedMotion), y: hdrCap (<= 0.28), z: strength, w: deepTwilight01
  params: vec4<f32>,
  // xyz: unit sun direction, w: sunElevRad
  sunDir: vec4<f32>,
  // rgb: warm sunlit rose-coral crest tint, w: reserved
  coralColor: vec4<f32>,
  // rgb: deeper blue-hour magenta-crimson twilight veil tint, w: reserved
  crimsonColor: vec4<f32>,
};

struct SummitAlpenglowInstance {
  // x: ds, y: du, z: summitH (>= 340 m), w: halfHeightM
  anchorAndElev: vec4<f32>,
  // x: halfWidthM, y: prominence01, z: phase01, w: distFade
  shapeAndGlow: vec4<f32>,
  // x: crimsonBias, yzw: reserved
  tintMeta: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: u (0..1), y: v (0 = top halo -> 1 = lower shoulder), z: glowScale, w: crimsonMix
  @location(0) uvGlowMix: savec4,
  // x: phase01, y: sunSideBias (-1..1), z: prominence01, w: reserved
  @location(1) @interpolate(flat) haloInfo: savec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sa: SummitAlpenglowUniforms;
@group(0) @binding(2) var<storage, read> summits: array<SummitAlpenglowInstance>;

const SA_TAU: f32 = 6.28318530718;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let s = summits[iid];
  var u = 0.0;
  var v = 0.0;
  if (vid == 1u) {
    u = 0.0;
    v = 1.0;
  } else if (vid == 2u) {
    u = 1.0;
    v = 0.0;
  } else if (vid == 3u) {
    u = 1.0;
    v = 0.0;
  } else if (vid == 4u) {
    u = 0.0;
    v = 1.0;
  } else if (vid == 5u) {
    u = 1.0;
    v = 1.0;
  }

  let dsBase = s.anchorAndElev.x;
  let duBase = s.anchorAndElev.y;
  let summitH = s.anchorAndElev.z;
  let halfH = s.anchorAndElev.w;
  let halfW = s.shapeAndGlow.x;
  let prom01 = s.shapeAndGlow.y;
  let phase01 = s.shapeAndGlow.z;
  let distFade = s.shapeAndGlow.w;

  // Left-handed Arcward horizontal camera-facing billboard basis perpendicular to camera ray.
  let horizLen = max(length(vec2<f32>(dsBase, duBase)), 1.0);
  let rightS = -duBase / horizLen;
  let rightU = dsBase / horizLen;

  // Slight horizontal broadening toward the summit's lower shoulders.
  let widthScale = mix(0.92, 1.18, v);
  let across = (u - 0.5) * 2.0 * halfW * widthScale;
  let ds = dsBase + rightS * across;
  let du = duBase + rightU * across;

  // Center the luminous halo slightly above the summit crest so alpenglow crowns the peak.
  let altM = summitH + (0.68 - v) * 1.45 * halfH;
  let camRel = cylinderCamRelPos(ds, du, altM, frame.cameraRing.z, frame.ring.x);

  // Project horizontal sun direction onto billboard right axis so sunlit flank glows warmest.
  let sunSideBias = clamp(sa.sunDir.x * rightS + sa.sunDir.y * rightU, -1.0, 1.0);
  let glowScale = sa.params.z * distFade * (0.55 + 0.45 * prom01);
  let crimsonMix = clamp(s.tintMeta.x * 0.55 + sa.params.w * 0.55, 0.0, 1.0);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvGlowMix = savec4(saf16(u), saf16(v), saf16(glowScale), saf16(crimsonMix));
  out.haloInfo = savec4(saf16(phase01), saf16(sunSideBias), saf16(prom01), saf16(0.0));
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvGlowMix.x);
  let v = f32(in.uvGlowMix.y);
  let glowScale = f32(in.uvGlowMix.z);
  let crimsonMix = f32(in.uvGlowMix.w);
  let phase01 = f32(in.haloInfo.x);
  let sunSideBias = f32(in.haloInfo.y);

  if (glowScale <= 0.002) {
    discard;
  }

  // Smooth quad-edge mask so billboard corners never show.
  let edgeU = smoothstep(0.0, 0.24, u) * (1.0 - smoothstep(0.76, 1.0, u));
  let edgeV = smoothstep(0.0, 0.22, v) * (1.0 - smoothstep(0.78, 1.0, v));
  let edgeMask = edgeU * edgeV;
  if (edgeMask <= 0.003) {
    discard;
  }

  // Soft elliptical alpenglow veil biased subtly toward the sunlit ridge flank.
  let sunShift = sunSideBias * 0.12;
  let dx = (u - (0.5 + sunShift)) * 2.1;
  let dy = (v - 0.52) * 2.3;
  let r2 = dx * dx + dy * dy;
  let haloCore = 1.0 / (1.0 + 2.4 * r2 + 1.8 * r2 * r2);

  // Serene twilight atmospheric veil shimmer (0 motion when animTimeS == 0 under reducedMotion).
  let animT = sa.params.x;
  let waveA = 0.5 + 0.5 * sin((u * 3.2 + phase01) * SA_TAU - animT * 0.22 + v * 2.4);
  let waveB = 0.5 + 0.5 * sin((u * 5.4 - phase01 * 1.4) * SA_TAU + animT * 0.16 - v * 3.1);
  let veilMod = 0.72 + 0.28 * (0.6 * waveA + 0.4 * waveB);

  // Blend warm rose-coral upper crown with deeper crimson-rose twilight aura.
  let flankWarmth = clamp(0.5 + (u - 0.5) * sunSideBias * 0.9, 0.0, 1.0);
  let crownMix = clamp(crimsonMix * (0.65 + 0.35 * v) - 0.22 * flankWarmth, 0.0, 1.0);
  let tint = mix(sa.coralColor.rgb, sa.crimsonColor.rgb, crownMix);

  let rawRgb = tint * haloCore * veilMod * edgeMask * glowScale * 0.58;
  let clamped = min(rawRgb, vec3<f32>(sa.params.y));

  let maxCh = max(clamped.r, max(clamped.g, clamped.b));
  if (maxCh <= 0.0015) {
    discard;
  }

  return vec4<f32>(clamped, 0.0);
}
