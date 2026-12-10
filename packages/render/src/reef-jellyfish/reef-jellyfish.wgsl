// Translucent shallow-lagoon moon-jellyfish blooms (`?flags=reef-jellyfish`, order 397):
// soft pulsating translucent bell + scalloped margin + four-lobed clover + drifting oral arms
// + nocturnal cyan-violet bioluminescence. Uses O'Neill-cylinder curved relative coordinates
// (`cylinderCamRelPos`) and `frame.viewProj`, never raw world coordinates.
// Notice: the `f16` directive and `rjf16` type-alias header are injected by `pass.ts`.

const RJ_TWO_PI: f32 = 6.28318530718;

struct ReefJellyfishParams {
  // anim: (simTimeS, daylight, hdrCap, daylightWeight)
  anim: vec4<f32>,
  // sunDir: (sunX, sunY, sunZ, bioluminescenceFactor)
  sunDir: vec4<f32>,
  // starRgb: (r, g, b, unused)
  starRgb: vec4<f32>,
};

struct ReefJellyfishInstance {
  // posDrift: (absS0 - camS0, absU0 - camU0, submergedH_m, driftSpanM)
  posDrift: vec4<f32>,
  // bellPulse: (bellRadiusM, phase01, pulseFreqHz, driftAngleRad)
  bellPulse: vec4<f32>,
  // style: (colorVariant, distFade, 0, 0)
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: ReefJellyfishParams;
@group(0) @binding(2) var<storage, read> instances: array<ReefJellyfishInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // uvHdrAlpha: (cornerX, cornerY, hdrCap, alphaScale)
  @location(0) uvHdrAlpha: rjvec4,
  // phases: (wrapped pRad, wrapped swayPhase, 0, 0)
  @location(1) @interpolate(flat) phases: rjvec4,
  // Pre-lit bell, clover, and filament colors computed once per vertex rather than per pixel.
  @location(2) @interpolate(flat) litBell: rjvec3,
  @location(3) @interpolate(flat) litClover: rjvec3,
  @location(4) @interpolate(flat) litFil: rjvec3,
};

fn rjWrapAngle(angleRad: f32) -> f32 {
  return fract(angleRad / RJ_TWO_PI) * RJ_TWO_PI;
}

fn rjSafeNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let lenSq = dot(v, v);
  let ok = lenSq > 1e-12 && lenSq <= 1e20;
  return select(fallback, v * inverseSqrt(max(lenSq, 1e-12)), ok);
}

fn rjSafeF16(v: f32) -> rjf16 {
  let ok = v >= -65504.0 && v <= 65504.0;
  return rjf16(select(0.0, clamp(v, -65504.0, 65504.0), ok));
}

fn rjSafeF16Vec3(v: vec3<f32>) -> rjvec3 {
  let okX = v.x >= -65504.0 && v.x <= 65504.0;
  let okY = v.y >= -65504.0 && v.y <= 65504.0;
  let okZ = v.z >= -65504.0 && v.z <= 65504.0;
  let safe = vec3<f32>(
    select(0.0, clamp(v.x, -65504.0, 65504.0), okX),
    select(0.0, clamp(v.y, -65504.0, 65504.0), okY),
    select(0.0, clamp(v.z, -65504.0, 65504.0), okZ),
  );
  return rjvec3(safe);
}

fn clampReefJellyfishHdr(rgb: vec3<f32>, cap: f32) -> vec3<f32> {
  let safeCap = select(0.44, cap, cap > 0.0 && cap <= 1e20);
  let okR = rgb.r >= 0.0 && rgb.r <= 1e20;
  let okG = rgb.g >= 0.0 && rgb.g <= 1e20;
  let okB = rgb.b >= 0.0 && rgb.b <= 1e20;
  let safeRgb = vec3<f32>(
    select(0.0, rgb.r, okR),
    select(0.0, rgb.g, okG),
    select(0.0, rgb.b, okB),
  );
  let peak = max(safeRgb.r, max(safeRgb.g, safeRgb.b));
  let scale = select(1.0, safeCap / max(peak, 1e-6), peak > safeCap);
  return safeRgb * scale;
}

