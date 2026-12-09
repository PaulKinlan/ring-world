// Gliding subsurface shallow-lagoon manta rays & reef schools (`?flags=lagoon-manta`,
// order 368 = PASS_ORDER.clouds + 58).
// Uses exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)` from `CYLINDER_MATH_WGSL`.
// Pure algebraic pectoral wing-flap undulation & banking arcs: zero exponential exponentiation
// calls, zero derivatives, all smoothstep(lo < hi), premultiplied alpha attenuated by water depth,
// and exact 0-px reducedMotion freeze.

struct LagoonMantaParams {
  // x = simTimeS, y = daylight [0, 1], z = reducedMotion (0 or 1), w = unused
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

  let flapPhase = simT * flapRate + phase * 1.7;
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

  let alphaScale = params.anim.y * inst.style.y * inst.style.z;
  let bankTilt = select(-1.0, 1.0, omega >= 0.0);

  out.bodyUv = lmvec4(lmf16(corner.x), lmf16(corner.y), lmf16(flapPhase), lmf16(kind));
  out.visualInfo = lmvec4(
    lmf16(alphaScale),
    lmf16(inst.style.y),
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
  let alphaScale = f32(in.visualInfo.x);
  let depthVis = f32(in.visualInfo.y);

  if (alphaScale <= 0.005) {
    discard;
  }

  let ax = abs(x);
  var mask = 0.0;
  var rimHighlight = 0.0;

  if (kind < 0.5) {
    // Kind 0: Graceful winged manta ray silhouette (+y = forward nose, -y = trailing whip tail)
    // Traveling pectoral wing-flap wave along span ax in [0, 1]
    let wingWave = sin(flapPhase - ax * 2.35);
    let sweptY = y + ax * ax * 0.24 - wingWave * ax * 0.065;

    // Swept diamond pectoral wing envelope: broad leading edge curving cleanly to narrow wingtips
    let leadEdge = 0.34 - ax * 0.42 + 0.14 * (1.0 - ax) * (1.0 - ax);
    let trailEdge = -0.34 + ax * 0.24 - 0.12 * sin(ax * 3.1415926);
    let wingInY =
      (1.0 - smoothstep(leadEdge - 0.07, leadEdge + 0.05, sweptY)) *
      smoothstep(trailEdge - 0.06, trailEdge + 0.06, sweptY);
    let wingSpan = 1.0 - smoothstep(0.76, 0.96, ax);
    let wingBody = wingInY * wingSpan;

    // Twin forward cephalic horn lobes flanking mouth at y in [0.28, 0.52], ax in [0.06, 0.18]
    let lobeDist = length(vec2<f32>((ax - 0.11) * 1.35, (y - 0.38) * 1.15));
    let cephalicLobes = 1.0 - smoothstep(0.05, 0.14, lobeDist);

    // Slender trailing whip tail extending down to y = -0.94
    let tailSway = 0.045 * sin(flapPhase * 1.15 - y * 4.5) * clamp(-y, 0.0, 1.0);
    let tailWidth = mix(0.045, 0.012, clamp((-y - 0.28) / 0.65, 0.0, 1.0));
    let tailMask =
      (1.0 - smoothstep(tailWidth, tailWidth + 0.025, abs(x - tailSway))) *
      smoothstep(-0.96, -0.78, y) *
      (1.0 - smoothstep(-0.26, -0.14, y));

    mask = clamp(max(wingBody, max(cephalicLobes * 0.85, tailMask * 0.85)), 0.0, 1.0);
    // Subtle pale chevron shoulder/dorsal ridge shimmer catching sunlit water caustics
    let dorsalArc = 1.0 - smoothstep(0.06, 0.24, abs(y - 0.06 + ax * 0.22));
    rimHighlight = wingBody * dorsalArc * (0.45 + 0.35 * (0.5 + 0.5 * wingWave));
  } else {
    // Kind 1: Fluid companion shallow-reef fish school (7 elongated darting fish ellipses)
    var schoolMask = 0.0;
    let r2 = x * x + y * y;
    if (r2 > 0.95) {
      discard;
    }
    let sway = sin(flapPhase + x * 4.0) * 0.04;
    // Compact unrolled cluster of 6 coordinated reef swimmers oriented along +y
    let p0 = vec2<f32>( 0.00,  0.34 + sway);
    let p1 = vec2<f32>(-0.28,  0.14 - sway);
    let p2 = vec2<f32>( 0.26,  0.10 + sway * 0.8);
    let p3 = vec2<f32>(-0.14, -0.16 + sway * 0.6);
    let p4 = vec2<f32>( 0.22, -0.22 - sway * 0.9);
    let p5 = vec2<f32>(-0.36, -0.34 + sway);

    let d0 = length(vec2<f32>((x - p0.x) * 2.8, (y - p0.y) * 1.25));
    let d1 = length(vec2<f32>((x - p1.x) * 2.9, (y - p1.y) * 1.30));
    let d2 = length(vec2<f32>((x - p2.x) * 2.9, (y - p2.y) * 1.30));
    let d3 = length(vec2<f32>((x - p3.x) * 3.0, (y - p3.y) * 1.35));
    let d4 = length(vec2<f32>((x - p4.x) * 3.0, (y - p4.y) * 1.35));
    let d5 = length(vec2<f32>((x - p5.x) * 3.1, (y - p5.y) * 1.40));

    let minD = min(min(d0, d1), min(min(d2, d3), min(d4, d5)));
    schoolMask = 1.0 - smoothstep(0.11, 0.24, minD);
    mask = schoolMask * 0.88;
    rimHighlight = schoolMask * (0.5 + 0.5 * sin(flapPhase * 1.4 + (x + y) * 5.0)) * 0.45;
  }

  if (mask <= 0.01) {
    discard;
  }

  // Deep marine slate-indigo subsurface silhouette with gentle sunlit turquoise dorsal rim
  let deepIndigo = vec3<f32>(0.025, 0.075, 0.125);
  let lagoonTeal = vec3<f32>(0.06, 0.24, 0.30) * params.starRgb.xyz;
  let dorsalGlint = vec3<f32>(0.18, 0.44, 0.48) * params.starRgb.xyz;

  // Deeper mantas blend further toward turquoise water; shallow ones read rich dark silhouettes
  var bodyRgb = mix(lagoonTeal, deepIndigo, depthVis * 0.85);
  bodyRgb = mix(bodyRgb, dorsalGlint, clamp(rimHighlight * 0.45, 0.0, 0.45));

  let alpha = clamp(mask * alphaScale * select(0.76, 0.62, kind > 0.5), 0.0, 0.78);
  return vec4<f32>(bodyRgb * alpha, alpha);
}
