// Coastal shallow-lagoon fish shoals & gliding manta ray silhouettes (`?flags=reef-shoals`).
// Instanced horizontal subsurface quads placed at `swimDepthM in [-2.5, -0.38]` right beneath
// the turquoise lagoon surface using exact `CYLINDER_MATH_WGSL` (`cylinderCamRelPos`).
// Hoists all 7 schooling fish dart centers & dorsal-flash weights (21 SFU sin/cos calls -> 0
// in fragment!) plus lighting palette into flat per-instance vertex varyings, and splits into
// specialized `fsReefFish` & `fsReefManta` fragment entry points (zero dynamic kind branch).
// Premultiplied alpha blending, reversed-Z `depthCompare: 'greater-equal'`
// (`depthWriteEnabled: false`, never sampling writable depth), `shader-f16` + `f32`,
// zero exponential power calls, zero fragment derivatives, all `smoothstep(lo < hi)`,
// exact `0`-px `reducedMotion` freeze.

struct ReefShoalsParams {
  // x: animTimeS (frozen when reducedMotion), y: motionScale (0 or 1), z: daylight [0, 1], w: unused
  timing: vec4<f32>,
  // xyz: sunlit lagoon tint (linear), w: unused
  lighting: vec4<f32>,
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

const RS_TWO_PI: f32 = 6.283185307179586;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: rsvec2,
  // x: kind, y: wrapped manta wing phase [0, 2pi), z: wrapped manta tail phase [0, 2pi), w: vis
  @location(1) @interpolate(flat) traits: vec4<f32>,
  // Precomputed per-instance f32 centers for the 7 schooling fish darts (0 SFU trig in fragment).
  @location(2) @interpolate(flat) fish01: vec4<f32>,
  @location(3) @interpolate(flat) fish23: vec4<f32>,
  @location(4) @interpolate(flat) fish45: vec4<f32>,
  // xy: fish6 center (f32), zw: dorsal flash weights for fish 0 & 1
  @location(5) @interpolate(flat) fish6Fl01: vec4<f32>,
  // Dorsal flash weights for fish 2..5
  @location(6) @interpolate(flat) fishFl25: rsvec4,
  // rgb: pre-lit dark silhouette color (manta baseDark or shoalDark), w: flash weight for fish 6
  @location(7) @interpolate(flat) colAFl6: rsvec4,
  // rgb: pre-lit highlight color (manta causticRim or silverGlint), w: daylight (manta) or glintGain (fish)
  @location(8) @interpolate(flat) colBDay: rsvec4,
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
  // quadUv.y = forward (+1 nose, -1 tail), quadUv.x = wing/lateral (-1..+1).
  let dsVert = dsCenter + (fwdS * quadUv.y + rightS * quadUv.x) * radius;
  let duVert = duCenter + (fwdU * quadUv.y + rightU * quadUv.x) * radius;
  let swimDepth = inst.posDepth.z;

  let centerPos = cylinderCamRelPos(dsCenter, duCenter, swimDepth, frame.cameraRing.z, frame.ring.x);
  let dist = length(centerPos);
  let farFade = 1.0 - smoothstep(145.0, 216.0, dist);
  let nearFade = smoothstep(0.8, 3.0, dist);
  let vis = clarity * farFade * nearFade;

