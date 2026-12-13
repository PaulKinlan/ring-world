// Thermal-circling broad-winged raptors (`?flags=thermal-eagles`,
// order 389 = PASS_ORDER.clouds + 79).
// Uses exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)` from `CYLINDER_MATH_WGSL`.
// Helical updraft banking trajectory + broad dihedral wingtip silhouette with slotted primary
// feather notches + warm umber/golden sunlit rim (zero exponential calls, zero derivatives,
// Early-Z-preserving premultiplied alpha, all smoothstep(lo < hi), hue-preserving WCAG-calm
// HDR clamp <= 0.46, exact 0-px reducedMotion freeze).

const TE_HDR_CAP: f32 = 0.46;

fn clampThermalEaglesHdr(rgbIn: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(TE_HDR_CAP, clamp(capIn, 0.0, TE_HDR_CAP), capIn >= 0.0);
  let safeRgb = vec3<f32>(
    select(0.0, max(0.0, rgbIn.x), rgbIn.x >= 0.0),
    select(0.0, max(0.0, rgbIn.y), rgbIn.y >= 0.0),
    select(0.0, max(0.0, rgbIn.z), rgbIn.z >= 0.0),
  );
  let peak = max(safeRgb.x, max(safeRgb.y, safeRgb.z));
  let scale = select(1.0, cap / max(peak, 1e-6), peak > cap);
  return min(safeRgb * scale, vec3<f32>(cap));
}

struct ThermalEaglesParams {
  // x = simTimeS, y = sunVisible [0, 1], z = hdrCap (0.46), w = daylight [0, 1]
  anim: vec4<f32>,
  // xyz = sunDirLocal (unit), w = goldenHourFactor [0, 1]
  sunDir: vec4<f32>,
  // xyz = starColorRGB, w = unused
  starRgb: vec4<f32>,
  // xyz = ring thermalSoarer primary RGB, w = soarSpanMul [0.7, 1.8]
  ringPrimary: vec4<f32>,
  // xyz = ring thermalSoarer secondary RGB, w = soarRadiusMul [0.75, 1.65]
  ringSecondary: vec4<f32>,
  // xyz = ring thermalSoarer accent RGB, w = serenityAlpha [0, 1]
  ringAccent: vec4<f32>,
  // xyz = ring biolum RGB, w = tailForkFactor [0, 1]
  ringBiolum: vec4<f32>,
};

struct ThermalEagleInstance {
  // x = dsM, y = duM, z = baseAltHM, w = orbitRadiusM
  orbit: vec4<f32>,
  // x = climbSpanM, y = wingspanM, z = phase, w = angularSpeed (rad/s)
  flight: vec4<f32>,
  // x = variant [0, 1], y = distFade [0, 1], z = unused, w = unused
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: ThermalEaglesParams;
@group(0) @binding(2) var<storage, read> instances: array<ThermalEagleInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // x = localX in [-1, 1] (wingtip-to-wingtip), y = localY in [-1, 1] (-1 tail, +1 head),
  // z = glideFlex [-1, 1], w = variant [0, 1]
  @location(0) wingCoord: tevec4,
  // x = distFade [0, 1], y = sunRim [0, 1], z = dorsalSun [0, 1], w = bankSign [-1, 1]
  @location(1) lightInfo: tevec4,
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

  let ds0 = inst.orbit.x;
  let du0 = inst.orbit.y;
  let baseAltH = inst.orbit.z;
  let orbitR = inst.orbit.w;

  let climbSpan = inst.flight.x;
  let wingSpan = inst.flight.y;
  let phase = inst.flight.z;
  let omega = inst.flight.w;

  let variant = clamp(inst.style.x, 0.0, 1.0);
  let distFade = clamp(inst.style.y, 0.0, 1.0);

  if (distFade <= 0.005) {
    out.clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.wingCoord = tevec4(tef16(0.0), tef16(0.0), tef16(0.0), tef16(0.0));
    out.lightInfo = tevec4(tef16(0.0), tef16(0.0), tef16(0.0), tef16(0.0));
    return out;
  }

  let simT = params.anim.x;
  let pRad = phase * 6.2831853;
  let theta = simT * omega + pRad;
  let cosT = cos(theta);
  let sinT = sin(theta);

  // Wide smooth circular thermal spiral scaled by ring soarRadiusMul
  let radiusMul = clamp(params.ringSecondary.w, 0.75, 1.65);
  let effOrbitR = orbitR * radiusMul;
  let offS = cosT * effOrbitR;
  let offU = sinT * effOrbitR;
  let climbWave = 0.5 + 0.5 * sin(theta * 0.35 + pRad * 1.7);
  let climbZ = climbSpan * climbWave;

  // Instantaneous 3D soaring tangent vector
  let vx = -sinT * effOrbitR * omega;
  let vy = cosT * effOrbitR * omega;
  let vz = climbSpan * 0.175 * cos(theta * 0.35 + pRad * 1.7) * omega;

