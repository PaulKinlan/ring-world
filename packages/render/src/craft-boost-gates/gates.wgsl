// Airborne Flycycle & Ship valley boost-gate chevron rings (`?flags=craft-boost-gates`).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts. Uses premultiplied alpha blending so the
// glowing chevrons and metallic ring rim composite cleanly with reversed-Z depth occlusion.

const GATE_TWO_PI: f32 = 6.283185307179586;
const BG_HDR_CAP: f32 = 1.65;

// IEEE-754 NaN/+Inf-safe hue-preserving f32 HDR cap (avoids Metal 3 f16 overflow/NaN).
fn clampBoostGateHdr(rgb: vec3<f32>) -> vec3<f32> {
  let finite = min(select(vec3<f32>(0.0), rgb, rgb >= vec3<f32>(0.0)), vec3<f32>(1e20));
  let peak = max(finite.x, max(finite.y, finite.z));
  if (peak > BG_HDR_CAP && peak > 1e-6) {
    return finite * (BG_HDR_CAP / peak);
  }
  return finite;
}

struct GateInstance {
  // xyz: camera-relative gate center (m), w: stateCode (0=upcoming, 1=next, 2=cleared)
  posState: vec4<f32>,
  // x: fwdS, y: fwdU (unit course tangent), z: radiusM, w: distanceM
  geom: vec4<f32>,
};

struct BoostGatesUniforms {
  // xyz: camera right, w: timeS
  camRight: vec4<f32>,
  // xyz: camera up, w: reducedMotion (0 or 1)
  camUp: vec4<f32>,
  // xyz: sun dir local, w: skyLight [0,1]
  sunDir: vec4<f32>,
  // x: pulseHz (<= 0.4), y: maxDistM, z: count, w: reserved
  params: vec4<f32>,
  items: array<GateInstance, 24>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> gates: BoostGatesUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct GateVOut {
  @builtin(position) pos: vec4<f32>,
  // uv in [-1, 1]^2 across gate ring plane
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat, either) stateCode: f32,
  @location(2) @interpolate(flat, either) distFade: f32,
  @location(3) @interpolate(flat, either) phase: f32,
};

fn safeGateNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (l2 <= 1e-10) {
    return fallback;
  }
  return v * inverseSqrt(l2);
}

fn gateQuadUv(vid: u32) -> vec2<f32> {
  let x = select(-1.0, 1.0, (vid & 1u) != 0u);
  let y = select(-1.0, 1.0, (vid & 2u) != 0u);
  return vec2<f32>(x, y);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> GateVOut {
  var vres: GateVOut;
  vres.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  vres.uv = vec2<f32>(0.0);
  vres.stateCode = 0.0;
  vres.distFade = 0.0;
  vres.phase = 0.0;

  if (iid >= 24u) {
    return vres;
  }

  let inst = gates.items[iid];
  let center = inst.posState.xyz;
  let stateCode = inst.posState.w;
  let fwd2 = inst.geom.xy;
  let radiusM = clamp(inst.geom.z, 4.0, 80.0);
  let distM = max(inst.geom.w, 0.5);
  let maxDistM = max(gates.params.y, 1000.0);

  let distFade = 1.0 - smoothstep(maxDistM * 0.75, maxDistM, distM);
  if (distFade <= 0.002) {
    return vres;
  }

  // Oriented vertical ring perpendicular to horizontal flight tangent (fwdS, fwdU, 0).
  let ringRight = safeGateNorm3(vec3<f32>(-fwd2.y, fwd2.x, 0.0), gates.camRight.xyz);
  let ringUp = vec3<f32>(0.0, 0.0, 1.0);

  // Subtle minimum angular radius so distant course markers stay legible at several km.
  let visualHalfM = max(radiusM * 1.15, distM * 0.0045);
  let q = gateQuadUv(vid);
  let worldPos = center + ringRight * (q.x * visualHalfM) + ringUp * (q.y * visualHalfM);
  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);

  let reduced = gates.camUp.w > 0.5;
  let pulseHz = clamp(gates.params.x, 0.0, 0.45);
  let phase = select(gates.camRight.w * pulseHz * GATE_TWO_PI, 0.0, reduced);

  vres.pos = clip;
  vres.uv = q;
  vres.stateCode = stateCode;
  vres.distFade = distFade;
  vres.phase = phase;
  return vres;
}

