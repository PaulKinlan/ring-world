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
  // xyz: camera-relative base origin (m), w: kind (0 = trail cairn, 1 = signal beacon, 2 = lap cairn)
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
  @location(0) uv: sc_v2,
  // x: kind (0 = cairn, 1 = beacon, 2 = lap), y: distFade, z: glowFade, w: catchFactor * distFade
  @location(1) @interpolate(flat, either) metaGlowFade: sc_v4,
  @location(2) @interpolate(flat, either) stoneLitFade: sc_v3,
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
  let finite = select(vec3<f32>(0.0), v, (v >= vec3<f32>(0.0)) & (v <= vec3<f32>(1e20)));
  let bounded = select(finite, vec3<f32>(64.0), v > vec3<f32>(1e20));
  let peak = max(bounded.r, max(bounded.g, bounded.b));
  let scale = select(1.0, 64.0 / max(peak, 64.0), peak > 64.0);
  return sc_v3(bounded * scale);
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
  out.uv = sc_v2(sc_f(0.0));
  out.metaGlowFade = sc_v4(sc_f(0.0));
  out.stoneLitFade = sc_v3(sc_f(0.0));

  if (iid >= 64u) {
    return out;
  }
  let depthDims = vec2<i32>(textureDimensions(depthTex, 0));
  if (depthDims.x <= 0 || depthDims.y <= 0) {
    return out;
  }

  let inst = cairns.items[iid];
  let basePos = inst.posKind.xyz;
  let isLap = CAIRN_KIND_MODE == 0u && inst.posKind.w > 1.5;
  let isBeacon = isLap || select(inst.posKind.w > 0.5, CAIRN_KIND_MODE == 2u, CAIRN_KIND_MODE != 0u);
  let charge = clamp(inst.attrs.x, 0.0, 1.0);
  let scale = max(inst.attrs.y, 0.25);
  let patina = clamp(inst.attrs.z, 0.0, 1.0);
  let rawDistM = inst.attrs.w;
  if (!(rawDistM >= 0.0 && rawDistM <= 1e20)) {
    return out;
  }
  let distM = max(rawDistM, 0.35);

  let maxRange = select(20000.0, 500000.0, isBeacon);
  let distFade = select(1.0 - smoothstep(maxRange * 0.72, maxRange, distM), 1.0, isLap);
  if (!(distFade > 0.002)) {
    return out;
  }

  // Physical height & billboard half-width scale gently with distance so far 500 km beacons and
  // full-ring lap cairns climbing overhead stay legible across the entire arch (#4981).
  let heightM = select(1.45, 5.8, isBeacon) * scale;
  let minVisRadius = distM * select(0.0045, 0.015, isLap);
  let halfWidthM = max(select(0.85, 1.85, isBeacon) * scale, minVisRadius);
  let totalHeightM = max(heightM, halfWidthM * 2.1);

  // Stand upright along ring local +Z near the ground, and smoothly tilt to face the camera as a
  // marker climbs high overhead on the arch so zenith markers never collapse edge-on (#4981).
  let toCam = safeNorm3(-basePos, vec3<f32>(-1.0, 0.0, 0.0));
  let horizRight = safeNorm3(vec3<f32>(-toCam.y, toCam.x, 0.0), cairns.camRight.xyz);
  let elev = clamp(basePos.z / distM, 0.0, 1.0);
  let archTilt = smoothstep(0.25, 0.70, elev);
  let camFacingUp = safeNorm3(cross(toCam, horizRight), vec3<f32>(0.0, 0.0, 1.0));
  let billUp = safeNorm3(mix(vec3<f32>(0.0, 0.0, 1.0), camFacingUp, archTilt), camFacingUp);
  let anchorPos = basePos + toCam * (archTilt * halfWidthM * 0.65);

  let midWorld = anchorPos + billUp * (totalHeightM * 0.5);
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
  let worldPos = anchorPos + horizRight * (q.x * halfWidthM) + billUp * (q.y * totalHeightM);
  let clip = frame.viewProj * vec4<f32>(worldPos, 1.0);

  // Pre-compute stone shading color and lantern breath modulation once per vertex.
  let skyW = clamp(cairns.sunDir.w, 0.0, 1.0);
  let sunLitH = sc_f(
    max(
      dot(safeNorm3(toCam + vec3<f32>(0.0, 0.0, 0.35), vec3<f32>(0.0, 0.0, 1.0)), cairns.sunDir.xyz),
      0.12,
    ),
  );
  let skyWH = sc_f(skyW);
  let baseStoneH = mix(
    sc_v3(sc_f(0.38), sc_f(0.34), sc_f(0.29)),
    sc_v3(sc_f(0.28), sc_f(0.31), sc_f(0.33)),
    sc_f(patina),
  );
  let skyAmbH = mix(
    sc_v3(sc_f(0.08), sc_f(0.10), sc_f(0.14)),
    sc_v3(sc_f(0.24), sc_f(0.27), sc_f(0.34)),
    skyWH,
  );
  let starColH = cairnSafeF16Vec3(cairns.starTint.rgb);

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
    let nightBoost = mix(1.45, select(0.55, 0.92, isLap), skyW);
    glowFade = charge * breath * nightBoost * select(0.95, 1.65, isBeacon) * distFade;
  }

  let distFadeH = sc_f(clamp(distFade, 0.0, 1.0));
  let kindTagH = select(select(sc_f(0.0), sc_f(1.0), isBeacon), sc_f(2.0), isLap);
  out.pos = clip;
  out.uv = sc_v2(q);
  out.metaGlowFade = sc_v4(
    kindTagH,
    distFadeH,
    cairnSafeF16Scalar(glowFade, 16.0),
    (sc_f(0.14) + sc_f(0.24) * skyWH) * distFadeH,
  );
  out.stoneLitFade = baseStoneH * (starColH * sunLitH * sc_f(1.1) + skyAmbH) * distFadeH;
  return out;
}

