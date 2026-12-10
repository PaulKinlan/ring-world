// Dynamic-soaring pelagic albatross (`?flags=ocean-albatross`,
// order 393 = PASS_ORDER.clouds + 83).
// Uses exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)` from `CYLINDER_MATH_WGSL`.
// Graceful wave-skimming dynamic-soaring S-curve banking trajectories + ultra-slender
// high-aspect-ratio swept gull-wings (snow-white underwing + dark charcoal-slate trailing tips +
// warm sunlit rim; zero exponential calls, zero derivatives, all smoothstep(lo < hi),
// premultiplied alpha WCAG-calm HDR clamp <= 0.48, exact 0-px reducedMotion freeze).

struct OceanAlbatrossParams {
  // x = simTimeS, y = sunVisible [0, 1], z = hdrCap (0.48), w = daylight [0, 1]
  anim: vec4<f32>,
  // xyz = sunDirLocal (unit), w = goldenHourFactor [0, 1]
  sunDir: vec4<f32>,
  // xyz = starColorRGB, w = unused
  starRgb: vec4<f32>,
};

struct OceanAlbatrossInstance {
  // x = dsM, y = duM, z = meanAltHM, w = glideSpanM
  posGlide: vec4<f32>,
  // x = diveAmpM, y = wingspanM, z = phase, w = soarSpeed (rad/s)
  wingSoar: vec4<f32>,
  // x = axisS, y = axisU, z = variant [0, 1], w = distFade [0, 1]
  axisStyle: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: OceanAlbatrossParams;
@group(0) @binding(2) var<storage, read> instances: array<OceanAlbatrossInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // x = localX in [-1, 1] (wingtip-to-wingtip), y = localY in [-1, 1] (-1 tail, +1 beak),
  // z = bankNorm [-1, 1], w = variant [0, 1]
  @location(0) wingCoord: oavec4,
  // x = distFade [0, 1], y = sunRim [0, 1], z = dorsalSun [0, 1], w = underWing [0, 1]
  @location(1) lightInfo: oavec4,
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

  let ds0 = inst.posGlide.x;
  let du0 = inst.posGlide.y;
  let meanAlt = inst.posGlide.z;
  let glideSpan = inst.posGlide.w;

  let diveAmp = inst.wingSoar.x;
  let wingSpan = inst.wingSoar.y;
  let phase = inst.wingSoar.z;
  let omega = inst.wingSoar.w;

  let ax2 = vec2<f32>(inst.axisStyle.x, inst.axisStyle.y);
  let perp2 = vec2<f32>(-ax2.y, ax2.x);
  let variant = inst.axisStyle.z;
  let distFade = inst.axisStyle.w;
  if (distFade <= 0.005) {
    out.clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.wingCoord = oavec4(oaf16(0.0));
    out.lightInfo = oavec4(oaf16(0.0));
    return out;
  }

  let simT = params.anim.x;
  let pRad = phase * 6.2831853;
  let theta = simT * omega + pRad;
  let cosT = cos(theta);
  let sinT = sin(theta);
  let cos2T = cos(2.0 * theta);
  let sin2T = sin(2.0 * theta);

  // Sweeping dynamic-soaring S-curve harvesting wind shear over open ocean swells
  let horizOff = ax2 * (sinT * glideSpan) + perp2 * (sin2T * glideSpan * 0.42);
  let horizVel = (ax2 * cosT + perp2 * (cos2T * 0.84)) * (glideSpan * omega);
  let horizAcc = (ax2 * (-sinT) + perp2 * (-sin2T * 1.68)) * (glideSpan * omega * omega);

  // Coupled vertical dynamic-soaring climb on windward banks & wave-skimming dip in troughs
  let climbZ = cos2T * diveAmp;
  let vz = -2.0 * sin2T * diveAmp * omega;

  let birdCamRel = cylinderCamRelPos(
    ds0 + horizOff.x,
    du0 + horizOff.y,
    meanAlt + climbZ,
    frame.cameraRing.z,
    frame.ring.x,
  );

  let vel3 = vec3<f32>(horizVel.x, horizVel.y, vz);
  let speedLen = max(1e-4, length(vel3));
  let fwd = vel3 / speedLen;

  // Dramatic dynamic-soaring bank angle derived from lateral turn acceleration
  let turnCross = horizVel.x * horizAcc.y - horizVel.y * horizAcc.x;
  let invSpeedSq = 1.0 / max(1.0, dot(horizVel, horizVel));
  let bankAngle = clamp(turnCross * invSpeedSq * 2.8, -0.78, 0.78);