  let eagleCamRel = cylinderCamRelPos(
    ds0 + offS,
    du0 + offU,
    baseAltH + climbZ,
    frame.cameraRing.z,
    frame.ring.x,
  );

  let vel3 = vec3<f32>(vx, vy, vz);
  let speedLen = max(1e-4, length(vel3));
  let fwd = vel3 / speedLen;

  // Steady regal inward bank leaned toward the thermal core (0.42..0.58 rad)
  let bankSign = select(-1.0, 1.0, omega >= 0.0);
  let bankAngle = bankSign * (0.44 + 0.12 * variant);

  let upWorld = vec3<f32>(0.0, 0.0, 1.0);
  let rawRight = cross(fwd, upWorld);
  let rightLen = max(1e-4, length(rawRight));
  let levelRight = rawRight / rightLen;
  let levelUp = cross(levelRight, fwd);

  let cosB = cos(bankAngle);
  let sinB = sin(bankAngle);
  let bankedRight = levelRight * cosB + levelUp * sinB;
  let bankedUp = levelUp * cosB - levelRight * sinB;

  // Grazing-angle camera pitch so eagles never collapse edge-on when seen side-on while flying
  let distCam = max(1.0, length(eagleCamRel));
  let toCam = -eagleCamRel / distCam;
  let faceDot = abs(dot(bankedUp, toCam));
  let tiltBlend = 1.0 - smoothstep(0.24, 0.72, faceDot);
  let camHorizRight = cross(upWorld, toCam);
  let camHorizLen = length(camHorizRight);
  let safeCamRight = select(
    bankedRight,
    camHorizRight / max(1e-4, camHorizLen),
    camHorizLen > 0.05,
  );
  let signAlign = select(-1.0, 1.0, dot(safeCamRight, bankedRight) >= 0.0);
  let rawQuadRight = mix(bankedRight, safeCamRight * signAlign, tiltBlend * 0.72);
  let quadRight = rawQuadRight / max(1e-4, length(rawQuadRight));
  let rawBillboardUp = cross(toCam, quadRight);
  let camBillboardUp = rawBillboardUp / max(1e-4, length(rawBillboardUp));
  let rawQuadFwd = mix(fwd, camBillboardUp, tiltBlend * 0.85);
  let quadFwd = rawQuadFwd / max(1e-4, length(rawQuadFwd));

  // Broad majestic scale scaled by ring gravity/air-density soarSpanMul
  let spanMul = clamp(params.ringPrimary.w, 0.7, 1.8);
  let distScale = 1.0 + smoothstep(40.0, 420.0, distCam) * 2.1;
  let halfSpan = wingSpan * 0.5 * spanMul * distScale;
  let halfLen = wingSpan * 0.44 * distScale;

  // Characteristic steady soaring dihedral V with rare gentle wingtip thermal-correction flex
  let glideFlex = clamp(
    0.18 * sin(simT * 1.15 + pRad * 2.3) * smoothstep(0.45, 0.95, sin(simT * 0.25 + pRad)),
    -1.0,
    1.0,
  );
  let axCorner = abs(corner.x);
  let dihedralLift = (axCorner * axCorner * 0.16 + axCorner * glideFlex * 0.14) * halfSpan;

  let localPos =
    eagleCamRel
    + quadRight * (corner.x * halfSpan)
    + quadFwd * (corner.y * halfLen)
    + bankedUp * dihedralLift;

  out.clipPos = frame.viewProj * vec4<f32>(localPos, 1.0);

  // Sunlit wing-rim & dorsal plumage lighting (pure algebraic, zero exponential calls)
  let sunD = params.sunDir.xyz;
  let dorsalSun = clamp(clamp(dot(bankedUp, sunD) * 0.5 + 0.5, 0.0, 1.0) * params.anim.y, 0.0, 1.0);
  let grazingRim = clamp((1.0 - abs(dot(bankedUp, toCam))) * params.anim.y, 0.0, 1.0);
  let forwardSun = clamp(dot(-toCam, sunD) * 0.5 + 0.5, 0.0, 1.0);
  let sunRim = clamp(grazingRim * (0.45 + 0.55 * forwardSun) + dorsalSun * 0.4, 0.0, 1.0);

  out.wingCoord = tevec4(tef16(corner.x), tef16(corner.y), tef16(glideFlex), tef16(variant));
  out.lightInfo = tevec4(tef16(distFade), tef16(sunRim), tef16(dorsalSun), tef16(bankSign));
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let x = f32(in.wingCoord.x);
  let y = f32(in.wingCoord.y);
  let glideFlex = f32(in.wingCoord.z);
  let variant = f32(in.wingCoord.w);

  let distFade = f32(in.lightInfo.x);
  let sunRim = f32(in.lightInfo.y);
  let dorsalSun = f32(in.lightInfo.z);
  let bankSign = f32(in.lightInfo.w);

  let hdrCap = params.anim.z;
  let daylight = params.anim.w;
  let goldenFactor = params.sunDir.w;

  if (distFade <= 0.005) {
    return vec4<f32>(0.0);
  }

  let ax = abs(x);

