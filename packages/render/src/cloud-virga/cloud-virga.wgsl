// Distant rain-curtain virga & sunlit cloudburst squall shafts (`?flags=cloud-virga`, order 316).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(6, visible)`), premultiplied alpha blending, depthWriteEnabled: false,
// reversed-Z depthCompare: 'greater-equal', algebraic Henyey-Greenstein forward Mie scatter (no power calls),
// zero fragment derivatives, strict smoothstep(lo < hi), WCAG-calm alpha cap (<= 0.34), and exact 0-px reducedMotion freeze.

struct CloudVirgaUniforms {
  // x: animTimeS (0 under reducedMotion), y: maxAlpha (<= 0.34), z: sunIntensity (0..1), w: ambientIntensity (0..1)
  params: vec4<f32>,
  // xyz: unit sun direction in ring-local coords, w: Mie g parameter (0.62)
  sunDir: vec4<f32>,
  // rgb: warm sunlit silver-gold backlit shaft tint, w: reserved
  litColor: vec4<f32>,
  // rgb: cool atmospheric slate-blue shaded rain tint, w: reserved
  shadeColor: vec4<f32>,
};

struct CloudVirgaShaft {
  // x: ds, y: du, z: topAltM (cloud deck base), w: dropHeightM
  anchorAndTop: vec4<f32>,
  // x: halfWidthM, y: slantS, z: slantU, w: density
  widthAndSlant: vec4<f32>,
  // x: phase01, y: streakFreq, z: rainIntensity (0.35..1.0), w: reserved
  phaseAndSeed: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: horizontal u (0..1), y: vertical v (0 = cloud base, 1 = evaporating virga tail),
  // z: density * distanceFade, w: mieForward (0..1)
  @location(0) uvDensMie: cvvec4,
  // x: phase01, y: streakFreq, z: rainIntensity, w: reserved
  @location(1) @interpolate(flat, either) streakInfo: cvvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cv: CloudVirgaUniforms;
@group(0) @binding(2) var<storage, read> shafts: array<CloudVirgaShaft>;

const CV_TAU: f32 = 6.28318530718;
const CV_HDR_CAP: f32 = 2.4;

fn clampCloudVirgaHdr(rgb: vec3<f32>) -> vec3<f32> {
  // Metal-3-fast-math-safe ordered-comparison guard: maps NaN/negative -> 0, +Inf -> CV_HDR_CAP,
  // and scales high luminance uniformly to preserve virga curtain hue.
  let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));
  let safeRgb = select(
    select(vec3<f32>(0.0), vec3<f32>(CV_HDR_CAP), rgb > vec3<f32>(1e20)),
    rgb,
    ok,
  );
  let peak = max(safeRgb.x, max(safeRgb.y, safeRgb.z));
  if (peak <= CV_HDR_CAP) {
    return safeRgb;
  }
  return safeRgb * (CV_HDR_CAP / max(peak, 1e-5));
}

