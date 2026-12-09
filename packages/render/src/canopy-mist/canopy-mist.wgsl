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
  // zw: pre-wrapped linear wisp curl phases in f32 accuracy
  @location(0) uvPhases: vec4<f32>,
  // x: alphaScale, y: density * distFade, z: maxAlpha, w: reserved
  @location(1) @interpolate(flat) shapeData: vec4<f32>,
  // Forward Mie scattering weight (smoothly interpolated per-vertex).
  @location(2) mie: cmf16,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cm: CanopyMistUniforms;
@group(0) @binding(2) var<storage, read> wisps: array<CanopyMistWisp>;

const CM_TAU: f32 = 6.28318530718;

// Algebraic Henyey-Greenstein forward scatter phase normalized to [0, 1] (zero power calls).
// Fast zero-SFU vectorized degree-5 minimax sine (max error <= 1.5e-4 across R).
fn cmFastSinV2(x: vec2<f32>, invTau: f32) -> vec2<f32> {
  let p = fract(x * invTau + 0.25) - 0.5;
  let w = 1.0 - 4.0 * abs(p);
  let w2 = w * w;
  return w * (1.5706268 - w2 * (0.6432292 - 0.0727102 * w2));
}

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

  let cosTheta = clamp(dot(viewDir, cm.sunDir.xyz), -1.0, 1.0);
  let mie = hgCanopyScatter(cosTheta, cm.sunDir.w);

  // Hoist wisp curl phase offsets (convert cos -> sin via +0.25 turn) in f32.
  let curlFreq = w.curlParams.y;
  let riseScroll = cm.params.x * 0.16;
  let invTau = 1.0 / CM_TAU;
  let baseA = fract(phase01 - riseScroll * (1.3 * invTau)) * CM_TAU;
  let baseB = fract(-phase01 * 1.4 - riseScroll * (1.9 * invTau) + 0.25) * CM_TAU;
  let phA = u * (curlFreq * CM_TAU) - v * 2.8 + baseA;
  let phB = u * (curlFreq * (1.78 * CM_TAU)) + v * 3.4 + baseB;
  let dens = density * distFade;
  let alphaScale = dens * 0.56;

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvPhases = vec4<f32>(u, v, phA, phB);
  out.shapeData = vec4<f32>(alphaScale, dens, cm.params.y, 0.0);
  out.mie = cmf16(mie);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = in.uvPhases.x;
  let v = in.uvPhases.y;

  // Soft billowing radial + vertical wisp envelope (f32 avoids f16 contour stepping).
  let hEnv = smoothstep(0.0, 0.34, min(u, 1.0 - u));
  let vEnv = smoothstep(0.0, 0.22, v) * (1.0 - smoothstep(0.32, 1.0, v));
  let env = hEnv * vEnv * (0.42 + 0.58 * (1.0 - v));

  // Slowly rising dual-harmonic transpiration vapor tendrils via vectorized minimax sine (0 motion under reducedMotion).
  let sc = cmFastSinV2(in.uvPhases.zw, 1.0 / CM_TAU);
  let wA = cmf16(sc.x);
  let wB = cmf16(sc.y);
  let wispMod =
    cmf16(0.52) +
    cmf16(0.48) * clamp(cmf16(0.54) + cmf16(0.28) * wA + cmf16(0.22) * wB, cmf16(0.0), cmf16(1.0));

  let rawAlpha = cmf16(in.shapeData.x * env) * wispMod;
  let alpha = min(rawAlpha, cmf16(in.shapeData.z));
  let keep = in.shapeData.y > 0.005 && env > 0.004 && alpha > cmf16(0.004);
  let aOut = select(cmf16(0.0), alpha, keep);

  // Warm backlit golden-hour rim-glow vs cool misty pearl-blue shaded woodland vapor in f16.
  let forwardW = clamp(
    smoothstep(cmf16(0.18), cmf16(0.72), in.mie) * cmf16(cm.params.z),
    cmf16(0.0),
    cmf16(1.0),
  );
  let baseTint = mix(vec3<cmf16>(cm.shadeColor.rgb), vec3<cmf16>(cm.litColor.rgb), forwardW);
  let brightness = mix(cmf16(0.32), cmf16(0.94), cmf16(cm.params.w)) + cmf16(0.52) * forwardW;
  let rgb = baseTint * brightness * aOut;

  return vec4<f32>(vec3<f32>(rgb), f32(aOut));
}
