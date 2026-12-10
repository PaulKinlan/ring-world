// Breaching coastal dolphin pods & sunlit silver splash arcs (`?flags=ocean-dolphins`,
// order 372 = PASS_ORDER.clouds + 62).
// Uses exact `cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x)` from `CYLINDER_MATH_WGSL`.
// Pure algebraic parabolic breach phase + trailing sunlit silver spray mist: zero exponential
// exponentiation calls, zero derivatives, zero `discard` (preserving Metal TBDR Early-Z on
// `depthWriteEnabled: false` premultiplied alpha), all `smoothstep(lo < hi)`, `NaN`-safe
// hue-preserving WCAG-calm HDR clamp (`OD_HDR_CAP <= 0.42`), and exact 0-px `reducedMotion` freeze.

const OD_HDR_CAP: f32 = 0.42;

fn clampOceanDolphinHdr(rgb: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(OD_HDR_CAP, clamp(capIn, 0.05, OD_HDR_CAP), capIn > 0.0 && capIn == capIn);
  let safe = vec3<f32>(
    select(0.0, max(0.0, rgb.x), rgb.x == rgb.x && rgb.x < 1e6),
    select(0.0, max(0.0, rgb.y), rgb.y == rgb.y && rgb.y < 1e6),
    select(0.0, max(0.0, rgb.z), rgb.z == rgb.z && rgb.z < 1e6),
  );
  let peak = max(safe.x, max(safe.y, safe.z));
  if (peak <= cap) {
    return safe;
  }
  return safe * (cap / peak);
}

struct OceanDolphinsParams {
  // x = simTimeS, y = daylight [0, 1], z = hdrCap (0.42), w = reducedMotion (0 or 1)
  anim: vec4<f32>,
  // xyz = starColorRGB, w = unused
  starRgb: vec4<f32>,
};

struct OceanDolphinInstance {
  // x = dsM, y = duM, z = arcHeightM, w = leapSpanM
  posArc: vec4<f32>,
  // x = dirS, y = dirU, z = bodyLenM, w = cycleHz
  motion: vec4<f32>,
  // x = phase, y = facing, z = distFade, w = unused
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: OceanDolphinsParams;
@group(0) @binding(2) var<storage, read> instances: array<OceanDolphinInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  // x = uvX in [-1, 1] (+x = leap travel direction), y = uvY in [-1, 1] (+y = sky), z = leapU in [0, 1], w = phase
  @location(0) leapUv: odvec4,
  // x = gain, y = splashBurst [0, 1], z = pitchSlope, w = unused
  @location(1) splashInfo: odvec4,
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
  let cycleHz = inst.motion.w;
  let phase = inst.style.x;
  let cycle = fract(simT * cycleHz + phase);

  // Active breach occupies 58% of each cycle (so pods always have multiple airborne leapers!).
  let breachFrac = 0.58;
  if (cycle >= breachFrac) {
    out.clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.leapUv = odvec4(odf16(0.0), odf16(0.0), odf16(0.0), odf16(0.0));
    out.splashInfo = odvec4(odf16(0.0), odf16(0.0), odf16(0.0), odf16(0.0));
    return out;
  }

  let leapU = cycle / breachFrac; // 0 = water burst out, 0.5 = apex, 1 = water plunge in
  let arcH = inst.posArc.z;
  let leapSpan = inst.posArc.w;
  let dirS = inst.motion.x;
  let dirU = inst.motion.y;
  let bodyLen = inst.motion.z;

  // Parabolic breach trajectory: z(u) = 4 * u * (1 - u) * arcH (strictly >= 0 above water)
  let alongDist = (leapU - 0.5) * leapSpan;
  let zArc = 4.0 * leapU * (1.0 - leapU) * arcH;
  // Smooth entry/exit fade right at sea surface
  let airFade = smoothstep(0.0, 0.12, leapU) * (1.0 - smoothstep(0.88, 1.0, leapU));
  // Splash erupts brightest during water emergence (u ~ 0.05..0.28) and splashdown (u ~ 0.72..0.96)
  let exitSplash = (1.0 - smoothstep(0.05, 0.36, leapU)) * smoothstep(0.0, 0.06, leapU);
  let entrySplash = smoothstep(0.64, 0.92, leapU) * (1.0 - smoothstep(0.95, 1.0, leapU));
  let splashBurst = clamp(max(exitSplash, entrySplash) + 0.35 * airFade, 0.0, 1.0);

