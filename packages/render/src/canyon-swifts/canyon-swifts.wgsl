// Wheeling cliff, karst-spire & canyon swift flocks (`?flags=canyon-swifts`,
// order 376 = PASS_ORDER.clouds + 66).
// Uses exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)` from `CYLINDER_MATH_WGSL`.
// Pure algebraic swept-crescent wing-flap + banking tilt + sunlit wing-edge highlight
// (zero exponential calls, zero screen-space derivatives, Early-Z-preserving premultiplied alpha,
// all smoothstep(lo < hi), hue-preserving WCAG-calm HDR clamp <= 0.45, exact 0-px reducedMotion freeze).

const SW_HDR_CAP: f32 = 0.45;

fn clampCanyonSwiftsHdr(rgbIn: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(SW_HDR_CAP, clamp(capIn, 0.0, SW_HDR_CAP), capIn >= 0.0);
  let safeRgb = vec3<f32>(
    select(0.0, max(0.0, rgbIn.x), rgbIn.x >= 0.0),
    select(0.0, max(0.0, rgbIn.y), rgbIn.y >= 0.0),
    select(0.0, max(0.0, rgbIn.z), rgbIn.z >= 0.0),
  );
  let peak = max(safeRgb.x, max(safeRgb.y, safeRgb.z));
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return min(safeRgb * scale, vec3<f32>(cap));
}

struct CanyonSwiftsParams {
  // x = simTimeS, y = sunVisible [0, 1], z = hdrCap (0.45), w = daylight [0, 1]
  anim: vec4<f32>,
  // xyz = sunDirLocal (unit), w = goldenHourFactor [0, 1]
  sunDir: vec4<f32>,
  // xyz = starColorRGB, w = unused
  starRgb: vec4<f32>,
  // xyz = ring cliffDart primary RGB, w = tailForkFactor [0, 1]
  ringPrimary: vec4<f32>,
  // xyz = ring cliffDart secondary RGB, w = flapRateMul [0.55, 2.0]
  ringSecondary: vec4<f32>,
  // xyz = ring cliffDart accent RGB, w = serenityAlpha [0, 1]
  ringAccent: vec4<f32>,
  // xyz = ring biolum RGB, w = biolumGain
  ringBiolum: vec4<f32>,
};

struct CanyonSwiftInstance {
  // x = dsM, y = duM, z = altHM, w = orbitRadiusM
  anchor: vec4<f32>,
  // x = wallTanS, y = wallTanU, z = wingspanM, w = phase
  tangentWing: vec4<f32>,
  // x = circuitMode [0, 1], y = speedDir (rad/s), z = distFade [0, 1], w = variant [0, 1]
  flightStyle: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: CanyonSwiftsParams;
@group(0) @binding(2) var<storage, read> instances: array<CanyonSwiftInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // x = localX in [-1, 1] (wingtip-to-wingtip), y = localY in [-1, 1] (-1 tail, +1 beak),
  // z = flapAmp [-1, 1], w = variant [0, 1]
  @location(0) wingCoord: swvec4,
  // x = distFade [0, 1], y = sunRim [0, 1], z = sunBack [0, 1], w = bankNorm [-1, 1]
  @location(1) lightInfo: swvec4,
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

  let ds0 = inst.anchor.x;
  let du0 = inst.anchor.y;
  let altH0 = inst.anchor.z;
  let orbitR = inst.anchor.w;

  let tan2 = vec2<f32>(inst.tangentWing.x, inst.tangentWing.y);
  let out2 = vec2<f32>(-tan2.y, tan2.x);
  let wingSpan = inst.tangentWing.z;
  let phase = inst.tangentWing.w;

  let circuitMode = clamp(inst.flightStyle.x, 0.0, 1.0);
  let speedDir = inst.flightStyle.y;
  let distFade = clamp(inst.flightStyle.z, 0.0, 1.0);
  let variant = clamp(inst.flightStyle.w, 0.0, 1.0);

