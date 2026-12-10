// Sunlit turquoise reef & atoll gliding sea turtles (`?flags=lagoon-turtles`, order 326):
// submerged silhouette cards with teardrop carapace + scute pattern, gentle sinusoidal figure-eight
// cruise path tangent-aligned to swim velocity, rhythmic fore-flipper swimming strokes, and
// soft reef caustic shimmer modulated by submergence depth.
// `pass.ts` prepends the half-precision directive when `shader-f16` is available and specializes `ltf16`/`ltvec*`
// shading types while keeping `lt32` / `f32` pure-`f32` fallback support intact.

alias ltf16 = f32;
alias ltvec2 = vec2<f32>;
alias ltvec3 = vec3<f32>;
alias ltvec4 = vec4<f32>;

const LT_TWO_PI: f32 = 6.28318530718;

struct LagoonTurtlesParams {
  // anim: (simTimeS, daylight, hdrCap, daylightWeight)
  anim: vec4<f32>,
  // sunDir: (sunX, sunY, sunZ, elapsedCausticS)
  sunDir: vec4<f32>,
  // starRgb: (r, g, b, unused)
  starRgb: vec4<f32>,
};

struct LagoonTurtleInstance {
  // posMeta: (absS0 - camS0, absU0 - camU0, submergedH_m, shellLenM)
  posMeta: vec4<f32>,
  // motion: (baseHeadingRad, swimSpanM, strokeFreqHz, phase01)
  motion: vec4<f32>,
  // style: (colorVariant, speedRadPerSec, depthVisibility, 0)
  style: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: LagoonTurtlesParams;
@group(0) @binding(2) var<storage, read> turtles: array<LagoonTurtleInstance>;

struct VertexOut {
  @builtin(position) clipPos: vec4<f32>,
  // uvStrokeAlpha: (cornerX, cornerY, stroke, alphaScale)
  @location(0) uvStrokeAlpha: vec4<f32>,
  @location(1) @interpolate(flat) lightInfo: ltvec4,
  // causticHdr: (wrapped cPhase1, wrapped cPhase2, hdrCap, 0)
  @location(2) @interpolate(flat) causticHdr: ltvec4,
};

const QUAD_CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-1.0, -1.0),
  vec2<f32>( 1.0, -1.0),
  vec2<f32>( 1.0,  1.0),
  vec2<f32>(-1.0, -1.0),
  vec2<f32>( 1.0,  1.0),
  vec2<f32>(-1.0,  1.0),
);

fn ltWrapAngle(angleRad: f32) -> f32 {
  return fract(angleRad / LT_TWO_PI) * LT_TWO_PI;
}

fn ltSafeNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let lenSq = dot(v, v);
  let ok = lenSq > 1e-12 && lenSq <= 1e20;
  return select(fallback, v * inverseSqrt(max(lenSq, 1e-12)), ok);
}

fn ltSafeF16(v: f32) -> ltf16 {
  let ok = v >= -65504.0 && v <= 65504.0;
  return ltf16(select(0.0, clamp(v, -65504.0, 65504.0), ok));
}

fn ltSafeF16Vec3(v: vec3<f32>) -> ltvec3 {
  let okX = v.x >= -65504.0 && v.x <= 65504.0;
  let okY = v.y >= -65504.0 && v.y <= 65504.0;
  let okZ = v.z >= -65504.0 && v.z <= 65504.0;
  let safe = vec3<f32>(
    select(0.0, clamp(v.x, -65504.0, 65504.0), okX),
    select(0.0, clamp(v.y, -65504.0, 65504.0), okY),
    select(0.0, clamp(v.z, -65504.0, 65504.0), okZ),
  );
  return ltvec3(safe);
}