  // 1. Proud raptor fuselage, neck & hooked-head silhouette along x = 0
  let bodyHalfW = 0.115 * smoothstep(-0.55, 0.05, y) * (1.0 - smoothstep(0.35, 0.72, y)) + 0.03;
  let bodyMask = (1.0 - smoothstep(bodyHalfW * 0.65, bodyHalfW + 0.03, ax))
    * smoothstep(-0.48, -0.32, y)
    * (1.0 - smoothstep(0.56, 0.72, y));

  // 2. Broad fanned soaring wedge tail (y in [-0.90, -0.34])
  let tailT = clamp((-y - 0.34) / 0.52, 0.0, 1.0);
  let tailHalfW = 0.09 + 0.16 * tailT;
  let tailArc = -0.86 + (ax * ax) * 0.55;
  let tailMask = (1.0 - smoothstep(tailHalfW - 0.025, tailHalfW + 0.03, ax))
    * smoothstep(tailArc - 0.04, tailArc + 0.03, y)
    * (1.0 - smoothstep(-0.36, -0.24, y));

  // 3. Broad soaring wings with gentle dihedral sweep & 5 slotted primary feather finger-notches
  let spanT = clamp((ax - 0.06) / 0.92, 0.0, 1.0);
  let leadY = 0.28 - spanT * 0.08 - spanT * spanT * 0.07 + glideFlex * 0.04 * spanT;
  let baseChord = 0.44 * (1.0 - spanT * 0.24) * (1.0 - smoothstep(0.84, 1.0, spanT) * 0.32);
  let trailY = leadY - baseChord;

  // Primary feather slots along outer wingtips (spanT > 0.72): 5 algebraic finger tips
  let inTip = smoothstep(0.70, 0.80, spanT);
  let fingerPhase = clamp((y - trailY) / max(0.08, leadY - trailY), 0.0, 1.0);
  let fingerWave = 0.5 + 0.5 * cos(fingerPhase * 28.0);
  let tipReach = 0.99 - (1.0 - fingerWave) * 0.13 * inTip;

  let insideSpan = smoothstep(0.03, 0.10, ax) * (1.0 - smoothstep(tipReach - 0.045, tipReach + 0.015, ax));
  let belowLead = 1.0 - smoothstep(leadY - 0.04, leadY + 0.03, y);
  let aboveTrail = smoothstep(trailY - 0.04, trailY + 0.03, y);
  let wingMask = insideSpan * belowLead * aboveTrail;

  let silhouette = clamp(max(max(bodyMask, tailMask), wingMask), 0.0, 1.0);
  let serenityAlpha = clamp(params.ringAccent.w, 0.0, 1.0);
  let alpha = clamp(silhouette * distFade * serenityAlpha * (0.84 + 0.12 * daylight), 0.0, 0.94);
  if (alpha <= 0.015) {
    return vec4<f32>(0.0);
  }

  // Warm sunlit leading-edge wing rim & ring-native wing-covert accents
  let leadEdge = (1.0 - smoothstep(0.01, 0.10, abs(y - leadY))) * wingMask;
  let bankSunBias = clamp(0.5 + 0.5 * bankSign * sign(x), 0.0, 1.0);
  let rimGlow = leadEdge * (0.45 + 0.55 * bankSunBias) * (0.35 + 0.65 * sunRim);

  let covertBar = (1.0 - smoothstep(0.02, 0.13, abs(y - (leadY - baseChord * 0.42)))) * wingMask * (1.0 - inTip);
  let crownPatch = smoothstep(0.32, 0.54, y) * bodyMask;

  // Ring-native thermal soarer plumage driven by TreeOfLife niche hues
  let soarerA = clamp(params.ringPrimary.xyz * 0.72, vec3<f32>(0.04), vec3<f32>(0.72));
  let soarerB = clamp(params.ringSecondary.xyz * 0.72, vec3<f32>(0.04), vec3<f32>(0.72));
  let basePlumage = mix(soarerA, soarerB, variant);
  let accentTint = clamp(params.ringAccent.xyz * 1.15, vec3<f32>(0.08), vec3<f32>(0.85));
  let plumage = mix(basePlumage, accentTint, clamp(covertBar * 0.38 + crownPatch * 0.55, 0.0, 0.65));

  let safeStarRgb = clamp(params.starRgb.xyz, vec3<f32>(0.0), vec3<f32>(64.0));
  let sunTint = mix(vec3<f32>(1.0, 0.95, 0.86), vec3<f32>(1.0, 0.78, 0.48), goldenFactor)
    * safeStarRgb;
  let litBody = plumage * (0.52 + 0.62 * dorsalSun) + sunTint * (dorsalSun * 0.08);
  let rimHighlight = sunTint * (rimGlow * (0.34 + 0.24 * goldenFactor));

  let rawRgb = (litBody + rimHighlight) * (0.38 + 0.62 * daylight);
  let clampedRgb = clampThermalEaglesHdr(rawRgb, hdrCap);

  // Premultiplied alpha output
  return vec4<f32>(clampedRgb * alpha, alpha);
}
