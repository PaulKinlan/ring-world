// Stacked stone Trail Cairns (<= 20 km) & tall warm-lantern Signal Beacons (<= 500 km)
// (`?flags=signal-cairns`, order 328, docs/tasks/render-signal-cairns.md).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts. Uses premultiplied alpha blending so opaque stone
// tiers composite cleanly over terrain/sky while additive lantern halos bloom softly into HDR.

const CAIRN_TWO_PI: f32 = 6.283185307179586;
const CAIRN_HDR_CAP: f32 = 2.2;

override CAIRN_KIND_MODE: u32 = 0u; // 0 = mixed, 1 = cairn-only, 2 = beacon-only
override CAIRN_REDUCED_MOTION: bool = false;
override CAIRN_HAS_CHARGE: bool = true;

struct CairnInstance {
  // xyz: camera-relative base origin (m), w: kind (0 = trail cairn, 1 = signal beacon)
  posKind: vec4<f32>,
  // x: charge [0,1], y: scale [0.5,2.5], z: patina [0,1], w: distanceM
  attrs: vec4<f32>,
};

struct SignalCairnsUniforms {
  // xyz: camera right unit vector, w: timeS
  camRight: vec4<f32>,
  // xyz: camera up unit vector, w: reducedMotion (0 or 1)
  camUp: vec4<f32>,
  // xyz: normalized local sun direction, w: skyLight [0,1]
  sunDir: vec4<f32>,
  // rgb: star colour tint, w: pulseHz (<= 0.25 Hz)
  starTint: vec4<f32>,
  items: array<CairnInstance, 64>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> cairns: SignalCairnsUniforms;
@group(0) @binding(2) var depthTex: texture_depth_2d;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // uv in [-1, 1] x [0, 1]: (0, 0) = base stone center, (0, 1) = top/lantern
  @location(0) uv: vec2<f32>,
  // x: kind (0 = cairn, 1 = beacon), y: distFade, z: glowFade, w: catchFactor * distFade
  @location(1) @interpolate(flat) metaGlowFade: vec4<f32>,
  @location(2) @interpolate(flat) stoneLitFade: vec3<f32>,
};

fn safeNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (!(l2 > 1e-10 && l2 <= 1e20)) {
    return fallback;
  }
  return v * inverseSqrt(l2);
}

// Metal-3 fast-math-safe ordered finite sanitizers (zero self-equality idioms).
fn clampCairnHdr(rawCol: vec3<f32>) -> vec3<f32> {
  let inRange = (rawCol >= vec3<f32>(0.0)) & (rawCol <= vec3<f32>(1e20));
  let safe = select(
    select(vec3<f32>(0.0), vec3<f32>(CAIRN_HDR_CAP), rawCol > vec3<f32>(1e20)),
    rawCol,
    inRange,
  );
  let peak = max(safe.r, max(safe.g, safe.b));
  if (peak <= CAIRN_HDR_CAP) {
    return safe;
  }
  return safe * (CAIRN_HDR_CAP / peak);
}

fn cairnSafeF16Vec3(v: vec3<f32>) -> sc_v3 {
  let ok = (v >= vec3<f32>(0.0)) & (v <= vec3<f32>(1024.0));
  let clamped = select(
    select(vec3<f32>(0.0), vec3<f32>(1024.0), v > vec3<f32>(1024.0)),
    v,
    ok,
  );
  return sc_v3(sc_f(clamped.r), sc_f(clamped.g), sc_f(clamped.b));
}

fn cairnSafeF16Scalar(v: f32, hi: f32) -> sc_f {
  let ok = v >= 0.0 && v <= 1e20;
  return sc_f(select(select(0.0, hi, v > 1e20), min(v, hi), ok));
}

