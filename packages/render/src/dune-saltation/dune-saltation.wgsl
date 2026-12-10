// Wind-Blown Golden Desert Dune-Crest Sand Saltation & Ridge Streamers (`?flags=dune-saltation`,
// order 370 = PASS_ORDER.clouds + 60).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw (`draw(6, visible)`), premultiplied alpha (`one`, `one-minus-src-alpha`),
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, exact `cylinderCamRelPos`,
// left-handed Arcward billboard thickening, algebraic Henyey-Greenstein backlit golden Mie glow
// (zero power calls, zero fragment derivatives, strict smoothstep(lo < hi)), WCAG-calm HDR cap
// (`<= 0.34`), and exact 0-px `reducedMotion` freeze.

struct DuneSaltationUniforms {
  // x: animTimeS (frozen constant under reducedMotion), y: hdrCap (<= 0.34), z: sunGain, w: skyGain
  params: vec4<f32>,
  // xyz: unit sun direction in ring-local coords, w: Mie g (0.58)
  sunDir: vec4<f32>,
  // rgb: warm sunlit golden-amber saltation sheen, w: reserved
  litColor: vec4<f32>,
  // rgb: warm desert-ochre sandstone shaded veil tint, w: reserved
  shadeColor: vec4<f32>,
};

struct DuneSaltationStreamer {
  // x: ds, y: du, z: baseH (crestH + 0.5..2.0 m), w: lengthM (18..56 m)
  anchorAndLen: vec4<f32>,
  // x: windS, y: windU, z: heightM (skimming <= 14 m AGL), w: density * distFade
  windAndShape: vec4<f32>,
  // x: phase01, y: speedScale, z: warmth, w: distFade
  phaseAndMeta: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: u (0 = crest lip -> 1 = leeward tail), y: v (0 = lower saltation carpet -> 1 = lofted top veil),
  // z: densityFade, w: mieForward (0..1)
  @location(0) uvDensMie: dsvec4,
  // Wrapped per-instance turn phases computed cleanly in VS + flat warmth.
  @location(1) @interpolate(flat) waveTurns: vec4<f32>,
  @location(2) @interpolate(flat) warmth: dsf16,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> dsU: DuneSaltationUniforms;
@group(0) @binding(2) var<storage, read> streamers: array<DuneSaltationStreamer>;

const DS_INV_TAU: f32 = 0.15915494309189535;

// Quintic minimax sine helper over turns (1.0 turn = 2*pi rad), max err 1.08e-4.
fn dsSin4Turns(x: vec4<f32>) -> vec4<f32> {
  let u = vec4<f32>(1.0) - 4.0 * abs(fract(x + 0.25) - 0.5);
  let u2 = u * u;
  return u * (vec4<f32>(1.5705) + u2 * (vec4<f32>(-0.6425) + u2 * 0.072));
}

// Algebraic Henyey-Greenstein forward Mie phase normalized to [0, 1] (zero power calls).
fn duneHgPhase(cosTheta: f32, g: f32) -> f32 {
  let g2 = g * g;
  let denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.08);
  let invD = 1.0 / denom;
  let phase = (1.0 - g2) * invD * sqrt(invD);
  let peak = (1.0 - g2) / max((1.0 - g) * (1.0 - g) * (1.0 - g), 0.04);
  let norm = clamp(phase / max(peak, 1.0), 0.0, 1.0);
  return sqrt(norm);
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let st = streamers[iid];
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

  let ds0 = st.anchorAndLen.x;
  let du0 = st.anchorAndLen.y;
  let baseH = st.anchorAndLen.z;
  let lenM = st.anchorAndLen.w;

  let windS = st.windAndShape.x;
  let windU = st.windAndShape.y;
  let heightM = st.windAndShape.z;
  let densFade = st.windAndShape.w;

  // Left-handed Arcward horizontal camera-facing thickening so ribbons stay lush even when viewed upwind/downwind.
  let horizLen = max(length(vec2<f32>(ds0, du0)), 1.0);
  let camRightS = -du0 / horizLen;
  let camRightU = ds0 / horizLen;
  // Blend wind-aligned sweep with slight lateral camera-facing spread for full 360-degree visibility.
  let viewAlign = abs((ds0 * windS + du0 * windU) / horizLen);
  let lateralSpread = (u - 0.5) * lenM * 0.42 * viewAlign;

  let ds = ds0 + windS * (u * lenM) + camRightS * lateralSpread;
  let du = du0 + windU * (u * lenM) + camRightU * lateralSpread;

  // Low-lying dune-crest arc: rises subtly off the lip then settles leeward across the slip face.
  let leeLift = sin(u * 3.14159265) * heightM * 0.22 - u * u * heightM * 0.16;
  let heightEnvelope = mix(0.65, 1.12, smoothstep(0.0, 0.55, u));
  let altM = baseH + leeLift + v * heightM * heightEnvelope;