fn clampLagoonTurtlesHdr(rgb: vec3<f32>, cap: f32) -> vec3<f32> {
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
fn vsMain(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VertexOut {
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
  let pRad = phase * LT_TWO_PI;

  // Lazy Lissajous figure-eight swim path rotated by baseHeading + analytic forward tangent.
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

  // Gentle vertical stroke bob synced to flipper beat.
  let strokePhase = simT * strokeFreq * LT_TWO_PI + pRad;
  let stroke = sin(strokePhase);
  let bobZ = 0.08 * sin(strokePhase - 0.7);
  let turtleZ = min(-0.38, subH + bobZ);

  // Use cylinderCamRelPos so curvature tracks the cylinder ring wall accurately.
  let turtleCamRel = cylinderCamRelPos(
    ds0 + offS,
    du0 + offU,
    turtleZ,
    frame.cameraRing.z,
    frame.ring.x,
  );

  let camDistSq = dot(turtleCamRel, turtleCamRel);
  let distCam = select(1.0, max(1.0, sqrt(camDistSq)), camDistSq > 0.0 && camDistSq <= 1e20);
  let distFade = smoothstep(2.0, 7.5, distCam) * (1.0 - smoothstep(168.0, 248.0, distCam)) * daylight;

  var out: VertexOut;
  if (!(distFade > 0.005 && distFade <= 1e20)) {
    out.clipPos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uvStrokeAlpha = vec4<f32>(0.0);
    out.lightInfo = ltvec4(ltf16(0.0));
    out.causticHdr = ltvec4(ltf16(0.0));
    return out;
  }

  let toCam = ltSafeNorm3(-turtleCamRel, vec3<f32>(0.0, 1.0, 0.0));

  // Underwater plan-view card gently tilted toward camera at shallow viewing angles so silhouettes stay visible.
  let flatFwd = vec3<f32>(dirS, dirU, 0.0);
  let elevAbs = abs(toCam.z);
  let tiltBlend = (1.0 - smoothstep(0.18, 0.56, elevAbs)) * 0.55;
  let camBias = vec3<f32>(toCam.x, toCam.y, max(0.0, toCam.z));
  let quadNormal = ltSafeNorm3(mix(vec3<f32>(0.0, 0.0, 1.0), camBias, tiltBlend), vec3<f32>(0.0, 0.0, 1.0));
  let rawRight = cross(flatFwd, quadNormal);
  let safeRight = select(vec3<f32>(1.0, 0.0, 0.0), rawRight, dot(rawRight, rawRight) >= 1e-6);
  let quadRight = ltSafeNorm3(safeRight, vec3<f32>(1.0, 0.0, 0.0));
  let quadFwd = ltSafeNorm3(cross(quadNormal, quadRight), vec3<f32>(0.0, 1.0, 0.0));

  // Modest distance scale boost keeps gliding silhouettes legible across wide lagoon expanses.
  let distScale = 1.0 + smoothstep(24.0, 170.0, distCam) * 1.15;
  let halfW = shellLen * 0.88 * distScale;
  let halfL = shellLen * 0.92 * distScale;

  let corner = QUAD_CORNERS[vid];
  let localPos = turtleCamRel + quadRight * (corner.x * halfW) + quadFwd * (corner.y * halfL);

  let clipPos = frame.viewProj * vec4<f32>(localPos, 1.0);
  let clipFinite =
    abs(clipPos.x) <= 1e20 &&
    abs(clipPos.y) <= 1e20 &&
    abs(clipPos.z) <= 1e20 &&
    abs(clipPos.w) <= 1e20;
  if (!clipFinite) {
    out.clipPos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    out.uvStrokeAlpha = vec4<f32>(0.0);
    out.lightInfo = ltvec4(ltf16(0.0));
    out.causticHdr = ltvec4(ltf16(0.0));
    return out;
  }

  let sunCatch = clamp(0.45 + 0.55 * clamp(params.sunDir.z, 0.0, 1.0), 0.25, 1.0);
  let alphaScale = distFade * (0.76 + 0.18 * depthVis);

  out.clipPos = clipPos;
  out.uvStrokeAlpha = vec4<f32>(corner.x, corner.y, stroke, alphaScale);
  out.lightInfo = ltvec4(
    ltSafeF16(distFade),
    ltSafeF16(variant),
    ltSafeF16(sunCatch),
    ltSafeF16(depthVis),
  );
  out.causticHdr = ltvec4(
    ltSafeF16(ltWrapAngle(simT * 1.4 + pRad)),
    ltSafeF16(ltWrapAngle(-simT * 1.1 + pRad * 0.7)),
    ltSafeF16(params.anim.z),
    ltf16(0.0),
  );
  return out;
}

@fragment
fn fsMain(in: VertexOut) -> @location(0) vec4<f32> {
  let x = in.uvStrokeAlpha.x;
  let y = in.uvStrokeAlpha.y;
  let stroke = in.uvStrokeAlpha.z;
  let ax = abs(x);

  // Teardrop carapace oval (domain-gated strictly outside shell bounding box).
  var shellMask: f32 = 0.0;
  var shellR: f32 = 2.0;
  if (ax < 0.40 && y > -0.51 && y < 0.45) {
    let taper = 1.0 - 0.20 * smoothstep(-0.08, 0.44, -y);
    let shellP = vec2<f32>(x / (0.37 * taper), (y + 0.03) / 0.45);
    shellR = length(shellP);
    shellMask = 1.0 - smoothstep(0.92, 1.04, shellR);
  }

  // Long curved pectoral fore-flippers flapping along sinusoidal stroke.
  let flipperT = clamp((ax - 0.22) / 0.72, 0.0, 1.0);
  var foreFlipper: f32 = 0.0;
  if (ax > 0.20 && ax < 0.96 && y > -0.52 && y < 0.40) {
    let spineY = 0.20 - 0.34 * flipperT + 0.16 * stroke * flipperT - 0.12 * flipperT * flipperT;
    let halfChord = 0.115 * (1.0 - 0.62 * flipperT) * smoothstep(0.0, 0.14, flipperT + 0.08);
    foreFlipper =
      (1.0 - smoothstep(halfChord * 0.72, halfChord + 0.035, abs(y - spineY)))
      * smoothstep(0.20, 0.28, ax)
      * (1.0 - smoothstep(0.88, 0.96, ax));
  }

  // Compact trailing hind flippers.
  var hindFlipper: f32 = 0.0;
  if (y > -0.74 && y < -0.30 && ax > 0.04 && ax < 0.40) {
    let hindT = clamp((-y - 0.36) / 0.36, 0.0, 1.0);
    let hindSpineX = 0.15 + 0.13 * hindT - 0.03 * stroke * hindT;
    let hindWidth = 0.075 * (1.0 - 0.35 * hindT);
    hindFlipper =
      (1.0 - smoothstep(hindWidth * 0.7, hindWidth + 0.03, abs(ax - hindSpineX)))
      * smoothstep(-0.74, -0.66, y)
      * (1.0 - smoothstep(-0.38, -0.30, y));
  }

  // Rounded head extending slightly forward + smooth neck join.
  var headMask: f32 = 0.0;
  var neckMask: f32 = 0.0;
  if (y > 0.32 && y < 0.73 && ax < 0.13) {
    let headP = vec2<f32>(x / 0.115, (y - 0.54) / 0.175);
    headMask = 1.0 - smoothstep(0.86, 1.04, length(headP));
    neckMask =
      (1.0 - smoothstep(0.075, 0.11, ax))
      * smoothstep(0.32, 0.40, y)
      * (1.0 - smoothstep(0.46, 0.52, y));
  }

  let bodyMask = clamp(max(shellMask, max(max(foreFlipper, hindFlipper), max(headMask, neckMask))), 0.0, 1.0);
  if (bodyMask <= 0.015) {
    return vec4<f32>(0.0);
  }

  let alpha = min(bodyMask * in.uvStrokeAlpha.w, 0.92);
  if (!(alpha > 0.012 && alpha <= 1.0)) {
    return vec4<f32>(0.0);
  }

  let variant = in.lightInfo.y;
  var shellCol = ltvec3(ltf16(0.0));
  if (shellMask > 0.0) {
    // Organic scute ridge mosaic + dorsal keel ridge + amber/jade carapace shade.
    let scuteA = sin(x * 23.0) * cos(y * 19.0 + 0.5);
    let scuteB = cos((x * 16.0 + y * 14.0) * 1.15);
    let scuteRidge = smoothstep(0.55, 0.88, abs(scuteA * 0.55 + scuteB * 0.45));
    let keel =
      (1.0 - smoothstep(0.02, 0.085, ax))
      * smoothstep(-0.36, -0.10, y)
      * (1.0 - smoothstep(0.18, 0.40, y));
    let shellRim = smoothstep(0.76, 0.96, shellR) * shellMask;
    let domeShade = clamp(1.0 - shellR * shellR * 0.42, 0.45, 1.0);

    let shellWarm = mix(
      ltvec3(ltf16(0.68), ltf16(0.48), ltf16(0.18)),
      ltvec3(ltf16(0.42), ltf16(0.54), ltf16(0.24)),
      variant,
    );
    shellCol = mix(shellWarm, ltvec3(ltf16(0.22), ltf16(0.20), ltf16(0.11)), ltf16(scuteRidge * 0.52));
    shellCol = mix(
      shellCol,
      ltvec3(ltf16(0.80), ltf16(0.68), ltf16(0.38)),
      ltf16(clamp(shellRim * 0.62 + keel * 0.28, 0.0, 0.85)),
    ) * ltf16(domeShade);
  }

  let limbBase = mix(
    ltvec3(ltf16(0.28), ltf16(0.40), ltf16(0.26)),
    ltvec3(ltf16(0.36), ltf16(0.44), ltf16(0.24)),
    variant,
  );
  let limbCol = mix(
    limbBase,
    ltvec3(ltf16(0.62), ltf16(0.66), ltf16(0.42)),
    ltf16(smoothstep(0.55, 0.92, flipperT) * 0.35 + headMask * 0.18),
  );
  let surfaceCol = mix(limbCol, shellCol, ltf16(shellMask));

  // Travelling turquoise water caustics dancing gently across carapace & flippers.
  let depthVis = in.lightInfo.w;
  let cWave1 = sin(x * 11.0 + y * 9.0 + f32(in.causticHdr.x));
  let cWave2 = cos(x * 13.0 - y * 12.0 + f32(in.causticHdr.y));
  let caustic = smoothstep(0.52, 0.96, 0.5 + 0.5 * cWave1 * cWave2);
  let causticCol = ltvec3(ltf16(0.44), ltf16(0.88), ltf16(0.82)) * (ltf16(caustic * 0.26) * depthVis);

  // Shallow turquoise attenuation shifts deeper turtles slightly toward reef cyan.
  let scatter = (ltf16(1.0) - depthVis) * ltf16(0.32);
  let waterTinted = mix(surfaceCol, ltvec3(ltf16(0.10), ltf16(0.42), ltf16(0.46)), scatter) + causticCol;

  let lit = waterTinted * (ltf16(0.62) + ltf16(0.48) * in.lightInfo.z) * ltSafeF16Vec3(params.starRgb.xyz);
  let clampedRgb = clampLagoonTurtlesHdr(vec3<f32>(lit), f32(in.causticHdr.z));
  return vec4<f32>(clampedRgb * alpha, alpha);
}
