// No Man's Sky / Ringworld Pulsed Orbital Jump-Corridor Beacon Gates
// (`?flags=warp-gates`, order 391).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(72, visible)`: 6 hexagonal outer frame segments + 6 inner wedges),
// premultiplied alpha blending, depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal',
// strict f32 trig evaluation in VS -> bounded [0, 1] / [-1, +1] scalars into FS,
// zero unsupported math, zero screen derivatives, zero barriers, smoothstep(lo < hi).

struct WarpGatesUniforms {
  // x: animTimeS (0 under reducedMotion, wrapped mod 4096), y: maxAlpha (<= 0.38),
  // z: twilightWeight (0..1), w: brightness (0..1)
  params: vec4<f32>,
  // rgb: luminous cyan outer energy gate ring, w: sunGain (0..1)
  cyanColor: vec4<f32>,
  // rgb: electric violet inner warp aperture resonance tint, w: archBrightnessDial
  violetColor: vec4<f32>,
  // rgb: warm amber docking pylon node highlight, w: reserved
  nodeAccentColor: vec4<f32>,
};

struct WarpGateInstance {
  // x: ds, y: du, z: altM, w: outerRadiusM
  centerAndRad: vec4<f32>,
  // x: dirS, y: dirU, z: tiltH, w: frameWidthM
  axisAndWidth: vec4<f32>,
  // x: rollAngle, y: phase01, z: portalTone, w: density
  pulseParams: vec4<f32>,
  // x: planarDist, y: cellIdxS, z: iu, w: reserved
  extra: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // x: along edge or wedge param u (0..1), y: radial profile v (0..1),
  // z: pulseWave (bounded 0..1), w: resonanceWave (bounded 0..1)
  @location(0) uvAndPulse: wg_vec4,
  // x: isFrame (1 = outer hex bar, 0 = inner energy aperture), y: portalTone (0..1),
  // z: density (0..1), w: nodeGlow (0..1)
  @location(1) @interpolate(flat) gateMeta: wg_vec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> wg: WarpGatesUniforms;
@group(0) @binding(2) var<storage, read> gates: array<WarpGateInstance>;

const WG_TAU: f32 = 6.28318530718;
const WG_HEX_SIDES: u32 = 6u;
const WG_FRAME_VERTS: u32 = 36u;
const WG_INV_HEX: f32 = 1.0 / 6.0;

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let gt = gates[iid];
  let isFrame = select(0.0, 1.0, vid < WG_FRAME_VERTS);
  let localVid = select(vid - WG_FRAME_VERTS, vid, vid < WG_FRAME_VERTS);
  let side = min(localVid / 6u, WG_HEX_SIDES - 1u);
  let corner = localVid - side * 6u;

  var uStep = 0.0;
  var rStep = 0.0;
  if (corner == 1u) {
    uStep = 1.0;
    rStep = 0.0;
  } else if (corner == 2u) {
    uStep = 0.0;
    rStep = 1.0;
  } else if (corner == 3u) {
    uStep = 0.0;
    rStep = 1.0;
  } else if (corner == 4u) {
    uStep = 1.0;
    rStep = 0.0;
  } else if (corner == 5u) {
    uStep = 1.0;
    rStep = 1.0;
  }

  let forward = normalize(vec3<f32>(gt.axisAndWidth.x, gt.axisAndWidth.y, gt.axisAndWidth.z));
  let baseRight = normalize(vec3<f32>(-forward.y, forward.x, 0.0));
  let baseUp = normalize(cross(baseRight, forward));

  let roll = gt.pulseParams.x;
  let cr = cos(roll);
  let sr = sin(roll);
  let gateRight = baseRight * cr + baseUp * sr;
  let gateUp = baseUp * cr - baseRight * sr;

  let outerR = gt.centerAndRad.w;
  let frameW = gt.axisAndWidth.w;
  let innerR = max(outerR * 0.45, outerR - frameW);
  let fieldOuterR = innerR * 0.96;
  let fieldInnerR = outerR * 0.14;

  let a0 = f32(side) * WG_INV_HEX * WG_TAU;
  let a1 = f32(side + 1u) * WG_INV_HEX * WG_TAU;
  let p0 = vec2<f32>(cos(a0), sin(a0));
  let p1 = vec2<f32>(cos(a1), sin(a1));
  let edgeDir = mix(p0, p1, uStep);

  var rad = mix(innerR, outerR, rStep);
  if (isFrame < 0.5) {
    rad = mix(fieldInnerR, fieldOuterR, rStep);
  }