  let upWorld = vec3<f32>(0.0, 0.0, 1.0);
  let rawRight = cross(fwd, upWorld);
  let rightLen = max(1e-4, length(rawRight));
  let levelRight = rawRight / rightLen;
  let levelUp = cross(levelRight, fwd);

  let cosB = cos(bankAngle);
  let sinB = sin(bankAngle);
  let bankedRight = levelRight * cosB + levelUp * sinB;
  let bankedUp = levelUp * cosB - levelRight * sinB;

  // Grazing-angle camera pitch so slender pelagic wings never vanish edge-on over the horizon
  let distCam = max(1.0, length(birdCamRel));
  let toCam = -birdCamRel / distCam;
  let faceDot = dot(bankedUp, toCam);
  let underWing = 1.0 - smoothstep(-0.25, 0.25, faceDot);
  let tiltBlend = 1.0 - smoothstep(0.24, 0.72, abs(faceDot));
  let camHorizRight = cross(upWorld, toCam);
  let camHorizLen = length(camHorizRight);
  let safeCamRight = select(
    bankedRight,
    camHorizRight / max(1e-4, camHorizLen),
    camHorizLen > 0.05,
  );
  let signAlign = select(-1.0, 1.0, dot(safeCamRight, bankedRight) >= 0.0);
  let quadRight = normalize(mix(bankedRight, safeCamRight * signAlign, tiltBlend * 0.72));
  let camBillboardUp = normalize(cross(toCam, quadRight));
  let quadFwd = normalize(mix(fwd, camBillboardUp, tiltBlend * 0.84));

  // Long pelagic span scaling for crisp silhouette readability across open ocean swells
  let distScale = 1.0 + smoothstep(35.0, 380.0, distCam) * 2.05;
  let halfSpan = wingSpan * 0.54 * distScale;
  let halfLen = wingSpan * 0.36 * distScale;

  // Classic bowed albatross wing arch: rises slightly to the wrist, droops gently to outer tips
  let axC = abs(corner.x);
  let gullArch = (sin(axC * 3.14159) * 0.14 - axC * axC * 0.08) * halfSpan;

  let localPos =
    birdCamRel
    + quadRight * (corner.x * halfSpan)
    + quadFwd * (corner.y * halfLen)
    + bankedUp * gullArch;

  out.clipPos = frame.viewProj * vec4<f32>(localPos, 1.0);

  let sunD = params.sunDir.xyz;
  let dorsalSun = clamp(dot(bankedUp, sunD) * 0.5 + 0.5, 0.0, 1.0) * params.anim.y;
  let grazingRim = (1.0 - abs(faceDot)) * params.anim.y;
  let forwardSun = clamp(dot(-toCam, sunD) * 0.5 + 0.5, 0.0, 1.0);
  let sunRim = clamp(grazingRim * (0.45 + 0.55 * forwardSun) + dorsalSun * 0.4, 0.0, 1.0);

  out.wingCoord = oavec4(oaf16(corner.x), oaf16(corner.y), oaf16(bankAngle), oaf16(variant));
  out.lightInfo = oavec4(oaf16(distFade), oaf16(sunRim), oaf16(dorsalSun), oaf16(underWing));
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let x = f32(in.wingCoord.x);
  let y = f32(in.wingCoord.y);
  let bankAngle = f32(in.wingCoord.z);
  let variant = f32(in.wingCoord.w);

  let distFade = f32(in.lightInfo.x);
  let sunRim = f32(in.lightInfo.y);
  let dorsalSun = f32(in.lightInfo.z);
  let underWing = f32(in.lightInfo.w);

  let hdrCap = params.anim.z;
  let daylight = params.anim.w;
  let goldenFactor = params.sunDir.w;

  if (distFade <= 0.005) {
    discard;
  }

  let ax = abs(x);

  // 1. Sleek snow-white torpedo body, extended hooked bill & compact wedge tail (bounded gating)
  var bodyMask = 0.0;
  if (ax < 0.148 && y > -0.72 && y < 0.86) {
    let bodyHalfW = 0.095 * smoothstep(-0.62, 0.08, y) * (1.0 - smoothstep(0.42, 0.84, y)) + 0.024;
    bodyMask = (1.0 - smoothstep(bodyHalfW * 0.6, bodyHalfW + 0.028, ax))
      * smoothstep(-0.72, -0.50, y)
      * (1.0 - smoothstep(0.68, 0.86, y));
  }