// Algebraic Henyey-Greenstein forward scatter phase normalized to [0, 1] (zero power calls).
fn hgForwardScatter(cosTheta: f32, g: f32) -> f32 {
  let g2 = g * g;
  let denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.08);
  let invD = 1.0 / denom;
  // denom^(-1.5) = invD * sqrt(invD)
  let phase = (1.0 - g2) * invD * sqrt(invD);
  let peak = (1.0 - g2) / max((1.0 - g) * (1.0 - g) * (1.0 - g), 0.04);
  // Broad atmospheric scattering lobe so sunlit horizon curtains glow warm silver-gold while anti-solar stay cool slate.
  let norm = clamp(phase / max(peak, 1.0), 0.0, 1.0);
  return sqrt(norm);
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let s = shafts[iid];
  var u = 0.0;
  var v = 0.0;
  if (vid == 1u) {
    u = 0.0;
    v = 1.0;
  } else if (vid == 2u) {
    u = 1.0;
    v = 0.0;
  } else if (vid == 3u) {
    u = 1.0;
    v = 0.0;
  } else if (vid == 4u) {
    u = 0.0;
    v = 1.0;
  } else if (vid == 5u) {
    u = 1.0;
    v = 1.0;
  }

  let dsBase = s.anchorAndTop.x;
  let duBase = s.anchorAndTop.y;
  let topAlt = s.anchorAndTop.z;
  let dropH = s.anchorAndTop.w;
  let halfW = s.widthAndSlant.x;
  let slantS = s.widthAndSlant.y;
  let slantU = s.widthAndSlant.z;
  let density = s.widthAndSlant.w;

  // Cylindrical vertical-axis billboard facing camera horizontally so rain curtains never flatten edge-on.
  let horizLen = max(length(vec2<f32>(dsBase, duBase)), 1.0);
  let rightS = -duBase / horizLen;
  let rightU = dsBase / horizLen;

  // Slight fanning flare as precipitation curtains descend & evaporate into virga wisps.
  let widthScale = 1.0 + v * 0.24;
  let across = (u - 0.5) * 2.0 * halfW * widthScale;

  // Graceful wind-sheared curve (quadratic wind lag toward evaporating tail).
  let shearFrac = v * (0.65 + 0.35 * v);
  let ds = dsBase + rightS * across + slantS * shearFrac;
  let du = duBase + rightU * across + slantU * shearFrac;
  let altM = max(topAlt - v * dropH, -40.0);

  let camRel = cylinderCamRelPos(ds, du, altM, frame.cameraRing.z, frame.ring.x);
  let viewLen = max(length(camRel), 1.0);
  let viewDir = camRel / viewLen;

  // Soft distance fade near horizon ceiling so shafts dissolve gently instead of popping.
  let nearFade = smoothstep(500.0, 1800.0, horizLen);
  let farFade = 1.0 - smoothstep(10500.0, 14500.0, horizLen);
  let distFade = nearFade * max(farFade, 0.15);

  let densVis = density * distFade;
  var out: VOut;
  if (!(densVis > 0.003) || !(densVis <= 1e20)) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.uvDensMie = cvvec4(cvf16(0.0), cvf16(0.0), cvf16(0.0), cvf16(0.0));
    out.streakInfo = cvvec4(cvf16(0.0), cvf16(0.0), cvf16(0.0), cvf16(0.0));
    return out;
  }

  let cosTheta = clamp(dot(viewDir, cv.sunDir.xyz), -1.0, 1.0);
  let mie = hgForwardScatter(cosTheta, cv.sunDir.w);

  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvDensMie = cvvec4(
    cvf16(u),
    cvf16(v),
    cvf16(clamp(densVis, 0.0, 64.0)),
    cvf16(clamp(mie, 0.0, 1.0)),
  );
  out.streakInfo = cvvec4(
    cvf16(clamp(s.phaseAndSeed.x, 0.0, 1.0)),
    cvf16(clamp(s.phaseAndSeed.y, 0.1, 64.0)),
    cvf16(clamp(s.phaseAndSeed.z, 0.0, 1.0)),
    cvf16(0.0),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvDensMie.x);
  let v = f32(in.uvDensMie.y);
  let density = f32(in.uvDensMie.z);
  let mie = f32(in.uvDensMie.w);
  let phase01 = f32(in.streakInfo.x);
  let streakFreq = f32(in.streakInfo.y);
  let rainIntensity = f32(in.streakInfo.z);

  // Soft bell-shaped horizontal curtain profile so shafts never look like boxy rectangular quads.
  let hEdge = smoothstep(0.0, 0.44, u) * (1.0 - smoothstep(0.56, 1.0, u));
  let hEnv = hEdge * hEdge;
  if (hEnv <= 0.004) {
    return vec4<f32>(0.0);
  }

  // Vertical virga taper: soft entry beneath cloud base (v near 0), graceful evaporation toward tail (v near 1).
  let topBlend = smoothstep(0.0, 0.28, v);
  let tailCutoff = mix(0.68, 0.99, rainIntensity);
  let tailFade = 1.0 - smoothstep(0.24, tailCutoff, v);
  let vEnv = topBlend * tailFade * (0.35 + 0.65 * tailFade);
  if (vEnv <= 0.004) {
    return vec4<f32>(0.0);
  }

  // Multi-harmonic descending rain-streak wisps (0 motion when animTimeS == 0 under reducedMotion).
  let fallScroll = cv.params.x * 0.22;
  let shearU = u + v * 0.09;
  let stA = sin((shearU * streakFreq + phase01) * CV_TAU - v * 2.2 - fallScroll * 1.4);
  let stB = sin((shearU * streakFreq * 1.87 - phase01 * 1.3) * CV_TAU - v * 3.6 - fallScroll * 2.1);
  let streakMod = 0.54 + 0.46 * clamp(0.52 + 0.30 * stA + 0.22 * stB, 0.0, 1.0);

  let rawAlpha = density * hEnv * vEnv * streakMod * (0.38 + 0.42 * rainIntensity);
  let alpha = min(rawAlpha, cv.params.y);
  if (alpha <= 0.003) {
    return vec4<f32>(0.0);
  }

  // Silver-gold forward Mie backlight vs cool slate-blue atmospheric shade.
  let sunGain = clamp(cv.params.z, 0.0, 4.0);
  let ambGain = clamp(cv.params.w, 0.0, 4.0);
  let forwardWeight = clamp(smoothstep(0.18, 0.72, mie) * sunGain, 0.0, 1.0);
  let shadeOk = (cv.shadeColor.rgb >= vec3<f32>(0.0)) & (cv.shadeColor.rgb <= vec3<f32>(1e20));
  let litOk = (cv.litColor.rgb >= vec3<f32>(0.0)) & (cv.litColor.rgb <= vec3<f32>(1e20));
  let safeShade = select(
    vec3<f32>(0.44, 0.56, 0.78),
    clamp(cv.shadeColor.rgb, vec3<f32>(0.0), vec3<f32>(16.0)),
    shadeOk,
  );
  let safeLit = select(
    vec3<f32>(1.06, 0.88, 0.58),
    clamp(cv.litColor.rgb, vec3<f32>(0.0), vec3<f32>(16.0)),
    litOk,
  );
  let baseTint = mix(safeShade, safeLit, forwardWeight);
  let nightVisibility = clamp(ambGain * 1.15 + forwardWeight * 0.95, 0.0, 1.0);
  let brightness = mix(0.02, 0.86, clamp(ambGain, 0.0, 1.0)) + 0.50 * forwardWeight;
  let cappedRgb = clampCloudVirgaHdr(baseTint * brightness);
  let safeAlpha = clamp(alpha * nightVisibility, 0.0, 1.0);

  // Premultiplied alpha output for clean compositing over terrain, sky, and water.
  return vec4<f32>(cappedRgb * safeAlpha, safeAlpha);
}