  let local2D = edgeDir * rad;
  let offsetVec = gateRight * local2D.x + gateUp * local2D.y;

  let ds = gt.centerAndRad.x + offsetVec.x;
  let du = gt.centerAndRad.y + offsetVec.y;
  let h = gt.centerAndRad.z + offsetVec.z;

  let worldRelPos = cylinderCamRelPos(ds, du, h, frame.cameraRing.z, frame.ring.x);

  // Evaluate sequential orbital jump-corridor pulse & harmonic shimmer strictly in f32 in @vertex.
  let phase01 = gt.pulseParams.y;
  let portalTone = gt.pulseParams.z;
  let density = gt.pulseParams.w;
  let animTimeS = wg.params.x;

  let pulseWave = 0.5 + 0.5 * sin(phase01 * WG_TAU - animTimeS * 2.4 + f32(side) * 0.65);
  let resonanceWave = 0.5 + 0.5 * cos(phase01 * WG_TAU * 2.0 + animTimeS * 1.7 - rStep * 2.5);
  let nodeGlow = 0.5 + 0.5 * sin(animTimeS * 3.1 + phase01 * 5.0);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(worldRelPos, 1.0);
  out.uvAndPulse = wg_vec4(
    wg_f16(uStep),
    wg_f16(rStep),
    wg_f16(clamp(pulseWave, 0.0, 1.0)),
    wg_f16(clamp(resonanceWave, 0.0, 1.0)),
  );
  out.gateMeta = wg_vec4(
    wg_f16(isFrame),
    wg_f16(clamp(portalTone, 0.0, 1.0)),
    wg_f16(clamp(density, 0.0, 1.0)),
    wg_f16(clamp(nodeGlow, 0.0, 1.0)),
  );
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let u = clamp(f32(in.uvAndPulse.x), 0.0, 1.0);
  let r = clamp(f32(in.uvAndPulse.y), 0.0, 1.0);
  let pulseWave = clamp(f32(in.uvAndPulse.z), 0.0, 1.0);
  let resonanceWave = clamp(f32(in.uvAndPulse.w), 0.0, 1.0);

  let isFrame = f32(in.gateMeta.x);
  let portalTone = clamp(f32(in.gateMeta.y), 0.0, 1.0);
  let density = clamp(f32(in.gateMeta.z), 0.0, 1.0);
  let nodeGlow = clamp(f32(in.gateMeta.w), 0.0, 1.0);

  var mask = 0.0;
  var tint = wg.cyanColor.rgb;

  if (isFrame > 0.5) {
    // Hexagonal energy pylon ring bar: crisp center filament + glowing vertex corner nodes.
    let radialDist = abs(r - 0.5) * 2.0;
    let barSpine = 1.0 - smoothstep(0.0, 0.92, radialDist);
    let cornerProx = 1.0 - smoothstep(0.0, 0.24, min(u, 1.0 - u));
    mask = clamp(barSpine * barSpine * 0.86 + cornerProx * 0.32 * nodeGlow, 0.0, 1.0) *
      (0.62 + 0.38 * pulseWave);
    tint = mix(wg.cyanColor.rgb, wg.violetColor.rgb, portalTone * 0.45);
    tint = mix(tint, wg.nodeAccentColor.rgb, clamp(cornerProx * 0.68, 0.0, 0.72));
  } else {
    // Delicate translucent orbital warp aperture resonance veil inside the hex gate.
    let ringBand = smoothstep(0.1, 0.85, r) * (1.0 - smoothstep(0.86, 1.0, r));
    let spokeFade = 0.65 + 0.35 * (1.0 - smoothstep(0.0, 0.45, abs(u - 0.5) * 2.0));
    mask = ringBand * spokeFade * (0.28 + 0.28 * resonanceWave);
    tint = mix(wg.violetColor.rgb, wg.cyanColor.rgb, 0.3 + 0.4 * resonanceWave);
  }

  let rawAlpha = mask * density * wg.params.w * wg.params.y;
  let alpha = clamp(rawAlpha, 0.0, wg.params.y);
  if (alpha <= 0.001) {
    return vec4<f32>(0.0, 0.0, 0.0, 0.0);
  }

  let litRgb = tint * (1.0 + 0.35 * clamp(wg.params.z, 0.0, 1.0)) * clamp(wg.violetColor.w, 0.5, 1.8);
  return vec4<f32>(litRgb * alpha, alpha);
}
