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
  @location(1) @interpolate(flat) streakInfo: cvvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cv: CloudVirgaUniforms;
@group(0) @binding(2) var<storage, read> shafts: array<CloudVirgaShaft>;

const CV_TAU: f32 = 6.28318530718;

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

  let cosTheta = clamp(dot(viewDir, cv.sunDir.xyz), -1.0, 1.0);
  let mie = hgForwardScatter(cosTheta, cv.sunDir.w);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvDensMie = cvvec4(cvf16(u), cvf16(v), cvf16(density * distFade), cvf16(mie));
  out.streakInfo = cvvec4(
    cvf16(s.phaseAndSeed.x),
    cvf16(s.phaseAndSeed.y),
    cvf16(s.phaseAndSeed.z),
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

  // Soft bell-shaped horizontal curtain profile.
  let hEnv = smoothstep(0.0, 0.32, u) * (1.0 - smoothstep(0.68, 1.0, u));
  if (hEnv <= 0.004) {
    discard;
  }

  // Vertical virga taper: soft entry beneath cloud base (v near 0), graceful evaporation toward tail (v near 1).
  let topBlend = smoothstep(0.0, 0.16, v);
  let tailCutoff = mix(0.68, 0.99, rainIntensity);
  let tailFade = 1.0 - smoothstep(0.24, tailCutoff, v);
  let vEnv = topBlend * tailFade * (0.35 + 0.65 * tailFade);
  if (vEnv <= 0.004) {
    discard;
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
    discard;
  }

  // Silver-gold forward Mie backlight vs cool slate-blue atmospheric shade.
  let sunGain = cv.params.z;
  let ambGain = cv.params.w;
  let forwardWeight = clamp(smoothstep(0.18, 0.72, mie) * sunGain, 0.0, 1.0);
  let baseTint = mix(cv.shadeColor.rgb, cv.litColor.rgb, forwardWeight);
  let brightness = mix(0.32, 0.96, ambGain) + 0.55 * forwardWeight;
  let rgb = baseTint * brightness;

  // Premultiplied alpha output for clean compositing over terrain, sky, and water.
  return vec4<f32>(rgb * alpha, alpha);
}
