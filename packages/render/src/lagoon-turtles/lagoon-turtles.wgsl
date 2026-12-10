// Sunlit Turquoise Reef & Atoll Gliding Sea Turtles (`?flags=lagoon-turtles`,
// order 326 = PASS_ORDER.clouds + 16).
// Single instanced draw of mosaic-carapace sea turtles gliding smoothly with rhythmic
// fore-flipper strokes beneath clear turquoise shallows, exact curved-ring `cylinderCamRelPos`,
// zenith overhead billboard NaN guard, dual shader-f16 + f32 precision, zero exponential calls or screen-space derivatives,
// strictly ordered smoothstep(lo < hi), hue-preserving WCAG-calm HDR cap (<= 0.44),
// and exact 0-px reducedMotion freeze.
//
// `FRAME_UNIFORMS_WGSL` and `CYLINDER_PROJECTION_WGSL` are prepended by `pass.ts`.

alias ltf16 = f32;
alias ltvec2 = vec2<f32>;
alias ltvec4 = vec4<f32>;

struct LagoonTurtlesParams {
  // x: simTimeS (frozen when reducedMotion), y: sunVisible [0..1], z: hdrCap, w: daylight [0..1]
  anim: vec4<f32>,
  // xyz: unit sunDirLocal, w: causticPhaseS
  sunDir: vec4<f32>,
  // xyz: starRgb, w: reserved
  starRgb: vec4<f32>,
};

struct LagoonTurtleInstance {
  // x: ds (m), y: du (m), z: subHM (-4.0..-0.5 m), w: shellLenM (1.15..1.95 m)
  posMeta: vec4<f32>,
  // x: headingRad, y: swimSpanM (5..11 m), z: strokeFreqHz (0.24..0.44), w: phase [0..1)
  motion: vec4<f32>,
  // x: variant [0..1), y: speedRadS, z: depthVis [0.65..1.0], w: unused
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: LagoonTurtlesParams;
@group(0) @binding(2) var<storage, read> turtles: array<LagoonTurtleInstance>;

struct VertexOut {
  @builtin(position) clipPos: vec4<f32>,
  // xy: local quad UV in [-1, 1] (+y = head/forward, ±x = flippers), z: stroke [-1, 1], w: phase [0, 1)
  @location(0) uvStroke: ltvec4,
  // x: distFade, y: variant, z: sunCatch, w: depthVis
  @location(1) lightInfo: ltvec4,
};

const QUAD_CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-1.0, -1.0),
  vec2<f32>( 1.0, -1.0),
  vec2<f32>( 1.0,  1.0),
  vec2<f32>(-1.0, -1.0),
  vec2<f32>( 1.0,  1.0),
  vec2<f32>(-1.0,  1.0),
);

