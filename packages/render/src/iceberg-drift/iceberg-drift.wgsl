// Floating tabular icebergs, sea-ice floes & translucent turquoise underwater ice shelves
// (`?flags=iceberg-drift`, order 287 = PASS_ORDER.water + 7).
// Composed with f16/f32 aliases + FRAME_UNIFORMS_WGSL + CYLINDER_MATH_WGSL in pass.ts.
// Single instanced draw call (`draw(120, visible)` = 8-sided underwater shelf skirt + 8 sculpted
// glacial cliff flanks + 8 sunlit snow-cap top triangles), premultiplied alpha blending,
// depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal', zero power calls,
// zero fragment derivatives, strict smoothstep(lo < hi), exact 0-px reducedMotion freeze.

struct IcebergDriftUniforms {
  // x: animTimeS (0 under reducedMotion), y: sunIntensity (0..1), z: ambientIntensity (0..1), w: reserved
  params: vec4<f32>,
  // xyz: unit sun direction in ring-local coords, w: reserved
  sunDir: vec4<f32>,
  // rgb: bright sunlit snow-cap albedo modulated by host star tint, w: reserved
  snowColor: vec4<f32>,
  // rgb: cool cerulean shaded glacial cliff flank tint, w: reserved
  ceruleanColor: vec4<f32>,
  // rgb: glowing turquoise-aquamarine submerged underwater ice shelf tint, w: reserved
  shelfColor: vec4<f32>,
};

struct IcebergInstance {
  // x: ds, y: du, z: radiusM, w: freeboardM
  posAndSize: vec4<f32>,
  // x: yawRad, y: shelfDepthM, z: phase01, w: ridgeSeed
  shapeAndPhase: vec4<f32>,
  // x: isTabular (0 = sea-ice floe, 1 = tabular iceberg), yzw: reserved
  style: vec4<f32>,
};