  var tailMask = 0.0;
  if (ax < 0.161 && y > -0.82 && y < -0.34) {
    let tailT = clamp((-y - 0.45) / 0.34, 0.0, 1.0);
    let tailHalfW = 0.055 + 0.08 * tailT;
    tailMask = (1.0 - smoothstep(tailHalfW - 0.02, tailHalfW + 0.025, ax))
      * smoothstep(-0.82, -0.68, y)
      * (1.0 - smoothstep(-0.46, -0.34, y));
  }

  // 2. Iconic ultra-slender high-aspect-ratio gull-swept albatross wings (strictly inside y in (-0.17, 0.41))
  var wingMask = 0.0;
  var spanT = 0.0;
  var leadY = 0.0;
  var chord = 0.24;
  if (ax > 0.02 && ax < 0.99 && y > -0.17 && y < 0.41) {
    spanT = clamp((ax - 0.04) / 0.94, 0.0, 1.0);
    let innerElbow = smoothstep(0.0, 0.38, spanT) * 0.14;
    let outerSweep = smoothstep(0.32, 1.0, spanT) * 0.44;
    leadY = 0.24 + innerElbow - outerSweep;
    chord = 0.24 * (1.0 - spanT * 0.72);
    let trailY = leadY - chord;
    let belowLead = 1.0 - smoothstep(leadY - 0.035, leadY + 0.03, y);
    let aboveTrail = smoothstep(trailY - 0.035, trailY + 0.03, y);
    if (belowLead > 0.0 && aboveTrail > 0.0) {
      let insideSpan = smoothstep(0.02, 0.08, ax) * (1.0 - smoothstep(0.90, 0.99, ax));
      wingMask = insideSpan * belowLead * aboveTrail;
    }
  }

  let silhouette = clamp(max(max(bodyMask, tailMask), wingMask), 0.0, 1.0);
  let alpha = clamp(silhouette * distFade * (0.84 + 0.12 * daylight), 0.0, 0.95);
  if (alpha <= 0.015) {
    discard;
  }

  // Keep wing mantle edges in f32 for exact 0-drift parity; narrow palette/rim shading to oaf16 / oavec3
  var mantleSlate = oaf16(0.0);
  var rimGlow = oaf16(0.0);
  if (wingMask > 0.0) {
    let chordFrac = clamp((leadY - y) / max(0.04, chord), 0.0, 1.0);
    let darkTips = smoothstep(0.58, 0.86, spanT);
    let darkTrailingEdge = smoothstep(0.54, 0.82, chordFrac);
    mantleSlate = oaf16(
      clamp(
        max(darkTips, darkTrailingEdge * (0.55 + 0.45 * variant)) * wingMask * (1.0 - underWing * 0.55),
        0.0,
        1.0,
      ),
    );
    let leadEdge = (1.0 - smoothstep(0.01, 0.085, abs(y - leadY))) * wingMask;
    let bankBias = clamp(0.5 + 0.5 * bankAngle * sign(x), 0.0, 1.0);
    rimGlow = oaf16(leadEdge * (0.45 + 0.55 * bankBias) * (0.35 + 0.65 * sunRim));
  }

  let snowWhite = oavec3(oaf16(0.88), oaf16(0.90), oaf16(0.93));
  let slateTip = oavec3(oaf16(0.14), oaf16(0.16), oaf16(0.20));
  let basePlumage = mix(snowWhite, slateTip, mantleSlate);

  let gf16 = oaf16(goldenFactor);
  let sunTint = mix(
    oavec3(oaf16(1.0), oaf16(0.97), oaf16(0.92)),
    oavec3(oaf16(1.0), oaf16(0.80), oaf16(0.54)),
    gf16,
  ) * oavec3(params.starRgb.xyz);
  let litBody = basePlumage * sunTint * oaf16(0.42 + 0.46 * dorsalSun + 0.16 * underWing);
  let rimHighlight = sunTint * (rimGlow * oaf16(0.28 + 0.20 * goldenFactor));

  let rawRgb = (litBody + rimHighlight) * oaf16(0.40 + 0.60 * daylight);
  let clampedRgb = min(rawRgb, oavec3(oaf16(hdrCap)));

  // Premultiplied alpha output
  let premul = clampedRgb * oaf16(alpha);
  return vec4<f32>(vec3<f32>(premul), alpha);
}
