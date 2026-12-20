// Open-ocean wind-aligned Langmuir foam lanes & cresting whitecaps shader (`?flags=langmuir-foam`).
// Single instanced horizontal windrow ribbon draw (`draw(6, visible)`), exact `cylinderCamRelPos`,
// algebraic parallel convergence windrows + sunlit breaking whitecap crests (zero `discard;` so
// Metal TBDR Early-Z stays active via premultiplied zero output, zero power calls, zero
// screen-space derivatives, strict `smoothstep(lo < hi)` ordering), hue-preserving NaN/+Inf-safe
// f32 WCAG-calm `<= 0.36` HDR cap, and exact `0`-px `reducedMotion` freeze when `animTimeS == 0`.

const LF_HDR_CAP: f32 = 0.36;

fn clampLangmuirFoamHdr(rgbIn: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(LF_HDR_CAP, clamp(capIn, 0.05, 4.0), capIn > 0.0 && capIn < 1e9);
  let r = select(0.0, max(0.0, rgbIn.x), rgbIn.x >= 0.0 && rgbIn.x < 1e9);
  let g = select(0.0, max(0.0, rgbIn.y), rgbIn.y >= 0.0 && rgbIn.y < 1e9);
  let b = select(0.0, max(0.0, rgbIn.z), rgbIn.z >= 0.0 && rgbIn.z < 1e9);
  let safe = vec3<f32>(r, g, b);
  let peak = max(safe.x, max(safe.y, safe.z));
  if (peak > cap) {
    return safe * (cap / peak);
  }
  return safe;
}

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
  // (along in [-1, 1], across in [-1, 1], alphaGain, streakFreq)
  @location(0) uvAlphaFreq: vec4<f32>,
  @location(1) @interpolate(flat, either) phases03: vec4<f32>,
  @location(2) @interpolate(flat, either) phaseCrestMisc: vec4<f32>,
  @location(3) @interpolate(flat, either) foamLit: lfvec4,
  @location(4) @interpolate(flat, either) specLit: lfvec4,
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

  let horizDist = length(vec2<f32>(inst.posSpan.x, inst.posSpan.y));
  let farFadeM = max(160.0, u.params.z);
  let nearFade = smoothstep(2.0, 12.0, horizDist);
  let farFade = 1.0 - smoothstep(farFadeM * 0.62, farFadeM, horizDist);
  let distFade = nearFade * farFade * u.motion.z;
  let windSpeed = u.motion.y;
  let windBoost = smoothstep(3.0, 12.0, windSpeed);
  let alphaGain = inst.attrib.x * distFade * (0.45 + 0.55 * windBoost) * 0.58;

  var out: VsOut;
  if (alphaGain <= 0.004) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.uvAlphaFreq = vec4<f32>(0.0);
    out.phases03 = vec4<f32>(0.0);
    out.phaseCrestMisc = vec4<f32>(0.0);
    out.foamLit = lfvec4(lff16(0.0));
    out.specLit = lfvec4(lff16(0.0));
    return out;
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
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);

  let phaseTau = inst.attrib.y * 6.2831853;
  let seedTau = inst.attrib.w * 6.2831853;
  let drift = u.motion.x * clamp(windSpeed, 3.5, 18.0) * 0.085;

  let skyLight = clamp(u.skyStar.x, 0.08, 1.35);
  let sunFactor =
    clamp(u.sunDirVis.w, 0.0, 1.0) * smoothstep(0.02, 0.35, clamp(u.sunDirVis.z, 0.0, 1.0));
  let litMul = 0.44 + 0.24 * sunFactor;
  let baseFoam =
    mix(vec3<f32>(0.18, 0.28, 0.38), vec3<f32>(0.48, 0.66, 0.76), clamp(skyLight, 0.0, 1.0)) *
    (0.76 + 0.24 * inst.attrib.z);
  let crestSpec = vec3<f32>(0.88, 0.92, 0.94) * u.skyStar.yzw * (0.28 * skyLight + 0.72 * sunFactor);

  out.uvAlphaFreq = vec4<f32>(along, across, clamp(alphaGain, 0.0, 2.0), inst.shape.w);
  out.phases03 = vec4<f32>(
    phaseTau - drift * 0.7,
    seedTau - drift * 1.15,
    phaseTau - drift * 1.6,
    seedTau - drift * 2.3,
  );
  out.phaseCrestMisc = vec4<f32>(seedTau - drift * 1.9, u.motion.w, 0.0, 0.0);
  let safeFoamLit = clamp(baseFoam * litMul, vec3<f32>(0.0), vec3<f32>(64.0));
  let safeSpecLit = clamp(crestSpec * litMul, vec3<f32>(0.0), vec3<f32>(64.0));
  out.foamLit = lfvec4(lfvec3(safeFoamLit), lff16(0.0));
  out.specLit = lfvec4(lfvec3(safeSpecLit), lff16(0.0));
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let along = in.uvAlphaFreq.x;
  let across = in.uvAlphaFreq.y;
  let alphaGain = lff16(in.uvAlphaFreq.z);
  let alongSf = along * in.uvAlphaFreq.w;

  // Downwind advection along the windrow spine (strictly 0 motion when animTimeS == 0).
  let meander =
    0.14 * sin(alongSf * 4.2 + in.phases03.x) +
    0.07 * cos(alongSf * 8.5 + in.phases03.y);
  let wAcrossF = across - meander;
  let absWAF = abs(wAcrossF);

  // Parallel wind-aligned Langmuir convergence filaments (central spine + flanking secondary lanes).
  let laneCenter = lff16(1.0 - smoothstep(0.05, 0.26, absWAF));
  let laneLeft = lff16(1.0 - smoothstep(0.04, 0.20, abs(wAcrossF + 0.52)));
  let laneRight = lff16(1.0 - smoothstep(0.04, 0.20, abs(wAcrossF - 0.50)));
  let lanes = max(laneCenter, max(laneLeft * 0.72, laneRight * 0.68));

  // Lacy aerated cellular foam break-up streaming downwind.
  let cell1 = lff16(0.5 + 0.5 * sin(alongSf * 11.0 + wAcrossF * 3.2 + in.phases03.z));
  let cell2 = lff16(0.5 + 0.5 * cos(alongSf * 18.5 - wAcrossF * 5.0 + in.phases03.w));
  let lace = 0.42 + 0.58 * (0.58 * cell1 + 0.42 * cell2);

  // Localized breaking whitecap crests along the windrow spine.
  let crestWave = lff16(sin(along * 5.2 + in.phaseCrestMisc.x));
  let crestPulse = smoothstep(0.42, 0.94, crestWave);
  let crestMask = lff16(1.0 - smoothstep(0.08, 0.44, absWAF)) * crestPulse;

  // Soft tapered ribbon ends and cross-wind margins so individual quads blend seamlessly.
  let endFade = 1.0 - smoothstep(0.55, 1.0, lff16(abs(along)));
  let sideFade = 1.0 - smoothstep(0.62, 1.0, lff16(abs(across)));
  let foamShape = max(lanes * lace * 0.85, crestMask * 1.12) * (endFade * sideFade);
  let alpha = clamp(foamShape * alphaGain, 0.0, 0.56);

  if alpha <= 0.002 {
    return vec4<f32>(0.0);
  }

  let hdrCap = in.phaseCrestMisc.y;
  let crestWeight = clamp(crestMask * 0.85, 0.0, 1.0);
  let rawRgb = vec3<f32>(mix(in.foamLit.rgb, in.specLit.rgb, crestWeight));
  let rgb = clampLangmuirFoamHdr(rawRgb, hdrCap);
  let a = clamp(f32(alpha), 0.0, 0.56);

  // Premultiplied alpha output for `one` / `one-minus-src-alpha` compositing.
  return vec4<f32>(rgb * a, a);
}
