// Stacked stone Trail Cairns (<= 20 km) & tall warm-lantern Signal Beacons (<= 500 km)
// (`?flags=signal-cairns`, order 328, docs/tasks/render-signal-cairns.md).
// Prepended with FRAME_UNIFORMS_WGSL in pass.ts. Uses premultiplied alpha blending so opaque stone
// tiers composite cleanly over terrain/sky while additive lantern halos bloom softly into HDR.

const CAIRN_TWO_PI: f32 = 6.283185307179586;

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
  // x: kind (0 = cairn, 1 = beacon), y: distFade, z: pre-multiplied glowStrength * distFade
  @location(1) @interpolate(flat) metaGlowFade: vec3<f32>,
  @location(2) @interpolate(flat) stoneLitFade: vec3<f32>,
};

fn safeNorm3(v: vec3<f32>, fallback: vec3<f32>) -> vec3<f32> {
  let l2 = dot(v, v);
  if (l2 <= 1e-10) {
    return fallback;
  }
  return v * inverseSqrt(l2);
}

fn quadUv(vid: u32) -> vec2<f32> {
  let x = select(-1.0, 1.0, (vid & 1u) != 0u);
  let y = select(0.0, 1.0, (vid & 2u) != 0u);
  return vec2<f32>(x, y);
}

@vertex
fn vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> VOut {
  var out: VOut;
  out.pos = vec4<f32>(0.0, 0.0, -1.0, 1.0);
  out.uv = vec2<f32>(0.0);
  out.metaGlowFade = vec3<f32>(0.0);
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
  let distM = max(inst.attrs.w, 0.35);

  let maxRange = select(20000.0, 500000.0, isBeacon);
  let distFade = 1.0 - smoothstep(maxRange * 0.72, maxRange, distM);
  if (distFade <= 0.002) {
    return out;
  }

  // Physical height & billboard half-width scale gently with distance so far 500 km beacons stay legible.
  let heightM = select(1.45, 5.8, isBeacon) * scale;
  let minVisRadius = distM * 0.0045;
  let halfWidthM = max(select(0.85, 1.85, isBeacon) * scale, minVisRadius);
  let totalHeightM = max(heightM, halfWidthM * 2.1);

  let midWorld = basePos + vec3<f32>(0.0, 0.0, totalHeightM * 0.5);
  let centerClip = frame.viewProj * vec4<f32>(midWorld, 1.0);
  if (centerClip.w <= 1e-6) {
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
  let skyAmb = mix(vec3<f32>(0.08, 0.10, 0.14), vec3<f32>(0.24, 0.27, 0.34), clamp(cairns.sunDir.w, 0.0, 1.0));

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
    let nightBoost = mix(1.45, 0.55, clamp(cairns.sunDir.w, 0.0, 1.0));
    glowFade = charge * breath * nightBoost * select(0.95, 1.65, isBeacon) * distFade;
  }

  out.pos = clip;
  out.uv = q;
  out.metaGlowFade = vec3<f32>(select(0.0, 1.0, isBeacon), distFade, glowFade);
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
    discard;
  }
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    discard;
  }
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), depthDims - vec2<i32>(1));
  let sceneDepth = textureLoad(depthTex, px, 0);
  if (in.pos.z < sceneDepth) {
    discard;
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
    discard;
  }

  let stoneMask = 1.0 - smoothstep(-0.025, 0.025, minEdge);
  // Opaque stone facet lighting modulation (slight side highlight towards left/sky).
  let facet = clamp(0.85 - 0.35 * p.x + 0.22 * p.y, 0.45, 1.25);
  var outRgb = in.stoneLitFade * (facet * stoneMask);

  // Warm lantern ember core + soft inverse-quadratic HDR glow (zero pow(0,y) UB).
  if (CAIRN_HAS_CHARGE && r2 < 1.0) {
    let w = clamp(1.0 - r2, 0.0, 1.0);
    let w2 = w * w;
    let w4 = w2 * w2;
    let w8 = w4 * w4;
    let lanternHue = mix(vec3<f32>(1.0, 0.72, 0.28), vec3<f32>(1.0, 0.90, 0.56), w2);
    outRgb = outRgb + lanternHue * ((w4 * 0.45 + w8 * 1.15) * in.metaGlowFade.z);
  }

  let alpha = stoneMask * distFade;
  return vec4<f32>(outRgb, alpha);
}
