// Daytime lowland meadow & cloud-forest fluttering butterfly swarms (`?flags=meadow-butterflies`,
// order 383 = PASS_ORDER.clouds + 73).
// Uses exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)` from `CYLINDER_MATH_WGSL`.
// Pure algebraic paired-wing flutter (forewing + hindwing lobes) + bobbing meadow meander +
// vivid saffron-gold, azure-morpho & monarch-amber palettes (zero exponential calls, zero
// derivatives, all smoothstep(lo < hi), Early-Z-preserving premultiplied alpha cutoff,
// hue-preserving f32 HDR clamp <= 0.55, exact 0-px reducedMotion freeze).

const MB_HDR_CAP: f32 = 0.55;

fn clampMeadowButterfliesHdr(rgbIn: vec3<f32>, capIn: f32) -> vec3<f32> {
  let ok = (rgbIn >= vec3<f32>(0.0)) & (rgbIn <= vec3<f32>(1e20));
  let safeRgb = select(
    select(vec3<f32>(0.0), vec3<f32>(MB_HDR_CAP), rgbIn > vec3<f32>(1e20)),
    rgbIn,
    ok,
  );
  let cap = select(MB_HDR_CAP, clamp(capIn, 0.05, MB_HDR_CAP), capIn > 0.0 && capIn <= 1e20);
  let peak = max(safeRgb.x, max(safeRgb.y, safeRgb.z));
  if (peak <= cap) {
    return safeRgb;
  }
  return safeRgb * (cap / max(peak, 1e-5));
}

struct MeadowButterfliesParams {
  // x = simTimeS, y = sunVisible [0, 1], z = hdrCap (0.55), w = daylight [0, 1]
  anim: vec4<f32>,
  // xyz = sunDirLocal (unit), w = goldenHourFactor [0, 1]
  sunDir: vec4<f32>,
  // xyz = starColorRGB, w = unused
  starRgb: vec4<f32>,
  // xyz = ring pollinator primary RGB, w = splitWingFactor [0, 1]
  ringPrimary: vec4<f32>,
  // xyz = ring pollinator secondary RGB, w = flapRateMul [0.55, 2.0]
  ringSecondary: vec4<f32>,
  // xyz = ring pollinator accent RGB, w = serenityAlpha [0, 1]
  ringAccent: vec4<f32>,
  // xyz = ring biolum RGB, w = biolumGain
  ringBiolum: vec4<f32>,
};