struct VOut {
  @builtin(position) pos: vec4<f32>,
  // xyz: world-local surface normal, w: partId (0 = snow top, 1 = ice flank, 2 = underwater shelf)
  @location(0) normalAndPart: ibvec4,
  // x: shelfEdgeFade (1 = inner rim -> 0 = outer shelf tip), y: heightFrac (0 = waterline -> 1 = top),
  // z: distFade (0..1), w: facetShade (0.85..1.15)
  @location(1) shadeInfo: ibvec4,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ib: IcebergDriftUniforms;
@group(0) @binding(2) var<storage, read> bergs: array<IcebergInstance>;

const IB_TAU: f32 = 6.28318530718;
const IB_SIDES: u32 = 8u;
const IB_INV_SIDES: f32 = 1.0 / 8.0;

// Deterministic polygonal perimeter jitter so each iceberg has an authentic sculpted silhouette.
fn facetRadiusScale(idx: u32, ridgeSeed: f32) -> f32 {
  let a = f32(idx % IB_SIDES) * IB_INV_SIDES * IB_TAU;
  let w1 = sin(a * 2.0 + ridgeSeed * IB_TAU);
  let w2 = cos(a * 3.0 - ridgeSeed * 9.7);
  return 0.96 + 0.14 * w1 + 0.08 * w2;
}

fn facetTopJitter(idx: u32, ridgeSeed: f32, isTabular: f32) -> f32 {
  let a = f32(idx % IB_SIDES) * IB_INV_SIDES * IB_TAU;
  let j = 0.5 + 0.5 * sin(a * 3.0 + ridgeSeed * 13.1);
  return mix(0.88 + 0.24 * j, 0.93 + 0.14 * j, isTabular);
}

@vertex
fn vs(
  @builtin(vertex_index) vid: u32,
  @builtin(instance_index) iid: u32,
) -> VOut {
  let b = bergs[iid];
  let ds0 = b.posAndSize.x;
  let du0 = b.posAndSize.y;
  let baseR = b.posAndSize.z;
  let freeboard = b.posAndSize.w;
  let yaw = b.shapeAndPhase.x;
  let shelfDepth = b.shapeAndPhase.y;
  let phase01 = b.shapeAndPhase.z;
  let ridgeSeed = b.shapeAndPhase.w;
  let isTabular = b.style.x;

  // Gentle ocean-swell bobbing & slight roll (0 motion when animTimeS == 0 under reducedMotion).
  let swellPhase = ib.params.x * 0.72 + phase01 * IB_TAU;
  let bobAmp = mix(0.18, 0.34, isTabular);
  let bobZ = select(sin(swellPhase) * bobAmp, 0.0, ib.params.x == 0.0);
  let rollS = select(cos(swellPhase * 0.85 + 1.1) * 0.028, 0.0, ib.params.x == 0.0);
  let rollU = select(sin(swellPhase * 0.65 - 0.7) * 0.024, 0.0, ib.params.x == 0.0);

  // Vertex layout (120 verts per iceberg):
  //   0..47:   8 submerged turquoise underwater ice shelf skirt quads (6 verts each)
  //   48..95:  8 sculpted glacial cliff flank quads (6 verts each)
  //   96..119: 8 sunlit snow-cap top triangles (3 verts each)
  var localS = 0.0;
  var localU = 0.0;
  var localZ = 0.0;
  var normal = vec3<f32>(0.0, 0.0, 1.0);
  var partId = 0.0;
  var shelfFade = 1.0;
  var heightFrac = 1.0;
  var facetShade = 1.0;

  if (vid < 48u) {
    // Part 2: Flared translucent turquoise submerged underwater ice shelf.
    partId = 2.0;
    let side = vid / 6u;
    let corner = vid - side * 6u;
    let sideNext = (side + 1u) % IB_SIDES;

    var useNext = false;
    var isOuter = false;
    if (corner == 1u) {
      isOuter = true;
    } else if (corner == 2u) {
      useNext = true;
    } else if (corner == 3u) {
      useNext = true;
    } else if (corner == 4u) {
      isOuter = true;
    } else if (corner == 5u) {
      useNext = true;
      isOuter = true;
    }

    let k = select(side, sideNext, useNext);
    let ang = yaw + f32(k) * IB_INV_SIDES * IB_TAU;
    let rScale = facetRadiusScale(k, ridgeSeed);
    let r = baseR * rScale * select(0.96, 1.38, isOuter);
    localS = cos(ang) * r;
    localU = sin(ang) * r;
    localZ = select(-0.08, -shelfDepth, isOuter);
    normal = vec3<f32>(0.0, 0.0, 1.0);
    shelfFade = select(1.0, 0.0, isOuter);
    heightFrac = 0.0;
    facetShade = 0.92 + 0.16 * (f32(side % 3u) * 0.5);
  } else if (vid < 96u) {
    // Part 1: Sculpted faceted glacial ice cliff flanks.
    partId = 1.0;
    let localVid = vid - 48u;
    let side = localVid / 6u;
    let corner = localVid - side * 6u;
    let sideNext = (side + 1u) % IB_SIDES;

    var useNext = false;
    var isTop = false;
    if (corner == 1u) {
      isTop = true;
    } else if (corner == 2u) {
      useNext = true;
    } else if (corner == 3u) {
      useNext = true;
    } else if (corner == 4u) {
      isTop = true;
    } else if (corner == 5u) {
      useNext = true;
      isTop = true;
    }

    let k = select(side, sideNext, useNext);
    let ang = yaw + f32(k) * IB_INV_SIDES * IB_TAU;
    let midAng = yaw + (f32(side) + 0.5) * IB_INV_SIDES * IB_TAU;
    let rScale = facetRadiusScale(k, ridgeSeed);
    let topTaper = select(1.02, mix(0.84, 0.90, isTabular), isTop);
    let r = baseR * rScale * topTaper;
    localS = cos(ang) * r;
    localU = sin(ang) * r;
    localZ = select(-0.35, freeboard * facetTopJitter(k, ridgeSeed, isTabular), isTop);
    normal = normalize(vec3<f32>(cos(midAng), sin(midAng), 0.18));
    shelfFade = 1.0;
    heightFrac = select(0.0, 1.0, isTop);
    facetShade = 0.90 + 0.18 * (0.5 + 0.5 * sin(f32(side) * 2.1 + ridgeSeed * 5.0));
  } else {
    // Part 0: Bright sunlit snow-cap top plateau.
    partId = 0.0;
    let localVid = vid - 96u;
    let side = min(localVid / 3u, IB_SIDES - 1u);
    let corner = localVid - side * 3u;
    let sideNext = (side + 1u) % IB_SIDES;

    if (corner == 0u) {
      localS = 0.0;
      localU = 0.0;
      localZ = freeboard * mix(1.06, 1.03, isTabular);
      normal = vec3<f32>(0.0, 0.0, 1.0);
    } else {
      let k = select(side, sideNext, corner == 2u);
      let ang = yaw + f32(k) * IB_INV_SIDES * IB_TAU;
      let rScale = facetRadiusScale(k, ridgeSeed);
      let r = baseR * rScale * mix(0.84, 0.90, isTabular);
      localS = cos(ang) * r;
      localU = sin(ang) * r;
      localZ = freeboard * facetTopJitter(k, ridgeSeed, isTabular);
      normal = normalize(vec3<f32>(cos(ang) * 0.10, sin(ang) * 0.10, 0.995));
    }
    shelfFade = 1.0;
    heightFrac = 1.0;
    facetShade = 0.96 + 0.08 * (0.5 + 0.5 * cos(f32(side) * 1.7 + ridgeSeed * 4.0));
  }

  let worldZ = localZ + bobZ + localS * rollS + localU * rollU;
  let ds = ds0 + localS;
  let du = du0 + localU;

  let camRel = cylinderCamRelPos(ds, du, worldZ, frame.cameraRing.z, frame.ring.x);
  let dist = length(camRel);
  let farFade = 1.0 - smoothstep(820.0, 1280.0, dist);

  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.normalAndPart = ibvec4(ibf16(normal.x), ibf16(normal.y), ibf16(normal.z), ibf16(partId));
  out.shadeInfo = ibvec4(ibf16(shelfFade), ibf16(heightFrac), ibf16(farFade), ibf16(facetShade));
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let distFade = f32(in.shadeInfo.z);
  if (distFade <= 0.01) {
    discard;
  }

  let n = normalize(vec3<f32>(f32(in.normalAndPart.x), f32(in.normalAndPart.y), f32(in.normalAndPart.z)));
  let partId = f32(in.normalAndPart.w);
  let shelfFade = f32(in.shadeInfo.x);
  let heightFrac = f32(in.shadeInfo.y);
  let facetShade = f32(in.shadeInfo.w);

  let ndotl = max(dot(n, ib.sunDir.xyz), 0.0);
  let sunGain = ib.params.y;
  let ambGain = ib.params.z;

  if (partId > 1.5) {
    // Translucent aquamarine submerged underwater ice shelf.
    let edgeSoft = smoothstep(0.0, 0.92, shelfFade);
    let alpha = edgeSoft * edgeSoft * distFade * 0.68;
    if (alpha <= 0.005) {
      discard;
    }
    let shelfLit = (0.36 * ambGain + 0.64 * sunGain) * facetShade;
    let rgb = ib.shelfColor.rgb * shelfLit;
    return vec4<f32>(rgb * alpha, alpha);
  }

  if (partId > 0.5) {
    // Sculpted glacial cliff flanks: crisp sunlit ice ivory-cyan vs rich cerulean shadow faces.
    let direct = ndotl * sunGain;
    let flankAlbedo = mix(ib.ceruleanColor.rgb, ib.snowColor.rgb * vec3<f32>(0.88, 0.95, 1.0), smoothstep(0.08, 0.72, direct));
    // Subtle turquoise waterline under-glow near the sea surface.
    let waterlineBounce = (1.0 - smoothstep(0.0, 0.32, heightFrac)) * 0.24;
    let lit = (0.38 * ambGain + 0.72 * direct) * facetShade;
    let rgb = flankAlbedo * lit + ib.shelfColor.rgb * waterlineBounce * (0.4 + 0.6 * ambGain);
    let alpha = distFade * 0.98;
    return vec4<f32>(rgb * alpha, alpha);
  }

  // Sunlit snow-cap plateau top.
  let directTop = (0.35 + 0.65 * ndotl) * sunGain;
  let skyFill = 0.42 * ambGain;
  let rgb = ib.snowColor.rgb * (skyFill + 0.68 * directTop) * facetShade;
  let alpha = distFade * 0.99;
  return vec4<f32>(rgb * alpha, alpha);
}
