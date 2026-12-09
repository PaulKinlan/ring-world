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
  // zw: pre-wrapped linear rain-streak phases in f32 accuracy
  @location(0) uvPhases: vec4<f32>,
  // x: tailCutoff, y: alphaScale, z: maxAlpha, w: reserved
  @location(1) @interpolate(flat) shapeData: vec4<f32>,
  // Forward Mie scattering weight (smoothly interpolated per-vertex to match smoothstep in fs).
  @location(2) mie: cvf16,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cv: CloudVirgaUniforms;
@group(0) @binding(2) var<storage, read> shafts: array<CloudVirgaShaft>;

const CV_TAU: f32 = 6.28318530718;

// Algebraic Henyey-Greenstein forward scatter phase normalized to [0, 1] (zero power calls).
// Fast zero-SFU vectorized degree-5 minimax sine (max error <= 1.5e-4 across R).
fn cvFastSinV2(x: vec2<f32>, invTau: f32) -> vec2<f32> {
  let p = fract(x * invTau + 0.25) - 0.5;
  let w = 1.0 - 4.0 * abs(p);
  let w2 = w * w;
  return w * (1.5706268 - w2 * (0.6432292 - 0.0727102 * w2));
}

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

  // Hoist per-shaft streak constants & wrap base phase in f32 so fs avoids divides & f16 phase loss.
  let phase01 = s.phaseAndSeed.x;
  let streakFreq = s.phaseAndSeed.y;
  let rainIntensity = s.phaseAndSeed.z;
  let fallScroll = cv.params.x * 0.22;
  let invTau = 1.0 / CV_TAU;
  let baseA = fract(phase01 - fallScroll * (1.4 * invTau)) * CV_TAU;
  let baseB = fract(-phase01 * 1.3 - fallScroll * (2.1 * invTau)) * CV_TAU;
  let shearU = u + v * 0.09;
  let phA = shearU * (streakFreq * CV_TAU) - v * 2.2 + baseA;
  let phB = shearU * (streakFreq * (1.87 * CV_TAU)) - v * 3.6 + baseB;

  let tailCutoff = mix(0.68, 0.99, rainIntensity);
  let alphaScale = density * distFade * (0.38 + 0.42 * rainIntensity);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvPhases = vec4<f32>(u, v, phA, phB);
  out.shapeData = vec4<f32>(tailCutoff, alphaScale, cv.params.y, 0.0);
  out.mie = cvf16(mie);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = in.uvPhases.x;
  let v = in.uvPhases.y;

  // Soft symmetric bell-shaped horizontal curtain profile & vertical virga taper (f32 prevents 16-bit smoothstep banding).
  let hEnv = smoothstep(0.0, 0.32, min(u, 1.0 - u));
  let topBlend = smoothstep(0.0, 0.16, v);
  let tailCutoff = in.shapeData.x;
  let tailFade = 1.0 - smoothstep(0.24, tailCutoff, v);
  let vEnv = topBlend * tailFade * (0.35 + 0.65 * tailFade);

  // Multi-harmonic descending rain-streak wisps via zero-SFU vectorized minimax sine (0 motion when animTimeS == 0).
  let sc = cvFastSinV2(in.uvPhases.zw, 1.0 / CV_TAU);
  let stA = cvf16(sc.x);
  let stB = cvf16(sc.y);
  let streakMod =
    cvf16(0.54) +
    cvf16(0.46) * clamp(cvf16(0.52) + cvf16(0.30) * stA + cvf16(0.22) * stB, cvf16(0.0), cvf16(1.0));

  let rawAlpha = cvf16(hEnv * vEnv) * streakMod * cvf16(in.shapeData.y);
  let alpha = min(rawAlpha, cvf16(in.shapeData.z));
  let keep = hEnv > 0.004 && vEnv > 0.004 && alpha > cvf16(0.003);
  let aOut = select(cvf16(0.0), alpha, keep);

  // Silver-gold forward Mie backlight vs cool slate-blue atmospheric shade in f16 (f32 fallback preserves precision).
  let forwardWeight = clamp(
    smoothstep(cvf16(0.18), cvf16(0.72), in.mie) * cvf16(cv.params.z),
    cvf16(0.0),
    cvf16(1.0),
  );
  let baseTint = mix(vec3<cvf16>(cv.shadeColor.rgb), vec3<cvf16>(cv.litColor.rgb), forwardWeight);
  let brightness = mix(cvf16(0.32), cvf16(0.96), cvf16(cv.params.w)) + cvf16(0.55) * forwardWeight;
  let rgb = baseTint * brightness * aOut;

  // Premultiplied alpha output for clean compositing over terrain, sky, and water (branchless 0-alpha no-op avoids discard).
  return vec4<f32>(vec3<f32>(rgb), f32(aOut));
}