  // Vertex-cull invisible quads cleanly before rasterization.
  if (vis <= 0.005) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }

  let vertPos = cylinderCamRelPos(dsVert, duVert, swimDepth, frame.cameraRing.z, frame.ring.x);
  out.clipPos = frame.viewProj * vec4<f32>(vertPos, 1.0);
  out.uv = rsvec2(quadUv);

  let swimPhase = t * 2.4 + phase;
  let daylight = rsParams.timing.z;
  let sunTint = rsParams.lighting.xyz;
  let lightLevel = 0.22 + 0.78 * daylight;

  let mantaWingPhase = fract(swimPhase * (1.0 / RS_TWO_PI)) * RS_TWO_PI;
  let mantaTailPhase = fract((swimPhase * 1.15) * (1.0 / RS_TWO_PI)) * RS_TWO_PI;
  out.traits = vec4<f32>(kind, mantaWingPhase, mantaTailPhase, vis);

  if (kind >= 0.5) {
    let baseDark = vec3<f32>(0.04, 0.13, 0.21) * lightLevel;
    let causticRim = vec3<f32>(0.16, 0.56, 0.62) * sunTint * lightLevel;
    out.colAFl6 = rsvec4(vec4<f32>(baseDark, 0.0));
    out.colBDay = rsvec4(vec4<f32>(causticRim, daylight));
    return out;
  }

  // Schooling shallow-lagoon fish shoal: hoist all 7 undulating V-formation dart centers
  // and dorsal turn-flash weights once per vertex (eliminates 21 SFU sin/cos calls per pixel).
  let offsets = array<vec2<f32>, 7>(
    vec2<f32>(0.0, 0.54),
    vec2<f32>(-0.28, 0.24),
    vec2<f32>(0.26, 0.20),
    vec2<f32>(-0.50, -0.10),
    vec2<f32>(0.02, -0.06),
    vec2<f32>(0.48, -0.14),
    vec2<f32>(-0.18, -0.44),
  );
  var fc: array<vec2<f32>, 7>;
  var fl: array<f32, 7>;
  for (var i = 0; i < 7; i = i + 1) {
    let fi = f32(i);
    let wiggle = sin(swimPhase * 2.1 + fi * 1.37 + hueSeed * 6.283) * 0.035;
    fc[i] = offsets[i] + vec2<f32>(wiggle, 0.02 * cos(swimPhase + fi * 1.9));
    let turnFlash = 0.5 + 0.5 * sin(swimPhase * 1.4 + fi * 2.3 + hueSeed * 9.0);
    fl[i] = smoothstep(0.62, 0.98, turnFlash);
  }
  out.fish01 = vec4<f32>(fc[0], fc[1]);
  out.fish23 = vec4<f32>(fc[2], fc[3]);
  out.fish45 = vec4<f32>(fc[4], fc[5]);
  out.fish6Fl01 = vec4<f32>(fc[6], fl[0], fl[1]);
  out.fishFl25 = rsvec4(vec4<f32>(fl[2], fl[3], fl[4], fl[5]));

  let shoalDark =
    mix(vec3<f32>(0.05, 0.18, 0.26), vec3<f32>(0.07, 0.24, 0.30), hueSeed) * lightLevel;
  let silverGlint = vec3<f32>(0.46, 0.84, 0.86) * sunTint * lightLevel;
  out.colAFl6 = rsvec4(vec4<f32>(shoalDark, fl[6]));
  out.colBDay = rsvec4(vec4<f32>(silverGlint, 0.35 + 0.55 * daylight));
  return out;
}