fn quadUv(vid: u32) -> vec2<f32> {
  let x = select(-1.0, 1.0, (vid & 1u) != 0u);
  let y = select(0.0, 1.0, (vid & 2u) != 0u);
  return vec2<f32>(x, y);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.metaGlowFade = vec4<f32>(0.0);
  out.stoneLitFade = vec3<f32>(0.0);

  if (iid >= 64u) {
    return out;
  }
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let inst = cairns.items[iid];
  let basePos = inst.posKind.xyz;
  let isBeacon = select(inst.posKind.w > 0.5, CAIRN_KIND_MODE == 2u, CAIRN_KIND_MODE != 0u);
  let charge = clamp(inst.attrs.x, 0.0, 1.0);
  let scale = max(inst.attrs.y, 0.25);
  let patina = clamp(inst.attrs.z, 0.0, 1.0);
  let rawDistM = inst.attrs.w;
  if (!(rawDistM >= 0.0 && rawDistM <= 1e20)) {
    return out;
  }
  let distM = max(rawDistM, 0.35);

  let maxRange = select(20000.0, 500000.0, isBeacon);
  let distFade = 1.0 - smoothstep(maxRange * 0.72, maxRange, distM);
  if (!(distFade > 0.002)) {
    return out;
  }

  // Physical height & billboard half-width scale gently with distance so far 500 km beacons stay legible.
  let heightM = select(1.45, 5.8, isBeacon) * scale;
  let minVisRadius = distM * 0.0045;
  let halfWidthM = max(select(0.85, 1.85, isBeacon) * scale, minVisRadius);
  let totalHeightM = max(heightM, halfWidthM * 2.1);

  let midWorld = basePos + vec3<f32>(0.0, 0.0, totalHeightM * 0.5);
  let centerClip = frame.viewProj * vec4<f32>(midWorld, 1.0);
  if (!(centerClip.w > 1e-6 && centerClip.w <= 1e20)) {
    return out;
  }
  let centerNdc = centerClip.xyz / centerClip.w;
  if (abs(centerNdc.x) > 1.35 || abs(centerNdc.y) > 1.35) {
    return out;
  }

  // Coarse center depth-cull against reversed-Z depth buffer when center is on-screen.
  if (abs(centerNdc.x) <= 1.0 && abs(centerNdc.y) <= 1.0) {
    let centerUv = vec2<f32>(centerNdc.x * 0.5 + 0.5, 0.5 - centerNdc.y * 0.5);
    let centerPx = clamp(
      vec2<i32>(centerUv * vec2<f32>(depthDims)),
      vec2<i32>(0),
      depthDims - vec2<i32>(1),
    );
    let centerDepth = textureLoad(depthTex, centerPx, 0);
    if (centerNdc.z + 0.0005 < centerDepth) {
      return out;
    }
  }

  let q = quadUv(vid);
  // Align billboard upright in ring local +Z while facing the camera horizontally.
  let toCam = safeNorm3(-basePos, vec3<f32>(-1.0, 0.0, 0.0));
  let horizRight = safeNorm3(vec3<f32>(-toCam.y, toCam.x, 0.0), cairns.camRight.xyz);
  let worldPos = basePos + horizRight * (q.x * halfWidthM) + vec3<f32>(0.0, 0.0, q.y * totalHeightM);
  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);

  // Pre-compute stone shading color and lantern breath modulation once per vertex.
  let baseStone = mix(vec3<f32>(0.38, 0.34, 0.29), vec3<f32>(0.28, 0.31, 0.33), patina);
  let sunLit = max(dot(safeNorm3(toCam + vec3<f32>(0.0, 0.0, 0.35), vec3<f32>(0.0, 0.0, 1.0)), cairns.sunDir.xyz), 0.12);
  let skyW = clamp(cairns.sunDir.w, 0.0, 1.0);
  let skyAmb = mix(vec3<f32>(0.08, 0.10, 0.14), vec3<f32>(0.24, 0.27, 0.34), skyW);

  var glowFade = 0.0;
  if (CAIRN_HAS_CHARGE && charge > 0.0) {
    let reducedMotion = CAIRN_REDUCED_MOTION || cairns.camUp.w > 0.5;
    let t = cairns.camRight.w;
    let freq = select(clamp(cairns.starTint.w, 0.0, 0.25), 0.0, reducedMotion);
    var breath = 0.92;
    if (!reducedMotion) {
      let wave = sin(t * freq * CAIRN_TWO_PI + patina * CAIRN_TWO_PI);
      breath = 0.84 + 0.16 * (wave * wave);
    }
    let nightBoost = mix(1.45, 0.55, skyW);
    glowFade = charge * breath * nightBoost * select(0.95, 1.65, isBeacon) * distFade;
  }

  out.pos = clip;
  out.uv = q;
  out.metaGlowFade = vec4<f32>(select(0.0, 1.0, isBeacon), distFade, glowFade, (0.14 + 0.24 * skyW) * distFade);
  out.stoneLitFade = baseStone * (cairns.starTint.rgb * sunLit * 1.1 + skyAmb) * distFade;
  return out;
}

