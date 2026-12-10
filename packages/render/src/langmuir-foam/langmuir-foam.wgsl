// Open-ocean wind-aligned Langmuir foam lanes & cresting whitecaps shader (`?flags=langmuir-foam`).
// Single instanced horizontal windrow ribbon draw (`draw(6, visible)`), exact `cylinderCamRelPos`,
// algebraic parallel convergence windrows + sunlit breaking whitecap crests (zero power calls,
// zero screen-space derivatives, strict `smoothstep(lo < hi)` ordering), premultiplied alpha
// WCAG-calm `<= 0.36` HDR cap, and exact `0`-px `reducedMotion` freeze when `animTimeS == 0`.

struct LangmuirFoamUniforms {
  // (animTimeS, windSpeedMps, altFade, hdrCap)
  motion: vec4<f32>,
  // (sunDirX, sunDirY, sunDirZ, sunVis)
  sunDirVis: vec4<f32>,
  // (skyLight, starR, starG, starB)
  skyStar: vec4<f32>,
  // (camZ, ringRadiusM, farFadeM, atmDensity)
  params: vec4<f32>,
}

struct LangmuirFoamInstance {
  // (deltaS, deltaU, baseZ, halfLenM)
  posSpan: vec4<f32>,
  // (halfWidthM, dirS, dirU, streakFreq)
  shape: vec4<f32>,
  // (intensity, phase01, depthWeight, seed01)
  attrib: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> u: LangmuirFoamUniforms;
@group(0) @binding(2) var<storage, read> instances: array<LangmuirFoamInstance>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  // (along in [-1, 1], across in [-1, 1], distFade, streakFreq)
  @location(0) uvFade: lfvec4,
  // (intensity, phase01, depthWeight, seed01)
  @location(1) attrib: lfvec4,
}

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  let inst = instances[iid];

  // Two-triangle horizontal windrow quad: along in [-1, 1], across in [-1, 1].
  var along: f32 = -1.0;
  var across: f32 = -1.0;
  switch vid {
    case 0u: { along = -1.0; across = -1.0; }
    case 1u: { along =  1.0; across = -1.0; }
    case 2u: { along =  1.0; across =  1.0; }
    case 3u: { along = -1.0; across = -1.0; }
    case 4u: { along =  1.0; across =  1.0; }
    default: { along = -1.0; across =  1.0; }
  }

  let halfLen = inst.posSpan.w;
  let halfWid = inst.shape.x;
  let dirS = inst.shape.y;
  let dirU = inst.shape.z;
  // Cross-wind perpendicular axis in the tangent (s, u) plane.
  let perpS = -dirU;
  let perpU = dirS;

  let deltaS = inst.posSpan.x + along * halfLen * dirS + across * halfWid * perpS;
  let deltaU = inst.posSpan.y + along * halfLen * dirU + across * halfWid * perpU;
  let zM = inst.posSpan.z;

  let camZ = u.params.x;
  let ringR = u.params.y;
  let camRel = cylinderCamRelPos(deltaS, deltaU, zM, camZ, ringR);

  let horizDist = length(vec2<f32>(inst.posSpan.x, inst.posSpan.y));
  let farFadeM = max(160.0, u.params.z);
  let nearFade = smoothstep(2.0, 12.0, horizDist);
  let farFade = 1.0 - smoothstep(farFadeM * 0.62, farFadeM, horizDist);
  let distFade = nearFade * farFade * u.motion.z;

  var out: VsOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvFade = lfvec4(
    lff16(along),
    lff16(across),
    lff16(distFade),
    lff16(inst.shape.w),
  );
  out.attrib = lfvec4(
    lff16(inst.attrib.x),
    lff16(inst.attrib.y),
    lff16(inst.attrib.z),
    lff16(inst.attrib.w),
  );
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let along = f32(in.uvFade.x);
  let across = f32(in.uvFade.y);
  let distFade = f32(in.uvFade.z);
  let streakFreq = f32(in.uvFade.w);

  let intensity = f32(in.attrib.x);
  let phaseTau = f32(in.attrib.y) * 6.2831853;
  let depthWeight = f32(in.attrib.z);
  let seedTau = f32(in.attrib.w) * 6.2831853;

  let t = u.motion.x;
  let windSpeed = u.motion.y;
  let hdrCap = u.motion.w;

  // Downwind advection along the windrow spine (strictly 0 motion when t == 0).
  let drift = t * clamp(windSpeed, 3.5, 18.0) * 0.085;
  let meander =
    0.14 * sin(along * 4.2 * streakFreq + phaseTau - drift * 0.7) +
    0.07 * cos(along * 8.5 * streakFreq + seedTau - drift * 1.15);
  let wAcross = across - meander;

  // Parallel wind-aligned Langmuir convergence filaments (central spine + flanking secondary lanes).
  let laneCenter = 1.0 - smoothstep(0.05, 0.26, abs(wAcross));
  let laneLeft = 1.0 - smoothstep(0.04, 0.20, abs(wAcross + 0.52));
  let laneRight = 1.0 - smoothstep(0.04, 0.20, abs(wAcross - 0.50));
  let lanes = max(laneCenter, max(laneLeft * 0.72, laneRight * 0.68));

  // Lacy aerated cellular foam break-up streaming downwind.
  let cell1 = 0.5 + 0.5 * sin(along * 11.0 * streakFreq - drift * 1.6 + phaseTau + wAcross * 3.2);
  let cell2 = 0.5 + 0.5 * cos(along * 18.5 * streakFreq - drift * 2.3 + seedTau - wAcross * 5.0);
  let lace = 0.42 + 0.58 * (0.58 * cell1 + 0.42 * cell2);

  // Localized breaking whitecap crests along the windrow spine.
  let crestWave = sin(along * 5.2 - drift * 1.9 + seedTau);
  let crestPulse = smoothstep(0.42, 0.94, crestWave);
  let crestMask = (1.0 - smoothstep(0.08, 0.44, abs(wAcross))) * crestPulse;

  // Soft tapered ribbon ends and cross-wind margins so individual quads blend seamlessly.
  let endFade = 1.0 - smoothstep(0.55, 1.0, abs(along));
  let sideFade = 1.0 - smoothstep(0.62, 1.0, abs(across));
  let envelope = endFade * sideFade;

  let foamShape = max(lanes * lace * 0.85, crestMask * 1.12) * envelope;
  let windBoost = smoothstep(3.0, 12.0, windSpeed);
  let alpha = clamp(foamShape * intensity * distFade * (0.45 + 0.55 * windBoost) * 0.58, 0.0, 0.56);

  if alpha <= 0.002 {
    discard;
  }

  // Sunlit aerated foam & whitecap lighting modulated by sky light, sun elevation & star tint.
  let skyLight = clamp(u.skyStar.x, 0.08, 1.35);
  let starRgb = u.skyStar.yzw;
  let sunElev = clamp(u.sunDirVis.z, 0.0, 1.0);
  let sunVis = clamp(u.sunDirVis.w, 0.0, 1.0);
  let sunFactor = sunVis * smoothstep(0.02, 0.35, sunElev);

  let twilightFoam = vec3<f32>(0.18, 0.28, 0.38);
  let dayFoam = vec3<f32>(0.48, 0.66, 0.76);
  let baseFoam = mix(twilightFoam, dayFoam, clamp(skyLight, 0.0, 1.0)) * (0.76 + 0.24 * depthWeight);

  // Bright aerated whitecap glint on breaking crests.
  let crestSpec = vec3<f32>(0.88, 0.92, 0.94) * starRgb * (0.28 * skyLight + 0.72 * sunFactor);
  let crestWeight = clamp(crestMask * 0.85, 0.0, 1.0);
  let rawRgb = mix(baseFoam, crestSpec, crestWeight) * (0.44 + 0.24 * sunFactor);
  let rgb = min(rawRgb, vec3<f32>(hdrCap, hdrCap, hdrCap));

  // Premultiplied alpha output for `one` / `one-minus-src-alpha` compositing.
  return vec4<f32>(rgb * alpha, alpha);
}
