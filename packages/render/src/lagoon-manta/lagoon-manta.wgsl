// Gliding subsurface shallow-lagoon manta rays & reef schools (`?flags=lagoon-manta`,
// order 368 = PASS_ORDER.clouds + 58).
// Uses exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)` from `CYLINDER_MATH_WGSL`.
// Pure algebraic pectoral wing-flap undulation & banking arcs: zero `discard;` (Metal TBDR Early-Z
// preserved via premultiplied zero output), hue-preserving NaN/+Inf-safe f32 HDR cap, zero
// exponential power calls, zero derivatives, all smoothstep(lo < hi), premultiplied alpha
// attenuated by water depth, and exact 0-px reducedMotion freeze.

const LM_HDR_CAP: f32 = 0.45;
const LM_TWO_PI: f32 = 6.2831853;
const LM_INV_TWO_PI: f32 = 0.15915494;

fn clampLagoonMantaHdr(rgbIn: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(LM_HDR_CAP, clamp(capIn, 0.05, 4.0), capIn > 0.0 && capIn < 1e9);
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

struct LagoonMantaParams {
  // x = simTimeS (wrapped [0, 8192)), y = daylight [0, 1], z = reducedMotion (0 or 1), w = hdrCap
  anim: vec4<f32>,
  // xyz = starColorRGB, w = unused
  starRgb: vec4<f32>,
};

struct LagoonMantaInstance {
  // x = dsM, y = duM, z = hoverH, w = sizeM
  posSize: vec4<f32>,
  // x = orbitRadiusM, y = angularSpeed, z = phase, w = flapRate
  orbit: vec4<f32>,
  // x = kind (0 = manta ray, 1 = reef school), y = depthVis, z = distFade, w = unused
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: LagoonMantaParams;
@group(0) @binding(2) var<storage, read> instances: array<LagoonMantaInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // x = localX in [-1, 1] (wingspan), y = localY in [-1, 1] (+y = forward nose), z = flapPhase, w = kind
  @location(0) bodyUv: lmvec4,
  // x = alphaScale, y = depthVis, z = bankTilt, w = unused
  @location(1) visualInfo: lmvec4,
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

  let simT = params.anim.x;
  let orbitR = inst.orbit.x;
  let omega = inst.orbit.y;
  let phase = inst.orbit.z;
  let flapRate = inst.orbit.w;
  let kind = inst.style.x;

  // Slow banking circular/elliptical glide path beneath the sunlit lagoon surface.
  let angle = phase + simT * omega;
  let ca = cos(angle);
  let sa = sin(angle);

  let glideDs = inst.posSize.x + ca * orbitR;
  let glideDu = inst.posSize.y + sa * orbitR * 0.78;

  // Velocity tangent direction aligns +y (manta nose / school heading) along travel direction.
  let velS = -sa * omega * orbitR;
  let velU = ca * omega * orbitR * 0.78;
  let speed = max(1e-4, length(vec2<f32>(velS, velU)));
  let fwdS = velS / speed;
  let fwdU = velU / speed;
  let rightS = fwdU;
  let rightU = -fwdS;

  let flapPhaseRaw = simT * flapRate + phase * 1.7;
  // Wrap flapPhase into [0, 2*pi) before lmf16 cast to preserve full f16 trigonometric precision.
  let flapPhase = flapPhaseRaw - floor(flapPhaseRaw * LM_INV_TWO_PI) * LM_TWO_PI;
  let halfSize = inst.posSize.w * 0.5;
  // Subtle wing-flap foreshortening on manta pectoral tips during downstroke/upstroke.
  let spanScale = select(1.0, 0.90 + 0.10 * cos(flapPhase), kind < 0.5);

  let localR = corner.x * halfSize * spanScale;
  let localF = corner.y * halfSize * select(1.0, 1.15, kind < 0.5);

  let ds = glideDs + rightS * localR + fwdS * localF;
  let du = glideDu + rightU * localR + fwdU * localF;
  let h0 = inst.posSize.z;

  let camRel = cylinderCamRelPos(ds, du, h0, frame.cameraRing.z, frame.ring.x);
  out.clipPos = frame.viewProj * vec4<f32>(camRel, 1.0);

  let alphaScale = clamp(params.anim.y * inst.style.y * inst.style.z, 0.0, 1.0);
  if (alphaScale <= 0.005) {
    out.clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.bodyUv = lmvec4(lmf16(0.0), lmf16(0.0), lmf16(0.0), lmf16(0.0));
    out.visualInfo = lmvec4(lmf16(0.0), lmf16(0.0), lmf16(0.0), lmf16(0.0));
    return out;
  }

  let bankTilt = select(-1.0, 1.0, omega >= 0.0);
  let clampedDepthVis = clamp(inst.style.y, 0.0, 1.0);
  let clampedKind = clamp(kind, 0.0, 1.0);

  out.bodyUv = lmvec4(lmf16(corner.x), lmf16(corner.y), lmf16(flapPhase), lmf16(clampedKind));
  out.visualInfo = lmvec4(
    lmf16(alphaScale),
    lmf16(clampedDepthVis),
    lmf16(bankTilt),
    lmf16(0.0),
  );
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let x = f32(in.bodyUv.x);
  let y = f32(in.bodyUv.y);
  let flapPhase = f32(in.bodyUv.z);
  let kind = f32(in.bodyUv.w);
  let alphaScale = clamp(f32(in.visualInfo.x), 0.0, 1.0);

  if (alphaScale <= 0.005) {
    return vec4<f32>(0.0);
  }

  let x16 = in.bodyUv.x;
  let y16 = in.bodyUv.y;
  let ax = abs(x16);
  var mask = lmf16(0.0);
  var rimHighlight = lmf16(0.0);

  if (kind < 0.5) {
    // Kind 0: Graceful winged manta ray silhouette (+y = forward nose, -y = trailing whip tail)
    // Traveling pectoral wing-flap wave along span ax in [0, 1]
    let wingWave = lmf16(sin(flapPhase - f32(ax) * 2.35));
    let sweptY = y16 + ax * ax * lmf16(0.24) - wingWave * ax * lmf16(0.065);

    // Swept diamond pectoral wing envelope: broad leading edge curving cleanly to narrow wingtips
    let oneMinusAx = lmf16(1.0) - ax;
    let leadEdge = lmf16(0.34) - ax * lmf16(0.42) + lmf16(0.14) * oneMinusAx * oneMinusAx;
    let trailEdge = lmf16(-0.34) + ax * lmf16(0.24) - lmf16(0.12) * lmf16(sin(f32(ax) * 3.1415926));
    let wingInY =
      (lmf16(1.0) - smoothstep(leadEdge - lmf16(0.07), leadEdge + lmf16(0.05), sweptY)) *
      smoothstep(trailEdge - lmf16(0.06), trailEdge + lmf16(0.06), sweptY);
    let wingSpan = lmf16(1.0) - smoothstep(lmf16(0.76), lmf16(0.96), ax);
    let wingBody = wingInY * wingSpan;

    // Bounding-gated twin forward cephalic horn lobes flanking mouth
    var cephalicLobes = lmf16(0.0);
    if (y16 > lmf16(0.22) && y16 < lmf16(0.56) && ax < lmf16(0.26)) {
      let lobeDist = length(lmvec2((ax - lmf16(0.11)) * lmf16(1.35), (y16 - lmf16(0.38)) * lmf16(1.15)));
      cephalicLobes = lmf16(1.0) - smoothstep(lmf16(0.05), lmf16(0.14), lobeDist);
    }

    // Bounding-gated slender trailing whip tail extending down to y = -0.94
    var tailMask = lmf16(0.0);
    if (y16 < lmf16(-0.14) && y16 > lmf16(-0.96) && ax < lmf16(0.14)) {
      let tailSway = lmf16(0.045 * sin(flapPhase * 1.15 - y * 4.5)) * clamp(-y16, lmf16(0.0), lmf16(1.0));
      let tailWidth = mix(
        lmf16(0.045),
        lmf16(0.012),
        clamp((-y16 - lmf16(0.28)) * lmf16(1.5384615), lmf16(0.0), lmf16(1.0)),
      );
      tailMask =
        (lmf16(1.0) - smoothstep(tailWidth, tailWidth + lmf16(0.025), abs(x16 - tailSway))) *
        smoothstep(lmf16(-0.96), lmf16(-0.78), y16) *
        (lmf16(1.0) - smoothstep(lmf16(-0.26), lmf16(-0.14), y16));
    }

    mask = clamp(max(wingBody, max(cephalicLobes * lmf16(0.85), tailMask * lmf16(0.85))), lmf16(0.0), lmf16(1.0));
    // Subtle pale chevron shoulder/dorsal ridge shimmer catching sunlit water caustics
    let dorsalArc = lmf16(1.0) - smoothstep(lmf16(0.06), lmf16(0.24), abs(y16 - lmf16(0.06) + ax * lmf16(0.22)));
    rimHighlight = wingBody * dorsalArc * (lmf16(0.45) + lmf16(0.35) * (lmf16(0.5) + lmf16(0.5) * wingWave));
  } else {
    // Kind 1: Vectorized companion shallow-reef fish school (1 sqrt(minD2) replacing 6 scalar length() calls)
    let r2 = x16 * x16 + y16 * y16;
    if (r2 > lmf16(0.95)) {
      return vec4<f32>(0.0);
    }
    let sw = lmf16(sin(flapPhase + x * 4.0) * 0.04);
    let vx0 = lmvec4(x16, x16, x16, x16) - lmvec4(lmf16(0.00), lmf16(-0.28), lmf16(0.26), lmf16(-0.14));
    let vy0 =
      lmvec4(y16, y16, y16, y16) -
      (lmvec4(lmf16(0.34), lmf16(0.14), lmf16(0.10), lmf16(-0.16)) + lmvec4(sw, -sw, sw * lmf16(0.8), sw * lmf16(0.6)));
    let sx0 = vx0 * lmvec4(lmf16(2.8), lmf16(2.9), lmf16(2.9), lmf16(3.0));
    let sy0 = vy0 * lmvec4(lmf16(1.25), lmf16(1.30), lmf16(1.30), lmf16(1.35));
    let d2a = sx0 * sx0 + sy0 * sy0;
    let vx1 = lmvec2(x16, x16) - lmvec2(lmf16(0.22), lmf16(-0.36));
    let vy1 = lmvec2(y16, y16) - (lmvec2(lmf16(-0.22), lmf16(-0.34)) + lmvec2(-sw * lmf16(0.9), sw));
    let sx1 = vx1 * lmvec2(lmf16(3.0), lmf16(3.1));
    let sy1 = vy1 * lmvec2(lmf16(1.35), lmf16(1.40));
    let d2b = sx1 * sx1 + sy1 * sy1;
    let minD2 = min(min(min(d2a.x, d2a.y), min(d2a.z, d2a.w)), min(d2b.x, d2b.y));
    let minD = sqrt(minD2);
    let schoolMask = lmf16(1.0) - smoothstep(lmf16(0.11), lmf16(0.24), minD);
    mask = schoolMask * lmf16(0.88);
    rimHighlight = schoolMask * (lmf16(0.5) + lmf16(0.5) * lmf16(sin(flapPhase * 1.4 + (x + y) * 5.0))) * lmf16(0.45);
  }

  if (mask <= lmf16(0.01)) {
    return vec4<f32>(0.0);
  }

  // Deep marine slate-indigo subsurface silhouette with gentle sunlit turquoise dorsal rim
  let deepIndigo = lmvec3(lmf16(0.025), lmf16(0.075), lmf16(0.125));
  let safeStarRgb = clamp(params.starRgb.xyz, vec3<f32>(0.0), vec3<f32>(64.0));
  let starRgb = lmvec3(safeStarRgb);
  let lagoonTeal = lmvec3(lmf16(0.06), lmf16(0.24), lmf16(0.30)) * starRgb;
  let dorsalGlint = lmvec3(lmf16(0.18), lmf16(0.44), lmf16(0.48)) * starRgb;

  // Deeper mantas blend further toward turquoise water; shallow ones read rich dark silhouettes
  let depthVis16 = clamp(in.visualInfo.y, lmf16(0.0), lmf16(1.0));
  var bodyRgb = mix(lagoonTeal, deepIndigo, depthVis16 * lmf16(0.85));
  bodyRgb = mix(bodyRgb, dorsalGlint, clamp(rimHighlight * lmf16(0.45), lmf16(0.0), lmf16(0.45)));

  let alpha = clamp(
    mask * lmf16(alphaScale) * select(lmf16(0.76), lmf16(0.62), kind > 0.5),
    lmf16(0.0),
    lmf16(0.78),
  );
  let cappedRgb = clampLagoonMantaHdr(vec3<f32>(bodyRgb), params.anim.w);
  let a = clamp(f32(alpha), 0.0, 0.78);
  return vec4<f32>(cappedRgb * a, a);
}
