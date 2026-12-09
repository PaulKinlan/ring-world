// No Man's Sky high-altitude supersonic jetstream slipstream ribbons & boost-draft tubes
// (`?flags=slipstream-tunnels`, order 416).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(168, visible)` = 2 braided rails x 14 segments x 6 verts),
// premultiplied alpha blending, depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal',
// strict f32 trig evaluation in VS -> bounded [0, 1] / [-1, 1] scalars into FS,
// zero unsupported math or screen derivatives anywhere, smoothstep(lo < hi), WCAG-calm alpha cap.

struct SlipstreamTunnelsUniforms {
  // x: animTimeS (0 under reducedMotion, wrapped mod 4096), y: maxAlpha (<= 0.32),
  // z: twilightWeight (0..1), w: brightness (0..1)
  params: vec4<f32>,
  // rgb: crisp cyan-aqua daytime jetstream wake tint, w: sunGain (0..1)
  dayColor: vec4<f32>,
  // rgb: twilight gold-violet supersonic shock highlight, w: archBrightnessDial
  twilightColor: vec4<f32>,
  // rgb: night calm bioluminescent indigo-teal tracer glow, w: densityGain (0..1)
  nightColor: vec4<f32>,
};

struct SlipstreamInstance {
  // x: entryDs, y: entryDu, z: altM, w: streamLenM
  originAndAlt: vec4<f32>,
  // x: dirS, y: dirU, z: tubeRadiusM, w: ribbonWidthM
  dirAndTube: vec4<f32>,
  // x: curveAmpM, y: twistTurns, z: phase01, w: density
  curveAndTwist: vec4<f32>,
  // x: climbM, y: pulseFreq, z: planarDist, w: reserved
  extra: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: longitudinal t (0..1), y: across-ribbon v (-1..+1),
  // z: pulseWave (bounded 0..1), w: shearWave (bounded 0..1)
  @location(0) waveAndUv: sl_vec4,
  // x: density (0..1), y: railSign (-1 or +1), z: machCore (0..1), w: reserved
  @location(1) @interpolate(flat) streamMeta: sl_vec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> sl: SlipstreamTunnelsUniforms;
@group(0) @binding(2) var<storage, read> streams: array<SlipstreamInstance>;

const SL_TAU: f32 = 6.28318530718;
const SL_SEGMENTS: u32 = 14u;
const SL_VERTS_PER_RIBBON: u32 = 84u;
const SL_INV_SEGMENTS: f32 = 1.0 / 14.0;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let st = streams[iid];
  let ribbonIdx = min(vid / SL_VERTS_PER_RIBBON, 1u);
  let railSign = select(-1.0, 1.0, ribbonIdx == 1u);
  let localVid = vid - ribbonIdx * SL_VERTS_PER_RIBBON;
  let seg = min(localVid / 6u, SL_SEGMENTS - 1u);
  let corner = localVid - seg * 6u;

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

  let t = (f32(seg) + tStep) * SL_INV_SEGMENTS;
  let dirS = st.dirAndTube.x;
  let dirU = st.dirAndTube.y;
  let perpS = -dirU;
  let perpU = dirS;

  let streamLen = st.originAndAlt.w;
  let tubeRadius = st.dirAndTube.z;
  let ribbonW = st.dirAndTube.w;
  let curveAmp = st.curveAndTwist.x;
  let twistTurns = st.curveAndTwist.y;
  let phase01 = st.curveAndTwist.z;
  let density = st.curveAndTwist.w;
  let climbM = st.extra.x;
  let pulseFreq = st.extra.y;
  let animTimeS = sl.params.x;

  // Compute all helical twist & supersonic pulse phases strictly in f32 in @vertex.
  let alongDist = t * streamLen;
  let bankOffset = t * t * curveAmp;
  let helixPhase = (t * twistTurns + phase01) * SL_TAU + animTimeS * 1.15;
  let twistCos = cos(helixPhase);
  let twistSin = sin(helixPhase);
  let radialLat = twistCos * (tubeRadius * railSign);
  let radialVert = twistSin * (tubeRadius * 0.65 * railSign);