  if (distFade <= 0.005) {
    out.clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.wingCoord = swvec4(swf16(0.0), swf16(0.0), swf16(0.0), swf16(0.0));
    out.lightInfo = swvec4(swf16(0.0), swf16(0.0), swf16(0.0), swf16(0.0));
    return out;
  }

  let simT = params.anim.x;
  let pRad = phase * 6.2831853;
  let theta = simT * speedDir + pRad;
  let cosT = cos(theta);
  let sinT = sin(theta);
  let cos2T = cos(2.0 * theta);
  let sin2T = sin(2.0 * theta);

  // Sweeping cliff-hugging elliptical circuit vs crisp figure-8 Lissajous pass
  let posEll = tan2 * (cosT * orbitR) + out2 * (sinT * orbitR * 0.48);
  let velEll = (tan2 * (-sinT) + out2 * (cosT * 0.48)) * (orbitR * speedDir);
  let accEll = (tan2 * (-cosT) + out2 * (-sinT * 0.48)) * (orbitR * speedDir * speedDir);

  let posFig = tan2 * (sinT * orbitR * 1.15) + out2 * (sin2T * orbitR * 0.36);
  let velFig = (tan2 * (cosT * 1.15) + out2 * (cos2T * 0.72)) * (orbitR * speedDir);
  let accFig = (tan2 * (-sinT * 1.15) + out2 * (-sin2T * 1.44)) * (orbitR * speedDir * speedDir);

  let horizOff = mix(posEll, posFig, circuitMode);
  let horizVel = mix(velEll, velFig, circuitMode);
  let horizAcc = mix(accEll, accFig, circuitMode);

  // Gentle diving & climbing vertical swoop synchronized with the cliff circuit
  let swoopPhase = theta + variant * 2.1;
  let dz = sin(swoopPhase) * (orbitR * 0.16);
  let vz = cos(swoopPhase) * (orbitR * 0.16 * speedDir);

  let birdCamRel = cylinderCamRelPos(
    ds0 + horizOff.x,
    du0 + horizOff.y,
    altH0 + dz,
    frame.cameraRing.z,
    frame.ring.x,
  );

  let vel3 = vec3<f32>(horizVel.x, horizVel.y, vz);
  let speedLen = max(1e-4, length(vel3));
  let fwd = vel3 / speedLen;

  // Banking roll derived from horizontal turn curvature (lateral acceleration cross velocity)
  let turnCross = horizVel.x * horizAcc.y - horizVel.y * horizAcc.x;
  let invSpeedSq = 1.0 / max(1.0, dot(horizVel, horizVel));
  let bankRaw = clamp(turnCross * invSpeedSq * 2.4, -0.82, 0.82);

  // Build world wing-plane frame tilted by bank angle, blended gently toward camera-facing
  // normal so swifts stay crisp & readable at every grazing view angle.
  let upWorld = vec3<f32>(0.0, 0.0, 1.0);
  let rawRight = cross(fwd, upWorld);
  let rightLen = max(1e-4, length(rawRight));
  let levelRight = rawRight / rightLen;
  let levelUp = cross(levelRight, fwd);

  let cosB = cos(bankRaw);
  let sinB = sin(bankRaw);
  let bankedRight = levelRight * cosB + levelUp * sinB;
  let bankedUp = levelUp * cosB - levelRight * sinB;

  let distCam = max(1.0, length(birdCamRel));
  let toCam = -birdCamRel / distCam;
  let faceDot = abs(dot(bankedUp, toCam));
  // When viewed nearly edge-on (e.g. horizontally across a canyon face), smoothly pitch the
  // wing-plane frame toward the camera so crescent silhouettes stay crisp and never collapse.
  let tiltBlend = 1.0 - smoothstep(0.22, 0.72, faceDot);
  let camHorizRight = cross(upWorld, toCam);
  let camHorizLen = length(camHorizRight);
  let safeCamRight = select(
    bankedRight,
    camHorizRight / max(1e-4, camHorizLen),
    camHorizLen > 0.05,
  );
  let signAlign = select(-1.0, 1.0, dot(safeCamRight, bankedRight) >= 0.0);
  let rawQuadRight = mix(bankedRight, safeCamRight * signAlign, tiltBlend * 0.78);
  let quadRight = rawQuadRight / max(1e-4, length(rawQuadRight));
  let rawBillboardUp = cross(toCam, quadRight);
  let camBillboardUp = rawBillboardUp / max(1e-4, length(rawBillboardUp));
  let rawQuadFwd = mix(fwd, camBillboardUp, tiltBlend * 0.88);
  let quadFwd = rawQuadFwd / max(1e-4, length(rawQuadFwd));

