// Rising morning forest-canopy transpiration mist & sunlit woodland vapor wisps
// (`?flags=canopy-mist`, order 318 = PASS_ORDER.clouds + 8).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(6, visible)`), premultiplied alpha blending capped at WCAG-calm
// <= 0.28, depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal', algebraic
// Henyey-Greenstein forward Mie scatter (g = 0.56, zero power calls), zero fragment derivatives,
// strict smoothstep(lo < hi), exact 0-px reducedMotion freeze.

struct CanopyMistUniforms {
  // x: animTimeS (0 under reducedMotion), y: maxAlpha (<= 0.28), z: sunIntensity (0..1), w: ambientIntensity (0..1)
  params: vec4<f32>,
  // xyz: unit sun direction in ring-local coords, w: Mie g parameter (0.56)
  sunDir: vec4<f32>,
  // rgb: warm backlit golden-hour transpiration rim-glow tint, w: reserved
  litColor: vec4<f32>,
  // rgb: cool misty pearl-blue shaded woodland vapor tint, w: reserved
  shadeColor: vec4<f32>,
};

struct CanopyMistWisp {
  // x: ds, y: du, z: baseAltM, w: riseHeightM
  anchorAndRise: vec4<f32>,
  // x: halfWidthM, y: windDriftS, z: windDriftU, w: density
  sizeAndDrift: vec4<f32>,
  // x: phase01, y: curlFreq, zw: reserved
  curlParams: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: horizontal u (0..1), y: vertical v (0 = canopy base -> 1 = rising wisp crest),
  // z: density * distFade, w: mieForward (0..1)
  @location(0) uvDensMie: cmvec4,
  // x: phase01, y: curlFreq, zw: reserved
  @location(1) @interpolate(flat, either) curlInfo: cmvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cm: CanopyMistUniforms;
@group(0) @binding(2) var<storage, read> wisps: array<CanopyMistWisp>;

const CM_TAU: f32 = 6.28318530718;
const CM_HDR_CAP: f32 = 2.4;

fn cmClampHdr(rgb: vec3<f32>) -> vec3<f32> {
  // Metal-3-fast-math-safe ordered-comparison guard: maps NaN/negative -> 0, +Inf -> CM_HDR_CAP,
  // and scales high luminance uniformly to preserve mist hue.
  let ok = (rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20));
  let safeRgb = select(
    select(vec3<f32>(0.0), vec3<f32>(CM_HDR_CAP), rgb > vec3<f32>(1e20)),
    rgb,
    ok,
  );
  let peak = max(safeRgb.x, max(safeRgb.y, safeRgb.z));
  if (peak <= CM_HDR_CAP) {
    return safeRgb;
  }
  return safeRgb * (CM_HDR_CAP / max(peak, 1e-5));
}