  // Subtle ribbon taper at nose and wake dissipation along tail, tilting ribbon plane cleanly around the helix.
  let envelope = smoothstep(0.0, 0.14, t) * (1.0 - 0.55 * t);
  let halfRibbonW = ribbonW * max(0.32, envelope);
  let ribbonLat = (0.72 + 0.28 * twistCos) * acrossSign * halfRibbonW;
  let ribbonVert = (0.55 * twistSin + 0.45 * railSign) * acrossSign * halfRibbonW * 0.72;

  let ds = st.originAndAlt.x + dirS * alongDist + perpS * (bankOffset + radialLat + ribbonLat);
  let du = st.originAndAlt.y + dirU * alongDist + perpU * (bankOffset + radialLat + ribbonLat);
  let h = st.originAndAlt.z + climbM * t + radialVert + ribbonVert;

  let worldRelPos = cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x);

  // High-speed supersonic shockwave pulses racing down the slipstream tube.
  let pulseRaw = 0.5 + 0.5 * sin(t * SL_TAU * pulseFreq - animTimeS * 3.4 + phase01 * SL_TAU);
  let shearRaw = 0.5 + 0.5 * cos(t * SL_TAU * (pulseFreq * 0.5 + 1.0) - animTimeS * 1.85);
  let machCore = smoothstep(0.05, 0.28, t) * (1.0 - smoothstep(0.7, 1.0, t));

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(worldRelPos, 1.0);
  out.waveAndUv = sl_vec4(
    sl_f16(t),
    sl_f16(acrossSign),
    sl_f16(clamp(pulseRaw, 0.0, 1.0)),
    sl_f16(clamp(shearRaw, 0.0, 1.0)),
  );
  out.streamMeta = sl_vec4(
    sl_f16(clamp(density, 0.0, 1.0)),
    sl_f16(railSign),
    sl_f16(clamp(machCore, 0.0, 1.0)),
    sl_f16(1.0),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let t = clamp(f32(in.waveAndUv.x), 0.0, 1.0);
  let v = abs(f32(in.waveAndUv.y));
  let pulseWave = clamp(f32(in.waveAndUv.z), 0.0, 1.0);
  let shearWave = clamp(f32(in.waveAndUv.w), 0.0, 1.0);

  let density = clamp(f32(in.streamMeta.x), 0.0, 1.0);
  let machCore = clamp(f32(in.streamMeta.z), 0.0, 1.0);

  // Sleek aerodynamic profile: luminous filament center + soft Mach vapor fringe.
  let acrossInv = clamp(1.0 - v, 0.0, 1.0);
  let coreProfile = smoothstep(0.0, 0.94, acrossInv);
  let coreFilament = coreProfile * coreProfile;
  let outerMist = smoothstep(0.0, 0.72, acrossInv);

  let alongFade = smoothstep(0.0, 0.14, t) * smoothstep(0.0, 0.24, 1.0 - t);

  // Directional speed chevron modulation racing along the boost-draft tube.
  let pulseBand = 0.52 + 0.48 * pulseWave * (0.65 + 0.35 * shearWave);
  let mask = clamp(outerMist * 0.52 + coreFilament * pulseBand * (0.6 + 0.4 * machCore), 0.0, 1.0);

  let rawAlpha = mask * alongFade * density * sl.nightColor.w * sl.params.w * sl.params.y;
  let alpha = clamp(rawAlpha, 0.0, sl.params.y);
  if (alpha <= 0.001) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }

  let dayOrTwilight = mix(sl.dayColor.rgb, sl.twilightColor.rgb, clamp(sl.params.z, 0.0, 1.0));
  let baseTint = mix(sl.nightColor.rgb, dayOrTwilight, clamp(sl.dayColor.w, 0.0, 1.0));
  let highlightBoost = 1.0 + 0.38 * coreFilament * pulseWave * clamp(sl.twilightColor.w, 0.5, 1.8);
  let litRgb = baseTint * highlightBoost;
  return vec4<f32>(litRgb * alpha, alpha);
}