@vertex
fn vsMain(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VertexOut {
  let inst = turtles[iid];
  let ds0 = inst.posMeta.x;
  let du0 = inst.posMeta.y;
  let subH = inst.posMeta.z;
  let shellLen = inst.posMeta.w;

  let baseHeading = inst.motion.x;
  let swimSpan = inst.motion.y;
  let strokeFreq = inst.motion.z;
  let phase = inst.motion.w;

  let variant = inst.style.x;
  let speedRadS = inst.style.y;
  let depthVis = inst.style.z;

  let simT = params.anim.x;
  let daylight = params.anim.w;
  let pRad = phase * 6.2831853;

  // Smooth figure-8 / elliptical reef glide with analytic tangent heading.
  let theta = simT * speedRadS + pRad;
  let localFwd = sin(theta) * swimSpan;
  let localSide = sin(theta * 2.0) * (swimSpan * 0.28);
  let dFwd = cos(theta) * swimSpan;
  let dSide = 2.0 * cos(theta * 2.0) * (swimSpan * 0.28);

  let cosH = cos(baseHeading);
  let sinH = sin(baseHeading);
  let offS = localFwd * cosH - localSide * sinH;
  let offU = localFwd * sinH + localSide * cosH;

  let velS = dFwd * cosH - dSide * sinH;
  let velU = dFwd * sinH + dSide * cosH;
  let velLen = max(1e-4, length(vec2<f32>(velS, velU)));
  let dirS = velS / velLen;
  let dirU = velU / velLen;

  // Calm rhythmic fore-flipper stroke (0.24..0.44 Hz) and gentle vertical buoyancy glide.
  let strokePhase = simT * strokeFreq * 6.2831853 + pRad;
  let stroke = sin(strokePhase);
  let bobZ = 0.08 * sin(strokePhase - 0.7);
  // Keep clamped strictly below water surface (<= -0.38 m).
  let turtleZ = min(-0.38, subH + bobZ);

  let turtleCamRel = cylinderCamRelPos(
    ds0 + offS,
    du0 + offU,
    turtleZ,
    frame.cameraRing.z,
    frame.ring.x,
  );

  let distCam = max(1.0, length(turtleCamRel));
  let toCam = -turtleCamRel / distCam;

  // Horizontal water-plane swim heading (reads cleanly from overhead & cliff vistas).
  let flatFwd = vec3<f32>(dirS, dirU, 0.0);

  // Tilt the dorsal quad normal gently toward the camera at shallow grazing shoreline angles
  // so turtles stay crisp from every elevation while staying strictly orthonormal and NaN-free
  // even directly below a zenith camera (quadNormal.z >= 0.45 everywhere).
  let upWorld = vec3<f32>(0.0, 0.0, 1.0);
  let elevAbs = abs(toCam.z);
  let tiltBlend = (1.0 - smoothstep(0.18, 0.56, elevAbs)) * 0.55;
  let camBias = vec3<f32>(toCam.x, toCam.y, max(0.0, toCam.z));
  let quadNormal = normalize(mix(upWorld, camBias, tiltBlend));
  let rawRight = cross(flatFwd, quadNormal);
  let safeRight = select(vec3<f32>(1.0, 0.0, 0.0), rawRight, dot(rawRight, rawRight) >= 1e-6);
  let quadRight = normalize(safeRight);
  let quadFwd = normalize(cross(quadNormal, quadRight));

  // Subtle distance legibility boost for sweeping coastal & low-flight vistas.
  let distScale = 1.0 + smoothstep(24.0, 170.0, distCam) * 1.15;
  let halfW = shellLen * 0.88 * distScale;
  let halfL = shellLen * 0.92 * distScale;

  let corner = QUAD_CORNERS[vid];
  let localPos =
    turtleCamRel
    + quadRight * (corner.x * halfW)
    + quadFwd * (corner.y * halfL);

  let distFade =
    smoothstep(2.0, 7.5, distCam) * (1.0 - smoothstep(168.0, 248.0, distCam)) * daylight;

  let sunDir = params.sunDir.xyz;
  let sunCatch = clamp(0.45 + 0.55 * clamp(sunDir.z, 0.0, 1.0), 0.25, 1.0);

  var out: VertexOut;
  out.clipPos = frame.viewProj * vec4<f32>(localPos, 1.0);
  out.uvStroke = ltvec4(ltf16(corner.x), ltf16(corner.y), ltf16(stroke), ltf16(phase));
  out.lightInfo = ltvec4(ltf16(distFade), ltf16(variant), ltf16(sunCatch), ltf16(depthVis));
  return out;
}

@fragment
fn fsMain(in: VertexOut) -> @location(0) vec4<f32> {
  let x = f32(in.uvStroke.x);
  let y = f32(in.uvStroke.y);
  let stroke = f32(in.uvStroke.z);
  let phase = f32(in.uvStroke.w);

  let distFade = f32(in.lightInfo.x);
  let variant = f32(in.lightInfo.y);
  let sunCatch = f32(in.lightInfo.z);
  let depthVis = f32(in.lightInfo.w);

  if (distFade <= 0.005) {
    discard;
  }

  let ax = abs(x);
  let simT = params.anim.x;
  let hdrCap = params.anim.z;
  let pRad = phase * 6.2831853;

  // 1. Heart-tapered oval domed sea-turtle carapace (y in [-0.48, +0.44], x in [-0.38, +0.38])
  let taper = 1.0 - 0.20 * smoothstep(-0.08, 0.44, -y);
  let shellP = vec2<f32>(x / (0.37 * taper), (y + 0.03) / 0.45);
  let shellR = length(shellP);
  let shellMask = 1.0 - smoothstep(0.92, 1.04, shellR);
  let shellRim = smoothstep(0.76, 0.96, shellR) * shellMask;

  // Algebraic hexagonal/mosaic scute plates + central vertebral keel on carapace
  let scuteA = sin(x * 23.0) * cos(y * 19.0 + 0.5);
  let scuteB = cos((x * 16.0 + y * 14.0) * 1.15);
  let scuteRidge = smoothstep(0.55, 0.88, abs(scuteA * 0.55 + scuteB * 0.45));
  let keel = (1.0 - smoothstep(0.02, 0.085, ax)) * smoothstep(-0.36, -0.10, y) * (1.0 - smoothstep(0.18, 0.40, y));
  let domeShade = clamp(1.0 - shellR * shellR * 0.42, 0.45, 1.0);

  // 2. Synchronized sweeping paddle fore-flippers (x outward from 0.24..0.94)
  let flipperT = clamp((ax - 0.22) / 0.72, 0.0, 1.0);
  // Flippers sweep gracefully aft on power stroke and feather forward on recovery stroke
  let spineY = 0.20 - 0.34 * flipperT + 0.16 * stroke * flipperT - 0.12 * flipperT * flipperT;
  let halfChord = 0.115 * (1.0 - 0.62 * flipperT) * smoothstep(0.0, 0.14, flipperT + 0.08);
  let distFlip = abs(y - spineY);
  let foreFlipper =
    (1.0 - smoothstep(halfChord * 0.72, halfChord + 0.035, distFlip))
    * smoothstep(0.20, 0.28, ax)
    * (1.0 - smoothstep(0.88, 0.96, ax));

  // 3. Trailing hind paddle rudders (y in [-0.74, -0.34], ax in [0.09, 0.34])
  let hindT = clamp((-y - 0.36) / 0.36, 0.0, 1.0);
  let hindSpineX = 0.15 + 0.13 * hindT - 0.03 * stroke * hindT;
  let hindWidth = 0.075 * (1.0 - 0.35 * hindT);
  let hindFlipper =
    (1.0 - smoothstep(hindWidth * 0.7, hindWidth + 0.03, abs(ax - hindSpineX)))
    * smoothstep(-0.74, -0.66, y)
    * (1.0 - smoothstep(-0.38, -0.30, y));

  // 4. Protruding oval sea-turtle head & neck (y in [0.36, 0.72])
  let headP = vec2<f32>(x / 0.115, (y - 0.54) / 0.175);
  let headMask = 1.0 - smoothstep(0.86, 1.04, length(headP));
  let neckMask =
    (1.0 - smoothstep(0.075, 0.11, ax))
    * smoothstep(0.32, 0.40, y)
    * (1.0 - smoothstep(0.46, 0.52, y));

  let limbMask = clamp(max(max(foreFlipper, hindFlipper), max(headMask, neckMask)), 0.0, 1.0);
  let bodyMask = clamp(max(shellMask, limbMask), 0.0, 1.0);
  if (bodyMask <= 0.015) {
    discard;
  }

  // Sunlit mosaic amber-olive carapace palette (hawksbill / green sea turtle tones)
  let shellWarm = mix(vec3<f32>(0.68, 0.48, 0.18), vec3<f32>(0.42, 0.54, 0.24), variant);
  let shellDark = vec3<f32>(0.22, 0.20, 0.11);
  let shellEdge = vec3<f32>(0.80, 0.68, 0.38);
  var shellCol = mix(shellWarm, shellDark, scuteRidge * 0.52);
  shellCol = mix(shellCol, shellEdge, clamp(shellRim * 0.62 + keel * 0.28, 0.0, 0.85));
  shellCol = shellCol * domeShade;

  // Olive-sage dorsal flippers & head with lighter marginal scales
  let limbBase = mix(vec3<f32>(0.28, 0.40, 0.26), vec3<f32>(0.36, 0.44, 0.24), variant);
  let limbRim = vec3<f32>(0.62, 0.66, 0.42);
  let limbCol = mix(limbBase, limbRim, smoothstep(0.55, 0.92, flipperT) * 0.35 + headMask * 0.18);

  var surfaceCol = mix(limbCol, shellCol, shellMask);

  // Sunlit turquoise underwater caustic shimmer rippling gently across carapace & flippers
  let cWave1 = sin((x * 11.0 + y * 9.0) + simT * 1.4 + pRad);
  let cWave2 = cos((x * 13.0 - y * 12.0) - simT * 1.1 + pRad * 0.7);
  let caustic = smoothstep(0.52, 0.96, 0.5 + 0.5 * cWave1 * cWave2);
  let causticCol = vec3<f32>(0.44, 0.88, 0.82) * caustic * 0.26 * depthVis;

  // Subtle turquoise shallow-water scattering blend + sunlight illumination
  let waterTint = vec3<f32>(0.10, 0.42, 0.46);
  let scatter = (1.0 - depthVis) * 0.32;
  let lit = (mix(surfaceCol, waterTint, scatter) + causticCol) * (0.62 + 0.48 * sunCatch) * params.starRgb.xyz;

  // Hue-preserving WCAG-calm HDR cap (<= 0.44): keeps amber-olive tones vivid without channel clipping.
  let peak = max(lit.r, max(lit.g, lit.b));
  let clampedRgb = select(lit, lit * (hdrCap / max(peak, 0.0001)), peak > hdrCap);

  let alpha = clamp(bodyMask * distFade * (0.76 + 0.18 * depthVis), 0.0, 0.92);
  if (alpha <= 0.012) {
    discard;
  }

  return vec4<f32>(clampedRgb * alpha, alpha);
}