  let camRel = cylinderCamRelPos(ds, du, altM, frame.cameraRing.z, frame.ring.x);
  let viewLen = max(length(camRel), 1.0);
  let viewDir = camRel / viewLen;

  let cosTheta = clamp(dot(viewDir, dsU.sunDir.xyz), -1.0, 1.0);
  let mie = duneHgPhase(cosTheta, dsU.sunDir.w);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.uvDensMie = dsvec4(dsf16(u), dsf16(v), dsf16(densFade), dsf16(mie));
  let phase01 = st.phaseAndMeta.x;
  let drift = dsU.params.x * st.phaseAndMeta.y * 0.48;
  out.waveTurns = vec4<f32>(
    fract(phase01 - drift),
    fract(-phase01 * 1.7 - drift * 1.42),
    fract(phase01 * 2.3 - drift * 0.35),
    fract(phase01 * 5.0 - drift * 2.1),
  );
  out.warmth = dsf16(st.phaseAndMeta.z);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = f32(in.uvDensMie.x);
  let v = f32(in.uvDensMie.y);
  let densFade = f32(in.uvDensMie.z);
  let mie = f32(in.uvDensMie.w);
  let warmth = f32(in.warmth);

  if (densFade <= 0.003) {
    return vec4<f32>(0.0);
  }

  // Soft downwind streamer envelope: crisp pickup right off the dune crest (u ~ 0.12), tapering gently leeward.
  let uEnv = smoothstep(0.0, 0.16, u) * (1.0 - smoothstep(0.42, 1.0, u));
  if (uEnv <= 0.004) {
    return vec4<f32>(0.0);
  }

  // Vertical saltation density profile: densest near the dune carpet (low v), thinning cleanly toward lofted top veil.
  let vTop = 1.0 - smoothstep(0.28, 1.0, v);
  let vEnv = smoothstep(0.0, 0.14, v) * vTop * (0.45 + 0.55 * vTop);
  if (vEnv <= 0.004) {
    return vec4<f32>(0.0);
  }

  let maxBaseAlpha = densFade * uEnv * vEnv * 0.78;
  if (maxBaseAlpha <= 0.003) {
    return vec4<f32>(0.0);
  }

  // Algebraic wind-blown sand-grain streaks & gusty saltation ribbons (0 motion when animTimeS frozen).
  let shearV = v - u * 0.24;
  let waves = dsSin4Turns(
    in.waveTurns + vec4<f32>(
      u * 3.6 + shearV * (5.2 * DS_INV_TAU),
      u * 6.8 - shearV * (8.6 * DS_INV_TAU),
      u * 1.35,
      u * 14.0 + v * 9.0,
    ),
  );
  let gust = 0.58 + 0.42 * waves.z;
  let ribbonMod = clamp(0.50 + 0.28 * waves.x + 0.22 * waves.y, 0.0, 1.0) * gust;

  // Fine sunlit airborne sand-grain sparkle shimmer along the crest sheet.
  let grainShimmer = 0.78 + 0.22 * waves.w;

  let alpha = min(maxBaseAlpha * (0.42 + 0.58 * ribbonMod) * grainShimmer, dsU.params.y);
  if (alpha <= 0.003) {
    return vec4<f32>(0.0);
  }

  // Backlit golden-amber Mie forward scatter vs warm desert-ochre shaded sand.
  let forwardWeight = clamp(smoothstep(0.14, 0.72, mie) * dsU.params.z, 0.0, 1.0);
  let shadeC = dsvec3(dsf16(dsU.shadeColor.r), dsf16(dsU.shadeColor.g), dsf16(dsU.shadeColor.b));
  let litC = dsvec3(dsf16(dsU.litColor.r), dsf16(dsU.litColor.g), dsf16(dsU.litColor.b));
  let baseSand = mix(shadeC, litC, dsf16(clamp(0.32 + 0.48 * warmth + 0.45 * forwardWeight, 0.0, 1.0)));
  let litBoost = dsf16(mix(0.34, 0.96, dsU.params.w) + 0.52 * forwardWeight);
  let hdrCap = dsf16(dsU.params.y);
  let alphaH = dsf16(alpha);

  // Premultiplied alpha clamped <= hdrCap (0.34) for WCAG-calm golden translucency.
  let premul = min(min(baseSand * litBoost, dsvec3(hdrCap / max(alphaH, dsf16(0.05)))) * alphaH, dsvec3(hdrCap));
  return vec4<f32>(f32(premul.x), f32(premul.y), f32(premul.z), alpha);
}
