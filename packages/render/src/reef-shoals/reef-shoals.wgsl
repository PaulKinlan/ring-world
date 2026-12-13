// Coastal shallow-lagoon fish shoals & gliding manta ray silhouettes (`?flags=reef-shoals`).
// Single instanced draw call (`draw(6, visible)`) of horizontal subsurface quads placed at
// `swimDepthM in [-2.5, -0.38]` right beneath the turquoise lagoon surface using exact
// `CYLINDER_MATH_WGSL` (`cylinderCamRelPos`). Premultiplied alpha blending, reversed-Z
// `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`), zero `discard` for Metal TBDR
// Early-Z preservation, `NaN`-safe hue-preserving HDR clamp (`RS_HDR_CAP`), `shader-f16` + `f32`,
// zero exponential power calls, zero fragment derivatives, all `smoothstep(lo < hi)`,
// exact `0`-px `reducedMotion` freeze.

const RS_HDR_CAP: f32 = 1.35;

fn clampReefShoalHdr(rgb: vec3<f32>, capIn: f32) -> vec3<f32> {
  let cap = select(RS_HDR_CAP, clamp(capIn, 0.25, RS_HDR_CAP), capIn > 0.0 && capIn == capIn);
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

struct ReefShoalsParams {
  // x: animTimeS (frozen when reducedMotion), y: motionScale (0 or 1), z: daylight [0, 1], w: hdrCap
  timing: vec4<f32>,
  // xyz: sunlit lagoon tint (linear), w: unused
  lighting: vec4<f32>,
  // xyz: ring aquaticShoal primary RGB, w: wingAspectMul [0.85, 1.55]
  ringPrimary: vec4<f32>,
  // xyz: ring aquaticShoal secondary RGB, w: tailForkFactor [0, 1]
  ringSecondary: vec4<f32>,
  // xyz: ring aquaticShoal accent RGB, w: serenityAlpha [0, 1]
  ringAccent: vec4<f32>,
  // xyz: ring dusk biolum RGB, w: biolumGain [0.55, 2.0]
  ringBiolum: vec4<f32>,
}

struct ReefShoalInstance {
  // x: relS_m, y: relU_m, z: swimDepthM, w: radiusM
  posDepth: vec4<f32>,
  // x: orbitRadiusM, y: speedRadS, z: phaseRad, w: headingOffRad
  motion: vec4<f32>,
  // x: kind (0=fish shoal, 1=manta ray), y: hueSeed, z: waterClarity, w: bedDepthNorm
  style: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> rsParams: ReefShoalsParams;
@group(0) @binding(2) var<storage, read> rsInstances: array<ReefShoalInstance>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: rsvec2,
  // x: kind, y: hueSeed, z: bounded phaseRad [0, 2pi], w: clarity * distFade
  @location(1) traits: rsvec4,
}

@vertex
fn vsReefShoal(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VsOut {
  var out: VsOut;
  let inst = rsInstances[iid];
  let kind = inst.style.x;
  let hueSeed = inst.style.y;
  let clarity = inst.style.z;

  // Frozen cleanly at `REEF_SHOALS_FROZEN_TIME_S` when `reducedMotion` is active.
  let t = select(22.4, rsParams.timing.x, rsParams.timing.y > 0.5);
  let orbitR = inst.motion.x;
  let speed = inst.motion.y;
  let phase = inst.motion.z;
  let angle = t * speed + phase;

  // Gentle elliptical patrol loop in the lagoon shallows; velocity tangent drives swim heading.
  let ca = cos(angle);
  let sa = sin(angle);
  let dsCenter = inst.posDepth.x + ca * orbitR;
  let duCenter = inst.posDepth.y + sa * orbitR * 0.72;
  let velS = -sa * speed * orbitR;
  let velU = ca * speed * orbitR * 0.72;
  let velLen = max(1e-4, sqrt(velS * velS + velU * velU));
  let fwdS = velS / velLen;
  let fwdU = velU / velLen;
  // Right perpendicular in local `(s, u)` tangent plane.
  let rightS = -fwdU;
  let rightU = fwdS;

  var quadUv = vec2<f32>(0.0, 0.0);
  if (vid == 0u) {
    quadUv = vec2<f32>(-1.0, -1.0);
  } else if (vid == 1u) {
    quadUv = vec2<f32>(1.0, -1.0);
  } else if (vid == 2u) {
    quadUv = vec2<f32>(1.0, 1.0);
  } else if (vid == 3u) {
    quadUv = vec2<f32>(-1.0, -1.0);
  } else if (vid == 4u) {
    quadUv = vec2<f32>(1.0, 1.0);
  } else {
    quadUv = vec2<f32>(-1.0, 1.0);
  }

  let radius = inst.posDepth.w;
  let aspectMul = clamp(rsParams.ringPrimary.w, 0.85, 1.55);
  let lateralRadius = radius * mix(1.0, aspectMul, 0.35 + 0.65 * kind);
  // quadUv.y = forward (+1 nose, -1 tail), quadUv.x = wing/lateral (-1..+1).
  let dsVert = dsCenter + fwdS * quadUv.y * radius + rightS * quadUv.x * lateralRadius;
  let duVert = duCenter + fwdU * quadUv.y * radius + rightU * quadUv.x * lateralRadius;
  let swimDepth = inst.posDepth.z;

  let centerPos = cylinderCamRelPos(dsCenter, duCenter, swimDepth, frame.cameraRing.z, frame.ring.x);
  let dist = length(centerPos);
  let farFade = 1.0 - smoothstep(145.0, 216.0, dist);
  let nearFade = smoothstep(0.8, 3.0, dist);
  let serenityAlpha = clamp(rsParams.ringAccent.w, 0.0, 1.0);

  let vertPos = cylinderCamRelPos(dsVert, duVert, swimDepth, frame.cameraRing.z, frame.ring.x);
  out.clipPos = frame.viewProj * vec4<f32>(vertPos, 1.0);
  // Pre-cast bounds keep shader-f16 varyings strictly finite and overflow-free.
  out.uv = rsvec2(clamp(quadUv, vec2<f32>(-1.0), vec2<f32>(1.0)));
  // Keep varying bounded in [0, 2pi] for f16 precision; compute t * 2.4 + phase in f32 in fragment.
  out.traits = rsvec4(vec4<f32>(
    clamp(kind, 0.0, 1.0),
    clamp(hueSeed, 0.0, 1.0),
    clamp(phase, 0.0, 6.2831855),
    clamp(clarity * farFade * nearFade * serenityAlpha, 0.0, 1.0),
  ));
  return out;
}

@fragment
fn fsReefShoal(in: VsOut) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(in.uv);
  let traits = vec4<f32>(in.traits);
  let kind = traits.x;
  let hueSeed = traits.y;
  let animT = select(22.4, rsParams.timing.x, rsParams.timing.y > 0.5);
  let swimPhase = animT * 2.4 + traits.z;
  let vis = traits.w;

  // Premultiplied zero output preserves Metal TBDR Early-Z (depthWriteEnabled: false).
  if (vis <= 0.005) {
    return vec4<f32>(0.0);
  }

  let daylight = clamp(rsParams.timing.z, 0.0, 1.0);
  let sunTint = clamp(rsParams.lighting.xyz, vec3<f32>(0.0), vec3<f32>(64.0));
  let lightLevel = 0.22 + 0.78 * daylight;
  let duskWeight = 1.0 - smoothstep(0.18, 0.72, daylight);
  let ringPrimary = clamp(rsParams.ringPrimary.xyz, vec3<f32>(0.0), vec3<f32>(4.0));
  let ringSecondary = clamp(rsParams.ringSecondary.xyz, vec3<f32>(0.0), vec3<f32>(4.0));
  let ringAccent = clamp(rsParams.ringAccent.xyz, vec3<f32>(0.0), vec3<f32>(4.0));
  let tailFork = clamp(rsParams.ringSecondary.w, 0.0, 1.0);
  let biolumGain = clamp(rsParams.ringBiolum.w, 0.55, 2.0);
  let biolumCol = clamp(rsParams.ringBiolum.xyz, vec3<f32>(0.0), vec3<f32>(4.0)) * biolumGain;

  if (kind >= 0.5) {
    // Gliding pelagic manta/ray silhouette: swept wings + wingtip wave + strangeness tail fork.
    let ax = abs(uv.x);
    let y = uv.y;
    let wingWave = sin(swimPhase - ax * 2.8) * 0.055 * ax;
    let wy = y + wingWave;

    // Swept pectoral wing diamond boundary: broadest near y = 0.12, tapering toward nose & tail base.
    let frontEdge = 0.52 - ax * (0.56 - 0.08 * tailFork);
    let backEdge = -0.34 + ax * (0.36 + 0.08 * tailFork);
    let inWingY = smoothstep(backEdge - 0.08, backEdge + 0.05, wy) *
      (1.0 - smoothstep(frontEdge - 0.06, frontEdge + 0.06, wy));
    let inWingX = 1.0 - smoothstep(0.84, 0.96, ax);
    let wingMask = inWingY * inWingX;

    // Pair of cephalic feeding lobes protruding softly ahead of the head.
    let lobeDx = (ax - 0.14) * 9.5;
    let lobeDy = (y - 0.56) * 5.8;
    let lobeMask = 1.0 - smoothstep(0.55, 1.0, lobeDx * lobeDx + lobeDy * lobeDy);

    // Slender trailing tail (splits cleanly into twin tail streamers on high-strangeness rings).
    let tailSway = sin(swimPhase * 1.15 - y * 4.0) * 0.045 * clamp(-y - 0.25, 0.0, 1.0);
    let forkSep = tailFork * 0.095 * clamp(-y - 0.45, 0.0, 1.0);
    let tailCore =
      (1.0 - smoothstep(0.014, 0.042, abs(uv.x - tailSway - forkSep))) *
      smoothstep(-0.96, -0.84, y) *
      (1.0 - smoothstep(-0.34, -0.22, y));
    let tailTwin =
      (1.0 - smoothstep(0.012, 0.036, abs(uv.x - tailSway + forkSep))) *
      smoothstep(-0.96, -0.84, y) *
      (1.0 - smoothstep(-0.44, -0.30, y)) *
      smoothstep(0.15, 0.55, tailFork);
    let tailMask = max(tailCore, tailTwin);

    let bodyMask = max(max(wingMask, lobeMask * 0.85), tailMask * 0.8);
    if (bodyMask <= 0.02) {
      return vec4<f32>(0.0);
    }

    // Ring-native pelagic dorsal tone + star-tinted shoulder markings + dusk bioluminescent nodes.
    let shoulder = (1.0 - smoothstep(0.06, 0.26, abs(ax - 0.24))) *
      (1.0 - smoothstep(0.06, 0.24, abs(wy - 0.18)));
    let baseDark = mix(vec3<f32>(0.04, 0.13, 0.21), ringPrimary * 0.65, 0.75) * lightLevel;
    let causticRim = mix(vec3<f32>(0.16, 0.56, 0.62), ringAccent * 1.25, 0.72) * sunTint * lightLevel;
    let shoulderGlow = biolumCol * duskWeight * shoulder * 0.55;
    let rgb = clampReefShoalHdr(
      mix(baseDark, causticRim, clamp(shoulder * 0.45 + 0.15 * daylight, 0.0, 0.72)) + shoulderGlow,
      rsParams.timing.w,
    );
    let alpha = clamp(bodyMask * vis * 0.64, 0.0, 0.68);
    return vec4<f32>(rgb * alpha, alpha);
  }

  // Schooling shallow-lagoon fish shoal: 7 streamlined darts swimming in cohesive undulating V-formation.
  let offsets = array<vec2<f32>, 7>(
    vec2<f32>(0.0, 0.54),
    vec2<f32>(-0.28, 0.24),
    vec2<f32>(0.26, 0.20),
    vec2<f32>(-0.50, -0.10),
    vec2<f32>(0.02, -0.06),
    vec2<f32>(0.48, -0.14),
    vec2<f32>(-0.18, -0.44),
  );

  var fishMask = 0.0;
  var glintMask = 0.0;
  for (var i = 0; i < 7; i = i + 1) {
    let fi = f32(i);
    let wiggle = sin(swimPhase * 2.1 + fi * 1.37 + hueSeed * 6.283) * 0.035;
    let center = offsets[i] + vec2<f32>(wiggle, 0.02 * cos(swimPhase + fi * 1.9));
    let d = uv - center;
    // Streamlined fish dart: ~3.2:1 length-to-width ratio aligned with +y heading.
    let fx = d.x * 9.2;
    let fy = d.y * 3.8;
    let r2 = fx * fx + fy * fy;
    let m = 1.0 - smoothstep(0.42, 0.96, r2);
    fishMask = max(fishMask, m);
    let turnFlash = 0.5 + 0.5 * sin(swimPhase * 1.4 + fi * 2.3 + hueSeed * 9.0);
    glintMask = max(glintMask, m * smoothstep(0.62, 0.98, turnFlash));
  }

  if (fishMask <= 0.02) {
    return vec4<f32>(0.0);
  }

  // Ring-native shallow-lagoon sea-lineage silhouettes with star-tinted dorsal flashes & dusk biolum.
  let shoalDark = mix(ringPrimary, ringSecondary, hueSeed) * 0.78 * lightLevel;
  let silverGlint = mix(vec3<f32>(0.46, 0.84, 0.86), ringAccent * 1.35, 0.72) * sunTint * lightLevel;
  let duskFlash = biolumCol * duskWeight * glintMask * 0.48;
  let rgb = clampReefShoalHdr(
    mix(shoalDark, silverGlint, clamp(glintMask * (0.35 + 0.55 * daylight), 0.0, 0.85)) + duskFlash,
    rsParams.timing.w,
  );
  let alpha = clamp(fishMask * vis * 0.62, 0.0, 0.66);
  return vec4<f32>(rgb * alpha, alpha);
}