struct MeadowButterflyInstance {
  // x = dsM, y = duM, z = hoverHM, w = wanderRadiusM
  posWander: vec4<f32>,
  // x = wingspanM, y = phase, z = flapSpeed, w = meanderSpeed
  wingMotion: vec4<f32>,
  // x = species (0=saffron, 1=morpho, 2=monarch), y = headingRad, z = distFade, w = unused
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: MeadowButterfliesParams;
@group(0) @binding(2) var<storage, read> instances: array<MeadowButterflyInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // x = localX in [-1, 1], y = localY in [-1, 1], z = wingOpen [0.22, 1.0], w = species
  @location(0) wingCoord: mbvec4,
  // x = distFade [0, 1], y = sunCatch [0, 1], z = flapSign [-1, 1], w = unused
  @location(1) lightInfo: mbvec4,
};

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  let inst = instances[iid];

  var corner = vec2<f32>(0.0, 0.0);
  switch (vid) {
    case 0u: { corner = vec2<f32>(-1.0, -1.0); }
    case 1u: { corner = vec2<f32>( 1.0, -1.0); }
    case 2u: { corner = vec2<f32>( 1.0,  1.0); }
    case 3u: { corner = vec2<f32>(-1.0, -1.0); }
    case 4u: { corner = vec2<f32>( 1.0,  1.0); }
    default: { corner = vec2<f32>(-1.0,  1.0); }
  }

  let ds0 = inst.posWander.x;
  let du0 = inst.posWander.y;
  let hoverH = inst.posWander.z;
  let wanderR = inst.posWander.w;

  let wingspan = inst.wingMotion.x;
  let phase = inst.wingMotion.y;
  let flapSpeed = inst.wingMotion.z;
  let meanderSpeed = inst.wingMotion.w;

  let species = clamp(inst.style.x, 0.0, 2.0);
  let heading = inst.style.y;
  let distFade = inst.style.z;

  if (!(distFade > 0.005) || !(distFade <= 1e20) || !(wingspan > 0.0) || !(wingspan <= 1e20)) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.wingCoord = mbvec4(mbf16(0.0), mbf16(0.0), mbf16(0.0), mbf16(0.0));
    out.lightInfo = mbvec4(mbf16(0.0), mbf16(0.0), mbf16(0.0), mbf16(0.0));
    return out;
  }
  let safeDistFade = clamp(distFade, 0.0, 1.0);

  let simT = params.anim.x;
  let pRad = phase * 6.2831853;
  let theta = simT * meanderSpeed + pRad;

  // Lazy figure-8 epicycle meander over sunlit grass & wildflowers
  let cosH = cos(heading);
  let sinH = sin(heading);
  let locA = sin(theta) * wanderR;
  let locB = sin(theta * 2.0 + 0.7) * (wanderR * 0.45);
  let offS = cosH * locA - sinH * locB;
  let offU = sinH * locA + cosH * locB;

  // Paired-wing flutter oscillation modulated by ring gravity/air-density flapRateMul
  let flapMul = clamp(params.ringSecondary.w, 0.55, 2.0);
  let flapRaw = sin(simT * flapSpeed * flapMul + pRad * 4.0);
  let bobZ = 0.36 * sin(theta * 1.5 + pRad) + 0.09 * flapRaw;
  let wingOpen = 0.24 + 0.76 * abs(cos(flapRaw * 1.15));

  let bugCamRel = cylinderCamRelPos(
    ds0 + offS,
    du0 + offU,
    hoverH + bobZ,
    frame.cameraRing.z,
    frame.ring.x,
  );

  // Camera-facing quad with playful fluttering roll tilt so butterflies never collapse edge-on
  let distCam = max(0.5, length(bugCamRel));
  let toCam = -bugCamRel / distCam;
  let upWorld = vec3<f32>(0.0, 0.0, 1.0);
  let rawRight = cross(upWorld, toCam);
  let rightLen = max(1e-4, length(rawRight));
  let camRight = rawRight / rightLen;
  let rawUp = cross(toCam, camRight);
  let upLen = max(1e-4, length(rawUp));
  let camUp = rawUp / upLen;

  let roll = 0.34 * sin(theta * 1.7 + pRad * 2.0);
  let cosR = cos(roll);
  let sinR = sin(roll);
  let tiltRight = camRight * cosR + camUp * sinR;
  let tiltUp = camUp * cosR - camRight * sinR;

  // Gentle distance-aware scaling so delicate butterflies stay readable at 4..75 m
  let distScale = 1.0 + smoothstep(10.0, 68.0, distCam) * 1.35;
  let halfW = wingspan * 0.5 * distScale * wingOpen;
  let halfH = wingspan * 0.44 * distScale;

  let localPos =
    bugCamRel
    + tiltRight * (corner.x * halfW)
    + tiltUp * (corner.y * halfH);

  out.clipPos = frame.viewProj * vec4<f32>(localPos, 1.0);

  // Sunlit wing-flash glint as wings open toward the sun (algebraic)
  let sunD = params.sunDir.xyz;
  let safeWingOpen = clamp(wingOpen, 0.0, 1.0);
  let sunCatch = clamp(
    (0.55 + 0.45 * dot(tiltUp, sunD)) * (0.4 + 0.6 * safeWingOpen) * clamp(params.anim.y, 0.0, 1.0),
    0.0,
    1.0,
  );
  let safeFlapRaw = clamp(flapRaw, -1.0, 1.0);

  out.wingCoord = mbvec4(mbf16(corner.x), mbf16(corner.y), mbf16(safeWingOpen), mbf16(species));
  out.lightInfo = mbvec4(mbf16(safeDistFade), mbf16(sunCatch), mbf16(safeFlapRaw), mbf16(0.0));
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let x = f32(in.wingCoord.x);
  let y = f32(in.wingCoord.y);
  let wingOpen = f32(in.wingCoord.z);
  let species = f32(in.wingCoord.w);

  let distFade = f32(in.lightInfo.x);
  let sunCatch = f32(in.lightInfo.y);

  let hdrCap = params.anim.z;
  let daylight = params.anim.w;
  let goldenFactor = params.sunDir.w;

  if (distFade <= 0.005) {
    return vec4<f32>(0.0);
  }

  let ax = abs(x);

  // 1. Slender dark thorax & abdomen along x = 0
  let bodyMask = (1.0 - smoothstep(0.04, 0.11, ax))
    * smoothstep(-0.62, -0.40, y)
    * (1.0 - smoothstep(0.32, 0.56, y));

  // 2. Paired upper forewing lobe + lower hindwing lobe with ring strangeness splitWingFactor morph
  let splitWing = clamp(params.ringPrimary.w, 0.0, 1.0);
  let foreP = vec2<f32>(
    (ax - (0.50 + 0.07 * splitWing)) / (0.46 - 0.07 * splitWing),
    (y - (0.24 + 0.10 * splitWing) - 0.16 * ax) / (0.42 - 0.08 * splitWing),
  );
  let foreDist = length(foreP);
  let foreMask = (1.0 - smoothstep(0.76, 1.02, foreDist)) * smoothstep(0.03, 0.12, ax);

  let hindP = vec2<f32>(
    (ax - (0.36 + 0.06 * splitWing)) / 0.34,
    (y + (0.34 + 0.08 * splitWing)) / (0.40 - 0.06 * splitWing),
  );
  let hindDist = length(hindP);
  let hindMask = (1.0 - smoothstep(0.74, 1.02, hindDist)) * smoothstep(0.03, 0.11, ax);

  let wingMask = clamp(max(foreMask, hindMask), 0.0, 1.0);
  let shape = clamp(max(bodyMask, wingMask), 0.0, 1.0);
  let serenityAlpha = clamp(params.ringAccent.w, 0.0, 1.0);
  let alpha = clamp(shape * distFade * serenityAlpha * (0.82 + 0.14 * daylight), 0.0, 0.94);
  if (alpha <= 0.015) {
    return vec4<f32>(0.0);
  }

  // Wing outer rim border & subtle radial venation
  let lobeDist = min(foreDist, hindDist);
  let borderRim = smoothstep(0.68, 0.92, lobeDist) * wingMask;
  let innerSpot = (1.0 - smoothstep(0.18, 0.44, length(vec2<f32>(ax - 0.56, y - 0.34)))) * foreMask;

  // Ring-native pollinator palettes driven by TreeOfLife niche hues (3 clade variants)
  let isVariantB = smoothstep(0.4, 0.6, species) * (1.0 - smoothstep(1.4, 1.6, species));
  let isVariantC = smoothstep(1.4, 1.6, species);
  let isVariantA = clamp(1.0 - isVariantB - isVariantC, 0.0, 1.0);

  let colA = clamp(params.ringPrimary.xyz * 1.45, vec3<f32>(0.04), vec3<f32>(1.0));
  let colB = clamp(params.ringSecondary.xyz * 1.45, vec3<f32>(0.04), vec3<f32>(1.0));
  let colC = clamp(params.ringAccent.xyz * 1.45, vec3<f32>(0.04), vec3<f32>(1.0));

  let coreCol = colA * isVariantA + colB * isVariantB + colC * isVariantC;
  let edgeCol = coreCol * 0.28 + vec3<f32>(0.04, 0.04, 0.05);

  let wingCol = mix(coreCol, edgeCol, borderRim * (0.45 + 0.35 * isVariantC))
    + (params.ringBiolum.xyz * 0.35 + vec3<f32>(0.12)) * innerSpot * (0.35 + 0.35 * isVariantB);
  let bodyCol = vec3<f32>(0.11, 0.09, 0.08);
  let baseCol = mix(wingCol, bodyCol, bodyMask * (1.0 - wingMask * 0.4));

  // Sunlit translucent wing sheen modulated by opening angle and star color
  let starOk =
    (params.starRgb.xyz >= vec3<f32>(0.0)) & (params.starRgb.xyz <= vec3<f32>(1e20));
  let safeStar = select(
    vec3<f32>(1.0),
    clamp(params.starRgb.xyz, vec3<f32>(0.0), vec3<f32>(64.0)),
    starOk,
  );
  let sunTint = mix(vec3<f32>(1.0, 0.97, 0.90), vec3<f32>(1.0, 0.80, 0.54), goldenFactor)
    * safeStar;
  let sheen = 0.48 + 0.58 * sunCatch + 0.18 * wingOpen;
  let rawRgb = baseCol * sunTint * sheen * (0.42 + 0.58 * daylight);
  let clampedRgb = clampMeadowButterfliesHdr(rawRgb, hdrCap);

  // Premultiplied alpha output
  return vec4<f32>(clampedRgb * alpha, alpha);
}