fn stoneBoxEdge(p: sc_v2, center: sc_v2, halfSize: sc_v2) -> sc_f {
  let d = abs(p - center) - halfSize;
  return max(d.x, d.y);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let distFadeH = in.metaGlowFade.y;
  if (!(distFadeH > sc_f(0.002))) {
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
  let isLap = CAIRN_KIND_MODE == 0u && in.metaGlowFade.x > sc_f(1.5);
  let isBeacon = isLap || select(in.metaGlowFade.x > sc_f(0.5), CAIRN_KIND_MODE == 2u, CAIRN_KIND_MODE != 0u);
  var minEdge = sc_f(1024.0);
  var lanternCenter = sc_v2(sc_f(0.0), sc_f(0.72));
  var invHalo = sc_v2(sc_f(1.0 / 0.28), sc_f(1.0 / 0.28));

  if (!isBeacon) {
    // 4 stacked river-cobble / slab tiers narrowing upward cleanly from y = 0.05..0.68.
    minEdge = min(
      min(
        stoneBoxEdge(p, sc_v2(sc_f(0.0), sc_f(0.14)), sc_v2(sc_f(0.42), sc_f(0.09))),
        stoneBoxEdge(p, sc_v2(sc_f(-0.02), sc_f(0.30)), sc_v2(sc_f(0.33), sc_f(0.08))),
      ),
      min(
        stoneBoxEdge(p, sc_v2(sc_f(0.02), sc_f(0.45)), sc_v2(sc_f(0.24), sc_f(0.07))),
        stoneBoxEdge(p, sc_v2(sc_f(0.0), sc_f(0.58)), sc_v2(sc_f(0.15), sc_f(0.06))),
      ),
    );
    lanternCenter = sc_v2(sc_f(0.0), sc_f(0.67));
    invHalo = sc_v2(sc_f(1.0 / 0.24), sc_f(1.0 / 0.24));
  } else {
    // Slender weathered Signal Beacon pedestal + tapered obelisk shaft.
    minEdge = min(
      stoneBoxEdge(p, sc_v2(sc_f(0.0), sc_f(0.12)), sc_v2(sc_f(0.36), sc_f(0.10))),
      stoneBoxEdge(p, sc_v2(sc_f(0.0), sc_f(0.44)), sc_v2(sc_f(0.16), sc_f(0.28))),
    );
    if (isLap) {
      // Distinct diamond crest crowning the player's lap cairn (shape + colour redundancy, #4981).
      let crest = abs(p.x) + abs(p.y - sc_f(0.68)) * sc_f(0.85) - sc_f(0.16);
      minEdge = min(minEdge, crest);
    }
    lanternCenter = sc_v2(sc_f(0.0), select(sc_f(0.78), sc_f(0.68), isLap));
    invHalo = select(
      sc_v2(sc_f(1.0 / 0.40), sc_f(1.0 / 0.40)),
      sc_v2(sc_f(1.0 / 0.72), sc_f(1.0 / 0.46)),
      isLap,
    );
  }

  let dVec = (p - lanternCenter) * invHalo;
  let r2 = dot(dVec, dVec);
  if (minEdge >= sc_f(0.025) && (!CAIRN_HAS_CHARGE || !(r2 < sc_f(1.0)))) {
    return vec4<f32>(0.0);
  }

  let stoneMask = sc_f(1.0) - smoothstep(sc_f(-0.025), sc_f(0.025), minEdge);
  // Opaque basalt facet shading + star-tinted upper bevel catchlight + resonant mineral vein seams.
  let facet = clamp(sc_f(0.85) - sc_f(0.35) * p.x + sc_f(0.22) * p.y, sc_f(0.45), sc_f(1.25));
  let bevelRim = smoothstep(sc_f(-0.075), sc_f(-0.008), minEdge) * stoneMask;
  let upperCatch = clamp(sc_f(0.55) - sc_f(0.55) * p.x + sc_f(0.35) * p.y, sc_f(0.0), sc_f(1.0));
  let catchlight = bevelRim * upperCatch * in.metaGlowFade.w;
  let starCol = cairnSafeF16Vec3(cairns.starTint.rgb);
  var outRgb16 = in.stoneLitFade * (facet * stoneMask) + starCol * clamp(catchlight, sc_f(0.0), sc_f(8.0));

  // Subtle WCAG-calm resonant mineral veins hugging stacked stone seams when charged.
  if (CAIRN_HAS_CHARGE && stoneMask > sc_f(0.01) && in.metaGlowFade.z > sc_f(0.001)) {
    let seamWave = abs(sin(p.y * sc_f(19.5) + p.x * sc_f(3.2)));
    let veinLine = sc_f(1.0) - smoothstep(sc_f(0.02), sc_f(0.16), seamWave);
    let veinCol = select(
      sc_v3(sc_f(0.45), sc_f(0.84), sc_f(0.96)),
      sc_v3(sc_f(0.94), sc_f(0.46), sc_f(0.86)),
      isLap,
    );
    let veinAmp = veinLine * stoneMask * clamp(in.metaGlowFade.z, sc_f(0.0), sc_f(1.6)) * sc_f(0.14);
    outRgb16 = outRgb16 + veinCol * veinAmp;
  }

  // Lantern ember core + soft inverse-quadratic HDR glow (power-free math).
  // Trail Cairns & Signal Beacons glow warm amber-gold; the player's Lap Cairn glows unmistakable
  // rose-violet / orchid-magenta so it stands out on the arch against sky, forest, and beacons (#4981).
  if (CAIRN_HAS_CHARGE && r2 >= sc_f(0.0) && r2 < sc_f(1.0)) {
    let w = clamp(sc_f(1.0) - r2, sc_f(0.0), sc_f(1.0));
    let w2 = w * w;
    let w4 = w2 * w2;
    let w8 = w4 * w4;
    let lanternOuter = select(
      sc_v3(sc_f(1.0), sc_f(0.72), sc_f(0.28)),
      sc_v3(sc_f(0.96), sc_f(0.36), sc_f(0.78)),
      isLap,
    );
    let lanternCore = select(
      sc_v3(sc_f(1.0), sc_f(0.90), sc_f(0.56)),
      sc_v3(sc_f(1.0), sc_f(0.84), sc_f(0.96)),
      isLap,
    );
    let lanternHue = mix(lanternOuter, lanternCore, w2);
    outRgb16 =
      outRgb16 +
      lanternHue * clamp((w4 * sc_f(0.45) + w8 * sc_f(1.15)) * in.metaGlowFade.z, sc_f(0.0), sc_f(64.0));
  }

  // Hue-preserving Metal-3 ordered finite HDR ceiling so beacons bloom richly without fireflies.
  let outRgb = clampCairnHdr(vec3<f32>(outRgb16));
  let distFade = f32(distFadeH);
  let alpha = select(
    0.0,
    clamp(f32(stoneMask) * distFade, 0.0, 1.0),
    distFade >= 0.0 && distFade <= 1.0,
  );
  return vec4<f32>(outRgb, alpha);
}