fn evalReefManta(in: VsOut) -> vec4<f32> {
  let uv = vec2<f32>(in.uv);
  let wingPhase = in.traits.y;
  let tailPhase = in.traits.z;
  let vis = rsf16(in.traits.w);
  let daylight = in.colBDay.w;

  // Gliding giant manta ray silhouette: swept diamond wings + gentle wingtip undulation + whip tail.
  let ax = abs(uv.x);
  let y = uv.y;
  let wingWave = sin(wingPhase - ax * 2.8) * 0.055 * ax;
  let wy = y + wingWave;

  // Swept pectoral wing diamond boundary: broadest near y = 0.12, tapering toward nose & tail base.
  let frontEdge = 0.52 - ax * 0.56;
  let backEdge = -0.34 + ax * 0.36;
  let inWingY = smoothstep(backEdge - 0.08, backEdge + 0.05, wy) *
    (1.0 - smoothstep(frontEdge - 0.06, frontEdge + 0.06, wy));
  let inWingX = 1.0 - smoothstep(0.84, 0.96, ax);
  let wingMask = inWingY * inWingX;

  // Pair of cephalic feeding lobes protruding softly ahead of the head.
  let lobeDx = (ax - 0.14) * 9.5;
  let lobeDy = (y - 0.56) * 5.8;
  let lobeMask = 1.0 - smoothstep(0.55, 1.0, lobeDx * lobeDx + lobeDy * lobeDy);

  // Slender whip tail trailing behind (-0.30 down to -0.94) with gentle sinusoidal sway.
  let tailSway = sin(tailPhase - y * 4.0) * 0.045 * clamp(-y - 0.25, 0.0, 1.0);
  let tailMask =
    (1.0 - smoothstep(0.014, 0.042, abs(uv.x - tailSway))) *
    smoothstep(-0.96, -0.84, y) *
    (1.0 - smoothstep(-0.34, -0.22, y));

  let bodyMask = max(max(wingMask, lobeMask * 0.85), tailMask * 0.8);
  if (bodyMask <= 0.02) {
    discard;
  }

  // Deep slate-indigo pelagic back with subtle turquoise shoulder markings & sunlit water shimmer.
  let shoulder = rsf16(
    (1.0 - smoothstep(0.06, 0.26, abs(ax - 0.24))) *
    (1.0 - smoothstep(0.06, 0.24, abs(wy - 0.18))),
  );
  let rgb = mix(
    in.colAFl6.rgb,
    in.colBDay.rgb,
    clamp(shoulder * rsf16(0.45) + rsf16(0.15) * daylight, rsf16(0.0), rsf16(0.72)),
  );
  let alpha = clamp(rsf16(bodyMask) * vis * rsf16(0.64), rsf16(0.0), rsf16(0.68));
  return vec4<f32>(vec3<f32>(rgb * alpha), f32(alpha));
}

fn evalFishDart(uv: vec2<f32>, center: vec2<f32>) -> f32 {
  // Streamlined fish dart: ~3.2:1 length-to-width ratio aligned with +y heading.
  let d = (uv - center) * vec2<f32>(9.2, 3.8);
  return 1.0 - smoothstep(0.42, 0.96, dot(d, d));
}

fn evalReefFish(in: VsOut) -> vec4<f32> {
  let uv = vec2<f32>(in.uv);
  let vis = rsf16(in.traits.w);

  let m0 = evalFishDart(uv, in.fish01.xy);
  let m1 = evalFishDart(uv, in.fish01.zw);
  let m2 = evalFishDart(uv, in.fish23.xy);
  let m3 = evalFishDart(uv, in.fish23.zw);
  let m4 = evalFishDart(uv, in.fish45.xy);
  let m5 = evalFishDart(uv, in.fish45.zw);
  let m6 = evalFishDart(uv, in.fish6Fl01.xy);

  let fishMask = max(max(max(m0, m1), max(m2, m3)), max(max(m4, m5), m6));
  if (fishMask <= 0.02) {
    discard;
  }

  let fl25 = in.fishFl25;
  let glintMask = max(
    max(
      max(rsf16(m0) * rsf16(in.fish6Fl01.z), rsf16(m1) * rsf16(in.fish6Fl01.w)),
      max(rsf16(m2) * fl25.x, rsf16(m3) * fl25.y),
    ),
    max(
      max(rsf16(m4) * fl25.z, rsf16(m5) * fl25.w),
      rsf16(m6) * in.colAFl6.w,
    ),
  );

  // Deep teal-cobalt underwater fish silhouettes with sunlit silver-turquoise dorsal flashes.
  let rgb = mix(
    in.colAFl6.rgb,
    in.colBDay.rgb,
    clamp(glintMask * in.colBDay.w, rsf16(0.0), rsf16(0.85)),
  );
  let alpha = clamp(rsf16(fishMask) * vis * rsf16(0.62), rsf16(0.0), rsf16(0.66));
  return vec4<f32>(vec3<f32>(rgb * alpha), f32(alpha));
}

@fragment
fn fsReefFish(in: VsOut) -> @location(0) vec4<f32> {
  return evalReefFish(in);
}

@fragment
fn fsReefManta(in: VsOut) -> @location(0) vec4<f32> {
  return evalReefManta(in);
}

@fragment
fn fsReefShoal(in: VsOut) -> @location(0) vec4<f32> {
  if (in.traits.x >= 0.5) {
    return evalReefManta(in);
  }
  return evalReefFish(in);
}