  // Gentle distance-aware visual scaling so wheeling swifts stay crisp & readable from 20..360 m
  let distScale = 1.0 + smoothstep(25.0, 260.0, distCam) * 2.15;
  let halfSpan = wingSpan * 0.5 * distScale;
  let halfLen = wingSpan * 0.48 * distScale;

  // Rapid scything wingbeats scaled by ring gravity/air-density flapRateMul
  let flapMul = clamp(params.ringSecondary.w, 0.55, 2.0);
  let glideWindow = 0.32 + 0.68 * smoothstep(-0.25, 0.55, sin(simT * 1.45 * flapMul + pRad * 1.3));
  let flapFreq = (9.2 + variant * 3.4) * flapMul;
  let flapAmp = clamp(sin(simT * flapFreq + pRad * 3.0) * glideWindow, -1.0, 1.0);
  // Subtle physical wingtip heave in 3D during downstroke/upstroke
  let tipHeave = abs(corner.x) * flapAmp * halfSpan * 0.24;

  let localPos =
    birdCamRel
    + quadRight * (corner.x * halfSpan)
    + quadFwd * (corner.y * halfLen)
    + bankedUp * tipHeave;

  out.clipPos = frame.viewProj * vec4<f32>(localPos, 1.0);

  // Sunlit wing-edge highlight & dorsal illumination (algebraic, zero exponential calls)
  let sunD = params.sunDir.xyz;
  let dorsalSun = clamp(clamp(dot(bankedUp, sunD) * 0.5 + 0.5, 0.0, 1.0) * params.anim.y, 0.0, 1.0);
  let grazingRim = clamp((1.0 - abs(dot(bankedUp, toCam))) * params.anim.y, 0.0, 1.0);
  let forwardSun = clamp(dot(-toCam, sunD) * 0.5 + 0.5, 0.0, 1.0);
  let sunRim = clamp(grazingRim * (0.45 + 0.55 * forwardSun) + dorsalSun * 0.35, 0.0, 1.0);

  out.wingCoord = swvec4(swf16(corner.x), swf16(corner.y), swf16(flapAmp), swf16(variant));
  out.lightInfo = swvec4(
    swf16(distFade),
    swf16(sunRim),
    swf16(dorsalSun),
    swf16(bankRaw),
  );
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let x = f32(in.wingCoord.x);
  let y = f32(in.wingCoord.y);
  let flap = f32(in.wingCoord.z);
  let variant = f32(in.wingCoord.w);

  let distFade = f32(in.lightInfo.x);
  let sunRim = f32(in.lightInfo.y);
  let dorsalSun = f32(in.lightInfo.z);
  let bankNorm = f32(in.lightInfo.w);

  let hdrCap = params.anim.z;
  let daylight = params.anim.w;
  let goldenFactor = params.sunDir.w;

  if (distFade <= 0.005) {
    return vec4<f32>(0.0);
  }

  let ax = abs(x);

  // 1. Sleek streamlined torpedo body & forked swallowtail (narrow spine along x = 0)
  let bodyHalfW = 0.115 * (1.0 - smoothstep(0.15, 0.86, y)) * smoothstep(-0.78, -0.05, y);
  let headCap = 1.0 - smoothstep(0.68, 0.88, y);
  let bodyMask = (1.0 - smoothstep(max(0.01, bodyHalfW - 0.03), bodyHalfW + 0.035, ax))
    * smoothstep(-0.75, -0.52, y)
    * headCap;