fn stoneBoxEdge(p: vec2<f32>, center: vec2<f32>, halfSize: vec2<f32>) -> f32 {
  let d = abs(p - center) - halfSize;
  return max(d.x, d.y);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let distFade = in.metaGlowFade.y;
  if (distFade <= 0.002) {
    return vec4<f32>(0.0);
  }
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return vec4<f32>(0.0);
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (in.pos.z < sceneDepth) {
    return vec4<f32>(0.0);
  }

  let p = in.uv;
  let isBeacon = select(in.metaGlowFade.x > 0.5, CAIRN_KIND_MODE == 2u, CAIRN_KIND_MODE != 0u);
  var minEdge = 1e4;
  var lanternCenter = vec2<f32>(0.0, 0.72);
  var invHalo = 1.0 / 0.28;

  if (!isBeacon) {
    // 4 stacked river-cobble / slab tiers narrowing upward cleanly from y = 0.05..0.68.
    minEdge = min(
      min(
        stoneBoxEdge(p, vec2<f32>(0.0, 0.14), vec2<f32>(0.42, 0.09)),
        stoneBoxEdge(p, vec2<f32>(-0.02, 0.30), vec2<f32>(0.33, 0.08)),
      ),
      min(
        stoneBoxEdge(p, vec2<f32>(0.02, 0.45), vec2<f32>(0.24, 0.07)),
        stoneBoxEdge(p, vec2<f32>(0.0, 0.58), vec2<f32>(0.15, 0.06)),
      ),
    );
    lanternCenter = vec2<f32>(0.0, 0.67);
    invHalo = 1.0 / 0.24;
  } else {
    // Slender weathered Signal Beacon pedestal + tapered obelisk shaft.
    minEdge = min(
      stoneBoxEdge(p, vec2<f32>(0.0, 0.12), vec2<f32>(0.36, 0.10)),
      stoneBoxEdge(p, vec2<f32>(0.0, 0.44), vec2<f32>(0.16, 0.28)),
    );
    lanternCenter = vec2<f32>(0.0, 0.78);
    invHalo = 1.0 / 0.40;
  }

  let dVec = (p - lanternCenter) * invHalo;
  let r2 = dot(dVec, dVec);
  if (minEdge >= 0.025 && (!CAIRN_HAS_CHARGE || r2 >= 1.0)) {
    return vec4<f32>(0.0);
  }

  let stoneMask = 1.0 - smoothstep(-0.025, 0.025, minEdge);
  // Opaque basalt facet shading + star-tinted upper bevel catchlight + resonant mineral vein seams.
  let facet = clamp(0.85 - 0.35 * p.x + 0.22 * p.y, 0.45, 1.25);
  let bevelRim = smoothstep(-0.075, -0.008, minEdge) * stoneMask;
  let upperCatch = clamp(0.55 - 0.55 * p.x + 0.35 * p.y, 0.0, 1.0);
  let catchlight = bevelRim * upperCatch * in.metaGlowFade.w;
  let starCol = cairnSafeF16Vec3(cairns.starTint.rgb);
  let stoneBase = cairnSafeF16Vec3(in.stoneLitFade);
  var outRgb16 = stoneBase * cairnSafeF16Scalar(facet * stoneMask, 8.0) + starCol * cairnSafeF16Scalar(catchlight, 8.0);

  // Subtle WCAG-calm resonant mineral veins hugging stacked stone seams when charged.
  if (CAIRN_HAS_CHARGE && stoneMask > 0.01 && in.metaGlowFade.z > 0.001) {
    let seamWave = abs(sin((p.y * 19.5 + p.x * 3.2) * 1.0));
    let veinLine = 1.0 - smoothstep(0.02, 0.16, seamWave);
    let veinCol = sc_v3(sc_f(0.45), sc_f(0.84), sc_f(0.96));
    let veinAmp = veinLine * stoneMask * clamp(in.metaGlowFade.z, 0.0, 1.6) * 0.14;
    outRgb16 = outRgb16 + veinCol * cairnSafeF16Scalar(veinAmp, 8.0);
  }

  // Warm lantern ember core + soft inverse-quadratic HDR glow (power-free math).
  if (CAIRN_HAS_CHARGE && r2 >= 0.0 && r2 < 1.0) {
    let w = clamp(1.0 - r2, 0.0, 1.0);
    let w2 = w * w;
    let w4 = w2 * w2;
    let w8 = w4 * w4;
    let lanternHue = mix(
      sc_v3(sc_f(1.0), sc_f(0.72), sc_f(0.28)),
      sc_v3(sc_f(1.0), sc_f(0.90), sc_f(0.56)),
      sc_f(w2),
    );
    outRgb16 = outRgb16 + lanternHue * cairnSafeF16Scalar((w4 * 0.45 + w8 * 1.15) * in.metaGlowFade.z, 64.0);
  }

  // Hue-preserving Metal-3 ordered finite HDR ceiling so beacons bloom richly without fireflies.
  let outRgb = clampCairnHdr(vec3<f32>(outRgb16));
  let alpha = select(0.0, clamp(stoneMask * distFade, 0.0, 1.0), distFade >= 0.0 && distFade <= 1.0);
  return vec4<f32>(outRgb, alpha);
}