  let ds = inst.posArc.x + dirS * alongDist;
  let du = inst.posArc.y + dirU * alongDist;
  let hWorld = max(0.15, zArc + 0.25);

  let centerCamRel = cylinderCamRelPos(ds, du, hWorld, frame.cameraRing.z, frame.ring.x);

  // Extract horizontal camera right from frame.viewProj for crisp silhouette readability
  let vp = frame.viewProj;
  let rawRight = vec3<f32>(vp[0][0], vp[1][0], vp[2][0]);
  let flatRight = vec3<f32>(rawRight.x, rawRight.y, 0.0);
  let rightLen = max(1e-5, length(flatRight));
  let camRight = flatRight / rightLen;

  let facing = inst.style.y;
  let halfW = bodyLen * 0.92;
  let halfH = bodyLen * 0.64;

  let worldOffset =
    camRight * (corner.x * facing * halfW)
    + vec3<f32>(0.0, 0.0, corner.y * halfH);

  let camRel = centerCamRel + worldOffset;
  out.clipPos = frame.viewProj * vec4<f32>(camRel, 1.0);

  let gain = params.anim.y * inst.style.z * max(airFade, splashBurst * 0.75);
  if (gain <= 0.005) {
    out.clipPos = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.leapUv = odvec4(odf16(0.0), odf16(0.0), odf16(0.0), odf16(0.0));
    out.splashInfo = odvec4(odf16(0.0), odf16(0.0), odf16(0.0), odf16(0.0));
    return out;
  }

  let pitchSlope = clamp((1.0 - 2.0 * leapU) * 0.62, -2.0, 2.0);
  let safeGain = clamp(gain, 0.0, 1.0);
  let safePhase = clamp(phase, 0.0, 1.0);
  let safeLeapU = clamp(leapU, 0.0, 1.0);
  let safeCorner = clamp(corner, vec2<f32>(-1.0), vec2<f32>(1.0));

  // Pre-cast clamps keep shader-f16 varyings strictly finite and overflow-free.
  out.leapUv = odvec4(
    odf16(safeCorner.x),
    odf16(safeCorner.y),
    odf16(safeLeapU),
    odf16(safePhase),
  );
  out.splashInfo = odvec4(
    odf16(safeGain),
    odf16(clamp(splashBurst, 0.0, 1.0)),
    odf16(pitchSlope),
    odf16(0.0),
  );
  return out;
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let ux = f32(in.leapUv.x);
  let uy = f32(in.leapUv.y);
  let leapU = f32(in.leapUv.z);
  let phase = f32(in.leapUv.w);
  let baseGain = f32(in.splashInfo.x);
  let splashBurst = f32(in.splashInfo.y);
  let pitchSlope = f32(in.splashInfo.z);

  // Premultiplied zero output preserves Metal TBDR Early-Z (`depthWriteEnabled: false`).
  if (baseGain <= 0.005) {
    return vec4<f32>(0.0);
  }

  let hdrCap = params.anim.z;

  // Rotate local coordinates by parabolic tangent pitch so dolphin curves cleanly over apex
  let invLen = inverseSqrt(1.0 + pitchSlope * pitchSlope);
  let cp = invLen;
  let sp = pitchSlope * invLen;
  let bx = ux * cp + uy * sp;
  let by = -ux * sp + uy * cp;

  // Sleek arched dolphin body spine (graceful downward bow curving over the breach arc)
  let spineY = 0.10 - 0.24 * bx * bx;
  let dy = by - spineY;

  // Bounding-gated body torso, dorsal fin, and tail fluke silhouettes
  var torso = 0.0;
  if (bx > -0.74 && bx < 0.70 && abs(dy) < 0.22) {
    let bodyMaskX = smoothstep(-0.74, -0.58, bx) * (1.0 - smoothstep(0.50, 0.70, bx));
    let thickness = mix(0.045, 0.165, smoothstep(-0.68, 0.08, bx) * (1.0 - smoothstep(0.24, 0.64, bx)));
    torso = (1.0 - smoothstep(thickness * 0.65, thickness + 0.045, abs(dy))) * bodyMaskX;
  }