  // Forked tail feathers modulated by ring strangeness tailForkFactor
  let tailFork = clamp(params.ringPrimary.w, 0.0, 1.0);
  let tailFrac = clamp((-y - 0.42) / 0.50, 0.0, 1.0);
  let forkSpread = 0.04 + (0.10 + 0.14 * tailFork) * tailFrac;
  let forkFeatherDist = abs(ax - forkSpread);
  let tailMask = (1.0 - smoothstep(0.022, 0.068, forkFeatherDist))
    * smoothstep(-0.96, -0.80, y)
    * (1.0 - smoothstep(-0.46, -0.32, y));

  // 2. Long swept-back cliff-dart wings
  let spanT = clamp((ax - 0.05) / 0.92, 0.0, 1.0);
  let sweepBack = spanT * spanT * (0.44 + 0.14 * tailFork + 0.10 * flap) + spanT * 0.08;
  let wingLeadY = 0.34 - sweepBack + flap * 0.07 * spanT;
  let chord = (0.37 * (1.0 - spanT * 0.82)) * (1.0 - 0.12 * abs(flap));
  let wingTrailY = wingLeadY - chord;

  let insideSpan = smoothstep(0.02, 0.09, ax) * (1.0 - smoothstep(0.86, 0.99, ax));
  let belowLead = 1.0 - smoothstep(wingLeadY - 0.045, wingLeadY + 0.035, y);
  let aboveTrail = smoothstep(wingTrailY - 0.045, wingTrailY + 0.035, y);
  let wingMask = insideSpan * belowLead * aboveTrail;

  let silhouette = clamp(max(max(bodyMask, tailMask), wingMask), 0.0, 1.0);
  let serenityAlpha = clamp(params.ringAccent.w, 0.0, 1.0);
  let alpha = clamp(silhouette * distFade * serenityAlpha * (0.78 + 0.18 * daylight), 0.0, 0.92);
  if (alpha <= 0.015) {
    return vec4<f32>(0.0);
  }

  // Warm sunlit leading-edge wing highlight & subtle bank sheen
  let leadEdgeDist = abs(y - wingLeadY);
  let leadEdgeRim = (1.0 - smoothstep(0.01, 0.095, leadEdgeDist)) * wingMask;
  let bankGlint = clamp(0.5 + 0.5 * bankNorm * sign(x), 0.0, 1.0);
  let edgeSpec = leadEdgeRim * (0.45 + 0.55 * bankGlint) * (0.35 + 0.65 * sunRim);

  // Ring-native cliff-dart lineage plumage driven by TreeOfLife niche hues
  let dartA = clamp(params.ringPrimary.xyz * 0.65, vec3<f32>(0.04), vec3<f32>(0.65));
  let dartB = clamp(params.ringSecondary.xyz * 0.65, vec3<f32>(0.04), vec3<f32>(0.65));
  let basePlumage = mix(dartA, dartB, variant);

  let safeStarRgb = clamp(params.starRgb.xyz, vec3<f32>(0.0), vec3<f32>(64.0));
  let sunTint = mix(vec3<f32>(0.98, 0.95, 0.88), vec3<f32>(1.0, 0.78, 0.52), goldenFactor)
    * safeStarRgb;
  let rimCol = mix(sunTint, params.ringAccent.xyz * 1.4, 0.35);
  let dorsalLift = basePlumage * (0.55 + 0.65 * dorsalSun) + sunTint * (dorsalSun * 0.10);
  let wingEdgeGlow = rimCol * (edgeSpec * (0.36 + 0.24 * goldenFactor));

  let rawRgb = (dorsalLift + wingEdgeGlow) * (0.35 + 0.65 * daylight);
  let clampedRgb = clampCanyonSwiftsHdr(rawRgb, hdrCap);

  // Premultiplied alpha output
  return vec4<f32>(clampedRgb * alpha, alpha);
}
