// Niven Ringworld overhead arch specular glints & distant rim-sea sun-bridge reflections
// (`?flags=solar-transits`, order 373).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(72, visible)` = 12 curved arc segments x 6 verts),
// premultiplied alpha blending, depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal',
// strict f32 trig evaluation in VS -> bounded [0, 1] / [-1, 1] scalars into FS,
// zero unsupported math calls or screen derivatives in FS, smoothstep(lo < hi), WCAG-calm alpha cap.

struct SolarTransitsUniforms {
  // x: animTimeS (0 under reducedMotion, wrapped mod 4096), y: maxAlpha (<= 0.34),
  // z: twilightWeight (0..1), w: brightness (0..1)
  params: vec4<f32>,
  // rgb: daytime golden-white solar sun-bridge specular highlight, w: sunGain (0..1)
  dayGoldColor: vec4<f32>,
  // rgb: cool aquamarine/silver rim-sea caustic shimmer tint, w: oceanBias (0..1)
  rimSeaColor: vec4<f32>,
  // rgb: twilight warm copper-amber arch transit highlight, w: sunElevSin (-1..1)
  twilightColor: vec4<f32>,
  // rgb: night silver-blue archlight edge shimmer, w: archBrightnessDial
  nightColor: vec4<f32>,
};

struct SolarTransitInstance {
  // x: centerDs, y: centerDu, z: altM, w: ribbonLenM
  centerAndLen: vec4<f32>,
  // x: dirS, y: dirU, z: halfWidthM, w: thetaRad
  dirAndWidth: vec4<f32>,
  // x: phase01, y: rippleFreq, z: rimSeaBias, w: density
  waveParams: vec4<f32>,
  // x: arcDistM, y: yawJitter, z: lane, w: reserved
  extra: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: longitudinal t (0..1), y: lateral v (-1..+1),
  // z: shimmerWave (bounded 0..1), w: causticWave (bounded 0..1)
  @location(0) waveAndUv: st_vec4,
  // x: density * edgeWeight (0..1), y: rimSeaBias (0..1), z: transitGain (0..1), w: archHeightFade (0..1)
  @location(1) @interpolate(flat) glintWeights: st_vec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> st: SolarTransitsUniforms;
@group(0) @binding(2) var<storage, read> glints: array<SolarTransitInstance>;

const ST_TAU: f32 = 6.28318530718;
const ST_SEGMENTS: u32 = 12u;
const ST_INV_SEGMENTS: f32 = 1.0 / 12.0;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let g = glints[iid];
  let seg = min(vid / 6u, ST_SEGMENTS - 1u);
  let corner = vid - seg * 6u;

  var tStep = 0.0;
  var acrossSign = -1.0;
  if (corner == 1u) {
    tStep = 0.0;
    acrossSign = 1.0;
  } else if (corner == 2u) {
    tStep = 1.0;
    acrossSign = -1.0;
  } else if (corner == 3u) {
    tStep = 1.0;
    acrossSign = -1.0;
  } else if (corner == 4u) {
    tStep = 0.0;
    acrossSign = 1.0;
  } else if (corner == 5u) {
    tStep = 1.0;
    acrossSign = 1.0;
  }

  let t = (f32(seg) + tStep) * ST_INV_SEGMENTS;
  let centeredT = t - 0.5;
  let dirS = g.dirAndWidth.x;
  let dirU = g.dirAndWidth.y;
  let perpS = -dirU;
  let perpU = dirS;

  let ribbonLenM = g.centerAndLen.w;
  let halfWidthM = g.dirAndWidth.z;
  let thetaRad = g.dirAndWidth.w;
  let phase01 = g.waveParams.x;
  let rippleFreq = g.waveParams.y;
  let rimSeaBias = g.waveParams.z;
  let density = g.waveParams.w;
  let animTimeS = st.params.x;

  // Spindle profile narrows softly at nose and tail, bulging along mid sun-bridge.
  let endPinch = max(0.08, 1.0 - 3.6 * centeredT * centeredT);
  let sway = sin((t * 1.5 + phase01) * ST_TAU + animTimeS * 0.14) * (halfWidthM * 0.18);
  let widthHere = halfWidthM * endPinch;

  let alongOffset = centeredT * ribbonLenM;
  let ds = g.centerAndLen.x + dirS * alongOffset + perpS * (acrossSign * widthHere + sway);
  let du = g.centerAndLen.y + dirU * alongOffset + perpU * (acrossSign * widthHere + sway);