// Algebraic Henyey-Greenstein forward scatter phase normalized to [0, 1] (zero power calls).
fn hgCanopyScatter(cosTheta: f32, g: f32) -> f32 {
  let g2 = g * g;
  let denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.08);
  let invD = 1.0 / denom;
  let phase = (1.0 - g2) * invD * sqrt(invD);
  let peak = (1.0 - g2) / max((1.0 - g) * (1.0 - g) * (1.0 - g), 0.04);
  return sqrt(clamp(phase / max(peak, 1.0), 0.0, 1.0));
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let w = wisps[iid];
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

  let dsBase = w.anchorAndRise.x;
  let duBase = w.anchorAndRise.y;
  let baseAlt = w.anchorAndRise.z;
  let riseH = w.anchorAndRise.w;
  let halfW = w.sizeAndDrift.x;
  let driftS = w.sizeAndDrift.y;
  let driftU = w.sizeAndDrift.z;
  let density = w.sizeAndDrift.w;
  let phase01 = w.curlParams.x;

  // Cylindrical upright billboard facing the camera horizontally so vapor wisps never collapse edge-on.
  let horizLen = max(length(vec2<f32>(dsBase, duBase)), 1.0);
  let rightS = -duBase / horizLen;
  let rightU = dsBase / horizLen;

  // Subtle upward spreading & gentle wind curl as morning mist rises above the tree crowns.
  let sway = select(sin(cm.params.x * 0.42 + phase01 * CM_TAU) * 5.0 * v, 0.0, cm.params.x == 0.0);
  let widthScale = 1.0 + v * 0.45;
  let across = (u - 0.5) * 2.0 * halfW * widthScale;
  let driftCurve = v * (0.45 + 0.55 * v);

  let ds = dsBase + rightS * (across + sway) + driftS * driftCurve;
  let du = duBase + rightU * (across + sway) + driftU * driftCurve;
  let altM = baseAlt + v * riseH;

  let camRel = cylinderCamRelPos(ds, du, altM, frame.cameraRing.z, frame.ring.x);
  let viewLen = max(length(camRel), 1.0);
  let viewDir = camRel / viewLen;

  let nearFade = smoothstep(24.0, 95.0, horizLen);
  let farFade = 1.0 - smoothstep(680.0, 1040.0, horizLen);
  let distFade = nearFade * farFade;

  let densVis = density * distFade;
  var out: VOut;
  if (!(densVis > 0.005) || !(densVis <= 1e20)) {
    out.pos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    out.uvDensMie = cmvec4(cmf16(0.0), cmf16(0.0), cmf16(0.0), cmf16(0.0));
    out.curlInfo = cmvec4(cmf16(0.0), cmf16(0.0), cmf16(0.0), cmf16(0.0));
    return out;
  }

  let cosTheta = clamp(dot(viewDir, cm.sunDir.xyz), -1.0, 1.0);
  let mie = hgCanopyScatter(cosTheta, cm.sunDir.w);

  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvDensMie = cmvec4(
    cmf16(u),
    cmf16(v),
    cmf16(clamp(densVis, 0.0, 64.0)),
    cmf16(clamp(mie, 0.0, 1.0)),
  );
  out.curlInfo = cmvec4(
    cmf16(clamp(phase01, 0.0, 1.0)),
    cmf16(clamp(w.curlParams.y, 0.1, 64.0)),
    cmf16(0.0),
    cmf16(0.0),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvDensMie.x);
  let v = f32(in.uvDensMie.y);
  let density = f32(in.uvDensMie.z);
  let mie = f32(in.uvDensMie.w);
  let phase01 = f32(in.curlInfo.x);
  let curlFreq = f32(in.curlInfo.y);

  if (density <= 0.005) {
    return vec4<f32>(0.0);
  }

  // Soft billowing radial + vertical wisp envelope.
  let hEnv = smoothstep(0.0, 0.34, u) * (1.0 - smoothstep(0.66, 1.0, u));
  let vEnv = smoothstep(0.0, 0.22, v) * (1.0 - smoothstep(0.32, 1.0, v));
  let env = hEnv * vEnv * (0.42 + 0.58 * (1.0 - v));
  if (env <= 0.004) {
    return vec4<f32>(0.0);
  }

  // Slowly rising dual-harmonic transpiration vapor tendrils (strictly 0 motion under reducedMotion).
  let riseScroll = cm.params.x * 0.16;
  let wA = sin((u * curlFreq + phase01) * CM_TAU - v * 2.8 - riseScroll * 1.3);
  let wB = cos((u * curlFreq * 1.78 - phase01 * 1.4) * CM_TAU + v * 3.4 - riseScroll * 1.9);
  let wispMod = 0.52 + 0.48 * clamp(0.54 + 0.28 * wA + 0.22 * wB, 0.0, 1.0);

  let rawAlpha = density * env * wispMod * 0.56;
  let alpha = min(rawAlpha, cm.params.y);
  if (alpha <= 0.004) {
    return vec4<f32>(0.0);
  }

  // Warm backlit golden-hour rim-glow vs cool misty pearl-blue shaded woodland vapor.
  let sunGain = clamp(cm.params.z, 0.0, 4.0);
  let ambGain = clamp(cm.params.w, 0.0, 4.0);
  let forwardW = clamp(smoothstep(0.18, 0.72, mie) * sunGain, 0.0, 1.0);
  let shadeOk = (cm.shadeColor.rgb >= vec3<f32>(0.0)) & (cm.shadeColor.rgb <= vec3<f32>(1e20));
  let litOk = (cm.litColor.rgb >= vec3<f32>(0.0)) & (cm.litColor.rgb <= vec3<f32>(1e20));
  let safeShade = select(
    vec3<f32>(0.56, 0.68, 0.86),
    clamp(cm.shadeColor.rgb, vec3<f32>(0.0), vec3<f32>(16.0)),
    shadeOk,
  );
  let safeLit = select(
    vec3<f32>(1.06, 0.88, 0.56),
    clamp(cm.litColor.rgb, vec3<f32>(0.0), vec3<f32>(16.0)),
    litOk,
  );
  let baseTint = mix(safeShade, safeLit, forwardW);
  let brightness = mix(0.32, 0.94, clamp(ambGain, 0.0, 1.0)) + 0.52 * forwardW;
  let cappedRgb = cmClampHdr(baseTint * brightness);
  let safeAlpha = clamp(alpha, 0.0, 1.0);

  return vec4<f32>(cappedRgb * safeAlpha, safeAlpha);
}