@fragment
fn fs(frag: GateVOut) -> @location(0) vec4<f32> {
  let safeDistFade = clamp(select(0.0, frag.distFade, frag.distFade >= 0.0), 0.0, 1.0);
  if (safeDistFade <= 0.002) {
    return vec4<f32>(0.0);
  }

  let r2 = dot(frag.uv, frag.uv);
  if (!(r2 >= 0.3844 && r2 <= 1.0)) {
    return vec4<f32>(0.0);
  }

  // Reversed-Z occlusion check against terrain/opaque depth buffer (zero discard for Metal TBDR Early-Z).
  let dims = vec2<i32>(textureDimensions(depthTex, 0));
  if (dims.x > 0 && dims.y > 0) {
    let px = clamp(vec2<i32>(frag.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
    let sceneDepth = textureLoad(depthTex, px, 0);
    if (frag.pos.z + 0.00015 < sceneDepth) {
      return vec4<f32>(0.0);
    }
  }

  let r = gf16(sqrt(clamp(r2, 0.3844, 1.0)));

  // Ring annulus band [0.70, 0.94] plus outer halo + directional inner chevrons.
  let ringBand =
    (gf16(1.0) - smoothstep(gf16(0.90), gf16(0.96), r)) * smoothstep(gf16(0.68), gf16(0.74), r);
  let dr = r - gf16(0.82);
  let halo = exp(-dr * dr * gf16(55.0));

  // Octagonal / chevron tick modulation without trig singularities (phase trig stays in f32).
  let ax = gf16(clamp(abs(frag.uv.x), 0.0, 1.0));
  let ay = gf16(clamp(abs(frag.uv.y), 0.0, 1.0));
  let chevronWave = gf16(0.5 + 0.5 * cos(f32(ax - ay) * 14.0 - frag.phase));
  let chevronBoost =
    smoothstep(gf16(0.55), gf16(0.95), chevronWave) *
    smoothstep(gf16(0.70), gf16(0.78), r) *
    (gf16(1.0) - smoothstep(gf16(0.86), gf16(0.92), r));

  // Color palette: state 1 = next (cyan/gold HDR), state 2 = cleared (calm green), state 0 = upcoming (warm amber-cyan).
  let isNext = frag.stateCode > 0.5 && frag.stateCode < 1.5;
  let isCleared = frag.stateCode >= 1.5;

  let upcomingRgb = gvec3(0.22, 0.58, 0.78) + gvec3(0.35, 0.25, 0.06) * chevronBoost;
  let nextRgb = gvec3(0.25, 0.95, 1.15) + gvec3(1.1, 0.72, 0.15) * chevronBoost;
  let clearedRgb = gvec3(0.18, 0.72, 0.42);

  let baseRgb = select(
    select(upcomingRgb, nextRgb, isNext),
    clearedRgb,
    isCleared,
  );
  let stateAlphaScale = gf16(select(
    select(0.45, 0.92, isNext),
    0.22,
    isCleared,
  ));

  let alpha = clamp(
    (ringBand * gf16(0.88) + halo * gf16(0.35)) * stateAlphaScale * gf16(safeDistFade),
    gf16(0.0),
    gf16(0.96),
  );
  let rgb = baseRgb * alpha * gf16(select(1.15, 1.75, isNext));
  let safeRgb = clampBoostGateHdr(vec3<f32>(f32(rgb.x), f32(rgb.y), f32(rgb.z)));
  let safeAlphaF32 = f32(alpha);
  let safeAlpha = select(0.0, clamp(safeAlphaF32, 0.0, 0.96), safeAlphaF32 >= 0.0);
  return vec4<f32>(safeRgb, safeAlpha);
}