@vertex
fn vsMain(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VsOut {
  var out: VsOut;
  let inst = instances[iid];
  let distFade = inst.style.y;
  if (!(distFade > 0.005 && distFade <= 1e20)) {
    out.clipPos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uvHdrAlpha = rjvec4(rjf16(0.0));
    out.phases = rjvec4(rjf16(0.0));
    out.litBell = rjvec3(rjf16(0.0));
    out.litClover = rjvec3(rjf16(0.0));
    out.litFil = rjvec3(rjf16(0.0));
    return out;
  }

  var corner = vec2<f32>(0.0, 0.0);
  switch (vid) {
    case 0u: { corner = vec2<f32>(-1.0, -1.0); }
    case 1u: { corner = vec2<f32>( 1.0, -1.0); }
    case 2u: { corner = vec2<f32>( 1.0,  1.0); }
    case 3u: { corner = vec2<f32>(-1.0, -1.0); }
    case 4u: { corner = vec2<f32>( 1.0,  1.0); }
    default: { corner = vec2<f32>(-1.0,  1.0); }
  }

  let simT = params.anim.x;
  let bellR = inst.bellPulse.x;
  let pRad = inst.bellPulse.y * RJ_TWO_PI;
  let pulseFreq = inst.bellPulse.z;
  let driftAng = inst.bellPulse.w;

  // Bell pulsation (contraction slightly widens & lifts the bell).
  let pulseTheta = simT * pulseFreq * RJ_TWO_PI + pRad;
  let pulseWave = sin(pulseTheta);

  // Lazy figure-eight current drift inside the lagoon shallows.
  let driftTheta = simT * 0.14 + pRad * 1.7;
  let driftAlong = sin(driftTheta) * inst.posDrift.w;
  let driftCross = cos(driftTheta * 0.7) * (inst.posDrift.w * 0.35);

  let cosA = cos(driftAng);
  let sinA = sin(driftAng);
  let offS = cosA * driftAlong - sinA * driftCross;
  let offU = sinA * driftAlong + cosA * driftCross;
  let bobZ = 0.13 * sin(pulseTheta - 0.65);

  // Use cylinderCamRelPos so curvature tracks the cylinder ring wall accurately.
  let jellyCamRel = cylinderCamRelPos(
    inst.posDrift.x + offS,
    inst.posDrift.y + offU,
    inst.posDrift.z + bobZ,
    frame.cameraRing.z,
    frame.ring.x,
  );

  // Camera-facing billboard with gentle roll/tilt matching lazy swim drift.
  let camDistSq = dot(jellyCamRel, jellyCamRel);
  let distCam = select(1.0, max(1.0, sqrt(camDistSq)), camDistSq > 0.0 && camDistSq <= 1e20);
  let toCam = rjSafeNorm3(-jellyCamRel, vec3<f32>(0.0, 1.0, 0.0));
  let camRight = rjSafeNorm3(cross(vec3<f32>(0.0, 0.0, 1.0), toCam), vec3<f32>(1.0, 0.0, 0.0));
  let camUp = rjSafeNorm3(cross(toCam, camRight), vec3<f32>(0.0, 0.0, 1.0));

  let tilt = 0.16 * sin(driftTheta * 1.2 + pRad);
  let cosR = cos(tilt);
  let sinR = sin(tilt);
  let tiltRight = camRight * cosR + camUp * sinR;
  let tiltUp = camUp * cosR - camRight * sinR;

  // Slightly boost apparent screen size at medium distance so silhouettes read cleanly over the reef.
  let distScale = 1.0 + smoothstep(18.0, 140.0, distCam) * 1.15;
  let halfW = bellR * 0.56 * distScale * (1.0 - 0.13 * pulseWave);
  let halfH = bellR * 0.76 * distScale * (1.0 + 0.08 * pulseWave);
  let localPos = jellyCamRel + tiltRight * (corner.x * halfW) + tiltUp * (corner.y * halfH);

  let clipPos = frame.viewProj * vec4<f32>(localPos, 1.0);
  let clipFinite =
    abs(clipPos.x) <= 1e20 &&
    abs(clipPos.y) <= 1e20 &&
    abs(clipPos.z) <= 1e20 &&
    abs(clipPos.w) <= 1e20;
  if (!clipFinite) {
    out.clipPos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uvHdrAlpha = rjvec4(rjf16(0.0));
    out.phases = rjvec4(rjf16(0.0));
    out.litBell = rjvec3(rjf16(0.0));
    out.litClover = rjvec3(rjf16(0.0));
    out.litFil = rjvec3(rjf16(0.0));
    return out;
  }

  let daylight = params.anim.w;
  let biolum = params.sunDir.w;
  let sunCatch = clamp(0.45 + 0.55 * dot(tiltUp, params.sunDir.xyz), 0.0, 1.0) * params.anim.y;
  let dayLightGain = (0.48 + 0.42 * sunCatch) * params.starRgb.xyz;
  let finalGain = mix(dayLightGain, vec3<f32>(0.92, 0.96, 1.0), biolum);

  let variant = inst.style.x;
  let bioPulse = 0.82 + 0.18 * (0.5 + 0.5 * pulseWave);
  let dayBell = mix(vec3<f32>(0.78, 0.82, 0.94), vec3<f32>(0.90, 0.84, 0.96), variant);
  let nightBell = mix(vec3<f32>(0.18, 0.78, 1.00), vec3<f32>(0.34, 0.56, 1.00), variant) * bioPulse;
  let bellCol = mix(dayBell, nightBell, biolum) * finalGain;
  let cloverCol = mix(
    vec3<f32>(0.92, 0.72, 0.88),
    vec3<f32>(0.58, 0.34, 1.00) * bioPulse,
    biolum,
  ) * finalGain;
  let filCol = mix(
    vec3<f32>(0.72, 0.80, 0.90),
    vec3<f32>(0.20, 0.68, 0.96) * bioPulse,
    biolum,
  ) * finalGain;

  let alphaScale = distFade * (0.58 + 0.24 * biolum + 0.12 * daylight);
  out.clipPos = clipPos;
  out.uvHdrAlpha = rjvec4(
    rjSafeF16(corner.x),
    rjSafeF16(corner.y),
    rjSafeF16(params.anim.z),
    rjSafeF16(alphaScale),
  );
  out.phases = rjvec4(
    rjSafeF16(rjWrapAngle(pRad)),
    rjSafeF16(rjWrapAngle(simT * 2.1 + pRad)),
    rjf16(0.0),
    rjf16(0.0),
  );
  out.litBell = rjSafeF16Vec3(bellCol);
  out.litClover = rjSafeF16Vec3(cloverCol);
  out.litFil = rjSafeF16Vec3(filCol);
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let x = f32(in.uvHdrAlpha.x);
  let y = f32(in.uvHdrAlpha.y);
  let ax = abs(x);
  let pRad = f32(in.phases.x);

  // Bell dome + scalloped margin (domain-gated cleanly inside bell bounds).
  var bellMask: f32 = 0.0;
  var bellBody: f32 = 0.0;
  var cloverGlow: f32 = 0.0;
  if (y > -0.10 && y < 0.85 && ax < 0.80) {
    let bellP = vec2<f32>(x / 0.76, (y - 0.14) / 0.68);
    let bellR = length(bellP);
    let scallop = 0.045 * sin(x * 16.0 + pRad) * smoothstep(0.4, 0.9, bellR);
    let bellBottom = 0.02 + 0.06 * (x * x) + scallop;
    bellMask =
      (1.0 - smoothstep(0.84, 1.02, bellR)) *
      smoothstep(bellBottom - 0.08, bellBottom + 0.06, y);
    let bellRim = smoothstep(0.56, 0.90, bellR) * bellMask;
    bellBody = bellMask * (0.34 + 0.56 * bellRim);

    // Classic moon-jellyfish four-leaf horseshoe gonad clover inside the upper bell.
    if (bellMask > 0.0 && ax < 0.37 && y > 0.27 && y < 0.75) {
      let g1 = length(vec2<f32>(ax - 0.20, y - 0.44));
      let g2 = length(vec2<f32>(ax - 0.08, y - 0.58));
      let ring1 = 1.0 - smoothstep(0.03, 0.095, abs(g1 - 0.065));
      let ring2 = 1.0 - smoothstep(0.03, 0.095, abs(g2 - 0.06));
      cloverGlow = clamp(max(ring1, ring2), 0.0, 1.0) * bellMask;
    }
  }

  // Trailing gossamer oral arms & marginal tentacles swaying lazily below the bell.
  var filaments: f32 = 0.0;
  if (y < 0.14) {
    let sway = 0.085 * sin(y * 7.2 + f32(in.phases.y)) * (1.0 - smoothstep(-0.82, 0.08, y));
    let fx = ax + sway;
    let armInner = 1.0 - smoothstep(0.025, 0.085, abs(fx - 0.13));
    let armOuter = 1.0 - smoothstep(0.02, 0.075, abs(fx - 0.36));
    let armFine = 1.0 - smoothstep(0.018, 0.06, abs(fx - 0.56));
    let filamentFade = smoothstep(-0.96, -0.35, y) * (1.0 - smoothstep(-0.02, 0.14, y));
    filaments = clamp(armInner * 0.72 + armOuter * 0.52 + armFine * 0.34, 0.0, 1.0) * filamentFade;
  }

  let density = clamp(bellBody + cloverGlow * 0.55 + filaments * 0.48, 0.0, 1.0);
  let alpha = clamp(density * f32(in.uvHdrAlpha.w), 0.0, 0.84);
  if (!(alpha > 0.012 && alpha <= 1.0)) {
    return vec4<f32>(0.0);
  }

  let baseCol = mix(in.litFil, in.litBell, rjf16(smoothstep(0.05, 0.35, bellMask)));
  let rawRgb = mix(baseCol, in.litClover, rjf16(cloverGlow * 0.72));

  // Hue-preserving finite HDR clamp to REEF_JELLYFISH_HDR_CAP in f32.
  let clampedRgb = clampReefJellyfishHdr(vec3<f32>(rawRgb), f32(in.uvHdrAlpha.z));
  return vec4<f32>(clampedRgb * alpha, alpha);
}
