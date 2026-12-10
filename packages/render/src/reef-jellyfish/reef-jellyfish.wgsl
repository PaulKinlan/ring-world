// Translucent shallow-lagoon moon-jellyfish blooms (`?flags=reef-jellyfish`,
// order 397 = PASS_ORDER.clouds + 87).
// Uses exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)` from `CYLINDER_MATH_WGSL`.
// Calm WCAG 2.3.1 bell pulsation (0.18..0.32 Hz) + translucent radial umbrella bell + 4 clover
// horseshoe gonads + waving trailing filaments, shimmering pale lavender-ivory by day and
// soft cyan-violet bioluminescent at dusk/night (zero exponential calls, zero derivatives,
// all smoothstep(lo < hi), premultiplied alpha WCAG-calm HDR clamp <= 0.44, exact 0-px
// reducedMotion freeze).

struct ReefJellyfishParams {
  // x = simTimeS, y = sunVisible [0, 1], z = hdrCap (0.44), w = daylight [0, 1]
  anim: vec4<f32>,
  // xyz = sunDirLocal (unit), w = biolumFactor [0, 1] (0 = bright noon, 1 = dusk/night)
  sunDir: vec4<f32>,
  // xyz = starColorRGB, w = unused
  starRgb: vec4<f32>,
};

struct ReefJellyfishInstance {
  // x = dsM, y = duM, z = subHM (negative), w = driftSpanM
  posDrift: vec4<f32>,
  // x = bellSizeM, y = phase, z = pulseFreqHz, w = driftAngleRad
  bellPulse: vec4<f32>,
  // x = variant [0, 1], y = distFade [0, 1], z = unused, w = unused
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: ReefJellyfishParams;
@group(0) @binding(2) var<storage, read> instances: array<ReefJellyfishInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // x = localX in [-1, 1], y = localY in [-1, 1] (-1 filament tips, +1 bell dome),
  // z = pulseWave [-1, 1], w = phase [0, 1]
  @location(0) jellyCoord: rjvec4,
  // x = distFade [0, 1], y = variant [0, 1], z = sunCatch [0, 1], w = unused
  @location(1) lightInfo: rjvec4,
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

  let ds0 = inst.posDrift.x;
  let du0 = inst.posDrift.y;
  let subH = inst.posDrift.z;
  let driftSpan = inst.posDrift.w;

  let bellSize = inst.bellPulse.x;
  let phase = inst.bellPulse.y;
  let pulseFreq = inst.bellPulse.z;
  let driftAng = inst.bellPulse.w;

  let variant = inst.style.x;
  let distFade = inst.style.y;

  let simT = params.anim.x;
  let pRad = phase * 6.2831853;

  // Calm WCAG 2.3.1 rhythmic bell pulsation (0.18..0.32 Hz) & gentle subsurface current drift
  let pulseTheta = simT * pulseFreq * 6.2831853 + pRad;
  let pulseWave = sin(pulseTheta);
  let driftTheta = simT * 0.14 + pRad * 1.7;
  let driftAlong = sin(driftTheta) * driftSpan;
  let driftCross = cos(driftTheta * 0.7) * (driftSpan * 0.35);

  let cosA = cos(driftAng);
  let sinA = sin(driftAng);
  let offS = cosA * driftAlong - sinA * driftCross;
  let offU = sinA * driftAlong + cosA * driftCross;
  let bobZ = 0.13 * sin(pulseTheta - 0.65);

  let jellyCamRel = cylinderCamRelPos(
    ds0 + offS,
    du0 + offU,
    subH + bobZ,
    frame.cameraRing.z,
    frame.ring.x,
  );

  // Camera-facing billboard with gentle underwater current tilt so bells read cleanly from
  // shorelines, surface boats, and overhead gliding cameras alike.
  let distCam = max(1.0, length(jellyCamRel));
  let toCam = -jellyCamRel / distCam;
  let upWorld = vec3<f32>(0.0, 0.0, 1.0);
  let rawRight = cross(upWorld, toCam);
  let safeRight = select(vec3<f32>(1.0, 0.0, 0.0), rawRight, dot(rawRight, rawRight) >= 1e-6);
  let camRight = normalize(safeRight);
  let camUp = normalize(cross(toCam, camRight));

  let tilt = 0.16 * sin(driftTheta * 1.2 + pRad);
  let cosR = cos(tilt);
  let sinR = sin(tilt);
  let tiltRight = camRight * cosR + camUp * sinR;
  let tiltUp = camUp * cosR - camRight * sinR;

  let distScale = 1.0 + smoothstep(18.0, 140.0, distCam) * 1.15;
  // Bell contracts radially and elongates slightly vertically on each gentle swimming pulse.
  let pulseScaleX = 1.0 - 0.13 * pulseWave;
  let pulseScaleY = 1.0 + 0.08 * pulseWave;
  let halfW = bellSize * 0.56 * distScale * pulseScaleX;
  let halfH = bellSize * 0.76 * distScale * pulseScaleY;

  let localPos =
    jellyCamRel
    + tiltRight * (corner.x * halfW)
    + tiltUp * (corner.y * halfH);

  out.clipPos = frame.viewProj * vec4<f32>(localPos, 1.0);

  let sunD = params.sunDir.xyz;
  let sunCatch = clamp(0.45 + 0.55 * dot(tiltUp, sunD), 0.0, 1.0) * params.anim.y;