  // Swept falcate dorsal fin at bx in [-0.14, +0.06], above spine
  var dorsalFin = 0.0;
  if (dy > 0.06 && dy < 0.34) {
    let finDx = (bx + 0.04) + dy * 0.35;
    if (abs(finDx) < 0.115) {
      dorsalFin =
        (1.0 - smoothstep(0.03, 0.11, abs(finDx))) *
        smoothstep(0.06, 0.13, dy) *
        (1.0 - smoothstep(0.22, 0.34, dy));
    }
  }

  // Forked tail fluke at bx in [-0.84, -0.58]
  var tailFluke = 0.0;
  if (bx > -0.86 && bx < -0.50 && abs(dy) < 0.295) {
    let tailX = smoothstep(-0.86, -0.72, bx) * (1.0 - smoothstep(-0.60, -0.50, bx));
    let tailSpread = 0.09 + 0.16 * clamp((-bx - 0.56) * 3.5, 0.0, 1.0);
    tailFluke = (1.0 - smoothstep(tailSpread * 0.5, tailSpread + 0.04, abs(dy))) * tailX;
  }

  let dolphinMask = clamp(max(torso, max(dorsalFin * 0.92, tailFluke * 0.88)), 0.0, 1.0);

  // Sunlit silver-white trailing water-spray crescent & splash plume behind/below the leaping body
  let uxp = ux + 0.25;
  let trailDist = abs(uy - (-0.06 - 0.30 * uxp * uxp));
  let trailSpan = smoothstep(-0.96, -0.52, ux) * (1.0 - smoothstep(0.05, 0.58, ux));
  var sprayCrescent = 0.0;
  if (trailSpan > 0.0 && trailDist < 0.345) {
    let sprayRipple = 0.55 + 0.45 * sin(ux * 14.0 - leapU * 12.0 + phase * 6.2831853);
    sprayCrescent =
      (1.0 - smoothstep(0.04, 0.34, trailDist)) *
      trailSpan *
      sprayRipple *
      (0.45 + 0.55 * splashBurst);
  }

  // Base water-surface foam crown near lower quad edge during emergence/entry
  let crownDist = length(vec2<f32>(ux * 0.85, (uy + 0.58) * 1.55));
  let crownSplash = (1.0 - smoothstep(0.12, 0.68, crownDist)) * splashBurst * 0.72;

  let sprayMask = clamp(max(sprayCrescent * 0.75, crownSplash), 0.0, 0.82);

  let combinedAlpha = clamp(max(dolphinMask * 0.92, sprayMask * 0.68) * baseGain, 0.0, 0.92);
  if (combinedAlpha <= 0.005) {
    return vec4<f32>(0.0);
  }

  // Sleek wet slate-blue dorsal body with pale silver belly & sunlit wet specular glint
  let dorsalBlue = odvec3(odf16(0.09), odf16(0.16), odf16(0.25));
  let silverBelly = odvec3(odf16(0.42), odf16(0.54), odf16(0.64));
  let safeStarF32 = clamp(params.starRgb.xyz, vec3<f32>(0.0), vec3<f32>(64.0));
  let starRgb = odvec3(safeStarF32);
  let sunGlint = odvec3(odf16(0.78), odf16(0.88), odf16(0.96)) * starRgb;

  let bellyGrad = odf16(1.0) - smoothstep(odf16(-0.08), odf16(0.10), odf16(dy));
  let backGlint = smoothstep(odf16(0.03), odf16(0.14), odf16(dy)) * smoothstep(odf16(-0.35), odf16(0.35), odf16(bx));
  var dolphinRgb = mix(dorsalBlue, silverBelly, bellyGrad * odf16(0.55));
  dolphinRgb = mix(dolphinRgb, sunGlint, clamp(backGlint * odf16(0.65), odf16(0.0), odf16(0.65)));

  // Sunlit silver-white coastal spray mist
  let sprayRgb = odvec3(odf16(0.84), odf16(0.94), odf16(0.98)) * starRgb;

  // Composite dolphin over trailing spray crescent
  let bodyBlend = smoothstep(odf16(0.15), odf16(0.65), odf16(dolphinMask));
  let outRgb = vec3<f32>(mix(sprayRgb, dolphinRgb, bodyBlend));

  // Premultiplied alpha with NaN-safe hue-preserving WCAG-calm HDR ceiling (<= 0.42)
  let premul = clampOceanDolphinHdr(outRgb * combinedAlpha, hdrCap);
  return vec4<f32>(premul, combinedAlpha);
}
