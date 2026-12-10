// Summit Lee-Side Orographic Banner Cloud Plumes shader
// (`?flags=banner-clouds`, unused order 387 = PASS_ORDER.clouds + 77).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(6, visibleCount)`), premultiplied alpha blending,
// depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal', exact cylinderCamRelPos,
// lee-side horizontal streamline ribbon with soft vertical camera-facing tilt, tapering wispy
// curl, sunlit silver-lining rim & twilight rose-gold tint, zero power calls, zero fragment
// derivatives, strict smoothstep(lo < hi), WCAG-calm HDR cap (<= 0.36), exact 0-px reducedMotion freeze.

struct BannerCloudUniforms {
  // x: animTimeS (0 under reducedMotion), y: sunIntensity (0..1), z: skyLight (0..1), w: hdrCap (0.36)
  params: vec4<f32>,
  // rgb: sunlit plume crest & rim highlight, w: twilightFactor (0..1)
  sunColor: vec4<f32>,
  // rgb: cool shadow-side cloud underside, w: reserved
  shadeColor: vec4<f32>,
  // xyz: unit local sunDir, w: reserved
  sunDir: vec4<f32>,
};

struct BannerCloudInstance {
  // x: ds, y: du, z: anchorZ, w: opacity
  posAndOpacity: vec4<f32>,
  // x: windDirS, y: windDirU, z: lengthM, w: heightM
  windAndSize: vec4<f32>,
  // x: windSpeedMps, y: phase01, z: maxDistM, w: curlAmp
  motionAndFade: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: along (0 = summit leeward attachment .. 1 = wispy downwind tail), y: across (-1..+1), z: opacity * distFade, w: phase01
  @location(0) uvFadePhase: bcvec4,
  // x: windSpeedMps, y: silverLiningGain, z: curlAmp, w: sunLitBias (0..1)
  @location(1) lightingInfo: bcvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> bc: BannerCloudUniforms;
@group(0) @binding(2) var<storage, read> banners: array<BannerCloudInstance>;

const BC_TAU: f32 = 6.28318530718;

fn safeBannerUnit(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let len2 = dot(v, v);
  if (!(len2 > 1e-8 && len2 <= 1e20)) {
    return fallback;
  }
  return v * inverseSqrt(max(len2, 1e-8));
}

fn clampBannerHdr(rgb: vec3<f32>, maxHdr: f32) -> vec3<f32> {
  let clean = max(rgb, vec3<f32>(0.0));
  let peak = max(clean.r, max(clean.g, clean.b));
  let cap = select(0.36, maxHdr, maxHdr > 0.0 && maxHdr <= 16.0);
  if (!(peak >= 0.0 && peak <= 1e6)) {
    return vec3<f32>(0.0);
  }
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return clean * scale;
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.uvFadePhase = bcvec4(bcf16(0.0));
  out.lightingInfo = bcvec4(bcf16(0.0));

  let inst = banners[iid];
  let ds0 = inst.posAndOpacity.x;
  let du0 = inst.posAndOpacity.y;
  let anchorZ = inst.posAndOpacity.z;
  let opacity = inst.posAndOpacity.w;

  let windS = inst.windAndSize.x;
  let windU = inst.windAndSize.y;
  let lengthM = inst.windAndSize.z;
  let halfHeightM = inst.windAndSize.w * 0.5;
  if (
    !(opacity > 1e-4 && opacity <= 2.0) ||
    !(lengthM > 0.0 && lengthM <= 1e5) ||
    !(halfHeightM > 0.0 && halfHeightM <= 1e4)
  ) {
    return out;
  }

  let windSpeed = clamp(inst.motionAndFade.x, 0.0, 100.0);
  let phase01 = clamp(inst.motionAndFade.y, 0.0, 1.0);
  let maxDistM = max(200.0, inst.motionAndFade.z);
  let curlAmp = clamp(inst.motionAndFade.w, 0.0, 4.0);

  var along = 0.0;
  var across = -1.0;
  if (vid == 1u) {
    along = 1.0;
    across = -1.0;
  } else if (vid == 2u) {
    along = 1.0;
    across = 1.0;
  } else if (vid == 3u) {
    along = 0.0;
    across = -1.0;
  } else if (vid == 4u) {
    along = 1.0;
    across = 1.0;
  } else if (vid == 5u) {
    along = 0.0;
    across = 1.0;
  }

  // Slight lee-side downward wave droop + gentle upward curl toward the trailing tip.
  let leeArchZ = (-0.07 * along + 0.045 * along * along) * lengthM;
  let ds = ds0 + windS * (along * lengthM);
  let du = du0 + windU * (along * lengthM);
  let zCenter = anchorZ + leeArchZ;

  // Base camera-relative position along the banner spine on the curved cylinder.
  let spineRel = cylinderCamRelPos(ds, du, zCenter, frame.cameraRing.z, frame.ring.x);
  let distM = length(spineRel);
  let viewDir = spineRel / max(1.0, distM);

  // Build hybrid camera-facing ribbon cross-axis perpendicular to wind stream so the banner
  // never collapses edge-on when viewed from overhead flight or from below the ridge.
  let windVec = safeBannerUnit(vec3<f32>(windS, windU, 0.0), vec3<f32>(1.0, 0.0, 0.0));
  let camCross = cross(viewDir, windVec);
  let crossLen = length(camCross);
  let billboardUp = select(vec3<f32>(0.0, 0.0, 1.0), camCross / max(crossLen, 1e-4), crossLen > 0.08);
  let orientSign = select(-1.0, 1.0, billboardUp.z >= 0.0);
  let ribbonUp = safeBannerUnit(
    mix(vec3<f32>(0.0, 0.0, 1.0), billboardUp * orientSign, 0.65),
    vec3<f32>(0.0, 0.0, 1.0),
  );

  // Taper width gracefully: swells quickly behind the rocky summit, then narrows to wispy filaments.
  let taper = (0.35 + 0.65 * smoothstep(0.0, 0.22, along)) * (1.0 - 0.55 * smoothstep(0.45, 1.0, along));
  let rel = spineRel + ribbonUp * (across * halfHeightM * taper);

  let distFade =
    (1.0 - smoothstep(maxDistM * 0.68, maxDistM, distM)) *
    smoothstep(18.0, 65.0, distM);
  let alphaOut = clamp(opacity * distFade, 0.0, 1.0);

  // Forward-sun silver-lining Mie scatter boost.
  let sunDir = safeBannerUnit(bc.sunDir.xyz, vec3<f32>(0.8, 0.0, 0.6));
  let sunDot = max(0.0, dot(viewDir, sunDir));
  let silverLining = clamp(bc.params.y, 0.0, 1.0) * (0.28 + 0.72 * sunDot * sunDot);
  let sunLitBias = clamp(0.45 + 0.55 * sunDir.z, 0.15, 1.0);

  out.pos = frame.viewProj * vec4<f32>(rel, 1.0);
  out.uvFadePhase = bcvec4(
    bcf16(along),
    bcf16(across),
    bcf16(alphaOut),
    bcf16(phase01),
  );
  out.lightingInfo = bcvec4(
    bcf16(windSpeed),
    bcf16(clamp(silverLining, 0.0, 2.0)),
    bcf16(curlAmp),
    bcf16(sunLitBias),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let along = f32(in.uvFadePhase.x);
  let across = f32(in.uvFadePhase.y);
  let baseAlpha = f32(in.uvFadePhase.z);
  let phase01 = f32(in.uvFadePhase.w);

  if (baseAlpha <= 1e-4) {
    return vec4<f32>(0.0);
  }

  let animTimeS = bc.params.x;
  let sunIntensity = bc.params.y;
  let skyLight = bc.params.z;
  let hdrCap = bc.params.w;

  let windSpeed = f32(in.lightingInfo.x);
  let silverLining = f32(in.lightingInfo.y);
  let curlAmp = f32(in.lightingInfo.z);
  let sunLitBias = f32(in.lightingInfo.w);

  // Leeward advection phase (exact 0 when reducedMotion freezes animTimeS = 0).
  let drift = animTimeS * (0.14 + 0.025 * windSpeed) + phase01 * BC_TAU;

  // Soft lee-wave spine deflection + wispy trailing curl filaments.
  let waveCenter = 0.16 * along * sin(along * 5.2 - drift * 1.15) * curlAmp;
  let vRel = across - waveCenter;
  let absV = abs(vRel);

  // Envelope: tight attachment at summit crest (`along -> 0`), smooth tapering wispy tail (`along -> 1`).
  let attachEnv = smoothstep(0.0, 0.14, along);
  let tailEnv = 1.0 - smoothstep(0.32, 1.0, along);
  let vertWidth = 0.92 - 0.35 * along;
  let vertEnv = 1.0 - smoothstep(0.18 * vertWidth, 0.96 * vertWidth, absV);

  // Multi-harmonic algebraic wispy cloud filaments (zero pow, zero derivatives).
  let wisp1 = 0.5 + 0.5 * sin(along * 13.5 - drift * 2.1 + vRel * 4.8);
  let wisp2 = 0.5 + 0.5 * cos(along * 23.0 - drift * 3.3 - vRel * 7.5 + phase01 * 4.0);
  let wisp3 = 0.5 + 0.5 * sin(along * 7.5 - drift * 1.2 + vRel * 2.6 + 1.4);
  let wisps = 0.42 + 0.32 * wisp1 + 0.18 * wisp2 + 0.08 * wisp3;

  // Shredding eddies near the tail tip for authentic spindrift/cloud-banner feathering.
  let tailShred = mix(1.0, smoothstep(0.28, 0.86, wisp1 * 0.65 + wisp2 * 0.35), smoothstep(0.35, 0.95, along));

  let density = attachEnv * tailEnv * vertEnv * wisps * tailShred;
  let alpha = clamp(density * baseAlpha * 0.88, 0.0, 0.82);
  if (alpha <= 1e-4) {
    return vec4<f32>(0.0);
  }

  // Vertical illumination gradient: bright sunlit upper crest & feathery edges, cool blue-slate underside.
  let topGrad = smoothstep(-0.65, 0.72, across);
  let rimEdge = (1.0 - smoothstep(0.05, 0.55, density)) * silverLining;
  let sunMix = clamp(topGrad * (0.45 + 0.55 * sunIntensity) * sunLitBias + rimEdge * 0.45, 0.0, 1.0);

  let safeShade = clamp(bc.shadeColor.xyz, vec3<f32>(0.0), vec3<f32>(4.0));
  let safeSun = clamp(bc.sunColor.xyz, vec3<f32>(0.0), vec3<f32>(4.0));
  let shade16 = bcvec3(bcf16(safeShade.x), bcf16(safeShade.y), bcf16(safeShade.z));
  let sun16 = bcvec3(bcf16(safeSun.x), bcf16(safeSun.y), bcf16(safeSun.z));
  let lit16 = mix(shade16, sun16, bcf16(sunMix));

  let ambientFloor = 0.16 + 0.84 * max(clamp(sunIntensity, 0.0, 1.0), clamp(skyLight, 0.0, 1.0) * 0.85);
  let radiance = vec3<f32>(lit16) * (ambientFloor * (0.72 + 0.38 * silverLining));
  let premul = clampBannerHdr(radiance * alpha, hdrCap);
  return vec4<f32>(premul, alpha);
}