  out.jellyCoord = rjvec4(rjf16(corner.x), rjf16(corner.y), rjf16(pulseWave), rjf16(phase));
  out.lightInfo = rjvec4(rjf16(distFade), rjf16(variant), rjf16(sunCatch), rjf16(0.0));
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let x = f32(in.jellyCoord.x);
  let y = f32(in.jellyCoord.y);
  let pulse = f32(in.jellyCoord.z);
  let phase = f32(in.jellyCoord.w);

  let distFade = f32(in.lightInfo.x);
  let variant = f32(in.lightInfo.y);
  let sunCatch = f32(in.lightInfo.z);

  let simT = params.anim.x;
  let hdrCap = params.anim.z;
  let daylight = params.anim.w;
  let biolum = params.sunDir.w;

  if (distFade <= 0.005) {
    discard;
  }

  let ax = abs(x);
  let pRad = phase * 6.2831853;

  // 1. Translucent opalescent radial dome umbrella bell (y in [-0.06, +0.86])
  let bellCenter = vec2<f32>(0.0, 0.14);
  let bellP = vec2<f32>(x / 0.76, (y - bellCenter.y) / 0.68);
  let bellR = length(bellP);
  // Subtle scalloped bell margin undulating gently with pulsation
  let scallop = 0.045 * sin(x * 16.0 + pRad) * smoothstep(0.4, 0.9, bellR);
  let bellBottom = 0.02 + 0.06 * (x * x) + scallop;
  let bellMask = (1.0 - smoothstep(0.84, 1.02, bellR)) * smoothstep(bellBottom - 0.08, bellBottom + 0.06, y);

  // Luminous translucent Fresnel-style rim around the umbrella dome
  let bellRim = smoothstep(0.56, 0.90, bellR) * bellMask;
  let bellBody = bellMask * (0.34 + 0.56 * bellRim);

  // 2. Four iconic clover-leaf horseshoe gonads inside the upper translucent moon-jellyfish bell
  let g1 = length(vec2<f32>(ax - 0.20, y - 0.44));
  let g2 = length(vec2<f32>(ax - 0.08, y - 0.58));
  let ring1 = (1.0 - smoothstep(0.03, 0.095, abs(g1 - 0.065))) * bellMask;
  let ring2 = (1.0 - smoothstep(0.03, 0.095, abs(g2 - 0.06))) * bellMask;
  let cloverGlow = clamp(max(ring1, ring2), 0.0, 1.0);

  // 3. Waving trailing translucent oral arms & fine marginal filaments (y in [-0.96, +0.08])
  let sway = 0.085 * sin(y * 7.2 + simT * 2.1 + pRad) * (1.0 - smoothstep(-0.82, 0.08, y));
  let fx = ax + sway;
  let armInner = 1.0 - smoothstep(0.025, 0.085, abs(fx - 0.13));
  let armOuter = 1.0 - smoothstep(0.02, 0.075, abs(fx - 0.36));
  let armFine = 1.0 - smoothstep(0.018, 0.06, abs(fx - 0.56));
  let filamentFade = smoothstep(-0.96, -0.35, y) * (1.0 - smoothstep(-0.02, 0.14, y));
  let filaments = clamp(armInner * 0.72 + armOuter * 0.52 + armFine * 0.34, 0.0, 1.0) * filamentFade;

  let density = clamp(bellBody + cloverGlow * 0.55 + filaments * 0.48, 0.0, 1.0);
  let alpha = clamp(density * distFade * (0.58 + 0.24 * biolum + 0.12 * daylight), 0.0, 0.84);
  if (alpha <= 0.012) {
    discard;
  }

  // Daytime: pale opalescent lavender-ivory umbrella with soft rose-lavender clover core
  let dayBell = mix(vec3<f32>(0.78, 0.82, 0.94), vec3<f32>(0.90, 0.84, 0.96), variant);
  let dayClover = vec3<f32>(0.92, 0.72, 0.88);
  let dayFilaments = vec3<f32>(0.72, 0.80, 0.90);

  // Dusk / Night: soft cyan-violet bioluminescence pulsing calmly with bell contraction
  let bioPulse = 0.82 + 0.18 * (0.5 + 0.5 * pulse);
  let nightBell = mix(vec3<f32>(0.18, 0.78, 1.00), vec3<f32>(0.34, 0.56, 1.00), variant) * bioPulse;
  let nightClover = vec3<f32>(0.58, 0.34, 1.00) * bioPulse;
  let nightFilaments = vec3<f32>(0.20, 0.68, 0.96) * bioPulse;

  let bellCol = mix(dayBell, nightBell, biolum);
  let cloverCol = mix(dayClover, nightClover, biolum);
  let filCol = mix(dayFilaments, nightFilaments, biolum);

  let baseCol = mix(filCol, bellCol, smoothstep(0.05, 0.35, bellMask));
  let accentedCol = mix(baseCol, cloverCol, cloverGlow * 0.72);

  let dayLightGain = (0.48 + 0.42 * sunCatch) * params.starRgb.xyz;
  let finalGain = mix(dayLightGain, vec3<f32>(0.92, 0.96, 1.0), biolum);
  let rawRgb = accentedCol * finalGain;
  // Hue-preserving HDR cap (<= 0.44): prevents component clipping from desaturating cyan-violet bioluminescence
  let peak = max(rawRgb.r, max(rawRgb.g, rawRgb.b));
  let clampedRgb = select(rawRgb, rawRgb * (hdrCap / max(peak, 0.0001)), peak > hdrCap);

  // Premultiplied alpha output
  return vec4<f32>(clampedRgb * alpha, alpha);
}