  // Inner-cylinder vertex placement bends every 12-segment strip smoothly along Ringworld R.
  let worldRelPos = cylinderCamRelPos(ds, du, g.centerAndLen.z, frame.cameraRing.z, frame.ring.x);

  // Evaluate all wave/transit phase trig strictly in f32 here in @vertex and pass [0, 1] scalars.
  let travelPhase = animTimeS * 0.52 + phase01 * ST_TAU;
  let shimmerRaw = 0.5 + 0.5 * sin(t * ST_TAU * rippleFreq - travelPhase + acrossSign * 0.65);
  let causticRaw = 0.5 + 0.5 * cos(t * ST_TAU * (rippleFreq + 0.9) + travelPhase * 0.72);
  let transitSweep = 0.5 + 0.5 * sin(thetaRad * 3.1 - animTimeS * 0.08 + phase01 * 4.2);

  // Emphasize glints facing the solar arch reflection zone smoothly without hard cutoffs.
  let archFade = smoothstep(0.04, 0.22, thetaRad) * (1.0 - smoothstep(1.95, 2.75, thetaRad));
  let transitGain = clamp(0.45 + 0.55 * transitSweep, 0.2, 1.0);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(worldRelPos, 1.0);
  out.waveAndUv = st_vec4(
    st_f16(t),
    st_f16(acrossSign),
    st_f16(clamp(shimmerRaw, 0.0, 1.0)),
    st_f16(clamp(causticRaw, 0.0, 1.0)),
  );
  out.glintWeights = st_vec4(
    st_f16(clamp(density, 0.0, 1.0)),
    st_f16(clamp(rimSeaBias, 0.0, 1.0)),
    st_f16(transitGain),
    st_f16(clamp(archFade, 0.12, 1.0)),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let t = clamp(f32(in.waveAndUv.x), 0.0, 1.0);
  let v = abs(f32(in.waveAndUv.y));
  let shimmer = clamp(f32(in.waveAndUv.z), 0.0, 1.0);
  let caustic = clamp(f32(in.waveAndUv.w), 0.0, 1.0);

  let density = clamp(f32(in.glintWeights.x), 0.0, 1.0);
  let rimSeaBias = clamp(f32(in.glintWeights.y), 0.0, 1.0);
  let transitGain = clamp(f32(in.glintWeights.z), 0.0, 1.0);
  let archFade = clamp(f32(in.glintWeights.w), 0.0, 1.0);

  // Soft Gaussian-like core + gentler rim-sea caustic skirt without derivatives or exponential curves.
  let coreInv = clamp(1.0 - v, 0.0, 1.0);
  let softProfile = smoothstep(0.0, 0.96, coreInv);
  let coreSpine = softProfile * softProfile * softProfile;
  let seaHalo = smoothstep(0.0, 0.78, coreInv);

  let alongFade = smoothstep(0.0, 0.2, t) * smoothstep(0.0, 0.22, 1.0 - t);

  // Sparkling caustic breaks along the sun-bridge highlight while keeping horizon haze clean.
  let sparkle = 0.58 + 0.42 * (shimmer * 0.65 + caustic * 0.35);
  let causticMask = clamp(seaHalo * (0.48 + 0.52 * sparkle) + coreSpine * 0.65, 0.0, 1.0);

  let rawAlpha =
    causticMask * alongFade * density * transitGain * archFade * st.params.w * st.params.y;
  let alpha = clamp(rawAlpha, 0.0, st.params.y);
  if (alpha <= 0.001) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }

  // Blend golden solar sun-bridge specular core with aquamarine/silver rim-sea reflection edge.
  let seaBlend = clamp(rimSeaBias * st.rimSeaColor.w * (1.0 - coreSpine * 0.6), 0.0, 0.88);
  let dayTint = mix(st.dayGoldColor.rgb, st.rimSeaColor.rgb, seaBlend);
  let sunLitRgb = mix(dayTint, st.twilightColor.rgb, clamp(st.params.z, 0.0, 1.0));
  let finalRgb = mix(st.nightColor.rgb, sunLitRgb, clamp(st.dayGoldColor.w, 0.0, 1.0));

  // Crisp brighter filament core over soft translucent rim-sea shimmer halo.
  let coreHighlight = 1.0 + 0.45 * coreSpine * shimmer * st.dayGoldColor.w;
  let litRgb = finalRgb * coreHighlight * clamp(st.nightColor.w, 0.5, 1.8);
  return vec4<f32>(litRgb * alpha, alpha);
}
